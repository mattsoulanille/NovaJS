import { ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { entityCarriesFleetCargo } from '../nova_plugin/escorts/index.js';
import {
    addToPool, Cargo, CARGO_ESCORT_AI_TYPES, CargoComponent, carriesCargo,
    cargoUsed, deriveShipOutfits, isMissionCargoKey, OutfitsStateComponent,
    PoolHold, removeFromPool, ShipComponent, stowPool,
} from '../nova_plugin/ship/index.js';
import {
    TRADE_CLICK_TONS, TradeGood, TradeWorkingState, freeCargoSpace,
} from '../nova_plugin/economy/index.js';
import { computeCargoCapacity } from './mission_session.js';
import {
    PendingHire, pendingHires, setPendingHireCargo,
} from './pending_escorts.js';

/**
 * ============================================================================
 * Fleet cargo: the player's escorts carry trade goods
 * ============================================================================
 *
 * The original's trade center trades against the whole FLEET, not just the
 * player's own hold. Ground truth, EVN Bible shïp InherentAI (~line 2479):
 *
 *   "only ships with inherent AI of 1 or 2 can be used to carry cargo
 *    when they are the player's escorts"
 *
 * and the stock strings the exchange composes its readout from (STR# 2002):
 * 197 "In Fleet:" (in place of 198 "In Hold:"), 363 "Free cargo space",
 * 364 "in your ship", 365 "in your fleet". The reference screenshots show
 * exactly how they compose — trade_center/earth_trade_center.png:
 *
 *   Commodity:                        In Fleet:    Price:
 *   ...
 *   Free cargo space in your ship: 15 tons
 *   Free cargo space in your fleet: 390 tons
 *
 * and trade_center/390_medical_supplies.png is the same pilot after buying
 * 390 tons of Medical Supplies in ONE transaction: both readouts go to 0
 * and the "In Fleet:" column shows 390, of which only 15 tons could
 * possibly be aboard the player's 15-ton hull. So a purchase spills into
 * the escorts, and the column is a fleet total.
 *
 * ---------------------------------------------------------------------------
 * THE ESCORTS FILL FIRST (measured, 2026-11-29)
 * ---------------------------------------------------------------------------
 * The original keeps the fleet's goods as ONE POOL, and "Free cargo space
 * in your ship" is the ship's capacity less the pool's overflow past the
 * escorts' holds (reference "Fleet cargo fill and drain order,
 * cargofirst"; the arithmetic and the evidence are in
 * nova_plugin/ship/fleet_pool.ts). NovaJS keeps the pool's SHAPE in its
 * per-ship holds: trade goods sit in the escorts as far as they go, the
 * player's own hold takes only the overflow — buys fill the escorts first
 * ({@link fleetBuyQuantity}), sales give the player's hold its space back
 * first ({@link fleetSellQuantity}), and the exchange and the landing
 * re-stow ({@link stowFleetCargo}, {@link stowLandedFleet}). Matthew
 * (2026-11-29): "fill escorts first to allow space for missions, which can
 * only store in your ship's cargo."
 *
 * ---------------------------------------------------------------------------
 * WHAT GOES INTO THE FLEET'S SPACE, AND WHAT DOES NOT
 * ---------------------------------------------------------------------------
 * Trade goods bought at an exchange, and goods COLLECTED in flight. Matthew
 * (2026-11-29): "Stuff you collect, like cargo from piracy and from
 * asteroid mining, is allowed to magically teleport to the rest of your
 * fleet." So:
 *
 *  - BOOTY and SCOOPED DEBRIS join the pool the moment they are taken,
 *    escorts first, exactly like an exchange buy, sized by the FLEET's free
 *    space (ship/fleet_holds.ts addToFlightFleet, from boarding_plugin's
 *    plunderCargo and asteroid_plugin's ScoopSystem).
 *  - A PIRATE boarding the disabled player takes from the whole pool
 *    (ship/fleet_holds.ts, npc_plunder_board.ts): with the escorts filled
 *    first, the player's own hold rarely carries the goods.
 *  - MISSION CARGO goes on the player's ship only. It lives under
 *    'mission:*' keys, which are never TradeGood keys, and this module
 *    refuses to write one into an escort hold even if handed one
 *    ({@link isMissionCargoKey}). Mission acceptance therefore keeps
 *    testing the player's own free space (mission_logic /
 *    MissionSession, which read the docked entity) — which is why the
 *    escorts fill first.
 *  - THE OUTFITTER never sees it. `outfitter_rules.freeMass` / `freeCargo`
 *    read only the docked ship's hull and installed outfits, so a mass
 *    expansion, a retool, or any freeCargo outfit is judged against the
 *    player's ship alone. Nothing here is wired into that context, and
 *    {@link shipFreeSpace} exists so callers that must stay ship-local
 *    have an obvious spelling for it.
 *
 * ---------------------------------------------------------------------------
 * WHERE THE CARGO PHYSICALLY LIVES
 * ---------------------------------------------------------------------------
 * In the escort's OWN `CargoComponent`. Escorts are carried as whole
 * serialized entities (spaceport/landed_escorts.ts) and saved that way
 * (nova_plugin/pilot/save_game.ts's SavedEscort), and CargoComponent is
 * serializer-registered, so escort cargo needs no new persisted shape and
 * no new save version: it rides inside the record that already exists.
 *
 * AN ESCORT THAT LEAVES TAKES A SHARE, not "its" goods (measured for a
 * release: 70 t in a 280 t fleet, the 50 t escort released, 58 t left).
 * In flight ship/fleet_holds.ts escortLeavesFleetCargo repacks the pool
 * when the player releases a cargo escort, and
 * escorts/fleet_cargo_members.ts does the same when one dies (measured:
 * the same proportion, the dead hold's share rounded up instead of down).
 * The released or dead escort's own CargoComponent is left
 * holding its share and goes with it.
 *
 * ONLY LANDED ESCORTS TRADE. The holds come from the client's landed
 * roster — escorts that put down on the same rock as the player, which
 * since Matthew's 2026-11-28 ruling is every escort that can land, on the
 * player's own landing tick (player_escort_plugin.ts, LANDING IS
 * INSTANT). The exception is a DISABLED escort, still in flight above the
 * port: that is SIMULATION state that every peer owns, and writing its
 * hold from a UI dialog would be a desync. An escort in another system is
 * not at the market at all. The roster is snapshotted when the exchange
 * opens, so an escort that touches down mid-visit (a disabled one that
 * recovered) joins the fleet on the next visit (deliberate: a working
 * trade session cannot grow a hold underneath itself).
 *
 * AND THIS LANDING'S HIRES TRADE AT ONCE. An escort HIRED at the bar
 * during this landing is still only a ship id on PendingEscortsComponent —
 * it has no entity until it spawns beside the player at lift-off — but
 * its hold joins the fleet the moment it is hired (Matthew 2026-11-28:
 * "After hiring an escort (e.g. terrapin), its cargo does not get added to
 * my fleet's available cargo until I depart" — that was this module's old
 * "documented gap", now closed). The hold is that hull's stock capacity
 * (its freeCargo plus its default outfits', which is what the lift-off
 * builds), the cargo-carrying rule is the same InherentAI 1 / 2 test, and
 * the goods wait in PendingEscortCargoComponent (pending_escorts.ts) until
 * client/fleet_insertion.ts's buildHiredEscort puts them aboard the escort
 * it builds — inside the same addEntity record, so every peer sees the
 * escort arrive loaded. A hire's hold comes AFTER the landed escorts' in
 * the fill and drain order ({@link collectPendingHireHolds}).
 *
 * WHO POOLS is unchanged by where the escort came from: the Bible's rule is
 * about "the player's escorts", and NovaJS applies it to hired and
 * captured escorts alike (the hangar's stored ships that come out as
 * escorts join the landed roster at the click, so they already counted).
 * The reference agrees for hires: wave 49's `cu90_a` read "Free: 100" in
 * flight from a 50 t hull and a HIRED AI 1 Kit Trader's 50 t
 * (docs/reference_experiments.md).
 *
 * DETERMINISM. Nothing here runs in the simulation. Holds are edited on
 * client-local roster entities while docked and are re-inserted with the
 * escort at lift-off through the normal addEntity input record, so every
 * peer sees the same escort with the same cargo. Cargo does not enter
 * `ShipPhysicsComponent`, so no mass changes (the original ignores cargo
 * mass too — shïp Mass is a fixed field).
 */

/**
 * The inherent AI types whose ships can carry cargo as player escorts, and
 * the class / entity tests built on them: shared with the simulation
 * (nova_plugin/ship/fleet_holds.ts, escorts/fleet_cargo_members.ts), which repacks the pool
 * when an escort leaves the fleet in flight.
 */
export { CARGO_ESCORT_AI_TYPES, carriesCargo, entityCarriesFleetCargo };

/** Mission cargo keys, which may never leave the player's own hold. */
export { isMissionCargoKey };

/**
 * One escort's hold in the fleet.
 *
 * `cargo` is the working copy the exchange edits; `entity` is the roster
 * entity it is committed back onto ({@link commitFleetHolds}) and is left
 * unset by unit tests, which only exercise the arithmetic.
 */
export interface FleetHold {
    /**
     * The escort's uuid — the tie-break for fill order. A hire of this
     * landing has none yet and is keyed `hire:<index>`.
     */
    uuid: string;
    /** Tons this escort can hold in total. */
    capacity: number;
    /** Working copy of the escort's CargoComponent. */
    cargo: Cargo;
    /** The landed-roster entity to commit back onto, when there is one. */
    entity?: Entity;
    /**
     * For a hire of this landing (no entity yet): the docked hull whose
     * PendingEscortCargoComponent holds it, and its index there.
     */
    pendingHire?: { hull: Entity, index: number };
}

/**
 * A trade session's whole fleet: the player's own working hold plus the
 * cargo-carrying escorts', holds sorted by uuid.
 *
 * `ship` is the same {@link TradeWorkingState} the solo exchange has
 * always edited, so every ship-local rule (mission cargo, the status
 * bar's Free readout, the outfitter) keeps reading exactly one hold.
 */
export interface FleetCargoState {
    ship: TradeWorkingState;
    holds: FleetHold[];
}

/** Whether this fleet has any cargo-carrying escort. */
export function hasCargoEscorts(state: FleetCargoState): boolean {
    return state.holds.length > 0;
}

/** Free tons in the PLAYER'S OWN hold — never the fleet's. */
export function shipFreeSpace(state: FleetCargoState): number {
    return freeCargoSpace(state.ship);
}

/** Free tons in one escort hold. */
export function holdFreeSpace(hold: FleetHold): number {
    return Math.max(0, hold.capacity - cargoUsed(hold.cargo));
}

/**
 * Total tons the whole fleet can hold. A hold below zero (the Mass Trick:
 * room rule `massTrick`) counts as none, never against the escorts' room.
 */
export function fleetCapacity(state: FleetCargoState): number {
    return state.holds.reduce((total, hold) => total
        + Math.max(0, hold.capacity), Math.max(0, state.ship.cargoCapacity));
}

/** Free tons across the whole fleet (the player's ship included). */
export function fleetFreeSpace(state: FleetCargoState): number {
    return state.holds.reduce((total, hold) => total + holdFreeSpace(hold),
        shipFreeSpace(state));
}

/** Tons of one commodity held anywhere in the fleet. */
export function fleetHeld(state: FleetCargoState, key: string): number {
    return state.holds.reduce((total, hold) => total + (hold.cargo.get(key) ?? 0),
        state.ship.cargo.get(key) ?? 0);
}

/**
 * The fleet's combined manifest, for display only (the exchange's
 * quantity column and its "Other cargo:" line). Keys appear in the
 * player's-ship-then-escorts order the holds are stored in, so the
 * rendered text is stable.
 */
export function fleetCargo(state: FleetCargoState): Cargo {
    const total: Cargo = new Map(state.ship.cargo);
    for (const hold of state.holds) {
        for (const [key, tons] of hold.cargo) {
            total.set(key, (total.get(key) ?? 0) + tons);
        }
    }
    return total;
}

/**
 * The most tons of a good the fleet could buy: limited by credits and by
 * FLEET free space. This is the quantity dialog's max and default — the
 * reference screenshot (trade_center/buy_quantity.png) prefills 390, the
 * fleet's free space, on a pilot whose own hold has 15 tons free.
 */
export function maxFleetBuyQuantity(state: FleetCargoState,
    good: TradeGood): number {
    if (!good.canBuy || good.price <= 0 || isMissionCargoKey(good.key)) {
        return 0;
    }
    const affordable = Math.floor(state.ship.credits.credits / good.price);
    return Math.max(0, Math.min(affordable, fleetFreeSpace(state)));
}

/** The tons of a good the fleet could sell here: the fleet-wide holding. */
export function maxFleetSellQuantity(state: FleetCargoState,
    good: TradeGood): number {
    if (!good.canSell) {
        return 0;
    }
    return Math.max(0, fleetHeld(state, good.key));
}

/** The player's own hold as the pool sees it (spaceport-side). */
function shipPoolHold(state: FleetCargoState): PoolHold {
    return { capacity: state.ship.cargoCapacity, cargo: state.ship.cargo };
}

/**
 * Puts the fleet's goods in the POOL'S SHAPE (nova_plugin/ship/fleet_pool.ts
 * stowPool): trade goods in the escorts' holds as far as they go, the
 * player's own hold keeping only the overflow and its mission cargo. Run
 * by the exchange when it checks the holds out (a hire's empty hold, or
 * an escort upgraded to a bigger hold, may leave the player's hold carrying what
 * an escort has room for) and after every sale.
 */
export function stowFleetCargo(state: FleetCargoState): void {
    stowPool(shipPoolHold(state), state.holds);
}

/**
 * Buys up to `quantity` tons into the fleet, clamped to what fits and is
 * affordable. Returns the tons bought.
 *
 * FILL ORDER (MEASURED, reference "Fleet cargo fill and drain order,
 * cargofirst"): the ESCORTS FIRST, in hold order (landed escorts by uuid,
 * then this landing's hires in hire order), the player's own hold last.
 * The original's "Free cargo space in your ship" stayed at the whole hull
 * until the escorts were full. Which escort fills first cannot be seen in
 * the original (it keeps one pool); the hold order is a deterministic
 * DECISION. Matthew (2026-11-29): "fill escorts first to allow space for
 * missions, which can only store in your ship's cargo."
 */
export function fleetBuyQuantity(state: FleetCargoState, good: TradeGood,
    quantity: number): number {
    const bought = Math.min(Math.floor(quantity),
        maxFleetBuyQuantity(state, good));
    if (bought <= 0) {
        return 0;
    }
    const added = addToPool(shipPoolHold(state), state.holds, good.key,
        bought);
    state.ship.credits.credits -= added * good.price;
    return added;
}

/**
 * One Buy click: TRADE_CLICK_TONS (10), or what the FLEET has room and
 * money for when that is less; it fills the escorts first like any
 * purchase.
 */
export function fleetBuy(state: FleetCargoState, good: TradeGood): number {
    return fleetBuyQuantity(state, good, TRADE_CLICK_TONS);
}

/**
 * Sells up to `quantity` tons out of the fleet. Returns the tons sold.
 *
 * DRAIN ORDER (MEASURED, as the fill): the player's own hold gets its space
 * back FIRST — it only ever holds the pool's overflow — and then the
 * escorts; and the freed escort space is taken up again by the overflow
 * of any OTHER good the player's hold still carries (stowFleetCargo), so
 * the ship's free space is max(0, pool - escort holds) whichever good was
 * sold (100 food + 20 medical in 200 t + 80 t of escorts: selling 30 food
 * read 190 t free in the ship, not 180).
 */
export function fleetSellQuantity(state: FleetCargoState, good: TradeGood,
    quantity: number): number {
    const sold = Math.min(Math.floor(quantity),
        maxFleetSellQuantity(state, good));
    if (sold <= 0) {
        return 0;
    }
    const taken = removeFromPool(shipPoolHold(state), state.holds, good.key,
        sold);
    state.ship.credits.credits += taken * good.price;
    return taken;
}

/**
 * One Sell click: TRADE_CLICK_TONS (10), or the fleet's whole holding
 * when that is less.
 */
export function fleetSell(state: FleetCargoState, good: TradeGood): number {
    return fleetSellQuantity(state, good, TRADE_CLICK_TONS);
}

// ─────────────────────────────────────────────────────────────────────────
// Wording (STR# 2002)
// ─────────────────────────────────────────────────────────────────────────

/** STR# 2002 index 198 — the solo quantity-column header. */
export const HEADER_IN_HOLD = 'In Hold:';
/** STR# 2002 index 197 — the same column once a fleet carries cargo. */
export const HEADER_IN_FLEET = 'In Fleet:';

/** The quantity column's header for this fleet. */
export function quantityColumnHeader(state: FleetCargoState): string {
    return hasCargoEscorts(state) ? HEADER_IN_FLEET : HEADER_IN_HOLD;
}

/**
 * The free-space readout: one line solo, and the reference's split pair
 * once cargo-carrying escorts are along (STR# 2002 363 + 364 / 365).
 */
export function freeSpaceLines(state: FleetCargoState): string[] {
    const tons = (amount: number) => `${amount} tons`;
    if (!hasCargoEscorts(state)) {
        return [`Free cargo space: ${tons(shipFreeSpace(state))}`];
    }
    return [
        `Free cargo space in your ship: ${tons(shipFreeSpace(state))}`,
        `Free cargo space in your fleet: ${tons(fleetFreeSpace(state))}`,
    ];
}

// ─────────────────────────────────────────────────────────────────────────
// Building the fleet from the landed-escort roster
// ─────────────────────────────────────────────────────────────────────────

/** A landed-roster entry, as spaceport/landed_escorts.ts keeps them. */
export interface FleetEscortEntry {
    /** The player ship uuid this escort belongs to. */
    player: string;
    uuid: string;
    entity: Entity;
}

/**
 * {@link entityCarriesFleetCargo} for a roster entry, additionally
 * skipping escorts belonging to another player (multiplayer rosters are
 * shared).
 */
export function escortCarriesFleetCargo(entry: FleetEscortEntry,
    playerUuid: string | undefined, shipData: ShipData | undefined): boolean {
    if (playerUuid !== undefined && entry.player !== playerUuid) {
        return false;
    }
    return entityCarriesFleetCargo(entry.entity, shipData);
}

/**
 * One ship's contribution to a fleet-wide readout: what it is carrying
 * and how much it could carry.
 */
export interface FleetMemberCargo {
    cargo?: ReadonlyMap<string, number>;
    capacity: number;
}

/**
 * The fleet's combined manifest and capacity, for the STATUS BAR's cargo
 * panel.
 *
 * RULING (Matthew): "'Free''s total in the status bar should include the
 * fleet." The references agree — trade_center/earth_trade_center.png
 * reads "Free: 390" beside a hull with 15 tons free, and
 * 390_medical_supplies.png (the same pilot, one purchase later) reads
 * "Med: 390" on that 15-ton hull. So both the per-commodity lines and the
 * free figure are fleet-wide, which is also the only way the player can
 * see what their freighters are hauling.
 *
 * Members are summed in the order given (the player's own ship first),
 * so the manifest's line order is stable. Mission cargo can only ever be
 * the player's own, so the "Special:" summary derived from this map is
 * unaffected by the fold.
 */
export function sumFleetCargo(members: readonly FleetMemberCargo[]):
    { cargo: Cargo, capacity: number } {
    const cargo: Cargo = new Map();
    let capacity = 0;
    for (const member of members) {
        // A hold below zero (the Mass Trick, room rule `massTrick`) holds
        // nothing, and must not eat into the escorts' room in the sum.
        capacity += Math.max(0, member.capacity);
        for (const [key, tons] of member.cargo ?? []) {
            if (tons > 0) {
                cargo.set(key, (cargo.get(key) ?? 0) + tons);
            }
        }
    }
    return { cargo, capacity };
}

/**
 * Builds the fleet's escort holds from the client's landed roster, in
 * uuid order. Each hold gets a WORKING COPY of the escort's cargo;
 * {@link commitFleetHolds} writes them back.
 *
 * An escort whose ship data cannot be loaded is skipped rather than
 * guessed at, so a data failure loses capacity instead of inventing it.
 * Repeated uuids collapse to one hold: two holds over one entity would
 * double-count its capacity and then fight over the commit.
 */
export async function collectFleetHolds(
    escorts: readonly FleetEscortEntry[],
    playerUuid: string | undefined,
    gameData: SimulationGameDataInterface): Promise<FleetHold[]> {
    const ordered = [...escorts].sort((a, b) => a.uuid < b.uuid ? -1
        : a.uuid > b.uuid ? 1 : 0);
    const holds: FleetHold[] = [];
    const seen = new Set<string>();
    for (const entry of ordered) {
        if (seen.has(entry.uuid)) {
            continue;
        }
        seen.add(entry.uuid);
        const shipId = entry.entity.components.get(ShipComponent)?.id;
        let shipData: ShipData | undefined;
        if (shipId !== undefined) {
            try {
                shipData = await gameData.data.Ship.get(shipId);
            } catch (e) {
                console.warn(`Fleet cargo: no ship data for ${shipId}:`, e);
            }
        }
        if (!escortCarriesFleetCargo(entry, playerUuid, shipData)) {
            continue;
        }
        holds.push({
            uuid: entry.uuid,
            capacity: await computeCargoCapacity(entry.entity, gameData),
            cargo: new Map(entry.entity.components.get(CargoComponent) ?? []),
            entity: entry.entity,
        });
    }
    return holds;
}

/**
 * The holds of the pilots hired at the bar this landing and committed onto
 * `hull` (PendingEscortsComponent), in hire order, each a WORKING COPY of
 * what the trade center already put aboard it (PendingEscortCargoComponent);
 * {@link commitFleetHolds} writes them back there.
 *
 * Capacity is the hull's STOCK capacity — freeCargo plus its default
 * outfits' (deriveShipOutfits), the loadout buildHiredEscort's escort gets
 * from ShipOutfitsProvider at lift-off — through the same
 * computeCargoCapacity the landed escorts use. A hire whose ship data
 * cannot be loaded is skipped, as for the roster.
 *
 * These come AFTER the roster's holds: the escorts already flying with
 * the player fill first, then the new hires, in the order they were hired.
 * The Bible is silent on the order (as for the roster's uuid order); hire
 * order is deterministic and is the order the lift-off builds them in.
 */
export async function collectPendingHireHolds(hull: Entity,
    gameData: SimulationGameDataInterface): Promise<FleetHold[]> {
    const holds: FleetHold[] = [];
    const hires = pendingHires(hull);
    for (const [index, hire] of hires.entries()) {
        const capacity = await pendingHireCapacity(hire, gameData);
        if (capacity === undefined) {
            continue;
        }
        holds.push({
            uuid: `hire:${index}`,
            capacity,
            cargo: hire.cargo,
            pendingHire: { hull, index },
        });
    }
    return holds;
}

/**
 * A hire's hold size, or undefined when it carries no cargo (a hull whose
 * InherentAI is not 1 or 2) or its ship data will not load. A fresh hire
 * is neither a bay fighter nor a mission ship, so the class is the whole
 * test.
 */
export async function pendingHireCapacity(hire: PendingHire,
    gameData: SimulationGameDataInterface): Promise<number | undefined> {
    let shipData: ShipData;
    try {
        shipData = await gameData.data.Ship.get(hire.shipId);
    } catch (e) {
        console.warn(`Fleet cargo: no ship data for hire ${hire.shipId}:`, e);
        return undefined;
    }
    if (!carriesCargo(shipData)) {
        return undefined;
    }
    const stub = new Entity()
        .addComponent(ShipComponent, { id: hire.shipId })
        .addComponent(OutfitsStateComponent, deriveShipOutfits(shipData));
    return computeCargoCapacity(stub, gameData);
}

// ─────────────────────────────────────────────────────────────────────────
// The hold LEASE
// ─────────────────────────────────────────────────────────────────────────
//
// The exchange snapshots the landed roster's holds when it opens and writes
// them back at Done, but the roster can CHANGE underneath it: settling the
// escort deals the player queued over the comm channel splices a SOLD
// escort out of the roster (spaceport/escort_deals.ts). When that
// settlement ran on every docked frame, nothing stopped it from happening
// to an escort whose hold was open — the exchange would then commit a hold
// onto an entity that is not on any roster, so the goods evaporated while
// the credits stayed spent.
//
// An open hold is therefore a LEASE on its escort: while the trade visit
// holds it, that escort's queued deals are frozen. The settlement now runs
// at lift-off (Leave), when every visit has released, so the lease is the
// invariant that keeps it safe to run at any point rather than a case
// that arises in play; the alternative (re-running the whole buy
// allocation against the shrunken fleet at commit time and refunding the
// overflow) charges the player for goods and then takes some back, which
// is a worse thing to have happen while they are looking at the screen.
//
// THE LEASE IS A PROPERTY OF THE LANDING'S TRANSACTION
// (spaceport/landed_transaction.ts: leaseFleetHolds / holdOpen), scoped to
// the trade visit's savepoint — committed with its release, discarded with
// its rollback, so a throw out of show() cannot leave it behind. It used to
// be a module-level registry, which was exactly one skipped close away from
// freezing an escort's sale for the rest of the session.

/**
 * Commits each hold's working cargo back onto its roster entity, so the
 * escort lifts off (and is saved) carrying it — or, for a hire of this
 * landing, onto the docked hull's PendingEscortCargoComponent, which the
 * lift-off puts aboard the escort it builds. Mission cargo is dropped
 * defensively: it must never ride an escort, whatever put it there.
 */
export function commitFleetHolds(holds: readonly FleetHold[]) {
    for (const hold of holds) {
        if (!hold.entity && !hold.pendingHire) {
            continue;
        }
        const cargo: Cargo = new Map();
        for (const [key, tons] of hold.cargo) {
            if (tons > 0 && !isMissionCargoKey(key)) {
                cargo.set(key, tons);
            }
        }
        if (hold.entity) {
            hold.entity.components.set(CargoComponent, cargo);
        } else if (hold.pendingHire) {
            setPendingHireCargo(hold.pendingHire.hull,
                hold.pendingHire.index, cargo);
        }
    }
}

/**
 * THE LANDING'S STOW: puts the landed fleet in the pool's shape
 * (nova_plugin/ship/fleet_pool.ts) as the player touches down, before the
 * landing pass picks up or delivers mission cargo and before any venue
 * reads the player's free space. Goods the player's hold carries while a
 * landed escort has room — a hire made last landing lifted off with an
 * empty hold, a captured freighter joined, an escort was upgraded to a
 * bigger hold — move into the escorts, so "Free cargo space in your ship",
 * the BBS's cargo test and a pickup all see the original's ship space.
 *
 * Client-side and pre-transaction: the docked ship and the landed escorts
 * are out of the simulation while docked, and the transaction is seeded
 * from the ship as this leaves it. A no-op with no cargo escorts.
 */
export async function stowLandedFleet(ship: Entity,
    escorts: readonly FleetEscortEntry[], playerUuid: string | undefined,
    gameData: SimulationGameDataInterface): Promise<void> {
    const cargo = ship.components.get(CargoComponent);
    if (!cargo || cargo.size === 0) {
        return;
    }
    const holds = await collectFleetHolds(escorts, playerUuid, gameData);
    if (holds.length === 0) {
        return;
    }
    const shipHold: PoolHold = {
        capacity: await computeCargoCapacity(ship, gameData),
        cargo: new Map(cargo),
    };
    stowPool(shipHold, holds);
    commitFleetHolds(holds);
    ship.components.set(CargoComponent, shipHold.cargo);
}

/**
 * A DOCKED Jettison Cargo's fleet half (the player's own hold is the
 * landing transaction's, emptied by missions/mission_transitions.ts
 * jettisonDockedCargo): every cargo escort on the landed roster and every
 * hire of this landing on `hull` loses its goods. MEASURED (reference
 * "Fleet cargo fill and drain order, cargofirst", cf_b): with 70 t aboard
 * two escorts and none in the ship, Jettison emptied the pool, the
 * escorts stayed. Synchronous, so `getShip` reads cached ship data (the
 * roster's classes are cached by the landing's own readouts); an escort
 * whose class is not cached is left alone rather than guessed at.
 */
export function jettisonLandedFleet(escorts: readonly FleetEscortEntry[],
    playerUuid: string | undefined, hull: Entity,
    getShip: (id: string) => ShipData | undefined): void {
    for (const entry of escorts) {
        const shipId = entry.entity.components.get(ShipComponent)?.id;
        const shipData = shipId !== undefined ? getShip(shipId) : undefined;
        if (escortCarriesFleetCargo(entry, playerUuid, shipData)
            && (entry.entity.components.get(CargoComponent)?.size ?? 0) > 0) {
            entry.entity.components.set(CargoComponent, new Map());
        }
    }
    for (const [index, hire] of pendingHires(hull).entries()) {
        if (hire.cargo.size > 0) {
            setPendingHireCargo(hull, index, new Map());
        }
    }
}
