/**
 * ============================================================================
 * The client's fleet bookkeeping
 * ============================================================================
 *
 * What the client holds for the local player's fleet while the fleet is
 * not (all) in the simulation: the two escort rosters
 * (spaceport/landed_escorts.ts explains them), the LOST roster (escorts
 * that vanished from the world without dying — ruling #148, see
 * `noteRemoved`), the LOST FIGHTERS (bay fighters that did the same,
 * owed a round of ammo — issue #258, see `lostFighters`), the
 * formation-slot floor, and the escorts a loaded save is still carrying
 * as encoded blobs. Plus the operations over them that
 * browser.ts used to spread across a dozen functions: the take-and-restock
 * drains, the standing flushes, the bar hire spawn, the mission-ship
 * preparation, and the "what escorts does this pilot own" read the save
 * takes.
 *
 * One ledger per client, RESET by the session teardown: the rosters
 * belong to a session, and a batch left over would be dealt into the next
 * pilot's first system.
 *
 * Client-local module: everything here goes into the simulation through
 * the bridge's input-record path (client/fleet_insertion.ts).
 */
import type { ShipData } from 'novadatainterface/ship_data';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import type { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import type { World } from 'nova_ecs/world';
import { v4 } from 'uuid';
import type {
    AsyncSimulationBridgeClient,
} from '../communication/async_simulation_bridge_client.js';
import { OwnerComponent, SourceComponent } from '../nova_plugin/combat/index.js';
import {
    BayFighterComponent, countsTowardEscortCap, FighterRefund,
} from '../nova_plugin/escorts/index.js';
import {
    buildMissionShipSpawns, liveMissionShips, MissionShipArrival,
} from '../nova_plugin/missions/index.js';
import { FormationComponent, FormationMember } from '../nova_plugin/npc/index.js';
import { PlanetComponent } from '../nova_plugin/travel/index.js';
import {
    ControlledByComponent, escortCopyKey, escortIdentityOf,
    PendingAutoAbortShip,
    PendingAutoAbortShipsComponent, PlayerEscortComponent,
    PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    collectEscortsToSave, EscortToSave, SavedEscort,
} from '../nova_plugin/pilot/index.js';
import { restockCarriedEscorts } from '../spaceport/escort_restock.js';
import {
    carriedBatchSettled, CarriedEscort, escortsAccountedFor,
    formationMemberOf, GateEmergence, takeCarriedEscorts,
} from '../spaceport/landed_escorts.js';
import { runLiftoffAutoAborts } from '../spaceport/mission_session.js';
import type { PendingHire } from '../spaceport/pending_escorts.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import {
    buildHiredEscort, FleetInsertionResult, insertEscortBatch,
    placeOnFormationStations, resolveFrameWidths,
} from './fleet_insertion.js';
import type { SimulationGameData } from './gamedata/simulation_game_data.js';

/**
 * The escorts a loaded save is still holding, as ENCODED blobs, with the
 * two facts needed to decode them faithfully.
 *
 * They cannot be decoded when the save is read: startGame reads it
 * before any system world exists, and the entity serializer comes out of
 * that world. So the blobs wait here and are drained by the first system
 * entry — which, for a session that loaded a save, is the startup
 * transit. Draining makes it one-shot, and the escorts join that
 * transition's ordinary carried batch, so they re-enter through the same
 * prepareCarriedEscorts / addEntity path a liftoff or a jump uses rather
 * than a second pipeline.
 */
export interface RestoredSaveEscorts {
    readonly escorts: SavedEscort[];
    /**
     * The player ship uuid the save was written under. The restored
     * player is a NEW entity under a NEW uuid, so every reference the
     * saved escorts hold to their player is stale; carried onto each
     * restored entry as CarriedEscort.priorPlayer, which is what lets
     * prepareCarriedEscorts rewrite a player-launched fighter's
     * OwnerComponent/SourceComponent onto the live player.
     */
    readonly playerUuid: string | undefined;
    /**
     * The weapon ids the save's OWN outfits mount or feed
     * (savedFleetArmament). Used only to spot the PHANTOM BAY FIGHTERS an
     * older build could write into a save's escort array. Undefined when
     * the pilot's outfits could not all be resolved, which disables the
     * cleanup outright. See SavedFleetOwner in save_game.ts.
     */
    readonly armament: ReadonlySet<string> | undefined;
}

/**
 * A bay fighter that left the world without dying and without docking
 * (see FleetLedger.lostFighters): what the refund record needs, and the
 * player it is owed to.
 */
export interface LostFighter {
    /** The player ship uuid the fighter belonged to. */
    player: string;
    /** The uuid the fighter had in the world it left. */
    uuid: string;
    /**
     * The carrier that launched it (its SourceComponent): the player's
     * own ship, or a hired carrier escort — under the uuid it had when
     * the fighter was lost. A carrier that is itself re-inserted comes
     * back under a fresh uuid; {@link refundLostFighters} remaps.
     */
    carrier: string;
    /** Global id of the bay wëap it was launched from. */
    bayWeaponId: string;
}

/** What one lift-off attempt has taken and not yet put anywhere (see
 * FleetLedger's `holds`). */
export interface LaunchHold {
    readonly player: string;
    /** The landed and lost escorts the attempt took off their rosters. */
    escorts: CarriedEscort[];
    /** The bar's hires it took off the docked hull. Kept until the
     * attempt ends, less any hire that went back on a roster as a built
     * escort (its own insertion rejected): until then a hire that went in
     * is in no world the save reads (issue #468). */
    hires: PendingHire[];
    /**
     * The auto-aborted missions' queued ships the mission-ship preparation
     * took off the hull to spawn once (prepareMissionShips), until the
     * attempt ends: the save writes them as still queued (issue #468).
     */
    autoAbortShips: PendingAutoAbortShip[];
}

