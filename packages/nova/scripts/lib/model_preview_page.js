/**
 * The page half of the model preview (model_preview.mjs): draws a model
 * with the game's own renderer beside its sprites, and measures how the two
 * compare.
 */
import { createModelRenderer } from '/model_renderer_bundle.js';

const canvas = document.createElement('canvas');
const gl = canvas.getContext('webgl2', { alpha: true, antialias: false });
if (!gl) {
    throw new Error('this browser has no WebGL 2');
}
const renderer = createModelRenderer(gl, canvas, () => { });

const linear = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => linear(v));
const light = (rgba, i) => 0.2126 * LINEAR[rgba[i]] + 0.7152 * LINEAR[rgba[i + 1]]
    + 0.0722 * LINEAR[rgba[i + 2]];

/**
 * job: { model (url), data (ModelData), room (pixels a side for the sprites),
 *   rows: [{ label, cells: [{ pose, layer?, sprites? }] }],
 *   hull: [{ pose, sprite }], glows: { layer: [{ pose, sprite }] },
 *   loop? (the pose to play the loop in) }
 * `sprite`s are `{ w, h, rgba }` with rgba in base64; a cell's are drawn one
 * over the other, the second added.
 */
window.previewModel = async job => {
    const { cell, draw } = await open(job);
    const zoom = Math.max(1, Math.min(4, Math.floor(260 / cell)));

    // ── The picture ────────────────────────────────────────────────────
    const { rows } = job;
    const side = cell * zoom;
    const columns = Math.max(...rows.map(row => row.cells.length));
    const LABEL = 22;
    const heights = rows.map(row =>
        LABEL + side * (row.cells.some(c => c.sprites?.length) ? 2 : 1));
    const picture = document.createElement('canvas');
    picture.width = Math.max(columns * side, 560);
    picture.height = heights.reduce((a, b) => a + b, 0);
    const context = picture.getContext('2d');
    context.fillStyle = '#000';
    context.fillRect(0, 0, picture.width, picture.height);
    context.imageSmoothingEnabled = false;
    context.font = '14px sans-serif';
    const paint = (rgba, w, h, x, y, scale, add) => {
        const from = new OffscreenCanvas(w, h);
        from.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
        context.globalCompositeOperation = add ? 'lighter' : 'source-over';
        context.drawImage(from, x, y, w * scale, h * scale);
        context.globalCompositeOperation = 'source-over';
    };
    let top = 0;
    rows.forEach((row, r) => {
        context.fillStyle = '#334';
        context.fillRect(0, top, picture.width, LABEL - 4);
        context.fillStyle = '#fff';
        context.fillText(row.label, 6, top + 14);
        row.cells.forEach(({ pose, layer, sprites }, i) => {
            const x = i * side, y = top + LABEL;
            paint(straight(draw(pose, undefined, zoom)), side, side, x, y, 1);
            if (layer) {
                paint(straight(draw(pose, layer, zoom)), side, side, x, y, 1, true);
            }
            (sprites ?? []).forEach((sprite, k) => paint(decode(sprite.rgba),
                sprite.w, sprite.h, x + (side - sprite.w * zoom) / 2,
                y + side + (side - sprite.h * zoom) / 2, zoom, k > 0));
        });
        top += heights[r];
    });

    // ── The numbers ────────────────────────────────────────────────────
    const result = { png: picture.toDataURL('image/png').split(',')[1], glows: {} };
    if (job.hull.length) {
        result.brightness = hullBrightness(job, cell, draw);
    }
    for (const [layer, views] of Object.entries(job.glows)) {
        // How much light, and how far apart the middles of it are.
        let ours = 0, theirs = 0, apart = 0, seen = 0;
        for (const { pose, sprite } of views) {
            const a = middle(draw(pose, layer), cell);
            const b = middle(centred(sprite, cell), cell);
            ours += a.light;
            theirs += b.light;
            if (a.light > 0 && b.light > 0) {
                apart += Math.hypot(a.x - b.x, a.y - b.y);
                seen++;
            }
        }
        result.glows[layer] = {
            brightness: theirs > 0 ? ours / theirs : undefined,
            apart: seen ? apart / seen : undefined,
        };
    }
    if (job.loop) {
        // How unlike its start the clip looks, all through it and at its end.
        const STEPS = 48;
        const start = draw({ ...job.loop, phase: 0 });
        result.loop = Array.from({ length: STEPS }, (_, i) => {
            const there = draw({ ...job.loop, phase: (i + 1) / STEPS });
            let sum = 0;
            for (let k = 0; k < there.length; k++) {
                sum += Math.abs(there[k] - start[k]);
            }
            return sum / (cell * cell);
        });
    }
    return result;
};

