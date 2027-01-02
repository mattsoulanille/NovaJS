/**
 * ============================================================================
 * The local player's ship left the world and no event said why (#342)
 * ============================================================================
 *
 * The client follows its own ship out of a system only when it sees the
 * transfer's event: FinishJumpEvent (hyperspace), GateTransitEvent (a
 * wormhole) or MissionSystemMoveEvent (a set string's Mxxx / Nxxx). The
 * simulation deletes the ship on the same tick. The bridge host does not
 * forward every event it emits: one re-emitted at or before the tick the
 * display has already been sent is dropped (a correction that moved the
 * departure back), and so is every event of a resync's replay
 * (communication/simulation_bridge_host.ts). The removal still reaches the
 * display as state, so the ship was simply gone: the state stayed
 * `inSpace` in a world with no player in it, with nothing to save and no
 * way on but Escape.
 *
 * {@link LostTransferWatch} is the client's own check. The frame pump
 * tells it of every removal of the local player's ship and of what the
 * frame's events explained (a transfer the client is following, a death).
 * A removal nothing explained is held for {@link LOST_TRANSFER_GRACE_MS}
 * (a correction may put the ship straight back). If it is still gone, the
 * transfer is read from STATE and followed exactly as its event would
 * have been (client/transit.ts):
 *
 *   hyperspace  the ship's last JumpComponent was a departure stage: it
 *               names the destination, and the departure's own kinematics
 *               and fuel charge are stamped on the copy the client holds
 *               ({@link departedByHyperspace}).
 *   wormhole    the ship's selected stellar was a wormhole and the ship
 *               sat inside its entry window ({@link wormholeEntered}).
 *   move        the client itself had just sent a record whose set string
 *               moves the player ({@link PendingMove}); the record's other
 *               effects, which the display never saw (the simulation
 *               applied them on the tick the ship left), are replayed on
 *               the copy with the simulation's own apply function.
 *
 * NOT A TRANSFER, and left alone: a landing or a gate dock (the state is
 * not `inSpace`: the pump removed the ship itself), a death (the
 * DeathEvent, or a ship last seen exploding), an ordinary resync (the
 * ship is not removed), and a reconnect's re-entry (the ship comes back;
 * the watch also holds off while the connection is down and for
 * {@link CONNECTION_HOLD_MS} after it changes). A removal with no
 * evidence of any transfer is reported once, and nothing is done but this:
 *
 * A SHIP THAT WAS BEING DESTROYED ("Respawn after death" off; the host's
 * seenDestroyed) has most likely died in ticks that a resync swallowed,
 * and there is nothing left to wait for. Nobody can say so for certain, so
 * the pilot is not ended: once the simulation has run on without the ship
 * for as long as a death holds the view, {@link shipGivenUp} takes the
 * player to the title, where the pilot is as last saved (title/
 * game_exit.ts exitLost). A ship that comes back before that flies on. So
 * does the wait while the ship may be on its way: the connection is down or
 * just back, or the simulation says that it is rebuilding its world or has
 * the ship still to put back (SimulationFrame `reentering`). But nobody
 * waits for longer than {@link SHIP_GIVEN_UP_MS}.
 *
 * WHY IT IS NOT CALLED A DEATH. It was tried (2027-01-01): the bridge host,
 * which has the world from before the resync, told the DeathEvents that the
 * resync had swallowed, for ships whose explosion had begun on a tick the
 * room had settled. But what has settled is the room's LOG, not this page's
 * world: one that has forked shows an explosion that the room never had,
 * while the real ship jumps away, and the pilot would be dead for it. Most
 * resyncs on a live connection come BECAUSE the page has forked, often
 * before anything has said so. Neither the page nor its simulation has
 * anything to tell such an explosion from a real one; only the room's own
 * simulation could say it.
 *
 * Client-local: the ship goes back into a simulation only through the
 * ordinary system entry's insertion record.
 */
