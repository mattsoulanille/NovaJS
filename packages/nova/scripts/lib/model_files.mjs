/**
 * Reading, fitting and shrinking 3D models, for model_tool.mjs. See
 * docs/model_assets.md.
 */
import { Logger, NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
    dedup, join, meshopt, palette, prune, simplify, textureCompress, weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

export const DEG = Math.PI / 180;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder,
});
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);

export async function readModel(file) {
    const document = await io.read(file);
    document.setLogger(new Logger(Logger.Verbosity.ERROR));
    return document;
}

export function writeModel(document) {
    return io.writeBinary(document);
}

/** The bytes of a finished file with more tags on its scene, and all else as
 * it was. */
export function withSceneTags(glb, tags) {
    const from = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
    const length = from.readUInt32LE(12);
    const json = JSON.parse(from.toString('utf8', 20, 20 + length));
    const scene = json.scenes[json.scene ?? 0];
    scene.extras = { ...scene.extras, ...tags };
    const text = Buffer.from(JSON.stringify(json));
    const chunk = Buffer.concat([text, Buffer.alloc(-text.length & 3, ' ')]);
    const head = Buffer.from(from.subarray(0, 20));
    head.writeUInt32LE(chunk.length, 12);
    const out = Buffer.concat([head, chunk, from.subarray(20 + length)]);
    out.writeUInt32LE(out.length, 8);
    return out;
}

export function sceneOf(document) {
    return document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];
}

const isAnimated = node => node.listParents()
    .some(parent => parent.propertyType === PropertyType.ANIMATION_CHANNEL);

/** Puts the moving parts where the clips start, for as long as `measure`
 * runs: that is what the sheet's first frames show. */
export function atClipStart(document, measure) {
    return atClipEnds(document, false, measure);
}

/** The same, where the clips end. */
export function atClipEnd(document, measure) {
    return atClipEnds(document, true, measure);
}

function atClipEnds(document, end, measure) {
    const undo = [];
    for (const clip of document.getRoot().listAnimations()) {
        // A gate starts closed; its loop belongs to the open one.
        if (clip.getName() === 'loop' && document.getRoot().listAnimations()
            .some(other => other.getName() === 'open')) {
            continue;
        }
        for (const channel of clip.listChannels()) {
            const [node, sampler] = [channel.getTargetNode(), channel.getSampler()];
            const property = {
                translation: 'Translation', rotation: 'Rotation', scale: 'Scale',
            }[channel.getTargetPath()];
            if (!node || !sampler || !property) {
                continue;
            }
            const before = node[`get${property}`]();
            undo.push(() => node[`set${property}`](before));
            // A cubic key is a tangent, the value and another tangent.
            const cubic = sampler.getInterpolation() === 'CUBICSPLINE';
            const at = (end ? sampler.getInput().getCount() - 1 : 0)
                * (cubic ? 3 : 1) + (cubic ? 1 : 0);
            node[`set${property}`](sampler.getOutput().getElement(at, []));
        }
    }
    try {
        return measure();
    } finally {
        undo.reverse().forEach(put => put());
    }
}

// ── The model's outline ────────────────────────────────────────────────

/**
 * The hull's triangles in the file's own space, 9 numbers each: those that
 * turn with the ship, and each part that does not. What only shows with a
 * glow is left out: sprites have it on a sheet of its own.
 */
export function geometryOf(document) {
    const turning = [], fixed = [];
    const visit = (node, out) => {
        const { nova_layer: layer, nova_turn: turn } = node.getExtras();
        if (layer) {
            return;
        }
        if (turn === 'fixed' && out === turning) {
            const m = node.getWorldMatrix();
            fixed.push({ origin: [m[12], m[13], m[14]], triangles: out = [] });
        }
        addTriangles(node, out);
        node.listChildren().forEach(child => visit(child, out));
    };
    sceneOf(document).listChildren().forEach(node => visit(node, turning));
    return {
        turning: new Float64Array(turning),
        fixed: fixed.map(({ origin, triangles }) =>
            ({ origin, triangles: new Float64Array(triangles) })),
    };
}

