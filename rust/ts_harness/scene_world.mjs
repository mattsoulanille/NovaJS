// The TypeScript side of the parity harness: builds the oracle world for a
// scene, applies recorded inputs, and extracts the shared trace format.
// Harness code only: it drives the engine through its public modules and
// changes no engine behaviour.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin'; // player-escorts track
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin'; // player-escorts track
import { fileURLToPath } from 'node:url';
import { bundleText, copyOf, plainText, readBundle, writeBundle } from './bundle_text.mjs';
export { bundleText, copyOf, plainText, readBundle, writeBundle };
import { makeSystem } from 'nova/dist/src/nova_plugin/make_system.js';
import { getSyntheticGameData, makeSyntheticGameData } from 'nova/dist/src/communication/simulation_test_fixture.js';
import { makeShip } from 'nova/dist/src/nova_plugin/ship/index.js';
import { WeaponsStateComponent } from 'nova/dist/src/nova_plugin/ship/weapons_state.js';
import { TargetComponent } from 'nova/dist/src/nova_plugin/ship/target_component.js';
import { DeathAIComponent } from 'nova/dist/src/nova_plugin/npc/npc_plugin.js';
import { completeEntity, loadEntityGameData, makeNpcShip, insertNpc } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { applyStartsDisabled } from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { IdFactoryResource, SimulationGameDataResource } from 'nova/dist/src/nova_plugin/core/index.js';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';
import { applyRoomRules, DEFAULT_ROOM_RULES, roomRulesOf } from 'nova/dist/src/nova_plugin/core/room_rules.js';
import { jsonSafe } from 'nova/dist/src/rust_engine/engine_json.js';
import { makeGameTables } from 'nova/dist/src/rust_engine/game_tables.js';
import { makeRoom, planetsOf } from 'nova/dist/src/rust_engine/room_text.js';
export { jsonSafe, planetsOf };
import { OutfitsStateComponent } from 'nova/dist/src/nova_plugin/ship/outfit_plugin.js';
import { CargoComponent } from 'nova/dist/src/nova_plugin/ship/cargo_plugin.js';
import { ArmorComponent, FuelComponent, ShieldComponent } from 'nova/dist/src/nova_plugin/ship/health_plugin.js';
import { Stat } from 'nova/dist/src/nova_plugin/core/stat.js';
import { CloakActiveComponent } from 'nova/dist/src/nova_plugin/ship/cloak_plugin.js';
import { NpcSpawnerComponent, stageDudeSpawn } from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { PlanetDataComponent } from 'nova/dist/src/nova_plugin/travel/planet_plugin.js';
import { NpcComponent } from 'nova/dist/src/nova_plugin/npc/npc_component.js';
import { Entity } from 'nova_ecs/entity';
// escorts track
import { EscortCommandComponent } from 'nova/dist/src/nova_plugin/player/escort_command.js';
import { FormationComponent } from 'nova/dist/src/nova_plugin/npc/npc_formation.js';
import { WeaponEntries, WeaponsComponent } from 'nova/dist/src/nova_plugin/combat/fire_weapon_plugin.js';
import { FiringGroupComponent } from 'nova/dist/src/nova_plugin/ship/firing_group.js';
import { ShipComponent } from 'nova/dist/src/nova_plugin/ship/index.js';
// ai2 stage
import { SystemHoldComponent } from 'nova/dist/src/nova_plugin/npc/system_hold.js';
import { ChooseRandomTargetComponent, FollowComponent, ShootAllWeaponsComponent } from 'nova/dist/src/nova_plugin/npc/npc_plugin.js';
import { AssistingComponent } from 'nova/dist/src/nova_plugin/npc/hail_component.js';
import { DamageAttributionComponent } from 'nova/dist/src/nova_plugin/reputation/reputation_plugin.js';
import { BoardedComponent } from 'nova/dist/src/nova_plugin/ship/boarding_component.js';
import {
    applyEncountersNpc, applyEncountersScene, spawnTemplateWants, stageSpawnerExtras,
} from './encounters_scene.mjs';
// player track
import { addedBundle, applyPlayerScene, hasPilots, insertPlayers, loadPlayerData, setComponents } from './player_scene.mjs';

/** The slices with the encounters stage's systems (Stage::has_encounters). */
const hasEncounters = scene => ['encounters', 'ai2', 'escorts', 'player', 'player_escorts', 'missions'].includes(scene.slice);
import { applyMissionSpec } from './missions_scene.mjs'; // missions track

export const RUST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
export const SLICES = readJson(path.join(RUST_DIR, 'slices.json'));
export const SCHEMA = readJson(path.join(RUST_DIR, 'trace_schema.json'));
/** field -> the stages that trace it (trace_schema.json `stageFields`). */
const STAGE_FIELDS = new Map();
for (const [stage, fields] of Object.entries(SCHEMA.stageFields ?? {})) {
    for (const f of fields) {
        if (!STAGE_FIELDS.has(f)) STAGE_FIELDS.set(f, new Set());
        STAGE_FIELDS.get(f).add(stage);
    }
}