export class FleetLedger {
    /**
     * Escorts that landed with the player (EscortLandedEvent), held while
     * the player is docked and respawned on departure. The client-side
     * half of the landing split, exactly like the docked ship.
     */
    readonly landed: CarriedEscort[] = [];
    /**
     * Escorts the simulation handed over because their player is jumping
     * (EscortJumpEvent). Filled synchronously while the frame's events are
     * dispatched and consumed by the jumpTo they belong to — which always
     * runs later, because the FinishJumpEvent handler awaits the date
     * advance before calling it. That is the ordering guarantee that
     * keeps the carry ahead of the origin teardown's entity purge.
     *
     * Also where a batch WAITS OUT a gate arrival (carriedBatchMustHold)
     * or a failed insertion; flushCarriedJumpEscorts puts it down once the
     * player is settled (carriedBatchSettled). A multi-jump needs no hold:
     * it is one jump to its last hop.
     */
    readonly jumping: CarriedEscort[] = [];
    /**
     * ========================================================================
     * LOST, NOT DESTROYED (maintainer ruling #148)
     * ========================================================================
     *
     * Hired and captured escorts that LEFT THE WORLD WITHOUT DYING and
     * without being carried: an insertion that never took (a rejected
     * record), a rollback correction or a resync that removed the entity,
     * a desync of any kind. The ruling is that such a ship must not
     * disappear and never return, while a ship that was DESTROYED stays
     * destroyed — so the two are told apart here, at the one place the
     * client sees every removal: the display world's mirror of the
     * simulation ({@link noteRemoved}, fed by the frame pump).
     *
     *   destroyed   a DeathEvent was seen for the uuid ({@link noteDeath})
     *               — the entity is gone for good and is NOT recorded;
     *   carried     the same frame's EscortJumpEvent / EscortLandedEvent
     *               filed it on `jumping` / `landed` — not lost, it is
     *               riding a roster already;
     *   lost        everything else: recorded here, whole, as the escort
     *               stood on its last mirrored frame (the synced
     *               components, through the serializer), and RETRIED on
     *               the player's next system entry through the ordinary
     *               carried batch (system_entry.ts takes this roster with
     *               the other two — fresh uuids, formation stations,
     *               commands reset). Until then it rides the save like a
     *               landed escort, so it survives a session too.
     *
     * Mission escorts are never recorded: a mission ship is respawned by
     * the mission machinery (mission_ship_spawn.ts). Bay fighters are
     * not recorded HERE either — they are ammunition, not escorts to
     * respawn — but a fighter lost by the same evidence goes on
     * {@link lostFighters} and is refunded to its bay (issue #258). An
     * entity the world re-adds under the same uuid (a correction that
     * removed and restored it) is taken back off either roster
     * ({@link escortReturned}).
     *
     * A per-player client roster like the other two: entries for other
     * peers' players are dropped when the roster is taken, never
     * respawned by this client.
     */
    readonly lost: CarriedEscort[] = [];
    /**
     * ========================================================================
     * LOST FIGHTERS, OWED A ROUND (issue #258, extending ruling #148)
     * ========================================================================
     *
     * Bay fighters of the player's fleet that LEFT THE WORLD WITHOUT
     * DYING AND WITHOUT DOCKING — the same lost-versus-destroyed evidence
     * `lost` uses, plus one more explained removal: a fighter that docks
     * with its carrier is deleted without a death, and the simulation
     * says so (FighterDockedEvent, {@link noteDocked}) because the dock
     * already credited the round. Everything else — an insertion that
     * never took, a correction, a desync — is a round that vanished from
     * the magazine, and the maintainer's ruling is to give it back.
     *
     * The refund is a docking's effect and nothing more: one round to
     * the carrier's bay, never past the bay's ceiling, and NO fighter is
     * respawned. It is sent as a `refundFighter` input record (escorts/
     * bay_plugin.ts applyRefundFighter) by {@link refundLostFighters},
     * at the same moments the lost roster is retried — the next system
     * entry, a same-system land-and-lift-off, and the standing flushes
     * that put a held or failed batch down — rather than the moment of
     * the loss: a correction that restores the fighter can arrive frames
     * later ({@link escortReturned}), and a refund already sent could not
     * be taken back. A carrier that is a hired escort gets the round when
     * it is back in the world (under whatever uuid the re-insertion
     * minted); a carrier that is gone for good is dropped silently.
     *
     * Session-only: unlike `lost`, this does not ride the save.
     */
    readonly lostFighters: LostFighter[] = [];
    /**
     * Uuids whose removal is EXPLAINED — a DeathEvent was seen for them
     * (a destruction, see `lost`), or a FighterDockedEvent (a docking,
     * see `lostFighters`). Bounded: the newest RECENT_DEATHS entries are
     * kept, which is orders of magnitude more than the frames between
     * the event and its entity's removal.
     */
    private readonly recentDeaths = new Set<string>();
    /** See RestoredSaveEscorts. Drained by the first system entry. */
    restoredSave: RestoredSaveEscorts | undefined;
    /**
     * The end of the formation-slot run the client has already handed out
     * for a player, so a later insertion in the same session cannot reuse
     * those slots. The display world is not a safe floor on its own: it
     * does not see a launch's own batches until a later frame, and an
     * insertion record can land beyond the ticks a frame stepped (see
     * SimulationBridgeClient.schedule), so a late flush could otherwise
     * duplicate the launch's slots and stack two escorts on one station.
     */
    private slotFloor: { player: string, next: number } | undefined;
    /**
     * How many of the local player's fighters the departure just abandoned
     * (FightersAbandonedEvent: fighters that cannot make a jump and were
     * still out when the player left), for the next arrival line's "(Two
     * fighters abandoned)" (reference "Fighters across a jump
     * (fighterjump)"). Taken by the system entry that shows it.
     */
    private abandonedFighters = 0;

    /**
     * ========================================================================
     * WHAT A LIFT-OFF ATTEMPT IS HOLDING (issue #341)
     * ========================================================================
     *
     * A spaceport lift-off takes the landed and lost escorts off their
     * rosters and the bar's hires off the docked hull, and then AWAITS —
     * the restock's data, the hulls', the mission ships', the insertion.
     * Until that settles the fleet is on no roster and not yet in the
     * world, and a save taken in between (the periodic save, closing the
     * tab) used to write the bare hull: reopened, the escorts and the
     * hires were gone. So the attempt files what it has taken here for as
     * long as it holds it, and the save reads it as one more roster
     * ({@link escortsToSave}) and as hires still pending
     * ({@link heldHires}). The attempt releases the hold when it ends
     * either way: on a failure everything is back on its roster by then,
     * on a success the fleet is in the world.
     */
    private readonly holds = new Set<LaunchHold>();
    /**
     * Holds whose batch has gone into the simulation, beside a player
     * already in flight (the standing flushes: a gate arrival's escorts, a
     * late landing), until the display world shows each escort. A save
     * reads the player off that world, and until a later frame would find
     * the ship there and its escorts nowhere (#523). A lift-off or a system
     * entry needs none: its player comes into view with its escorts.
     */
    private readonly goingIn = new Set<LaunchHold>();

