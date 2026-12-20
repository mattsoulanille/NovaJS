import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { ShipData } from 'novadatainterface/ship_data';
import {
    EscortCommandComponent, PlayerEscortComponent, ControlledByComponent,
    NO_DEAL, NoRespawnComponent, TurretAimComponent,
} from '../nova_plugin/player/index.js';
import { enhancementEnabled } from '../enhancements.js';
import {
    Cargo, CargoComponent, FiringGroupComponent, ShipComponent,
    ShipDataComponent,
} from '../nova_plugin/ship/index.js';
import {
    FormationComponent, FormationMember, formationPlan, formationPlanPosition,
    formationSlotPosition, formationSpacing,
} from '../nova_plugin/npc/index.js';
import { makeNpcShip } from '../nova_plugin/spawn/index.js';
import {
    CarriedEscort, formationMemberOf, FrameWidthOf, GateEmergence,
    prepareCarriedEscorts, shipDataFrameWidth,
} from '../spaceport/landed_escorts.js';
import type { PendingHire } from '../spaceport/pending_escorts.js';

/**
 * ============================================================================
 * THE ONE "insert the player and its fleet" sequence
 * ============================================================================
 *
 * Three places put the local player's ship (back) into a simulation
 * world, each followed by the ships that travel with it: the arrival in a
 * fresh system (browser.ts's enterSystem — a jump, a gate, the startup
 * entry), the lift-off from a spaceport, and the lift-off from a hypergate
 * whose map was closed without a pick. They used to be three hand-written
 * copies of the same ritual, and the copies had drifted in exactly the
 * places the review found bugs (issue #73): only one stamped the
 * multiplayer identity, only one returned a failed batch to its roster.
 * This module is the single sequence, with a single failure policy.
 *
 * THE SEQUENCE. The player entity is inserted first (every follower's
 * ownership and formation names it), then the carried escorts at
 * formation stations around it, then the escorts hired at the bar, then
 * the mission ships whose spawn this is. Everything goes through the
 * bridge's addEntity, i.e. through the input-record path — deterministic
 * across peers because the fully built entity is baked into the record.
 *
 * THE FAILURE POLICY (issue #31, "never drop a single escort"):
 *  - If the PLAYER's insertion rejects, nothing has gone in. The call
 *    rethrows and the caller keeps everything it was holding: the
 *    escorts go back to the roster they came from, the hires back onto
 *    the docked entity's PendingEscortsComponent.
 *  - If an ESCORT's insertion rejects, that escort is returned in
 *    `failed`, under the uuid it was about to be inserted under, so the
 *    caller can put it back on a roster for the standing flush to retry.
 *    The minted uuid matters: the batch's intra-batch references (a
 *    fighter naming its carrier) have already been rewritten to it, so a
 *    retry that remaps from THIS uuid keeps a carrier-and-wing pair
 *    together even when both failed.
 *  - A HIRE whose insertion rejects is returned in `failed` too (ruling
 *    #148: a hired ship must not disappear to an insertion failure and
 *    never return): the escort entity the bar's hire builds is a
 *    complete carried escort from that moment, so it goes back on a
 *    roster under its minted uuid exactly like a carried escort, and the
 *    standing flush (or the next system entry) re-inserts it. A hire
 *    whose ship DATA cannot be loaded rejects the whole insertion BEFORE
 *    the player goes in (issue #341): nothing is in the world, and the
 *    caller puts every hire back as pending and retries.
 *  - A mission ship that cannot be spawned is logged and dropped: the
 *    mission machinery rebuilds the shortfall on the next lift-off or
 *    system entry (mission_ship_spawn.ts's buildMissionShipSpawns), which
 *    is the retry ruling #148 asks for.
 *
 * Formation slots run from `baseSlot`: the carried escorts first, then the
 * hires. The mission ships were placed by prepareMissionShips from a slot
 * the caller computed the same way, before the player was encoded.
 */

/** The part of the simulation bridge this module needs. */
export interface FleetBridge {
    addEntity(uuid: string, entity: Entity): Promise<void>;
}

