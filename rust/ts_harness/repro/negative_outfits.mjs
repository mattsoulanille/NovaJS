#!/usr/bin/env node
// What TS does when a ship's outfits take more of a number than the hull has. Top speed,
// acceleration and turn rate stop at 0 (applyOutfitPhysics, main 3d226d0c; before, a ship at rest
// or an escort holding its place threw in the step). The other sums go below 0.
//   node ts_harness/repro/negative_outfits.mjs [field ...]        exit 0: every effect listed was shown
// On the synthetic set. Every ship of a room carries one pod (oütf nova:136), patched to
// take `by` of one number; the same room with a pod that takes nothing is the control.
import { applyInputs, buildSceneWorld } from '../scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../player_scene.mjs';
import { recordInputs } from '../record_inputs.mjs';

// (EXPLORE=<field> prints every ship of the control and of that field's room.)
const say = console.log;
console.log = console.warn = console.error = console.info = () => { };
const POD = 'nova:136', TICKS = 900;
const guns = [['nova:128', 2], [POD, 1]];

const room = (field, by, wing = []) => ({
    name: `negative_${field}`, system: 'nova:128', slice: 'missions', ticks: TICKS, inputSeed: 5, ships: [],
    patches: { Outfit: { [POD]: { physics: { [field]: by } } }, Ship: { 'nova:128': { outfits: { [POD]: 1 } } } },
    players: [
        { uuid: 'player-rest', peerId: 'a', shipId: 'nova:129', x: -2000, y: 0, rotation: 0.4, vx: 0, vy: 0, outfits: guns, keys: [['turnLeft', 100, 160], ['accelerate', 200, 400], ['afterburner', 500, 560]] },
        { uuid: 'player-moving', peerId: 'b', shipId: 'nova:129', x: -2000, y: 900, rotation: 1.2, vx: 60, vy: -30, outfits: guns, keys: [['turnRight', 10, 60], ['accelerate', 80, 400], ['reverse', 500, 600]] },
        { uuid: 'player-shot', peerId: 'c', shipId: 'nova:129', x: -4000, y: 0, rotation: 0, vx: 0, vy: 0, outfits: guns },
        { uuid: 'player-gun', peerId: 'd', shipId: 'nova:129', x: -4000, y: 150, rotation: 0, vx: 0, vy: 0, outfits: [['nova:128', 4]], keys: [['firePrimary', 60, 890]] },
    ],
    npcs: [
        { uuid: 'npc-rest', shipId: 'nova:129', aiType: 3, govt: 'nova:128', x: 300, y: 500, rotation: 0, vx: 0, vy: 0, outfits: guns },
        { uuid: 'npc-moving', shipId: 'nova:129', aiType: 3, govt: 'nova:129', x: 600, y: 700, rotation: -1.4, vx: -70, vy: 20, outfits: guns },
        { uuid: 'npc-trader', shipId: 'nova:128', aiType: 1, govt: 'nova:128', x: -300, y: -900, rotation: 0, vx: 0, vy: 0 },
        ...wing,
    ],
});

const escort = (uuid, more) => ({ uuid, shipId: 'nova:129', aiType: 0, govt: null, x: -1940, y: 60, rotation: 0, vx: 0, vy: 0, outfits: guns,
    hiredBy: 'player-rest', slot: 0, owner: 'a', ...more });
const ESCORTS = {
    // of a pilot at rest, itself at rest: in formation, holding its place, or sent to land
    formation: [escort('npc-escort')],
    hold: [escort('npc-escort', { components: { EscortCommand: { command: 'holdPosition' } } })],
    land: [escort('npc-escort', { components: { EscortLanding: { planet: 'planet nova:128' } } })],
};

