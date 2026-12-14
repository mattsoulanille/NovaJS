/**
 * In-between frames for a ship's rotation sprites, made by optical flow.
 *
 * A ship sheet holds one picture per heading (36 or 64 a turn). Between
 * two of them the original simply shows the nearer picture; NovaJS used to
 * show it ROTATED by the remainder, which rotates the whole picture,
 * baked-in lighting and perspective included. Most hulls are rendered
 * from a tilted camera, so a part that stays put from frame to frame (the
 * Pegasus's saucer, seen as a fixed ellipse) rocks back and forth by up to
 * half a frame step and snaps back at every new frame.
 *
 * This estimates how every pixel moves from frame i to frame i+1 (and
 * back), then makes the picture a fraction `t` of the way along by
 * warping both neighbours toward `t` and blending them. The parts that do
 * not move stay put, the parts that turn turn, and the lighting crossfades.
 *
 * Pure maths over RGBA byte images (straight alpha, ImageData's layout):
 * no PIXI, no DOM, so it runs in a worker and in the node specs.
 * Display-only: nothing here reaches the simulation.
 *
 * The flow is coarse-to-fine block matching. At each pyramid level a
 * few base fields (at the coarsest level "nothing moves" and "the whole
 * frame turns one step", at finer ones the coarser estimate upsampled,
 * and the rigid turn again) are each tried with a small grid of offsets;
 * each pixel keeps the candidate whose box-filtered colour+alpha
 * difference is smallest, then a 3x3 median cleans the field. The finest
 * level is refined to a quarter pixel; a frame bigger than FLOW_MAX_SIZE
 * stops a level or two short and has its flow scaled up. Where the sprite
 * is transparent there is nothing to match, so the flow there falls back
 * to an affine fit of the opaque pixels' flow.
 *
 * Measured on the stock ships by leaving a frame out (rebuilding frame
 * i+1 from i and i+2 and comparing with the real one): 1.6-2.4x closer
 * than rotating the nearer frame on every hull tried, 7.5x on the
 * Pegasus, and closer than a plain crossfade everywhere.
 */

/** An RGBA image, 4 bytes a pixel, straight (not premultiplied) alpha. */
export interface RgbaImage {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray | Uint8Array;
}

/** A per-pixel displacement: pixel (x, y) of the first image is at
 * (x + dx, y + dy) in the second. */
export interface FlowField {
    readonly width: number;
    readonly height: number;
    readonly dx: Float32Array;
    readonly dy: Float32Array;
}

/** A float RGBA image with PREMULTIPLIED colour in [0, 1]. */
export interface Plane {
    width: number;
    height: number;
    data: Float32Array;
}

export function toPlane(image: RgbaImage): Plane {
    const { width, height, data } = image;
    const out = new Float32Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const a = data[i * 4 + 3] / 255;
        out[i * 4] = data[i * 4] / 255 * a;
        out[i * 4 + 1] = data[i * 4 + 1] / 255 * a;
        out[i * 4 + 2] = data[i * 4 + 2] / 255 * a;
        out[i * 4 + 3] = a;
    }
    return { width, height, data: out };
}

function fromPlane(plane: Plane): RgbaImage {
    const { width, height, data } = plane;
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const a = data[i * 4 + 3];
        if (a <= 1 / 512) {
            continue; // Fully transparent: leave black, alpha 0.
        }
        out[i * 4] = Math.round(data[i * 4] / a * 255);
        out[i * 4 + 1] = Math.round(data[i * 4 + 1] / a * 255);
        out[i * 4 + 2] = Math.round(data[i * 4 + 2] / a * 255);
        out[i * 4 + 3] = Math.round(a * 255);
    }
    return { width, height, data: out };
}

