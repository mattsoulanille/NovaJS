// The missions stage's part of the scene harness (track M): scene options for
// mission ships and for the ship that holds the missions. Harness code only;
// it sets the components the owner's client puts on a mission's ships
// (missions/mission_ship_spawn.ts) and changes no engine behaviour.
import './own_checkout.mjs';
import { MissionShipComponent, PendingMissionJumpComponent } from 'nova/dist/src/nova_plugin/player/mission_ship_component.js';
import { CreditsComponent, MissionsComponent } from 'nova/dist/src/nova_plugin/player/player_state_plugin.js';
import { applyStartsDisabledData, makeHulk } from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { beginArrivalBrake } from 'nova/dist/src/nova_plugin/travel/arrival_brake.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { loadEntityGameData } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { ShipComponent } from 'nova/dist/src/nova_plugin/ship/index.js';
import { GovtComponent } from 'nova/dist/src/nova_plugin/core/govt_component.js';
import { NpcComponent } from 'nova/dist/src/nova_plugin/npc/npc_component.js';
import { applyAi2Npc, buildNpc, buildSceneWorld, componentsOf } from './scene_world.mjs';

/** An ActiveMission as mission_logic.ts makes it, without special ships. */
const MISSION = {
    acceptedDay: 0, acceptedAt: 'planet nova:128', travelPlanet: null, returnPlanet: null,
    cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null,
};
const OBJECTIVE = {
    goal: -1, systemId: null, shipStart: 0, behavior: -1, dudeId: 'nova:128', total: 1,
    satisfied: 0, complete: false, failed: false, shipDonePending: false,
};

/** A mission spec with its defaults; `live` stays a list, its wire form. */
const fullMission = ({ shipObjective, ...m }) => ({ ...MISSION, ...m,
    ...(shipObjective ? { shipObjective: { ...OBJECTIVE, ...shipObjective, live: shipObjective.live ?? [] } } : {}) });

/**
 * On a ship spec (a puppet or an NPC), before it is inserted:
 *  - `missionShip`: a MissionShipComponent ({mission, owner, aux?,
 *    untethered?, name?, subtitle?, ownerDisconnected?, attacksOwner?});
 *    with a `name` the entity is named so, as the spawner names it.
 *  - `jumpIn`: ms of a PendingMissionJump: the ship has no MovementState
 *    until then, and comes in under the arrival brake.
 *  - `missions`: [ActiveMission], a MissionsComponent; each is merged over
 *    MISSION, its `shipObjective` (if any) over OBJECTIVE, whose `live` is
 *    a list of [uuid, flags].
 *  - `credits`: a CreditsComponent.
 * No ship is a pilot's (ControlledBy) here: whoever holds `missions` stands in
 * for the owner, which the mission-ship systems do not tell apart.
 */
export function applyMissionSpec(entity, spec) {
    const c = entity.components;
    if (spec.missionShip) {
        if (spec.missionShip.name) entity.name = spec.missionShip.name;
        c.set(MissionShipComponent, { ...spec.missionShip });
    }
    if (spec.jumpIn !== undefined) {
        c.set(PendingMissionJumpComponent, { remainingMs: spec.jumpIn, movement: c.get(MovementStateComponent) });
        c.delete(MovementStateComponent);
        beginArrivalBrake(entity);
    }
    if (spec.missions) {
        c.set(MissionsComponent, new Map(spec.missions.map(m => {
            const full = fullMission(m);
            const o = full.shipObjective;
            if (o) o.live = new Map(o.live.map(([u, f]) => [u, { ...f }]));
            return [m.id, full];
        })));
    }
    if (spec.credits !== undefined) c.set(CreditsComponent, { credits: spec.credits });
}

/** The bundle's `law`: what the legal records and the contraband scan read
 * of the data beyond this system (sim::systems::reputation::load). */
export async function lawBundle(gameData) {
    const ids = await gameData.ids;
    const all = async (type, pick) => Promise.all((ids[type] ?? []).map(async id => ({ id, ...pick(await gameData.data[type].get(id)) })));
    return {
        systems: await all('System', s => ({ govt: s.govt ?? null, links: [...s.links], position: s.position })),
        ranks: await all('Rank', r => ({ affilGovt: r.affilGovt, weight: r.weight, rankFlags: r.rankFlags })),
        junk: await all('Junk', j => ({ scanMask: j.scanMask, multiplies: j.multiplies, decays: j.decays })),
    };
}

