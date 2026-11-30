import { Cargo, cargoUsed } from './cargo_plugin.js';

/**
 * ============================================================================
 * The fleet's trade goods are ONE POOL (measured)
 * ============================================================================
 *
 * The original keeps a fleet's commodities as a single pool: the pilot
 * file holds one six-commodity cargo array (PlayerFileDataStruct 0x0004)
 * and nothing per escort, and every reading of the exchange fits that
 * (reference "Fleet cargo fill and drain order, cargofirst", 2026-11-29;
 * Kit Lancer 200 t + hired cargo escorts of 50 t and 30 t, pool read off
 * the "In Fleet:" column and the two free-space lines after every click):
 *
 *  - "Free cargo space in your ship" stayed at the ship's whole 200 t while
 *    the pool grew 70 -> 80 t (the escorts' 80 t), and only then fell with
 *    it (90 -> 190, 100 -> 180, 120 -> 160): the ESCORTS FILL FIRST and the
 *    player's own hold takes only the overflow.
 *  - Selling gave the space back to the ship first (100 food + 20 medical
 *    -> 90 food + 20 medical: ship 160 -> 170 -> ...), and with 70 food +
 *    20 medical aboard the ship read 190, i.e. the ship holds exactly the
 *    pool's overflow past the escorts, max(0, pool - escort holds), WHICHEVER
 *    commodity was sold. No hold "keeps" a commodity.
 *  - A RELEASED escort takes a proportional share of the pool with it, not
 *    "its" goods: 70 t of food in a 280 t fleet, the 50 t escort released,
 *    left 58 t (70 x 230 / 280 = 57.5).
 *
 * NovaJS keeps the goods in per-ship holds (each ship's CargoComponent, so
 * an escort's tons ride its serialized entity into a save; see
 * spaceport/fleet_cargo.ts), and keeps them in the POOL's shape with one
 * invariant: **trade goods sit in the escorts' holds as far as they go; the
 * player's own hold holds only the overflow** ({@link stowPool}). Then the
 * player's free space is exactly the original's ship line, and that space
 * is what mission cargo — which only the player's ship can carry — has to
 * fit in. Mission cargo ('mission:*' keys) never moves.
 *
 * These are pure functions over plain holds, shared by the exchange (a
 * client-side working copy) and the simulation (an escort released or lost
 * in flight). They iterate holds in the order given and keys in sorted
 * order, never Map insertion order, so every peer moves the same tons.
 */

/** One ship's hold, as the pool sees it. */
export interface PoolHold {
    /** Total tons the hold can carry. */
    capacity: number;
    /** What it carries (edited in place). */
    cargo: Cargo;
}

/** Mission cargo keys, which may never leave the player's own hold. */
export function isMissionCargoKey(key: string): boolean {
    return key.startsWith('mission:');
}

/** Free tons in one hold (never negative: an over-full prize is 0). */
export function poolHoldFree(hold: PoolHold): number {
    return Math.max(0, hold.capacity - cargoUsed(hold.cargo));
}

function addTons(cargo: Cargo, key: string, tons: number) {
    if (tons > 0) {
        cargo.set(key, (cargo.get(key) ?? 0) + tons);
    }
}

/** Takes up to `tons` of `key` out of `cargo`; returns the tons taken. */
function takeTons(cargo: Cargo, key: string, tons: number): number {
    const held = cargo.get(key) ?? 0;
    const taken = Math.min(Math.max(0, tons), held);
    if (taken <= 0) {
        return 0;
    }
    if (taken >= held) {
        cargo.delete(key);
    } else {
        cargo.set(key, held - taken);
    }
    return taken;
}

/** The trade-goods keys of `cargo`, sorted (mission cargo left out). */
function goodsKeys(cargo: Cargo): string[] {
    return [...cargo.keys()].filter(key => !isMissionCargoKey(key)).sort();
}

/**
 * Restores the invariant: moves the player's trade goods into the escorts'
 * free space, escorts in the order given, keys in sorted order. The ship
 * keeps only what does not fit (and all of its mission cargo).
 */
export function stowPool(ship: PoolHold, escorts: readonly PoolHold[]): void {
    for (const key of goodsKeys(ship.cargo)) {
        for (const hold of escorts) {
            const room = poolHoldFree(hold);
            if (room <= 0) {
                continue;
            }
            addTons(hold.cargo, key, takeTons(ship.cargo, key, room));
            if (!ship.cargo.has(key)) {
                break;
            }
        }
    }
}

/**
 * Adds up to `tons` of a trade good to the fleet: the escorts first (in the
 * order given), the player's own hold last. Returns the tons that fit.
 * Mission cargo is refused (it is the player's ship's alone).
 */