/**
 * (`natural: true`: the room has the traffic of its system, as `makeSystem` puts it there.)
 * Whether the room begins as a session does, with a world that nobody has stepped: a scene with `fresh: true`, and with FRESH=1 every one
 * of the last stage that can. (`atGenesis` and `brokenRocks` need the step: they are what it would undo, and what an event does in it, of which no snapshot says a word.)
 */
export function unstepped(scene) {
    const stepped = !!scene.brokenRocks || [...scene.players ?? [], ...scene.npcs ?? []].some(s => s.atGenesis);
    if (scene.fresh && stepped) throw new Error(`${scene.name ?? 'the scene'} needs its first step (\`atGenesis\`, \`brokenRocks\`) and cannot be \`fresh\``);
    return scene.fresh ?? (process.env.FRESH === '1' && scene.slice === 'missions' && !stepped);
}

/**
 * Builds the scene's world. mode 'reduced' keeps only the slice's systems
 * (slices.json[scene.slice]); 'full' keeps all ~170. `gameData` defaults to
 * the synthetic set (getSyntheticGameData).
 *
 * Ships are PUPPETS: makeShip + DeathAIComponent (so a death removes them,
 * like an NPC), but no AI components and no ControlledBy, so nothing but the
 * recorded inputs steers them. Each is staged with completeEntity and given
 * the scene's position/rotation/velocity before insertion.
 *
 * Genesis is the world AFTER ONE STEP with no inputs (but `unstepped`): the first step runs the
 * Provide systems that complete freshly inserted entities (MovementPhysics,
 * Shield, Armor, hulls, ...), and the Rust port starts from that state.
 */
export async function buildSceneWorld(scene, mode = 'reduced', drop = [], gameData = undefined) {
    // The benchmark passes a seeded SimulationGameData (the browser
    // worker's data path); parity runs use the synthetic aggregator.
    gameData = gameData ?? await sceneGameData(scene);
    if (hasPilots(scene)) await loadPlayerData(gameData); // player-track hook
    const world = await makeSystem(scene.system, gameData, 'worker', { npcs: scene.natural === true });
    TRACE_STAGE.set(world, scene.slice);
    if (mode === 'reduced') {
        reduceWorld(world, SLICES[scene.slice]);
    } else if (drop.length) {
        reduceWorld(world, world.systemNames.filter(n => !drop.includes(n)));
    }
    // `limits: "original"`: the room rule (core/room_rules.ts), applied as
    // the room's first record does, before any ship is in.
    if (scene.limits !== undefined) {
        applyRoomRules(world, { ...DEFAULT_ROOM_RULES, limits: scene.limits });
    }
    const insertPuppets = async () => {
        for (const s of scene.ships) {
            const ship = makeShip(await gameData.data.Ship.get(s.shipId));
            ship.components.set(DeathAIComponent, undefined);
            applyShipState(ship, s);
            await completeEntity(world, ship);
            const ms = ship.components.get(MovementStateComponent);
            ms.position = new Position(s.x, s.y);
            ms.rotation = new Angle(s.rotation);
            ms.velocity = new Vector(s.vx, s.vy);
            applyMissionSpec(ship, s);
            world.entities.set(s.uuid, ship);
        }
    };
    // `npcsFirst` scenes insert the NPCs before the puppets: a puppet has
    // no ControlledBy, so shipSlotFree counts it with the NPCs
    // (ShipCaps.others), and bench110's 110 NPCs + 18 puppets fit the room
    // through insertNpc only in this order.
    if (!scene.npcsFirst) {
        await insertPuppets();
        await insertPlayers(world, scene, gameData, applyShipState); // player-track hook
    }
    // NPCs (the ai stage): built by the engine's own NPC construction path,
    // makeNpcShip + insertNpc (deriveEntityComponents), exactly as
    // spawnNpc builds a düde's ship, with the scene's uuid instead of an
    // IdFactory 'npc' id. Their govt and game data are staged first, as
    // genesis spawning stages them (getCached reads them).
    // They take no recorded inputs: NPC AI drives them.
    for (const n of scene.npcs ?? []) {
        const npc = await buildNpc(world, gameData, n);
        if (!insertNpc(world, gameData, n.uuid, npc)) {
            // The room's ship cap (engine_limits.ts: 110 NPCs / 128 ships
            // under 'novajs') refused it. `overShipCap` scenes (the
            // 200-ship benchmarks and soaks, like the puppet bench200, which
            // never meets the cap) insert it anyway with insertNpc's own
            // steps minus shipSlotFree. Nothing in the ai slice reads the
            // cap after genesis.
            if (!scene.overShipCap) {
                throw new Error(`insertNpc refused ${n.uuid} (system full; set overShipCap)`);
            }
            deriveEntityComponents(world, npc);
            applyStartsDisabled(npc, gameData);
            world.entities.set(n.uuid, npc);
        }
    }
    if (scene.npcsFirst) {
        await insertPuppets();
        await insertPlayers(world, scene, gameData, applyShipState); // player-track hook
    }
    await applyTravelScene(world, scene, gameData);
    applyAi2Scene(world, scene);
    await applyPlayerScene(world, scene, gameData); // player-track hook
    if (unstepped(scene)) return { world, gameData };
    world.step();
    // An NPC's or a player's `atGenesis: {component: encoded}`, and `lastShots: {wëap: uuid}`: what the genesis step would clear at once, but a step in play may
    // leave (the room is taken between two steps).
    for (const s of [...scene.players ?? [], ...scene.npcs ?? []].filter(s => s.atGenesis)) {
        const { lastShots, ...components } = s.atGenesis;
        await setComponents(world, s.uuid, components);
        for (const [weapon, shot] of Object.entries(lastShots ?? {})) {
            world.entities.get(s.uuid).components.get(WeaponsComponent).get(weapon).lastShot = shot;
        }
    }
    return { world, gameData };
}

