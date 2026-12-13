import "jasmine";
import { Gettable } from "novadatainterface/gettable";
import { Resource } from "resource_fork/parse";
import { NovaParse } from "../src/nova_parse.js";
import { RledResource } from "../src/resource_parsers/rled_resource.js";
import { NovaResources } from "../src/resource_parsers/resource_holder_base.js";
import {
    buildSpriteSheetFrames, convertSpriteSheetJob, encodeSheet, makeHulls,
    SpriteSheetJob,
} from "../src/parsers/sprite_sheet_multi_parse.js";
import { SpriteSheetSource, SpriteSheetViews } from "../src/parsers/sprite_sheet_views.js";
import { SYNTHETIC_DATA_ROOT } from "../src/synthetic/data_set.js";
import { SPRITE_GEOMETRY } from "../src/synthetic/art.js";
import { sid } from "../src/synthetic/universe.js";
import { encodeRled } from "../src/synthetic/rled.js";

/**
 * A sprite sheet's hulls, frame table and PNG are made only when asked for
 * (sprite_sheet_views.ts, #399): a hull or frame-table read encodes
 * nothing, requests that meet share one decode and one encode, and the
 * decoded pixels are not kept — a later image request decodes again and
 * gets the same bytes.
 *
 * The encoder is counted at the bottom (every PNG this package writes
 * deflates through one CompressionStream) and the decoder at RledResource's
 * `frames` getter, so nothing here leans on the views' internals.
 */

const SUB_PATHS = { novaFiles: "Nova Files", novaPlugins: "Plug-ins" };
const SHEETS = Object.keys(SPRITE_GEOMETRY).map(id => sid(Number(id)));
// A many-framed sheet, so the counts below are not a 1-frame accident.
const SKIFF = SHEETS.find((_, i) =>
    Object.values(SPRITE_GEOMETRY)[i].frames === 36)!;

let encodes = 0;
const RealCompressionStream = globalThis.CompressionStream;

function countDecodes(): jasmine.Spy {
    return spyOnProperty(RledResource.prototype, "frames", "get").and.callThrough();
}

function synthetic(options = {}): NovaParse {
    const np = new NovaParse(SYNTHETIC_DATA_ROOT, false, SUB_PATHS, undefined, options);
    np.resourceNotFoundFunction = () => { };
    return np;
}

function bytes(buffer: ArrayBuffer): Buffer {
    return Buffer.from(new Uint8Array(buffer));
}

describe("sprite sheet views", () => {
    beforeEach(() => {
        encodes = 0;
        globalThis.CompressionStream = class extends RealCompressionStream {
            constructor(format: CompressionFormat) {
                super(format);
                encodes++;
            }
        };
    });

    afterEach(() => {
        globalThis.CompressionStream = RealCompressionStream;
    });

    it("encode nothing for hull and frame-table reads", async () => {
        const np = synthetic();
        await np.ids;
        for (const id of SHEETS) {
            const sheet = await np.data.SpriteSheet.get(id);
            expect(sheet.hulls.length).withContext(id).toBeGreaterThan(0);
            await np.data.SpriteSheetFrames.get(id);
        }
        expect(encodes).toBe(0);
        // And a PICT's data (id and name) encodes nothing either.
        const ids = await np.ids;
        expect(ids.Pict.length).toBeGreaterThan(0);
        for (const id of ids.Pict) {
            await np.data.Pict.get(id);
        }
        expect(encodes).toBe(0);
        await np.data.PictImage.get(ids.Pict[0]);
        expect(encodes).toBe(1);
    });

    it("decode and encode once for concurrent mixed requests", async () => {
        const np = synthetic();
        await np.ids;
        const decodes = countDecodes();
        const [sheet, table, image, image2] = await Promise.all([
            np.data.SpriteSheet.get(SKIFF),
            np.data.SpriteSheetFrames.get(SKIFF),
            np.data.SpriteSheetImage.get(SKIFF),
            np.data.SpriteSheetImage.get(SKIFF),
        ]);
        expect(decodes).toHaveBeenCalledTimes(1);
        expect(encodes).toBe(1);
        expect(image2).toBe(image);
        // The same views a plain conversion of the frames gives.
        const space = await np.idSpace;
        if (space instanceof Error) {
            throw space;
        }
        const frames = space.rlëD[SKIFF].frames;
        expect(sheet.hulls).toEqual(makeHulls(frames));
        expect(table).toEqual(buildSpriteSheetFrames({ globalID: SKIFF }, frames));
        expect(bytes(image).equals(bytes(await encodeSheet(frames)))).toBeTrue();
    });

    it("keep no pixels: an image asked for after the hulls decodes again, same bytes", async () => {
        const np = synthetic();
        await np.ids;
        const decodes = countDecodes();
        await np.data.SpriteSheet.get(SKIFF);
        expect(decodes).toHaveBeenCalledTimes(1);
        expect(encodes).toBe(0);
        // The frame table needs no new decode (it is kept once made)...
        await np.data.SpriteSheetFrames.get(SKIFF);
        expect(decodes).toHaveBeenCalledTimes(1);
        // ...the image does.
        const late = await np.data.SpriteSheetImage.get(SKIFF);
        expect(decodes).toHaveBeenCalledTimes(2);
        expect(encodes).toBe(1);

        const fresh = synthetic();
        await fresh.ids;
        const [, together] = await Promise.all([
            fresh.data.SpriteSheet.get(SKIFF), fresh.data.SpriteSheetImage.get(SKIFF)]);
        expect(bytes(late).equals(bytes(together))).toBeTrue();
    });

    it("reject a missing sheet as not found, for every view", async () => {
        const np = synthetic();
        await np.ids;
        const gettables: Array<Gettable<unknown>> = [np.data.SpriteSheet,
            np.data.SpriteSheetFrames, np.data.SpriteSheetImage];
        for (const gettable of gettables) {
            await expectAsync(gettable.get("synthetic:99999")).toBeRejected();
            expect(gettable.isMissing("synthetic:99999")).toBeTrue();
        }
    });
});