export interface FleetInsertion {
    bridge: FleetBridge;
    /** The uuid the player is inserted under. */
    playerUuid: string;
    player: Entity;
    /**
     * The carried escorts to place in formation. Already restocked when
     * the caller is a lift-off (escort_restock.ts).
     */
    escorts: readonly CarriedEscort[];
    /**
     * The pilots hired at the bar this landing, each with whatever the
     * trade center put in its hold while docked (pending_escorts.ts's
     * takePendingHires).
     */
    hires?: readonly PendingHire[];
    /** Mission ships, already built by prepareMissionShips. */
    missionShips?: readonly Entity[];
    /**
     * This client's peer uuid. When given, the player is stamped as
     * owned and controlled by it, and every follower as owned by it, so
     * removePeer cleans them all up if this client vanishes.
     */
    ownerUuid?: string;
    /** The first formation slot this insertion may use. */
    baseSlot: number;
    /**
     * The player's followers already flying in the world it goes into (a
     * same-system lift-off: escorts that never landed), as formation
     * members (landed_escorts.ts formationMemberOf): they share the
     * formation the inserted ships are placed in (formationPlan).
     */
    liveFollowers?: readonly FormationMember[];
    mintUuid: () => string;
    getShip: (id: string) => Promise<ShipData>;
    /**
     * Told, before the first escort goes in, the uuid each carried
     * escort's entity has been placed under (see insertEscortBatch's
     * `onPlaced`): what keeps a caller's hold of the batch in step with
     * the batch's rewritten references (issue #468).
     */
    onEscortsPlaced?: (placed: ReadonlyMap<Entity, string>) => void;
}

export interface FleetInsertionResult {
    /**
     * Escorts whose insertion rejected — carried escorts and freshly
     * built hires alike — keyed by the uuid they were about to be
     * inserted under (see the module comment). Empty on success.
     */
    failed: CarriedEscort[];
    /**
     * Roster uuid -> the uuid it was inserted under, for every CARRIED
     * escort that went in (the batch comes back under fresh uuids). What
     * lets a record that names an escort by its old uuid — a lost bay
     * fighter's carrier (client/fleet_ledger.ts refundLostFighters,
     * issue #258) — find the escort in the world it just entered.
     */
    reinserted: Map<string, string>;
    /**
     * The hires that went in, as they were handed over. For a caller
     * whose WORLD then fails to come up (a system entry that fails after
     * its insertions, client/system_entry.ts): these are pending again.
     * Empty from {@link insertEscortBatch}, which inserts no hires.
     */
    hiresInserted: PendingHire[];
    /** The slot after the last one this insertion handed out. */
    nextSlot: number;
}

/**
 * Builds one escort hired at the bar: an NPC hull in formation on the
 * leader, under the default escort command, in the player's firing
 * group, with the durable 'hired' provenance that makes the comm dialog
 * charge a daily wage and refuse to sell it (it was never the player's —
 * see player_escort.ts's provenance and spaceport/escort_fees.ts).
 *
 * `cargo` is the hire's hold as the trade center filled it while docked
 * (pending_escorts.ts's PendingEscortCargoComponent): set on the entity
 * here, so it rides the addEntity record like every other docked edit.
 * Mission cargo is dropped defensively (it never rides an escort —
 * fleet_cargo.ts). An empty hold sets nothing and ShipCargoProvider
 * supplies the empty Map, as it always has.
 */