/** Half-size box downsample (odd edges clamp). */
function downsample(plane: Plane): Plane {
    const w = Math.max(1, Math.ceil(plane.width / 2));
    const h = Math.max(1, Math.ceil(plane.height / 2));
    const out = new Float32Array(w * h * 4);
    const src = plane.data;
    const sw = plane.width;
    const sh = plane.height;
    for (let y = 0; y < h; y++) {
        const y0 = Math.min(sh - 1, y * 2);
        const y1 = Math.min(sh - 1, y * 2 + 1);
        for (let x = 0; x < w; x++) {
            const x0 = Math.min(sw - 1, x * 2);
            const x1 = Math.min(sw - 1, x * 2 + 1);
            const a = (y0 * sw + x0) * 4;
            const b = (y0 * sw + x1) * 4;
            const c = (y1 * sw + x0) * 4;
            const d = (y1 * sw + x1) * 4;
            const o = (y * w + x) * 4;
            for (let k = 0; k < 4; k++) {
                out[o + k] = (src[a + k] + src[b + k] + src[c + k]
                    + src[d + k]) * 0.25;
            }
        }
    }
    return { width: w, height: h, data: out };
}

/**
 * Bilinear sample of a premultiplied plane at continuous pixel
 * coordinates (pixel centres at integer + 0.5). Outside the image is
 * transparent. Writes 4 floats to out[o..o+3].
 */
function sample(plane: Plane, x: number, y: number, out: Float32Array,
    o: number) {
    const w = plane.width;
    const h = plane.height;
    const src = plane.data;
    const fx = x - 0.5;
    const fy = y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ax = fx - x0;
    const ay = fy - y0;
    out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
    for (let j = 0; j < 2; j++) {
        const yy = y0 + j;
        if (yy < 0 || yy >= h) {
            continue;
        }
        const wy = j === 0 ? 1 - ay : ay;
        for (let i = 0; i < 2; i++) {
            const xx = x0 + i;
            if (xx < 0 || xx >= w) {
                continue;
            }
            const weight = wy * (i === 0 ? 1 - ax : ax);
            if (weight === 0) {
                continue;
            }
            const s = (yy * w + xx) * 4;
            out[o] += src[s] * weight;
            out[o + 1] += src[s + 1] * weight;
            out[o + 2] += src[s + 2] * weight;
            out[o + 3] += src[s + 3] * weight;
        }
    }
}

/** Bilinear sample of a flow field (edges clamp). */
function sampleFlow(flow: FlowField, x: number, y: number,
    out: Float32Array) {
    const w = flow.width;
    const h = flow.height;
    let fx = x - 0.5;
    let fy = y - 0.5;
    fx = Math.max(0, Math.min(w - 1, fx));
    fy = Math.max(0, Math.min(h - 1, fy));
    const x0 = Math.min(w - 1, Math.floor(fx));
    const y0 = Math.min(h - 1, Math.floor(fy));
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const ax = fx - x0;
    const ay = fy - y0;
    const i00 = y0 * w + x0;
    const i10 = y0 * w + x1;
    const i01 = y1 * w + x0;
    const i11 = y1 * w + x1;
    const w00 = (1 - ax) * (1 - ay);
    const w10 = ax * (1 - ay);
    const w01 = (1 - ax) * ay;
    const w11 = ax * ay;
    out[0] = flow.dx[i00] * w00 + flow.dx[i10] * w10 + flow.dx[i01] * w01
        + flow.dx[i11] * w11;
    out[1] = flow.dy[i00] * w00 + flow.dy[i10] * w10 + flow.dy[i01] * w01
        + flow.dy[i11] * w11;
}

/** In-place separable box filter (radius r, edges clamp) of a scalar
 * field. `tmp` is scratch of the same length. */
function boxFilter(values: Float32Array, w: number, h: number, r: number,
    tmp: Float32Array) {
    if (r <= 0) {
        return;
    }
    for (let y = 0; y < h; y++) {
        const row = y * w;
        let acc = 0;
        for (let x = -r; x <= r; x++) {
            acc += values[row + Math.max(0, Math.min(w - 1, x))];
        }
        for (let x = 0; x < w; x++) {
            tmp[row + x] = acc;
            acc += values[row + Math.min(w - 1, x + r + 1)]
                - values[row + Math.max(0, x - r)];
        }
    }
    for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let y = -r; y <= r; y++) {
            acc += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
        }
        for (let y = 0; y < h; y++) {
            values[y * w + x] = acc;
            acc += tmp[Math.min(h - 1, y + r + 1) * w + x]
                - tmp[Math.max(0, y - r) * w + x];
        }
    }
}

