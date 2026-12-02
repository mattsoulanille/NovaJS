import "jasmine";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { BlobDataEntry, BlobDataSource } from "../src/data_source.js";
import { computeDataFingerprint } from "../src/data_fingerprint.js";
import { NovaParse } from "../src/nova_parse.js";
import { blobSourceFromDirectory } from "./blob_source_from_disk.js";
import { resolveFixture } from "./fixtures.js";

// Not every file in a data folder is a plug-in (Matthew's library: "EV
// Haikus.gif" in a total conversion's Nova Files stranded him on an error).
// read_nova_file.ts readFileResources / id_space_handler.ts
// NOT_DATA_EXTENSIONS: a file with an obvious non-plug-in name is skipped
// silently; a file with no data-file extension is read from its data fork
// when that holds resources, from its resource fork only when the data fork
// is EMPTY (a Mac plug-in), and is otherwise not a plug-in. None of it is
// ever fatal, and none of it changes what the real plug-ins load.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolveFixture("IDSpaceHandlerTestFilesystem");
const TESTDATA = path.join(__dirname, "../../../resource_fork/testdata");
const PLUGIN_MAP = new Uint8Array(fs.readFileSync(path.join(TESTDATA, "test.ndat")));
const TEXT = new TextEncoder().encode("Thanks for playing! This is a readme, not a plug-in.\n".repeat(4));

function quiet(np: NovaParse): NovaParse {
    np.resourceNotFoundFunction = () => { };
    np.flagNamespaceWarn = () => { };
    np.controlBitNamespaceWarn = () => { };
    np.pluginOverrideLog = () => { };
    return np;
}

const base = () => blobSourceFromDirectory(FIXTURE).entries();
const junk: BlobDataEntry[] = [
    { path: "Nova Files/EV Haikus.gif", data: new Uint8Array([0x47, 0x49, 0x46, 0x38]) },
    { path: "Nova Files/Read Me", data: TEXT },
    { path: "Plug-ins/readme.txt", data: TEXT },
    { path: "Plug-ins/Screenshot.png", data: new Uint8Array(64) },
    { path: "Plug-ins/Pack.sit", data: new Uint8Array(64) },
    { path: "Plug-ins/Notes", data: TEXT },
    { path: "Plug-ins/Old Mac Plug-in", data: new Uint8Array(0) },
];

describe("files that are not plug-ins", () => {
    beforeEach(() => {
        spyOn(console, "info");
        spyOn(console, "warn");
    });

    it("never fail the load, even in Nova Files, and load nothing", async () => {
        const clean = quiet(new NovaParse("", false, undefined, new BlobDataSource(base())));
        const cluttered = quiet(new NovaParse("", false, undefined,
            new BlobDataSource([...base(), ...junk])));
        expect(await cluttered.ids).toEqual(await clean.ids);
        const report = await cluttered.loadReport;
        const skipped = new Map(report.skippedFiles.map(s => [s.path, s]));
        for (const name of ["Nova Files/EV Haikus.gif", "Nova Files/Read Me",
            "Plug-ins/readme.txt", "Plug-ins/Screenshot.png", "Plug-ins/Pack.sit",
            "Plug-ins/Notes"]) {
            expect(skipped.get(name)?.notAPlugin).withContext(name).toBeTrue();
        }
        // A Mac plug-in (empty data fork) is still the one to warn about.
        expect(skipped.get("Plug-ins/Old Mac Plug-in")?.resourceForkOnly).toBeTrue();
        expect(skipped.get("Plug-ins/Old Mac Plug-in")?.notAPlugin).toBeFalse();
    });

    it("leave the fingerprint of what loads unchanged", async () => {
        const clean = await computeDataFingerprint(new BlobDataSource(base()), "");
        const cluttered = await computeDataFingerprint(new BlobDataSource([...base(), ...junk]), "");
        expect(cluttered.fingerprint).toBe(clean.fingerprint);
    });

    it("but a file with resources and no extension is still a plug-in", async () => {
        const np = quiet(new NovaParse("", false, undefined, new BlobDataSource([
            ...base(), { path: "Plug-ins/Weapons Pack", data: PLUGIN_MAP }])));
        // Its wëap 128 overrides the fixture's stock one: written by it.
        const space = await np.idSpace;
        expect(space instanceof Error ? undefined : space.wëap["nova:128"].writerPrefix)
            .toBe("Weapons Pack");
        const fp = await computeDataFingerprint(new BlobDataSource([
            ...base(), { path: "Plug-ins/Weapons Pack", data: PLUGIN_MAP }]), "");
        expect(fp.manifest.plugins.map(p => p.prefix)).toContain("Weapons Pack");
        // ...and fingerprints exactly as its .ndat copy.
        const ndat = await computeDataFingerprint(new BlobDataSource([
            ...base(), { path: "Plug-ins/Weapons Pack.ndat", data: PLUGIN_MAP }]), "");
        expect(fp.fingerprint).toBe(ndat.fingerprint);
    });
});