    /** Opens a hold for a lift-off of `player` that took `hires`. */
    holdForLaunch(player: string, hires: readonly PendingHire[]): LaunchHold {
        const hold: LaunchHold = {
            player, escorts: [], hires: [...hires], autoAbortShips: [],
        };
        this.holds.add(hold);
        return hold;
    }

    /** The attempt is over (see {@link holds}). */
    releaseHold(hold: LaunchHold): void {
        this.holds.delete(hold);
    }

    /** The batch is in the simulation; the hold goes as the display shows
     * it (see {@link goingIn}). */
    releaseHoldWhenShown(hold: LaunchHold): void {
        if (hold.escorts.length === 0) {
            this.releaseHold(hold);
            return;
        }
        this.goingIn.add(hold);
    }

    /**
     * The rows `known` names are accounted for elsewhere: in the display
     * world, on a roster, or dead. A row left behind would put the ship
     * back into every save once it is sold or dies, until the next system.
     */
    private letGoOfGoingIn(known: (row: CarriedEscort) => boolean): void {
        for (const hold of this.goingIn) {
            hold.escorts = hold.escorts.filter(row => !known(row));
            if (hold.escorts.length === 0) {
                this.goingIn.delete(hold);
                this.holds.delete(hold);
            }
        }
    }

    /** The hires lift-off attempts of `player` are holding right now. */
    heldHires(player: string): PendingHire[] {
        return [...this.holds].filter(hold => hold.player === player)
            .flatMap(hold => hold.hires);
    }

    /** The auto-aborted missions' ships lift-off attempts of `player`
     * have taken off the hull and are holding right now. */
    heldAutoAbortShips(player: string): PendingAutoAbortShip[] {
        return [...this.holds].filter(hold => hold.player === player)
            .flatMap(hold => hold.autoAbortShips);
    }

    /**
     * The insertion has placed `hold`'s escorts under the uuids they are
     * about to go in under (`placed`, by entity): the hold's rows follow,
     * because placing rewrote the batch's intra-batch references to the
     * new uuids (a fighter's carrier link), and a save that wrote a row
     * under its old uuid would hand the fighter a carrier the save does
     * not hold (issue #468).
     */
    rekeyHold(hold: LaunchHold, placed: ReadonlyMap<Entity, string>): void {
        hold.escorts = hold.escorts.map(row => {
            const uuid = placed.get(row.entity);
            return uuid === undefined || uuid === row.uuid
                ? row : { ...row, uuid };
        });
    }

    /** Notes `count` of the local player's fighters abandoned at a jump. */
    noteAbandonedFighters(count: number): void {
        this.abandonedFighters += count;
    }

    /** The abandoned fighters the next arrival line reports, cleared. */
    takeAbandonedFighters(): number {
        const count = this.abandonedFighters;
        this.abandonedFighters = 0;
        return count;
    }

    /** Every roster, in the order the save unions them. */
    get rosters(): readonly CarriedEscort[][] {
        return [this.landed, this.jumping, this.lost];
    }

    // ── Lost versus destroyed (ruling #148; see `lost`) ─────────────────

    /** A DeathEvent was seen for `uuid`: its removal is a destruction. */
    noteDeath(uuid: string): void {
        this.letGoOfGoingIn(row => row.uuid === uuid);
        this.recentDeaths.add(uuid);
        if (this.recentDeaths.size > RECENT_DEATHS) {
            const oldest = this.recentDeaths.values().next().value;
            if (oldest !== undefined) {
                this.recentDeaths.delete(oldest);
            }
        }
    }

    /**
     * A FighterDockedEvent was seen for `uuid`: its removal is a docking,
     * whose round the simulation already credited (see `lostFighters`).
     */
    noteDocked(uuid: string): void {
        this.noteDeath(uuid);
    }

    /**
     * The display world is about to drop `entity` (the simulation removed
     * it this frame; the frame's events have already been emitted, so a
     * carry event has filed it and a death or a docking has been noted).
     * Records it on `lost` when it is a hired or captured escort of
     * `player` (or of any player when `player` is undefined — the local
     * player is between worlds; the take filters by player) that neither
     * died nor was carried, and on `lostFighters` when it is a bay
     * fighter of that player's fleet that neither died, docked nor was
     * carried. Returns whether it was recorded.
     *
     * The entity kept is a serializer round trip of the display entity:
     * the synced components only, as a carry event would have handed
     * them over, and a copy the display world's teardown cannot touch. A
     * display entity that does not round-trip is kept as it is rather
     * than dropped.
     */
    noteRemoved(uuid: string, entity: Entity, player: string | undefined,
        serializer: Serializer,
        displayEntities?: ReadonlyMap<string, Entity>): boolean {
        const marker = entity.components.get(PlayerEscortComponent);
        if (!marker || (player !== undefined && marker.player !== player)) {
            return false;
        }
        if (this.recentDeaths.has(uuid)) {
            return false;
        }
        if (this.rosters.some(roster => roster.some(row => row.uuid === uuid))) {
            return false;
        }
        // A SECOND COPY of an escort that is still in the world under
        // another uuid (the simulation's EscortIdentitySystem dropped the
        // duplicate, or this copy was the stale one): the escort is not
        // lost, and recording it would respawn the duplicate.
        const identity = escortCopyKey(entity);
        if (identity !== undefined && displayEntities
            && liveCopyOf(identity, displayEntities, uuid)) {
            return false;
        }
        const bay = entity.components.get(BayFighterComponent);
        if (bay) {
            // A fighter's round goes back to the bay that launched it
            // (issue #258): recorded with its carrier and bay. One with
            // no carrier link cannot be attributed and is not recorded.
            const carrier = entity.components.get(SourceComponent);
            if (carrier === undefined
                || this.lostFighters.some(row => row.uuid === uuid)) {
                return false;
            }
            this.lostFighters.push({
                player: marker.player, uuid, carrier,
                bayWeaponId: bay.bayWeaponId,
            });
            console.warn(`Bay fighter ${uuid} left the world without dying `
                + 'or docking; its round will be refunded when its fleet '
                + 'next enters the world.');
            return true;
        }
        if (!countsTowardEscortCap(entity)) {
            return false;
        }
        const decoded = serializer.decode(serializer.encode(entity));
        const kept = isLeft(decoded) ? entity : decoded.right;
        this.lost.push({ player: marker.player, uuid, entity: kept });
        console.warn(`Escort ${uuid} left the world without dying; it will `
            + 'be respawned when its player next enters a system.');
        return true;
    }