/**
 * The displacement of pixel (x, y) (its centre) under a rotation by
 * `angle` about the image centre, clockwise on screen for a positive
 * angle (y points down), which is how PIXI rotates and how the sheets'
 * frames advance.
 */
export function rigidRotationDisplacement(width: number, height: number,
    angle: number, x: number, y: number): [number, number] {
    const cx = width / 2;
    const cy = height / 2;
    const px = x + 0.5 - cx;
    const py = y + 0.5 - cy;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return [c * px - s * py - px, s * px + c * py - py];
}

function rigidField(width: number, height: number, angle: number): FlowField {
    const dx = new Float32Array(width * height);
    const dy = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [ddx, ddy] = rigidRotationDisplacement(width, height,
                angle, x, y);
            dx[y * width + x] = ddx;
            dy[y * width + x] = ddy;
        }
    }
    return { width, height, dx, dy };
}

function zeroField(width: number, height: number): FlowField {
    return {
        width, height,
        dx: new Float32Array(width * height),
        dy: new Float32Array(width * height),
    };
}

/** Upsample a flow field to (w, h), doubling the vectors. */
function upsampleFlow(flow: FlowField, w: number, h: number): FlowField {
    const out = zeroField(w, h);
    const sx = flow.width / w;
    const sy = flow.height / h;
    const v = new Float32Array(2);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            sampleFlow(flow, (x + 0.5) * sx, (y + 0.5) * sy, v);
            out.dx[y * w + x] = v[0] / sx;
            out.dy[y * w + x] = v[1] / sy;
        }
    }
    return out;
}

/**
 * One block-matching pass: every pixel tries `base + offset` for each
 * offset and keeps the cheapest (box-filtered absolute difference over
 * premultiplied RGBA, plus a small penalty on the offset's length so a
 * featureless window keeps its base). Updates `best`/`bestCost` in place,
 * so several bases can compete.
 */
function matchPass(a: Plane, b: Plane, base: FlowField,
    offsets: ReadonlyArray<readonly [number, number]>, radius: number,
    best: FlowField, bestCost: Float32Array, penalty: number, bias = 0) {
    const w = a.width;
    const h = a.height;
    const n = w * h;
    const diff = new Float32Array(n);
    const tmp = new Float32Array(n);
    const ad = a.data;
    const bd = b.data;
    // Only pixels near something opaque in either frame can tell offsets
    // apart; everywhere else the difference is 0 whatever the offset.
    let reach = 0;
    for (let i = 0; i < n; i++) {
        reach = Math.max(reach, Math.abs(base.dx[i]), Math.abs(base.dy[i]));
    }
    for (const [ox, oy] of offsets) {
        reach = Math.max(reach, Math.abs(ox) + 1, Math.abs(oy) + 1);
    }
    const active = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        active[i] = ad[i * 4 + 3] > 0 || bd[i * 4 + 3] > 0 ? 1 : 0;
    }
    boxFilter(active, w, h, Math.ceil(reach) + 1, tmp);
    for (const [ox, oy] of offsets) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = y * w + x;
                if (active[i] === 0) {
                    diff[i] = 0;
                    continue;
                }
                // Bilinear sample of b at the displaced centre (inline
                // `sample`: this loop is most of the cost).
                const fx = x + base.dx[i] + ox;
                const fy = y + base.dy[i] + oy;
                const x0 = Math.floor(fx);
                const y0 = Math.floor(fy);
                const axw = fx - x0;
                const ayw = fy - y0;
                let r = 0, g = 0, bl = 0, al = 0;
                for (let j = 0; j < 2; j++) {
                    const yy = y0 + j;
                    if (yy < 0 || yy >= h) {
                        continue;
                    }
                    const wy = j === 0 ? 1 - ayw : ayw;
                    for (let k = 0; k < 2; k++) {
                        const xx = x0 + k;
                        if (xx < 0 || xx >= w) {
                            continue;
                        }
                        const wt = wy * (k === 0 ? 1 - axw : axw);
                        const s = (yy * w + xx) * 4;
                        r += bd[s] * wt;
                        g += bd[s + 1] * wt;
                        bl += bd[s + 2] * wt;
                        al += bd[s + 3] * wt;
                    }
                }
                const s = i * 4;
                diff[i] = Math.abs(ad[s] - r) + Math.abs(ad[s + 1] - g)
                    + Math.abs(ad[s + 2] - bl) + 2 * Math.abs(ad[s + 3] - al);
            }
        }
        boxFilter(diff, w, h, radius, tmp);
        const extra = bias + penalty * Math.hypot(ox, oy);
        for (let i = 0; i < n; i++) {
            const cost = diff[i] + extra;
            if (cost < bestCost[i]) {
                bestCost[i] = cost;
                best.dx[i] = base.dx[i] + ox;
                best.dy[i] = base.dy[i] + oy;
            }
        }
    }
}