/** The NPC of a spec, not inserted yet. (applyAi2Npc's options come after.) */
export async function buildNpc(world, gameData, n) {
    if (n.govt) {
        await gameData.data.Govt.get(n.govt);
    }
    const shipData = await gameData.data.Ship.get(n.shipId);
    const npc = makeNpcShip(shipData, n.aiType ?? 0, n.govt ?? null,
        new Position(n.x, n.y), new Angle(n.rotation), new Vector(n.vx, n.vy));
    applyShipState(npc, n);
    // The spawner's genesis staging (stageDudeSpawn) for this ship.
    await loadEntityGameData(world, npc);
    applyCombat2Npc(npc, n);
    applyEncountersNpc(npc, n);
    applyEscortNpc(npc, n);
    applyPlayerEscortNpc(world, npc, n); // player-escorts-track hook
    applyMissionSpec(npc, n);
    return npc;
}

/**
 * The ship track's scene options, set on a fresh ship before it is staged
 * (the loader stages the outfits' data; the derivers and providers build
 * WeaponsState, ShipPhysics and the capabilities from them):
 *   outfits: [[oütf id, count], ...]   the loadout, in this Map order
 *                                      (replaces the shïp's stock outfits)
 *   cargo:   [[key, tons], ...]        the hold (CargoComponent)
 *   fuel:    number                    starting fuel; ShipFuelProvider sets
 *                                      the bounds on the genesis tick
 *   shield, armor: number              starting shield / armor (the same:
 *                                      the stat providers set the bounds)
 */
export function applyShipState(entity, spec) {
    if (spec.outfits) {
        entity.components.set(OutfitsStateComponent,
            new Map(spec.outfits.map(([id, count]) => [id, { count }])));
    }
    if (spec.cargo) {
        entity.components.set(CargoComponent, new Map(spec.cargo));
    }
    for (const [key, component] of [['fuel', FuelComponent],
        ['shield', ShieldComponent], ['armor', ArmorComponent]]) {
        if (spec[key] !== undefined) {
            entity.components.set(component,
                new Stat({ current: spec[key], max: spec[key], min: 0, recharge: 0 }));
        }
    }
}

/**
 * Combat-remainder scene options on an NPC spec (combat2 stage):
 * `cloaked: true` starts the ship cloaked (CloakActiveComponent {active:
 * true}, as updateNpcCloak sets it): NPC cloaking decisions are not in the
 * slice, so this is how a scene gets cloaked ships.
 */
function applyCombat2Npc(npc, n) {
    if (n.cloaked) {
        npc.components.set(CloakActiveComponent, { active: true });
    }
}

/**
 * Escort scene options on an NPC spec (escorts stage):
 *   formation:   {leader, slot}     FormationComponent, as the fleet
 *                                   spawner sets it on an escort
 *   firingGroup: uuid               FiringGroup {group}, as the fleet
 *                                   spawner sets it on lead and escorts
 *   command:     {command, target?} EscortCommand
 */
function applyEscortNpc(npc, n) {
    if (n.firingGroup !== undefined) {
        npc.components.set(FiringGroupComponent, { group: n.firingGroup });
    }
    if (n.formation !== undefined) {
        npc.components.set(FormationComponent, { ...n.formation });
    }
    if (n.command !== undefined) {
        npc.components.set(EscortCommandComponent, { ...n.command });
    }
}

/** Merges a scene's `patches` for one record into it, in place. */
export function mergePatch(into, patch) {
    for (const [k, v] of Object.entries(patch)) {
        if (v && typeof v === 'object' && !Array.isArray(v)
            && into[k] && typeof into[k] === 'object' && !Array.isArray(into[k])) {
            mergePatch(into[k], v);
        } else {
            into[k] = v;
        }
    }
}

