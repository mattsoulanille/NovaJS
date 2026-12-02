import "jasmine";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
    BlobDataSource, isResourceForkUnavailableError, NodeDataSource,
    NovaDataSource,
} from "../src/data_source.js";
import { NovaSubPaths } from "../src/id_space_handler.js";
import { NovaParse } from "../src/nova_parse.js";
import { blobSourceFromDirectory } from "./blob_source_from_disk.js";
import { resolveFixture } from "./fixtures.js";

// The parser reads from an abstract byte source (data_source.ts) so a
// browser can load the player's own files (docs/byo_data.md). The promise
// that makes multiplayer between such browsers (and with the server)
// possible: for the same DATA-FORK files, the browser's source and the
// server's filesystem source produce the same load — the same ids, the
// same override winners, the same plug-in load order and the same flag and
// control-bit namespacing.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC = path.join(__dirname, "../../../nova/test_fixtures/synthetic");
const STOCK = path.join(__dirname, "../../../nova/Nova_Data");

function quiet(np: NovaParse): NovaParse {
    np.resourceNotFoundFunction = () => { };
    np.flagNamespaceWarn = () => { };
    np.controlBitNamespaceWarn = () => { };
    np.pluginOverrideLog = () => { };
    return np;
}

/** Everything about a load that must not depend on where the bytes came from. */
async function loadSummary(np: NovaParse,
    types: readonly ("Ship" | "Outfit" | "Weapon" | "System" | "Planet"
        | "Govt" | "Mission" | "Cron" | "Pers" | "Dude" | "Fleet")[]) {
    const ids = await np.ids;
    const flagMap = await np.flagMap;
    const flagBits: [string, number, number | string][] = [];
    for (const namespace of flagMap.namespaceOrder) {
        for (let bit = 0; bit < 64; bit++) {
            let physical: number | string;
            try {
                physical = flagMap.physicalBit(namespace, bit);
            } catch (e) {
                physical = "unallocated";
            }
            flagBits.push([namespace, bit, physical]);
        }
    }
    const data: { [type: string]: { [id: string]: unknown } } = {};
    for (const type of types) {
        data[type] = {};
        for (const id of ids[type]) {
            try {
                data[type][id] = JSON.parse(JSON.stringify(
                    await (np.data[type] as { get(id: string): Promise<unknown> }).get(id)));
            } catch (e) {
                data[type][id] = { error: String(e) };
            }
        }
    }
    const report = await np.overrideReport;
    return {
        ids,
        baseFlags: [...flagMap.baseSet].sort((a, b) => a - b),
        namespaceOrder: flagMap.namespaceOrder,
        flagBits,
        controlBitNamespaces: await np.controlBitNamespaces,
        overrides: { ...report },
        data,
    };
}

async function compareSources(root: string, subPaths: NovaSubPaths,
    blob: NovaDataSource, types: Parameters<typeof loadSummary>[1]) {
    const fromDisk = quiet(new NovaParse(root, false, subPaths));
    const fromBlobs = quiet(new NovaParse("", false, subPaths, blob));
    const [disk, blobs] = await Promise.all([
        loadSummary(fromDisk, types), loadSummary(fromBlobs, types)]);
    return { disk, blobs, fromBlobs };
}

describe("BlobDataSource", () => {
    const source = new BlobDataSource([
        { path: "Nova Files/A.ndat", data: new Uint8Array([1, 2, 3]) },
        { path: "Plug-ins/pack/one.rez", data: new Uint8Array([4]) },
        { path: "Plug-ins/Old Mac Plug", data: new Uint8Array(0) },
        { path: "Plug-ins/Odd Mac Plug", data: new Uint8Array(5) },
    ]);

    it("implies directories from the files' paths", async () => {
        expect((await source.readdir("")).sort()).toEqual(["Nova Files", "Plug-ins"]);
        expect((await source.readdir("Plug-ins")).sort())
            .toEqual(["Odd Mac Plug", "Old Mac Plug", "pack"]);
        expect(await source.isDirectory("Plug-ins/pack")).toBeTrue();
        expect(await source.isDirectory("Plug-ins/pack/one.rez")).toBeFalse();
        expect(await source.isDirectory("missing")).toBeFalse();
        await expectAsync(source.readdir("missing")).toBeRejected();
    });

    it("reads data forks and refuses resource forks with advice", async () => {
        expect([...new Uint8Array(await source.readFile("Nova Files/A.ndat", "data"))])
            .toEqual([1, 2, 3]);
        const empty = await source.readFile("Plug-ins/Old Mac Plug", "resource")
            .then(() => undefined, (e: unknown) => e);
        expect(isResourceForkUnavailableError(empty)).toBeTrue();
        expect((empty as Error).message).toContain(
            '"Old Mac Plug" has no data — it is a Mac resource-fork plug-in');
        expect((empty as Error).message).toContain("Use the Windows .rez version");
        const odd = await source.readFile("Plug-ins/Odd Mac Plug", "resource")
            .then(() => undefined, (e: unknown) => e);
        expect((odd as Error).message).toContain("has no .rez, .ndat or .npif extension");
    });
});