/** 3x3 median of each flow component (edges clamp). */
function medianFilter(flow: FlowField): FlowField {
    const { width: w, height: h } = flow;
    const out = zeroField(w, h);
    const win = new Float32Array(9);
    for (const [src, dst] of [[flow.dx, out.dx], [flow.dy, out.dy]]) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let k = 0;
                for (let j = -1; j <= 1; j++) {
                    const yy = Math.max(0, Math.min(h - 1, y + j));
                    for (let i = -1; i <= 1; i++) {
                        const xx = Math.max(0, Math.min(w - 1, x + i));
                        win[k++] = src[yy * w + xx];
                    }
                }
                win.sort();
                dst[y * w + x] = win[4];
            }
        }
    }
    return out;
}

function grid(radius: number, step: number): Array<[number, number]> {
    const out: Array<[number, number]> = [[0, 0]];
    for (let j = -radius; j <= radius; j++) {
        for (let i = -radius; i <= radius; i++) {
            if (i !== 0 || j !== 0) {
                out.push([i * step, j * step]);
            }
        }
    }
    return out;
}

/**
 * Fits flow ≈ M·(x, y, 1) by weighted least squares (an affine motion),
 * over pixels with weight > 0. Returns the 2x3 matrix, or undefined when
 * there is too little to fit.
 */
function fitAffine(flow: FlowField, weight: Float32Array):
    number[] | undefined {
    const { width: w, height: h } = flow;
    // Normal equations for [x y 1] -> dx and -> dy share the 3x3 matrix.
    let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, s1 = 0;
    let bx0 = 0, bx1 = 0, bx2 = 0, by0 = 0, by1 = 0, by2 = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const wt = weight[i];
            if (wt <= 0) {
                continue;
            }
            const X = x + 0.5 - w / 2;
            const Y = y + 0.5 - h / 2;
            sxx += wt * X * X; sxy += wt * X * Y; sx += wt * X;
            syy += wt * Y * Y; sy += wt * Y; s1 += wt;
            bx0 += wt * X * flow.dx[i]; bx1 += wt * Y * flow.dx[i];
            bx2 += wt * flow.dx[i];
            by0 += wt * X * flow.dy[i]; by1 += wt * Y * flow.dy[i];
            by2 += wt * flow.dy[i];
        }
    }
    if (s1 < 8) {
        return undefined;
    }
    const m = [sxx, sxy, sx, sxy, syy, sy, sx, sy, s1];
    const det = m[0] * (m[4] * m[8] - m[5] * m[7])
        - m[1] * (m[3] * m[8] - m[5] * m[6])
        + m[2] * (m[3] * m[7] - m[4] * m[6]);
    if (Math.abs(det) < 1e-9) {
        return undefined;
    }
    const inv = [
        (m[4] * m[8] - m[5] * m[7]) / det,
        (m[2] * m[7] - m[1] * m[8]) / det,
        (m[1] * m[5] - m[2] * m[4]) / det,
        (m[5] * m[6] - m[3] * m[8]) / det,
        (m[0] * m[8] - m[2] * m[6]) / det,
        (m[2] * m[3] - m[0] * m[5]) / det,
        (m[3] * m[7] - m[4] * m[6]) / det,
        (m[1] * m[6] - m[0] * m[7]) / det,
        (m[0] * m[4] - m[1] * m[3]) / det,
    ];
    const solve = (b0: number, b1: number, b2: number) => [
        inv[0] * b0 + inv[1] * b1 + inv[2] * b2,
        inv[3] * b0 + inv[4] * b1 + inv[5] * b2,
        inv[6] * b0 + inv[7] * b1 + inv[8] * b2,
    ];
    return [...solve(bx0, bx1, bx2), ...solve(by0, by1, by2)];
}

