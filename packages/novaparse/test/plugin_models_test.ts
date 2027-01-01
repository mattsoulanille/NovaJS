import "jasmine";
import { createHash } from "crypto";
import { buildResourceFork } from "resource_fork/write";
import { computeDataFingerprint } from "../src/data_fingerprint.js";
import { BlobDataEntry, BlobDataSource } from "../src/data_source.js";
import { NovaParse } from "../src/nova_parse.js";
import { modelNumber } from "../src/plugin_models.js";

// 3D models in plug-ins (docs/model_assets.md 2.3, 2.4): which sheet a model
// is for, and which model is drawn.

const sheet = (fill: number) => new Uint8Array(64).fill(fill);
const hashOf = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex").slice(0, 16);

const file = (path: string, ...rleds: Array<[number, Uint8Array]>): BlobDataEntry => ({
    path, data: new Uint8Array(buildResourceFork(rleds.map(([id, data]) =>
        ({ type: "rlëD", id, name: `sheet ${id}`, data })))),
});

/** A finished one-triangle model made for a sheet of these bytes. */
function model(path: string, madeFor: Uint8Array | undefined,
    scale = 2, extras: object = {}): BlobDataEntry {
    const json = JSON.stringify({
        asset: { version: "2.0" }, scene: 0,
        scenes: [{
            nodes: [0], extras: {
                nova_scale: scale, nova_elevation: 45, nova_center: [0, 0, 0],
                ...madeFor && { nova_sheet_hash: hashOf(madeFor) }, ...extras,
            },
        }],
        nodes: [{ name: "Hull", mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
        materials: [{ name: "Paint" }],
        accessors: [{ count: 3 }],
    });
    const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
    const head = Buffer.alloc(20);
    [0x46546c67, 2, 20 + chunk.length, chunk.length, 0x4e4f534a]
        .forEach((v, i) => head.writeUInt32LE(v, 4 * i));
    return { path, data: new Uint8Array(Buffer.concat([head, chunk])) };
}

const STOCK = file("Nova Files/Stock.rez", [1000, sheet(1)], [1001, sheet(2)]);

function parse(...entries: BlobDataEntry[]) {
    const np = new NovaParse("", false, undefined, new BlobDataSource([STOCK, ...entries]));
    np.resourceNotFoundFunction = () => { };
    np.pluginOverrideLog = () => { };
    np.flagNamespaceWarn = () => { };
    np.controlBitNamespaceWarn = () => { };
    return np;
}

describe("3D models in plug-ins", () => {
    let warnings: string[];
    beforeEach(() => {
        warnings = [];
        spyOn(console, "warn").and.callFake((...said: unknown[]) => {
            warnings.push(said.join(" "));
        });
        spyOn(console, "info");
    });
    const scaleOf = async (np: NovaParse, id: string) =>
        (await np.data.Model.get(id)).scale;

    it("are for the stock sheet of their number, else the plug-in's own", async () => {
        const np = parse(
            file("Plug-ins/Pack/pack.rez", [7000, sheet(7)]),
            model("Plug-ins/Pack/Models/1000 Shuttle.glb", sheet(1)),
            model("Plug-ins/Pack/Models/7000.glb", sheet(7), 3),
            model("Plug-ins/Other/models/7000.glb", sheet(7)));
        const ids = await np.ids;
        expect([...ids.Model].sort()).toEqual(["Pack:7000", "nova:1000"]);
        expect(await scaleOf(np, "nova:1000")).toBe(2);
        expect(await scaleOf(np, "Pack:7000")).toBe(3);
        const { byteLength } = await np.data.ModelFile.get("nova:1000");
        expect(byteLength).toBeGreaterThan(100);
        expect(warnings).toEqual([jasmine.stringMatching(
            /Other\/models\/7000\.glb has no sprites/)]);
        await expectAsync(np.data.Model.get("nova:1001")).toBeRejected();
    });

    it("are drawn only over the very sprites they were made for", async () => {
        const np = parse(
            model("Plug-ins/A Models/models/1000.glb", sheet(1)),
            model("Plug-ins/A Models/models/1001.glb", sheet(2)),
            file("Plug-ins/B Repaint.rez", [1000, sheet(9)]));
        expect(await scaleOf(np, "nova:1001")).toBe(2);
        await expectAsync(np.data.Model.get("nova:1000")).toBeRejected();
        expect(warnings).toEqual([jasmine.stringMatching(
            /1000\.glb is not drawn: it was made for other sprites .* B Repaint/)]);
    });

    it("come from the last plug-in with one that fits and is sound", async () => {
        const np = parse(
            model("Plug-ins/A/models/1000.glb", sheet(1), 3),
            model("Plug-ins/B/models/1000 old.glb", sheet(1), 4),
            model("Plug-ins/B/models/1000 zed.glb", sheet(1), 5),
            model("Plug-ins/C/models/1000.glb", sheet(8), 6),
            model("Plug-ins/D/models/1000.glb", sheet(1), 7, { nova_wobble: 1 }),
            model("Plug-ins/E/models/1000.glb", undefined, 8),
            { path: "Plug-ins/F/models/1000.glb", data: new Uint8Array(40) });
        expect(await scaleOf(np, "nova:1000")).toBe(5);
        const said = warnings.join("\n");
        for (const why of [/B.models.1000 old.* same number/, /C.models.*other sprites/,
            /D.models.*nova_wobble/, /E.models.*not finished/, /F.models.*not drawn/]) {
            expect(said).toMatch(why);
        }
    });

    it("do not change the data fingerprint", async () => {
        const plugin = file("Plug-ins/Pack/pack.rez", [7000, sheet(7)]);
        const fingerprint = async (...more: BlobDataEntry[]) =>
            (await computeDataFingerprint(
                new BlobDataSource([STOCK, plugin, ...more]), "")).fingerprint;
        expect(await fingerprint(model("Plug-ins/Pack/models/7000.glb", sheet(7))))
            .toBe(await fingerprint());
    });

    it("are named after their sheet's number", async () => {
        expect(["1000.glb", "1000 Shuttle 2.GLB", "Shuttle.glb", "1000Shuttle.glb",
            "1000.gltf"].map(modelNumber))
            .toEqual([1000, 1000, undefined, undefined, undefined]);
        const np = parse(model("Plug-ins/Pack/models/Shuttle.glb", sheet(1)));
        expect((await np.ids).Model).toEqual([]);
        expect(warnings.join()).toMatch(/Shuttle\.glb: its name must start with/);
    });
});
