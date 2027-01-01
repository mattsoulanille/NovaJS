// Player ships in scenes and their recorded input stream (wave 4; format note:
// rust/README.md "Player scenes and inputs"). Harness code only: a player is
// built and fed through the engine's own modules.
import './own_checkout.mjs';
import { ArmorComponent, makeShip, OutfitsStateComponent, ShieldComponent } from 'nova/dist/src/nova_plugin/ship/index.js';
import { replaceEscortShipClass } from 'nova/dist/src/nova_plugin/escorts/index.js';
import { forgetOutfitDerived } from 'nova/dist/src/nova_plugin/combat/index.js';
import { JammingComponent } from 'nova/dist/src/nova_plugin/combat/jamming_plugin.js';
import { AnimationComponent } from 'nova/dist/src/nova_plugin/core/index.js';
import { completeEntity, loadEntityGameData, loadOutfitsGameData } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { makeRoom } from 'nova/dist/src/rust_engine/room_text.js';
import { copyOf } from './bundle_text.mjs';
import { DefenseFleetsResource, stageDefenseFleets, planetEntityUuid } from 'nova/dist/src/nova_plugin/spawn/defense_fleet_system.js';
import { stageDudeSpawn } from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { ControlledByComponent } from 'nova/dist/src/nova_plugin/player/ship_control.js';
import { applyInputRecords, loadInputRecordsGameData } from 'nova/dist/src/communication/simulation_input.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { CarriedClockComponent } from 'nova/dist/src/nova_plugin/pilot/transition_prep.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';
import { applyMissionSpec } from './missions_scene.mjs'; // missions-track hook

/**
 * Inserts `scene.players`: [{uuid, peerId?, shipId, x, y, rotation, vx, vy,
 * outfits?, cargo?, fuel?, shield?, armor?, pilot?}], each as the client
 * inserts a pilot's ship (client/fleet_insertion.ts): makeShip, ControlledBy
 * {peerId}, MultiplayerData {owner: peerId}, no DeathAI. `pilot` is any other
 * component the ship carries, by TS component name, in the engine's own wire
 * encoding (SerializerResource): {"Credits": {"credits": 900}, "StrictPlay": {},
 * "SystemLegalRecords": [["nova:128", -5]], ...}.
 *
 * `scene.localPeer`: the peer this world runs for (SetControlledShipSystem's
 * CommunicatorResource); without it the world is nobody's, like the server's.
 */
export async function insertPlayers(world, scene, gameData, applyShipState, inserted = scene.players ?? []) {
    if (scene.localPeer !== undefined) {
        world.resources.set(CommunicatorResource,
            { uuid: scene.localPeer, servers: { value: new Set(['server']) } });
    }
    const serializer = world.resources.get(SerializerResource);
    for (const p of inserted) {
        const ship = makeShip(await gameData.data.Ship.get(p.shipId));
        ship.components.set(ControlledByComponent, { peerId: peerOf(p) });
        ship.components.set(MultiplayerData, { owner: peerOf(p) });
        applyShipState(ship, p);
        applyMissionSpec(ship, p); // missions-track hook: `missions`
        for (const [name, encoded] of Object.entries(p.pilot ?? {})) {
            const decoded = serializer.decodeComponent(name, structuredClone(encoded));
            if (!decoded || decoded._tag === 'Left') {
                throw new Error(`${p.uuid}: pilot.${name} ${decoded ? 'does not decode' : 'is no serialized component'}`);
            }
            ship.components.set(...decoded.right);
        }
        await completeEntity(world, ship);
        const ms = ship.components.get(MovementStateComponent);
        ms.position = new Position(p.x, p.y);
        ms.rotation = new Angle(p.rotation);
        ms.velocity = new Vector(p.vx, p.vy);
        world.entities.set(p.uuid, ship);
    }
}

/** Whether the scene's slice has systems::player. */
export const hasPilots = scene => scene.slice === 'missions' || !!scene.slice?.startsWith('player');

