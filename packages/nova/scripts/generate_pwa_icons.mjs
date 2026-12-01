/**
 * Writes the installable app's icons (dist/icons/icon-192.png and
 * icon-512.png, named by src/pwa/manifest.webmanifest) from the 256x256
 * image in favicon.ico, so there is one icon to edit. Run by `npm run
 * build`. Chrome wants a 192 and a 512 icon to offer "Install".
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const ico = fs.readFileSync(path.join(root, 'favicon.ico'));

/** The largest 32-bit BMP image of the .ico, as RGBA rows top-down. */
function largestIcon(data) {
    const count = data.readUInt16LE(4);
    let best;
    for (let i = 0; i < count; i++) {
        const entry = 6 + 16 * i;
        const width = data[entry] || 256;
        const height = data[entry + 1] || 256;
        const bits = data.readUInt16LE(entry + 6);
        const offset = data.readUInt32LE(entry + 12);
        if (bits === 32 && (!best || width > best.width)) {
            best = { width, height, offset };
        }
    }
    if (!best) {
        throw new Error('favicon.ico has no 32-bit image');
    }
    const { width, height, offset } = best;
    if (data.readUInt32BE(offset) === 0x89504e47) {
        return PNG.sync.read(data.subarray(offset));
    }
    const headerSize = data.readUInt32LE(offset);
    const pixels = offset + headerSize;
    const png = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
        // BMP rows run bottom-up, BGRA.
        const row = pixels + (height - 1 - y) * width * 4;
        for (let x = 0; x < width; x++) {
            const from = row + x * 4;
            const to = (y * width + x) * 4;
            png.data[to] = data[from + 2];
            png.data[to + 1] = data[from + 1];
            png.data[to + 2] = data[from];
            png.data[to + 3] = data[from + 3];
        }
    }
    return png;
}

/** Bilinear resample of an RGBA PNG to size x size. */
function resize(source, size) {
    const out = new PNG({ width: size, height: size });
    const sx = source.width / size;
    const sy = source.height / size;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const fx = Math.min(source.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
            const fy = Math.min(source.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
            const x0 = Math.floor(fx), y0 = Math.floor(fy);
            const x1 = Math.min(source.width - 1, x0 + 1);
            const y1 = Math.min(source.height - 1, y0 + 1);
            const tx = fx - x0, ty = fy - y0;
            for (let c = 0; c < 4; c++) {
                const at = (xx, yy) => source.data[(yy * source.width + xx) * 4 + c];
                const top = at(x0, y0) * (1 - tx) + at(x1, y0) * tx;
                const bottom = at(x0, y1) * (1 - tx) + at(x1, y1) * tx;
                out.data[(y * size + x) * 4 + c] = Math.round(top * (1 - ty) + bottom * ty);
            }
        }
    }
    return out;
}

const icon = largestIcon(ico);
const outDir = path.join(root, 'dist', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const size of [192, 512]) {
    fs.writeFileSync(path.join(outDir, `icon-${size}.png`), PNG.sync.write(resize(icon, size)));
}
console.log(`PWA icons: ${outDir} (192, 512) from ${icon.width}px favicon`);
