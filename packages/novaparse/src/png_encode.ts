/**
 * ============================================================================
 * Encoding the converted images (sprite sheets, PICTs, cicns, ppats) as PNG
 * ============================================================================
 *
 * Every image the parser serves is an 8-bit RGBA PNG. They used to be
 * written by pngjs's `PNG.sync.write`, which tries all five PNG row filters
 * on every row and keeps the best (adaptive filtering), then deflates at
 * level 9 — in pure JavaScript in a browser (the bring-your-own-data parse
 * worker, docs/byo_data.md). For SuperNova Graphics' sprite sheets (up to
 * 96 MB of pixels each) that was ~75% of entering a system: about 15 s of
 * the parse worker's 20 s (2026-12-02 profile).
 *
 * This writer uses filter 0 ("none") on every row and the platform's own
 * zlib through CompressionStream (native in browsers and node 18+). On the
 * sprite sheets it is ~4x faster in node and ~20x in a browser, and the
 * files come out SMALLER (Manticore 14102: 3.85 MB against pngjs's 4.52):
 * the sprites are runs of identical 15-bit colours and transparency, which
 * deflate finds without a filter, while the filters' differences break the
 * runs up. Title PICTs come out the same size.
 *
 * The decoded pixels are exactly the input (PNG is lossless): colour type 6
 * (RGBA), bit depth 8, no interlace, no gamma or other ancillary chunk —
 * what pngjs wrote for a new PNG. Only the compressed bytes differ.
 */

/** Pixels to encode: `width * height` RGBA quadruplets, row-major. */
export interface RgbaImage {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array | Uint8ClampedArray;
}

/**
 * A blank (transparent black) image: what the parser decodes sprite frames
 * into. A plain object, not a pngjs `PNG`: constructing one of those sets
 * up a stream parser and a deflater per frame (pako's window allocation
 * alone was 1.3 s of SuperNova Graphics' Enter Ship in a browser), and a
 * sheet has up to 1296 frames.
 */
export function blankRgbaImage(width: number, height: number):
    { width: number, height: number, data: Uint8Array } {
    return { width, height, data: new Uint8Array(width * height * 4) };
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array, start: number, end: number): number {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            }
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = start; i < end; i++) {
        crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** zlib-wrapped deflate (RFC 1950), what an IDAT chunk holds. */
async function zlibDeflate(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream()
        .pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One chunk: length, type, data, CRC over type + data. */
function writeChunk(out: Uint8Array, view: DataView, at: number, type: string,
    data: Uint8Array): number {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) {
        out[at + 4 + i] = type.charCodeAt(i);
    }
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    return at + 12 + data.length;
}

/** `image` as an 8-bit RGBA PNG file. */
export async function encodePng(image: RgbaImage): Promise<ArrayBuffer> {
    const { width, height, data } = image;
    const stride = width * 4;
    if (data.length < stride * height) {
        throw new Error(`encodePng: ${data.length} bytes of pixels for ${width}x${height}`);
    }
    // Each row: filter type 0, then the row's pixels unchanged.
    const raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    }
    const idat = await zlibDeflate(raw);

    const header = new Uint8Array(13);
    const headerView = new DataView(header.buffer);
    headerView.setUint32(0, width);
    headerView.setUint32(4, height);
    header[8] = 8; // bit depth
    header[9] = 6; // colour type: RGBA
    // compression 0, filter method 0, no interlace

    const out = new Uint8Array(SIGNATURE.length + (12 + 13) + (12 + idat.length) + 12);
    const view = new DataView(out.buffer);
    out.set(SIGNATURE, 0);
    let at = writeChunk(out, view, SIGNATURE.length, "IHDR", header);
    at = writeChunk(out, view, at, "IDAT", idat);
    writeChunk(out, view, at, "IEND", new Uint8Array(0));
    return out.buffer;
}