function addTriangles(node, out) {
    const mesh = node.getMesh();
    if (!mesh) {
        return;
    }
    const m = node.getWorldMatrix();
    for (const primitive of mesh.listPrimitives()) {
        const material = primitive.getMaterial();
        // Rays and halos around the hull are not part of its outline.
        if (primitive.getMode() !== 4 || (material?.getAlphaMode() === 'BLEND'
            && /\bglow\b/i.test(material.getName()))) {
            continue;
        }
        const positions = primitive.getAttribute('POSITION');
        const indices = primitive.getIndices();
        const count = indices ? indices.getCount() : positions.getCount();
        const p = [0, 0, 0];
        for (let i = 0; i < count - count % 3; i++) {
            positions.getElement(indices ? indices.getScalar(i) : i, p);
            out.push(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
                m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
                m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]);
        }
    }
}

/** Every triangle drawn, glows and all. */
export function countTriangles(document) {
    let triangles = 0;
    sceneOf(document).traverse(node => {
        for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
            if (primitive.getMode() === 4) {
                triangles += (primitive.getIndices()
                    ?? primitive.getAttribute('POSITION')).getCount() / 3;
            }
        }
    });
    return Math.floor(triangles);
}

/**
 * The rows that take a model point to the screen (x right, y down, and how far
 * towards the camera), the way model_renderer.ts holds it: yaw, then bank about
 * the nose, then heading, under a camera `elevation` above the plane.
 */
function projection({ heading, elevation, yaw, bank }) {
    const [x, y, z] = rotation({ heading, yaw, bank });
    const [ce, se] = [Math.cos(elevation), Math.sin(elevation)];
    return [...x, ...[0, 1, 2].map(i => z[i] * se - y[i] * ce),
        ...[0, 1, 2].map(i => y[i] * se + z[i] * ce)];
}

/** The rows of the turn from the model's space to the plane of flight's. */
function rotation({ heading, yaw, bank }) {
    const [cy, sy] = [Math.cos(yaw), Math.sin(yaw)];
    const [cb, sb] = [Math.cos(bank), Math.sin(bank)];
    const turn = Math.PI / 2 - heading;
    const [ct, st] = [Math.cos(turn), Math.sin(turn)];
    const column = (x, y, z) => {
        // yaw about +Y
        [x, z] = [cy * x + sy * z, -sy * x + cy * z];
        // bank about +X
        [y, z] = [cb * y - sb * z, sb * y + cb * z];
        // heading about +Y
        [x, z] = [ct * x + st * z, -st * x + ct * z];
        return [x, y, z];
    };
    const columns = [column(1, 0, 0), column(0, 1, 0), column(0, 0, 1)];
    return [0, 1, 2].map(row => columns.map(c => c[row]));
}

/** Points on the model's convex outline over many directions: all that its
 * extent at any heading depends on. */
function hullPoints(triangles) {
    const points = new Set();
    const directions = 600;
    for (let i = 0; i < directions; i++) {
        const y = 1 - 2 * (i + 0.5) / directions;
        const r = Math.sqrt(1 - y * y);
        const a = i * Math.PI * (3 - Math.sqrt(5));
        const [dx, dy, dz] = [r * Math.cos(a), y, r * Math.sin(a)];
        let best = -Infinity, at = 0;
        for (let v = 0; v < triangles.length; v += 3) {
            const d = dx * triangles[v] + dy * triangles[v + 1] + dz * triangles[v + 2];
            if (d > best) {
                [best, at] = [d, v];
            }
        }
        points.add(at);
    }
    return Float64Array.from([...points].flatMap(at =>
        [triangles[at], triangles[at + 1], triangles[at + 2]]));
}

/** The extent of points in pixels about the sprite's centre, as `fit` has
 * them under projection `m`. */
function extentOf(points, m, { scale, center, distance }) {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < points.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map(k => points[i + k] - center[k]);
        const near = scale / (1 - (m[6] * a + m[7] * b + m[8] * c) / distance);
        const x = near * (m[0] * a + m[1] * b + m[2] * c);
        const y = near * (m[3] * a + m[4] * b + m[5] * c);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return [x0, x1, y0, y1];
}

/** A sprite's extent about its frame's centre, in pixels; undefined for an
 * empty frame. */