/** How bright the model's hull is beside the sprites'. */
function hullBrightness(job, cell, draw) {
    // Where both are solid: an edge the fit leaves over says nothing
    // about the paint.
    let ours = 0, theirs = 0;
    for (const { pose, sprite } of job.hull) {
        const model = straight(draw(pose)), wanted = centred(sprite, cell);
        for (let i = 0; i < model.length; i += 4) {
            if (model[i + 3] > 127 && wanted[i + 3] > 127) {
                ours += light(model, i);
                theirs += light(wanted, i);
            }
        }
    }
    return theirs > 0 ? ours / theirs : undefined;
}

/** Halves the range the exposure is in until it is known to 1%. */
window.matchExposure = async job => {
    const { cell, draw } = await open(job);
    const at = exposure => {
        job.data.exposure = exposure;
        return hullBrightness(job, cell, draw);
    };
    let [low, high] = [job.least, job.most];
    if (!(at(high) > at(low) * 1.1)) {
        return {}; // Black sprites, or it shines by itself.
    }
    while (high / low > 1.01) {
        const middle = Math.sqrt(low * high);
        if (at(middle) < 1) {
            low = middle;
        } else {
            high = middle;
        }
    }
    return { exposure: Math.sqrt(low * high) };
};

/** Loads the job's model.
 * @returns `cell`, sprite pixels a side: the model at any angle, or the largest
 *     sprite; and `draw` */
async function open(job) {
    const bytes = await (await fetch(job.model)).arrayBuffer();
    const model = await renderer.load(bytes, job.data);
    const cell = 2 * Math.ceil(
        Math.max(job.room / 2, model.reach * job.data.scale) + 1);
    /** The model at `zoom` pixels a sprite pixel: premultiplied RGBA. */
    const draw = (pose, layer, zoom = 1) => {
        const size = cell * zoom;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA,
            gl.UNSIGNED_BYTE, null);
        renderer.draw(model, job.data.scale * zoom,
            [{ pose, layer, target: { texture, x: 0, y: 0, size } }]);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D, texture, 0);
        const rgba = new Uint8ClampedArray(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        return rgba;
    };
    return { cell, draw };
}

function decode(base64) {
    return Uint8ClampedArray.from(atob(base64), c => c.charCodeAt(0));
}

/** Premultiplied to straight alpha, as a canvas takes it. */
function straight(rgba) {
    const out = new Uint8ClampedArray(rgba);
    for (let i = 0; i < out.length; i += 4) {
        const a = out[i + 3] / 255;
        if (a > 0 && a < 1) {
            for (let k = 0; k < 3; k++) {
                out[i + k] /= a;
            }
        }
    }
    return out;
}

/** A sprite in the middle of a square cell, less what falls outside. */
function centred({ w, h, rgba }, cell) {
    const from = decode(rgba);
    const out = new Uint8ClampedArray(cell * cell * 4);
    const [dx, dy] = [(cell - w) >> 1, (cell - h) >> 1];
    const x0 = Math.max(0, -dx), x1 = Math.min(w, cell - dx);
    for (let y = Math.max(0, -dy); y < Math.min(h, cell - dy); y++) {
        out.set(from.subarray(4 * (y * w + x0), 4 * (y * w + x1)),
            4 * ((y + dy) * cell + dx + x0));
    }
    return out;
}

function middle(rgba, cell) {
    let total = 0, x = 0, y = 0;
    for (let i = 0; i < rgba.length; i += 4) {
        const l = light(rgba, i);
        const at = i / 4;
        total += l;
        x += l * (at % cell);
        y += l * Math.floor(at / cell);
    }
    return { light: total, x: x / total, y: y / total };
}

window.previewReady = true;
