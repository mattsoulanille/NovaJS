import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Resource } from 'nova_ecs/resource';
import { CreditsComponent } from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import type { OutfitsState } from '../nova_plugin/ship/index.js';
import type { LandedTransaction } from '../spaceport/landed_transaction.js';
import { PendingHire, pendingHires } from '../spaceport/pending_escorts.js';

/**
 * A live snapshot of the docked player's spendable state, pushed by whichever
 * spaceport venue is open so the status bar tracks a transaction *before* it
 * commits back to the entity. Every field is optional: an unset field falls
 * back to the docked entity's own components (e.g. the Refuel button mutates
 * the entity directly, so it needs no override here).
 *
 * Where each field lives mid-transaction, by venue:
 *  - Trade center: working `TradeWorkingState` (cargo + credits + capacity),
 *    committed to the entity only on Done. Provides credits, cargo, capacity.
 *  - Outfitter: working `{ credits }` object (shared with its mission
 *    session), committed on Done. Provides credits.
 *  - Bar (gambling / hiring): the bar's `MissionSession.state.credits`
 *    working object, committed on Leave. Provides credits.
 *  - Refuel: mutates the entity's Credits/Fuel components in place, so it
 *    needs no override — the status bar reads them off the entity.
 */
export interface DockedLiveStatus {
    /** Working credit balance (trade center / outfitter / bar-gambling). */
    credits?: number;
    /**
     * Working cargo hold (trade center only).
     *
     * ALREADY FLEET-WIDE: the status bar's cargo readout reports the whole
     * fleet (spaceport/fleet_cargo.ts), and a venue that publishes working
     * cargo must therefore publish the working FLEET — its escort holds are
     * uncommitted, so nothing else can see them. When this is unset the
     * status bar folds the landed roster in itself.
     */
    cargo?: ReadonlyMap<string, number>;
    /** Working cargo capacity in tons, when an outfit changed it. */
    cargoCapacity?: number;
    /** Working fuel, for a venue that ever tracks it off-entity. */
    fuel?: { current: number; max: number };
}

/**
 * The player ship while docked. It is out of the display world (removed from
 * the simulation on landing), held by the spaceport menu, so the status bar's
 * draw systems — which normally resolve the in-world PlayerShipSelector
 * entity — read it from here instead. `liveStatus`, when set by the open
 * venue, overrides the entity's own components per-transaction.
 */
/**
 * The status bar's credits and cargo readouts AS THE SHIP TOUCHED DOWN,
 * held on screen while the landing's mission result dialogs are up — see
 * {@link DockedShip.readoutHold}. Copies, never the working objects (the
 * landing pass edits those in place).
 */
export interface DockedReadoutHold {
    credits: number;
    /** The player's own hold (escorts' holds are still read live). */
    cargo: ReadonlyMap<string, number>;
    /** The hull and outfits the cargo capacity was derived from. */
    shipId: string;
    outfits: OutfitsState;
    /** The active missions, which name the "Special:" cargo. */
    missions: ReadonlyMap<string, { cargoType: number }>;
}

export class DockedShip {
    /** Set by the spaceport while a venue is open; cleared when it closes. */
    liveStatus?: () => DockedLiveStatus;
    /**
     * THE TOUCH-DOWN READOUT, set by the spaceport while the landing's
     * mission result dialogs (completion, failure, cargo texts) are up,
     * and cleared once the last one is dismissed: the status bar shows
     * the credits and cargo the ship landed with until then, although the
     * landing pass has already paid the mission and moved its cargo.
     *
     * MEASURED (reference "Mission pay timing, NOVAREF_OWNER=paytiming"):
     * with a PayVal-12,345 mission's CompText dialog up, the original's
     * status bar read the old Credits, the 7 t of mission Food still
     * aboard ("Special: Food", Free 193) and none of its OnSuccess outfit's
     * +50 t; one frame after Okay the Food was gone, the next the pay and
     * the outfit showed. Matthew: "nova pays the player after they dismiss
     * the dialog ... (so the player can see they were paid)". The
     * reference "_succeed" screenshots agree (kiniké's LoadCargText up with
     * the package not yet in the hold).
     *
     * Display only: the working copy (and so every venue, offer and save)
     * has the outcome at once; nothing can be spent meanwhile, the
     * dialogs being modal.
     */
    readoutHold?: DockedReadoutHold;
    /**
     * The landing's transaction (spaceport/landed_transaction.ts), set by
     * the spaceport once its landing has opened one, so the client's
     * docked readers can reach the working copy the venues are editing —
     * {@link component} reads through it. Unset before the landing's data
     * is in, and at a hypergate dock.
     */
    transaction?: LandedTransaction;
    /**
     * The client's landed-escort roster for this landing, and the docked
     * ship's uuid to attribute it by. The status bar's cargo readout is
     * fleet-wide, and while docked the escorts are on this roster rather
     * than in any world, so it is the only place to find them.
     *
     * A getter, not a snapshot: escorts keep touching down while the
     * player shops, and each one's hold joins the readout as it arrives.
     */
    landedEscorts?: () => readonly { player: string, entity: Entity }[];
    playerUuid?: string;

    private ship: Entity;

