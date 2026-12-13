import "jasmine";
import { NovaParse } from "../src/nova_parse.js";
import {
    convertSpriteSheetJob, SpriteSheetConverter, SpriteSheetJob,
} from "../src/parsers/sprite_sheet_multi_parse.js";
import { SYNTHETIC_DATA_ROOT } from "../src/synthetic/data_set.js";
import { SPRITE_GEOMETRY } from "../src/synthetic/art.js";
import { sid } from "../src/synthetic/universe.js";
import { STOCK_DATA_MISSING, stockNovaParse } from "./stock_data.js";
import fs from "fs";
import path from "path";
import { fixturesDir } from "./fixtures.js";

/**
 * A sprite sheet's pixel work handed to a SpriteSheetConverter (the
 * browser's pool of workers, nova client/byo/sheet_pool.ts) gives exactly
 * what NovaParse computes itself: the hulls (simulation state), the frame
 * table and the image bytes. The converter here crosses a structured
 * clone with the job's bytes TRANSFERRED both ways, as a worker does.
 */
function crossThread(jobs: SpriteSheetJob[]): SpriteSheetConverter {
    return async job => {
        jobs.push(job);
        const transfer = [job.rled, ...(job.overlay ? [job.overlay.rled] : [])];
        const received = structuredClone(job, { transfer });
        const result = await convertSpriteSheetJob(received);
        return structuredClone(result, { transfer: result.image ? [result.image] : [] });
    };
}

async function expectSameSheets(plain: NovaParse, pooled: NovaParse, ids: string[]) {
    for (const id of ids) {
        expect(await pooled.data.SpriteSheet.get(id)).withContext(id)
            .toEqual(await plain.data.SpriteSheet.get(id));
        expect(await pooled.data.SpriteSheetFrames.get(id)).withContext(id)
            .toEqual(await plain.data.SpriteSheetFrames.get(id));
        const a = new Uint8Array(await pooled.data.SpriteSheetImage.get(id));
        const b = new Uint8Array(await plain.data.SpriteSheetImage.get(id));
        expect(a.length).withContext(id).toBeGreaterThan(0);
        expect(Buffer.from(a).equals(Buffer.from(b))).withContext(id).toBeTrue();
    }
}

describe("sprite sheets converted through a SpriteSheetConverter", () => {
    it("match NovaParse's own conversion on the synthetic data set", async () => {
        const subPaths = { novaFiles: "Nova Files", novaPlugins: "Plug-ins" };
        const plain = new NovaParse(SYNTHETIC_DATA_ROOT, false, subPaths);
        const jobs: SpriteSheetJob[] = [];
        const pooled = new NovaParse(SYNTHETIC_DATA_ROOT, false, subPaths, undefined,
            { spriteSheetConverter: crossThread(jobs) });
        const ids = Object.keys(SPRITE_GEOMETRY).map(id => sid(Number(id)));
        await expectSameSheets(plain, pooled, ids);
        // Asked for one after another, each sheet's hulls and its image
        // are a job apiece (the frame table came with the first), and
        // only the image job encodes (#399).
        expect(jobs.map(j => [j.globalID, j.want])).toEqual(ids.flatMap(id => [
            [id, { hulls: true, image: false }], [id, { hulls: false, image: true }]]));
        // The job's bytes were copies: transferring them away left the id
        // space's own file buffer whole (the sheets decode again).
        const space = await pooled.idSpace;
        if (space instanceof Error) {
            throw space;
        }
        expect(space.rlëD[ids[0]].frames.length).toEqual(SPRITE_GEOMETRY[
            Number(Object.keys(SPRITE_GEOMETRY)[0])].frames);
    });

    it("match on the stock data, with a hull overlay (the Aurora Thunderforge)", async () => {
        const plain = await stockNovaParse();
        if (!plain) {
            pending(STOCK_DATA_MISSING);
            return;
        }
        const novaData = path.join(fixturesDir, "..", "..", "..", "nova", "Nova_Data");
        if (!fs.existsSync(path.join(novaData, "Nova Files"))) {
            pending(STOCK_DATA_MISSING);
            return;
        }
        const jobs: SpriteSheetJob[] = [];
        const pooled = new NovaParse(novaData, false,
            { novaFiles: "Nova Files", novaPlugins: null }, undefined,
            { spriteSheetConverter: crossThread(jobs) });
        pooled.resourceNotFoundFunction = () => { };
        // 1130: the Thunderforge's base sheet (alt layer 1330 folded into
        // its hulls); 1000 the shuttle; 1930 the sheet with pixel runs.
        await expectSameSheets(plain, pooled, ["nova:1130", "nova:1000", "nova:1930"]);
        const thunderforge = jobs.find(j => j.globalID === "nova:1130");
        expect(thunderforge?.overlay?.framesPer).toEqual(64);
    });
});
