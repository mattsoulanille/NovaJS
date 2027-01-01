import "jasmine";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
    BlobDataEntry, BlobDataSource, Fork, NodeDataSource, NovaDataSource,
} from "../src/data_source.js";
import {
    computeDataFingerprint, DataManifest, describeDataManifestDiff,
    diffDataManifests, planDataFiles, ResourceDigest,
} from "../src/data_fingerprint.js";
import { IDSpaceHandler } from "../src/id_space_handler.js";
import { blobSourceFromDirectory } from "./blob_source_from_disk.js";
import { resolveFixture } from "./fixtures.js";

// The multiplayer data fingerprint (data_fingerprint.ts, docs/byo_data.md):
// a digest of what the loader LOADS — per plug-in, in load order, its prefix
// and its resources — so a Mac resource-fork plug-in and its .ndat / .rez
// copies match, while a change of resources, prefix or load order does not.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolveFixture("IDSpaceHandlerTestFilesystem");
const SYNTHETIC = path.join(__dirname, "../../../nova/test_fixtures/synthetic");
// One plug-in in two container formats (resource_fork's own fixtures):
// test.ndat holds a classic resource map, test.rez the same resources in
// the Windows .rez container.
const TESTDATA = path.join(__dirname, "../../../resource_fork/testdata");
const PLUGIN_MAP = new Uint8Array(fs.readFileSync(path.join(TESTDATA, "test.ndat")));
const PLUGIN_REZ = new Uint8Array(fs.readFileSync(path.join(TESTDATA, "test.rez")));

/**
 * A source with resource forks, in memory: what the server sees of a Mac
 * install (an extension-less plug-in whose resources live in its fork).
 */
class MacForkSource implements NovaDataSource {
    readonly hasResourceForks = true;
    readonly description = "spec Mac install";
    private readonly blob: BlobDataSource;
    constructor(entries: BlobDataEntry[],
        private readonly forks: Map<string, Uint8Array>) {
        this.blob = new BlobDataSource(entries);
    }
    isDirectory(p: string) {
        return this.blob.isDirectory(p);
    }
    readdir(p: string) {
        return this.blob.readdir(p);
    }
    async readFile(p: string, fork: Fork): Promise<ArrayBuffer> {
        if (fork === "data") {
            return this.blob.readFile(p, fork);
        }
        const bytes = this.forks.get(p);
        if (!bytes) {
            throw new Error("ENOENT: no resource fork " + p);
        }
        return bytes.slice().buffer;
    }
    async readRange(p: string, fork: Fork, offset: number, length: number) {
        return (await this.readFile(p, fork)).slice(offset, offset + length);
    }
}

const novaFiles = () => blobSourceFromDirectory(FIXTURE, { only: "Nova Files" }).entries();

/** The fixture's Nova Files plus the test plug-in "Weapons" in a given container. */
function install(format: "mac" | "ndat" | "rez" | "rez-top" | "renamed"): NovaDataSource {
    const forks = new Map<string, Uint8Array>();
    const entries: BlobDataEntry[] = [...novaFiles()];
    switch (format) {
        case "mac":
            // A top-level Mac plug-in: an empty data fork, a resource fork.
            entries.push({ path: "Plug-ins/Weapons", data: new Uint8Array(0) });
            forks.set("Plug-ins/Weapons", PLUGIN_MAP);
            break;
        case "ndat":
            entries.push({ path: "Plug-ins/Weapons/Weapons.ndat", data: PLUGIN_MAP });
            break;
        case "rez":
            // The hub's conversion: top-level X becomes X/X.rez.
            entries.push({ path: "Plug-ins/Weapons/Weapons.rez", data: PLUGIN_REZ });
            break;
        case "rez-top":
            entries.push({ path: "Plug-ins/Weapons.rez", data: PLUGIN_REZ });
            break;
        case "renamed":
            // Same resources, another plug-in name: another namespace.
            entries.push({ path: "Plug-ins/Armaments/Armaments.rez", data: PLUGIN_REZ });
            break;
    }
    return new MacForkSource(entries, forks);
}

function contentsByPrefix(fp: { contents: readonly { prefix: string, resources: readonly ResourceDigest[] }[] }) {
    return new Map(fp.contents.map(c => [c.prefix, c.resources]));
}