/** `scene.npcs[].components`: any component of the NPC, by TS name and in the
 * engine's wire encoding (as a player's `pilot`), set before the genesis
 * step. A përs (PersComponent) flies under its own name.
 *
 * The system's defence fleets are staged as the engine stages them;
 * `scene.stellarDefense` {spöb id: {dude, count}} gives stellars others. */
export async function applyPlayerScene(world, scene, gameData) {
    if (hasPilots(scene)) {
        const fleets = await stageDefenseFleets(world, await gameData.data.System.get(scene.system));
        for (const [id, { dude, count }] of Object.entries(scene.stellarDefense ?? {})) {
            fleets.set(planetEntityUuid(id), { dude: await stageDudeSpawn(world, dude), count });
        }
        world.resources.set(DefenseFleetsResource, fleets);
    }
    for (const n of scene.npcs ?? []) {
        await setComponents(world, n.uuid, n.components);
    }
}

/** Components of an entity in the world, by TS name and in the wire encoding. */
export async function setComponents(world, uuid, components) {
    const serializer = world.resources.get(SerializerResource);
    const entity = world.entities.get(uuid);
    for (const [name, encoded] of Object.entries(components ?? {})) {
        if (encoded === null) continue; // (a hired NPC, without this one)
        const decoded = serializer.decodeComponent(name, structuredClone(encoded));
        if (!decoded || decoded._tag === 'Left') {
            throw new Error(`${uuid}: components.${name} ${decoded ? 'does not decode' : 'is no serialized component'}`);
        }
        entity.components.set(...decoded.right);
        if (name === 'PersComponent') entity.name = encoded.name;
        // (as stagePersSpawn stages what a përs may give)
        if (name === 'Booty' && encoded.grant) await loadOutfitsGameData(world, encoded.grant.outfits);
    }
}

/** The data the player's systems read with getCached: all of it is loaded
 * first, as it is in a game once the pilot's client has staged it, so that no
 * answer depends on what else happened to be loaded. */
export async function loadPlayerData(gameData) {
    const ids = await gameData.ids;
    for (const type of ['System', 'Planet', 'Outfit', 'Govt', 'Ship', 'Weapon', 'Rank', 'Junk']) {
        for (const id of ids[type] ?? []) await gameData.data[type].get(id);
    }
}

// ---------------------------------------------------- ships that arrive

/** `scene.arrivals`: [{tick, uuid, ...}], ships that come in by addEntity: a
 * player spec each (`players`' keys, inputs and random included), and
 *   from:   the record's peerId (default the pilot's own; 'server'; null: none)
 *   steps:  how many steps it flew in a scratch world of the scene first (0,
 *           the default: just built, no provider has seen it)
 *   leftAt: stamps a CarriedClock: {leftAt}, or {} for null
 *   without: components, by TS name, that its pilot's client left out
 *   entity: this instead of a ship (a payload that does not decode)
 *   with:   [before, behind]: inputs of the same record
 *   fleet:  [{uuid, ...}, ...]: ships of his that come in behind him, in the same record (`before: true`: ahead of him),
 *           or at a `tick` of their own (then `from` and `with` are as above). Each is an NPC spec (`npcs`' keys: `hiredBy`,
 *           `owner`, `mission`, `components`), which flies `steps` in the scratch world as well, with the others of this list;
 *           `launched`: out of a bay, so without a name; `named`: its entity's name
 *   docked: {upgrade: shipId} or {outfits: [[id, count]]}, `stale`?: before those steps it was on the ground, as the client has it
 *           there (of a fleet's ship too): made another class (escort_deals.ts), or its outfits changed (spaceport.ts). `stale`:
 *           with the jamming (and of a class: the name and the picture) of what it was, as a client before #490 sent it.
 *   wounded: it comes with one point of armor and no shield, whatever it had after the steps
 * Returns the addEntity inputs, encoded as the client does. `build` is
 * scene_world.mjs's buildSceneWorld. */