function spriteExtent({ w, h, on }) {
    let [x0, x1, y0, y1] = [w, -1, h, -1];
    for (let i = 0; i < on.length; i++) {
        if (on[i]) {
            const x = i % w, y = (i - x) / w;
            x0 = Math.min(x0, x); x1 = Math.max(x1, x);
            y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
    }
    return x1 < 0 ? undefined : [x0 - w / 2, x1 + 1 - w / 2, y0 - h / 2, y1 + 1 - h / 2];
}

// ── The fit ────────────────────────────────────────────────────────────

/** Solves the 3x3 system `a x = b`, or undefined if it is singular. */
function solve3(a, b) {
    const m = a.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < 3; i++) {
        const pivot = [0, 1, 2].slice(i).sort((p, q) =>
            Math.abs(m[q][i]) - Math.abs(m[p][i]))[0];
        [m[i], m[pivot]] = [m[pivot], m[i]];
        if (Math.abs(m[i][i]) < 1e-7) {
            return undefined;
        }
        for (let r = 0; r < 3; r++) {
            if (r !== i) {
                const f = m[r][i] / m[i][i];
                m[r] = m[r].map((v, c) => v - f * m[i][c]);
            }
        }
    }
    return m.map((row, i) => row[3] / row[i]);
}

/** `fit` with the scale and centre that best match the sprites' extents:
 * exact for a camera endlessly far away, else a step nearer. `views` holds the
 * outline as it is at each heading. */
function fitExtents(fit, views) {
    views = views.map(({ heading, extent, points }) =>
        ({ m: projection({ ...fit, heading, bank: 0 }), sprite: extent, points }));
    // Scale from the widths and heights alone.
    let [mm, ms] = [0, 0];
    for (const { m, sprite, points } of views) {
        const model = extentOf(points, m, fit);
        for (const [lo, hi] of [[0, 1], [2, 3]]) {
            const [a, b] = [model[hi] - model[lo], sprite[hi] - sprite[lo]];
            mm += a * a; ms += a * b;
        }
    }
    const scaled = { ...fit, scale: fit.scale * ms / mm };
    // Then the centre, from where the middles land.
    const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], atb = [0, 0, 0];
    for (const { m, sprite, points } of views) {
        const model = extentOf(points, m, scaled);
        for (const [row, lo, hi] of [[m.slice(0, 3), 0, 1], [m.slice(3, 6), 2, 3]]) {
            const off = (model[lo] + model[hi] - sprite[lo] - sprite[hi]) / 2 / scaled.scale;
            for (let i = 0; i < 3; i++) {
                atb[i] += row[i] * off;
                for (let j = 0; j < 3; j++) {
                    ata[i][j] += row[i] * row[j];
                }
            }
        }
    }
    // One heading says nothing of how far off the centre is towards the
    // camera: then the nearest to where it was.
    const by = solve3(ata, atb) ?? solve3(
        ata.map((row, i) => row.map((v, j) => v + (i === j ? 1e-6 * views.length : 0))),
        atb) ?? [0, 0, 0];
    const found = { ...scaled, center: fit.center.map((v, i) => v + by[i]) };
    let error = 0;
    for (const { m, sprite, points } of views) {
        extentOf(points, m, found).forEach((v, i) => { error += (v - sprite[i]) ** 2; });
    }
    return { ...found, rms: Math.sqrt(error / views.length / 4) };
}

/** The pixels of a `w` by `h` sprite the model's triangles cover, seen from
 * `fit.distance` model units away. */
export function maskOf(triangles, { w, h }, fit, heading, bank) {
    const m = projection({ heading, elevation: fit.elevation, yaw: fit.yaw, bank });
    const drawn = new Uint8Array(w * h);
    const [cx, cy, cz] = fit.center;
    const { scale, distance } = fit;
    const at = new Float64Array(triangles.length / 3 * 2);
    for (let i = 0, o = 0; i < triangles.length; i += 3) {
        const x = triangles[i] - cx, y = triangles[i + 1] - cy, z = triangles[i + 2] - cz;
        // What is nearer the camera is larger.
        const near = scale / (1 - (m[6] * x + m[7] * y + m[8] * z) / distance);
        at[o++] = near * (m[0] * x + m[1] * y + m[2] * z) + w / 2 - 0.5;
        at[o++] = near * (m[3] * x + m[4] * y + m[5] * z) + h / 2 - 0.5;
    }
    for (let t = 0; t < at.length; t += 6) {
        const xa = at[t], ya = at[t + 1], xb = at[t + 2], yb = at[t + 3],
            xc = at[t + 4], yc = at[t + 5];
        const side = (xb - xa) * (yc - ya) - (xc - xa) * (yb - ya) > 0 ? 1 : -1;
        const x0 = Math.max(0, Math.ceil(Math.min(xa, xb, xc)));
        const x1 = Math.min(w - 1, Math.floor(Math.max(xa, xb, xc)));
        const y0 = Math.max(0, Math.ceil(Math.min(ya, yb, yc)));
        const y1 = Math.min(h - 1, Math.floor(Math.max(ya, yb, yc)));
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                if (!drawn[y * w + x]
                    && side * ((xb - xa) * (y - ya) - (yb - ya) * (x - xa)) >= 0
                    && side * ((xc - xb) * (y - yb) - (yc - yb) * (x - xb)) >= 0
                    && side * ((xa - xc) * (y - yc) - (ya - yc) * (x - xc)) >= 0) {
                    drawn[y * w + x] = 1;
                }
            }
        }
    }
    return drawn;
}

