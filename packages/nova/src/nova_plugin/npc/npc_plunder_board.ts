import * as t from 'io-ts';
import { Emit, Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import {
    BoardedComponent, BoardedState, CargoComponent, cargoUsed, flightFleet,
    flightFleetManifest, plunderSpent, removeFromFlightFleet,
    ShipDataComponent, ShipPhysicsComponent,
} from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { letGo } from './let_go.js';
import { NpcComponent, NpcState } from './npc_component.js';
import {
    npcBoardArrived, npcBoardDocked, npcPlunderCargoPlan, npcPlunderCredits,
    NPC_PLUNDER_DOCK_MS,
} from './npc_plunder.js';
import { NpcSteeringSystem } from './npc_steering.js';
import { CreditsComponent } from '../player/index.js';

/**
 * The terminal of an NPC plunder run (gövt Flags 0x1000): the dock, the
 * claim on the hulk, the take from a disabled player, and the event that
 * tells him. The rules the run follows live in npc_plunder.ts.
 */

/**
 * Emitted (targeted at the PLUNDERED PLAYER's ship) when pirates board a
 * disabled player and rob him. The boarding happens with no dialog and
 * nothing negotiated, so this event is the only feedback there is; the
 * display turns it into the status line "<N> tons of cargo and <M>
 * credits stolen!" and the boarding beep (status_message_plugin).
 * Carries the tons and credits actually taken so the line can name them;
 * the sim never reads it back. Never mutates the simulation.
 */
export const PlayerPlunderedEvent =
    new EcsEvent<{ credits: number, tons: number }>('PlayerPlunderedEvent');
export const PlayerPlunderedEventType =
    t.type({ credits: t.number, tons: t.number });
registerSimulationBridgeEvent({ event: PlayerPlunderedEvent });

/** A board run is over, however it ended: back to ordinary business. */
function endBoardRun(npc: NpcState) {
    npc.mode = undefined;
    npc.boardTarget = undefined;
    delete npc.boardUntil;
}

/**
 * "SOME OTHER PIRATE GOT HERE FIRST": the terminal of an NPC plunder run
 * (gövt Flags 0x1000). A warship that has come to rest ON its hulk
 * (npcBoardArrived: centre on centre, velocity matched) SITS THERE for
 * NPC_PLUNDER_DOCK_MS (reference "Pirates and a disabled player (A9), wave
 * 38": about 5 s, the hulls overlapping, before the line; "NPC boarding
 * approach (npcboard)": no relative motion at all), still on it at the
 * end (npcBoardDocked, every tick: a dock that breaks starts over), then
 * spends the hulk's ONE boarding — the same durable BoardedComponent
 * record a player writes (boarding_component.ts) — and the player who
 * turns up afterwards is refused with "You can't board this ship." (stock
 * STR# 2002 index 129). The converse falls out of the same record: an NPC
 * whose prize the player boarded first (even mid-dock) finds it already
 * spent and gives up its approach.
 *
 * FROM AN NPC HULK the boarder takes nothing material: there is nowhere
 * for an NPC's plunder to go and no way for the player to observe it, so
 * the point of the behavior is the denial alone.
 *
 * FROM A DISABLED PLAYER it takes cargo and credits, then lets him go —
 * the original, measured (A9, wave 38): the cargo its own free
 * hold takes, whole commodities in a drawn order, moves into its hold
 * (npcPlunderCargoPlan, one RandomResource draw), a drawn share of
 * the cash is deducted (npcPlunderCredits, one RandomResource draw), and
 * PlayerPlunderedEvent tells the victim. Then the pirate turns
 * non-hostile toward him and, when it can, leaves the system by the
 * ordinary jump-out (npc/let_go.ts, the paid bribe's path); the player
 * stays disabled and is not shot again. The durable `plundered` record
 * makes it EXACTLY-ONCE — the same record that stops a second pirate
 * queueing up behind the first — and it clears at the same life-segment
 * boundaries a hulk's does, so jumping out or landing and departing makes
 * the player plunderable again.
 *
 * WHY THIS IS ITS OWN SYSTEM RATHER THAN AN ARM OF NpcSteeringSystem.
 * The claim is a race between ships: two warships can reach the same hulk
 * on the same tick, and a per-entity system visits them in ENTITY-MAP
 * order, which differs between a peer that built its map by insertion and
 * one restored from a wire snapshot — so whichever of them "got there
 * first" would differ between peers, and the hulk's recorded `boarder` is
 * hashed shared state. Sweeping the map in UUID-SORTED order from a
 * single once-per-tick system (SingletonComponent) removes the race
 * outright: the lexicographically smallest claimant whose dock comes due
 * first wins, on every peer, always — and the PRNG draw for the credits is
 * taken in that same sorted order, so every peer draws alike.
 */
const NpcPlunderBoardQuery = new Query(
    [NpcComponent, UUID, GetEntity] as const, 'NpcPlunderBoardQuery');

export const NpcPlunderBoardSystem = new System({
    name: 'NpcPlunderBoardSystem',
    args: [SingletonComponent, Entities, NpcPlunderBoardQuery, TimeResource,
        RandomResource, Emit] as const,
    step(_singleton, entities, npcs, time, random, emit) {
        const boarders: Array<[string, NpcState, Entity]> = [];
        for (let i = 0; i < npcs.length; i++) {
            const [npc, uuid, entity] = npcs[i];
            if (npc.mode === 'board') {
                boarders.push([uuid, npc, entity]);
            }
        }
        if (boarders.length === 0) {
            return;
        }
        if (boarders.length > 1) {
            boarders.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
        }
        for (const [uuid, npc, boarder] of boarders) {
            const prizeUuid = npc.boardTarget;
            const prize = prizeUuid !== undefined
                ? entities.get(prizeUuid) : undefined;
            const prizeMovement =
                prize?.components.get(MovementStateComponent);
            const boarderMovement =
                boarder.components.get(MovementStateComponent);
            if (!prize || prizeUuid === undefined || !prizeMovement
                || !boarderMovement
                || !prize.components.has(DisabledComponent)) {
                endBoardRun(npc);
                continue;
            }
            const boarded: BoardedState | undefined =
                prize.components.get(BoardedComponent);
            if (plunderSpent(boarded)) {
                // Beaten to it — by the player, by a rival player, or by
                // a warship earlier in this very sweep.
                endBoardRun(npc);
                continue;
            }
            if (npc.boardUntil === undefined) {
                if (!npcBoardArrived(boarderMovement, prizeMovement)) {
                    continue; // Still on the way; NpcSteeringSystem flies it.
                }
                // On top of it: stop dead there (the steering's docked
                // arm, from the next tick) and sit for the dock before the
                // take.
                npc.boardUntil = time.time + NPC_PLUNDER_DOCK_MS;
                continue;
            }
            if (!npcBoardDocked(boarderMovement, prizeMovement)) {
                // Knocked off it (a shove, a collision): the take needs the
                // boarder ON its prize, so the dock starts over from the
                // next arrival. Never a take in passing (npcboard).
                delete npc.boardUntil;
                continue;
            }
            if (time.time < npc.boardUntil) {
                continue;
            }
            prize.components.set(BoardedComponent, {
                ...boarded, boarder: uuid, active: false, plundered: true,
            });
            // A DISABLED PLAYER is boarded exactly like a hulk, but there
            // is somewhere for the booty to go, so cargo and credits
            // actually move. Written after the record, so the take and
            // the exactly-once mark are the same event: any path that
            // reaches this line has just flipped `plundered` from unset.
            const credits = prize.components.get(CreditsComponent);
            if (credits) {
                const tons = takeCargo(boarder, prize, prizeUuid, entities,
                    random.next());
                const taken = npcPlunderCredits(credits.credits,
                    random.next());
                credits.credits -= taken;
                emit(PlayerPlunderedEvent, { credits: taken, tons },
                    [prizeUuid]);
                endBoardRun(npc);
                // ...and lets him go: non-hostile toward him for the rest
                // of its visit, and off out of the system if it can leave.
                letGo(boarder, uuid, npc, prizeUuid,
                    id => entities.get(id));
                continue;
            }
            endBoardRun(npc);
        }
    },
    after: [TimeSystem, NpcSteeringSystem],
});

/**
 * Moves the plunder's cargo from the victim's hold into the boarder's, up
 * to the boarder's free hold (its effective cargo space less what it
 * already carries), whole commodities in a drawn order (`roll`,
 * npcPlunderCargoPlan). Returns the tons moved.
 *
 * The victim's hold is its FLEET's: the player's trade goods are one pool
 * that sits in its cargo escorts first (ship/fleet_holds.ts, measured at
 * the exchange), so the pirate chooses from the whole manifest and the
 * tons come out by the pool's drain order. MEASURED (backlog follow-up to
 * cargofirst, blc_pirate / blc_order): with hired 50 t + 30 t cargo
 * escorts holding all of an 80 t pool or 80 of an 85 t one (the player's
 * own hold empty or 5 t by the pool's shape), the pirate still took a
 * full 50 t ("50 tons of cargo and ... credits stolen!") off the fleet.
 */
function takeCargo(boarder: Entity, victim: Entity, victimUuid: string,
    entities: Parameters<typeof flightFleet>[0]
        & { get(uuid: string): Entity | undefined }, roll: number): number {
    const victimCargo = victim.components.get(CargoComponent);
    const boarderCargo = boarder.components.get(CargoComponent);
    const physics = boarder.components.get(ShipPhysicsComponent)
        ?? boarder.components.get(ShipDataComponent)?.physics;
    if (!victimCargo || !boarderCargo || !physics) {
        return 0;
    }
    const fleet = flightFleet(entities, id => entities.get(id), victimUuid)
        ?? { ship: { capacity: 0, cargo: victimCargo }, escorts: [] };
    const free = physics.freeCargo - cargoUsed(boarderCargo);
    let tons = 0;
    for (const [key, take] of npcPlunderCargoPlan(
        flightFleetManifest(fleet), free, roll)) {
        const taken = removeFromFlightFleet(fleet, key, take);
        if (taken > 0) {
            boarderCargo.set(key, (boarderCargo.get(key) ?? 0) + taken);
        }
        tons += taken;
    }
    return tons;
}