export async function encodeArrivals(scene, build, applyShipState, buildNpc) {
    const out = [];
    for (const a of scene.arrivals ?? []) {
        if (a.entity) { out.push([a, { kind: 'addEntity', uuid: a.uuid, entity: a.entity }]); continue; }
        const { world, gameData } = await build(emptyScene(scene));
        await insertPlayers(world, scene, gameData, applyShipState, [a]);
        const all = [a, ...a.fleet ?? []], ships = [world.entities.get(a.uuid)];
        for (const f of a.fleet ?? []) {
            const ship = await buildNpc(world, gameData, f);
            if (f.launched) ship.name = undefined;
            if (f.named) ship.name = f.named;
            ships.push(ship);
        }
        // (`buildNpc`'s components, before the ship is in the world. A pilot's are set by `insertPlayers`.)
        if (all.some(f => f.docked)) {
            ships.forEach((s, k) => { deriveEntityComponents(world, s); world.entities.set(all[k].uuid, s); });
            world.step();
            for (const [k, f] of all.entries()) { world.entities.delete(f.uuid); if (f.docked) ships[k] = await dock(world, gameData, ships[k], f.docked); }
            if (a.steps) world.entities.set(a.uuid, ships[0]);
        }
        if (a.steps) ships.slice(1).forEach((s, k) => { deriveEntityComponents(world, s); world.entities.set(a.fleet[k].uuid, s); });
        for (let i = 0; i < (a.steps ?? 0); i++) world.step();
        all.forEach((f, k) => { if (f.wounded) { ships[k].components.get(ShieldComponent).current = 0; ships[k].components.get(ArmorComponent).current = 1; } });
        const inputs = all.map((f, k) => {
            const leftAt = f.leftAt ?? a.leftAt;
            if (leftAt !== undefined || a.leftAt === null) ships[k].components.set(CarriedClockComponent, leftAt == null ? {} : { leftAt });
            // (As it goes over the wire: the input is this one's alone.)
            const entity = structuredClone(world.resources.get(SerializerResource).encode(ships[k]));
            if (f.without) entity.components = entity.components.filter(([name]) => !f.without.includes(name));
            return { kind: 'addEntity', uuid: f.uuid, entity };
        });
        const same = all.map((f, k) => k && f.tick === undefined ? inputs[k] : undefined);
        const [ahead, behind] = [true, false].map(before => same.filter((x, k) => x && !!all[k].before === before));
        out.push([{ ...a, sender: a, with: [[...a.with?.[0] ?? [], ...ahead], [...behind, ...a.with?.[1] ?? []]] }, inputs[0]]);
        all.forEach((f, k) => { if (k && f.tick !== undefined) out.push([{ uuid: a.uuid, peerId: peerOf(a), ...f, ...f.from === undefined ? { sender: a } : {} }, inputs[k]]); });
    }
    return out;
}

/** The copy of `ship` that its client has while it is docked (as it left the room), once `how` is done to it. */
async function dock(world, gameData, ship, how) {
    const serializer = world.resources.get(SerializerResource), docked = serializer.decode(structuredClone(serializer.encode(ship))).right, c = docked.components;
    if (how.upgrade) {
        const before = [docked.name, [JammingComponent, AnimationComponent].map(k => [k, c.get(k)])];
        replaceEscortShipClass(docked, how.upgrade, gameData.data.Ship.getCached(how.upgrade));
        if (how.stale) {
            docked.name = before[0];
            for (const [k, v] of before[1]) if (v) c.set(k, v);
        }
    } else {
        c.set(OutfitsStateComponent, new Map(how.outfits.map(([id, count]) => [id, { count }])));
        const jamming = c.get(JammingComponent);
        forgetOutfitDerived(docked);
        if (how.stale && jamming) c.set(JammingComponent, jamming);
    }
    await loadEntityGameData(world, docked); // (the new class's picture, before the scratch world steps it)
    return docked;
}

const emptyScene = scene => ({ ...scene, ships: [], players: [], npcs: [], natural: undefined, spawner: undefined, defenseFleets: undefined,
    stellarDefense: undefined });

