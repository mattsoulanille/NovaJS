import "jasmine";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { parseResourceFork } from "resource_fork/parse";
import { buildResourceFork, buildRez } from "resource_fork/write";

/** The tool's library, which is plain JavaScript: from dist. */
interface ModelPack {
    packModels(paths: string[], options: { out: string, plugin?: string }):
        Promise<{ models: number, kept: number, bytes: number }>;
}
const LIBRARY = "../../../../scripts/lib/model_pack.mjs";

/** A one-triangle model of this scale. */
function glb(scale: number, finished = true): Uint8Array {
    const json = JSON.stringify({
        asset: { version: "2.0" }, scene: 0,
        scenes: [{
            nodes: [0], extras: {
                nova_scale: scale, nova_elevation: 45, nova_center: [0, 0, 0],
                ...finished && { nova_sheet_hash: "0123456789abcdef" },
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
    return new Uint8Array(Buffer.concat([head, chunk]));
}

describe("packing models into a .rez", () => {
    let folder: string, pack: ModelPack["packModels"];
    const at = (name: string) => join(folder, name);
    const read = async (name: string) =>
        parseResourceFork(new Uint8Array(await fs.readFile(at(name))).buffer);
    const bytesOf = (data: DataView) =>
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

    beforeEach(async () => {
        pack = (await import(LIBRARY) as ModelPack).packModels;
        folder = await fs.mkdtemp(join(tmpdir(), "nova-pack-"));
        await fs.mkdir(at("models"));
        await fs.writeFile(at("models/1000 Shuttle.glb"), glb(2));
        await fs.writeFile(at("models/1010.glb"), glb(3));
        await fs.writeFile(at("models/notes.txt"), "not a model");
    });
    afterEach(() => fs.rm(folder, { recursive: true }));

    it("keeps each model whole, by its number and name", async () => {
        expect(await pack([at("models")], { out: at("out.rez") }))
            .toEqual(jasmine.objectContaining({ models: 2, kept: 0 }));
        const { glTF, ...others } = await read("out.rez");
        expect(others).toEqual({});
        expect(glTF[1000].name).toBe("Shuttle");
        expect(bytesOf(glTF[1000].data)).toEqual(glb(2));
        expect(bytesOf(glTF[1010].data)).toEqual(glb(3));
    });

    it("adds to a plug-in, and replaces the models it has", async () => {
        await fs.writeFile(at("ships.rez"), new Uint8Array(buildResourceFork([
            { type: "shïp", id: 128, name: "Skiff", data: [1, 2] },
            { type: "glTF", id: 1000, name: "Old", data: [3] },
            { type: "glTF", id: 1020, name: "Other", data: [4] },
        ])));
        await expectAsync(pack([at("models")], { out: at("ships.rez") }))
            .toBeRejectedWithError(/holds more than models/);
        await pack([at("models")], { out: at("ships.rez"), plugin: at("ships.rez") });
        const { glTF, shïp } = await read("ships.rez");
        expect(shïp[128].shortArray).toEqual([1, 2]);
        expect(Object.keys(glTF)).toEqual(["1000", "1010", "1020"]);
        expect(glTF[1000].name).toBe("Shuttle");
        expect((await fs.readdir(folder)).sort()).toEqual(["models", "ships.rez"]);
    });

    it("writes over a plug-in without undoing its link or its permissions", async () => {
        await fs.writeFile(at("real.rez"), new Uint8Array(buildResourceFork([
            { type: "shïp", id: 128, name: "Skiff", data: [1, 2] }])));
        await fs.chmod(at("real.rez"), 0o600);
        await fs.symlink(at("real.rez"), at("link.rez"));
        const rename = spyOn(fs, "rename").and.callThrough();
        await pack([at("models")], { out: at("link.rez"), plugin: at("link.rez") });
        expect((await fs.lstat(at("link.rez"))).isSymbolicLink()).toBeTrue();
        expect((await fs.stat(at("real.rez"))).mode & 0o777).toBe(0o600);
        expect(Object.keys(await read("real.rez"))).toEqual(["shïp", "glTF"]);
        // What a killed run leaves behind must not load as a plug-in.
        expect(basename(rename.calls.first().args[0] as string)).toMatch(/^\./);
    });

    it("refuses a file it cannot read whole, and leaves it alone", async () => {
        const damaged = new Uint8Array(buildRez([
            { type: "shïp", id: 128, name: "Skiff", data: [1, 2] }]));
        const view = new DataView(damaged.buffer);
        view.setUint32(view.getUint32(24 + 12, true) + 8 + 12, 99); // No such entry.
        for (const [bytes, why] of [
            [damaged, /no data for its shïp 128/],
            [new TextEncoder().encode("not a plug-in"), /cannot be read as a plug-in/],
        ] as const) {
            await fs.writeFile(at("ships.rez"), bytes);
            await expectAsync(pack([at("models")],
                { out: at("ships.rez"), plugin: at("ships.rez") })).toBeRejectedWithError(why);
            await expectAsync(pack([at("models")], { out: at("ships.rez") }))
                .toBeRejectedWithError(why);
            expect(new Uint8Array(await fs.readFile(at("ships.rez")))).toEqual(bytes);
        }
    });

    it("refuses what the game would not draw", async () => {
        const out = at("out.rez");
        for (const [name, bytes, why] of [
            ["Shuttle.glb", glb(2), /must start with/],
            ["1000.glb", glb(2, false), /not finished/],
            ["1000 copy.glb", glb(2), /two models for rlëD 1000/],
        ] as const) {
            await fs.writeFile(at(name), bytes);
            await expectAsync(pack([at("models"), at(name)], { out }))
                .toBeRejectedWithError(why);
        }
        await expectAsync(pack([at("models")], { out: at("out.ndat") }))
            .toBeRejectedWithError(/\.rez/);
        await expectAsync(fs.stat(out)).toBeRejected();
    });
});