    /**
     * The world holds `uuid` again (a correction removed and restored the
     * same entity): it was never lost — and, if a death was noted for it,
     * never destroyed either. The second case is a reconnect's re-entry
     * putting back a fleet ship that died after the connection dropped
     * (#354, the maintainer's ruling: "Player and escorts return
     * un-destroyed"; simulation_bridge_host.ts disconnectFleet): the death
     * no longer explains anything, and a later removal that nothing
     * explains must count as a loss again, not as that old destruction.
     */
    escortReturned(uuid: string, entity?: Entity): void {
        this.recentDeaths.delete(uuid);
        // Whatever roster row names this escort is stale now that it is in
        // the world: by uuid (the same entity back — on `lost`, or on a
        // carry roster whose event a correction undid, an escort that
        // "landed" in a prediction and is flying again), or by identity
        // (the same escort under another uuid). A row left behind would be
        // inserted again at the next lift-off or system entry: a second
        // copy of a ship that is already flying.
        //
        // The identity is matched under the same PLAYER SHIP, not the same
        // peer (escortCopyKey): a row booked while a reconnect rebuilt the
        // world still names the old connection, and a re-entry into a room
        // that started over puts a prize back under a fresh uuid
        // (communication/reentry_ids.ts, #499).
        const identity = entity
            && !entity.components.has(ControlledByComponent)
            ? escortIdentityOf(entity) : undefined;
        const player = entity?.components.get(PlayerEscortComponent)?.player;
        const stale = (row: CarriedEscort) => row.uuid === uuid
            || (identity !== undefined && row.player === player
                && escortIdentityOf(row.entity) === identity);
        this.letGoOfGoingIn(stale);
        for (const roster of this.rosters) {
            for (let i = roster.length - 1; i >= 0; i--) {
                if (stale(roster[i])) {
                    const [{ uuid: before }] = roster.splice(i, 1);
                    // A round owed to it is owed under its uuid of now.
                    for (const row of this.lostFighters) {
                        if (row.carrier === before) {
                            row.carrier = uuid;
                        }
                    }
                    this.renameCarrier(before, uuid);
                }
            }
        }
        const fighter = this.lostFighters.findIndex(row => row.uuid === uuid);
        if (fighter >= 0) {
            this.lostFighters.splice(fighter, 1);
        }
    }

    /**
     * A fighter held while its carrier flies on (it landed, the carrier did
     * not) names the carrier by uuid, and finds its bay by that name after
     * the lift-off: in a room that started over the old one can be another
     * ship's (#501).
     */
    private renameCarrier(before: string, now: string): void {
        if (before === now) {
            return;
        }
        for (const { entity: { components } } of this.rosters.flat()) {
            if (components.get(SourceComponent) === before) {
                components.set(SourceComponent, now);
            }
            if (components.get(OwnerComponent)?.owner === before) {
                components.set(OwnerComponent, { owner: now });
            }
            const marker = components.get(PlayerEscortComponent);
            if (marker?.parent === before) {
                components.set(PlayerEscortComponent,
                    { ...marker, parent: now });
            }
        }
    }

    /**
     * Takes the lost fighters owed to `player` — at the same moments
     * {@link takeLost} runs, and by the same rule: other peers' entries
     * are dropped (this client never refunds them). The caller sends the
     * refunds (refundLostFighters).
     */
    takeLostFighters(player: string): LostFighter[] {
        const taken = this.lostFighters.filter(row => row.player === player);
        this.lostFighters.length = 0;
        return taken;
    }

    /**
     * Takes the lost roster for `player` — the retry, at a system entry
     * (system_entry.ts's jumpTo) or at a same-system lift-off (docking.ts,
     * issue #257) — dropping other peers' entries (this client never
     * respawns them), and any entry the caller's batch already carries
     * under the same uuid (an escort carried by a jump AND recorded lost
     * by a correction in between must not be doubled).
     */
    takeLost(player: string, carried: Iterable<string> = [],
        live: Iterable<Entity> = []): CarriedEscort[] {
        const already = new Set(carried);
        // By IDENTITY too (player_escort.ts ESCORT IDENTITY): `live` is
        // every entity the caller is about to have in the world beside the
        // retry — its own batch, and for a same-system lift-off the escorts
        // still flying there. A lost row whose escort is among them is a
        // stale record of a ship that came back some other way, and
        // respawning it would put a second copy in the world.
        const liveIdentities = new Set<string>();
        for (const entity of live) {
            const identity = escortCopyKey(entity);
            if (identity !== undefined
                && !entity.components.has(ControlledByComponent)) {
                liveIdentities.add(identity);
            }
        }
        const taken = takeCarriedEscorts(this.lost, player)
            .filter(row => !already.has(row.uuid))
            .filter(row => {
                const identity = escortCopyKey(row.entity);
                return identity === undefined || !liveIdentities.has(identity);
            });
        this.lost.length = 0;
        return taken;
    }

    /**
     * Records that this client has handed out formation slots up to (but
     * not including) `next` for `player`.
     */
    noteSlotsUsed(player: string, next: number): void {
        this.slotFloor = this.slotFloor?.player === player
            ? { player, next: Math.max(this.slotFloor.next, next) }
            : { player, next };
    }

    /** A fresh world has a fresh slot run. */
    resetSlotFloor(): void {
        this.slotFloor = undefined;
        // What was still going into the old one never will be seen there.
        for (const hold of this.goingIn) {
            this.holds.delete(hold);
        }
        this.goingIn.clear();
    }

    /** The first slot a fresh insertion for `player` may use. */
    nextClientSlot(displayWorld: World, player: string): number {
        const floor = this.slotFloor?.player === player
            ? this.slotFloor.next : 0;
        return Math.max(nextFormationSlot(displayWorld, player), floor);
    }