export function buildHiredEscort(shipData: ShipData, leaderUuid: string,
    leader: Entity, slot: number, ownerUuid?: string,
    cargo?: ReadonlyMap<string, number>): Entity | undefined {
    const movement = leader.components.get(MovementStateComponent);
    if (!movement) {
        return undefined;
    }
    // Placed at the spacing of the leader and this hull; FormationSystem
    // settles the whole formation on its group spacing (the largest
    // sprite frame among the leader and all its escorts) from the first
    // tick.
    const position = formationSlotPosition(
        movement.position, movement.rotation, slot,
        formationSpacing(Math.max(shipData.spriteFrameWidth,
            leader.components.get(ShipDataComponent)?.spriteFrameWidth ?? 0)));
    const escort = makeNpcShip(shipData, 0, null, position,
        movement.rotation, new Vector(0, 0));
    escort.components.set(FormationComponent, { leader: leaderUuid, slot });
    // Fresh escorts start under the default escort command; spawning
    // here (on liftoff / system entry) IS the "commands reset to
    // formation" rule.
    escort.components.set(EscortCommandComponent, { command: 'formation' });
    // Hired escorts share the player's firing group so their shots pass
    // through the player (and vice versa via the owner-root fallback) —
    // same friendly-fire immunity as NPC fleets.
    escort.components.set(FiringGroupComponent, { group: leaderUuid });
    // Durable ownership from the first tick (the simulation's
    // MarkPlayerEscortsSystem would stamp this anyway, one tick later,
    // from the formation link).
    escort.components.set(PlayerEscortComponent,
        { player: leaderUuid, parent: leaderUuid, provenance: 'hired',
            deal: NO_DEAL });
    if (ownerUuid) {
        escort.components.set(MultiplayerData, { owner: ownerUuid });
    }
    const hold: Cargo = new Map([...cargo ?? []].filter(([key, tons]) =>
        tons > 0 && !key.startsWith('mission:')));
    if (hold.size > 0) {
        escort.components.set(CargoComponent, hold);
    }
    return escort;
}

/**
 * A FrameWidthOf for `entities` that looks up, through `getShip`, the hull
 * of any entity whose ShipDataComponent is not there yet (it is provided
 * when the entity enters a world: a fresh hire, a carried escort or the
 * player between worlds has none), so a placement spaces the group on the
 * same frames FormationSystem will. `known` adds widths the caller already
 * has. An entity not resolved reads 0 (the smallest step).
 */
export async function resolveFrameWidths(entities: Iterable<Entity>,
    getShip: (id: string) => Promise<ShipData>,
    known: ReadonlyMap<Entity, number> = new Map()): Promise<FrameWidthOf> {
    const widths = new Map(known);
    for (const entity of entities) {
        if (widths.has(entity)) {
            continue;
        }
        const own = entity.components.get(ShipDataComponent);
        const id = entity.components.get(ShipComponent)?.id;
        if (own) {
            widths.set(entity, own.spriteFrameWidth);
        } else if (id !== undefined) {
            try {
                widths.set(entity, (await getShip(id)).spriteFrameWidth);
            } catch (e) {
                console.warn(`No ship data for ${id}:`, e);
            }
        }
    }
    return entity => widths.get(entity) ?? shipDataFrameWidth(entity);
}

/**
 * Moves each of `ships` (followers of `leader`, each with its
 * FormationComponent set) onto its station in the formation of `members`
 * (formationPlan): every follower holding a station on `leader`, `ships`
 * among them. What puts a hire where FormationSystem will hold it rather
 * than on the slot-number triangle buildHiredEscort's provisional
 * placement uses.
 */
export function placeOnFormationStations(ships: readonly Entity[],
    leader: Entity, members: readonly FormationMember[],
    leaderFrameWidth: number): void {
    const leaderMovement = leader.components.get(MovementStateComponent);
    if (!leaderMovement) {
        return;
    }
    const plan = formationPlan(leaderFrameWidth, members);
    for (const ship of ships) {
        const movement = ship.components.get(MovementStateComponent);
        const formation = ship.components.get(FormationComponent);
        if (movement && formation) {
            ship.components.set(MovementStateComponent, {
                ...movement,
                position: formationPlanPosition(plan,
                    Position.fromVectorLike(leaderMovement.position),
                    Angle.fromAngleLike(leaderMovement.rotation),
                    formation.slot),
            });
        }
    }
}