describe("SpriteSheetViews", () => {
    // Two 3x2 frames, and a 3x2 overlay that fills the gap in each.
    const RED = 0x7c00;
    const BLUE = 0x001f;
    const T = -1;
    function rledOf(frames: Array<{ width: number, height: number, pixels: number[] }>) {
        const data = new Uint8Array(encodeRled(frames));
        return new RledResource(new Resource("rlëD", 128, "", new DataView(data.buffer)),
            {} as NovaResources);
    }
    const base = rledOf([
        { width: 3, height: 2, pixels: [RED, T, RED, RED, T, RED] },
        { width: 3, height: 2, pixels: [RED, RED, T, RED, RED, T] },
    ]);
    base.globalID = "test:128";
    const overlay = rledOf([{ width: 3, height: 2, pixels: [T, BLUE, T, T, BLUE, T] }]);
    overlay.globalID = "test:129";

    function source(withOverlay: boolean): SpriteSheetSource {
        return {
            rled: async id => {
                if (id !== base.globalID) {
                    throw new Error("no such rlëD " + id);
                }
                return base;
            },
            overlay: async () => withOverlay
                ? { overlayId: overlay.globalID, framesPer: 1, rled: overlay }
                : undefined,
        };
    }

    it("fold the hull overlay into the hulls, here and on a converter alike", async () => {
        const jobs: SpriteSheetJob[] = [];
        const here = new SpriteSheetViews(source(true), fail);
        const elsewhere = new SpriteSheetViews(source(true), fail, job => {
            jobs.push(job);
            return convertSpriteSheetJob(structuredClone(job));
        });
        const expected = makeHulls(base.frames, { frames: overlay.frames, framesPer: 1 });
        expect(expected).not.toEqual(makeHulls(base.frames));
        expect(await here.get(base.globalID, "hulls")).toEqual(expected);
        expect(await elsewhere.get(base.globalID, "hulls")).toEqual(expected);
        expect(jobs.length).toBe(1);
        expect(jobs[0].want).toEqual({ hulls: true, image: false });
        expect(jobs[0].overlay?.framesPer).toBe(1);
    });

    it("send a converter one job per batch, wanting what was asked for", async () => {
        const jobs: SpriteSheetJob[] = [];
        const views = new SpriteSheetViews(source(true), fail, async job => {
            jobs.push(job);
            const pixels = await convertSpriteSheetJob(structuredClone(job));
            return structuredClone(pixels,
                { transfer: pixels.image ? [pixels.image] : [] });
        });
        const [table, image] = await Promise.all([
            views.get(base.globalID, "frames"), views.get(base.globalID, "image")]);
        expect(jobs.length).toBe(1);
        // No hulls wanted: neither traced nor the overlay sent.
        expect(jobs[0].want).toEqual({ hulls: false, image: true });
        expect(jobs[0].overlay).toBeUndefined();
        expect(table).toEqual(buildSpriteSheetFrames(base, base.frames));
        expect(bytes(image).equals(bytes(await encodeSheet(base.frames)))).toBeTrue();
        // The frame table is kept; the hulls are a new job of their own.
        await views.get(base.globalID, "frames");
        await views.get(base.globalID, "hulls");
        expect(jobs.length).toBe(2);
        expect(jobs[1].want).toEqual({ hulls: true, image: false });
    });

    it("compute a view asked for while the decoded frames are still held", async () => {
        const decodes = countDecodes();
        const views = new SpriteSheetViews(source(false), fail);
        const image = views.get(base.globalID, "image");
        // Wait until the batch has decoded (its image is now deflating),
        // then ask for the hulls: they come from the same decode.
        while (decodes.calls.count() === 0) {
            await Promise.resolve();
        }
        const hulls = await views.get(base.globalID, "hulls");
        await image;
        expect(decodes).toHaveBeenCalledTimes(1);
        expect(hulls).toEqual(makeHulls(base.frames));
    });

    it("report a missing overlay once the hulls need it, and still trace the base", async () => {
        const reports: string[] = [];
        const views = new SpriteSheetViews({
            ...source(false),
            overlay: async () => ({ overlayId: "test:200", framesPer: 1, rled: undefined }),
        }, message => reports.push(message));
        await views.get(base.globalID, "image");
        expect(reports).toEqual([]);
        expect(await views.get(base.globalID, "hulls")).toEqual(makeHulls(base.frames));
        expect(reports.length).toBe(1);
        expect(reports[0]).toContain("test:200");
    });

    it("reject every view of a batch whose rlëD is missing, and retry later", async () => {
        const views = new SpriteSheetViews(source(false), fail);
        const results = await Promise.allSettled([
            views.get("test:5", "hulls"), views.get("test:5", "image")]);
        expect(results.map(r => r.status)).toEqual(["rejected", "rejected"]);
        expect((await views.get(base.globalID, "frames")).meta.size)
            .toEqual({ w: 6, h: 2 });
    });
});

function fail(message: string): void {
    throw new Error("unexpected report: " + message);
}