/**
 * Options on an NPC spec for a player's escort (player_escorts stage):
 *   hiredBy:    uuid     everything the client gives a hired escort
 *                        (client/fleet_insertion.ts buildHiredEscort): a slot
 *                        in that player's formation (`slot`, default 0), the
 *                        order to keep it, the player's firing group, the
 *                        PlayerEscort marker and the player's MultiplayerData
 *                        owner (`owner`, a peer id)
 *   owner:      peer id  MultiplayerData {owner}
 *   components: {name: encoded}  any other component, in the engine's own
 *                        wire encoding (like a player's `pilot`), last
 *   marks: [name]        components that are only there (null on the wire)
 */
function applyPlayerEscortNpc(world, npc, n) {
    if (n.hiredBy === undefined && n.owner === undefined && n.components === undefined && !n.marks) return;
    if (n.owner !== undefined) {
        npc.components.set(MultiplayerData, { owner: n.owner });
    }
    const all = n.hiredBy === undefined ? {} : {
        FormationComponent: { leader: n.hiredBy, slot: n.slot ?? 0 },
        EscortCommand: { command: 'formation' },
        FiringGroup: { group: n.hiredBy },
        PlayerEscort: { player: n.hiredBy, parent: n.hiredBy, provenance: 'hired', deal: { kind: 'none' } },
    };
    const serializer = world.resources.get(SerializerResource);
    const marks = (n.marks ?? []).map(name => [name, null]);
    for (const [name, encoded] of [...Object.entries({ ...all, ...n.components }).filter(e => e[1] !== null), ...marks]) { // (null: hired, but without this one)
        const decoded = serializer.decodeComponent(name, structuredClone(encoded));
        if (!decoded || decoded._tag === 'Left') {
            throw new Error(`${n.uuid}: components.${name} ${decoded ? 'does not decode' : 'is no serialized component'}`);
        }
        npc.components.set(...decoded.right);
    }
}

/**
 * The synthetic set for a scene. A scene with `patches` ({Weapon|Ship|
 * Outfit|Govt: {id: partial record}}) gets a FRESH aggregator whose cached
 * records are patched in place (plain objects merged key by key, anything
 * else replaced) before the world is built: test variants of synthetic
 * wëaps and shïps (a rocket, a submunition, an ionizing gun) without
 * changing the checked-in data. The bundle's gameData is read from the same
 * patched records, so the Rust engine sees them too.
 */
export async function sceneGameData(scene) {
    // (The installed game data, for checks that stay on this machine: real_joiners.mjs. Nothing made with them leaves rust/out.)
    const local = process.env.NOVA_LOCAL_DATA;
    const gameData = local ? await (await import('./local_data.mjs')).localGameData(local) : scene.patches ? makeSyntheticGameData() : getSyntheticGameData();
    for (const [type, records] of Object.entries(scene.patches ?? {})) {
        for (const [id, patch] of Object.entries(records)) {
            mergePatch(await gameData.data[type].get(id), patch);
        }
    }
    return gameData;
}

/**
 * The travel track's scene options (sim::systems::travel / spawn), applied
 * after every ship is in and before the genesis step:
 *  - `npcs[i].departAt`: the NPC's departure time (NpcState.departAt, ms),
 *    so a departure comes within the run (the genesis roll is 120-300 s).
 *  - `gravity`: {planetUuid: g}, the planet's PlanetData.gravity (no
 *    synthetic spöb has gravity).
 *  - `spawner`: {targetCount, nextSpawn?, entries: [{weight, dude}]}, the
 *    'npc spawner' entity spawnNpcs installs (NpcRespawnSystem tops the
 *    traffic up to targetCount). `dude` is a düde id (staged with the
 *    engine's stageDudeSpawn) or an inline {aiType, govt, ships: [{id,
 *    weight}]} (its ships and gövt staged the same way).
 */
async function applyTravelScene(world, scene, gameData) {
    for (const n of scene.npcs ?? []) {
        if (n.departAt !== undefined) {
            world.entities.get(n.uuid).components.get(NpcComponent).departAt = n.departAt;
        }
    }
    for (const [uuid, gravity] of Object.entries(scene.gravity ?? {})) {
        const e = world.entities.get(uuid);
        e.components.set(PlanetDataComponent, { ...e.components.get(PlanetDataComponent), gravity });
    }
    if (scene.spawner) {
        const entries = [];
        for (const { weight, dude, ...more } of scene.spawner.entries) {
            entries.push({ weight, ...(dude ? { dude: await stageSpawnDude(world, gameData, dude) } : {}), ...more });
        }
        // Fleets, përs, spawn bits (encounters stage).
        const extras = await stageSpawnerExtras(world, gameData, scene.spawner, entries);
        world.entities.set('npc spawner', new Entity('npc spawner').addComponent(NpcSpawnerComponent, {
            targetCount: scene.spawner.targetCount,
            entries,
            nextSpawn: scene.spawner.nextSpawn ?? -1,
            persEntries: [],
            ...extras,
        }));
    }
    applyEncountersScene(world, scene);
}