/** How much of the model and a sprite's mask is common to both, of what
 * either covers. */
export function overlap(triangles, sprite, fit, heading, bank) {
    const { on } = sprite;
    const drawn = maskOf(triangles, sprite, fit, heading, bank);
    let both = 0, either = 0;
    for (let i = 0; i < on.length; i++) {
        both += on[i] & drawn[i];
        either += on[i] | drawn[i];
    }
    return either ? both / either : 0;
}

const headingOf = (i, frames) => 2 * Math.PI * i / frames.length;
const extentsOf = frames => frames
    .map((frame, i) => ({ heading: headingOf(i, frames), extent: spriteExtent(frame) }))
    .filter(({ extent }) => extent);

/** How far the camera stands, in lengths of the hull's reach: the usual, and
 * what else is tried. Most of the original sprites fit 4 best. */
const DISTANCE = 4;
const OTHER_DISTANCES = [3, 6, 8];
/** Another distance must overlap this much better: the outline says little
 * about it. */
const CLEARLY_BETTER = 0.01;
/** Pixels a sprite reaches from its middle, below which its outline says too
 * little to choose a distance by. */
const SMALL_SPRITE = 16;
/** Headings the overlap is measured at. */
const SOME = 12;
/** The camera's elevation is somewhere in here, in degrees. */
const ELEVATIONS = [30, 75];

/**
 * Moves scale, centre and elevation a little at a time, for as long as the
 * overlap gets better.
 */
function refine(start, score, reach, elevationKnown, oneView) {
    let best = { ...start, overlap: score(start) };
    // One picture does not say how far towards the camera the centre is.
    const rows = projection({ heading: 0, bank: 0, ...start });
    const ways = oneView ? [rows.slice(0, 3), rows.slice(3, 6)]
        : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const moves = [
        (fit, by) => ({ ...fit, scale: fit.scale * (1 + 0.03 * by) }),
        ...ways.map(way => (fit, by) => ({
            ...fit, center: fit.center.map((v, i) => v + 0.03 * by * reach * way[i]),
        })),
    ];
    if (!elevationKnown) {
        moves.push((fit, by) => ({
            ...fit, elevation: Math.min(ELEVATIONS[1] * DEG, Math.max(
                ELEVATIONS[0] * DEG, fit.elevation + 3 * DEG * by)),
        }));
    }
    for (let step = 1; step > 0.1;) {
        let moved = false;
        for (const move of moves) {
            for (const by of [step, -step]) {
                const next = move(best, by);
                next.overlap = score(next);
                if (next.overlap > best.overlap) {
                    best = next;
                    moved = true;
                    break;
                }
            }
        }
        if (!moved) {
            step /= 2;
        }
    }
    return best;
}

/**
 * Lays a model over its sprites.
 *
 * @param geometry the hull's outline ({@link geometryOf})
 * @param sprites masks of the sheet: `normal` and, for a banking ship, `left`
 * @param yaw degrees to turn a model whose nose is not +X. Never guessed
 *     from the outline: a missile a few pixels long fits as well backwards.
 * @param elevation the camera's, in degrees, if it is known. One heading is
 *     not enough to find it from.
 * @param poses the outline as its clips move it. The camera keeps its distance
 *     from the farthest it reaches: a gate opens to several times its size.
 * @returns `scale`, `center`, `elevation` (radians), `distance` (from the
 *     camera to the centre) and the hull's `reach` (both in model units), `bank` (degrees) and `overlap`
 */