/**
 * Inserts a carried batch at formation stations on `leader`, from
 * `baseSlot`. Returns the escorts that could not be inserted (see the
 * module comment) and the next free slot.
 *
 * Fresh uuids: a batch can be re-inserted into a brand new system world,
 * and reusing the old bay-launch ids could collide with a later launch.
 * Intra-batch references are remapped to the new uuids by
 * prepareCarriedEscorts, and a fighter's own identity is component-borne
 * rather than uuid-borne, so re-minting is safe.
 *
 * `emergence` puts the rows held for that gate arrival at the gate's centre
 * instead (prepareCarriedEscorts). `others` are the leader's other
 * followers (already flying, or going in beside the batch): the batch is
 * placed on the stations of the formation they all share.
 */
export async function insertEscortBatch(bridge: FleetBridge,
    leaderUuid: string, leader: Entity, escorts: readonly CarriedEscort[],
    baseSlot: number, mintUuid: () => string, ownerUuid?: string,
    emergence?: GateEmergence, others: readonly FormationMember[] = [],
    frameWidthOf: FrameWidthOf = shipDataFrameWidth,
    /** Told the uuid each row's entity was placed under, synchronously
     * after placing and before any insertion is awaited: placing rewrote
     * the batch's intra-batch references (a fighter's carrier link) to
     * these uuids, so a caller holding the rows for a save re-keys them
     * here (issue #468). */
    onPlaced?: (placed: ReadonlyMap<Entity, string>) => void):
    Promise<FleetInsertionResult> {
    const prepared = prepareCarriedEscorts(escorts, leaderUuid, leader,
        baseSlot, mintUuid, ownerUuid, emergence, others, frameWidthOf);
    onPlaced?.(new Map(prepared.map(({ uuid, entity }) => [entity, uuid])));
    // prepareCarriedEscorts places each roster row's OWN entity object, so
    // a placed entity pairs back with its row; a failure hands the row
    // back under the uuid it was placed under.
    const rows = new Map<Entity, CarriedEscort>(
        escorts.map(escort => [escort.entity, escort]));
    const failed: CarriedEscort[] = [];
    const reinserted = new Map<string, string>();
    for (const { uuid, entity } of prepared) {
        const row = rows.get(entity);
        try {
            await bridge.addEntity(uuid, entity);
            if (row) {
                reinserted.set(row.uuid, uuid);
            }
        } catch (e) {
            console.warn(`Failed to re-insert carried escort ${uuid}:`, e);
            if (row) {
                failed.push({ ...row, uuid });
            }
        }
    }
    return {
        failed, reinserted, hiresInserted: [],
        nextSlot: baseSlot + escorts.length,
    };
}

/**
 * The sequence: player, carried escorts, hires, mission ships. See the
 * module comment for the failure policy.
 */