/**
 * The full NPC AI's scene options (ai2 stage, sim::systems::ai2), on an NPC
 * spec, set before the genesis step:
 *  - `npcState`: NpcState keys (npc/npc_component.ts) merged into the
 *    ship's NpcComponent: aggressor, passingThrough, mode, destination, ...
 *  - `hold`: a SystemHoldComponent of that reason.
 *  - `assisting`: {client, fuelTo?}, an AssistingComponent (as a pilot's
 *    hail sets it, encounters/hail_plugin.ts).
 *  - `boarded`: {boarder, active?, plundered?}, a BoardedComponent.
 *  - `target`: the ship's TargetComponent target.
 *  - `attribution`: a DamageAttributionComponent (reputation_plugin.ts).
 *  - `chooseRandomTarget`: {interval}, `follow: true`, `shootAll: true`: the
 *    legacy marker AI (npc/npc_plugin.ts).
 * (A disabled NPC: `armor` under its disable threshold, applyShipState.)
 */
function applyAi2Scene(world, scene) {
    for (const n of scene.npcs ?? []) {
        applyAi2Npc(world.entities.get(n.uuid).components, n);
    }
}

export function applyAi2Npc(c, n) {
    if (n.npcState) Object.assign(c.get(NpcComponent), n.npcState);
    if (n.target) c.set(TargetComponent, { target: n.target });
    if (n.hold) c.set(SystemHoldComponent, { reason: n.hold });
    if (n.assisting) c.set(AssistingComponent, { ...n.assisting });
    if (n.boarded) c.set(BoardedComponent, { ...n.boarded });
    if (n.attribution) c.set(DamageAttributionComponent, { ...n.attribution });
    if (n.chooseRandomTarget) c.set(ChooseRandomTargetComponent, { ...n.chooseRandomTarget });
    if (n.follow) c.set(FollowComponent, undefined);
    if (n.shootAll) c.set(ShootAllWeaponsComponent, undefined);
}

/** A spawner entry's düde, staged (see applyTravelScene). */
async function stageSpawnDude(world, gameData, dude) {
    if (typeof dude === 'string') {
        return await stageDudeSpawn(world, dude);
    }
    if (dude.govt) {
        await gameData.data.Govt.get(dude.govt);
    }
    for (const { id } of dude.ships) {
        const shipData = await gameData.data.Ship.get(id);
        await loadEntityGameData(world, makeNpcShip(shipData, dude.aiType, dude.govt ?? null,
            new Position(0, 0), new Angle(0), new Vector(0, 0)));
    }
    return { aiType: dude.aiType, govt: dude.govt ?? null, ships: dude.ships.map(({ id, weight, appearOn }) =>
        ({ id, weight, ...(appearOn !== undefined ? { appearOn } : {}) })),
        ...(dude.immuneToPlayer ? { immuneToPlayer: true } : {}), ...(dude.booty ? { booty: dude.booty } : {}) };
}

/** JSON-safe component map of an entity (makeBundle's form). */
export function componentsOf(entity) {
    const components = {};
    for (const [c, v] of entity.components) components[c.name] = v === undefined ? true : jsonSafe(v);
    return components;
}

/**
 * TypeScript's own ships of those that the engine makes itself (`tsShips`;
 * sim::derive_check): per spawner düde ship (key `${shipId}|${govt}|${aiType}`) the
 * ship the engine's spawn path builds, `derived` (makeNpcShip +
 * insertNpc, as inserted) and `provided` (after one step of a scratch
 * world of the same scene: what the Provide systems add).
 */
async function spawnTemplatesOf(scene, world, gameData, more = [], added = []) {
    const spawnTemplates = {};
    const spawner = world.entities.get('npc spawner')?.components.get(NpcSpawnerComponent);
    // (id, govt, aiType) of every ship that can spawn: the düdes', then the
    // encounters stage's (fleet leads, përs), and what an input or `scene.templates` ([{id, govt, aiType}]) names.
    const wants = (spawner?.entries ?? []).flatMap(({ dude }) => (dude?.ships ?? [])
        .map(({ id }) => ({ id, govt: dude.govt, aiType: dude.aiType })));
    if (hasEncounters(scene)) wants.push(...spawnTemplateWants(world, spawner, SLICES[scene.slice].includes('FormationSystem')));
    // (`beyond`: the keys of those that nothing in the room makes.)
    const keyOf = ({ id, govt, aiType }) => `${id}|${govt ?? ''}|${aiType}`, own = new Set(wants.map(keyOf));
    const beyond = [...new Set(more.map(keyOf))].filter(k => !own.has(k));
    wants.push(...more);
    {
        // Out of the way of a hypergate in the middle of the system, which would
        // take a ship that prefers one in its first tick. (An insert gives
        // every ship its own MovementState.)
        const { planets } = await gameData.data.System.get(scene.system);
        const gates = (await Promise.all(planets.map(p => gameData.data.Planet.get(p)))).filter(p => p.gate);
        const at = gates.some(p => Math.hypot(...p.position) < 1000) ? 4000 : 0;
        for (const { id, govt, aiType } of wants) {
            const key = keyOf({ id, govt, aiType });
            if (key in spawnTemplates) continue;
            const { world: scratch } = await buildSceneWorld(
                { ...scene, ships: [], players: [], npcs: [], spawner: undefined, defenseFleets: undefined }, 'reduced', [], gameData);
            const shipData = await gameData.data.Ship.get(id);
            const npc = makeNpcShip(shipData, aiType, govt,
                new Position(at, at), new Angle(0), new Vector(0, 0));
            await loadEntityGameData(scratch, npc);
            if (!insertNpc(scratch, gameData, 'template', npc)) {
                throw new Error(`spawn template ${key}: insertNpc refused`);
            }
            const derived = componentsOf(scratch.entities.get('template'));
            scratch.step();
            const provided = componentsOf(scratch.entities.get('template'));
            spawnTemplates[key] = { derived, provided };
        }
    }
    return { spawnTemplates, beyond, fighterTemplates: await fighterTemplatesOf(scene, world, gameData, spawnTemplates, added) };
}