describe("data fingerprint", () => {
    it("is the same for a Mac fork plug-in and its .ndat and .rez copies", async () => {
        const mac = await computeDataFingerprint(install("mac"), "");
        for (const format of ["ndat", "rez", "rez-top"] as const) {
            const other = await computeDataFingerprint(install(format), "");
            expect(other.fingerprint).withContext(format).toBe(mac.fingerprint);
            expect(other.manifest).withContext(format).toEqual(mac.manifest);
        }
        expect(mac.manifest.plugins.map(p => p.prefix)).toEqual(["nova", "Weapons"]);
        expect(mac.contents[1].resources.map(r => [r[0], r[1], r[2]]))
            // (dsïg is not a type the loader reads.)
            .toEqual([["wëap", 128, "blaster"]]);
    });

    it("changes with the plug-in's prefix (its namespace)", async () => {
        const mac = await computeDataFingerprint(install("mac"), "");
        const renamed = await computeDataFingerprint(install("renamed"), "");
        expect(renamed.fingerprint).not.toBe(mac.fingerprint);
        expect(describeDataManifestDiff(diffDataManifests(renamed.manifest, mac.manifest)))
            .toEqual(["Only you have: Armaments", "Only the room has: Weapons"]);
    });

    it("tells a folder from a top-level file only when the load order changes", async () => {
        const fp = async (entries: BlobDataEntry[]) =>
            computeDataFingerprint(new BlobDataSource([...novaFiles(), ...entries]), "");
        // `X.rez` and `X/X.rez` (the hub's conversion) load alike.
        const top = await fp([{ path: "Plug-ins/X.rez", data: PLUGIN_REZ }]);
        const folder = await fp([{ path: "Plug-ins/X/X.rez", data: PLUGIN_REZ }]);
        expect(folder.fingerprint).toBe(top.fingerprint);
        // Beside "X b", the name "X.rez" sorts AFTER it ("." > " ") while the
        // folder "X" sorts BEFORE it: the same plug-ins load in another
        // order. The order is part of the load (which override wins, how
        // flag bits are allocated), so it is part of the fingerprint.
        const other = { path: "Plug-ins/X b.ndat", data: PLUGIN_MAP };
        const topFirst = await fp([{ path: "Plug-ins/X.rez", data: PLUGIN_REZ }, other]);
        const folderFirst = await fp([{ path: "Plug-ins/X/X.rez", data: PLUGIN_REZ }, other]);
        expect(topFirst.manifest.plugins.map(p => p.prefix)).toEqual(["nova", "X b", "X"]);
        expect(folderFirst.manifest.plugins.map(p => p.prefix)).toEqual(["nova", "X", "X b"]);
        expect(folderFirst.fingerprint).not.toBe(topFirst.fingerprint);
        expect(describeDataManifestDiff(diffDataManifests(folderFirst.manifest, topFirst.manifest)))
            .toEqual(["The same plug-ins, loaded in a different order."]);
    });

    it("names the plug-in and the resources that differ", async () => {
        const mac = await computeDataFingerprint(install("mac"), "");
        const changedMap = PLUGIN_MAP.slice();
        // Flip a byte of the wëap's data (the last resource data byte of
        // the map's data area is inside the 134-byte wëap).
        const dataOffset = new DataView(changedMap.buffer).getUint32(0);
        changedMap[dataOffset + 4 + 4 + 4 + 10] ^= 1;
        const changed = await computeDataFingerprint(new BlobDataSource([...novaFiles(),
            { path: "Plug-ins/Weapons.ndat", data: changedMap }]), "");
        expect(changed.fingerprint).not.toBe(mac.fingerprint);
        const typeLevel = diffDataManifests(changed.manifest, mac.manifest);
        expect(describeDataManifestDiff(typeLevel)).toEqual([
            "Weapons: its wëap resources differ"]);
        const resourceLevel = diffDataManifests(changed.manifest, mac.manifest,
            { mine: contentsByPrefix(changed), theirs: contentsByPrefix(mac) });
        expect(describeDataManifestDiff(resourceLevel)).toEqual([
            "Weapons: 1 resource differs (wëap 128)"]);
    });

    it("plans the files in the loader's order, under the loader's prefixes", async () => {
        const plan = await planDataFiles(new NodeDataSource(), FIXTURE);
        const handler = new IDSpaceHandler(FIXTURE);
        const report = await handler.getLoadReport();
        expect(plan.map(f => f.path)).toEqual([...report.readFiles]);
        expect([...new Set(plan.map(f => f.prefix))])
            .toEqual(["nova", ...await handler.getPluginPrefixOrder()]);
        expect(plan.some(f => f.path.endsWith(".mp3"))).toBeFalse();
    });

    it("merges a plug-in folder's files in load order, as the loader does", async () => {
        // "plug pack" holds pp1 and pp2, which both define wëap 153 (pp2
        // wins): the fingerprint's copy must be pp2's, the one the id
        // space keeps.
        const { contents } = await computeDataFingerprint(new NodeDataSource(), FIXTURE);
        const pack = contents.find(c => c.prefix === "plug pack")!;
        const weap153 = pack.resources.filter(r => r[0] === "wëap" && r[1] === 153);
        expect(weap153.length).toBe(1);
        expect(weap153[0][2]).toBe("Overwritten by pp2");
        const space = await new IDSpaceHandler(FIXTURE).getIDSpace();
        expect(space.wëap["plug pack:153"].name).toBe("Overwritten by pp2");
    });

    it("is the same from disk and from a browser's copy of the same files", async () => {
        for (const root of [FIXTURE, SYNTHETIC]) {
            const disk = await computeDataFingerprint(new NodeDataSource(), root);
            const browser = await computeDataFingerprint(blobSourceFromDirectory(root), "");
            expect(browser.fingerprint).withContext(root).toBe(disk.fingerprint);
        }
    });

    it("leaves out a plug-in that loads nothing", async () => {
        const base = await computeDataFingerprint(blobSourceFromDirectory(FIXTURE), "");
        const withMac = await computeDataFingerprint(new BlobDataSource([
            ...blobSourceFromDirectory(FIXTURE).entries(),
            { path: "Plug-ins/Old Mac Plug-in", data: new Uint8Array(0) }]), "");
        expect(withMac.fingerprint).toBe(base.fingerprint);
    });

    it("keeps the readable list short", () => {
        const plugin = (prefix: string) => ({ prefix, count: 1, digest: prefix, types: [] });
        const mine: DataManifest = { version: 2, plugins: ["nova", "a", "b", "c"].map(plugin) };
        const theirs: DataManifest = { version: 2, plugins: [plugin("nova")] };
        expect(describeDataManifestDiff(diffDataManifests(mine, theirs), { limit: 2 }))
            .toEqual(["Only you have: a, b, and 1 more"]);
    });
});