const at = e => String(e.stack).split('\n').filter(l => /^\s+at /.test(l)).slice(0, 3)
    .map(l => l.trim().replace(/^at /, '').replace(/\(?(file:\/\/)?\/.*\/packages\//, '(').replace(/(\d+):\d+\)$/, '$1)')).join(' < ');

export async function run(field, by, wing) {
    const scene = room(field, by, wing), inputs = await recordInputs(scene);
    const out = { threw: undefined, ships: {} };
    let tick = 'genesis';
    try {
        const { world } = await buildSceneWorld(scene, 'reduced');
        await stageRecords(world, inputs);
        const records = recordsByTick(inputs);
        const part = (e, name) => { for (const [c, v] of e.components) if (c.name === name) return v; };
        for (tick = 0; tick < TICKS; tick++) {
            for (const [uuid, e] of world.entities) {
                if (!/^(player|npc)-/.test(uuid)) continue;
                const s = out.ships[uuid] ??= { min: {}, max: {}, last: 0, went: 0, turned: 0 }, m = part(e, 'MovementState');
                if (s.at) { s.went += Math.hypot(m.velocity.x, m.velocity.y) / 60; }
                s.at = [m.position.x, m.position.y];
                if (![...s.at, m.velocity.x, m.velocity.y, m.rotation.angle].every(Number.isFinite)) s.nan ??= tick;
                for (const k of ['Shield', 'Armor', 'Fuel', 'Ionization']) {
                    const v = part(e, k)?.current;
                    if (v === undefined) continue;
                    if (Number.isNaN(v)) s.nan ??= tick;
                    s.min[k] = Math.min(s.min[k] ?? v, v); s.max[k] = Math.max(s.max[k] ?? v, v);
                }
                if ([...e.components.keys()].some(c => /Exploding/.test(c.name))) s.dying ??= tick;
                if (part(e, 'DisabledComponent') !== undefined || [...e.components.keys()].some(c => c.name === 'DisabledComponent')) s.disabled ??= tick;
                if (Number.isNaN(m.turnTo?.angle)) s.nanTurn ??= tick;
                s.fastest = Math.max(s.fastest ?? 0, Math.hypot(m.velocity.x, m.velocity.y));
                if (s.angle !== undefined) s.turned += Math.atan2(Math.sin(m.rotation.angle - s.angle), Math.cos(m.rotation.angle - s.angle));
                s.angle = m.rotation.angle;
                s.last = tick;
            }
            applyInputs(world, scene, inputs.frames[tick]);
            applyPlayerRecords(world, records, tick);
            world.step();
        }
    } catch (e) {
        out.threw = { tick, message: e.message, at: at(e) };
    }
    return out;
}

const control = await run('freeMass', 0);
const c = u => control.ships[u];
const RESTING = ['player-rest', 'npc-rest', 'npc-trader'], MOVING = ['player-moving', 'npc-moving'];
const stays = (o, u) => o.ships[u].went === 0 && o.ships[u].nan === undefined && o.ships[u].nanTurn === undefined;
/** Each effect: what is shown, the room, and whether TS did it. */
const EFFECTS = {
    // At 0, none of them throws, whatever the escort was told.
    speed: [-1000, [
        ...Object.keys(ESCORTS).map(k => [`an escort (${k}) stays where it is`, k, o => !o.threw && stays(o, 'npc-escort')]),
        ['who is at rest stays so, who moves stops', undefined, o => !o.threw && RESTING.every(u => stays(o, u)) && MOVING.every(u => o.ships[u].went < 50)],
    ]],
    acceleration: [-1000, [
        ...Object.keys(ESCORTS).map(k => [`an escort (${k}) stays where it is`, k, o => !o.threw && stays(o, 'npc-escort')]),
        ['who is at rest stays so, who moves drifts on and never gets faster', undefined, o => !o.threw && RESTING.every(u => stays(o, u))
            && MOVING.every(u => o.ships[u].went > 500 && o.ships[u].fastest < 75)],
    ]],
    turnRate: [-20, [
        ...Object.keys(ESCORTS).map(k => [`an escort (${k}) never turns`, k, o => !o.threw && o.ships['npc-escort'].turned === 0]),
        ['nobody turns; a trader never gets its nose to its goal and never starts', undefined, o => !o.threw
            && [...RESTING, ...MOVING].every(u => o.ships[u].turned === 0 && c(u).turned !== 0) && stays(o, 'npc-trader') && c('npc-trader').went > 100],
    ]],
    shield: [-1000, [
        ['5% of a shield above 0 that is full again every tick: shots do no harm', undefined, o => o.ships['player-shot'].min.Shield > 0
            && o.ships['player-shot'].min.Armor === o.ships['player-shot'].max.Armor && c('player-shot').min.Armor === 0],
    ]],
    shieldRecharge: [-1000, [
        ['nobody shoots, and the shield is gone', undefined, o => o.ships['npc-rest'].min.Shield < 0 && c('npc-rest').min.Shield > 0],
    ]],
    armor: [-1000, [
        ['a ship lives on with armor 0 of -910', undefined, o => o.ships['npc-rest'].max.Armor === 0 && o.ships['npc-rest'].dying === undefined && o.ships['npc-rest'].last === TICKS - 1],
        ['the first hit past the shield destroys it; it is never disabled', undefined, o => o.ships['player-shot'].dying < c('player-shot').dying && o.ships['player-shot'].disabled === undefined],
    ]],
    armorRecharge: [-100, [
        ['nobody shoots, and the ship is disabled', undefined, o => ['player-rest', 'npc-rest', 'npc-trader'].every(u => o.ships[u].disabled !== undefined && c(u).disabled === undefined)],
    ]],
    energy: [-5000, [
        ['an empty tank of 0: no jump, no burner', undefined, o => o.ships['player-rest'].max.Fuel === 0],
    ]],
    energyRecharge: [-100, [
        ['the tank drains', undefined, o => o.ships['player-rest'].min.Fuel === 0 && c('player-rest').min.Fuel > 0],
    ]],
    deionize: [-1000, [
        ['a ship nobody shot at is ionized, for ever', undefined, o => o.ships['npc-rest'].max.Ionization > 0 && c('npc-rest').max.Ionization === 0],
    ]],
    // Nothing in the step: the room goes as the control does.
    ...Object.fromEntries([['ionization', -1000], ['freeCargo', -1000], ['afterburner', -1000], ['jumpDistanceMod', -5000], ['multiJump', -5], ['hyperspaceSpeedMod', -9], ['freeMass', 5000]]
        .map(([f, by]) => [f, [by, [['nothing', undefined, o => !o.threw && JSON.stringify(o.ships) === JSON.stringify(control.ships)]]]])),
};
if (process.env.EXPLORE) {
    say(JSON.stringify(control.ships, null, 1), JSON.stringify((await run(process.env.EXPLORE, EFFECTS[process.env.EXPLORE][0])).ships, null, 1));
    process.exit(0);
}
let missing = 0;
const fields = process.argv.slice(2);
for (const field of fields.length ? fields : Object.keys(EFFECTS)) {
    const [by, effects] = EFFECTS[field], rooms = {};
    for (const [what, escorts, shown] of effects) {
        const o = rooms[escorts] ??= await run(field, by, ESCORTS[escorts]);
        const yes = shown(o);
        if (!yes) missing++;
        say(`${yes ? 'shown ' : 'NOT SHOWN '} ${field} < 0: ${what}${o.threw ? `\n        tick ${o.threw.tick}: "${o.threw.message}" at ${o.threw.at}` : ''}`);
    }
}
process.exit(missing ? 1 : 0);
