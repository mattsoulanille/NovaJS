/**
 * The sprites a 3D model stands in for, layer by layer, for the import tool
 * (model_tool.mjs).
 */
import { NovaParse } from 'novaparse/nova_parse';
import { sha256Hex } from 'novaparse/data_fingerprint';
import { PNG } from 'pngjs';

/** Which sheet of a shän is which glow of a model. */
const LAYER_IMAGES = { thrust: 'glowImage', lights: 'lightImage', weapon: 'weapImage' };
const KINDS = { ship: 'Ship', weapon: 'Weapon', stellar: 'Planet' };

/** The stock data alone: a plug-in may replace the sheet a model is for. */
export function stockData(dataPath) {
    return new NovaParse(dataPath, false,
        { novaFiles: 'Nova Files', novaPlugins: null });
}

/** What `entry` ({ ship | weapon | stellar: stock id }) names. */
export async function readStock(nova, entry) {
    const kind = Object.keys(KINDS).find(k => entry[k] !== undefined);
    if (!kind) {
        return undefined; // Something new.
    }
    const data = await nova.data[KINDS[kind]].get(`nova:${entry[kind]}`);
    const { images, animationMode: mode } = data.animation;
    const base = await readSheet(nova, images.baseImage);
    const resource = (await nova.idSpace).rlëD[images.baseImage.id];
    const bytes = resource?.data;
    const { normal, left, right } = images.baseImage.frames;
    const total = base.frames.length;

    const stock = {
        kind, name: data.name.replace(/;.*/, ''), sheet: images.baseImage.id,
        number: Number(images.baseImage.id.split(':')[1]),
        hash: bytes && (await sha256Hex(new Uint8Array(
            bytes.buffer, bytes.byteOffset, bytes.byteLength))).slice(0, 16),
        frames: kind !== 'stellar' ? (data.spinFrameInterval > 0 ? 'loop' : 'headings')
            : total < 2 ? 'static'
                : data.gate?.kind === 'hypergate' ? 'gate' : 'loop',
        // Sprites in a full turn; the sets of them there are.
        headings: normal.length, sets: 1, banks: false, clip: undefined, layers: [],
    };
    if (stock.frames !== 'headings') {
        stock.headings = 1;
        stock.sets = total;
        stock.clip = stock.frames === 'loop' ? 'loop' : undefined;
    }
    const alt = images.altImage && await readSheet(nova, images.altImage);
    if (stock.frames === 'headings' && kind === 'ship') {
        stock.banks = Boolean(left && right && right.start + right.length <= total);
        if (mode && mode.purpose !== 'keyCarried') {
            stock.clip = mode.purpose === 'folding' ? 'fold' : 'loop';
            stock.sets = Math.max(Math.floor(total / stock.headings),
                alt ? Math.floor(alt.frames.length / stock.headings) : 1);
        } else if (alt) {
            stock.clip = 'loop';
            stock.sets = Math.floor(alt.frames.length / stock.headings);
        }
    }
    const glows = {};
    for (const [layer, image] of Object.entries(LAYER_IMAGES)) {
        if (images[image]) {
            glows[layer] = await readSheet(nova, images[image]);
            stock.layers.push(layer);
        }
    }

    /** `sheet`'s frame at a heading of a set; the first set's where the
     * sheet does not have so many. */
    const frame = (sheet, heading, set) =>
        sheet.frames[set * stock.headings + heading] ?? sheet.frames[heading];
    /** One picture of the hull (`{ w, h, rgba }`): `set` is 0 for level, 1
     * for left and 2 for right on a banking ship. */
    stock.hull = (heading, set = 0) => {
        const own = frame(base, heading, set);
        return alt ? over(own, frame(alt, heading, set)) : own;
    };
    stock.glow = (layer, heading, set = 0) =>
        glows[layer] && frame(glows[layer], heading, set);
    /** Which pixels of the hull are there. */
    stock.mask = (heading, set = 0) => {
        const { w, h, rgba } = stock.hull(heading, set);
        const on = new Uint8Array(w * h);
        for (let i = 0; i < on.length; i++) {
            // A ship's unlit side is black but there; a shot's sheet is a
            // glow on black, which is not.
            on[i] = rgba[4 * i + 3] > 127 && (kind !== 'weapon'
                || rgba[4 * i] + rgba[4 * i + 1] + rgba[4 * i + 2] > 24) ? 1 : 0;
        }
        return { w, h, on };
    };
    stock.masks = set => Array.from({ length: stock.headings },
        (_, heading) => stock.mask(heading, set));
    return stock;
}

async function readSheet(nova, image) {
    const { frames } = await nova.data.SpriteSheetFrames.get(image.id);
    const png = PNG.sync.read(Buffer.from(
        await nova.data.SpriteSheetImage.get(image.id)));
    return {
        frames: Object.values(frames).map(({ frame: { x, y, w, h } }) => {
            const rgba = new Uint8ClampedArray(w * h * 4);
            for (let row = 0; row < h; row++) {
                const at = 4 * ((y + row) * png.width + x);
                rgba.set(png.data.subarray(at, at + 4 * w), 4 * row * w);
            }
            return { w, h, rgba };
        }),
    };
}

/** `top` drawn over `bottom`, centre on centre. */
function over(bottom, top) {
    const w = Math.max(bottom.w, top.w), h = Math.max(bottom.h, top.h);
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (const { w: fw, h: fh, rgba: from } of [bottom, top]) {
        const [dx, dy] = [(w - fw) >> 1, (h - fh) >> 1];
        for (let y = 0; y < fh; y++) {
            for (let x = 0; x < fw; x++) {
                const at = 4 * (y * fw + x);
                if (from[at + 3] > 127) {
                    rgba.set(from.subarray(at, at + 4),
                        4 * ((y + dy) * w + x + dx));
                }
            }
        }
    }
    return { w, h, rgba };
}
