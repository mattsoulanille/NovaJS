import "jasmine";
import { PNG } from "pngjs";
import { encodePng } from "../src/png_encode.js";

/**
 * png_encode.ts: the images the parser serves decode to exactly the pixels
 * it was given (whatever the compressed bytes), as a well-formed 8-bit RGBA
 * PNG that a strict decoder (pngjs checks every chunk's CRC) accepts.
 */
describe("encodePng", function() {
    function pixels(width: number, height: number, seed: number): Uint8Array {
        const data = new Uint8Array(width * height * 4);
        let x = seed;
        for (let i = 0; i < data.length; i++) {
            // A small LCG: runs, noise and transparent pixels alike.
            x = (x * 1103515245 + 12345) >>> 0;
            data[i] = i % 4 === 3 ? ((x >>> 16) & 1 ? 255 : 0) : (x >>> 16) & 0xff;
        }
        return data;
    }

    for (const [width, height] of [[1, 1], [3, 7], [64, 64], [191, 13], [1920, 40]]) {
        it(`round-trips ${width}x${height} RGBA pixels`, async () => {
            const data = pixels(width, height, width * 31 + height);
            const file = await encodePng({ width, height, data });
            const decoded = PNG.sync.read(Buffer.from(file));
            expect([decoded.width, decoded.height]).toEqual([width, height]);
            expect(new Uint8Array(decoded.data)).toEqual(data);
        });
    }

    it("writes colour type 6, bit depth 8, no interlace, and no ancillary chunk", async () => {
        const file = new Uint8Array(await encodePng(
            { width: 2, height: 2, data: new Uint8Array(16).fill(200) }));
        const view = new DataView(file.buffer);
        expect([...file.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const chunks: string[] = [];
        for (let at = 8; at < file.length;) {
            const length = view.getUint32(at);
            chunks.push(String.fromCharCode(...file.subarray(at + 4, at + 8)));
            at += 12 + length;
        }
        expect(chunks).toEqual(["IHDR", "IDAT", "IEND"]);
        // IHDR data starts at 16: width, height, depth, colour type,
        // compression, filter method, interlace.
        expect([view.getUint32(16), view.getUint32(20), ...file.subarray(24, 29)])
            .toEqual([2, 2, 8, 6, 0, 0, 0]);
    });

    it("takes a Uint8ClampedArray (ppat and cicn pixels)", async () => {
        const data = new Uint8ClampedArray(pixels(5, 4, 9));
        const decoded = PNG.sync.read(Buffer.from(await encodePng({ width: 5, height: 4, data })));
        expect(new Uint8ClampedArray(decoded.data)).toEqual(data);
    });

    it("reads only width * height pixels of a longer buffer", async () => {
        const data = pixels(4, 4, 3);
        const decoded = PNG.sync.read(Buffer.from(
            await encodePng({ width: 4, height: 2, data })));
        expect(new Uint8Array(decoded.data)).toEqual(data.subarray(0, 32));
    });

    it("rejects too few pixels", async () => {
        await expectAsync(encodePng({ width: 4, height: 4, data: new Uint8Array(10) }))
            .toBeRejectedWithError(/10 bytes of pixels for 4x4/);
    });
});