    constructor(entity: Entity,
        /**
         * Told whenever {@link swapEntity} replaces the held hull, so the
         * game client's own docked handle (browser.ts's `dockedShip`, which
         * every save is built from) follows the swap. Wired from the OpenSpaceportEvent
         * payload; absent in tests and anywhere the client does not care.
         */
        private readonly onSwap?: (entity: Entity) => void) {
        this.ship = entity;
    }

    /** The hull the player is docked in RIGHT NOW (see swapEntity). */
    get entity(): Entity {
        return this.ship;
    }

    /**
     * ONE OF THE PLAYER'S COMPONENTS AS IT STANDS RIGHT NOW — what every
     * docked reader asks instead of `entity.components.get` (the
     * starmap's NCB visibility, Legal Status and marks, the status bar's
     * credits and cargo). While a landing's transaction is attached, that
     * is its working copy (LandedTransaction.playerComponent): the hull is
     * only written when a venue closes, so inside the BBS it still holds
     * what the player had before the BBS opened (#324, #246). Without one
     * — the landing gap before it opens, a hypergate dock — the hull is
     * the only copy there is.
     */
    component<T>(component: Component<T>): T | undefined {
        return this.transaction
            ? this.transaction.playerComponent(component)
            : this.ship.components.get(component);
    }

    /**
     * THIS LANDING'S HIRES, each with its hold — the ones committed onto
     * the hull and, while the bar is open, the ones hired since
     * (LandedTransaction.pendingHires). They have no entity until lift-off,
     * so the status bar's fleet cargo finds them here rather than on the
     * landed roster. Without a transaction, the hull's committed list.
     */
    pendingHires(): PendingHire[] {
        return this.transaction && !this.transaction.isClosed
            ? this.transaction.pendingHires()
            : pendingHires(this.ship);
    }

    /**
     * CREDITS FROM OUTSIDE THE VENUES WHILE DOCKED — the status bar's
     * "Give 1M Credits" debug button. In flight that button is a control
     * edge the sim applies (DebugCheatSystem), but a docked ship is OUT
     * of the simulation, so the edge found nobody and the grant was
     * silently lost (Matthew's 2026-11-27 playtest). Docked, the money
     * goes into the landing's ledger instead, like the refuel button's:
     * the working balance, the hull's component and the sync point move
     * together (LandedTransaction.applyExternalCredits), every open
     * venue's readout and afford gate follows (onCreditsChanged), and the
     * hull carries it back into the sim in its lift-off addEntity record
     * — the same deterministic road every docked purchase takes. Before
     * the transaction exists (the landing gap, a hypergate dock), or after
     * it closed at Leave, the hull is the only copy and is written
     * directly.
     */
    applyExternalCredits(delta: number): void {
        const transaction = this.transaction;
        if (transaction && !transaction.isClosed) {
            transaction.applyExternalCredits(delta);
            return;
        }
        const credits = this.ship.components.get(CreditsComponent);
        if (credits) {
            credits.credits += delta;
        }
    }

    /**
     * THE STATUS BAR'S "Clear Legal Record" WHILE DOCKED — lost for the
     * same reason the credit grant was (see applyExternalCredits): the
     * control edge found no ship in the sim. Docked, the records are
     * cleared in the landing's working copy and on the hull
     * (LandedTransaction.clearLegalRecords), and lift off with the hull's
     * addEntity record; without an open transaction the hull is cleared
     * directly.
     */
    clearLegalRecords(): void {
        const transaction = this.transaction;
        if (transaction && !transaction.isClosed) {
            transaction.clearLegalRecords();
            return;
        }
        this.ship.components.get(LegalRecordsComponent)?.clear();
    }

    /**
     * THE DOCKED HULL CHANGED MID-VISIT — the player traded up at the
     * shipyard, which builds a whole new entity (shipyard_rules'
     * `buildPurchasedShip`) rather than mutating the old one.
     *
     * Every docked consumer reads the ship through this handle, so this one
     * assignment is what moves them all onto the hull the player will
     * actually fly: the status bar's docked readouts and the
     * save/checkpoint writer. Publishing it at the instant of purchase —
     * rather than at lift-off, where the new entity used to first surface
     * — is what keeps a save taken later in the same visit off the
     * traded-in hull.
     *
     * Idempotent: swapping in the hull already held does nothing.
     */
    swapEntity(next: Entity): void {
        if (next === this.ship) {
            return;
        }
        this.ship = next;
        this.onSwap?.(next);
    }
}

/**
 * A mutable holder so the dock/launch systems can set and clear the docked
 * ship without creating or deleting the resource itself (it stays present for
 * the whole display world's life). `current` is undefined while in flight.
 */
export interface DockedShipHolder {
    current?: DockedShip;
}

export const DockedShipResource =
    new Resource<DockedShipHolder>('DockedShip');

/**
 * The docked player's data was edited from outside the landed menus — a
 * status-bar debug button (credits, legal records) pressed while docked.
 * A landed screen that is not a venue and can stay open under the status
 * bar re-reads it: the star map's Legal Status line. (The venues follow
 * money through LandedTransaction.onCreditsChanged; the 'p' dialog is
 * modal — its shield keeps the status bar's buttons from being pressed
 * while it is up — and reads the player afresh each time it opens.)
 */
export const DockedPlayerEditedEvent =
    new EcsEvent<undefined>('DockedPlayerEditedEvent');