/**
 * The fighter templates (sim::systems::bays, escorts stage), per bay wëap
 * that a ship of the world, an entrant (`added`), a spawn template, an oütf a
 * përs gives (its grant) or a fighter of such a bay mounts: the entity the engine's own BayWeaponEntry.fire inserts
 * (`derived`), launched from a carrier at rest at the origin of a scratch
 * world of the same scene, and the same fighter one step later
 * (`provided`: what the Provide systems add).
 */
async function fighterTemplatesOf(scene, world, gameData, spawnTemplates, added) {
    if (!SLICES[scene.slice].includes('BayLaunchBrakeSystem')) return {};
    const templates = {};
    // [the carrier's shïp id, its outfits (undefined: stock), a bay's id]
    const todo = [], known = new Set((await gameData.ids).Weapon);
    const mounts = async (shipId, outfits, weaponsState) => {
        for (const [id] of weaponsState ?? []) {
            if (!known.has(id)) continue; // (An escort saved with a plug-in that is gone: missing_ids.mjs.)
            if ((await gameData.data.Weapon.get(id)).type === 'BayWeaponData') todo.push([shipId, outfits, id]);
        }
    };
    for (const [, entity] of world.entities) {
        const ship = entity.components.get(ShipComponent);
        if (!ship) continue;
        const outfits = entity.components.get(OutfitsStateComponent);
        await mounts(ship.id, outfits && [...outfits].map(([id, { count }]) => [id, count]),
            entity.components.get(WeaponsStateComponent));
    }
    for (const { derived } of added.filter(a => a.derived)) {
        await mounts(derived.Ship.id, derived.OutfitsStateComponent?.map(([id, { count }]) => [id, count]),
            derived.WeaponsStateComponent);
    }
    for (const { derived } of Object.values(spawnTemplates)) {
        await mounts(derived.Ship.id, undefined, derived.WeaponsStateComponent);
    }
    // A gift goes aboard the pilot's ship, whichever that is: any hull will do.
    for (const [, { components }] of world.entities) {
        const booty = [...components].find(([c]) => c.name === 'Booty')?.[1];
        for (const { grant } of [booty ?? {}, ...components.get(NpcSpawnerComponent)?.persEntries ?? []]) {
            for (const id of grant?.outfits ?? []) {
                const [shipId] = await gameData.ids.then(ids => ids.Ship);
                await mounts(shipId, [[id, 1]], Object.entries((await gameData.data.Outfit.get(id)).weapons ?? {}));
            }
        }
    }
    while (todo.length) {
        const [shipId, outfits, bay] = todo.shift();
        if (bay in templates) continue;
        const { world: scratch } = await buildSceneWorld(
            { ...scene, ships: [], players: [], npcs: [], spawner: undefined, defenseFleets: undefined }, 'reduced', [], gameData);
        const carrier = makeShip(await gameData.data.Ship.get(shipId));
        carrier.components.set(DeathAIComponent, undefined);
        applyShipState(carrier, { outfits });
        await completeEntity(scratch, carrier);
        const ms = carrier.components.get(MovementStateComponent);
        ms.position = new Position(0, 0);
        ms.rotation = new Angle(0);
        ms.velocity = new Vector(0, 0);
        scratch.entities.set('carrier', carrier);
        const entry = scratch.resources.get(WeaponEntries).getCached(bay);
        const fighter = entry.fire(new Position(0, 0), new Angle(0), 'carrier', undefined, 'carrier',
            new Vector(0, 0));
        if (!fighter) {
            throw new Error(`fighter template ${bay}: the launch was refused`);
        }
        const derived = componentsOf(fighter);
        scratch.step();
        templates[bay] = { derived, provided: componentsOf(fighter), carrierSpeed: ms.velocity.length }; // (sim::derive_check)
        await mounts(derived.Ship.id, undefined, derived.WeaponsStateComponent);
    }
    return templates;
}