/** Stages the game data the records name, as every client does before it
 * applies them. */
export async function stageRecords(world, inputs) {
    if (inputs.records) await loadInputRecordsGameData(world, inputs.records);
}

/** The bundle's `added` (sim::systems::player::world_input): every addEntity
 * input, in the records' order, with `entity`, the ship as its record sends it. `alone`: the room, with nobody in it, in which
 * each of them took its step, as the engine loads one (sim::derive_check). */
export async function addedBundle(scene, inputs, build, componentsOf) {
    const added = [];
    let alone;
    for (const input of (inputs?.records ?? []).flatMap(r => r.inputs)) {
        if (input.kind !== 'addEntity') continue;
        const { world } = await build(emptyScene(scene));
        alone ??= copyOf(await makeRoom(world, { name: scene.name }));
        // (What this one names. All records each time would be the square of the pilots.)
        await stageRecords(world, { records: [{ inputs: [input] }] });
        const decoded = world.resources.get(SerializerResource).decode(structuredClone(input.entity));
        if (decoded._tag === 'Left') { added.push({ uuid: input.uuid, dropped: true, entity: input.entity }); continue; }
        const entity = decoded.right;
        const clock = entity.components.get(CarriedClockComponent);
        entity.components.delete(CarriedClockComponent);
        deriveEntityComponents(world, entity);
        const derived = componentsOf(entity);
        // (A scene says that there are such, for none is without a word; which, and in which of their arrivals, TS says.)
        const oddRounds = scene.oddRounds && oddlyLoaded(world, input.entity, derived, componentsOf);
        const ship = { uuid: input.uuid, entity: input.entity, name: entity.name, ...(clock ? { clock: { ...clock } } : {}), ...(oddRounds ? { oddRounds } : {}), derived };
        added.push(ship);
        // (`applyInputRecords` lets nobody in under that name: there is no first step of it.)
        if (input.uuid === 'singleton') continue;
        world.entities.set(input.uuid, entity);
        world.step();
        const { time, frame } = world.resources.get(TimeResource);
        // (`left`: an escort that landed in that step, say.)
        Object.assign(ship, { at: { time, frame }, provided: componentsOf(entity), ...(world.entities.has(input.uuid) ? {} : { left: true }) });
    }
    return { added, alone };
}

/** Whether the WeaponsState that the record of `encoded` sends says other rounds of a wëap (`ammoOutfits`) than the ship's oütfs give. */
function oddlyLoaded(world, encoded, has, componentsOf) {
    const bare = { ...encoded, components: encoded.components.filter(([name]) => name !== 'WeaponsStateComponent' && name !== 'CarriedClock') };
    if (!encoded.components.some(([name]) => name === 'WeaponsStateComponent')) return false;
    const { right: entity } = world.resources.get(SerializerResource).decode(structuredClone(bare));
    deriveEntityComponents(world, entity);
    const rounds = c => new Map(c.WeaponsStateComponent?.map(([id, s]) => [id, JSON.stringify(s.ammoOutfits)])), given = rounds(componentsOf(entity));
    return [...rounds(has)].some(([id, l]) => given.has(id) && given.get(id) !== l);
}

export const peerOf = player => player.peerId ?? `peer-${player.uuid}`;

/** Every control a random pilot (`pilot` profile below) may press: what
 * sim::systems::player handles. */
export const PHASE1_KEYS = ['accelerate', 'turnLeft', 'turnRight', 'reverse', 'pointTo', 'firePrimary',
    'fireSecondary', 'afterburner', 'nextSecondary', 'previousSecondary', 'resetSecondary'];

/** The orders a random pilot with `orders` gives its escorts, and whom to
 * (player_escorts stage; sim::systems::player_escorts::orders). */
const ORDERS = ['attack', 'attack', 'defend', 'formation', 'holdPosition', 'returnToBay'];
const SELECTORS = ['escortSelectFighters', 'escortSelectMedium', 'escortSelectWarships', 'escortSelectFreighters'];