    /**
     * Files a carry event's escort on a roster, DEDUPED BY UUID: the
     * bridge's rollback dedup (settle-tick stamps) keeps a correction
     * from re-forwarding these, but a duplicate here would silently CLONE
     * an escort at the next transition — cheap insurance at the seam that
     * turns events into roster rows (deep audit follow-up, 2026-08-29).
     * The newest handover wins: the sim serialized the entity at the
     * moment it left the world.
     */
    pushCarried(rows: CarriedEscort[],
        data: { player: string, uuid: string, entity: Entity }): void {
        const row = { player: data.player, uuid: data.uuid, entity: data.entity };
        // Landed or jumped out in the very frame that put it in: the
        // display never showed it, and the roster has it from here on.
        this.letGoOfGoingIn(held => held.uuid === data.uuid);
        const existing = rows.findIndex(r => r.uuid === data.uuid);
        if (existing >= 0) {
            rows[existing] = row;
            return;
        }
        rows.push(row);
    }

    /**
     * Takes the landed roster for `player`, dropping other peers' entries
     * (this client would never respawn them). No restock: the callers
     * that are a lift-off use `takeLandedEscortsRestocked`.
     */
    takeLandedEscorts(player: string): CarriedEscort[] {
        const taken = takeCarriedEscorts(this.landed, player);
        this.landed.length = 0;
        return taken;
    }

    /**
     * Takes the landed roster for `player` and hands it back refuelled
     * and rearmed: an escort that put down with its player leaves the pad
     * with full fuel and full magazines, free of charge (escort_restock.ts
     * explains why that differs from the player's own PAID refuel).
     *
     * ONLY THE LIFT-OFF PATHS USE THIS. The service is for escorts that
     * actually spent time at a port: the spaceport launch, the gate
     * lift-off that puts the player back in the system it docked from,
     * and the late flush that catches an escort which landed just after
     * one of those. The jump roster never gets it, and neither does a
     * transit's drain of the landed roster — a hypergate or wormhole
     * transit taken while docked AT the gate carries the landed escorts
     * through to another system, and passing through a gate is not a
     * port visit (takeEscortsForTransition).
     */
    async takeLandedEscortsRestocked(player: string,
        gameData: SimulationGameData,
        /** A lift-off's hold: the batch is on it from the moment it
         * leaves the roster, restock included (see `holds`). */
        hold?: LaunchHold): Promise<CarriedEscort[]> {
        const taken = this.takeLandedEscorts(player);
        hold?.escorts.push(...taken);
        try {
            await restockCarriedEscorts(taken, {
                getOutfit: id => gameData.data.Outfit.get(id),
                getWeapon: id => gameData.data.Weapon.get(id),
                getShip: id => gameData.data.Ship.get(id),
            });
        } catch (e) {
            // The roster was emptied before the (network-bound) restock;
            // a failure there must not take the batch with it (issue #31).
            this.landed.push(...taken);
            if (hold) {
                hold.escorts = hold.escorts.filter(row => !taken.includes(row));
            }
            throw e;
        }
        return taken;
    }

    /**
     * Every escort belonging to `player` that this client can still
     * account for, as the save wants them: the ones live in the system
     * (in flight), the landed roster held while docked, any batch riding
     * a jump, and the lost roster (an escort that vanished without dying
     * is still the player's, and comes back at the next system entry —
     * of this session or the next). The rosters are disjoint in practice
     * but unioned by uuid anyway, because the landing window overlaps
     * them — an escort still flying to the planet is in the world while
     * its already-landed wingmates are on the roster.
     *
     * ESCORTS IN OTHER SYSTEMS ARE NOT HERE, by construction: this reads
     * the active system and the client's own rosters, and a ship left
     * behind by the zero-energy jump exclusion is in neither.
     */
    escortsToSave(player: string, displayWorld: World | undefined):
        EscortToSave[] {
        // A lift-off attempt's hold last: a row it still lists that is
        // back on a roster, or in the world by now, is the same ship and
        // is written once (collectEscortsToSave unions by identity).
        return collectEscortsToSave(player, displayWorld?.entities ?? [],
            [...this.rosters, ...[...this.holds].map(hold => hold.escorts)]);
    }

    /**
     * The same-system convergence invariant, live (the `novaEscortAudit`
     * lever). Called with no `expected` it is a REPORT — where the local
     * player's escorts are right now; with a list of uuids it is a CHECK
     * and `stranded` must be empty. A headless harness that knows what it
     * spawned is the caller that can supply real ground truth.
     */
    audit(displayWorld: World, expected?: string[]) {
        const playerUuid = localPlayerShipUuid(displayWorld);
        if (!playerUuid) {
            return null;
        }
        const inWorld: string[] = [];
        for (const [entityUuid, entity] of displayWorld.entities) {
            if (entity.components.get(PlayerEscortComponent)?.player
                === playerUuid) {
                inWorld.push(entityUuid);
            }
        }
        const known = expected ?? [...inWorld, ...this.rosters.flatMap(
            roster => roster.filter(({ player }) => player === playerUuid)
                .map(({ uuid }) => uuid))];
        return escortsAccountedFor(playerUuid, known, inWorld, this.rosters);
    }

    /** What the client is holding, by uuid (the `novaEscortRosters` lever). */
    summary() {
        const strip = ({ player, uuid }: CarriedEscort) => ({ player, uuid });
        return {
            landed: this.landed.map(strip),
            jumping: this.jumping.map(strip),
            lost: this.lost.map(strip),
            lostFighters: this.lostFighters.map(row => ({ ...row })),
        };
    }

    /** The session is over: nothing held carries into the next one. */
    reset(): void {
        this.landed.length = 0;
        this.jumping.length = 0;
        this.lost.length = 0;
        this.lostFighters.length = 0;
        this.holds.clear();
        this.goingIn.clear();
        this.recentDeaths.clear();
        this.restoredSave = undefined;
        this.slotFloor = undefined;
        this.abandonedFighters = 0;
    }
}

/** How many death uuids the ledger remembers (see FleetLedger.noteDeath). */
const RECENT_DEATHS = 256;

/**
 * Whether `entities` holds an entity other than `except` that is a copy of
 * the same escort (`identity`: an escortCopyKey, player_escort.ts ESCORT
 * IDENTITY). Player ships are not escorts, whatever they still wear.
 */
