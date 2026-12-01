import * as fs from "fs";
import * as path from "path";
import { BlobDataEntry, BlobDataSource } from "../src/data_source.js";

/**
 * What a browser would see after picking `dir`: every file's DATA FORK
 * (no resource forks), keyed by its path under `dir`, dotfiles included
 * (the loader filters them, as it does on disk). `readBytes` replaces how
 * a file's bytes are read (a spec can corrupt one).
 */
export function blobSourceFromDirectory(dir: string,
    { readBytes, only }: {
        readBytes?: (absolute: string, relative: string) => Uint8Array,
        /** Only this sub-folder of `dir` (its files keep their paths under `dir`). */
        only?: string,
    } = {}):
    BlobDataSource {
    const entries: BlobDataEntry[] = [];
    const walk = (absolute: string, relative: string) => {
        for (const name of fs.readdirSync(absolute)) {
            const childAbsolute = path.join(absolute, name);
            const childRelative = relative ? relative + "/" + name : name;
            if (fs.statSync(childAbsolute).isDirectory()) {
                walk(childAbsolute, childRelative);
            } else {
                const data = readBytes
                    ? readBytes(childAbsolute, childRelative)
                    : new Uint8Array(fs.readFileSync(childAbsolute));
                entries.push({ path: childRelative, data });
            }
        }
    };
    if (only !== undefined) {
        walk(path.join(dir, only), only);
    } else {
        walk(dir, "");
    }
    return new BlobDataSource(entries, "spec folder " + path.basename(dir));
}