/** Removes every system not in `allow` (harness-only: World has no public
 * system lookup by name, so this reads its private name map).
 *
 * The kept systems keep the FULL world's relative order. Removing systems
 * makes World re-sort what is left, and an order edge that ran through a
 * removed system is lost there (e.g. DropExplodingTarget is `after`
 * DropCloakedTarget, which is after TargetIndexProvider, ...; without them
 * it sorts by name to the front, ahead of ProjectileGuidanceSystem, and a
 * missile whose target starts exploding stops homing one tick early). So
 * after the removals the harness installs the full order restricted to
 * `allow` (private `setSystems`; nothing registers systems afterwards, and
 * assertFullOrder checks that at the end of a run). */
export function reduceWorld(world, allow) {
    const keep = new Set(allow);
    const fullOrder = world.systemNames;
    const byName = world['nameSystemMap'];
    for (const name of fullOrder) {
        if (!keep.has(name)) {
            world.removeSystem(byName.get(name));
        }
    }
    const missing = allow.filter(n => !world.systemNames.includes(n));
    if (missing.length) {
        throw new Error(`slice names unknown systems: ${missing.join(', ')}`);
    }
    const restricted = fullOrder.filter(n => keep.has(n));
    world['setSystems'](restricted.map(n => byName.get(n)));
    world['harnessOrder'] = restricted;
    assertFullOrder(world);
}

/** Throws if the world re-sorted its systems after reduceWorld installed
 * the full world's order (a system registered later would do that). */
export function assertFullOrder(world) {
    const want = world['harnessOrder'];
    if (want && world.systemNames.join() !== want.join()) {
        throw new Error('the reduced world re-sorted its systems after reduceWorld');
    }
}

/**
 * Applies one tick's inputs before world.step(). Must match Rust
 * sim::inputs::apply_inputs exactly. frame[i] = [turn, thrust, primary,
 * secondary, target] for scene.ships[i]; target is a ship index or -1.
 */
export function applyInputs(world, scene, frame) {
    for (let i = 0; i < frame.length; i++) {
        const [turn, thrust, primary, secondary, target] = frame[i];
        const e = world.entities.get(scene.ships[i].uuid);
        if (!e) continue;
        const ms = e.components.get(MovementStateComponent);
        if (ms) {
            ms.turning = turn;
            ms.accelerating = thrust;
        }
        const ws = e.components.get(WeaponsStateComponent);
        if (ws) {
            for (const [, state] of ws) {
                state.firing = state.fireGroup === 'secondary' ? secondary !== 0 : primary !== 0;
            }
        }
        const tc = e.components.get(TargetComponent);
        if (tc) {
            tc.target = target >= 0 ? scene.ships[target].uuid : undefined;
        }
    }
}

// ---------------------------------------------------------------- traces

const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);
export function hex(x) {
    F64[0] = x;
    return U64[0].toString(16).padStart(16, '0');
}

function encodeValue(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'number') return hex(v);
    if (typeof v === 'boolean' || typeof v === 'string') return v;
    throw new Error(`trace field is not a scalar: ${typeof v} ${JSON.stringify(v)}`);
}

function walk(value, props) {
    for (const p of props) {
        if (value === undefined || value === null) return undefined;
        value = value instanceof Map ? value.get(p) : value[p];
    }
    return value;
}

function componentsByName(entity) {
    const out = new Map();
    for (const [c, v] of entity.components) out.set(c.name, v);
    return out;
}

/** The scene stage (slice name) of each scene world, for `stageFields`. */
const TRACE_STAGE = new WeakMap();

/** Whether the clock of a bay is what a fighter that docks after that bay was sold leaves (bay_plugin.ts `dockFighter`). Nothing reads it, and the engine does not keep it (DESIGN_BASELINE.md 2.2). */
const leftOfABay = c => c.burstCount === 0 && !c.reloadingBurst && !c.wasFiring && c.exitIndex === 0 && c.lastShot === undefined;

/** Fields of one entity per the schema. A field of `SCHEMA.stageFields`
 * (keyed by stage) is null outside its stages: the earlier stages' slices
 * do not create its component, the full world does (reduced = full).
 * `isBay`: whether the wëap of that id is a bay, or none of the data (which gets a clock in no other way). */
