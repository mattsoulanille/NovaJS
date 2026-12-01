import "jasmine";
import * as path from "path";
import {
    basenamePath, extnamePath, joinPath, normalizePath,
    relativePath,
} from "../src/posix_path.js";

// The loader joins and splits paths with posix_path.ts instead of node's
// `path` so it runs in a browser (bring-your-own data). Its results must be
// node's exactly, or a plug-in's namespace prefix (pluginBaseName, which
// strips one extension) or its override-report name would differ between
// the server and a browser loading the same files.
describe("posix_path", () => {
    const samples = [
        "", ".", "..", "/", "//", "a", "a/", "a//b", "/a/b/", "a/./b", "a/../b",
        "../a", "/../a", "a/b/../../..", "Nova Files", "Plug-ins/arpia/ARPIA2 - Data 1",
        "X 1.0", "X 1.0.ndat", "Music.mp3", ".DS_Store", "a/.hidden", "a.", "a..",
        "...", "a/b.c/d", "Foo.REZ", "/srv/Nova_Data/Plug-ins/Star Wars Mod",
        "HypergatePassv1.0", "sp ace/na.me.plug",
    ];

    it("normalizes like path.posix.normalize", () => {
        for (const p of samples) {
            expect(normalizePath(p)).withContext(JSON.stringify(p))
                .toBe(path.posix.normalize(p));
        }
    });

    it("joins like path.posix.join", () => {
        for (const a of samples) {
            for (const b of ["", "x", "Plug-ins", "../y", "/z", "a/b/"]) {
                expect(joinPath(a, b)).withContext(JSON.stringify([a, b]))
                    .toBe(path.posix.join(a, b));
            }
        }
        expect(joinPath()).toBe(path.posix.join());
    });

    it("takes basename and extname like path.posix", () => {
        for (const p of samples) {
            expect(basenamePath(p)).withContext("basename " + JSON.stringify(p))
                .toBe(path.posix.basename(p));
            expect(extnamePath(p)).withContext("extname " + JSON.stringify(p))
                .toBe(path.posix.extname(p));
        }
    });

    it("relativizes a path inside a directory like path.posix.relative", () => {
        const pairs: [string, string][] = [
            ["/srv/Nova_Data/Plug-ins", "/srv/Nova_Data/Plug-ins/arpia/ARPIA2 - Data 1"],
            ["Plug-ins", "Plug-ins/Nuke.rez"],
            ["/a/b", "/a/b"],
            ["/a/b/", "/a/b/c"],
            ["a", "a/b/c/"],
        ];
        for (const [from, to] of pairs) {
            expect(relativePath(from, to)).withContext(JSON.stringify([from, to]))
                .toBe(path.posix.relative(from, to));
        }
    });
});