export interface FlowOptions {
    /**
     * The rotation from the first frame to the second, in radians,
     * clockwise on screen: one frame step (2π / frames a turn) for
     * neighbouring headings, negative going back. Used as the coarse
     * level's second guess beside "nothing moves".
     */
    readonly stepAngle: number;
    /**
     * The largest frame side the flow is estimated at; a bigger frame's
     * flow is estimated on a downsampled pyramid level and scaled up (the
     * motion of a turning hull is smooth, and this is most of the cost).
     */
    readonly maxSize?: number;
}

/** Default {@link FlowOptions.maxSize}. */
export const FLOW_MAX_SIZE = 96;

/**
 * Dense optical flow from `a` to `b` (same size): for every pixel of
 * `a`, where its content is in `b`.
 */
export function estimateFlow(a: RgbaImage, b: RgbaImage,
    options: FlowOptions): FlowField {
    return estimatePlaneFlow(toPlane(a), toPlane(b), options);
}

/** {@link estimateFlow} on images already converted by {@link toPlane}. */
export function estimatePlaneFlow(a: Plane, b: Plane,
    options: FlowOptions): FlowField {
    if (a.width !== b.width || a.height !== b.height) {
        throw new Error('estimateFlow: images differ in size');
    }
    const maxSize = options.maxSize ?? FLOW_MAX_SIZE;
    const pa: Plane[] = [a];
    const pb: Plane[] = [b];
    while (pa.length < 6 && Math.min(pa[pa.length - 1].width,
        pa[pa.length - 1].height) > 24) {
        pa.push(downsample(pa[pa.length - 1]));
        pb.push(downsample(pb[pb.length - 1]));
    }
    // The finest level the flow is estimated at.
    let finest = 0;
    while (finest < pa.length - 1
        && Math.max(pa[finest].width, pa[finest].height) > maxSize) {
        finest++;
    }
    let flow: FlowField | undefined;
    for (let level = pa.length - 1; level >= finest; level--) {
        const A = pa[level];
        const B = pb[level];
        const w = A.width;
        const h = A.height;
        const best = zeroField(w, h);
        const bestCost = new Float32Array(w * h).fill(Infinity);
        const radius = 2;
        if (!flow) {
            // Coarsest level: "nothing moves" against "the whole frame
            // turns one step", each with a +-2 px search.
            matchPass(A, B, zeroField(w, h), grid(2, 1), radius, best,
                bestCost, 0.02);
            matchPass(A, B, rigidField(w, h, options.stepAngle), grid(2, 1),
                radius, best, bestCost, 0.02);
        } else {
            const base = upsampleFlow(flow, w, h);
            matchPass(A, B, base, grid(1, 1), radius, best, bestCost, 0.02);
            // The rigid turn again, at this level's detail: a fine
            // repeating pattern (panel lines, stripes) can lure the
            // upsampled estimate one period off. A small bias keeps the
            // estimate where both fit (a still part stays still).
            matchPass(A, B, rigidField(w, h, options.stepAngle), grid(1, 1),
                radius, best, bestCost, 0.02, 0.3);
        }
        flow = medianFilter(best);
        if (level === finest) {
            for (const step of [0.5, 0.25]) {
                const refined = zeroField(w, h);
                const cost = new Float32Array(w * h).fill(Infinity);
                matchPass(A, B, flow, grid(1, step), radius, refined, cost,
                    0.01);
                flow = refined;
            }
        }
    }
    flow = fillTransparent(flow!, pa[finest], pb[finest]);
    return finest === 0 ? flow : upsampleFlow(flow, a.width, a.height);
}

