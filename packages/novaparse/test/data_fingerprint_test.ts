import "jasmine";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { BlobDataSource, NodeDataSource } from "../src/data_source.js";
import {
    computeDataFingerprint, DataManifest, describeDataManifestDiff,
    diffDataManifests, manifestFingerprint, planDataFiles, sha256Hex,
} from "../src/data_fingerprint.js";
import { IDSpaceHandler } from "../src/id_space_handler.js";
import { blobSourceFromDirectory } from "./blob_source_from_disk.js";
import { resolveFixture } from "./fixtures.js";

// The multiplayer data fingerprint (data_fingerprint.ts, docs/byo_data.md):
// a digest of every file the loader reads, in load order. Two peers may
// share a room only with equal fingerprints, so it must (1) follow the
// loader's real order, (2) come out the same from the server's disk and a
// browser's picked folder holding the same files, and (3) change with any
// byte, name or order change.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolveFixture("IDSpaceHandlerTestFilesystem");
const SYNTHETIC = path.join(__dirname, "../../../nova/test_fixtures/synthetic");

describe("data fingerprint", () => {
    it("plans the files in exactly the order the loader reads them", async () => {
        const plan = await planDataFiles(new NodeDataSource(), FIXTURE);
        const handler = new IDSpaceHandler(FIXTURE);
        const report = await handler.getLoadReport();
        expect(plan.map(f => f.path)).toEqual([...report.readFiles]);
        expect(plan.map(f => f.relativePath)).toEqual([
            "Nova Files/Data File 1.ndat",
            "Plug-ins/plug pack/pp1.ndat", "Plug-ins/plug pack/pp2.ndat",
            "Plug-ins/Plugin 1.ndat", "Plug-ins/Z last plug.ndat",
        ]);
        // The title music / movies are not game data.
        expect(plan.some(f => f.path.endsWith(".mp3"))).toBeFalse();
    });

    it("is the same from disk and from a browser's copy of the same files", async () => {
        for (const root of [FIXTURE, SYNTHETIC]) {
            const disk = await computeDataFingerprint(new NodeDataSource(), root);
            const browser = await computeDataFingerprint(
                blobSourceFromDirectory(root), "");
            expect(browser).withContext(root).toEqual(disk);
        }
    });

    it("hashes each file's bytes", async () => {
        const { manifest } = await computeDataFingerprint(new NodeDataSource(), FIXTURE);
        const first = manifest.files[0];
        const bytes = fs.readFileSync(path.join(FIXTURE, first.path));
        expect(first.size).toBe(bytes.byteLength);
        expect(first.sha256).toBe(await sha256Hex(new Uint8Array(bytes)));
    });

    it("changes with one byte, a rename or an added plug-in", async () => {
        const base = blobSourceFromDirectory(FIXTURE);
        const reference = await computeDataFingerprint(base, "");

        const flipped = blobSourceFromDirectory(FIXTURE, {
            readBytes: (absolute, relative) => {
                const bytes = new Uint8Array(fs.readFileSync(absolute));
                if (relative === "Plug-ins/Plugin 1.ndat") {
                    bytes[bytes.length - 1] ^= 1;
                }
                return bytes;
            },
        });
        const renamed = new BlobDataSource(base.entries().map(e =>
            e.path === "Plug-ins/Plugin 1.ndat" ? { ...e, path: "Plug-ins/Plugin 2.ndat" } : e));
        const added = new BlobDataSource([...base.entries(),
            { path: "Plug-ins/Extra.rez", data: new Uint8Array([0]) }]);

        for (const [label, source] of [["byte", flipped], ["rename", renamed],
            ["added", added]] as const) {
            const other = await computeDataFingerprint(source, "");
            expect(other.fingerprint).withContext(label).not.toBe(reference.fingerprint);
        }
    });

    it("lists a file the browser cannot read by name, without a hash", async () => {
        const base = blobSourceFromDirectory(FIXTURE);
        const withMac = new BlobDataSource([...base.entries(),
            { path: "Plug-ins/Old Mac Plug-in", data: new Uint8Array(0) }]);
        const { manifest } = await computeDataFingerprint(withMac, "");
        expect(manifest.files).toContain({ path: "Plug-ins/Old Mac Plug-in", size: 0 });
    });

    it("is order-sensitive", async () => {
        const manifest: DataManifest = {
            version: 1, files: [
                { path: "a", size: 1, sha256: "00" },
                { path: "b", size: 1, sha256: "11" },
            ],
        };
        const swapped: DataManifest = { ...manifest, files: [...manifest.files].reverse() };
        expect(await manifestFingerprint(manifest))
            .not.toBe(await manifestFingerprint(swapped));
        expect(diffDataManifests(manifest, swapped)).toEqual({
            changed: [], onlyMine: [], onlyTheirs: [], reordered: true,
        });
    });

    it("describes a difference readably", () => {
        const mine: DataManifest = {
            version: 1, files: [
                { path: "Nova Files/Nova Data 1.ndat", size: 1, sha256: "aa" },
                { path: "Plug-ins/Nuke.rez", size: 1, sha256: "bb" },
                { path: "Plug-ins/Mine Only.rez", size: 1, sha256: "cc" },
            ],
        };
        const theirs: DataManifest = {
            version: 1, files: [
                { path: "Nova Files/Nova Data 1.ndat", size: 1, sha256: "aa" },
                { path: "Plug-ins/Nuke.rez", size: 2, sha256: "bd" },
                { path: "Plug-ins/arpia/ARPIA2 - Data 1.rez", size: 1, sha256: "dd" },
            ],
        };
        const diff = diffDataManifests(mine, theirs);
        expect(diff).toEqual({
            changed: ["Plug-ins/Nuke.rez"],
            onlyMine: ["Plug-ins/Mine Only.rez"],
            onlyTheirs: ["Plug-ins/arpia/ARPIA2 - Data 1.rez"],
            reordered: false,
        });
        expect(describeDataManifestDiff(diff)).toEqual([
            "Different version: Plug-ins/Nuke.rez",
            "Only you have: Plug-ins/Mine Only.rez",
            "Only the room has: Plug-ins/arpia/ARPIA2 - Data 1.rez",
        ]);
        const many = { ...diff, onlyMine: ["a", "b", "c"] };
        expect(describeDataManifestDiff(many, { limit: 2 })[1])
            .toBe("Only you have: a, b, and 1 more");
    });
});