/** The hulks among a mission's ships, as its owner's client makes them
 * (mission_ship_spawn.ts): of a gövt that starts disabled, and with `hulk: true`
 * by the mission's goal (a rescue). */
async function disableMissionShip(gameData, ship, { shipId, govt, hulk }) {
    const { disableArmorFraction, physics } = await gameData.data.Ship.get(shipId);
    const { armor, armorRecharge, shield, shieldRecharge } = physics;
    const stats = { disableArmorFraction, armor, armorRecharge, shield, shieldRecharge };
    applyStartsDisabledData(ship, govt ? await gameData.data.Govt.get(govt) : undefined, stats);
    if (hulk) makeHulk(ship, stats);
}

/** The lists of ships (AcceptedMissionShip) that a SimulationInput brings. */
function shipLists(input) {
    const e = input.accepted ?? input.refused ?? input.aborted ?? input.record ?? input.capture ?? {};
    return [e.ships, e.startedMissionShips].filter(Boolean);
}

/**
 * A scene writes the mission inputs short; this makes them the engine's: a
 * mission is filled up as `missions` is, and a ship given as an NPC spec
 * ({uuid, shipId, aiType, govt, x, y, ..., missionShip, formation, hold,
 * target, npcState, hulk}) becomes {uuid, entity}, encoded by the engine, with
 * `asSent`: {component: value} added to it as it stands.
 */
export async function encodeMissionInputs(scene, inputs) {
    let built;
    for (const input of (inputs.records ?? []).flatMap(r => r.inputs)) {
        const e = input.accepted ?? input.refused ?? input.aborted ?? input.record ?? input.capture;
        if (!e || !['acceptMission', 'refuseMission', 'abortMission', 'missionSetString', 'stellarSetString', 'captureShip'].includes(input.kind)) continue;
        if (e.mission) e.mission = fullMission(e.mission);
        if (e.missionsStarted) e.missionsStarted = e.missionsStarted.map(([id, m]) => [id, fullMission(m)]);
        for (const ships of shipLists(input)) {
            for (const [k, spec] of ships.entries()) {
                if (spec.entity) continue;
                built ??= await buildSceneWorld({ ...scene, ships: [], players: [], npcs: [], spawner: undefined, defenseFleets: undefined });
                const npc = await buildNpc(built.world, built.gameData, spec);
                applyAi2Npc(npc.components, spec);
                await disableMissionShip(built.gameData, npc, spec);
                ships[k] = { uuid: spec.uuid, entity: built.world.resources.get(SerializerResource).encode(npc) };
                ships[k].entity.components.push(...Object.entries(spec.asSent ?? {}));
            }
        }
    }
    return inputs;
}

/**
 * The ships the inputs bring: their game data is staged (the client's part),
 * and each is returned as applying its record inserts it, for the bundle's
 * `missionShips` (sim::systems::missions::input): {uuid, dropped: true} if it does not decode; with `entity`, as the
 * record sends it, by which the engine knows whose it is.
 */
export async function stageInputShips(scene, world, gameData, inputs) {
    const out = [];
    let scratch;
    for (const input of (inputs.records ?? []).flatMap(r => r.inputs)) {
        for (const { uuid, entity: encoded } of shipLists(input).flat()) {
            scratch ??= (await buildSceneWorld({ ...scene, ships: [], players: [], npcs: [], spawner: undefined, defenseFleets: undefined },
                'reduced', [], gameData)).world;
            const decoded = scratch.resources.get(SerializerResource).decode(structuredClone(encoded));
            if (decoded._tag === 'Left') {
                out.push({ uuid, dropped: true, entity: structuredClone(encoded) });
                continue;
            }
            const entity = decoded.right;
            await loadEntityGameData(world, entity);
            deriveEntityComponents(scratch, entity);
            const c = entity.components;
            out.push({ uuid, entity: structuredClone(encoded), kind: 'ship', name: entity.name, components: componentsOf(entity),
                want: { id: c.get(ShipComponent).id, govt: c.get(GovtComponent)?.id ?? null, aiType: c.get(NpcComponent).aiType } });
        }
    }
    return out;
}