export function fitModel(geometry, sprites, { yaw = 0, elevation, poses = [] } = {}) {
    const outline = {
        turning: hullPoints(geometry.turning),
        fixed: geometry.fixed.map(({ origin, triangles }) =>
            ({ origin, triangles: hullPoints(triangles) })),
    };
    yaw *= DEG;
    const views = extentsOf(sprites.normal).map(({ heading, extent }) =>
        ({ heading, extent, points: turnedTo(outline, heading, yaw, 0) }));
    if (views.length === 0) {
        throw new Error('its sprites are empty');
    }
    const mean = (frames, bank) => {
        const step = Math.max(1, Math.floor(frames.length / SOME));
        const some = frames.map((frame, i) => ({ frame, heading: headingOf(i, frames) }))
            .filter((_, i) => i % step === 0)
            .map(view => ({
                ...view, triangles: turnedTo(geometry, view.heading, yaw, bank),
            }));
        return fit => some.reduce((sum, { frame, heading, triangles }) =>
            sum + overlap(triangles, frame, fit, heading, bank), 0) / some.length;
    };
    if (elevation === undefined && views.length === 1) {
        elevation = 45;
    }
    let flat;
    for (let e = elevation ?? ELEVATIONS[0]; e <= (elevation ?? ELEVATIONS[1]); e += 0.5) {
        const candidate = fitExtents({
            elevation: e * DEG, yaw, scale: 1, center: [0, 0, 0], distance: Infinity,
        }, views);
        if (!flat || candidate.rms < flat.rms) {
            flat = candidate;
        }
    }
    const reach = Math.max(...[geometry, ...poses].map(pose => reachFrom(flat.center,
        [pose.turning, ...pose.fixed.map(part => part.triangles)])));
    const score = mean(sprites.normal, 0);
    const from = distance => {
        let start = { ...flat, distance: distance * reach };
        for (let i = 0; i < 4; i++) {
            start = fitExtents(start, views);
        }
        return refine(start, score, reach, elevation !== undefined,
            views.length === 1);
    };
    let best = from(DISTANCE);
    if (views.length > 1 && reach * flat.scale >= SMALL_SPRITE) {
        const other = OTHER_DISTANCES.map(from)
            .reduce((a, b) => b.overlap > a.overlap ? b : a);
        if (other.overlap > best.overlap + CLEARLY_BETTER) {
            best = other;
        }
    }
    Object.assign(best, { bank: 0, reach });
    if (sprites.left) {
        // Left frames roll by -bank (model_renderer.ts pose).
        let bankBest = -Infinity;
        for (let bank = -30; bank <= 30; bank += 2) {
            const score = mean(sprites.left, -bank * DEG)(best);
            if (score > bankBest) {
                [bankBest, best.bank] = [score, bank];
            }
        }
        best.bankOverlap = bankBest;
    }
    return best;
}

function reachFrom([cx, cy, cz], parts) {
    let reach = 0;
    for (const points of parts) {
        for (let i = 0; i < points.length; i += 3) {
            reach = Math.max(reach, Math.hypot(
                points[i] - cx, points[i + 1] - cy, points[i + 2] - cz));
        }
    }
    return reach;
}

/** Points as they stand in the model's own space at one heading: the parts
 * that do not turn with the ship are turned back about their origins. */
export function turnedTo({ turning, fixed }, heading, yaw, bank) {
    if (fixed.length === 0) {
        return turning;
    }
    const now = rotation({ heading, yaw, bank });
    const upright = rotation({ heading: 0, yaw, bank: 0 });
    // now⁻¹ · upright
    const back = [0, 1, 2].map(i => [0, 1, 2].map(j =>
        [0, 1, 2].reduce((sum, k) => sum + now[k][i] * upright[k][j], 0)));
    const out = [turning];
    for (const { origin, triangles } of fixed) {
        const turned = new Float64Array(triangles.length);
        for (let v = 0; v < triangles.length; v += 3) {
            const d = [0, 1, 2].map(i => triangles[v + i] - origin[i]);
            for (let i = 0; i < 3; i++) {
                turned[v + i] = origin[i] + back[i][0] * d[0]
                    + back[i][1] * d[1] + back[i][2] * d[2];
            }
        }
        out.push(turned);
    }
    const all = new Float64Array(out.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of out) {
        all.set(part, at);
        at += part.length;
    }
    return all;
}

// ── Shrinking ──────────────────────────────────────────────────────────

/** palette(), leaving some materials alone: a material it merges loses its
 * name and tags, which is how the game finds the glowing ones. */