/**
 * Where neither frame has anything to match, the block matcher's answer
 * is arbitrary; replace it there with the affine fit of the flow over the
 * sprite (weighted by how opaque the neighbourhood is), blending across
 * the silhouette's edge.
 */
function fillTransparent(flow: FlowField, a: Plane, b: Plane): FlowField {
    const { width: w, height: h } = flow;
    const n = w * h;
    const cover = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        cover[i] = Math.max(a.data[i * 4 + 3], b.data[i * 4 + 3]);
    }
    const tmp = new Float32Array(n);
    const r = 2;
    boxFilter(cover, w, h, r, tmp);
    const area = (2 * r + 1) * (2 * r + 1);
    const weight = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        cover[i] = Math.min(1, cover[i] / area * 2);
        weight[i] = a.data[i * 4 + 3] > 0.5 ? 1 : 0;
    }
    const m = fitAffine(flow, weight);
    if (!m) {
        return flow;
    }
    const out = zeroField(w, h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const X = x + 0.5 - w / 2;
            const Y = y + 0.5 - h / 2;
            const fx = m[0] * X + m[1] * Y + m[2];
            const fy = m[3] * X + m[4] * Y + m[5];
            const c = cover[i];
            out.dx[i] = flow.dx[i] * c + fx * (1 - c);
            out.dy[i] = flow.dy[i] * c + fy * (1 - c);
        }
    }
    return out;
}

/**
 * Resamples a flow field estimated on one frame size onto another (a
 * glow or lights layer whose frames are bigger or smaller than the
 * hull's), both centred on the sprite's anchor. Outside the source the
 * nearest edge vector is used.
 */
export function reframeFlow(flow: FlowField, width: number,
    height: number): FlowField {
    if (flow.width === width && flow.height === height) {
        return flow;
    }
    const out = zeroField(width, height);
    const ox = (flow.width - width) / 2;
    const oy = (flow.height - height) / 2;
    const v = new Float32Array(2);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            sampleFlow(flow, x + 0.5 + ox, y + 0.5 + oy, v);
            out.dx[y * width + x] = v[0];
            out.dy[y * width + x] = v[1];
        }
    }
    return out;
}

/**
 * Which frames an in-between is made of. 'both' blends the two warped
 * neighbours (no pop anywhere in the gap, but wherever the flow is off by
 * a pixel the two copies of a fine detail show side by side: a soft,
 * doubled look). 'nearer' warps only the nearer neighbour (t <= 0.5: `a`,
 * else `b`): every in-between is as crisp as a sheet frame, and the
 * picture switches source once mid-gap. Used for ships whose sets cycle
 * (a spinning ring), where the animation changes the picture several times
 * a second anyway and a doubled moving part is what the eye follows.
 */
export type InterpolationSources = 'both' | 'nearer';

/**
 * The picture a fraction `t` (0..1) of the way from `a` to `b`, given the
 * flow both ways. Each output pixel looks up where it came from in `a`
 * (t of the way back along a->b) and in `b` ((1 - t) of the way back
 * along b->a), and blends the two by (1 - t) : t, discounting a sample
 * whose round trip a->b->a does not come home (it is hidden in the other
 * frame). With `sources` 'nearer', only the nearer frame's sample is used
 * (see {@link InterpolationSources}).
 */
export function interpolateFrames(a: RgbaImage, b: RgbaImage,
    flowAB: FlowField, flowBA: FlowField, t: number,
    sources: InterpolationSources = 'both'): RgbaImage {
    const A = toPlane(a);
    const B = toPlane(b);
    return fromPlane(interpolatePlanes(A, B, flowAB, flowBA, t, sources));
}