function liveCopyOf(identity: string, entities: ReadonlyMap<string, Entity>,
    except: string): boolean {
    for (const [uuid, entity] of entities) {
        if (uuid !== except && !entity.components.has(ControlledByComponent)
            && escortCopyKey(entity) === identity) {
            return true;
        }
    }
    return false;
}

/** The local player's ship uuid in a display world, if it is in flight. */
export function localPlayerShipUuid(displayWorld: World): string | undefined {
    for (const [uuid, entity] of displayWorld.entities) {
        if (entity.components.has(PlayerShipSelector)) {
            return uuid;
        }
    }
    return undefined;
}

/** The local player's ship entity in a display world, if in flight. */
export function getPlayerShipEntity(displayWorld: World): Entity | undefined {
    for (const entity of displayWorld.entities.values()) {
        if (entity.components.has(PlayerShipSelector)) {
            return entity;
        }
    }
    return undefined;
}

/**
 * The first free formation slot on `leaderUuid` in the display world
 * (used to continue slot numbering across spawn batches).
 */
export function nextFormationSlot(displayWorld: World, leaderUuid: string):
    number {
    let slot = 0;
    for (const entity of displayWorld.entities.values()) {
        const formation = entity.components.get(FormationComponent);
        if (formation?.leader === leaderUuid) {
            slot = Math.max(slot, formation.slot + 1);
        }
    }
    return slot;
}

/**
 * The followers holding a station in `leaderUuid`'s formation in the
 * display world (landed_escorts.ts formationMemberOf): what an insertion
 * beside them shares its formation with (npc_formation.ts formationPlan).
 * `getShip` looks up a hull whose ShipDataComponent is not there
 * (fleet_insertion.ts resolveFrameWidths).
 */
export async function liveFormationMembers(displayWorld: World,
    leaderUuid: string, getShip?: (id: string) => Promise<ShipData>):
    Promise<FormationMember[]> {
    const followers = [...displayWorld.entities.values()].filter(entity =>
        entity.components.get(FormationComponent)?.leader === leaderUuid);
    const frameWidthOf = getShip
        ? await resolveFrameWidths(followers, getShip) : undefined;
    const members: FormationMember[] = [];
    for (const entity of followers) {
        const member = formationMemberOf(entity, leaderUuid, frameWidthOf);
        if (member) {
            members.push(member);
        }
    }
    return members;
}

/** The dependencies the insertion helpers below need. */
export interface FleetContext {
    readonly fleet: FleetLedger;
    readonly gameData: SimulationGameData;
    /** This client's peer uuid, once the socket has one. */
    ownerUuid(): string | undefined;
}

/**
 * The bar-hire spawn on its own, for the `novaSpawnEscorts` test lever:
 * the lift-off paths spawn their hires inside the one fleet-insertion
 * sequence (client/fleet_insertion.ts), and this is the same builder
 * without the player insertion in front of it.
 */
export async function spawnHiredEscorts(ctx: FleetContext,
    bridge: AsyncSimulationBridgeClient, displayWorld: World,
    leaderUuid: string, leader: Entity, shipIds: string[]): Promise<void> {
    let slot = ctx.fleet.nextClientSlot(displayWorld, leaderUuid);
    ctx.fleet.noteSlotsUsed(leaderUuid, slot + shipIds.length);
    const built: Entity[] = [];
    const hireWidths = new Map<Entity, number>();
    for (const shipId of shipIds) {
        let escort: Entity | undefined;
        let shipData: ShipData;
        try {
            shipData = await ctx.gameData.data.Ship.get(shipId);
            escort = buildHiredEscort(shipData, leaderUuid, leader, slot,
                ctx.ownerUuid());
        } catch (e) {
            console.warn(`Failed to build hired escort ${shipId}:`, e);
            continue;
        }
        if (!escort) {
            console.warn('Hired escorts skipped: leader has no movement '
                + 'state');
            break;
        }
        built.push(escort);
        hireWidths.set(escort, shipData.spriteFrameWidth);
        slot++;
    }
    // On the stations of the formation they join (formationPlan).
    const getShip = (id: string) => ctx.gameData.data.Ship.get(id);
    const frameWidthOf = await resolveFrameWidths([leader], getShip,
        hireWidths);
    placeOnFormationStations(built, leader, [
        ...await liveFormationMembers(displayWorld, leaderUuid, getShip),
        ...built.flatMap(escort => {
            const member = formationMemberOf(escort, leaderUuid,
                frameWidthOf);
            return member ? [member] : [];
        })], frameWidthOf(leader));
    for (const escort of built) {
        const uuid = v4();
        try {
            await bridge.addEntity(uuid, escort);
        } catch (e) {
            // Same policy as the lift-off's insertion (fleet_insertion.ts,
            // ruling #148): a built hire that could not go in is the
            // player's already, and the standing flush retries it.
            console.warn('Failed to insert a hired escort; it will be '
                + 'retried:', e);
            ctx.fleet.jumping.push({ player: leaderUuid, uuid, entity: escort });
        }
    }
}

/**
 * Re-inserts escorts the simulation handed over (landed with the player,
 * or departed with them into hyperspace) at formation stations on their
 * leader, and RETURNS THE ONES THAT COULD NOT BE INSERTED (`failed`) so
 * the caller can put them back on a roster (client/fleet_insertion.ts
 * has the whole policy; issue #31). The standing flushes retry them on
 * a later frame.
 */
async function insertCarriedEscorts(ctx: FleetContext,
    bridge: AsyncSimulationBridgeClient, displayWorld: World,
    leaderUuid: string, leader: Entity, escorts: CarriedEscort[],
    hold: LaunchHold, emergence?: GateEmergence):
    Promise<FleetInsertionResult> {
    const base = ctx.fleet.nextClientSlot(displayWorld, leaderUuid);
    ctx.fleet.noteSlotsUsed(leaderUuid, base + escorts.length);
    const getShip = (id: string) => ctx.gameData.data.Ship.get(id);
    return insertEscortBatch(bridge, leaderUuid, leader, escorts, base, v4,
        ctx.ownerUuid(), emergence,
        await liveFormationMembers(displayWorld, leaderUuid, getShip),
        await resolveFrameWidths(
            [leader, ...escorts.map(({ entity }) => entity)], getShip),
        placed => ctx.fleet.rekeyHold(hold, placed));
}

