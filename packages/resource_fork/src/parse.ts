/**
 * Browser-safe resource-fork parsing: no fs/path here. index.ts adds the
 * node-only readResourceFork on top.
 */
import { unpack } from "./struct.js";

// see https://developer.apple.com/legacy/library/documentation/mac/pdf/MoreMacintoshToolbox.pdf#page=151
// for info on resource fork

type ResourceMap = {
    [index: string]: // resource type
    {
        [index: number]: // id
        Resource
    }
}

export function isRez(dataView: DataView): boolean {
    const header = unpack('<cccc', dataView)[0].join('');
    return header === 'BRGR';
}


interface RezOffset {
    offset: number,
    size: number,
}

interface RezMapHeader {
    numTypes: number,
}

interface RezTypeInfo {
    resType: string,
    offset: number,
    quantity: number,
}

interface RezResourceInfo {
    index: number,
    resType: string,
    id: number,
    name: string;
}

/**
 * Read a rez file and return a resource fork dataview
 *
 * Adapted from https://andrews05.github.io/evstuff/sources/plugconvert.c
 */
export function readRez(dataView: DataView): ResourceMap {
    let pos: number = 0;
    const [[h1, h2, h3, h4, version], newPos] = unpack('<ccccII', dataView);
    pos = newPos;
    const header = h1 + h2 + h3 + h4;
    if (version !== 1 || header !== 'BRGR') {
        throw new Error('Invalid rez format');
    }

    let firstIndex, numEntries: number
    [[firstIndex, numEntries], pos] = unpack('<xxxxII', dataView, pos);
    const numResources = numEntries - 1;

    const offsets: RezOffset[] = [];
    const resourceData: DataView[] = [];
    for (let i = 0; i < numEntries; i++) {
        let offset, size: number;
        [[offset, size], pos] = unpack('<III', dataView, pos);
        const resData = new DataView(dataView.buffer,
                                     dataView.byteOffset + offset, size)
        offsets.push({offset, size});
        resourceData.push(resData);
    }

    let numTypes: number;
    // Seek to the last resource's offset
    pos = offsets[numResources].offset;
    [[, numTypes], pos] = unpack('>II', dataView, pos);

    const resources: ResourceMap = {};
    pos += 12 * numTypes; // Skip the RezTypeInfo map since we don't need it
    // const resourceTypes: RezTypeInfo[] = []
    // for (let i = 0; i < numTypes; i++) {
    //     const res = unpack('>BBBBII', dataView, pos);
    //     pos = res[1];
    //     const [c1, c2, c3, c4, offset, quantity] = res[0];
    //     const resType = decode_macroman([c1, c2, c3, c4]);
    //     resourceTypes.push({resType, offset, quantity});
    // }
    
    const resourceInfos: RezResourceInfo[] = [];
    for (let i = 0; i < numResources; i++) {
        //let [index, id]: [number, number];
        //let [resType, name]: [string, string];
        // Resource ids are SIGNED 16-bit (Inside Macintosh, "Resource
        // Manager": ResID is a short; -16455 is the custom-icon icns every
        // Finder-decorated plug-in carries). Reading them unsigned mapped
        // -1 to 65535 and so on, so nothing may key on id >= 32768.
        const [[index, c1, c2, c3, c4, id], newPos] = unpack('>IBBBBh', dataView, pos);
        pos = newPos;
        const resType = decode_macroman([c1, c2, c3, c4]);

        // Read name as a max 256 byte null terminated string.
        const nameList: number[] = [];
        for (let i = 0; i < 256; i++) {
            const val = dataView.getUint8(pos);
            if (val === 0) {
                pos += 256 - i;
                break;
            }
            pos++;
            nameList.push(val);
        }
        const name = decode_macroman(nameList);
        resourceInfos.push({id, index, name, resType});

        if (!resources.hasOwnProperty(resType)) {
            resources[resType] = {};
        }
        // Entry indices count from the header's firstIndex (usually 1, not
        // always: White Dwarf's Nova Titles .rez files start elsewhere).
        resources[resType][id] = new Resource(resType, id, name,
            resourceData[index - firstIndex]);
    }

    return resources;
}

/**
 * Parses resource-fork-format bytes (a Mac resource fork, or a file whose
 * data fork holds one), or a .rez container, into a ResourceMap. Pure:
 * usable in the browser (a File's bytes) as well as by readResourceFork.
 */