export async function insertPlayerAndFleet(args: FleetInsertion):
    Promise<FleetInsertionResult> {
    const {
        bridge, playerUuid, player, escorts, ownerUuid, baseSlot, mintUuid,
        getShip,
    } = args;
    const hires = args.hires ?? [];
    const missionShips = args.missionShips ?? [];
    // The multiplayer identity, on every path: a ship bought at the
    // shipyard is a fresh entity, and without these no peer's inputs
    // steer it and removePeer never cleans it up. Idempotent for a hull
    // that already carries them (a jump arrival).
    if (ownerUuid) {
        player.components.set(ControlledByComponent, { peerId: ownerUuid });
        player.components.set(MultiplayerData, { owner: ownerUuid });
    }
    // The player's turret-aim choice (nova_plugin/player/turret_aim.ts),
    // read from the live Enhancements pref at every entry and re-entry so
    // the insertion record carries it; a change in flight goes in as a
    // setTurretAim input (game_session.ts).
    player.components.set(TurretAimComponent,
        { accurate: enhancementEnabled('enhAccurateTurretAim') });
    // "Respawn after death" (nova_plugin/player/respawn.ts), the same
    // way: read at every entry and re-entry, so the insertion record
    // carries it. It changes only on the title, so nothing else sends it.
    if (enhancementEnabled('enhRespawn')) {
        player.components.delete(NoRespawnComponent);
    } else {
        player.components.set(NoRespawnComponent, {});
    }
    // THE HIRES' HULLS ARE LOADED BEFORE ANYTHING GOES IN (issue #341). A
    // hire is only a ship id until its hull is built, and the hull's data
    // is a fetch that can fail. Loaded after the player was in, a failure
    // had nowhere to go: the launch stood, and the hire the player paid
    // for was logged and dropped. Loaded here, it rejects the whole
    // insertion with nothing in the world, so the caller puts the hires
    // back as pending with everything else and tries again.
    const hireData = new Map<PendingHire, ShipData>();
    for (const hire of hires) {
        hireData.set(hire, await getShip(hire.shipId));
    }
    // The player first. A rejection here means NOTHING went in: rethrow
    // with the caller's rosters untouched.
    await bridge.addEntity(playerUuid, player);

    // The hires are built BEFORE the carried batch is placed, so the
    // whole fleet can be put on the stations of the one formation it
    // shares (formationPlan): the carried escorts, the hires, the mission
    // ships in formation on the player and whatever already flies on it.
    const hireSlot = baseSlot + escorts.length;
    const built: Entity[] = [];
    /** The hire each built escort was built from. */
    const builtFrom = new Map<Entity, PendingHire>();
    const hireWidths = new Map<Entity, number>();
    let slot = hireSlot;
    for (const hire of hires) {
        const { shipId, cargo } = hire;
        const shipData = hireData.get(hire)!;
        const escort = buildHiredEscort(shipData, playerUuid, player, slot,
            ownerUuid, cargo);
        if (escort) {
            hireWidths.set(escort, shipData.spriteFrameWidth);
        }
        if (!escort) {
            console.warn('Hired escorts skipped: leader has no movement '
                + 'state');
            break;
        }
        built.push(escort);
        builtFrom.set(escort, hire);
        slot++;
    }
    const frameWidthOf = await resolveFrameWidths(
        [player, ...escorts.map(({ entity }) => entity), ...missionShips],
        getShip, hireWidths);
    const others: FormationMember[] = [...args.liveFollowers ?? []];
    for (const ship of [...built, ...missionShips]) {
        const member = formationMemberOf(ship, playerUuid, frameWidthOf);
        if (member) {
            others.push(member);
        }
    }

    const escortResult = await insertEscortBatch(bridge, playerUuid, player,
        escorts, baseSlot, mintUuid, ownerUuid, undefined, others,
        frameWidthOf, args.onEscortsPlaced);
    const failed = [...escortResult.failed];
    const { reinserted } = escortResult;

    // The hires' stations in that same formation: the carried batch's
    // direct escorts now carry their formation on the player.
    placeOnFormationStations(built, player, [...others,
        ...escorts.flatMap(({ entity }) => {
            // An entry with no movement state was skipped (not placed).
            const member = entity.components.has(MovementStateComponent)
                ? formationMemberOf(entity, playerUuid, frameWidthOf)
                : undefined;
            return member ? [member] : [];
        })], frameWidthOf(player));
    const hiresInserted: PendingHire[] = [];
    for (const escort of built) {
        const uuid = mintUuid();
        try {
            await bridge.addEntity(uuid, escort);
            hiresInserted.push(builtFrom.get(escort)!);
        } catch (e) {
            // The hull is built and is the player's from this moment: it
            // goes back on a roster under its minted uuid, like a carried
            // escort whose insertion rejected (ruling #148).
            console.warn('Failed to insert a hired escort; it will be '
                + 'retried:', e);
            failed.push({ player: playerUuid, uuid, entity: escort });
        }
    }
    for (const ship of missionShips) {
        try {
            if (ownerUuid) {
                // Like hired escorts: peer-owned so removePeer cleans
                // them up if this client vanishes.
                ship.components.set(MultiplayerData, { owner: ownerUuid });
            }
            await bridge.addEntity(mintUuid(), ship);
        } catch (e) {
            console.warn('Failed to spawn mission ship:', e);
        }
    }
    return { failed, reinserted, hiresInserted, nextSlot: slot };
}
