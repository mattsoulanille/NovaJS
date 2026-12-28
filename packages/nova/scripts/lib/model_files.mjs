/**
 * Reading, fitting and shrinking 3D models, for the import tools
 * (model_tool.mjs, import_models.mjs). See docs/model_assets.md.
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
 * The rows that take a model point to the screen (x right, y down), the way
 * model_renderer.ts holds it: yaw, then bank about the nose, then heading,
 * under a camera `elevation` above the plane.
 */
function projection({ heading, elevation, yaw, bank }) {
    const [x, y, z] = rotation({ heading, yaw, bank });
    const [ce, se] = [Math.cos(elevation), Math.sin(elevation)];
    return [...x, ...[0, 1, 2].map(i => z[i] * se - y[i] * ce)];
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

function extentOf(points, m) {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < points.length; i += 3) {
        const x = m[0] * points[i] + m[1] * points[i + 1] + m[2] * points[i + 2];
        const y = m[3] * points[i] + m[4] * points[i + 1] + m[5] * points[i + 2];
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

/** The scale and centre that best match the extents at one camera angle.
 * `views` holds the outline as it is at each heading. */
function fitAt(views, elevation, yaw) {
    const bank = 0;
    views = views.map(({ heading, extent, points }) => {
        const m = projection({ heading, elevation, yaw, bank });
        return { m, model: extentOf(points, m), sprite: extent };
    });
    // Scale from the widths and heights alone.
    let [mm, ms] = [0, 0];
    for (const { model, sprite } of views) {
        for (const [lo, hi] of [[0, 1], [2, 3]]) {
            const [a, b] = [model[hi] - model[lo], sprite[hi] - sprite[lo]];
            mm += a * a; ms += a * b;
        }
    }
    const scale = ms / mm;
    // Then the centre, from where the middles land.
    const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], atb = [0, 0, 0];
    for (const { m, model, sprite } of views) {
        for (const [row, lo, hi] of [[m.slice(0, 3), 0, 1], [m.slice(3), 2, 3]]) {
            const off = (model[lo] + model[hi]) / 2 - (sprite[lo] + sprite[hi]) / 2 / scale;
            for (let i = 0; i < 3; i++) {
                atb[i] += row[i] * off;
                for (let j = 0; j < 3; j++) {
                    ata[i][j] += row[i] * row[j];
                }
            }
        }
    }
    // One heading says nothing of how far off the centre is towards the
    // camera: then the nearest to the origin.
    const center = solve3(ata, atb) ?? solve3(
        ata.map((row, i) => row.map((v, j) => v + (i === j ? 1e-6 * views.length : 0))),
        atb) ?? [0, 0, 0];
    let error = 0;
    for (const { m, model, sprite } of views) {
        const cx = m[0] * center[0] + m[1] * center[1] + m[2] * center[2];
        const cy = m[3] * center[0] + m[4] * center[1] + m[5] * center[2];
        [cx, cx, cy, cy].forEach((c, i) => {
            error += ((model[i] - c) * scale - sprite[i]) ** 2;
        });
    }
    return { scale, center, elevation, yaw, bank, rms: Math.sqrt(error / views.length / 4) };
}

/** The pixels of a `w` by `h` sprite the model's triangles cover. */
export function maskOf(triangles, { w, h }, fit, heading, bank) {
    const m = projection({ heading, elevation: fit.elevation, yaw: fit.yaw, bank });
    const drawn = new Uint8Array(w * h);
    const [cx, cy, cz] = fit.center;
    const project = (at, row) => fit.scale * (m[row] * (triangles[at] - cx)
        + m[row + 1] * (triangles[at + 1] - cy) + m[row + 2] * (triangles[at + 2] - cz));
    for (let t = 0; t < triangles.length; t += 9) {
        const x = [0, 3, 6].map(v => project(t + v, 0) + w / 2);
        const y = [0, 3, 6].map(v => project(t + v, 3) + h / 2);
        const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
        const x0 = Math.max(0, Math.floor(Math.min(...x))), x1 = Math.min(w - 1, Math.floor(Math.max(...x)));
        const y0 = Math.max(0, Math.floor(Math.min(...y))), y1 = Math.min(h - 1, Math.floor(Math.max(...y)));
        for (let py = y0; py <= y1; py++) {
            for (let px = x0; px <= x1; px++) {
                const [sx, sy] = [px + 0.5, py + 0.5];
                const e = i => {
                    const j = (i + 1) % 3;
                    return (x[j] - x[i]) * (sy - y[i]) - (y[j] - y[i]) * (sx - x[i]);
                };
                const [a, b, c] = [e(0), e(1), e(2)];
                if (area > 0 ? a >= 0 && b >= 0 && c >= 0 : a <= 0 && b <= 0 && c <= 0) {
                    drawn[py * w + px] = 1;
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

/**
 * Lays a model over its sprites.
 *
 * @param geometry the hull's outline ({@link geometryOf})
 * @param sprites masks of the sheet: `normal` and, for a banking ship, `left`
 * @param yaw degrees to turn a model whose nose is not +X. Never guessed
 *     from the outline: a missile a few pixels long fits as well backwards.
 * @param elevation the camera's, in degrees, if it is known. One heading is
 *     not enough to find it from.
 */
export function fitModel(geometry, sprites, { yaw = 0, elevation } = {}) {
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
    const mean = (frames, fit, bank) => {
        const step = Math.max(1, Math.floor(frames.length / 12));
        const some = frames.map((f, i) => i).filter(i => i % step === 0);
        return some.reduce((sum, i) => {
            const heading = headingOf(i, frames);
            return sum + overlap(turnedTo(geometry, heading, yaw, bank),
                frames[i], fit, heading, bank);
        }, 0) / some.length;
    };
    if (elevation === undefined && views.length === 1) {
        elevation = 45;
    }
    let best;
    for (let e = elevation ?? 30; e <= (elevation ?? 75); e += 0.5) {
        const candidate = fitAt(views, e * DEG, yaw);
        if (!best || candidate.rms < best.rms) {
            best = candidate;
        }
    }
    best.overlap = mean(sprites.normal, best, 0);
    best.bank = 0;
    if (sprites.left) {
        // Left frames roll by -bank (model_renderer.ts pose).
        let bankBest = -Infinity;
        for (let bank = -30; bank <= 30; bank += 2) {
            const score = mean(sprites.left, best, -bank * DEG);
            if (score > bankBest) {
                [bankBest, best.bank] = [score, bank];
            }
        }
        best.bankOverlap = bankBest;
    }
    return best;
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

/**
 * Makes a model as small as a ship a few hundred pixels long needs.
 *
 * @param engineMaterials names of materials to keep apart, for a file
 *     without tags.
 */
export async function shrink(document, {
    triangles: target = 20000, textureSize = 512, engineMaterials = [],
} = {}) {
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
            || engineMaterials.includes(material.getName())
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
