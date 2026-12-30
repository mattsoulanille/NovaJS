#!/usr/bin/env node
// A scene whose pilots get new hulls in the middle of what they do: node ts_harness/hull_changes.mjs <seed> <scene.json> <out.json>
//   node ts_harness/hull_changes.mjs --names <seed> <n>: n scenes of ours that it can be done to
// Every pilot of the scene (arrivals too), a few times and at random ticks, by the records that can bring it: another shïp, the same, one the data
// do not have; with oütfs that come and go, days, a name or a jump to another system in the same record; twice in a tick; keys behind it. Every other pilot
// also finds a hulk beside them, boards it, and moves over into it if it is won (or keeps it, for an escort), once or more, with such a record. The scene is
// played in the missions stage, whose TS has all of the others.
import fs from 'node:fs';
import path from 'node:path';
import { draws } from './late_room.mjs';
import { readScene } from './visitors.mjs';

const [seed, from, out] = process.argv.slice(2);
if (!out) throw new Error('see the head of this file');
// (What a scene says of the inputs it drops goes by their numbers, which change here.)
const able = s => !s.dropped && !s.refusedShips && [...s.players ?? [], ...s.arrivals ?? []].some(p => !p.entity);
if (seed === '--names') {
    const dir = path.join(import.meta.dirname, '../scenes'), rand = draws(Number(from) * 2654435761), names = fs.readdirSync(dir).sort().filter(f => able(readScene(path.join(dir, f))));
    for (let k = Number(out); k > 0 && names.length; k--) console.log(path.basename(names.splice(Math.floor(rand() * names.length), 1)[0], '.json'));
    process.exit(0);
}
const scene = readScene(from); if (!able(scene)) throw new Error(`${scene.name}: nobody to change, or it names what it drops`);
const rand = draws(Number(seed) * 2654435761 + scene.name.length), pick = l => l[Math.floor(rand() * l.length)], int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const HULLS = ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133'], KEYS = ['accelerate', 'turnLeft', 'firePrimary', 'fireSecondary', 'nextSecondary', 'hyperjump', 'land', 'cloak', 'board', 'formation'];
const OUTFITS = ['nova:128', 'nova:129', 'nova:130', 'nova:132', 'nova:134', 'nova:135', 'nova:138', 'nova:139', 'nova:140', 'nova:141', 'nova:143', 'nova:150', 'nova:151', 'nova:171', 'nova:178', 'nova:179'];
const effects = () => {
    const e = { shipChange: { shipId: rand() < 0.05 ? 'nova:7777' : pick(HULLS) } };
    if (rand() < 0.5) e.outfitsDelta = Array.from({ length: int(1, 5) }, () => [pick(OUTFITS), pick([1, 1, 2, 3, -1, -9])]);
    if (rand() < 0.2) e.creditsDelta = int(-50, 50);
    if (rand() < 0.2) e.dateDelta = int(0, 3);
    if (rand() < 0.2) e.cargoDelta = [['cargo:1', int(-3, 3)]];
    if (rand() < 0.1) e.shipName = pick(['Second', 'Third']);
    if (rand() < 0.03) e.moveToSystem = { systemId: 'nova:129', keepCoordinates: rand() < 0.5 };
    return e;
};
const input = () => pick([
    () => ({ kind: 'refuseMission', refused: { missionId: 'nova:950', ...effects() } }),
    () => ({ kind: 'refuseMission', refused: { missionId: 'nova:950', ...effects() } }),
    () => ({ kind: 'missionSetString', record: { missionId: 'nova:950', kind: pick(['failure', 'shipDone']), ...effects() } }),
    () => ({ kind: 'acceptMission', accepted: { missionId: `nova:${int(951, 990)}`, autoAborted: true, ...effects() } }),
])();
scene.slice = 'missions';
scene.name += `.hulls${seed}`;
const last = Math.min(scene.ticks - 2, 1500);
scene.ticks = Math.min(scene.ticks, 1600);
for (const p of [...scene.players ?? [], ...(scene.arrivals ?? []).filter(a => !a.entity)]) {
    p.inputs = [...p.inputs ?? []];
    // (A record of a mission can only be told to a pilot who has a log.)
    p.missions ??= [];
    for (let k = int(2, 6); k; k--) {
        const t = int(1, last), key = () => ({ kind: 'control', events: [{ action: pick(KEYS), state: pick(['start', false]) }] });
        const some = [input()];
        if (rand() < 0.3) some.unshift(key());
        if (rand() < 0.4) some.push(key());
        if (rand() < 0.15) some.push(input());
        p.inputs.push(...some.map(i => [t, i]));
    }
}
// (A bay of theirs that takes the hulk's class has it instead: then there is nothing to move over into.)
const MARINES = 'nova:156';
let hulks = 0;
for (const [p, at] of [...(scene.players ?? []).map(p => [p, 0]), ...(scene.arrivals ?? []).filter(a => !a.entity).map(a => [a, a.tick ?? 0])]) {
    if (rand() < 0.4 || at > last - 200 || p.x === undefined) continue;
    const uuid = `hulk${hulks++}`, shipId = pick(HULLS), far = ['nova:130', 'nova:132'].includes(shipId) ? 12 : 4;
    (scene.npcs ??= []).push({ uuid, shipId, x: p.x + pick([-far, far]), y: p.y + pick([-far, far]), rotation: (p.rotation ?? 0) + 0.1, vx: 0, vy: 0, aiType: 3, govt: pick(['nova:128', 'nova:129', 'nova:130']),
        shield: 0, armor: 1, ...rand() < 0.5 ? { outfits: Array.from(new Set(Array.from({ length: int(0, 7) }, () => pick([...OUTFITS, 'nova:153', 'nova:173']))), id => [id, int(1, 4)]) } : {},
        ...rand() < 0.5 ? { cargo: [['cargo:2', int(1, 9)], ['mission:nova:950', 2]] } : {} });
    Object.assign(p, { vx: 0, vy: 0, pilot: { Credits: { credits: 900 }, ...p.pilot } }); // (Nobody without money takes a prize.)
    p.outfits = [...p.outfits ?? [], ...(p.outfits ?? []).some(([id]) => id === MARINES) ? [] : [[MARINES, 1]]];
    (p.keys ??= []).push(['board', at + 8, at + 9], ['plunderCapture', at + 12, at + 13]);
    p.inputs.push([at + 5, { kind: 'setTarget', target: uuid }]);
    for (let t = at + int(14, 150); t < last; t += int(1, 400)) {
        const { shipChange, ...rest } = effects();
        p.inputs.push([t, { kind: 'captureShip', capture: { name: pick(['Heron', '']), ...rand() < 0.2 ? { escort: true } : {}, ...rand() < 0.4 ? rest : {}, ...rand() < 0.15 ? { shipChange } : {} } }]);
    }
}
if (hulks) {
    const { Outfit = {}, ...others } = scene.patches ?? {};
    scene.patches = { ...others, Outfit: { ...Outfit, [MARINES]: { ...Outfit[MARINES], marines: 400000 }, ...rand() < 0.5 ? Object.fromEntries(['nova:173', 'nova:129', 'nova:138', 'nova:134'].map(id => [id, { ...Outfit[id], persistent: true }])) : {} } };
}
fs.writeFileSync(out, JSON.stringify(scene));