export function parseResourceFork(buffer: ArrayBuffer): ResourceMap {
    const dataView = new DataView(buffer);

    if (isRez(dataView)) {
        return readRez(dataView);
    }

    const resources: ResourceMap = {};

    // Offset and length of resource data and resource map
    const o_data = dataView.getUint32(0);
    const o_map = dataView.getUint32(1 * 4);
    const l_data = dataView.getUint32(2 * 4);
    const l_map = dataView.getUint32(3 * 4);

    // Verify that the file is actually in resource fork format
    if (o_data !== dataView.getUint32(o_map) ||
        o_map !== dataView.getUint32(o_map + 4) ||
        l_data !== dataView.getUint32(o_map + 8) ||
        l_map !== dataView.getUint32(o_map + 12)) {
        throw new Error("Not a valid resourceFork file");
    }

    // Get resource map
    const resource_data = new DataView(buffer, o_data, l_data);
    const resource_map = new DataView(buffer, o_map, l_map);

    // Get type and name list
    // Make sure to account for the resource map's byteOffset
    const o_type_list = resource_map.getUint16(24) + resource_map.byteOffset;
    const o_name_list = resource_map.getUint16(26) + resource_map.byteOffset;
    const type_list = new DataView(buffer, o_type_list, o_name_list - o_type_list);
    const name_list = new DataView(buffer, o_name_list); // continues to end of buffer

    // Type List
    // 2 bytes: Number of resource types in the map minus 1 (no one uses resource fork without using at
    // least one resource, so they get an extra type by doing this)
    const n_types = (type_list.getUint16(0) + 1) & 0xffff; // keep within uint16


    //this.resources = {};

    // read each resource
    for (let i = 0; i < n_types; i++) {
        const resource_type_array =
            [type_list.getUint8(2 + 8 * i),
            type_list.getUint8(3 + 8 * i),
            type_list.getUint8(4 + 8 * i),
            type_list.getUint8(5 + 8 * i)];

        const resource_type = decode_macroman(resource_type_array);

        const quantity = type_list.getUint16(6 + 8 * i) + 1;
        const offset = type_list.getUint16(8 + 8 * i);


        if (resources.hasOwnProperty(resource_type)) {
            throw Error("Duplicate resource type " + resource_type);
        }
        resources[resource_type] = [];

        for (let j = 0; j < quantity; j++) {
            const resType = resource_type;
            // Signed, like readRez above: a Mac ResID is a short.
            const resId = type_list.getInt16(offset + 12 * j);
            let resName: string;

            const o_name = type_list.getUint16(offset + 12 * j + 2);
            if (o_name == 0xffff) {
                resName = "";
            }
            else {
                const name_len = name_list.getUint8(o_name);
                const current_name_list = [];
                for (let k = 0; k < name_len; k++) {
                    current_name_list.push(name_list.getUint8(o_name + 1 + k));
                }
                resName = decode_macroman(current_name_list);
            }


            //const attrs = this.type_list.getUint8(offset + 12*j + 4);

            const tmsb = type_list.getUint8(offset + 12 * j + 5);
            const t = type_list.getUint16(offset + 12 * j + 6);

            const o_rdat = (tmsb << 16) + t;
            const l_rdat = resource_data.getUint32(o_rdat);
            const resData = new DataView(buffer,
                resource_data.byteOffset + o_rdat + 4,
                l_rdat);

            const res = new Resource(resType, resId, resName, resData);
            resources[resource_type][res.id] = res;
        }
    }
    return resources;
}


// see https://gist.github.com/jrus/3113240
export function decode_macroman(mac_roman_bytearray: Array<number>): string {
    let byte, char_array, idx;
    const high_chars_unicode = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü\n†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø\n¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ\n‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ'.replace(/\n/g, '');

    char_array = (function() {
        let i, ref, results;
        results = [];
        for (idx = i = 0, ref = mac_roman_bytearray.length; 0 <= ref ? i < ref : i > ref; idx = 0 <= ref ? ++i : --i) {
            byte = mac_roman_bytearray[idx];
            if (byte < 0x80) {
                results.push(String.fromCharCode(byte));
            } else {
                results.push(high_chars_unicode.charAt(byte - 0x80));
            }
        }
        return results;
    })();
    return char_array.join('');
}

/**
 * The inverse of decode_macroman, for writing resource forks (write.ts).
 * Built from the decoder so the two can never disagree.
 */
export function encode_macroman(text: string): number[] {
    if (macRomanByChar === null) {
        macRomanByChar = new Map();
        for (let byte = 0x80; byte <= 0xff; byte++) {
            macRomanByChar.set(decode_macroman([byte]), byte);
        }
    }
    const bytes: number[] = [];
    for (const char of text) {
        const code = char.charCodeAt(0);
        if (code < 0x80) {
            bytes.push(code);
            continue;
        }
        const byte = macRomanByChar.get(char);
        if (byte === undefined) {
            throw new Error(`"${char}" has no MacRoman encoding`);
        }
        bytes.push(byte);
    }
    return bytes;
}
let macRomanByChar: Map<string, number> | null = null;

class Resource {
    readonly data: DataView;
    readonly type: string;
    readonly id: number;
    readonly name: string;
    constructor(resourceType: string, id: number, name: string, data: DataView) {
        this.type = resourceType;
        this.id = id;
        this.name = name;
        this.data = data;
    }
    get shortArray() {
        const arr = [];
        for (let i = 0; i < this.data.byteLength; i++) {
            arr.push(this.data.getUint8(i));
        }
        return arr;
    }
    get hexString() {
        // for conveniently viewing the data
        const hexArr = this.shortArray.map(function(n) {
            let hex = n.toString(16);
            if (hex.length === 1) {
                hex = "0" + hex;
            }
            return hex;

        });
        return hexArr.join(" ");
    }

    get shortString() {
        const shortArr = this.shortArray;
        return shortArr.map(function(n) {
            return n.toString();
        }).join(" ");
    }

    get intArray() {
        const arr = [];
        for (let i = 0; i < this.data.byteLength; i += 2) {
            arr.push(this.data.getUint16(i));
        }
        return arr;
    }
    get intString() {
        const intArr = this.intArray;
        return intArr.map(function(n) {
            return n.toString();
        }).join(" ");
    }

}

export { Resource, ResourceMap };