import { isLeft } from 'fp-ts/lib/Either.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { SimulationTimeResource } from '../display/simulation_time.js';
import { SimulationGameDataResource, Stat } from '../nova_plugin/core/index.js';
import { SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import type { SystemMove } from '../nova_plugin/missions/index.js';
import {
    ControlledByComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    LegalGeography, LegalGeographyResource,
} from '../nova_plugin/reputation/index.js';
import {
    clearPlunderRecord, ExplodingComponent, FUEL_PER_JUMP, FuelComponent,
    getShipMovementPhysics, leaveCombat, TargetComponent,
} from '../nova_plugin/ship/index.js';
import {
    enteringHyperspace, GateArrivalComponent, inLandingZone,
    JUMP_DISTANCE, JumpComponent, PlanetComponent, PlanetDataComponent,
    PlanetTargetComponent, PLAYER_JUMP_ARRIVAL_MARGIN_S, stellarLandingRange,
    WormholeWindowComponent,
} from '../nova_plugin/travel/index.js';
import type { SimulationGameDataInterface } from './gamedata/simulation_game_data.js';
import { departedShipPhysics } from './jump_days.js';
import { PLAYER_KILLED_TITLE_DELAY_MS } from './player_death.js';
import type { DepartingShip } from './transit.js';

/**
 * How long an unexplained removal of the player's ship is held before it
 * is acted on, in ms of the pump's clock. A correction can take the ship
 * out and put it back (FleetLedger.escortReturned is the escorts' side of
 * the same thing), and an input up to a second late still rewrites
 * history (docs/rollback_multiplayer.md, "The settle window").
 */
export const LOST_TRANSFER_GRACE_MS = 1000;
/**
 * How long after the connection drops, returns or changes identity the
 * watch does nothing: a reconnect's re-entry takes this peer's fleet out
 * of the room's history and inserts it again (simulation_bridge_host.ts
 * reenter), and the ship is briefly in no world for a known reason.
 */
export const CONNECTION_HOLD_MS = 10_000;
/**
 * How long a record the client sent stays an explanation for its ship
 * leaving: the record applies within a few ticks, or, behind a resync,
 * within the resync (about 20 s at the outside).
 */
export const PENDING_MOVE_MS = 30_000;
/**
 * Slack on the wormhole's entry window when judging where the ship was
 * last drawn: the display's position is a frame or two of extrapolation
 * off the simulation's, and the ship was moving at under 20 px/s.
 */
const WORMHOLE_WINDOW_SLACK = 1.25;

/**
 * The most that one step of the simulation's clock adds to the time it has
 * run without the ship. A longer gap is a resync, a silent connection or a
 * page in the background: the ship may be on its way back in the next
 * frames, so no more of the gap counts than a slow machine's frame takes.
 * (So too for the time between two checks, in which nobody waited.)
 */
const MAX_RUN_GAP_MS = 250;

/**
 * The longest the player waits for a destroyed ship that may be on its way
 * back. More than any re-entry takes that still succeeds: the bridge host
 * waits up to 90 s for a room to let go of the old connection's ships.
 */
export const SHIP_GIVEN_UP_MS = 120_000;

/** Fires, each frame, while the player's destroyed ship is given up (see
 * the module comment). */
export const shipGivenUp = new Subject<void>();

/** A record the client sent whose set string moves the player. */
export interface PendingMove {
    readonly move: SystemMove;
    /**
     * Applies the record to the controlled ship of `world` (one of the
     * simulation's own apply functions). Undefined for a record that
     * cannot be replayed out of its world (a capture): its move is then
     * not recovered.
     */
    readonly replay: ((world: World, peerId: string | undefined) => void)
        | undefined;
}

/** What the last state of a vanished ship says happened to it. */
export type LostShipVerdict =
    | { kind: 'death' }
    | { kind: 'move', pending: PendingMove }
    | { kind: 'hyper', to: string }
    | {
        kind: 'wormhole', fromSpob: string,
        destinationSpob: string | null, randomDraw: number,
        emergenceAngle: number | null,
    }
    | { kind: 'unknown' };

/** `record.moveToSystem`, if the record carries one. */
export function moveOfRecord(record: unknown): SystemMove | undefined {
    const move = (record as { moveToSystem?: Partial<SystemMove> } | null
        | undefined)?.moveToSystem;
    return move && typeof move.systemId === 'string'
        && typeof move.keepCoordinates === 'boolean'
        ? { systemId: move.systemId, keepCoordinates: move.keepCoordinates }
        : undefined;
}

/**
 * The wormhole `ship` (a display entity, as last drawn) had entered, if
 * its state says so: its selected stellar is a wormhole of `entities` and
 * the ship sat inside that wormhole's entry window with no jump under way
 * (the land key is ignored during one). The exit is the one the wormhole
 * is holding (room rule `wormholes: 'novajs'`: the entry itself reopened
 * the window, on the tick the ship left) or, with none held, a draw of
 * the client's own (`draw`).
 */
export function wormholeEntered(ship: Entity,
    entities: ReadonlyMap<string, Entity>, simTime: number, draw: () => number):
    Extract<LostShipVerdict, { kind: 'wormhole' }> | undefined {
    const target = ship.components.get(PlanetTargetComponent)?.target;
    const stellar = target !== undefined ? entities.get(target) : undefined;
    const planet = stellar?.components.get(PlanetComponent);
    const data = stellar?.components.get(PlanetDataComponent);
    const gate = data?.gate;
    const shipAt = ship.components.get(MovementStateComponent)?.position;
    const stellarAt = stellar?.components.get(MovementStateComponent)?.position;
    if (!stellar || !planet || gate?.kind !== 'wormhole' || !shipAt
        || !stellarAt || ship.components.has(JumpComponent)) {
        return undefined;
    }
    if (!inLandingZone(shipAt.x - stellarAt.x, shipAt.y - stellarAt.y,
        stellarLandingRange(data) * WORMHOLE_WINDOW_SLACK)) {
        return undefined;
    }
    const held = stellar.components.get(WormholeWindowComponent);
    if (held && simTime < held.until) {
        return {
            kind: 'wormhole', fromSpob: planet.id,
            destinationSpob: held.destinationSpob,
            randomDraw: held.randomDraw,
            emergenceAngle: gate.emergenceAngle,
        };
    }
    // NOT SIM RANDOMNESS (see client/transit.ts leaveGateMap): the draw
    // rides to every peer inside the GateArrivalComponent on the player's
    // insertion record, and nothing in the system left ever reads which
    // exit this ship took.
    const randomDraw = draw();
    return {
        kind: 'wormhole', fromSpob: planet.id,
        destinationSpob: gate.destinations.length === 0 ? null
            : gate.destinations[
                Math.floor(randomDraw * gate.destinations.length)],
        randomDraw,
        emergenceAngle: gate.emergenceAngle,
    };
}

/**
 * Reads what happened to the local player's `ship` (the display entity as
 * it stood when the simulation removed it) with no event to say. Death is
 * asked first: a ship last seen exploding died, whatever else it was
 * doing. Then a move the client itself asked for (it also drops any jump,
 * as MissionSystemMoveSystem does), a hyperspace departure, a wormhole.
 */
export function readLostShip(ship: Entity, context: {
    entities: ReadonlyMap<string, Entity>,
    simTime: number,
    pendingMove: PendingMove | undefined,
    draw?: () => number,
}): LostShipVerdict {
    if (ship.components.has(ExplodingComponent)) {
        return { kind: 'death' };
    }
    if (context.pendingMove) {
        return { kind: 'move', pending: context.pendingMove };
    }
    const jump = ship.components.get(JumpComponent);
    if (jump && enteringHyperspace(jump) && !jump.vanish && jump.to
        && jump.follows === undefined) {
        return { kind: 'hyper', to: jump.to };
    }
    return wormholeEntered(ship, context.entities, context.simTime,
        context.draw ?? Math.random) ?? { kind: 'unknown' };
}

/**
 * Makes `ship` (the client's own copy) the ship FinishJumpEvent would
 * have carried: what JumpSequenceSystem's departure and JumpFromSystem do
 * on the tick a jump leaves (nova_plugin/travel/jump_plugin.ts). Arrival
 * kinematics on the side of the destination facing the origin, coasting
 * in at the hull's top speed (and one step along, see below); the
 * sequence at 'arriving'; one jump's fuel; the plunder record cleared. Every component is replaced, never
 * edited.
 */
export async function departedByHyperspace(ship: Entity,
    gameData: SimulationGameDataInterface): Promise<void> {
    const jump = ship.components.get(JumpComponent);
    const movement = ship.components.get(MovementStateComponent);
    if (!jump || !movement) {
        return;
    }
    const physics = await departedShipPhysics(ship, gameData);
    const maxVelocity = physics
        ? getShipMovementPhysics(physics).maxVelocity : 0;
    const heading = new Angle(jump.direction);
    const unit = heading.getUnitVector();
    // The departure stamps the arrival point and the ship then coasts
    // the rest of that tick before JumpFromSystem takes it out of the
    // world, so the ship the event carries is one step inside it.
    const distance = JUMP_DISTANCE + maxVelocity * PLAYER_JUMP_ARRIVAL_MARGIN_S
        - maxVelocity * SIMULATION_STEP_MS / 1000;
    ship.components.set(MovementStateComponent, {
        ...movement,
        position: new Position(-unit.x * distance, -unit.y * distance),
        velocity: unit.scale(maxVelocity),
        rotation: heading,
        turnTo: heading,
        targetSpeed: maxVelocity,
        teleportCount: (movement.teleportCount ?? 0) + 1,
    });
    const { stageStart: _stageStart, departAt: _departAt, ...rest } = jump;
    ship.components.set(JumpComponent, { ...rest, stage: 'arriving' });
    const fuel = ship.components.get(FuelComponent);
    if (fuel) {
        ship.components.set(FuelComponent, new Stat({
            current: Math.max(fuel.min, fuel.current - FUEL_PER_JUMP),
            recharge: fuel.recharge, max: fuel.max, min: fuel.min,
        }));
    }
    clearPlunderRecord(ship);
}

/**
 * Makes `ship` the ship GateTransitEvent would have carried
 * (GateDepartureSystem): tagged with where it comes out, and out of the
 * fight it left.
 */
export function departedByWormhole(ship: Entity,
    entry: Extract<LostShipVerdict, { kind: 'wormhole' }>): void {
    ship.components.set(GateArrivalComponent, {
        destinationSpob: entry.destinationSpob,
        emergenceAngle: entry.emergenceAngle,
        randomDraw: entry.randomDraw,
    });
    leaveCombat(ship);
}

/**
 * The ship MissionSystemMoveEvent would have carried: `ship` with the
 * record that moved it applied. The simulation applied the record and
 * took the ship out on the same tick, so the display's last copy is the
 * ship from BEFORE it; the record is replayed here by the simulation's
 * own apply function, in a scratch world that holds nothing but the copy
 * (and what the apply reads: the game data, the legal geography). Then
 * what MissionSystemMoveSystem drops. Returns the entity the player ends
 * up in (a change of ship swaps the hull).
 */
export function departedByMove(ship: Entity, uuid: string,
    pending: PendingMove, context: {
        gameData: SimulationGameDataInterface,
        legalGeography: LegalGeography | undefined,
    }): Entity {
    let moved = ship;
    if (pending.replay) {
        const scratch = new World();
        scratch.resources.set(SimulationGameDataResource, context.gameData);
        if (context.legalGeography) {
            scratch.resources.set(LegalGeographyResource,
                context.legalGeography);
        }
        scratch.entities.set(uuid, ship);
        pending.replay(scratch,
            ship.components.get(ControlledByComponent)?.peerId);
        moved = scratch.entities.get(uuid) ?? ship;
        scratch.entities.delete(uuid);
    }
    moved.components.delete(JumpComponent);
    moved.components.delete(TargetComponent);
    moved.components.delete(PlanetTargetComponent);
    return moved;
}

/** What the watch needs from the session. */
export interface LostTransferHost {
    /** Whether the client is `inSpace` in `world` (not docked, not in a
     * transit, not torn down). */
    inSpaceIn(world: World): boolean;
    /** Whether the socket is up. */
    connected(): boolean;
    readonly gameData: SimulationGameDataInterface;
    legalGeography(): LegalGeography | undefined;
    /** The follow-throughs of client/transit.ts. */
    readonly follow: {
        hyper(data: DepartingShip & { to: string }): void;
        gate(data: DepartingShip
            & { fromSpob: string, destinationSpob: string | null }): void;
        move(data: DepartingShip
            & { systemId: string, keepCoordinates: boolean }): void;
    };
    /** Whether the player's `ship`, last drawn at sim time `lastSeen`, was
     * being destroyed for good (player_death.ts seenDestroyed). */
    seenDestroyed(world: World, uuid: string, ship: Entity,
        lastSeen: number): boolean;
    /** The wormhole draw (Math.random by default; a spec pins it). */
    draw?: () => number;
}

interface MissingShip {
    readonly world: World;
    readonly uuid: string;
    /** The client's own copy (a serializer round trip of the display
     * entity, as FleetLedger.noteRemoved keeps a lost escort). */
    readonly entity: Entity;
    readonly since: number;
    readonly verdict: LostShipVerdict;
    /** Destroyed for good as it was last drawn, with no transfer to follow. */
    readonly destroyed: boolean;
    /** How long the simulation has run on without it since it could last
     * be on its way back, in ms. */
    ranWithout: number;
    /** How long the player has been without it, in ms. */
    waited: number;
    reported: boolean;
}

export class LostTransferWatch {
    /** Uuids whose removal the frame being applied has explained. */
    private readonly explained = new Set<string>();
    private pendingMove: (PendingMove & { world: World, sentAt: number })
        | undefined;
    private missing: MissingShip | undefined;
    private recovering = false;
    private holdUntil = -Infinity;
    /** The sim time of `world` at the last check, and when it got there. */
    private clock: { world: World, simTime: number, at: number } | undefined;
    private lastCheck = -Infinity;
    /** The last frame said that the ship may be on its way back. */
    private reentering = false;

    constructor(private readonly host: LostTransferHost) { }

    /** The ship the watch is holding as missing, for diagnostics. */
    get missingShip(): { uuid: string, verdict: LostShipVerdict } | undefined {
        return this.missing
            && { uuid: this.missing.uuid, verdict: this.missing.verdict };
    }

    /**
     * Whether the player's ship was being destroyed and is in no world now,
     * with no event to say that it died (see the module comment).
     */
    get destroyedShipMissing(): boolean {
        return this.missing !== undefined && this.missing.destroyed
            && this.host.inSpaceIn(this.missing.world)
            && !this.shipIsBack(this.missing);
    }

    /**
     * A frame event accounts for `uuid` leaving the world: a transfer the
     * client is following, or a death. Good for the frame being applied
     * (see {@link endFrame}): the simulation emits these on the tick it
     * removes the ship, so the event and the removal share a frame.
     */
    explain(uuid: string): void {
        this.explained.add(uuid);
    }

    /** The frame has been applied: its explanations are spent. `reentering`:
     * the frame's own (simulation_frame.ts). */
    endFrame(reentering = false): void {
        this.explained.clear();
        this.reentering = reentering;
    }

    /**
     * The client sent a record from `world`: remembered if its set string
     * moves the player (see {@link PendingMove}).
     */
    noteRecordSent(world: World, record: unknown, now: number,
        replay?: PendingMove['replay']): void {
        const move = moveOfRecord(record);
        if (move) {
            this.pendingMove = { move, replay, world, sentAt: now };
        }
    }

    /** The connection dropped, came back or changed identity. */
    noteConnectionChange(now: number): void {
        this.holdUntil = now + CONNECTION_HOLD_MS;
    }

    /**
     * The display world is about to drop `entity` at `uuid` (the pump's
     * onRemove: the frame's events have been emitted already). Starts
     * holding it as missing when it is the local player's ship, the client
     * is in space in this world, and nothing explained it.
     */
    noteRemoved(world: World, uuid: string, entity: Entity,
        serializer: Serializer, now: number): void {
        if (!entity.components.has(PlayerShipSelector)) {
            return;
        }
        const pending = this.takePendingMove(world, now);
        if (this.explained.has(uuid) || !this.host.inSpaceIn(world)
            || this.recovering) {
            return;
        }
        const verdict = readLostShip(entity, {
            entities: world.entities,
            simTime: world.resources.get(SimulationTimeResource)?.time ?? 0,
            pendingMove: pending,
            draw: this.host.draw,
        });
        const decoded = serializer.decode(serializer.encode(entity));
        this.missing = {
            world, uuid, entity: isLeft(decoded) ? entity : decoded.right,
            since: now, verdict, reported: false, ranWithout: 0, waited: 0,
            destroyed: (verdict.kind === 'death' || verdict.kind === 'unknown')
                && this.clock?.world === world
                && this.host.seenDestroyed(world, uuid, entity,
                    this.clock.simTime),
        };
        console.warn(`The player's ship ${uuid} left the world with no `
            + `event to say why (it looks like: ${verdict.kind}).`);
    }

    /** The pending move for a removal in `world` at `now`, consumed. */
    private takePendingMove(world: World, now: number):
        PendingMove | undefined {
        const pending = this.pendingMove;
        this.pendingMove = undefined;
        return pending && pending.world === world
            && now - pending.sentAt <= PENDING_MOVE_MS ? pending : undefined;
    }

    /**
     * Once per pump frame, after its frames are applied: acts on a ship
     * that has stayed missing (see the module comment).
     */
    check(world: World, now: number): void {
        const ran = this.simulationRan(world, now);
        const waited = Math.min(now - this.lastCheck, MAX_RUN_GAP_MS);
        this.lastCheck = now;
        const missing = this.missing;
        if (!missing || this.recovering) {
            return;
        }
        if (missing.world !== world || !this.host.inSpaceIn(world)
            || this.shipIsBack(missing)) {
            this.missing = undefined;
            return;
        }
        missing.ranWithout = this.reentering ? 0 : missing.ranWithout + ran;
        missing.waited += waited;
        if (missing.destroyed && missing.waited >= SHIP_GIVEN_UP_MS) {
            shipGivenUp.next();
            return;
        }
        if (now - missing.since < LOST_TRANSFER_GRACE_MS
            || now < this.holdUntil || !this.host.connected()) {
            return;
        }
        if (missing.verdict.kind === 'death'
            || missing.verdict.kind === 'unknown'
            || (missing.verdict.kind === 'move'
                && !missing.verdict.pending.replay)) {
            if (!missing.reported) {
                missing.reported = true;
                console.error(`The player's ship ${missing.uuid} is gone `
                    + 'from the world and its last state names no transfer '
                    + `to follow (${missing.verdict.kind}).`);
            }
            if (missing.destroyed
                && missing.ranWithout >= PLAYER_KILLED_TITLE_DELAY_MS) {
                shipGivenUp.next();
            }
            return;
        }
        this.recovering = true;
        void this.recover(missing).catch(e => {
            console.error('Recovering the player\'s lost transfer failed:', e);
        }).finally(() => {
            this.recovering = false;
        });
    }

    /** How long the simulation has been running since the last check that
     * saw it move, in ms of the pump's clock; 0 while it stands still. */
    private simulationRan(world: World, now: number): number {
        const simTime = world.resources.get(SimulationTimeResource)?.time;
        const last = this.clock;
        if (simTime === undefined
            || (last?.world === world && last.simTime === simTime)) {
            return 0;
        }
        this.clock = { world, simTime, at: now };
        const gap = last?.world === world ? now - last.at : 0;
        return Math.min(gap, MAX_RUN_GAP_MS);
    }

    /** Whether the world holds the local player's ship again. */
    private shipIsBack(missing: MissingShip): boolean {
        for (const entity of missing.world.entities.values()) {
            if (entity.components.has(PlayerShipSelector)) {
                return true;
            }
        }
        return false;
    }

    private async recover(missing: MissingShip): Promise<void> {
        const { verdict, uuid } = missing;
        let entity = missing.entity;
        if (verdict.kind === 'hyper') {
            await departedByHyperspace(entity, this.host.gameData);
        } else if (verdict.kind === 'wormhole') {
            departedByWormhole(entity, verdict);
        } else if (verdict.kind === 'move') {
            entity = departedByMove(entity, uuid, verdict.pending, {
                gameData: this.host.gameData,
                legalGeography: this.host.legalGeography(),
            });
        }
        // (The hyperspace rebuild awaited game data.)
        if (this.missing !== missing || !this.host.inSpaceIn(missing.world)
            || this.shipIsBack(missing)) {
            return;
        }
        this.missing = undefined;
        console.warn(`Following the player's ship ${uuid} from its last `
            + `state (${verdict.kind}): the transfer's event never came.`);
        switch (verdict.kind) {
            case 'hyper':
                this.host.follow.hyper({ entity, uuid, to: verdict.to });
                break;
            case 'wormhole':
                this.host.follow.gate({
                    entity, uuid, fromSpob: verdict.fromSpob,
                    destinationSpob: verdict.destinationSpob,
                });
                break;
            case 'move':
                this.host.follow.move({
                    entity, uuid, ...verdict.pending.move,
                });
                break;
        }
    }
}
