import { ShipData } from 'novadatainterface/ship_data';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    MissionEvent, MissionWorkingState,
} from '../nova_plugin/missions/index.js';
import {
    ActiveRanksComponent, ControlBitsComponent, ShipChangeMode,
} from '../nova_plugin/ncb/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { dailyTribute } from '../nova_plugin/encounters/index.js';
import {
    CreditsComponent, DominatedComponent, MissionsComponent, setShipPaint,
    ShipPaint,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import { JumpRoute, JumpRouteComponent } from '../nova_plugin/travel/index.js';
import { commitVenueCredits, creditBalance } from './credit_commit.js';
import {
    EscortDealEntry, EscortDealSettlement, settleEscortDeals,
} from './escort_deals.js';
import { EscortWageSettlement, settleEscortWages } from './escort_wages.js';
import {
    collectFleetHolds, collectPendingHireHolds, commitFleetHolds,
    FleetEscortEntry, FleetHold,
} from './fleet_cargo.js';
import {
    advanceEntityDate, drainPendingMissionNotices, MissionSession,
    processLandingOn, replaceMap, replaceSet,
} from './mission_session.js';
import {
    isMissionEnding, LandingOffers, noteActiveMissions, noteMissionsEnded,
    OfferRolls, offerRollsForSystem, rollLandingOffers, visitOfferSets,
} from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';
import {
    commitPendingEscorts, PendingHire, pendingHires,
} from './pending_escorts.js';
import { buildChangedShip } from './shipyard_rules.js';
import { warmChangeShipTargets } from './change_ship_targets.js';
import {
    cloneDeparture, LandedDeparture,
} from './landed_departure.js';
import {
    cloneSetStringRequests, SetStringRequests, StringPick,
} from './set_string_requests.js';
import type { CronDisplayOperators } from '../nova_plugin/missions/index.js';

/**
 * ============================================================================
 * THE LANDED TRANSACTION: one working copy per landing, committed at lift-off
 * ============================================================================
 *
 * While the player is landed their ship entity is OUT OF THE WORLD, held by
 * the client until the lift-off encodes it into an `addEntity` record
 * (client/docking.ts). Everything the spaceport does is an edit to that one
 * held entity — and it used to be done through FIVE separate working copies.
 * The outfitter, the bar, the mission BBS, the trade center and the landing
 * popups each built a MissionSession (or a TradeWorkingState) of their own
 * when they opened, edited it, and wrote it back at Done; the shipyard read
 * and charged the live entity; the client's frame loop and the refuel
 * button wrote the live entity behind all of them. Every review-round money
 * bug of the last year lived on a seam between two of those copies: a
 * sale erased by an absolute write-back, an upgrade gated on the wrong
 * balance, goods committed onto an escort a sale had already spliced off
 * the roster, a hire counted twice, a hull swap that left a copy pointed at
 * the ship just traded away.
 *
 * This module replaces them with ONE transaction per landing:
 *
 *   LandedTransaction.open(entity, ...)     built when the player docks
 *      .session       the landing's single MissionSession — its `state`
 *                     (missions, cargo, credits, bits, ranks, records) and
 *                     `outfits` ARE the working copy; every venue reads and
 *                     writes these same objects
 *      .hired         the pilots hired at the bar this landing
 *      .holds         the escort holds the trade center has checked out
 *      .ship          the hull, swappable (a shipyard purchase, an Hxxx)
 *      .changeShip()  the Cxxx/Exxx/Hxxx hook of every set string the
 *                     session runs, whichever venue runs it
 *      .savepoint()   what a venue opens as it starts and releases at Done
 *      .commit()      the lift-off: the working copy lands on the hull, the
 *                     hires on PendingEscortsComponent, the holds on the
 *                     roster entities — once
 *
 * A venue is a VIEW: the outfitter's `credits` is `transaction.credits`,
 * the trade center's `state` is `transaction.state`, the bar's session is
 * `transaction.session`. Walk out of the trade center with a full hold and
 * into the BBS, and the mission's cargo check reads the very Map the
 * exchange filled; hire at the bar and gamble, and both come off the one
 * balance; buy an outfit and trade the hull in, and the shipyard values the
 * outfit you just bought. There is no second copy for the seams to open
 * between.
 *
 * ---------------------------------------------------------------------------
 * WHEN THE ENTITY IS WRITTEN: savepoints and the flush
 * ---------------------------------------------------------------------------
 *
 * The entity is NOT written as the player shops. A venue opens a SAVEPOINT
 * as it starts (`savepoint()`), and its Done RELEASES it. Releasing the
 * outermost savepoint FLUSHES the working copy onto the entity; releasing
 * a nested one only pops it (its edits become the enclosing savepoint's).
 * ROLLING BACK a savepoint restores the working copy to what it was when
 * that savepoint was opened — every edit made since, by that venue or by
 * anything nested inside it, is undone, IN PLACE, so every view keeps its
 * objects — and pops it and everything above it. Nothing reaches the
 * entity on a rollback: the entity holds the last flush, and a savepoint
 * is always opened at or after one.
 *
 * So "Cancel in a venue reverts only that venue's edits" is `rollback(the
 * venue's savepoint)`, and "a venue's Done commits its edits into the
 * landing" is `release(it)`. A throw out of a venue's show() rolls its
 * savepoint back (the trade center's hold lease goes with it — see below).
 * The fleet-hold lease, the hull, the hires and the ledger are all part of
 * what a savepoint captures.
 *
 * The flush is IDEMPOTENT and DELTA-BASED for credits (credit_commit.ts):
 * what lands on the entity is (what it holds now) + (working - the balance
 * it held at the last sync). That is what keeps a writer this transaction
 * does not own — a spec that pokes the live component — from being
 * erased. Writers that DO go through the transaction (applyExternalCredits:
 * the escort-deal settlement at lift-off, the refuel button) move the
 * working balance, the live component and the sync point together, so
 * the delta stays what the venue spent and the readout, the affordability
 * gates and the balance that lifts off all agree.
 *
 * ---------------------------------------------------------------------------
 * THE ESCORT DEALS SETTLE AT LIFT-OFF, through the transaction
 * ---------------------------------------------------------------------------
 *
 * The upgrades and sales the player queued over the comm channel settle as
 * they LEAVE (escort_deals.ts has the rules and the ruling): the spaceport
 * runs {@link settleEscortDeals} over the client's landed roster before it
 * commits, gated on the working balance and paid into the one ledger, then
 * shows the player the report and only then calls {@link commit}. The
 * money therefore lifts off on the hull commit() hands back, whichever
 * hull that is by then (a shipyard trade re-seeds the working copy from
 * the new one).
 *
 * ---------------------------------------------------------------------------
 * THE FLEET-HOLD LEASE is a property of the visit
 * ---------------------------------------------------------------------------
 *
 * The trade center checks out working copies of the landed escorts' holds
 * (fleet_cargo.ts); an escort sale settling while a hold is open would
 * splice the escort off the roster under the exchange. `leaseFleetHolds`
 * records the holds on the transaction, `holdOpen(uuid)` is what the
 * settlement asks, and the lease lives exactly as long as the savepoint
 * that opened it: released (holds committed onto the escort entities, then
 * the lease closed) with it, discarded with its rollback. There is no
 * module-level registry to leak. At Leave every visit has released, so
 * the lift-off settlement finds no hold open; the freeze stays as the
 * invariant that makes the settlement safe to call at any point.
 *
 * ---------------------------------------------------------------------------
 * EVERY DOCKED READER reads the working copy, through {@link playerComponent}
 * ---------------------------------------------------------------------------
 *
 * Because the hull is only written at a flush, the hull is STALE for as
 * long as a savepoint is open: inside the BBS, after an accept, it still
 * holds the bits, records, missions, credits and cargo of before the BBS
 * opened. Anything that reads the player's data while docked — the
 * starmap (NCB visibility, the Legal Status line, the orange marks), the
 * status bar's credits and cargo, the spaceport's own map key — therefore
 * asks {@link playerComponent} (or `DockedShip.component`, which forwards
 * here while a landing is open), never the hull: it answers with the
 * working copy for every component the transaction owns, and with the
 * hull for the rest. That is what makes a mission accepted in this visit
 * count AT ONCE — a mutually exclusive second offer stops being offered,
 * the map shows the system the OnAccept bit revealed, the status bar
 * shows the payout — without moving when anything settles: the hull is
 * still written at the flushes alone.
 *
 * The player's JUMP ROUTE rides along the same way (#323). While docked
 * the ship is in no world, so a course plotted on the docked map had
 * nowhere to go: the sim's setJumpRoute input found no ship and was
 * dropped. The map now edits the route this accessor hands it, and every
 * flush (so the lift-off commit too) writes it onto the hull, whose
 * insertion record carries it into the simulation. It is the player's
 * plan rather than a venue's edit, so no savepoint captures it.
 *
 * ---------------------------------------------------------------------------
 * WHAT DOES NOT CHANGE
 * ---------------------------------------------------------------------------
 *
 *  - THE MULTIPLAYER BOUNDARY. `commit()` returns the hull; the client
 *    encodes it into the lift-off's insertion record and the hires and
 *    escorts into theirs, exactly as before. Nothing here runs in the
 *    simulation and nothing here reads a clock or a PRNG of its own.
 *  - THE SHIPYARD prices and charges from the live entity at the click, as
 *    it always did: at the shipyard the entity IS the flushed working
 *    copy (every other venue released before it opened), and the purchase
 *    hands back a new hull that `adoptPurchasedShip` re-seeds the working
 *    copy from.
 *  - THE PER-VENUE SPECS. A venue shown without a landing (every headless
 *    spec) opens a transaction of its own and releases it at Done, which is
 *    the one-flush-at-Done those specs pin.
 */

/**
 * A venue's handle on its own edits. Opaque: only `label` is for reading.
 * Its snapshot is the transaction's business.
 */
export interface Savepoint {
    readonly label: string;
}

/** What a savepoint captures — enough to put the working copy back. */
interface Snapshot {
    ship: Entity;
    shipId: string;
    credits: number;
    /** The external credit total at the time (see externalCredits). */
    externalCredits: number;
    cargo: Map<string, number>;
    missions: MissionWorkingState['missions'];
    bits: Set<number>;
    ranks?: Set<string>;
    records?: Map<string, number>;
    autoAbortShips?: NonNullable<MissionWorkingState['autoAbortShips']>;
    dateAdvance: number;
    events: number;
    cargoCapacity: number;
    outfits: Map<string, number>;
    hired: string[];
    /** The Qxxx / Mxxx / Nxxx requests at the time. */
    departure: LandedDeparture;
    /** The Txxx requests at the time. */
    requests: SetStringRequests;
    /** The paint bought this landing at the time (see paintJob). */
    paintJob?: { paint: ShipPaint | undefined };
    /** The leased holds' working cargo at the time, by hold. */
    holds: { hold: FleetHold, cargo: Map<string, number> }[];
}

class SavepointRecord implements Savepoint {
    constructor(readonly label: string, readonly snapshot: Snapshot) { }
}

/** A deep copy of a plain-data value (an ActiveMission, a spawn batch). */
function clone<T>(value: T): T {
    return structuredClone(value);
}

export class LandedTransaction {
    /** The landing's one session; its state and outfits are the working copy. */
    readonly session: MissionSession;
    /** Ship ids of the pilots hired at the bar this landing (pending_escorts.ts). */
    readonly hired: string[] = [];
    /**
     * The mission events the landing itself raised (completions, failures,
     * cargo transfers) — what the spaceport shows as popups. Filled by
     * {@link processLanding}; empty for a transaction opened over a
     * standalone venue.
     */
    landingEvents: MissionEvent[] = [];
    /**
     * The system visit's AvailRandom rolls (mission_offers.ts OfferRolls),
     * fixed at the touch-down: every location of this landing reads the
     * same visit, even if an accept's bits switch which copy of a stacked
     * system the stellar is in.
     */
    readonly offerRolls: OfferRolls;
    /**
     * This stellar's mission offers for the SYSTEM VISIT, frozen per
     * location (mission_offers.ts visitOfferSets / landingOffers, #324):
     * rolled at the stellar's first touch-down in the visit
     * ({@link rollOfferSets}), shared by every later landing on it until
     * the next system entry. Deliberately outside the savepoints'
     * snapshots — it belongs to the visit, not to a venue visit, so a
     * rollback does not unroll it — and untouched by a hull swap
     * (changeShip / adoptPurchasedShip). Player-local UI state held by the
     * client module, never in the sim or the save: a game load is a system
     * entry, and rolls afresh.
     */
    readonly offerSets: LandingOffers;

    private hull: Entity;
    /** The entity balance at the last sync (credit_commit.ts's baseline). */
    private creditsBaseline: number;
    /**
     * Every credit that moved through applyExternalCredits, summed: what a
     * rollback must NOT undo (see restore).
     */
    private externalCredits = 0;
    /** How many of the session's events the last flush returned. */
    private eventsFlushed = 0;
    private savepoints: SavepointRecord[] = [];
    private leasedHolds: FleetHold[] = [];
    /** The savepoint the lease was opened under; undefined = no lease. */
    private leaseOwner?: SavepointRecord;
    private swapListeners: ((ship: Entity) => void)[] = [];
    private shipChangeListeners: ((ship: Entity) => void)[] = [];
    private creditListeners: (() => void)[] = [];
    /**
     * Every shïp global id in the game data: the lookup the change-ship
     * operators resolve their bare number through, stock-first (see
     * {@link changeShip}). Loaded as the transaction opens.
     */
    private shipIds = new Set<string>();
    private closed = false;
    /**
     * The player's jump route while docked: what the docked map edits
     * and every flush writes onto the hull (see the module comment).
     * Seeded from the hull as it touched down.
     */
    private readonly jumpRoute: JumpRoute;
    /**
     * The last paint bought this landing (oütf ModType 43; player/
     * ship_paint.ts), to go on the hull at the flush: undefined while none
     * was, and a `paint` of undefined for one that takes the paint off.
     */
    private paintJob?: { paint: ShipPaint | undefined };

    private constructor(session: MissionSession,
        readonly gameData: SimulationGameDataInterface,
        readonly universe: MissionUniverse,
        readonly planetId: string) {
        this.session = session;
        this.offerRolls = offerRollsForSystem(
            universe.systemIdOfPlanet(planetId, session.state.bits));
        this.offerSets = visitOfferSets(this.offerRolls, planetId);
        this.hull = session.target;
        this.creditsBaseline = creditBalance(this.hull);
        this.jumpRoute = {
            route: [...this.hull.components.get(JumpRouteComponent)?.route
                ?? []],
        };
    }

    /**
     * Opens a transaction over `entity` as it stands: the working copy is
     * seeded from it and nothing is written. The spaceport's landing then
     * runs {@link processLanding}; a standalone venue does not.
     */
    static async open(entity: Entity, gameData: SimulationGameDataInterface,
        universe: MissionUniverse, planetId: string):
        Promise<LandedTransaction> {
        const session = await MissionSession.create(entity, gameData,
            universe, planetId);
        const transaction =
            new LandedTransaction(session, gameData, universe, planetId);
        await transaction.wireShipChanges();
        transaction.wireDeparture();
        return transaction;
    }

    /**
     * Wires the `Qxxx` (leave the stellar) and `Mxxx` / `Nxxx` (move to a
     * system) operators of every set string the landing's session runs to
     * the session's departure record (landed_departure.ts has the rules).
     * The spaceport acts on it: after the current dialog for a Q, at the
     * Leave for a move. The sÿst number arrives resolved stock-first
     * (mission_set_strings.ts).
     */
    private wireDeparture(): void {
        Object.assign(this.session.machinery, this.setStringOperators());
    }

    /**
     * The landing's own Q / M / N / T / P hooks, shared by every set string
     * its session runs and by the crons and in-flight upkeep of its date
     * advance ({@link processLanding}): a Q and an M / N go to the
     * departure (landed_departure.ts); a `Txxx` waits on the session for
     * the spaceport to pick the name ({@link takeShipNames}); a `Pxxx`
     * plays at once through {@link onSound} (arpia's mïsn 983 OnSuccess
     * `P5000`, at the completion), or is dropped with no spaceport to play
     * it (a sound has nothing to roll back).
     */
    setStringOperators(): CronDisplayOperators {
        const session = this.session;
        return {
            leaveStellar: (stringId, prefix) => {
                session.departure.leave = true;
                session.departure.quotes.push({ stringId, prefix });
            },
            moveToSystem: (systemId, keepCoordinates) => {
                session.departure.move = { systemId, keepCoordinates };
            },
            renameShip: (stringId, prefix) => {
                session.requests.shipNames.push({ stringId, prefix });
            },
            playSound: (soundId, prefix) => {
                this.onSound?.({ soundId, prefix });
            },
        };
    }

    /**
     * Plays a landed `Pxxx` (the spaceport sets it to its own UI channel).
     */
    onSound?: (sound: { soundId: number, prefix: string }) => void;

    /**
     * The `Txxx`s run since the last call, oldest first, taken off the
     * session (the spaceport names the ship from the last one's STR#).
     */
    takeShipNames(): StringPick[] {
        const names = this.session.requests.shipNames;
        this.session.requests.shipNames = [];
        return names;
    }

    /**
     * What the visit's set strings asked of the departure so far (a
     * savepoint rollback takes a request back with the rest of the venue).
     * Read-only for callers.
     */
    get departure(): Readonly<LandedDeparture> {
        return this.session.departure;
    }

    /**
     * An `Mxxx` / `Nxxx` has run this visit: the system the player is now
     * IN, though still docked here — the map opened from the spaceport
     * shows it as the "Current System", and the Leave launches into it
     * (MEASURED, reference "M / N without Q while landed (ncbops)").
     * Undefined otherwise.
     */
    get movedToSystem(): string | undefined {
        return this.session.departure.move?.systemId;
    }

    /** Whether a `Qxxx` has asked the spaceport to leave. */
    get mustLeave(): boolean {
        return this.session.departure.leave;
    }

    /**
     * Wires the `Cxxx` / `Exxx` / `Hxxx` (change ship) operators of every
     * set string the landing's session runs — a mission accepted at the
     * bar, the BBS, a landing or venue-entry popup, its OnSuccess /
     * OnFailure at the landing, its OnAbort from the mission-info dialog,
     * an outfit's OnPurchase — to {@link changeShip}. Stock runs five of
     * them from mïsn OnAccept (nova:197, 320, 361 and 748 are main-spaceport
     * offers, 709 a shipyard one), and before this only the outfitter wired
     * the hook, so every one of those warned and left the pilot in the old
     * hull.
     *
     * A set string runs synchronously, so the hull classes a mission could
     * change to are fetched here, and — when there are any — every outfit
     * too: the change reads the 0x0020 persistence and the cargo space of
     * whatever the pilot owns by then, which a Gxxx or a purchase this
     * visit can make any outfit. A failed warm-up still wires the hook;
     * the change then says what it is missing when it runs.
     */
    private async wireShipChanges(): Promise<void> {
        this.shipIds = await warmChangeShipTargets(this.gameData,
            this.universe);
        this.session.setChangeShipHook(
            (id, mode) => this.changeShip(id, mode),
            id => this.shipIds.has(id));
    }

    // ── The working copy ────────────────────────────────────────────────

    /** The hull the player is docked in right now. */
    get ship(): Entity {
        return this.hull;
    }

    /** The one working copy of the mission-related state. */
    get state(): MissionWorkingState {
        return this.session.state;
    }

    /** The one working copy of the outfits aboard: outfit id -> count. */
    get outfits(): Map<string, number> {
        return this.session.outfits;
    }

    /** The one working balance (the same object as `state.credits`). */
    get credits(): { credits: number } {
        return this.session.state.credits;
    }

    /** The escort holds checked out to the open trade visit, if any. */
    get holds(): readonly FleetHold[] {
        return this.leasedHolds;
    }

    /**
     * Every pilot hired this landing, as the docked readers count them
     * (the status bar's fleet cargo): the ones committed onto the hull,
     * with what is in their holds, then the bar's still-open visit's
     * ({@link hired}, empty holds) — so a hire's space shows the moment
     * the Hire button is pressed, not only from the bar's Leave on.
     */
    pendingHires(): PendingHire[] {
        return [...pendingHires(this.hull),
            ...this.hired.map(shipId => ({ shipId, cargo: new Map() }))];
    }

    /**
     * Whether commit() has run: the hull has been handed over for the
     * lift-off, and nothing writes it through here again (see commit).
     */
    get isClosed(): boolean {
        return this.closed;
    }

    /** How many savepoints are open. */
    get depth(): number {
        return this.savepoints.length;
    }

    /**
     * THE PLAYER'S DATA AS IT STANDS RIGHT NOW, for any docked reader (see
     * the module comment): the working copy for the components this
     * transaction owns — ControlBits, LegalRecords, ActiveRanks, Missions,
     * Credits, Cargo, OutfitsState — and the player's jump route; the
     * hull's own component for everything else (the ship class, shield,
     * armor, fuel, the date). Owned values are the working objects
     * themselves, so a reader sees later edits too and must NOT write
     * them; OutfitsState is a fresh snapshot in the component's shape.
     * The one exception to "read only" is the jump route, which the
     * docked map edits in place exactly as it edits an in-flight ship's.
     */
    playerComponent<T>(component: Component<T>): T | undefined {
        if (this.closed) {
            // Lifted off: commit() flushed everything onto the hull.
            return this.hull.components.get(component);
        }
        const state = this.session.state;
        const owned = (value: unknown) => value as T;
        const asked = component as Component<unknown>;
        if (asked === ControlBitsComponent) {
            return owned(state.bits);
        }
        if (asked === LegalRecordsComponent && state.records) {
            return owned(state.records);
        }
        if (asked === ActiveRanksComponent && state.ranks) {
            return owned(state.ranks);
        }
        if (asked === MissionsComponent) {
            return owned(state.missions);
        }
        if (asked === CreditsComponent) {
            return owned(state.credits);
        }
        if (asked === CargoComponent) {
            return owned(state.cargo);
        }
        if (asked === OutfitsStateComponent) {
            return owned(new Map([...this.session.outfits]
                .filter(([, count]) => count > 0)
                .map(([id, count]) => [id, { count }])));
        }
        if (asked === JumpRouteComponent) {
            return owned(this.jumpRoute);
        }
        return this.hull.components.get(component);
    }

    // ── The landing ─────────────────────────────────────────────────────

    /**
     * The touch-down's offer roll (#324): every location's set this
     * stellar has not had yet in the system visit is rolled now, against
     * the working copy as it stands (mission_offers.ts rollLandingOffers);
     * the sets it already has gain what qualifies now if a mission has
     * ended in the visit since they were last brought up to date
     * (noteMissionsEnded, counted by {@link flush} and the landing's
     * drained notices). The spaceport calls it right after
     * {@link processLanding}, before
     * the AvailLoc 3 popups.
     */
    rollOfferSets(): void {
        rollLandingOffers(this.offerSets, this.session, this.universe,
            this.offerRolls);
    }

    /**
     * Landing bookkeeping, before the spaceport is shown: the calendar
     * advances one day (crons, salaries — on the ENTITY, as every date
     * advance is; the day's escort wages wait for the departure, see
     * {@link settleEscortWages}), the working copy is re-seeded from the advanced
     * entity, every active mission is checked against this stellar, and
     * the result is flushed. Returns the events for the UI, including any
     * notices queued from mid-flight failures — what processEntityLanding
     * returns, over the landing's own session instead of a throwaway one.
     */
    async processLanding(): Promise<MissionEvent[]> {
        const classBefore = this.hull.components.get(ShipComponent)?.id;
        // The missions the ship touched down with: one the visit's last
        // landing lifted off with that is gone ended in flight
        // (mission_offers.ts noteActiveMissions).
        noteActiveMissions(this.offerRolls,
            (this.hull.components.get(MissionsComponent) ?? new Map()).keys());
        // The day's set strings (a crön's OnEnd, a deadline OnFailure) may
        // Q / M / N / T / P: recorded as any landed string's are, so a Q
        // there leaves after the landing's popups (spaceport.ts).
        await advanceEntityDate(this.hull, 1, this.universe, this.gameData,
            {
                escortWages: false, tribute: false,
                operators: this.setStringOperators(),
            });
        // The crons just ran on the entity (bits, ranks, outfits, the
        // books): the working copy and the per-hull facts follow.
        this.session.reseed(this.hull);
        // A crön's, or an in-flight OnShipDone / OnFailure's, Cxxx / Exxx
        // / Hxxx swapped the hull IN PLACE during that advance
        // (mission_session.ts heldHullChanger): the same entity, a new
        // class. Announced like any other change of ship, so the
        // Spaceport publishes it (checkpoint, stat rebuild).
        if (this.hull.components.get(ShipComponent)?.id !== classBefore) {
            this.announceSwap(this.hull);
            for (const listener of [...this.shipChangeListeners]) {
                listener(this.hull);
            }
        }
        this.creditsBaseline = creditBalance(this.hull);
        await this.refresh();
        processLandingOn(this.session);
        const events = this.flush();
        // A completion's reward (a Gxxx, a rank) can change what the
        // landing's own offers gate on, so the facts are derived again
        // for them — what a fresh session over the landed entity read.
        await this.refresh();
        // Drained only once the landing has gone through (see
        // processEntityLanding for the lost-notice seam this order closes).
        const notices = drainPendingMissionNotices(this.hull);
        // A mission that ended away from the spaceport (an in-flight
        // failure, a deferred auto-abort, a crön's Axxx) ended in this
        // visit too: the touch-down's roll brings what that opened
        // (mission_offers.ts noteMissionsEnded). The landing pass's own
        // endings were counted by the flush above.
        noteMissionsEnded(this.offerRolls,
            notices.filter(event => isMissionEnding(event.type)).length);
        this.landingEvents = [...notices, ...events];
        return this.landingEvents;
    }

    /**
     * Re-derives the per-hull facts the session prices and gates by
     * (cargo capacity, Contribute, the payroll, the hull's govt and AI)
     * from the entity as it stands. Run as each venue opens — the moment
     * a per-venue session used to compute them — so an outfit bought
     * next door, a hull traded in, or a pilot hired counts here.
     */
    async refresh(): Promise<void> {
        await this.session.rederive(this.gameData);
    }

    // ── Savepoints ──────────────────────────────────────────────────────

    /**
     * Opens a savepoint: the working copy as it is right now, to be
     * {@link release}d (the edits since become the landing's) or
     * {@link rollback}ed (they are undone). Nest freely; the module comment
     * has the rules.
     */
    savepoint(label = 'venue'): Savepoint {
        const record = new SavepointRecord(label, this.snapshot());
        this.savepoints.push(record);
        return record;
    }

    /**
     * Keeps every edit made since `savepoint` (and since anything nested
     * inside it), pops them, and — if that was the outermost — FLUSHES the
     * working copy onto the entity. A lease opened under one of the popped
     * savepoints commits its holds onto the escorts and closes. A savepoint
     * that is no longer open (released or rolled back already) is a no-op,
     * so a Done that fires twice cannot flush an enclosing visit's
     * half-made edits. AFTER commit() every release is a no-op too, and a
     * loud one (see commit): the hull has lifted off, so there is nothing
     * left for the edits to land on.
     */
    release(savepoint: Savepoint): void {
        const popped = this.pop(savepoint);
        if (popped === undefined) {
            if (this.closed) {
                this.warnAbandoned(`release of "${savepoint.label}"`);
            }
            return;
        }
        if (this.leaseOwner !== undefined && popped.includes(this.leaseOwner)) {
            commitFleetHolds(this.leasedHolds);
            this.endLease();
        }
        if (this.savepoints.length === 0) {
            this.flush();
        }
    }

    /**
     * Undoes every edit made since `savepoint`, in place, and pops it and
     * everything above it. The entity is untouched (it holds the last
     * flush). A hull adopted since is put back to the one the savepoint
     * saw, and the swap listeners are told; a lease opened since is
     * discarded; holds leased BEFORE the savepoint get their cargo back.
     */
    rollback(savepoint: Savepoint): void {
        const popped = this.pop(savepoint);
        if (popped === undefined) {
            return;
        }
        this.restore(popped[0].snapshot);
        if (this.leaseOwner !== undefined && popped.includes(this.leaseOwner)) {
            this.endLease();
        }
    }

    /** Pops `savepoint` and everything above it; undefined if not open. */
    private pop(savepoint: Savepoint): SavepointRecord[] | undefined {
        const index = this.savepoints.indexOf(savepoint as SavepointRecord);
        if (index < 0) {
            return undefined;
        }
        return this.savepoints.splice(index);
    }

    private snapshot(): Snapshot {
        const state = this.session.state;
        return {
            ship: this.hull,
            shipId: this.session.shipId,
            credits: state.credits.credits,
            externalCredits: this.externalCredits,
            cargo: new Map(state.cargo),
            missions: new Map([...state.missions].map(
                ([id, active]) => [id, clone(active)])),
            bits: new Set(state.bits),
            ranks: state.ranks ? new Set(state.ranks) : undefined,
            records: state.records ? new Map(state.records) : undefined,
            autoAbortShips: state.autoAbortShips
                ? clone(state.autoAbortShips) : undefined,
            dateAdvance: state.dateAdvance,
            events: state.events.length,
            cargoCapacity: state.cargoCapacity,
            outfits: new Map(this.session.outfits),
            hired: [...this.hired],
            departure: cloneDeparture(this.session.departure),
            requests: cloneSetStringRequests(this.session.requests),
            paintJob: this.paintJob,
            holds: this.leasedHolds.map(hold =>
                ({ hold, cargo: new Map(hold.cargo) })),
        };
    }

    private restore(snapshot: Snapshot): void {
        const state = this.session.state;
        // Money that moved through applyExternalCredits since the
        // savepoint (a settled escort sale, a refuel) is not the venue's
        // to undo: it is re-applied over the restored balance.
        const external = this.externalCredits - snapshot.externalCredits;
        state.credits.credits = snapshot.credits + external;
        replaceMap(state.cargo, snapshot.cargo);
        replaceMap(state.missions, [...snapshot.missions].map(
            ([id, active]) => [id, clone(active)] as const));
        replaceSet(state.bits, snapshot.bits);
        if (state.ranks && snapshot.ranks) {
            replaceSet(state.ranks, snapshot.ranks);
        }
        if (state.records && snapshot.records) {
            replaceMap(state.records, snapshot.records);
        }
        if (state.autoAbortShips && snapshot.autoAbortShips) {
            state.autoAbortShips.length = 0;
            state.autoAbortShips.push(...clone(snapshot.autoAbortShips));
        }
        state.dateAdvance = snapshot.dateAdvance;
        state.events.length = snapshot.events;
        state.cargoCapacity = snapshot.cargoCapacity;
        replaceMap(this.session.outfits, snapshot.outfits);
        this.hired.length = 0;
        this.hired.push(...snapshot.hired);
        this.session.departure = cloneDeparture(snapshot.departure);
        this.session.requests = cloneSetStringRequests(snapshot.requests);
        this.paintJob = snapshot.paintJob;
        for (const { hold, cargo } of snapshot.holds) {
            replaceMap(hold.cargo, cargo);
        }
        if (this.hull !== snapshot.ship) {
            // The hull adopted since is abandoned; the one the savepoint
            // saw was never written to by the transaction (buildPurchasedShip
            // leaves it be), so the external movements that landed on the
            // abandoned hull are carried back onto it, and the sync point
            // moves back to its balance.
            this.hull = snapshot.ship;
            this.session.retarget(snapshot.ship, snapshot.shipId);
            const live = snapshot.ship.components.get(CreditsComponent);
            if (live) {
                live.credits += external;
            }
            this.creditsBaseline = creditBalance(snapshot.ship);
            this.announceSwap(snapshot.ship);
        }
    }

    // ── The flush ───────────────────────────────────────────────────────

    /**
     * Writes the working copy onto the hull — the session's commit, with
     * the credits rebased as a delta over whatever the component holds now
     * (credit_commit.ts) — moves this landing's hires onto
     * PendingEscortsComponent, and re-syncs the working balance to the
     * composed result so the next delta is against it. Idempotent.
     *
     * Returns the mission events raised since the previous flush. Callers
     * inside a venue do not call this: release() does, at the outermost
     * savepoint. It is public for the transaction-level writers (the
     * spaceport's teardown, the mission-info abort) and the specs. A no-op
     * (with a warning) once commit() has run: see there.
     */
    flush(): MissionEvent[] {
        if (this.closed) {
            this.warnAbandoned('flush');
            return [];
        }
        const entity = this.hull;
        let events: MissionEvent[] = [];
        this.creditsBaseline = commitVenueCredits(entity, this.creditsBaseline,
            () => { events = this.session.commit(); });
        const live = entity.components.get(CreditsComponent)?.credits;
        if (live !== undefined) {
            this.session.state.credits.credits = live;
            this.creditsBaseline = live;
        }
        commitPendingEscorts(entity, this.hired);
        // The route the docked map plotted (#323). A hull that never had
        // the component gains none for an empty route (the in-world
        // provider supplies it at insertion), as with the auto-abort list.
        if (this.jumpRoute.route.length > 0
            || entity.components.has(JumpRouteComponent)) {
            entity.components.set(JumpRouteComponent,
                { route: [...this.jumpRoute.route] });
        }
        if (this.paintJob) {
            setShipPaint(entity, this.paintJob.paint);
        }
        const fresh = events.slice(this.eventsFlushed);
        this.eventsFlushed = events.length;
        // A mission that ended here (the landing pass, an auto-abort
        // accept, the mission-info Abort, an Axxx) brings what it opened
        // at the visit's NEXT touch-down, at every location — never in
        // this landing (mission_offers.ts noteMissionsEnded).
        noteMissionsEnded(this.offerRolls,
            fresh.filter(event => isMissionEnding(event.type)).length);
        noteActiveMissions(this.offerRolls, this.session.state.missions.keys());
        return fresh;
    }

    /**
     * THE LIFT-OFF: every open savepoint is released, the working copy is
     * flushed, and the hull that carries it all is returned for the
     * client to encode. Then the transaction is CLOSED: the client encodes
     * that hull into the lift-off's insertion record on its next frame,
     * after which the entity object here is nobody's — the ship flying is
     * a decoded copy. A release or flush that arrives later (a venue's
     * Done from a listener that outlived the visit, a popup sequence
     * still running blind under the Leave, the world teardown's dismiss)
     * therefore lands nowhere: it is dropped, with a warning naming it,
     * rather than written onto the abandoned hull where it would land or
     * be lost depending on whether the frame had run yet. (The old
     * per-venue commit-in-finally raced exactly that way.) The
     * exit-to-title teardown is not a commit — Spaceport.dismiss flushes
     * and leaves the transaction open, since the ship stays docked.
     */
    commit(): Entity {
        if (this.closed) {
            this.warnAbandoned('commit');
            return this.hull;
        }
        while (this.savepoints.length > 0) {
            this.release(this.savepoints[0]);
        }
        this.flush();
        this.endLease();
        this.closed = true;
        return this.hull;
    }

    private warnAbandoned(what: string): void {
        console.warn(`LandedTransaction: ${what} after the lift-off commit `
            + 'dropped; the hull left the pad with what commit() flushed.');
    }

    // ── Credits shared with writers outside the venues ──────────────────

    /**
     * The balance a CONCURRENT SPENDER may check affordability against:
     * the working balance, which is what the player is about to have.
     */
    spendable(): number {
        return this.session.state.credits.credits;
    }

    /**
     * A credit movement by a writer that is not a venue — the escort-deal
     * settlement at lift-off, the spaceport's refuel button. Working
     * balance, live component and sync point all move by `delta`, so the
     * open venue's own delta is untouched, its readout follows, and the
     * affordability gates see the money at once.
     */
    applyExternalCredits(delta: number): void {
        if (delta === 0) {
            return;
        }
        this.session.state.credits.credits += delta;
        this.creditsBaseline += delta;
        this.externalCredits += delta;
        const live = this.hull.components.get(CreditsComponent);
        if (live) {
            live.credits += delta;
        }
        for (const listener of [...this.creditListeners]) {
            listener();
        }
    }

    /**
     * THE STATUS BAR'S "Clear Legal Record" WHILE DOCKED (the in-flight
     * DebugCheatSystem's `records.clear()`, applied to the landing): every
     * stored per-system record goes, from the working copy (what the
     * docked readers see and what the flush lifts off with) and from the
     * hull alike, IN PLACE so readers holding either map see it.
     *
     * Like applyExternalCredits' money, this is not a venue's to undo: a
     * savepoint taken earlier and rolled back later must not bring the old
     * records back. A rollback restores the records as they stood at its
     * savepoint, and every record that existed then is gone now, so each
     * open savepoint's copy is emptied too — what a venue recorded AFTER
     * the clear is still undone by its own rollback.
     */
    clearLegalRecords(): void {
        this.session.state.records?.clear();
        this.hull.components.get(LegalRecordsComponent)?.clear();
        for (const savepoint of this.savepoints) {
            savepoint.snapshot.records?.clear();
        }
    }

    /**
     * Told after every {@link applyExternalCredits} — money that moved
     * while a venue may be OPEN but not because of anything it did (the
     * status bar's debug grant, an escort sale settling). A venue's own
     * buys and sells refresh its readouts themselves; this is what lets
     * an open outfitter's "You Have:" line and its afford gates, the
     * shipyard's, the trade center's and the bar dialogs' follow money
     * that arrived from outside. Returns the unsubscribe.
     */
    onCreditsChanged(listener: () => void): () => void {
        this.creditListeners.push(listener);
        return () => {
            const index = this.creditListeners.indexOf(listener);
            if (index >= 0) {
                this.creditListeners.splice(index, 1);
            }
        };
    }

    // ── The fleet's holds ───────────────────────────────────────────────

    /**
     * Checks out the cargo-carrying escorts' holds for the open savepoint
     * (fleet_cargo's collectFleetHolds), freezing those escorts' queued
     * deals ({@link holdOpen}) until it is released or rolled back. Must
     * be called under a savepoint: the lease's lifetime is that
     * savepoint's. Leasing again under the same visit replaces the lease
     * and says so — a venue that opens twice without a Done in between
     * means its close path was skipped.
     *
     * THIS LANDING'S HIRES are leased too, after the roster's escorts
     * (fleet_cargo's collectPendingHireHolds): the ones on the hull's
     * PendingEscortsComponent, i.e. every hire the bar's Leave has
     * committed. The bar is a venue of its own, so by the time another
     * venue leases, its hires are on the hull; a hire still only on
     * {@link hired} (the bar's own visit open) has no hold to lease yet.
     */
    async leaseFleetHolds(escorts: readonly FleetEscortEntry[],
        playerUuid: string | undefined): Promise<FleetHold[]> {
        const owner = this.savepoints[this.savepoints.length - 1];
        if (owner === undefined) {
            throw new Error('leaseFleetHolds needs an open savepoint: the '
                + 'lease lives as long as the visit that opened it.');
        }
        const holds = [
            ...await collectFleetHolds(escorts, playerUuid, this.gameData),
            ...await collectPendingHireHolds(this.hull, this.gameData),
        ];
        if (this.leaseOwner !== undefined) {
            console.warn('leaseFleetHolds: replacing a lease the visit '
                + `"${this.leaseOwner.label}" never released.`);
        }
        this.leasedHolds = holds;
        this.leaseOwner = owner;
        return holds;
    }

    /**
     * Whether the open trade visit is editing this escort's hold, in which
     * case its queued deals must not settle yet (escort_deals.ts).
     */
    holdOpen(uuid: string): boolean {
        return this.leasedHolds.some(hold => hold.uuid === uuid);
    }

    // ── The escort deals, at lift-off ───────────────────────────────────

    /**
     * THE LIFT-OFF SETTLEMENT of the escort deals the player queued over
     * the comm channel (escort_deals.ts's rules; Matthew's ruling #249):
     * run by the spaceport's Leave, over the client's landed roster,
     * BEFORE {@link commit}. Gated on the working balance (what the player
     * is about to lift off with), frozen for any escort whose hold a visit
     * still has checked out, and paid into the one ledger through
     * applyExternalCredits — so the proceeds land on whichever hull commits,
     * and a savepoint still open under a blind popup sequence cannot roll
     * them back.
     *
     * `getShip` must already have the upgrade targets built
     * (escort_deals.ts's queuedUpgradeTargets names them; the spaceport
     * loads them first, since this must be synchronous — it mutates the
     * roster the client's frame loop owns). Sold escorts are spliced off
     * that roster here, which is what keeps them out of the lift-off.
     *
     * After commit() nothing can settle: the hull has left, so the deals
     * stay queued for the next departure and the call says so.
     */
    settleEscortDeals(roster: EscortDealEntry[], player: string,
        getShip: (id: string) => ShipData | undefined): EscortDealSettlement {
        if (this.closed) {
            this.warnAbandoned('escort-deal settlement');
            return { sold: [], upgraded: [], credits: 0 };
        }
        const settled = settleEscortDeals(roster, player, this.spendable(),
            getShip, uuid => this.holdOpen(uuid));
        this.applyExternalCredits(settled.credits);
        return settled;
    }

    /**
     * THE LANDING DAY'S ESCORT WAGES, at lift-off (escort_wages.ts; reference
     * "Escort wages (R12), wave 37"): run by the spaceport's Leave after
     * {@link settleEscortDeals} and BEFORE {@link commit}, over the same
     * landed roster and the same working balance. Each escort is paid in
     * roster order; one the balance cannot cover defects (spliced off the
     * roster, so it does not lift off). The wages go through the one ledger
     * (applyExternalCredits), as the deals' credits do.
     */
    settleEscortWages(roster: EscortDealEntry[], player: string):
        EscortWageSettlement {
        if (this.closed) {
            this.warnAbandoned('escort-wage settlement');
            return { paid: 0, defected: [] };
        }
        const settled = settleEscortWages(roster, player, this.spendable(),
            uuid => this.holdOpen(uuid));
        this.applyExternalCredits(-settled.paid);
        return settled;
    }

    /**
     * THE LANDING DAY'S TRIBUTE, at lift-off (#353; reference "Tribute
     * (R18), wave 38": the spaceport still read the old balance after the
     * landing, and the Leave added the dominated stellar's Tribute): every
     * stellar the pilot has dominated pays its day, through the one ledger
     * (applyExternalCredits), as the escort deals' credits do. Run by the
     * spaceport's Leave BEFORE the wages and {@link commit}; the landing's
     * own date advance leaves it out (mission_session.ts's `tribute:
     * false`). Returns the credits paid in.
     */
    settleTribute(getPlanet: Parameters<typeof dailyTribute>[1]): number {
        if (this.closed) {
            this.warnAbandoned('tribute settlement');
            return 0;
        }
        const tribute = dailyTribute(
            this.hull.components.get(DominatedComponent), getPlanet);
        if (tribute > 0) {
            this.applyExternalCredits(tribute);
        }
        return tribute;
    }

    private endLease(): void {
        this.leasedHolds = [];
        this.leaseOwner = undefined;
    }

    // ── The hull ────────────────────────────────────────────────────────

    /**
     * A PAINT bought at the outfitter (oütf ModType 43): the ship wears
     * `paint` from the next flush on, in whatever hull it lifts off in; the
     * last one bought wins, and a venue's rollback takes it back like its
     * other edits. Undefined takes the paint off.
     */
    paintShip(paint: ShipPaint | undefined): void {
        this.paintJob = { paint };
    }

    /**
     * A SHIPYARD PURCHASE: `entity` is the new hull buildPurchasedShip
     * priced and charged from the live (flushed) entity, so the working
     * copy is re-seeded from it and the sync point moves to its balance.
     * The old hull is left as it was, so a rollback of the shipyard's
     * savepoint can hand it back.
     */
    adoptPurchasedShip(entity: Entity): void {
        this.hull = entity;
        this.session.reseed(entity);
        this.creditsBaseline = creditBalance(entity);
        this.announceSwap(entity);
    }

    /**
     * A MID-VISIT SHIP CHANGE by a set string (`Cxxx` / `Exxx` / `Hxxx`,
     * shipyard_rules' buildChangedShip): the working credits, bits, cargo
     * and missions are AHEAD of the entity — the permit whose OnPurchase is
     * running has just been paid for — so only the target and the outfits
     * move. The new hull carries the old hull's live balance, so the sync
     * point stays where it was and the visit's spend lands as a delta on
     * the hull that lifts off.
     */
    adoptChangedShip(entity: Entity, shipId: string): void {
        this.hull = entity;
        this.session.retarget(entity, shipId);
        // The rest of the running set string, and the grid after it, read
        // the working outfits: make them the new hull's (in place).
        replaceMap(this.session.outfits,
            [...entity.components.get(OutfitsStateComponent) ?? []]
                .map(([id, { count }]) => [id, count] as const));
        this.announceSwap(entity);
    }

    /**
     * `Cxxx` / `Exxx` / `Hxxx` from any set string the session runs: the
     * player's ship becomes class `globalId`, right now, mid-visit — the
     * shipyard's hull swap with no price (shipyard_rules'
     * buildChangedShip), applied to the WORKING outfits, which are ahead of
     * the hull's component (an OnPurchase's permit has just been added to
     * them; a Gxxx earlier in the same string has just granted one). The
     * new hull is adopted ({@link adoptChangedShip}: the session is
     * re-pointed and the working outfits become the new hull's, so the
     * rest of the running set string reads them) and then announced to
     * {@link onShipChanged}'s listeners: the Spaceport, which publishes it
     * exactly as it publishes a shipyard purchase, and an open outfitter,
     * which shops for the new hull.
     */
    changeShip(globalId: string, mode: ShipChangeMode): void {
        if (this.closed) {
            this.warnAbandoned(`change of ship to ${globalId}`);
            return;
        }
        const newShip = this.gameData.data.Ship.getCached(globalId);
        if (!newShip) {
            console.warn(`Change-ship to ${globalId} ignored: `
                + 'ship data not loaded');
            return;
        }
        const entity = buildChangedShip(this.hull, newShip, this.outfits,
            id => this.gameData.data.Outfit.getCached(id), mode);
        this.adoptChangedShip(entity, newShip.id);
        for (const listener of [...this.shipChangeListeners]) {
            listener(entity);
        }
    }

    /**
     * Told of every {@link changeShip}, with the new hull. Returns the
     * unsubscribe, for a listener that lives only as long as a visit.
     */
    onShipChanged(listener: (ship: Entity) => void): () => void {
        this.shipChangeListeners.push(listener);
        return () => {
            const index = this.shipChangeListeners.indexOf(listener);
            if (index >= 0) {
                this.shipChangeListeners.splice(index, 1);
            }
        };
    }

    /** Told of every hull swap (adopt*, and a rollback that reverts one). */
    onShipSwap(listener: (ship: Entity) => void): void {
        this.swapListeners.push(listener);
    }

    private announceSwap(ship: Entity): void {
        for (const listener of this.swapListeners) {
            listener(ship);
        }
    }
}
