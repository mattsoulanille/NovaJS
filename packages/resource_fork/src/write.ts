/**
 * Encodes resources into the classic Mac resource-fork format that
 * parse.ts reads (Inside Macintosh: More Macintosh Toolbox, "Resource
 * Manager", "Format of a Resource Fork"). Test fixtures use it to build
 * plug-in files with exactly the resources (and defects) a spec needs,
 * instead of checking in opaque binaries.
 */
import { encode_macroman } from "./parse.js";

export interface ResourceSpec {
    /** Four-character type, e.g. "wëap" (MacRoman-encodable). */
    type: string;
    /** Signed 16-bit resource id. */
    id: number;
    name?: string;
    data: ArrayLike<number>;
}

export interface BuildResourceForkOptions {
    /**
     * Where resource data starts. The default, 16, puts it right after the
     * header (the most compact legal fork). The Mac Resource Manager itself
     * writes 256: the 16-byte header, then 240 reserved bytes (112 for the
     * system, 128 for the application), then the data. EV Nova's own pilot
     * files use 256, so writers that hand a file to the original game do too.
     */
    dataOffset?: number;
}

export function buildResourceFork(resources: ResourceSpec[],
    options: BuildResourceForkOptions = {}): ArrayBuffer {
    // Resource data: a 4-byte length then the bytes, in input order.
    const dataOffsets: number[] = [];
    const dataBytes: number[] = [];
    for (const { data } of resources) {
        dataOffsets.push(dataBytes.length);
        pushUint32(dataBytes, data.length);
        for (let i = 0; i < data.length; i++) {
            dataBytes.push(data[i] & 0xff);
        }
    }

    // Group by type, keeping first-appearance order of types.
    const byType = new Map<string, number[]>();
    resources.forEach((resource, index) => {
        let list = byType.get(resource.type);
        if (!list) {
            list = [];
            byType.set(resource.type, list);
        }
        list.push(index);
    });

    // Name list: Pascal strings, offsets relative to the list start.
    const nameBytes: number[] = [];
    const nameOffsets = resources.map(({ name }) => {
        if (!name) {
            return 0xffff;
        }
        const encoded = encode_macroman(name);
        if (encoded.length > 255) {
            throw new Error(`Resource name "${name}" is too long`);
        }
        const offset = nameBytes.length;
        if (offset >= 0xffff) {
            throw new Error("Resource name offset exceeds the 16-bit format (0xffff means unnamed)");
        }
        nameBytes.push(encoded.length);
        for (const byte of encoded) {
            nameBytes.push(byte);
        }
        return offset;
    });

    // Type list: count-1, then 8 bytes per type (type, count-1, offset of
    // its reference list relative to the type list), then the reference
    // lists (12 bytes per resource).
    const typeList: number[] = [];
    pushUint16(typeList, byType.size - 1);
    let refListOffset = 2 + 8 * byType.size;
    for (const [type, indices] of byType) {
        const encoded = encode_macroman(type);
        if (encoded.length !== 4) {
            throw new Error(`Resource type "${type}" must be 4 bytes`);
        }
        typeList.push(...encoded);
        pushUint16(typeList, indices.length - 1);
        pushUint16(typeList, refListOffset);
        refListOffset += 12 * indices.length;
    }
    for (const indices of byType.values()) {
        for (const index of indices) {
            pushInt16(typeList, resources[index].id);
            pushUint16(typeList, nameOffsets[index]);
            typeList.push(0); // attributes
            const dataOffset = dataOffsets[index];
            if (dataOffset > 0xffffff) {
                throw new Error("Resource data offset exceeds 24 bits");
            }
            typeList.push((dataOffset >> 16) & 0xff);
            pushUint16(typeList, dataOffset & 0xffff);
            pushUint32(typeList, 0); // handle (runtime only)
        }
    }

    // Map: a copy of the header, next-map handle (4), file ref (2),
    // attributes (2), then the type list and name list offsets.
    const headerLength = 16;
    const typeListOffset = 28;
    const nameListOffset = typeListOffset + typeList.length;
    if (nameListOffset > 0xffff) {
        throw new Error("Resource name list offset exceeds 16 bits");
    }
    const mapLength = nameListOffset + nameBytes.length;
    const dataOffset = options.dataOffset ?? headerLength;
    if (dataOffset < headerLength) {
        throw new Error(`dataOffset must be at least ${headerLength}`);
    }
    const mapOffset = dataOffset + dataBytes.length;

    const header: number[] = [];
    pushUint32(header, dataOffset);
    pushUint32(header, mapOffset);
    pushUint32(header, dataBytes.length);
    pushUint32(header, mapLength);

    const map: number[] = [...header, 0, 0, 0, 0, 0, 0, 0, 0];
    pushUint16(map, typeListOffset);
    pushUint16(map, nameListOffset);

    // Copied with set(), not spread: a whole data file (megabytes) is far
    // past the engine's argument-count limit.
    const out = new Uint8Array(mapOffset + map.length + typeList.length
        + nameBytes.length);
    out.set(header, 0);
    out.set(dataBytes, dataOffset);
    out.set(map, mapOffset);
    out.set(typeList, mapOffset + map.length);
    out.set(nameBytes, mapOffset + map.length + typeList.length);
    return out.buffer;
}