describe("the parser on a browser's bytes", () => {
    it("loads the plug-in fixture exactly as from disk (overrides, folders, "
        + "load order, namespacing)", async () => {
            const root = resolveFixture("IDSpaceHandlerTestFilesystem");
            const { disk, blobs } = await compareSources(root,
                { novaFiles: "Nova Files", novaPlugins: "Plug-ins" },
                blobSourceFromDirectory(root), ["Weapon"]);
            expect(blobs).toEqual(disk);
            expect(blobs.overrides.fileOrder).toEqual(["plug pack/pp1.ndat",
                "plug pack/pp2.ndat", "Plugin 1.ndat", "Z last plug.ndat"]);
        });

    it("loads the synthetic data set exactly as from disk", async () => {
        const { disk, blobs } = await compareSources(SYNTHETIC,
            { novaFiles: "Nova Files", novaPlugins: "Plug-ins" },
            blobSourceFromDirectory(SYNTHETIC),
            ["Ship", "Outfit", "Weapon", "System", "Planet", "Govt",
                "Mission", "Cron", "Pers", "Dude", "Fleet"]);
        expect(blobs).toEqual(disk);
        expect(blobs.ids.Ship.length).toBeGreaterThan(0);
    });

    it("reports a Mac resource-fork plug-in as skipped, with advice, and "
        + "loads the rest", async () => {
            const root = resolveFixture("IDSpaceHandlerTestFilesystem");
            const base = blobSourceFromDirectory(root);
            const withMacPlugin = new BlobDataSource([...base.entries(),
                { path: "Plug-ins/Old Mac Plug-in", data: new Uint8Array(0) }]);
            const np = quiet(new NovaParse("", false, undefined, withMacPlugin));
            const report = await np.loadReport;
            // (The fixture's "dontparseme.mp3" is listed too, as not game data.)
            expect(report.skippedFiles.filter(s => !s.notAPlugin)).toEqual([jasmine.objectContaining({
                path: "Plug-ins/Old Mac Plug-in",
                resourceForkOnly: true,
            })]);
            expect(report.skippedFiles.find(s => s.resourceForkOnly)?.reason)
                .toContain("Use the Windows .rez version");
            expect(report.readFiles).toEqual([
                "Nova Files/Data File 1.ndat",
                "Plug-ins/Old Mac Plug-in",
                "Plug-ins/plug pack/pp1.ndat", "Plug-ins/plug pack/pp2.ndat",
                "Plug-ins/Plugin 1.ndat", "Plug-ins/Z last plug.ndat",
            ]);
            expect((await np.ids).Weapon).toEqual(
                (await quiet(new NovaParse(root, false)).ids).Weapon);
        });

    it("loads the real stock Nova Files exactly as from disk", async () => {
        if (!fs.existsSync(path.join(STOCK, "Nova Files"))) {
            pending("packages/nova/Nova_Data is not linked");
            return;
        }
        const subPaths = { novaFiles: "Nova Files", novaPlugins: null };
        const { disk, blobs } = await compareSources(STOCK, subPaths,
            blobSourceFromDirectory(STOCK, { only: "Nova Files" }),
            ["Ship", "Outfit", "Weapon", "System", "Govt"]);
        expect(blobs).toEqual(disk);
        expect(blobs.ids.System.length).toBeGreaterThan(500);
    }, 120_000);
});

describe("NodeDataSource", () => {
    it("reports a missing entry as not a directory", async () => {
        expect(await new NodeDataSource().isDirectory("/no/such/nova/dir"))
            .toBeFalse();
    });
});