/**
 * Where a batch held for a gate arrival comes out: the centre of the gate
 * its rows name (CarriedEscort.emergeAtGate), found among this world's
 * stellars, facing the way the player came out of it (GateArrivalSystem
 * turned the player to the emergence direction). Undefined when no row was
 * held for a gate, or the gate is not in this world (a row retried after
 * the player moved on): those rows take formation stations as usual.
 */
export function gateEmergenceFor(world: World, leader: Entity,
    escorts: readonly CarriedEscort[]): GateEmergence | undefined {
    const gate = escorts.find(escort => escort.emergeAtGate !== undefined)
        ?.emergeAtGate;
    const rotation = leader.components.get(MovementStateComponent)?.rotation;
    if (gate === undefined || !rotation) {
        return undefined;
    }
    for (const entity of world.entities.values()) {
        if (entity.components.get(PlanetComponent)?.id !== gate) {
            continue;
        }
        const position = entity.components.get(MovementStateComponent)
            ?.position;
        return position
            ? { gate, position: Position.fromVectorLike(position),
                rotation: Angle.fromAngleLike(rotation) }
            : undefined;
    }
    return undefined;
}

/** The part of the simulation bridge the refund needs. */
export interface RefundBridge {
    refundFighter(refund: FighterRefund): Promise<void>;
}

/**
 * THE REFUND OF THE LOST FIGHTERS (issue #258; FleetLedger.lostFighters
 * explains the ruling). Runs right after an escort batch has gone (back)
 * into the world beside `player` — a system entry, a lift-off, or a
 * standing flush — with `reinserted` mapping each carried escort's
 * roster uuid to the uuid it was inserted under. Every fighter owed to
 * `player` whose carrier can be found gets one `refundFighter` record:
 *
 *   the player's own ship        the player was just inserted under
 *                                `player`, the uuid it has kept all
 *                                session;
 *   a carrier in this batch      under its fresh uuid (`reinserted`);
 *   a carrier still in flight    a hired carrier that never left the
 *                                world (a same-system lift-off), under
 *                                the uuid it still has — and still the
 *                                player's, by its ownership marker;
 *   a carrier on a roster        not back yet (held for a gate
 *                                arrival, landed late, itself lost): the
 *                                row WAITS for the insertion that
 *                                brings it back;
 *   anything else                the carrier is gone for good —
 *                                destroyed, released, sold — and the
 *                                round is dropped silently.
 *
 * A record the bridge refuses (a closing bridge mid-transition) keeps
 * its row, re-keyed to the carrier it resolved, for the next attempt.
 * Other peers' rows are dropped by the take.
 */
export async function refundLostFighters(ctx: FleetContext,
    bridge: RefundBridge, displayWorld: World | undefined, player: string,
    reinserted: ReadonlyMap<string, string>): Promise<void> {
    const { fleet } = ctx;
    for (const row of fleet.takeLostFighters(player)) {
        const inFlight = displayWorld?.entities.get(row.carrier)?.components
            .get(PlayerEscortComponent)?.player === player;
        const carrier = row.carrier === player ? player
            : reinserted.get(row.carrier) ?? (inFlight ? row.carrier : undefined);
        if (carrier === undefined) {
            if (fleet.rosters.some(roster =>
                roster.some(escort => escort.uuid === row.carrier))) {
                fleet.lostFighters.push(row);
            }
            continue;
        }
        try {
            await bridge.refundFighter({ carrier, bayWeaponId: row.bayWeaponId });
        } catch (e) {
            console.warn(`Failed to refund lost fighter ${row.uuid}; it will `
                + 'be retried:', e);
            fleet.lostFighters.push({ ...row, carrier });
        }
    }
}

/**
 * One standing flush: takes a batch off `roster` (`take`, which also puts it
 * on the hold it is given), puts it in beside `leader`, and hands back to
 * the roster whatever could not go in, for the next frame to retry. The
 * hold is what a save finds the batch by from the moment it is off the
 * roster until the display shows it. Undefined when there was nothing.
 */
async function flushBatch(ctx: FleetContext,
    bridge: AsyncSimulationBridgeClient, displayWorld: World,
    playerUuid: string, leader: Entity, roster: CarriedEscort[],
    take: (hold: LaunchHold) => Promise<CarriedEscort[]>,
    emergenceOf?: (batch: readonly CarriedEscort[]) =>
        GateEmergence | undefined):
    Promise<FleetInsertionResult | undefined> {
    const { fleet } = ctx;
    const hold = fleet.holdForLaunch(playerUuid, []);
    let mine: CarriedEscort[] = [];
    let inserted: FleetInsertionResult;
    try {
        mine = await take(hold);
        if (mine.length === 0) {
            fleet.releaseHold(hold);
            return undefined;
        }
        inserted = await insertCarriedEscorts(ctx, bridge, displayWorld,
            playerUuid, leader, mine, hold, emergenceOf?.(mine));
    } catch (e) {
        // Nothing has gone in (each escort's own insertion is caught), and
        // a `take` that rejected has put its batch back itself.
        roster.push(...mine);
        fleet.releaseHold(hold);
        throw e;
    }
    roster.push(...inserted.failed);
    const failed = new Set(inserted.failed.map(row => row.uuid));
    hold.escorts = hold.escorts.filter(row => !failed.has(row.uuid));
    fleet.releaseHoldWhenShown(hold);
    return inserted;
}

/**
 * Re-inserts any landed escorts that arrived AFTER the launch already
 * consumed the roster. An escort can slip into the landing window in the
 * very simulation step that applies the player's relaunch record, and it
 * must not be stranded out of the world (ownership is never lost by
 * landing and departing). Also drops other peers' entries, which this
 * client never respawns.
 */
export async function flushLandedEscorts(ctx: FleetContext,
    bridge: AsyncSimulationBridgeClient, displayWorld: World): Promise<void> {
    const playerUuid = localPlayerShipUuid(displayWorld);
    if (!playerUuid) {
        return; // Not in flight yet; keep holding the roster.
    }
    const leader = displayWorld.entities.get(playerUuid);
    if (!leader) {
        return; // Keep the roster rather than dropping it on the floor.
    }
    const inserted = await flushBatch(ctx, bridge, displayWorld, playerUuid,
        leader, ctx.fleet.landed, async hold =>
            await ctx.fleet.takeLandedEscortsRestocked(playerUuid,
                ctx.gameData, hold));
    if (!inserted) {
        return;
    }
    // A lost fighter whose carrier landed late is owed its round now
    // that the carrier is back (issue #258).
    await refundLostFighters(ctx, bridge, displayWorld, playerUuid,
        inserted.reinserted);
}