export function interpolatePlanes(A: Plane, B: Plane, flowAB: FlowField,
    flowBA: FlowField, t: number,
    sources: InterpolationSources = 'both'): Plane {
    const w = A.width;
    const h = A.height;
    const n = w * h;
    const out = new Float32Array(n * 4);
    const va = new Float32Array(4);
    const vb = new Float32Array(4);
    const f = new Float32Array(2);
    // 'nearer': which single frame every pixel is taken from.
    const only = sources === 'nearer' ? (t <= 0.5 ? 'a' : 'b') : undefined;
    // How much to trust each frame's pixels: 1 / (1 + e^2) for the
    // distance e by which a round trip there (a->b->a, b->a->b) misses
    // home, i.e. low where the pixel is hidden in the other frame.
    const trustA = only ? undefined : roundTripTrust(flowAB, flowBA);
    const trustB = only ? undefined : roundTripTrust(flowBA, flowAB);
    // Only pixels within the flow's reach of something opaque in either
    // frame can come out non-transparent (most of a glow or lights layer
    // is empty).
    let reach = 0;
    for (let i = 0; i < n; i++) {
        reach = Math.max(reach, Math.abs(flowAB.dx[i]), Math.abs(flowAB.dy[i]),
            Math.abs(flowBA.dx[i]), Math.abs(flowBA.dy[i]));
    }
    const active = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        active[i] = A.data[i * 4 + 3] > 0 || B.data[i * 4 + 3] > 0 ? 1 : 0;
    }
    boxFilter(active, w, h, Math.ceil(reach) + 2, new Float32Array(n));
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (active[y * w + x] === 0) {
                continue;
            }
            const px = x + 0.5;
            const py = y + 0.5;
            // Where in A: q = p - t * flowAB(q), by fixed-point iteration
            // (the flow is smooth, so two rounds settle it).
            let qx = px;
            let qy = py;
            for (let k = 0; k < 2; k++) {
                sampleFlow(flowAB, qx, qy, f);
                qx = px - t * f[0];
                qy = py - t * f[1];
            }
            // Where in B: r = p - (1 - t) * flowBA(r).
            let rx = px;
            let ry = py;
            for (let k = 0; k < 2; k++) {
                sampleFlow(flowBA, rx, ry, f);
                rx = px - (1 - t) * f[0];
                ry = py - (1 - t) * f[1];
            }
            const o = (y * w + x) * 4;
            if (only) {
                if (only === 'a') {
                    sample(A, qx, qy, va, 0);
                } else {
                    sample(B, rx, ry, va, 0);
                }
                out.set(va, o);
                continue;
            }
            sample(A, qx, qy, va, 0);
            sample(B, rx, ry, vb, 0);
            let wa = (1 - t) * sampleScalar(trustA!, w, h, qx, qy);
            let wb = t * sampleScalar(trustB!, w, h, rx, ry);
            const sum = wa + wb;
            if (sum < 1e-6) {
                wa = 1 - t;
                wb = t;
            } else {
                wa /= sum;
                wb /= sum;
            }
            for (let c = 0; c < 4; c++) {
                out[o + c] = va[c] * wa + vb[c] * wb;
            }
        }
    }
    return { width: w, height: h, data: out };
}

/** Per pixel of `there`'s source frame: 1 / (1 + e^2), e the distance a
 * round trip along `there` and back along `back` misses by. */
function roundTripTrust(there: FlowField, back: FlowField): Float32Array {
    const { width: w, height: h } = there;
    const trust = new Float32Array(w * h);
    const g = new Float32Array(2);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const fx = there.dx[i];
            const fy = there.dy[i];
            sampleFlow(back, x + 0.5 + fx, y + 0.5 + fy, g);
            const ex = fx + g[0];
            const ey = fy + g[1];
            trust[i] = 1 / (1 + ex * ex + ey * ey);
        }
    }
    return trust;
}

/** Bilinear sample of a scalar field (edges clamp). */
function sampleScalar(field: Float32Array, w: number, h: number, x: number,
    y: number): number {
    const fx = Math.max(0, Math.min(w - 1, x - 0.5));
    const fy = Math.max(0, Math.min(h - 1, y - 0.5));
    const x0 = Math.min(w - 1, Math.floor(fx));
    const y0 = Math.min(h - 1, Math.floor(fy));
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const ax = fx - x0;
    const ay = fy - y0;
    return (field[y0 * w + x0] * (1 - ax) + field[y0 * w + x1] * ax) * (1 - ay)
        + (field[y1 * w + x0] * (1 - ax) + field[y1 * w + x1] * ax) * ay;
}

