import { PNG } from "pngjs";

/**
 * QuickTime's "Animation" codec ('rle '), 16-bit (RGB 555) only: the one
 * key frame a PICT embeds (Ashen Galaxy's title slide strips, PICT
 * 8030-8032). The format, from the QuickTime documentation of the codec
 * and FFmpeg's qtrle decoder (the layout, not its code):
 *
 *   uint32  chunk size (its top byte may carry flags)
 *   uint16  header; when it has 0x0008: uint16 starting line, 2 bytes
 *           unused, uint16 line count, 2 bytes unused (else every line)
 *   per line: uint8 skip (pixels to skip + 1), then codes (int8):
 *            0  -> uint8 skip (+1) again; -1 -> the line ends;
 *            n > 0 -> n literal pixels; n < -1 -> one pixel, -n times.
 *   pixels: big-endian 0RRRRRGGGGGBBBBB.
 *
 * Pixels the frame never sets stay transparent black. Other depths throw.
 */
export function decodeQtAnimation(d: DataView, width: number, height: number,
    depth: number): PNG {
    if (depth !== 16) {
        throw new Error(`Unsupported QuickTime Animation depth ${depth}`);
    }
    const png = new PNG({ width, height });
    png.data.fill(0);
    let pos = 4; // chunk size
    const header = d.getUint16(pos);
    pos += 2;
    let line = 0;
    let lines = height;
    if (header & 0x0008) {
        line = d.getUint16(pos);
        lines = d.getUint16(pos + 4);
        pos += 8;
    }
    const put = (x: number, y: number, rgb: number) => {
        if (x < 0 || x >= width || y < 0 || y >= height) {
            return;
        }
        const i = (y * width + x) * 4;
        // 5 bits to 8: the top bits repeated in the low ones.
        const r = (rgb >> 10) & 0x1F;
        const g = (rgb >> 5) & 0x1F;
        const b = rgb & 0x1F;
        png.data[i] = (r << 3) | (r >> 2);
        png.data[i + 1] = (g << 3) | (g >> 2);
        png.data[i + 2] = (b << 3) | (b >> 2);
        png.data[i + 3] = 0xFF;
    };
    for (let y = line; y < line + lines && pos < d.byteLength; y++) {
        let x = d.getUint8(pos++) - 1;
        for (;;) {
            const code = d.getInt8(pos++);
            if (code === -1) {
                break;
            }
            if (code === 0) {
                x += d.getUint8(pos++) - 1;
            } else if (code > 0) {
                for (let n = 0; n < code; n++, pos += 2) {
                    put(x++, y, d.getUint16(pos));
                }
            } else {
                const rgb = d.getUint16(pos);
                pos += 2;
                for (let n = 0; n < -code; n++) {
                    put(x++, y, rgb);
                }
            }
        }
    }
    return png;
}