export function addToPool(ship: PoolHold, escorts: readonly PoolHold[],
    key: string, tons: number): number {
    if (isMissionCargoKey(key)) {
        return 0;
    }
    let left = Math.max(0, Math.floor(tons));
    for (const hold of [...escorts, ship]) {
        if (left <= 0) {
            break;
        }
        const into = Math.min(left, poolHoldFree(hold));
        addTons(hold.cargo, key, into);
        left -= into;
    }
    return Math.max(0, Math.floor(tons)) - left;
}

/**
 * Takes up to `tons` of a trade good out of the fleet: the player's own
 * hold first (it only holds the pool's overflow), then the escorts, the
 * last-filled first; then re-stows, so whatever space the sale freed in an
 * escort is taken up by the ship's overflow. Returns the tons taken.
 */
export function removeFromPool(ship: PoolHold, escorts: readonly PoolHold[],
    key: string, tons: number): number {
    let left = Math.max(0, Math.floor(tons));
    for (const hold of [ship, ...[...escorts].reverse()]) {
        if (left <= 0) {
            break;
        }
        left -= takeTons(hold.cargo, key, left);
    }
    stowPool(ship, escorts);
    return Math.max(0, Math.floor(tons)) - left;
}

/** The pool's trade goods: every hold's, summed (mission cargo left out). */
export function poolGoods(ship: PoolHold, escorts: readonly PoolHold[]): Cargo {
    const total: Cargo = new Map();
    for (const hold of [ship, ...escorts]) {
        for (const key of goodsKeys(hold.cargo)) {
            addTons(total, key, hold.cargo.get(key) ?? 0);
        }
    }
    return total;
}

/**
 * The tons of one trade good the fleet KEEPS when a hold of `leaving` tons
 * leaves a fleet of `total` tons (the player's own hold included): the
 * leaver takes `floor(held x leaving / total)` of it, its share of the
 * fleet's space ROUNDED DOWN, per commodity. MEASURED (cargofirst): 70 t
 * food, 50 of 280 leaving -> 58 (12.5 taken -> 12); food 21 / industrial
 * 14 / medical 35, 50 of 280 leaving -> 18 / 12 / 29 (3.75 / 2.5 / 6.25
 * taken -> 3 / 2 / 6; rounding the KEPT share to the nearest would have
 * left 17 food). Integer arithmetic, so every peer rounds alike.
 *
 * A DESTROYED escort (`how` 'lost') rounds the other way: the fleet keeps
 * `floor(held x (total - leaving) / total)`, so the dead hold's share is
 * rounded UP. MEASURED (backlog follow-up to cargofirst, blc_kill): food 21
 * / industrial 14 / medical 35, the 50 t escort of 280 destroyed -> 17 /
 * 11 / 28 (17.25 / 11.5 / 28.75 kept -> 17 / 11 / 28), where the release
 * rule gives 18 / 12 / 29.
 */
export function keptAfterLeaving(held: number, leaving: number,
    total: number, how: 'released' | 'lost' = 'released'): number {
    if (total <= 0 || leaving <= 0) {
        return held;
    }
    if (leaving >= total) {
        return 0;
    }
    if (how === 'lost') {
        return Math.floor(held * (total - leaving) / total);
    }
    return held - Math.floor(held * leaving / total);
}

/**
 * An escort hold LEAVES the fleet (released, or lost): the fleet keeps
 * {@link keptAfterLeaving} of each trade good, repacked escorts-first into
 * the holds that stay; the leaving hold is left carrying the rest, the
 * share it took. Mission cargo in the player's hold is untouched. A share
 * the remaining holds cannot take (only possible when mission cargo fills
 * the player's hold) goes with the leaver too, the highest key first.
 */
export function leavePool(ship: PoolHold, staying: readonly PoolHold[],
    leaving: PoolHold, how: 'released' | 'lost' = 'released'): void {
    const total = [ship, ...staying, leaving]
        .reduce((sum, hold) => sum + hold.capacity, 0);
    const goods = poolGoods(ship, [...staying, leaving]);
    const kept: Cargo = new Map();
    for (const [key, held] of goods) {
        addTons(kept, key,
            keptAfterLeaving(held, leaving.capacity, total, how));
    }
    // Empty every hold of trade goods, then pack the kept goods back.
    for (const hold of [ship, ...staying]) {
        for (const key of goodsKeys(hold.cargo)) {
            hold.cargo.delete(key);
        }
    }
    const share: Cargo = new Map();
    for (const key of [...kept.keys()].sort()) {
        const tons = kept.get(key) ?? 0;
        const stowed = addToPool(ship, staying, key, tons);
        addTons(share, key, (goods.get(key) ?? 0) - stowed);
    }
    for (const key of goods.keys()) {
        if (!kept.has(key)) {
            addTons(share, key, goods.get(key) ?? 0);
        }
    }
    for (const key of goodsKeys(leaving.cargo)) {
        leaving.cargo.delete(key);
    }
    for (const key of [...share.keys()].sort()) {
        addTons(leaving.cargo, key, share.get(key) ?? 0);
    }
}