/**
 * Encodes resources into the Windows .rez container that readRez reads. Its
 * offsets have 32 bits, so unlike a resource fork (16 MB of data) it has room
 * for large resources.
 */
export function buildRez(resources: readonly ResourceSpec[]): ArrayBuffer {
    const encode = (text: string, what: string, fits: (n: number) => boolean) => {
        const bytes = encode_macroman(text);
        if (!fits(bytes.length) || bytes.includes(0)) {
            throw new Error(`"${text}" cannot be ${what}`);
        }
        return bytes;
    };
    // The map lists the resources type by type; the data goes in that order.
    const byType = new Map<string, ResourceSpec[]>();
    for (const resource of resources) {
        const list = byType.get(resource.type);
        if (list) {
            list.push(resource);
        } else {
            byType.set(resource.type, [resource]);
        }
    }
    const sorted = [...byType.values()].flat();
    const mapName = [...encode_macroman("resource.map"), 0];
    const entries = sorted.length + 1; // The last is the map.
    const dataStart = 24 + 12 * entries + mapName.length;
    const mapStart = sorted.reduce((sum, r) => sum + r.data.length, dataStart);
    const mapLength = 8 + 12 * byType.size + 266 * sorted.length;
    const out = new Uint8Array(mapStart + mapLength);
    const view = new DataView(out.buffer);

    out.set(encode_macroman("BRGR"), 0);
    [1, dataStart - 12, 1, 1 /* the first entry's index */, entries]
        .forEach((value, i) => view.setUint32(4 + 4 * i, value, true));
    let offset = dataStart;
    sorted.forEach(({ data }, i) => {
        view.setUint32(24 + 12 * i, offset, true);
        view.setUint32(28 + 12 * i, data.length, true);
        out.set(data, offset);
        offset += data.length;
    });
    const mapEntry = 24 + 12 * sorted.length;
    view.setUint32(mapEntry, mapStart, true);
    view.setUint32(mapEntry + 4, mapLength, true);
    view.setUint32(mapEntry + 8, 24 + 12 * sorted.length, true);
    out.set(mapName, mapEntry + 12);

    // The map is big-endian: types (type, where its list starts, how many),
    // then resources (entry index, type, id, 256 bytes of name).
    view.setUint32(mapStart, 8);
    view.setUint32(mapStart + 4, byType.size);
    let typeAt = mapStart + 8;
    let infoAt = typeAt + 12 * byType.size;
    let index = 1;
    for (const [type, list] of byType) {
        const typeBytes = encode(type, "a resource type", n => n === 4);
        out.set(typeBytes, typeAt);
        view.setUint32(typeAt + 4, infoAt - mapStart);
        view.setUint32(typeAt + 8, list.length);
        typeAt += 12;
        for (const { id, name } of list) {
            if (!Number.isInteger(id) || id < -0x8000 || id > 0x7fff) {
                throw new Error(`Resource id ${id} is not a signed 16-bit number`);
            }
            view.setUint32(infoAt, index++);
            out.set(typeBytes, infoAt + 4);
            view.setInt16(infoAt + 8, id);
            out.set(encode(name ?? "", "a resource name", n => n <= 255), infoAt + 10);
            infoAt += 266;
        }
    }
    return out.buffer;
}

function pushUint16(out: number[], value: number) {
    out.push((value >> 8) & 0xff, value & 0xff);
}

function pushInt16(out: number[], value: number) {
    pushUint16(out, value & 0xffff);
}

function pushUint32(out: number[], value: number) {
    out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff,
        (value >>> 8) & 0xff, value & 0xff);
}
