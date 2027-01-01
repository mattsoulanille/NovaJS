/**
 * The made-up data with what the 3D models need (docs/model_assets.md). The
 * corsair flies without inertia, and so does the ghost, which has its sprites,
 * and here missiles and a hull for a fight. They, the skiff, the missile and a
 * planet have models, boxes all of them, in a plug-in of their own. The import
 * tool finishes them, as it does anybody's.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document } from '@gltf-transform/core';
import { RLED, SHIP, SHIPS, SPOB, WEAP } from 'novaparse/synthetic/universe';
import { writeModel } from './model_files.mjs';
import { makeMoreData } from './more_data.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '../model_tool.mjs');
const INERTIALESS = 0x40;

/** One box for each of `parts`: from, to, colour, and whose glow it is. */
function boxes(parts, tags = {}) {
    const document = new Document(), buffer = document.createBuffer(), scene = document.createScene().setExtras(tags);
    parts.forEach(([lo, hi, colour, layer], n) => {
        const points = [], normals = [], order = [];
        for (const axis of [0, 1, 2]) {
            for (const side of [0, 1]) {
                const at = points.length / 3, [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
                for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
                    const point = [], normal = [0, 0, 0];
                    point[axis] = (side ? hi : lo)[axis];
                    point[u] = (a ? hi : lo)[u];
                    point[v] = (b ? hi : lo)[v];
                    normal[axis] = side ? 1 : -1;
                    points.push(...point);
                    normals.push(...normal);
                }
                order.push(...(side ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map(i => at + i));
            }
        }
        const paint = document.createMaterial(`Paint ${n}`).setBaseColorFactor([...(layer ? [0, 0, 0] : colour), 1]).setMetallicFactor(0);
        if (layer) { paint.setEmissiveFactor(colour).setExtras({ nova_layer: layer }); }
        const accessor = (type, array) => document.createAccessor().setType(type).setBuffer(buffer).setArray(array);
        scene.addChild(document.createNode(`Part ${n}`).setMesh(document.createMesh().addPrimitive(
            document.createPrimitive().setMaterial(paint)
                .setAttribute('POSITION', accessor('VEC3', new Float32Array(points)))
                .setAttribute('NORMAL', accessor('VEC3', new Float32Array(normals)))
                .setIndices(accessor('SCALAR', new Uint16Array(order))))));
    });
    return document;
}

const GREY = [0.6, 0.6, 0.65], RED = [0.7, 0.2, 0.15], FIRE = [1, 0.6, 0.1];
const MODELS = [
    { id: 'skiff', ship: SHIP.skiff, parts: [[[-3, -0.4, -1.5], [4, 0.4, 1.5], GREY], [[-1, 0.4, -0.5], [1, 1, 0.5], RED]] },
    { id: 'corsair', ship: SHIP.corsair, parts: [[[-4, -0.5, -2], [5, 0.5, 2], RED], [[-3, -0.2, -4], [0, 0.2, 4], GREY],
        [[-7, -0.3, -1], [-4, 0.3, 1], FIRE, 'thrust']] },
    { id: 'shot', weapon: WEAP.missile, parts: [[[-2, -0.5, -0.5], [2, 0.5, 0.5], FIRE]] },
    { id: 'planet', stellar: SPOB.port, tags: { nova_frames: 'static' }, parts: [[[-2, -2, -2], [2, 2, 2], GREY]] },
];

/** In `dir`; what it answers is for NOVA_DATA_PATH. */
export async function makeModelData(dir) {
    await makeMoreData(dir, () => {
        const [corsair, ghost] = [SHIP.corsair, SHIP.ghost].map(id => SHIPS.find(ship => ship.id === id));
        for (const ship of [corsair, ghost]) { ship.flags2 |= INERTIALESS; }
        corsair.armor = 900;
        Object.assign(ghost, { shield: 12000, maxTurrets: 1, weapons: [{ id: WEAP.missile, count: 2, ammo: 40 }] });
        ghost.animation.glowImage = RLED.corsairGlow;
    });
    const made = `${dir}-models`;
    fs.mkdirSync(made);
    for (const { id, parts, tags } of MODELS) {
        fs.writeFileSync(path.join(made, `${id}.glb`), await writeModel(boxes(parts, tags)));
    }
    fs.writeFileSync(path.join(made, 'models.json'), JSON.stringify({
        models: MODELS.map(({ parts, tags, ...model }) => ({ ...model, file: `${model.id}.glb` })),
    }));
    execFileSync(process.execPath, [TOOL, 'build', '--exposure', '1', '--out', path.join(dir, 'Plug-ins/Models'), path.join(made, 'models.json')],
        { env: { ...process.env, NOVA_DATA_PATH: dir }, stdio: ['ignore', process.env.TOLD ? 'inherit' : 'pipe', 'inherit'] });
    return dir;
}