/** A rectangle of a frame, in pixels. */
export interface PixelRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * The smallest rectangle holding every pixel of `planes` (all the same
 * size) that is not fully transparent once stored as bytes; an empty
 * rectangle at 0,0 when there is none.
 */
export function opaqueBounds(planes: readonly Plane[]): PixelRect {
    const w = planes[0].width;
    const h = planes[0].height;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (const plane of planes) {
        const d = plane.data;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (d[(y * w + x) * 4 + 3] >= 0.5 / 255) {
                    if (x < x0) { x0 = x; }
                    if (x > x1) { x1 = x; }
                    if (y < y0) { y0 = y; }
                    if (y > y1) { y1 = y; }
                }
            }
        }
    }
    if (x1 < 0) {
        return { x: 0, y: 0, width: 0, height: 0 };
    }
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/**
 * Copies `rect` of a premultiplied plane into `out` (bytes, premultiplied
 * RGBA, rect.width per row) starting at byte `offset`: the form the
 * in-between frames are uploaded in (PIXI's PMA alpha mode).
 */
export function writePremultipliedBytes(plane: Plane, rect: PixelRect,
    out: Uint8Array, offset: number) {
    const w = plane.width;
    const d = plane.data;
    let o = offset;
    for (let y = rect.y; y < rect.y + rect.height; y++) {
        for (let x = rect.x; x < rect.x + rect.width; x++) {
            const s = (y * w + x) * 4;
            out[o++] = Math.round(Math.min(1, d[s]) * 255);
            out[o++] = Math.round(Math.min(1, d[s + 1]) * 255);
            out[o++] = Math.round(Math.min(1, d[s + 2]) * 255);
            out[o++] = Math.round(Math.min(1, d[s + 3]) * 255);
        }
    }
}

/** The plain crossfade (1 - t)·a + t·b, premultiplied: no motion at all,
 * so a moving edge shows twice. A comparison baseline. */
export function crossfadeFrames(a: RgbaImage, b: RgbaImage,
    t: number): RgbaImage {
    const A = toPlane(a);
    const B = toPlane(b);
    const out = new Float32Array(A.data.length);
    for (let i = 0; i < out.length; i++) {
        out[i] = A.data[i] * (1 - t) + B.data[i] * t;
    }
    return fromPlane({ width: A.width, height: A.height, data: out });
}

/**
 * `image` rotated by `angle` (clockwise on screen) about its centre and
 * scaled by `scale`, bilinear, into a `width` x `height` canvas centred on
 * the same point: what PIXI draws for a sprite with that rotation (the
 * residual-rotation method this module replaces). A comparison helper.
 */
export function rotateImage(image: RgbaImage, angle: number, scale = 1,
    width = image.width, height = image.height): RgbaImage {
    const A = toPlane(image);
    const out = new Float32Array(width * height * 4);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const v = new Float32Array(4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const X = (x + 0.5 - width / 2) / scale;
            const Y = (y + 0.5 - height / 2) / scale;
            // Inverse rotation.
            const sx = c * X + s * Y + image.width / 2;
            const sy = -s * X + c * Y + image.height / 2;
            sample(A, sx, sy, v, 0);
            out.set(v, (y * width + x) * 4);
        }
    }
    return fromPlane({ width, height, data: out });
}

/**
 * Mean absolute difference between two same-size images over
 * premultiplied RGBA, in [0, 1] per channel: how far apart two pictures
 * are, for the specs and the flow's own sanity check.
 */
export function imageDistance(a: RgbaImage, b: RgbaImage): number {
    const A = toPlane(a);
    const B = toPlane(b);
    let sum = 0;
    let count = 0;
    for (let i = 0; i < A.width * A.height; i++) {
        if (A.data[i * 4 + 3] === 0 && B.data[i * 4 + 3] === 0) {
            continue;
        }
        for (let c = 0; c < 4; c++) {
            sum += Math.abs(A.data[i * 4 + c] - B.data[i * 4 + c]);
        }
        count += 4;
    }
    return count === 0 ? 0 : sum / count;
}
