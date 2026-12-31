import { isLeft } from "fp-ts/lib/Either.js";
import * as t from 'io-ts';
import { Entity } from "nova_ecs/entity";
import { CommunicatorResource, MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { EncodedEntity, formatIoTsErrors, SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import { Resource } from "nova_ecs/resource";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { warnThrottled } from "../common/log_throttle.js";
import { applyPeerDeparture } from "./peer_departure.js";
import {
    applyRoomRules, applyRoomSpeed, ControlEvent, ControlEventType, ControlsSubject,
    deriveEntityComponents, RoomRules, RoomRulesType, SimRoomSpeed,
    SimRoomSpeedType,
    SimulationGameDataResource, stageEncodedComponentsGameData,
} from '../nova_plugin/core/index.js';
import {
    applyRoomSeed, loadEntityGameData, loadOutfitsGameData,
    loadShipClassGameData, loadWeaponsGameData,
} from "../nova_plugin/spawn/index.js";
import {
    JumpRouteComponent, applyAutopilot, applySetPlanetTarget,
} from '../nova_plugin/travel/index.js';
import {
    PlayerShipSelector, applyAnalogControl, applyControlEvents, ControlledByComponent,
    applySetTurretAim,
} from '../nova_plugin/player/index.js';
import { applySetTarget } from "../nova_plugin/combat/index.js";
import {
    applyCaptureShip, applyHail, applyStellarSetString, CapturedShip,
    CapturedShipType, HailAction, StellarSetString, StellarSetStringType,
    HailActionType,
} from "../nova_plugin/encounters/index.js";
import {
    AcceptedMission, AcceptedMissionType, applyAcceptMission,
    AbortedMission, AbortedMissionType, applyAbortMission,
    applyMissionSetString, MissionSetString, MissionSetStringType,
    applyNebulaExplored, NebulaExplored, NebulaExploredType,
    applyRefuseMission, RefusedMission, RefusedMissionType, SetStringEffects,
} from "../nova_plugin/missions/index.js";
import { applyJettisonCargo } from "../nova_plugin/ship/index.js";
import { rebaseCarriedClock } from "../nova_plugin/pilot/index.js";
import {
    applyEscortAction, applyRefundFighter, EscortAction, EscortActionType,
    FighterRefund, FighterRefundType,
} from "../nova_plugin/escorts/index.js";

/**
 * Everything that changes the simulation from outside is an input,
 * recorded against the tick it applies to. Inputs are the only wire
 * format rollback multiplayer needs in steady state: they are
 * structured-cloneable, and applying the same inputs at the same tick
 * to the same state is deterministic.
 *
 * Entity insertion is an input too: the entity is staged (its game
 * data loaded) *before* the input is scheduled, so applying the input
 * is synchronous. The insertion tick may vary between runs — inputs
 * are external by definition — but resimulating a recorded history
 * replays it exactly.
 */
export type SimulationInput =
    | { kind: 'control', events: ControlEvent[] }
    /** Virtual joystick steering. Null fields hand the corresponding
     * axis back to the digital controls. */
    | { kind: 'analogControl', heading: number | null, throttle: number | null }
    /** Explicit target choice (tap/click on a ship); null clears. */
    | { kind: 'setTarget', target: string | null }
    /** Explicit stellar selection (tap/click on a planet); null clears. */
    | { kind: 'setPlanetTarget', target: string | null }
    /** The landing autopilot (tap/click on a planet): fly the sender's
     * ship to this stellar and land, selecting it; null stops it. The
     * simulation flies it from there (travel/autopilot_plugin.ts): no
     * further input is sent while it does. */
    | { kind: 'autopilot', target: string | null }
    /** The sender's own turret aim (player/turret_aim.ts): the exact
     * intercept (`accurate`) or the original's first-order lead, from the
     * Enhancements toggle "Accurate turret aim" as it changes in flight. */
    | { kind: 'setTurretAim', accurate: boolean }
    /** The player-info dialog's Jettison Cargo (or the dump-cargo key),
     * confirmed: the sender's own ship empties its hold in flight
     * (ship/jettison_cargo.ts applyJettisonCargo). */
    | { kind: 'jettisonCargo' }
    /** A hail dialog action (request assistance / bribe) against a ship. The
     * effect (repair, credit change, pacify) is recomputed sim-side. */
    | { kind: 'hail', action: HailAction }
    /**
     * An in-flight mission acceptance (a përs ship's LinkMission, offered
     * on hail or on boarding). The client resolves the offer — the sim
     * has no access to mission data at all — and bakes the RESULT in as
     * deltas, together with any special/aux ships the accept spawns.
     * See mission_accept.ts for where the trust boundary sits and why.
     */
    | { kind: 'acceptMission', accepted: AcceptedMission }
    /**
     * An in-flight mission REFUSAL with an OnRefuse to run (a përs ship's
     * LinkMission refused on hail or boarding): the set string's result,
     * resolved on the owning client and baked in as the same deltas an
     * acceptance carries — a change of ship and a move of system included.
     * See mission_accept.ts RefusedMissionType.
     */
    | { kind: 'refuseMission', refused: RefusedMission }
    /**
     * The player ABORTING one of their own missions in flight (the 'i'
     * dialog's Abort): the mïsn's OnAbort and the rest of abortMission,
     * resolved on the owning client and baked in as the same deltas a
     * refusal carries. See mission_accept.ts AbortedMissionType.
     */
    | { kind: 'abortMission', aborted: AbortedMission }
    /**
     * The capture prompt's "Use As My Ship", answered on the owning client:
     * the name its rename prompt ("Now rename this captured ship:") gave
     * the new hull and the deltas of the swap's set strings (the old
     * class's OnRetire, the prize class's OnCapture), resolved there as an
     * abort's OnAbort is. The swap itself is recomputed sim-side, against
     * the SENDER's own boarding session (encounters/boarding_plugin.ts
     * applyCaptureShip).
     */
    | { kind: 'captureShip', capture: CapturedShip }
    /**
     * A stellar's OnDominate / OnRelease, owed the pilot by the simulation
     * the tick the domination changed (player/dominated.ts
     * PendingStellarSetStringsComponent) and resolved on the owning client
     * as an abort's OnAbort is. Applied only against the SENDER's own
     * matching debt (encounters/tribute.ts applyStellarSetString).
     */
    | { kind: 'stellarSetString', record: StellarSetString }
    /**
     * A mission's OnShipDone (its special ships' goal just completed) or
     * its in-flight OnFailure (the sim just failed it), resolved on the
     * owning client the moment the simulation marked it, as an abort's
     * OnAbort is. Applied only against the SENDER's own owed mission
     * (missions/mission_set_string_record.ts applyMissionSetString).
     */
    | { kind: 'missionSetString', record: MissionSetString }
    /**
     * A nëbu's OnExplore: the nebula was found visible on the owning
     * client's map and its string changed some of the pilot's bits; the
     * deltas, applied to the SENDER's ship
     * (missions/nebula_explored_record.ts applyNebulaExplored).
     */
    | { kind: 'nebulaExplored', record: NebulaExplored }
    /**
     * A hail-dialog ESCORT MANAGEMENT action against one of the player's
     * own escorts: release it, or queue/cancel an upgrade or a sale
     * (escort_action.ts). Provenance and eligibility are recomputed
     * sim-side; the record carries only which escort and (for an upgrade)
     * which class the client resolved, which the sim verifies against the
     * escort's own shïp UpgradeTo. No PRICE is involved either way — the
     * two deals are deferred to the next spaceport departure, where the
     * money moves (spaceport/escort_deals.ts).
     */
    | { kind: 'escortAction', action: EscortAction }
    /**
     * The refund of a bay fighter the client's ledger proved LOST — gone
     * from the world without a death or a docking (issue #258). One
     * round back to the named carrier's bay, exactly a docking's
     * effect; ownership of the carrier and the bay's ceiling are
     * recomputed sim-side (escorts/bay_plugin.ts applyRefundFighter).
     */
    | { kind: 'refundFighter', refund: FighterRefund }
    | { kind: 'addEntity', uuid: string, entity: EncodedEntity }
    | { kind: 'removeEntity', uuid: string }
    | { kind: 'setJumpRoute', route: string[] }
    /** Server-authored when a peer disconnects. */
    | { kind: 'removePeer', peerId: string }
    /**
     * Server-authored, once, when the relay opens a room (#140,
     * nova_plugin/spawn/spawn_bits.ts): this room instance's seed. It
     * reseeds the world's Random and swaps the genesis population for one
     * rolled at the first entrant's tick under the entrant's bits
     * (applyRoomSeed).
     */
    | { kind: 'roomSeed', seed: number }
    /**
     * Server-authored, once, beside the room seed when the relay opens a
     * room: the room's rules (nova_plugin/core/room_rules.ts), the
     * simulation departures every peer of the room shares.
     */
    | { kind: 'roomRules', rules: RoomRules }
    /**
     * Server-authored when a room's clock changes speed (#371): the speed
     * the simulation runs its speed-dependent rules at from this record's
     * tick on (nova_plugin/core/room_speed.ts; the 2x jump clock,
     * travel/jump_plugin.ts). The relay logs it the tick after its clock
     * switches.
     */
    | { kind: 'roomSpeed', speed: SimRoomSpeed };

/**
 * A peer's inputs for one simulation tick. The steady-state wire
 * format of rollback multiplayer, and the unit the rollback driver
 * records per tick.
 */
export interface InputRecord {
    /** Undefined only for local play before a connection exists. */
    peerId?: string;
    tick: number;
    /**
     * Sender-assigned sequence number. When the relay retimes a record
     * (clamping a stale tick into the future), it echoes the retimed
     * record to the sender, who finds its local application by `seq`
     * and moves it to the room's tick — otherwise the room applies the
     * record at one tick and the sender at another, a silent permanent
     * divergence (the cause of the first real recorded desync).
     */
    seq?: number;
    inputs: SimulationInput[];
}

/**
 * ============================================================================
 * Wire validation
 * ============================================================================
 *
 * Records arrive from other peers as JSON that the relay used to cast and
 * forward verbatim. A record whose `inputs` was not an array threw inside
 * every peer's `step()` on every subsequent tick (the inputs map still
 * held it), was archived, and was served to every joiner forever: one
 * message bricked a room for everyone. These codecs are the boundary; the
 * relay and the bridge decode with them and drop what fails.
 *
 * Every member is `t.strict`, so unknown fields are STRIPPED rather than
 * carried along: a record is logged, relayed to the room, and served to
 * every later joiner, so a kilobyte of junk on one would be amplified
 * for the room's whole life.
 */

/**
 * A non-negative safe integer: what a tick or sequence number must be on
 * the wire. `t.number` would admit 1e300, which the relay's clamp
 * arithmetic and the tick-keyed maps downstream then choke on.
 */
export const WireTick = new t.Type<number, number, unknown>(
    'WireTick',
    (u): u is number => typeof u === 'number' && Number.isSafeInteger(u) && u >= 0,
    (u, c) => typeof u === 'number' && Number.isSafeInteger(u) && u >= 0
        ? t.success(u) : t.failure(u, c),
    t.identity,
);

export const SimulationInputType: t.Type<SimulationInput, unknown> = t.union([
    t.strict({ kind: t.literal('control'), events: t.array(ControlEventType) }),
    t.strict({
        kind: t.literal('analogControl'),
        heading: t.union([t.number, t.null]),
        throttle: t.union([t.number, t.null]),
    }),
    t.strict({ kind: t.literal('setTarget'), target: t.union([t.string, t.null]) }),
    t.strict({ kind: t.literal('setPlanetTarget'), target: t.union([t.string, t.null]) }),
    t.strict({ kind: t.literal('autopilot'), target: t.union([t.string, t.null]) }),
    t.strict({ kind: t.literal('setTurretAim'), accurate: t.boolean }),
    t.strict({ kind: t.literal('jettisonCargo') }),
    t.strict({ kind: t.literal('hail'), action: HailActionType }),
    t.strict({ kind: t.literal('acceptMission'), accepted: AcceptedMissionType }),
    t.strict({ kind: t.literal('refuseMission'), refused: RefusedMissionType }),
    t.strict({ kind: t.literal('abortMission'), aborted: AbortedMissionType }),
    t.strict({ kind: t.literal('captureShip'), capture: CapturedShipType }),
    t.strict({ kind: t.literal('stellarSetString'), record: StellarSetStringType }),
    t.strict({ kind: t.literal('missionSetString'), record: MissionSetStringType }),
    t.strict({ kind: t.literal('nebulaExplored'), record: NebulaExploredType }),
    t.strict({ kind: t.literal('escortAction'), action: EscortActionType }),
    t.strict({ kind: t.literal('refundFighter'), refund: FighterRefundType }),
    t.strict({ kind: t.literal('addEntity'), uuid: t.string, entity: EncodedEntity }),
    t.strict({ kind: t.literal('removeEntity'), uuid: t.string }),
    t.strict({ kind: t.literal('setJumpRoute'), route: t.array(t.string) }),
    t.strict({ kind: t.literal('removePeer'), peerId: t.string }),
    // A 32-bit seed: a non-negative safe integer, an Avro long.
    t.strict({ kind: t.literal('roomSeed'), seed: WireTick }),
    t.strict({ kind: t.literal('roomRules'), rules: RoomRulesType }),
    t.strict({ kind: t.literal('roomSpeed'), speed: SimRoomSpeedType }),
]);

export const InputRecordType: t.Type<InputRecord, unknown> = t.exact(t.intersection([
    t.type({
        tick: WireTick,
        inputs: t.array(SimulationInputType),
    }),
    t.partial({
        peerId: t.string,
        seq: WireTick,
    }),
]));

/**
 * Applies a tick's input records in a total order every world shares —
 * by peerId, then by seq — regardless of the order they reached this
 * world's list.
 *
 * Sorting by peerId alone left one peer's records on a tick in list
 * order, and that differs between worlds (#359): when the relay retimes
 * a sender's record N onto a tick where the sender has already applied
 * its own N+1, the sender appends the echoed N after N+1 while every
 * other world (and the archive) holds them in relay order, N first. A
 * control 'start' and its release then leave the ship accelerating on
 * one world and coasting on the rest. A seq is unique per peer and
 * counts up in authoring order, so (peerId, seq) is what the author
 * meant. Records without a seq (the relay's own removePeer records)
 * sort before a peer's numbered ones and keep their list order, which
 * is the relay's on every world.
 */
export function applyInputRecords(world: World, records: InputRecord[]) {
    const sorted = [...records].sort((a, b) => {
        const peerA = a.peerId ?? '';
        const peerB = b.peerId ?? '';
        if (peerA !== peerB) {
            return peerA < peerB ? -1 : 1;
        }
        return (a.seq ?? -1) - (b.seq ?? -1);
    });
    for (const record of sorted) {
        applySimulationInputs(world, record.inputs, record.peerId,
            { tick: record.tick, seq: record.seq });
    }
}

/** The outfit ids an in-flight set string GRANTS (positive deltas): the
 * ids whose game data every world applying the record must have staged. */
export function grantedOutfitIds(effects: SetStringEffects): string[] {
    return (effects.outfitsDelta ?? [])
        .filter(([, delta]) => delta > 0)
        .map(([id]) => id);
}

/**
 * Stages encoded entities a record carries: the game-data REFERENCES they
 * hold (ShipData & co., core/game_data_ref.ts) first, since those resolve
 * during the decode itself, then each decoded entity's closure, as genesis
 * stages it. One that does not decode is left to the apply, which drops it
 * on every world alike.
 */
async function loadEncodedEntitiesGameData(world: World,
    entities: readonly EncodedEntity[]): Promise<void> {
    const serializer = world.resources.get(SerializerResource);
    if (!serializer || entities.length === 0) {
        return;
    }
    const gameData = world.resources.get(SimulationGameDataResource);
    if (gameData) {
        await stageEncodedComponentsGameData(gameData,
            entities.map(encoded => encoded.components));
    }
    const decoded = entities.map(encoded => serializer.decode(encoded));
    await Promise.all(decoded.map(entity => isLeft(entity)
        ? undefined : loadEntityGameData(world, entity.right)));
}

/**
 * The game data an in-flight set string's result needs on the tick it
 * applies: the outfits it grants (the providers rebuild weapons and physics
 * from them), the shïp class it changes the player to (applyShipChange
 * reads it with getCached, and the new hull's providers derive from it) and
 * the ships of the missions it starts, which enter on that very tick (#497).
 * Shared by every world applying the record — the originating host stages
 * through this before scheduling, every other world from the record.
 */
export async function loadSetStringEffectsGameData(world: World,
    effects: SetStringEffects): Promise<void> {
    // Independent closures: requested together (#368).
    await Promise.all([
        loadOutfitsGameData(world, grantedOutfitIds(effects)),
        effects.shipChange
            ? loadShipClassGameData(world, effects.shipChange.shipId)
            : undefined,
        loadEncodedEntitiesGameData(world, (effects.startedMissionShips ?? [])
            .map(ship => ship.entity as EncodedEntity)),
    ]);
}

/** Whether an input names game data that must be staged before it
 * applies (see loadInputRecordsGameData). */
export function inputNeedsStaging(input: SimulationInput): boolean {
    return input.kind === 'addEntity' || input.kind === 'acceptMission'
        || input.kind === 'refuseMission' || input.kind === 'abortMission'
        || input.kind === 'captureShip'
        || input.kind === 'stellarSetString'
        || input.kind === 'missionSetString'
        || input.kind === 'refundFighter';
}

/**
 * Loads the game data for every entity inserted by these records, so
 * applying (or replaying) them is synchronous. The originating peer
 * stages before scheduling; every *other* world applying the record —
 * a late joiner replaying the log, the server's archive — must stage
 * from the record itself before applying it.
 */
export async function loadInputRecordsGameData(
    world: World, records: InputRecord[]) {
    if (!world.resources.get(SerializerResource)) {
        return;
    }
    // Every input stages independently of every other — staging only
    // warms this world's caches, and the records are APPLIED later, in
    // log order, by the caller — so a whole log stages together (#368):
    // a late joiner replaying a room's history used to pay each input's
    // closure, one after another, in sequential round trips.
    await Promise.all(records.flatMap(record => record.inputs).map(async input => {
        // (An escortAction stages NOTHING. Queueing an upgrade records
        // the target class's id on the escort's ownership marker and
        // builds no ship; the class is loaded by the client that
        // settles the deal at lift-off — spaceport/escort_deals.ts.)
        //
        // Every input that carries an ENTITY must stage it, or a peer
        // that did not originate the record derives against unloaded
        // game data and diverges. acceptMission carries a BATCH of
        // them (a mission's special/aux ships), so it is staged here
        // exactly like addEntity's single one.
        const entities: EncodedEntity[] =
            input.kind === 'addEntity' ? [input.entity]
                : input.kind === 'acceptMission'
                    ? (input.accepted.ships ?? []).map(
                        ship => ship.entity as EncodedEntity)
                    : [];
        // Every input that carries a GAME-DATA ID the sim will derive
        // from must stage that too. An acceptance's OnAccept Gxxx
        // grants put NEW outfit ids into the player's OutfitsState,
        // and applying it drops WeaponsState/ShipPhysics for the
        // providers to rebuild from `Outfit.getCached` /
        // `Weapon.getCached` — which miss on every world that never
        // staged those ids, re-attaching at a load-timing-dependent
        // tick that differs per peer (the "purchased outfits never
        // staged" desync class, docs/rollback_multiplayer.md (11),
        // in its third costume).
        // The same goes for the class an in-flight `Cxxx` / `Exxx` /
        // `Hxxx` changes the player to: applying it reads the ShipData
        // with getCached and the new hull's providers derive from it.
        //
        // A refund's ceiling reads the bay wëap from the cache
        // (refundFighterToBay: MaxAmmo times the bays mounted). The
        // carrier's own staging warmed it on every world that holds
        // the carrier, but a world that never staged the bay would
        // read the ceiling as UNCAPPED and diverge — so the record
        // stages it itself, like every input that names an id.
        await Promise.all([
            loadEncodedEntitiesGameData(world, entities),
            input.kind === 'acceptMission'
                ? loadSetStringEffectsGameData(world, input.accepted)
                : undefined,
            input.kind === 'refuseMission'
                ? loadSetStringEffectsGameData(world, input.refused)
                : undefined,
            input.kind === 'abortMission'
                ? loadSetStringEffectsGameData(world, input.aborted)
                : undefined,
            input.kind === 'captureShip'
                ? loadSetStringEffectsGameData(world, input.capture)
                : undefined,
            input.kind === 'stellarSetString'
                ? loadSetStringEffectsGameData(world, input.record)
                : undefined,
            input.kind === 'missionSetString'
                ? loadSetStringEffectsGameData(world, input.record)
                : undefined,
            input.kind === 'refundFighter'
                ? loadWeaponsGameData(world, [input.refund.bayWeaponId])
                : undefined,
        ]);
    }));
}

/**
 * ============================================================================
 * Authorisation: which entities a record's peer may act on
 * ============================================================================
 *
 * (Item 5 of the trust model in rollback_protocol.ts; the rest of the
 * model — relay stamping, validation, server-only acceptance — is what
 * makes `peerId` here trustworthy.)
 *
 * The relay stamps every record with its sender, so `peerId` is trusted
 * identity — but the PAYLOAD is the sender's to choose, and the
 * entity-level inputs name their targets by uuid. Without a check, any
 * peer's record could delete or replace any other peer's ship (and,
 * being logged and served to every joiner, permanently). The rule:
 *
 *  - A peer OWNS an entity whose `ControlledBy.peerId` or
 *    `MultiplayerData.owner` is that peer: its player ship, the escorts,
 *    mission ships and NPCs it inserted (browser.ts stamps every one of
 *    those with its uuid; spawnNpc likewise).
 *  - `removeEntity` and an `addEntity` that would REPLACE an existing
 *    uuid need ownership of the target. A fresh `addEntity` may not
 *    declare another peer as controller or owner either, or the victim's
 *    control records would steer the attacker's hull (findControlledEntity
 *    takes the first match).
 *  - `removePeer` is server-authored (the relay writes it on
 *    disconnect); only a record stamped with a server's uuid may carry it.
 *    So are `roomSeed` and `roomRules` (the relay writes them when it
 *    opens the room) and `roomSpeed` (when its clock changes speed),
 *    which a record with no peerId — local play — may also carry.
 *  - The servers themselves are exempt: the relay's own records are the
 *    room's ground truth.
 *  - A record with NO peerId is local play before any connection exists
 *    (there is nobody else to protect), so nothing is checked.
 *
 * Deterministic by construction: every input is a pure function of the
 * world's synced ownership state plus the record's stamped peer, so all
 * peers drop (or apply) the same input at the same tick.
 */

/**
 * The server's uuid when a world has no communicator to ask (the
 * server's own archive sim, offline log replay in analyze_desync.mjs).
 * A client's worlds always have one, whose `servers` is the set the
 * server announced in its uuid frame (communicator_client.ts) — empty,
 * so nobody is a server, until it arrives. CommunicatorServer refuses
 * any other uuid for itself, so this is the only value a server-stamped
 * record can ever carry.
 */
const DEFAULT_SERVER_PEERS: ReadonlySet<string> = new Set(['server']);

/** The world's singleton entity key (nova_ecs/world.ts). Deleting or
 * replacing it throws inside step() — the legacy multiplayer plugin's
 * remove-of-singleton crash — so no peer-authored input may name it. */
const SINGLETON_UUID = 'singleton';

function isServerPeer(world: World, peerId: string): boolean {
    const servers = world.resources.get(CommunicatorResource)?.servers.value
        ?? DEFAULT_SERVER_PEERS;
    return servers.has(peerId);
}

function ownsEntity(entity: Entity, peerId: string): boolean {
    return entity.components.get(ControlledByComponent)?.peerId === peerId
        || entity.components.get(MultiplayerData)?.owner === peerId;
}

/** Whether `peerId` may remove (or overwrite) the entity at `uuid`. */
function mayActOn(world: World, peerId: string | undefined,
    uuid: string): boolean {
    if (peerId === undefined || isServerPeer(world, peerId)) {
        return true;
    }
    if (uuid === SINGLETON_UUID) {
        return false;
    }
    const entity = world.entities.get(uuid);
    return entity !== undefined && ownsEntity(entity, peerId);
}

/**
 * Why `peerId` may NOT insert `entity` at `uuid`, or undefined when it may.
 * The reason is for the refusal notice (InputRefusalResource below) and
 * the log; the decision is the same pure function of synced state as
 * ever.
 */
function insertRefusal(world: World, peerId: string | undefined, uuid: string,
    entity: Entity): string | undefined {
    if (peerId === undefined || isServerPeer(world, peerId)) {
        return undefined;
    }
    if (uuid === SINGLETON_UUID) {
        return 'names the singleton';
    }
    const existing = world.entities.get(uuid);
    if (existing && !ownsEntity(existing, peerId)) {
        return 'the uuid is held by an entity this peer does not own';
    }
    const controller = entity.components.get(ControlledByComponent)?.peerId;
    if (controller !== undefined && controller !== peerId) {
        return `declares controller ${controller}`;
    }
    const owner = entity.components.get(MultiplayerData)?.owner;
    if (owner !== undefined && owner !== peerId) {
        return `declares owner ${owner}`;
    }
    return undefined;
}

/**
 * One refused insertion, as {@link InputRefusalResource} hears of it.
 * `tick`/`seq` name the record when the caller knows it (applyInputRecords
 * always does).
 */
export interface InputRefusal {
    peerId: string;
    tick?: number;
    seq?: number;
    uuid: string;
    /** The input kind: 'addEntity', or 'missionShip' for an acceptMission's
     * special ship. */
    input: string;
    reason: string;
}

/**
 * Who hears of a refused insertion (#354). Optional, and set on ONE world
 * only: the server's archive (room_archive.ts), which applies every logged
 * record exactly once, in log order — so each refusal is reported once,
 * and the relay tells the sender. A peer's world never sets it: it applies
 * the same records (and replays them on every rollback), and its drop is
 * the same deterministic drop. Reporting never changes the decision.
 */
export const InputRefusalResource =
    new Resource<(refusal: InputRefusal) => void>('InputRefusalResource');

/** The record an input came from, for refusal reports. */
interface InputOrigin {
    tick?: number;
    seq?: number;
}

function reportRefusal(world: World, refusal: Omit<InputRefusal, 'tick' | 'seq'>,
    origin: InputOrigin | undefined) {
    const report = world.resources.get(InputRefusalResource);
    if (!report) {
        return;
    }
    try {
        report({
            ...refusal,
            ...(origin?.tick !== undefined ? { tick: origin.tick } : {}),
            ...(origin?.seq !== undefined ? { seq: origin.seq } : {}),
        });
    } catch (error) {
        // A reporting failure must never become an input failure.
        console.warn('Failed to report a refused insertion:', error);
    }
}

/**
 * The acceptance with any special ship the peer may not insert removed
 * (the same rule as addEntity, applied to the record's batch).
 */
function authorizeMissionShips(world: World, peerId: string | undefined,
    accepted: AcceptedMission, origin?: InputOrigin): AcceptedMission {
    const serializer = world.resources.get(SerializerResource);
    if (!accepted.ships || !serializer) {
        return accepted;
    }
    const ships = accepted.ships.filter(ship => {
        const decoded = serializer.decode(ship.entity as EncodedEntity);
        if (isLeft(decoded)) {
            // applyAcceptMission drops (and reports) undecodable ships.
            return true;
        }
        const refusal = insertRefusal(world, peerId, ship.uuid, decoded.right);
        if (refusal === undefined) {
            return true;
        }
        warnDrop(peerId, 'missionShip', () =>
            `Dropping mission ship ${ship.uuid} from ${peerId}: `
            + `not authorised to insert it (${refusal})`);
        if (peerId !== undefined) {
            reportRefusal(world, {
                peerId, uuid: ship.uuid, input: 'missionShip', reason: refusal,
            }, origin);
        }
        return false;
    });
    return ships.length === accepted.ships.length
        ? accepted : { ...accepted, ships };
}

/**
 * Every drop here is a per-input decision, so a peer streaming records
 * whose inputs are all rejected would otherwise log a line per input at
 * record rate — the same log flood the relay's drop paths already
 * throttle (common/log_throttle.ts). One line per second per peer and
 * kind, with the rest counted. Logging only: the drop itself is
 * unconditional and deterministic.
 */
function warnDrop(peerId: string | undefined, kind: unknown,
    message: () => string) {
    warnThrottled(`input-drop:${peerId ?? 'local'}:${String(kind)}`, message);
}

/**
 * Applies a tick's inputs, in order. Called by the rollback driver
 * immediately before stepping that tick — both live and during
 * resimulation — so it must be deterministic and synchronous.
 *
 * Each input is applied in its own try/catch: a throw here would recur
 * on every later step of every world holding the record (it stays in
 * the tick's input map), wedging the room. Dropping the offending input
 * is deterministic — the same input throws identically everywhere.
 *
 * THE RECORD IS READ-ONLY TO THE WORLD. Each input is applied from a
 * private deep copy. An input's payload becomes world state (an
 * addEntity's components, an accepted mission and its ships, a route),
 * and an io-ts decode hands back its input object when nothing needs
 * converting, so applying the record itself would put the record's own
 * objects into the world, where the simulation edits them in place
 * (`route.shift()`, `npc.nextDecision = ...`). The same record object is
 * applied again later — the rollback driver re-applies it on every
 * resimulation, the relay's log is what the archive applies and what
 * joiners, resyncs and desync replays read — and it must say the same
 * thing every time. The nova:282 desync: a retimed addEntity re-applied
 * after its first application's beginJump had shifted the route it
 * carried, so the client inserted a different ship the second time; the
 * archive, which applied it once intact, jumped the ship out, and its
 * world rewrote the relay's logged copy as well.
 */
export function applySimulationInputs(world: World, inputs: SimulationInput[],
    peerId?: string, origin?: InputOrigin) {
    for (const input of inputs) {
        try {
            applySimulationInput(world, structuredClone(input), peerId,
                origin);
        } catch (error) {
            const kind = (input as { kind?: unknown })?.kind;
            warnDrop(peerId, kind, () =>
                `Dropping ${kind} input from ${peerId ?? 'local'}: ${String(error)}`);
        }
    }
}

function applySimulationInput(world: World, input: SimulationInput,
    peerId: string | undefined, origin: InputOrigin | undefined) {
    switch (input.kind) {
        case 'control': {
            // The same predicate the wire codec enforces on a relayed
            // record (SimulationInputType's control branch). The
            // authoring host now runs the wire itself on every input it
            // schedules (#295, simulation_bridge_host.ts schedule), so
            // its own invalid control (the e2e script's state:'stop')
            // never reaches here; this stays for any record that
            // reaches applyInputRecords without crossing the codec.
            // Refusing is a pure function of the payload, so every
            // world drops (or applies) the same control at the same tick.
            const decoded = t.array(ControlEventType).decode(input.events);
            if (!isLeft(decoded)) {
                applyControlEvents(world, peerId, input.events);
                const subject = world.resources.get(ControlsSubject);
                if (subject) {
                    for (const event of input.events) {
                        subject.next(event);
                    }
                }
            } else {
                warnDrop(peerId, input.kind, () =>
                    `Dropping control input from ${peerId ?? 'local'}: `
                    + 'events fail the wire codec: '
                    + formatIoTsErrors(decoded.left).slice(0, 3).join('; '));
            }
            break;
        }
        case 'analogControl': {
            applyAnalogControl(world, peerId,
                { heading: input.heading, throttle: input.throttle });
            break;
        }
        case 'setTarget': {
            applySetTarget(world, peerId, input.target);
            break;
        }
        case 'setPlanetTarget': {
            applySetPlanetTarget(world, peerId, input.target);
            break;
        }
        case 'autopilot': {
            applyAutopilot(world, peerId, input.target);
            break;
        }
        case 'setTurretAim': {
            applySetTurretAim(world, peerId, input.accurate);
            break;
        }
        case 'jettisonCargo': {
            applyJettisonCargo(world, peerId);
            break;
        }
        case 'hail': {
            applyHail(world, peerId, input.action);
            break;
        }
        case 'addEntity': {
            const serializer = world.resources.get(SerializerResource);
            if (!serializer) {
                throw new Error('Expected serializer resource to exist');
            }
            const decoded = serializer.decode(input.entity);
            if (isLeft(decoded)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping addEntity input for ${input.uuid}: `
                    + serializer.describeDecodeFailure(input.entity, decoded.left));
                break;
            }
            const refusal = insertRefusal(world, peerId, input.uuid,
                decoded.right);
            if (refusal !== undefined) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping addEntity input for ${input.uuid} `
                    + `from ${peerId}: not authorised to insert it (${refusal})`);
                if (peerId !== undefined) {
                    reportRefusal(world, {
                        peerId, uuid: input.uuid, input: 'addEntity',
                        reason: refusal,
                    }, origin);
                }
                break;
            }
            // A ship carried from another world brings timers stamped
            // on that world's clock: they go onto this one here, at the
            // tick it goes in (pilot/transition_prep.ts, THE CARRIED
            // CLOCK). On the record's private copy, so a re-application
            // rebases the same stamps to the same times.
            rebaseCarriedClock(decoded.right,
                world.resources.get(TimeResource)?.time ?? 0);
            deriveEntityComponents(world, decoded.right);
            world.entities.set(input.uuid, decoded.right);
            break;
        }
        case 'acceptMission': {
            applyAcceptMission(world, peerId,
                authorizeMissionShips(world, peerId, input.accepted, origin));
            break;
        }
        case 'refuseMission': {
            applyRefuseMission(world, peerId, input.refused);
            break;
        }
        case 'abortMission': {
            applyAbortMission(world, peerId, input.aborted);
            break;
        }
        case 'captureShip': {
            applyCaptureShip(world, peerId, input.capture);
            break;
        }
        case 'stellarSetString': {
            applyStellarSetString(world, peerId, input.record);
            break;
        }
        case 'missionSetString': {
            applyMissionSetString(world, peerId, input.record);
            break;
        }
        case 'nebulaExplored': {
            applyNebulaExplored(world, peerId, input.record);
            break;
        }
        case 'escortAction': {
            applyEscortAction(world, peerId, input.action);
            break;
        }
        case 'refundFighter': {
            applyRefundFighter(world, peerId, input.refund);
            break;
        }
        case 'removeEntity': {
            if (!mayActOn(world, peerId, input.uuid)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping removeEntity input for ${input.uuid} `
                    + `from ${peerId}: not authorised to remove it`);
                break;
            }
            world.entities.delete(input.uuid);
            break;
        }
        case 'removePeer': {
            if (peerId === undefined || !isServerPeer(world, peerId)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping removePeer input for ${input.peerId} `
                    + `from ${peerId}: only the server removes peers`);
                break;
            }
            // The departed peer's player ship and its escorts (hired,
            // captured, and the fighters they or the player launched)
            // leave with it; every other ship it owned stays, DISOWNED —
            // an ordinary unowned world ship every peer keeps simulating
            // (the maintainer's ruling, #354; peer_departure.ts has the
            // inventory and the reasons). Controlled-only removal used to
            // leave a departed peer's escorts in the room for good, owned
            // by a uuid nobody holds any more, which a reconnecting
            // client's re-insertion (simulation_bridge_host.ts reenter)
            // would collide with; and removing EVERYTHING it owned took
            // its mission ships with it.
            applyPeerDeparture(world.entities, peer => peer === input.peerId);
            break;
        }
        case 'roomSeed': {
            // The room's genesis parameter is the relay's to choose: a
            // peer that sends one is dropped, identically everywhere.
            if (peerId !== undefined && !isServerPeer(world, peerId)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping roomSeed input from ${peerId}: only the `
                    + 'server seeds a room');
                break;
            }
            applyRoomSeed(world, input.seed);
            break;
        }
        case 'roomRules': {
            // Like the seed: the room's rules are the relay's to choose.
            if (peerId !== undefined && !isServerPeer(world, peerId)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping roomRules input from ${peerId}: only the `
                    + 'server sets a room\'s rules');
                break;
            }
            applyRoomRules(world, input.rules);
            break;
        }
        case 'roomSpeed': {
            // Like the rules: the room's clock is the relay's.
            if (peerId !== undefined && !isServerPeer(world, peerId)) {
                warnDrop(peerId, input.kind, () =>
                    `Dropping roomSpeed input from ${peerId}: only the `
                    + 'server sets a room\'s speed');
                break;
            }
            applyRoomSpeed(world, input.speed);
            break;
        }
        case 'setJumpRoute': {
            for (const entity of world.entities.values()) {
                const controlled = peerId !== undefined
                    ? entity.components.get(ControlledByComponent)?.peerId === peerId
                    : entity.components.has(PlayerShipSelector);
                if (!controlled) {
                    continue;
                }
                const jumpRoute = entity.components.get(JumpRouteComponent);
                if (jumpRoute) {
                    jumpRoute.route = [...input.route];
                }
                break;
            }
            break;
        }
    }
}
