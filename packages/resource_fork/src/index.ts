import { parseResourceFork, ResourceMap } from "./parse.js";

// see https://developer.apple.com/legacy/library/documentation/mac/pdf/MoreMacintoshToolbox.pdf#page=151
// for info on resource fork

export {
    decode_macroman, encode_macroman, isRez, parseResourceFork, readRez,
    Resource, ResourceMap,
} from "./parse.js";
export { buildResourceFork, buildRez, ResourceSpec } from "./write.js";

// node only. fs and path are imported lazily, so a browser bundle that
// imports this package for parseResourceFork never pulls them in (the
// bring-your-own-data parse worker, docs/byo_data.md).
async function readResourceFork(p: string, readResourceFork = true): Promise<ResourceMap> {
    const path = await import("path");
    let filePath: string;
    if (readResourceFork) {
        filePath = path.normalize(p + "/..namedfork/rsrc");
    }
    else {
        filePath = path.normalize(p);
    }

    const buffer = await readFile(filePath);
    return parseResourceFork(buffer);
}

async function readFile(filePath: string): Promise<ArrayBuffer> {
    const fs = await import("fs");
    return new Promise((fulfill, reject) => {
        fs.readFile(filePath, function(err, data) {
            if (err) {
                reject(err);
                return;
            }
            fulfill(data.buffer);
        });
    });
}


export { readResourceFork };