export function entityFields(entity, kind, stage = undefined, isBay = () => false) {
    const comps = componentsByName(entity);
    const f = {};
    for (const spec of SCHEMA.fields[kind]) {
        if (STAGE_FIELDS.has(spec) && !STAGE_FIELDS.get(spec).has(stage)) {
            f[spec] = null;
            continue;
        }
        // 'has:Comp': whether the entity holds the component (true / null),
        // for marker-like components whose value carries no traced field.
        if (spec.startsWith('has:')) {
            f[spec] = comps.has(spec.slice(4)) ? true : null;
            continue;
        }
        // 'str:Comp.path': the value when it is a string, else null (a
        // field that holds either an object or a uuid, e.g. turnTo).
        if (spec.startsWith('str:')) {
            const [comp, ...props] = spec.slice(4).split('.');
            const v = walk(comps.get(comp), props);
            f[spec] = typeof v === 'string' ? v : null;
            continue;
        }
        const m = /^([^.[]+)(\[\*\])?(?:\.(.*))?$/.exec(spec);
        if (!m) throw new Error(`bad schema path ${spec}`);
        const [, comp, star, rest] = m;
        const props = rest ? rest.split('.') : [];
        const value = comps.get(comp);
        if (star) {
            if (value === undefined) continue;
            for (const [key, item] of value) {
                if (comp === 'WeaponsComponent' && isBay(key) && leftOfABay(item) && !comps.get('WeaponsStateComponent')?.has(key)) continue;
                f[`${comp}[${key}]${rest ? '.' + rest : ''}`] = encodeValue(walk(item, props));
            }
        } else if (value !== undefined || comps.has(comp)) {
            f[spec] = encodeValue(walk(value, props));
        } else {
            f[spec] = null;
        }
    }
    return f;
}

export function kindOf(entity) {
    for (const rule of SCHEMA.kinds) {
        for (const [c] of entity.components) {
            if (c.name === rule.has) return rule.kind;
        }
    }
    return undefined;
}

export function traceLine(world, tick) {
    const time = world.resources.get(TimeResource);
    const rng = world.resources.get(RandomResource).getState();
    const ids = world.resources.get(IdFactoryResource).getState();
    const e = [];
    for (const [uuid, entity] of world.entities) {
        const kind = kindOf(entity);
        if (!kind) continue;
        e.push({ id: uuid, k: kind, f: entityFields(entity, kind, TRACE_STAGE.get(world), id => (world.resources.get(SimulationGameDataResource).data.Weapon.getCached(id)?.type ?? 'BayWeaponData') === 'BayWeaponData') });
    }
    return {
        tick,
        g: {
            time: hex(time.time), delta_s: hex(time.delta_s), delta_ms: hex(time.delta_ms),
            frame: hex(time.frame), rng: rng.join(','), ids: String(ids),
        },
        e,
    };
}

// ---------------------------------------------------------------- bundle

/** The genesis bundle the Rust engine loads (sim::scene::load_bundle). `ships: false`: without `tsShips`, whose making takes most of the time. */
export async function makeBundle(scene, world, gameData, inputs = undefined, missionShips = [], { ships = true, baseline } = {}) {
    // `baseline` {tick, entities, singleton, resources}: the room is as the server sends it, not a dump of `world`, which has restored it.
    const { scene: name, system, instance, fixedDeltaMs, systemInterference, systemGovt, encounters, defenseFleets, rules, ...start } =
        await makeRoom(world, { name: scene.name, baseline });
    // (The game's own makers, rust_engine/, know the whole engine only: an earlier stage gets what its slice reads.)
    const { gameData: data, outfitOrder, weaponOrder, hulls, otherIds, systems, law, junk } =
        JSON.parse(new TextDecoder().decode((await makeGameTables(gameData)).bytes));
    const { added, alone } = ships && hasPilots(scene) ? await addedBundle(scene, inputs, s => buildSceneWorld(s, 'reduced', [], gameData), componentsOf) : { added: [] }; // player-track hook
    return {
        scene: name,
        ...(process.env.ALL_FLAGS ? { allFlags: true } : {}), // (sim::flags)
        // (Not for the engine: bundle_text.mjs writes it into a file of its own.)
        tsShips: ships ? {
            ...await spawnTemplatesOf(scene, world, gameData, [...missionShips.flatMap(s => s.want ?? []), ...scene.templates ?? []], added),
            // What the inputs bring (sim::systems::player::arrival).
            added, ...(alone ? { alone } : {}), missionShips: missionShips.map(({ want, ...s }) => s),
            // Parts of the reasons for which ships of the scene are rightly turned away (nova_sim derive).
            ...(scene.refusedShips ? { refusedShips: scene.refusedShips } : {}),
            // Its records send `ammoOutfits` that their ships' oütfs do not give. (`oddCounts`: wëaps, which ships or `true`.)
            ...(scene.oddRounds ? { oddRounds: true } : {}), ...(scene.made_with?.includes('--values') ? { oddCounts: true } : scene.oddCounts ? { oddCounts: scene.oddCounts } : {}),
        } : undefined,
        system, instance, fixedDeltaMs,
        systemOrder: world.systemNames,
        ...start, systemInterference, systemGovt,
        ...(hasEncounters(scene) ? { encounters } : {}),
        ...(hasPilots(scene) ? { systems, junk, defenseFleets } : {}), // player-track hook
        ...(scene.slice === 'missions' ? { law } : {}),
        gameData: data, weaponOrder, outfitOrder,
        ...(hasPilots(scene) ? { otherIds } : {}),
        hulls, rules,
    };
}