/**
 * The scene's `records` for inputs.json: the engine's wire InputRecords
 * ({tick, peerId, seq, inputs}, communication/simulation_input.ts), sorted by
 * tick, then player, then seq. Per player spec:
 *   keys:   [[action, from, to], ...]  a key held for ticks from <= t < to
 *           (to === from: tapped, press and release on one tick)
 *   inputs: [[tick, SimulationInput], ...]  anything else, verbatim
 *   random: {fire?, target?, analog?, relay?, orders?} (odds; {} for the defaults)  a pilot at random
 *           controls, drawn from the player's own stream (scene.inputSeed)
 * `scene.arrivals` fly the same (`arrived`: encodeArrivals). `scene.records`:
 * more InputRecords, verbatim (the server's, or nobody's).
 */
export function recordPlayers(scene, mulberry32, arrived = []) {
    const records = [];
    const seqs = new Map();
    const emit = (player, tick, inputs) => {
        if (tick < 0 || tick >= scene.ticks || inputs.length === 0) return;
        const seq = seqs.get(player) ?? 0;
        seqs.set(player, seq + 1);
        records.push({ tick, peerId: peerOf(player), seq, inputs });
    };
    const flying = [...(scene.players ?? []), ...(scene.arrivals ?? [])];
    const targets = [...scene.ships, ...flying, ...(scene.npcs ?? [])].map(s => s.uuid);
    records.push(...scene.records ?? []);
    for (const [a, input] of arrived) {
        const inputs = [...a.with?.[0] ?? [], input, ...a.with?.[1] ?? []];
        if (a.from === undefined) emit(a.sender ?? a, a.tick, inputs);
        else records.push({ tick: a.tick, ...(a.from === null ? {} : { peerId: a.from }), seq: 0, inputs });
    }
    flying.forEach((player, index) => {
        // tick -> [[order, input], ...]: a tick's controls are one input, as
        // the client sends them (tick_inputs.ts takeTickInputs).
        const at = new Map();
        const on = (tick, what) => { if (!at.has(tick)) at.set(tick, { events: [], others: [], late: [] }); what(at.get(tick)); };
        for (const [action, from, to] of player.keys ?? []) {
            on(from, t => t.events.push({ action, state: 'start' }));
            on(to, t => t.events.push({ action, state: false }));
        }
        for (const [tick, input] of player.inputs ?? []) on(tick, t => t.others.push(input));
        if (player.random) randomPilot(player.random, mulberry32((scene.inputSeed ?? 1) * 7368787 + index), scene, player, targets, on);
        for (const tick of [...at.keys()].sort((a, b) => a - b)) {
            const { events, others, late } = at.get(tick);
            emit(player, tick, [...(events.length ? [{ kind: 'control', events }] : []), ...others]);
            // A second record of the tick (the relay retimed one): its
            // presses and releases are the held ones (ship_control.ts).
            if (late.length) emit(player, tick, [{ kind: 'control', events: late }]);
        }
    });
    return records.map((r, i) => [r, i]).sort(([a, i], [b, j]) => a.tick - b.tick || i - j).map(([r]) => r);
}