/**
 * Puts down a batch held on the jump roster (a gate arrival, a failed
 * insertion) once the player has settled: in flight, placed at its gate,
 * with no jump in progress (carriedBatchSettled).
 *
 * Runs every frame the player is in flight and not docked, so it is also
 * the recovery path for a batch that somehow outlived its arrival. While the player is between simulations there is no display
 * entity to ask, so the batch is simply kept: dropping it is the one
 * thing that must never happen.
 */
export async function flushCarriedJumpEscorts(ctx: FleetContext,
    bridge: AsyncSimulationBridgeClient, displayWorld: World): Promise<void> {
    const playerUuid = localPlayerShipUuid(displayWorld);
    if (!playerUuid) {
        return; // Mid-transition; keep holding the batch.
    }
    const leader = displayWorld.entities.get(playerUuid);
    if (!leader || !carriedBatchSettled(leader)) {
        // Still chaining, still being placed at the arrival gate, or
        // nothing to read: hold.
        return;
    }
    const inserted = await flushBatch(ctx, bridge, displayWorld, playerUuid,
        leader, ctx.fleet.jumping, async hold => {
            const mine = takeCarriedEscorts(ctx.fleet.jumping, playerUuid);
            ctx.fleet.jumping.length = 0;
            hold.escorts.push(...mine);
            return mine;
        },
        // A batch held for a gate arrival comes out of the gate (wave 59).
        mine => gateEmergenceFor(displayWorld, leader, mine));
    if (!inserted) {
        return;
    }
    // A lost fighter whose carrier rode this batch (held through a
    // gate arrival, or retried after a failed insertion) is owed its
    // round now that the carrier is back (issue #258).
    await refundLostFighters(ctx, bridge, displayWorld, playerUuid,
        inserted.reinserted);
}

/**
 * The queue of auto-aborted missions' ships (PendingAutoAbortShipsComponent)
 * that the last {@link prepareMissionShips} took off each player entity.
 */
const takenAutoAbortShips = new WeakMap<Entity, PendingAutoAbortShip[]>();

/**
 * The auto-aborted missions' queued ships the last {@link prepareMissionShips}
 * took off `playerEntity` (empty when it took none): what a lift-off's hold
 * keeps for the save while the attempt runs (issue #468).
 */
export function autoAbortShipsTakenFrom(playerEntity: Entity):
    PendingAutoAbortShip[] {
    return takenAutoAbortShips.get(playerEntity) ?? [];
}

/**
 * Puts back the auto-aborted missions' queued ships that
 * {@link prepareMissionShips} took off `playerEntity`, for a caller whose
 * insertion then FAILED (a lift-off that rejected, issue #341; a system
 * entry that failed with its world, issue #340). The ships built from the
 * queue never reached a world that lasted, and the queue is spawned once:
 * without this the retry found it empty and the ships never appeared. The
 * OnAborts already ran and are not run again (their `onAbortPending` is
 * off the batches kept here). A no-op when nothing was taken, or when the
 * entity has a queue again.
 */
export function restoreAutoAbortShips(playerEntity: Entity): void {
    const taken = takenAutoAbortShips.get(playerEntity);
    takenAutoAbortShips.delete(playerEntity);
    if (taken && !playerEntity.components.has(PendingAutoAbortShipsComponent)) {
        playerEntity.components.set(PendingAutoAbortShipsComponent, taken);
    }
}

/**
 * Mission special/aux ships entering with the player — the owning
 * client's half of the multiplayer design in mission_ship_plugin.ts.
 * Must run BEFORE the player entity is encoded into its own insertion
 * record: it reconciles the mission-ship rosters on the entity (so the
 * reconciled state rides that record) and builds the ships whose spawn
 * system matches. The fleet insertion then pushes them through the same
 * input-record addEntity path as hired escorts, after the owner is in
 * (the goal systems track ships against their owner's mission state).
 *
 * `world` is the world the player is entering, when it is one that can
 * ALREADY HOLD this mission's ships: a LIFT-OFF puts the player back
 * into the very system they landed in, whose previous batch is swept by
 * the owner-absence cleanup but need not have been swept yet. Only the
 * shortfall is then built, so a batch is never doubled (see
 * liveMissionShips). A jump or a gate transit passes nothing: that
 * destination world is built from scratch and holds none of them.
 */
export async function prepareMissionShips(gameData: SimulationGameData,
    playerEntity: Entity, playerUuid: string, systemId: string,
    firstSlot: number, world?: World,
    /** A hyperspace or gate arrival: a following mission escort comes in
     * with the player (mission_ship_spawn.ts's MissionShipArrival). */
    arrival?: MissionShipArrival,
    /** The entry starts a new visit to the system (buildMissionShipSpawns'
     * `newVisit`); defaults to "not a lift-off". */
    newVisit?: boolean): Promise<Entity[]> {
    try {
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        // The OnAbort of a mission that auto-aborted at a docked accept
        // runs now, as its ships are created (reference #320 item 3). Its
        // own failure must not cost the ships.
        try {
            await runLiftoffAutoAborts(playerEntity, gameData, universe);
        } catch (e) {
            console.warn('Failed to run lift-off auto-aborts:', e);
        }
        // The queue as the spawn below is about to take it (its OnAborts
        // run), for a caller whose insertion then fails
        // (restoreAutoAbortShips).
        const queued = playerEntity.components.get(
            PendingAutoAbortShipsComponent);
        if (queued && queued.length > 0) {
            takenAutoAbortShips.set(playerEntity, queued);
        } else {
            takenAutoAbortShips.delete(playerEntity);
        }
        return await buildMissionShipSpawns(playerEntity, playerUuid,
            systemId, gameData, universe, firstSlot, Math.random,
            world ? liveMissionShips(world.entities, playerUuid) : undefined,
            arrival, newVisit ?? world === undefined);
    } catch (e) {
        console.warn('Failed to prepare mission ships:', e);
        return [];
    }
}