function paletteExcept(isKept) {
    return async document => {
        const kept = document.getRoot().listMeshes()
            .flatMap(mesh => mesh.listPrimitives())
            .map(primitive => ({ primitive, material: primitive.getMaterial() }))
            .filter(({ material }) => material && isKept(material));
        kept.forEach(({ primitive }) => primitive.setMaterial(null));
        await palette({ min: 4, keepAttributes: false, cleanup: false })(document);
        kept.forEach(({ primitive, material }) => primitive.setMaterial(material));
    };
}

/**
 * Hangs every mesh straight under the nearest object above it that has to
 * stay itself (one that moves, or has a tag), or under the scene, so that
 * join() can merge all that belong together and nothing that does not.
 */
function flattenToParts(document) {
    const scene = sceneOf(document);
    const meshes = [];
    // `from` takes the parent's space to the part's. Multiplied down from the
    // part, not worked back from the world: a part may be scaled to nothing
    // where its clip starts.
    const visit = (node, part, from) => {
        const own = isAnimated(node) || Object.keys(node.getExtras()).length > 0;
        const matrix = own ? IDENTITY : multiply(from, node.getMatrix());
        part = own ? node : part;
        if (node.getMesh()) {
            meshes.push({ node, part, matrix });
        }
        node.listChildren().forEach(child => visit(child, part, matrix));
    };
    scene.listChildren().forEach(node => visit(node, scene, IDENTITY));
    for (const { node, part, matrix } of meshes) {
        const alone = document.createNode(node.getName()).setMesh(node.getMesh())
            .setMatrix(matrix);
        node.setMesh(null);
        part.addChild(alone);
    }
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 4x4 matrices, by columns. */
function multiply(a, b) {
    const out = new Array(16).fill(0);
    for (let column = 0; column < 4; column++) {
        for (let row = 0; row < 4; row++) {
            for (let k = 0; k < 4; k++) {
                out[column * 4 + row] += a[k * 4 + row] * b[column * 4 + k];
            }
        }
    }
    return out;
}

/** Makes a model as small as a ship a few hundred pixels long needs. */
export async function shrink(document,
    { triangles: target = 20000, textureSize = 512 } = {}) {
    const root = document.getRoot();
    // The modeller's own notes are not for the game.
    for (const property of [root, ...root.listScenes(), ...root.listNodes(),
        ...root.listMeshes(), ...root.listMaterials()]) {
        property.setExtras(Object.fromEntries(Object.entries(property.getExtras())
            .filter(([key]) => key.startsWith('nova_'))));
    }
    // Drawn as ordinary transparency, which is what is left without them.
    for (const extension of root.listExtensionsUsed()) {
        if (['KHR_materials_transmission', 'KHR_materials_volume',
            'KHR_materials_anisotropy', 'KHR_lights_punctual']
            .includes(extension.extensionName)) {
            extension.dispose();
        }
    }
    const before = countTriangles(document);
    const glowing = new Set();
    const visit = (node, inLayer) => {
        inLayer ||= Boolean(node.getExtras().nova_layer);
        if (inLayer) {
            node.getMesh()?.listPrimitives()
                .forEach(primitive => glowing.add(primitive.getMaterial()));
        }
        node.listChildren().forEach(child => visit(child, inLayer));
    };
    sceneOf(document).listChildren().forEach(node => visit(node, false));
    await document.transform(
        dedup(),
        // One draw call a material, and materials that differ only in colour
        // share one.
        paletteExcept(material => material.getExtras().nova_layer
            || glowing.has(material)
            // The palette overlooks these two, and drops their coordinates.
            || material.getNormalTexture() || material.getOcclusionTexture()),
    );
    flattenToParts(document);
    await document.transform(
        // Mounts and tagged groups are empty nodes: prune() keeps them for
        // their tags, join()'s own clean-up would not.
        join({ cleanup: false }), weld(),
        ...(before > target ? [simplify({
            simplifier: MeshoptSimplifier, ratio: target / before, error: 0.004,
        })] : []),
        textureCompress({
            encoder: sharp, targetFormat: 'webp', resize: [textureSize, textureSize],
            quality: 88,
        }),
        prune({ keepExtras: true }),
        meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
    );
    return {
        before, after: countTriangles(document),
        draws: root.listNodes().reduce((n, node) =>
            n + (node.getMesh()?.listPrimitives().length ?? 0), 0),
        textureSide: Math.max(0, ...root.listTextures()
            .flatMap(texture => texture.getSize() ?? [])),
    };
}