function randomPilot(profile, r, scene, player, targets, on) {
    const { fire = 0.6, target = 0.8, analog = 0.05, relay = 0.03 } = profile;
    // [key, odds of being down, mean ticks held]
    const HELD = [['accelerate', 0.6, 60], ['turnLeft', 0.25, 20], ['turnRight', 0.25, 20], ['reverse', 0.15, 40],
        ['pointTo', 0.5, 120], ['firePrimary', fire, 90], ['fireSecondary', fire, 60], ['afterburner', 0.25, 50]];
    const others = targets.filter(u => u !== player.uuid);
    for (const [action, down, mean] of HELD) {
        let t = Math.floor(r() * 30), held = false;
        while (t < scene.ticks) {
            const press = r() < down, span = 1 + Math.floor(r() * mean * 2);
            const slot = r() < relay ? 'late' : 'events';
            if (press !== held) {
                on(t, x => x[slot].push({ action, state: press ? 'start' : false }));
                held = press;
            } else if (held) {
                // The keyboard's auto-repeat, or a tap of a key held down.
                on(t, x => x[slot].push({ action, state: 'repeat' }));
            } else if (r() < 0.2) {
                on(t, x => x[slot].push({ action, state: 'start' }, { action, state: false }));
            }
            t += span;
        }
    }
    for (let t = Math.floor(r() * 60); t < scene.ticks; t += 1 + Math.floor(r() * 240)) {
        const action = ['nextSecondary', 'nextSecondary', 'nextSecondary', 'previousSecondary', 'resetSecondary'][Math.floor(r() * 5)];
        const up = t + Math.floor(r() * 4);
        on(t, x => x.events.push({ action, state: 'start' }));
        on(up, x => x.events.push({ action, state: false }));
    }
    for (let t = Math.floor(r() * 20); t < scene.ticks; t += 20 + Math.floor(r() * 400)) {
        const to = r() < target && others.length ? others[Math.floor(r() * others.length)] : r() < 0.5 ? null : player.uuid;
        on(t, x => x.others.push({ kind: 'setTarget', target: to }));
    }
    for (let t = Math.floor(r() * 600); t < scene.ticks; t += 100 + Math.floor(r() * 900)) {
        const accurate = r() < 0.5;
        on(t, x => x.others.push({ kind: 'setTurretAim', accurate }));
    }
    if (r() < analog * 5) {
        for (let t = Math.floor(r() * scene.ticks); t < scene.ticks; t += 5 + Math.floor(r() * 60)) {
            const heading = r() < 0.3 ? null : (r() * 2 - 1) * Math.PI;
            const throttle = r() < 0.3 ? null : (r() * 2.4 - 1.2);
            on(t, x => x.others.push({ kind: 'analogControl', heading, throttle }));
        }
    }
    if (profile.orders) {
        // `orders`: the mean ticks between two.
        const tap = (t, actions) => on(t, x => x.events.push(...actions.map(action => ({ action, state: 'start' })),
            ...actions.map(action => ({ action, state: false }))));
        for (let t = Math.floor(r() * profile.orders); t < scene.ticks; t += 1 + Math.floor(r() * 2 * profile.orders)) {
            const actions = [];
            if (r() < 0.35) actions.push(SELECTORS[Math.floor(r() * 4)]);
            if (r() < 0.05) actions.push(SELECTORS[Math.floor(r() * 4)]);
            if (r() < 0.9) actions.push(ORDERS[Math.floor(r() * ORDERS.length)]);
            if (r() < 0.08) actions.push(ORDERS[Math.floor(r() * ORDERS.length)]);
            if (r() < 0.15) actions.push('escortRestrictFire');
            if (actions.length) tap(t, [...new Set(actions)]);
        }
    }
}

/** inputs.json's `records` by tick (undefined where a tick has none). */
export function recordsByTick(inputs) {
    const by = new Map();
    for (const r of inputs.records ?? []) {
        if (!by.has(r.tick)) by.set(r.tick, []);
        by.get(r.tick).push(r);
    }
    return by;
}

let later = 0;
/** What TS says of the inputs that it drops while `apply` runs, a line for each (warnDrop, simulation_input.ts, which tells one a second of a peer's kind: here the clock runs faster). */
export function whatItDrops(apply) {
    const { warn } = console, { now } = Date, said = [];
    later = Math.max(later, now());
    console.warn = (...a) => { if (/^Dropping /.test(String(a[0]))) said.push(String(a[0])); warn(...a); };
    Date.now = () => later += 2000;
    try { apply(); } finally { console.warn = warn; Date.now = now; }
    return said;
}

/** Applies tick `t`'s records (after applyInputs, before world.step()). */
export function applyPlayerRecords(world, byTick, t) {
    const records = byTick.get(t);
    if (records) applyInputRecords(world, records);
}
