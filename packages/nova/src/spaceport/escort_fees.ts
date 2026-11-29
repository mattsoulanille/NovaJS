import { ShipData } from 'novadatainterface/ship_data';
import { modifiedPrice, stellarShipPrice } from './price_mod.js';

/**
 * ============================================================================
 * What an escort costs and what it is worth — ONE place
 * ============================================================================
 *
 * Four numbers hang off an escort's CURRENT ship class, and they all live
 * here so that the bar, the comm dialog, the simulation, the daily debit at a
 * date advance and the player-info dialog's "Expenses:" line cannot disagree
 * about any of them:
 *
 *   {@link hirePrice}         the one-time fee to hire the pilot (the bar)
 *   {@link escortDailyFee}    the wage a HIRED escort draws every day
 *   {@link escortUpgradeCost} what upgrading it to its UpgradeTo class costs
 *   {@link escortSellValue}   what selling a CAPTURED escort pays
 *
 * A second copy of `price / 10` anywhere is a bug waiting to happen, because
 * the player would be shown one number and charged another.
 *
 * "CURRENT ship class" is the load-bearing part. Upgrading an escort
 * replaces its class in place (escort_deals.ts, at lift-off), and
 * because every one of these is a pure function of the class the escort is
 * flying right now, an upgrade automatically raises the wage, changes what
 * a further upgrade costs, and changes what the hull would sell for.
 * Nothing has to remember the price the escort was hired at — and the
 * payroll mirror (player_escort.ts's EscortPayrollComponent) stores
 * ship-class ids rather than a precomputed total for exactly the same
 * reason.
 *
 * It is also what makes the DEFERRAL cost nothing to model. An escort with
 * an upgrade queued is still flying its old hull, so it still draws its old
 * hull's wage and still quotes its old hull's upgrade price, with no
 * "pending" arithmetic anywhere: the day the deal settles, the class moves
 * and every figure moves with it.
 *
 * ---------------------------------------------------------------------------
 * THE BIBLE'S RULES, AND THE TWO ASSUMPTIONS
 * ---------------------------------------------------------------------------
 *
 * EVN Bible shïp (~:2661) gives three fields verbatim:
 *
 *   UpgradeTo     "If an escort ship of this type can be upgraded, this field
 *                  holds the ID of the ship type that it can be upgraded to.
 *                  Set to 0 or -1 if this ship class can't be upgraded."
 *   EscUpgrdCost  "The cost to upgrade an escort ship of this type to the next
 *                  more advanced version, as defined in the UpgradeTo field."
 *   EscSellValue  "The amount of cash the player gets for selling off a
 *                  captured escort of this type. If you input a number that's
 *                  less than or equal to zero here, Nova will default to 10%
 *                  of the ship's original cost."
 *
 * Those three are DATA, so they are exact. Verified against the real Nova
 * data and the original-hardware captures (see escort_fees_stock_test.ts):
 * hail/hail_escort.png's Terrapin (shïp nova:136) reads "Upgrade Cost:
 * 50,000 credits" and shïp 136's EscUpgrdCost is 50,000;
 * hail/hail_captured_escort.png's Pirate Viper (shïp nova:166, cost
 * 110,000, EscSellValue 0) reads "Sell Price: 11,000 credits", which is the
 * Bible's 10% default exactly.
 *
 * The two the Bible does NOT give are the HIRE fee and the DAILY WAGE:
 *
 *  - HIRE = a tenth of what the hull costs AT THIS STELLAR, floored: its
 *    Cost after the tech-level markdown and the ränk PriceMod, floored to a
 *    shop price (price_mod.ts's stellarShipPrice). MEASURED (reference
 *    "Hire fees and the tech-level markdown (hirefee)"): at New Ireland
 *    (TechLevel 5) a TechLevel-4 Cargo Drone (Cost 2,000) hires for 194, a
 *    TechLevel-3 Shuttle (10,000) for 940, a TechLevel-5 Lightning
 *    (250,000) for 25,000, and every fee is exactly a tenth of the same
 *    hull's Ship Price in the shipyard there. Where nothing marks a hull
 *    down this is the plain 10% the captures show
 *    (bar/hire_escort/select_escort.png's 200 cr Cargo Drone; a 300,000 cr
 *    Thunderhead hires for 30,000).
 *
 *  - DAILY WAGE = 1% of the hull's LIST Cost, floored. MEASURED (reference
 *    "Escort wages (R12), wave 37": 1% exactly for Costs from 1,000 to
 *    1,000,000, crew, Strength and mass playing no part; the stock Terrapin
 *    (Cost 150,000) draws 1,500 a day; and hirefee: Costs 12,345 and 99,999
 *    drew 123 + 999 = 1,122 a day, the same at New Ireland with a PriceMod
 *    50 rank, so neither the markdown nor PriceMod touches it). When it is
 *    charged (at the departure, or the escort defects) is escort_wages.ts's
 *    business.
 *
 * ---------------------------------------------------------------------------
 * WHERE ränk PriceMod APPLIES, AND WHERE IT DOES NOT
 * ---------------------------------------------------------------------------
 *
 * PriceMod discounts SHIPS at planets owned by the affiliated government —
 * ships and not outfitter items, per Matthew's ruling; price_mod.ts has the
 * evidence. Hiring is buying a ship's services, so:
 *
 *  - HIRING is a purchase made at a stellar, in the bar, with a stellar's
 *    owner to be favoured by — it takes the modifier, and always has
 *    (Extra Outfits' Spica Shipyard hires its free hulls' pilots for 0 cr).
 *  - The daily WAGE is drawn wherever the flock happens to be, including
 *    deep space where no stellar's rules apply; bending it by whatever rock
 *    the player last docked at would make the same escort cost different
 *    amounts on different days with nothing about the escort having changed.
 *  - UPGRADING and SELLING are AGREED over a comm channel in deep space and
 *    SETTLED as the player leaves the next spaceport (escort_deals.ts), so
 *    there are two stellars one could argue for and neither was involved
 *    when the price was quoted. They take the LIST price. The deciding
 *    reason is that the
 *    comm box shows the player a figure ("Upgrade Cost: 50,000 credits")
 *    before they commit, and bending it afterwards by whichever rock they
 *    happened to put down on would charge them something other than what
 *    they agreed to. OPEN: if the original is ever shown to apply the
 *    settling stellar's PriceMod, the fix is to pass one here and to quote
 *    the same number in the dialog.
 *
 * Passing a modifier is still possible (every function takes the same
 * optional argument) so that a different ruling on either is one argument
 * away rather than a rewrite — but the default, and what the comm dialog
 * and the settlement both use, is unmodified.
 *
 * Every function here is pure, total, and free of clocks and randomness,
 * so the display dialog quotes exactly what the simulation charges.
 */

/** The hire fee is this fraction of the (modified) ship price. */
export const ESCORT_HIRE_FRACTION = 0.10;

/** The daily wage is this fraction of the hull's list Cost (floored). */
export const ESCORT_DAILY_FRACTION = 0.01;

/**
 * EVN Bible shïp EscSellValue: a value <= 0 "will default to 10% of the
 * ship's original cost".
 */
export const ESCORT_SELL_DEFAULT_FRACTION = 0.10;

/**
 * The one-time fee to hire an escort: a tenth of what the hull costs at
 * this stellar, floored — its Cost after the docked stellar's tech-level
 * markdown and ränk PriceMod, floored to a shop price (price_mod.ts's
 * stellarShipPrice), i.e. exactly a tenth of the Ship Price the shipyard
 * next door quotes for it. Measured: see the module comment.
 *
 * The PriceMod half was MEASURED too (hirefee, New Ireland with the Knight
 * of Red Branch rank, PriceMod 50): every fee halved with the shipyard's
 * prices. So a rank that makes a hull free here makes hiring its pilot free
 * too — exactly what Extra Outfits' Spica Shipyard is for: the four
 * PriceMod-1 ranks its "Buy Station" outfit grants (extra-outfits:168-171,
 * gövt extra-outfits:302) compound to 1e-6 percent, so every hull the
 * station builds hires for 0 cr because the player already paid to
 * construct it.
 *
 * `stellarTechLevel` absent (a headless caller with no docked stellar)
 * means no markdown.
 *
 * (Defined here rather than in hire_escort.ts, which it used to live in, so
 * that the escort prices stay in one module without dragging PIXI and the
 * whole bar dialog into the simulation's import graph. hire_escort.ts
 * re-exports it, so the bar's own callers are unchanged.)
 */
export function hirePrice(ship: ShipData, priceMod?: number,
    stellarTechLevel?: number): number {
    return Math.floor(stellarShipPrice(ship.price, ship.techLevel,
        stellarTechLevel, priceMod) * ESCORT_HIRE_FRACTION + 1e-7);
}

/**
 * The WAGE an escort's pilot draws, per day, for as long as they fly with
 * the player: **1% of the hull's list Cost, floored** (measured: see the
 * module comment). A 320,000 cr Thunderhead costs 3,200 cr a day; a 12,345
 * cr hull 123. It is NOT a tenth of the hire fee — the fee is taken on the
 * stellar's marked-down price, the wage on the list Cost.
 *
 * This is the number the player-info dialog's "Expenses: N credits per day"
 * line reports (p_properties/general.png), the number the escort comm box's
 * "Pay: N credits per day" line reports (hail/hail_escort.png), and the
 * number a date advance actually debits — all of them through this function
 * (via daily_budget.ts's `dailyBudget` for the last two), so the quoted rate
 * and the charge cannot drift apart.
 *
 * ONLY A HIRED ESCORT DRAWS ONE. A captured hull is property, not an
 * employee (Matthew's spec: "captured: no daily salary"), so the payroll
 * sweep filters on provenance — player_escort_plugin.ts's `escortsOnPayroll`
 * — rather than this function returning zero for them.
 *
 * NOT PriceMod-adjusted by default (measured: a PriceMod-50 rank left the
 * wage at the full 1%); the parameter remains for a caller that wants a
 * shop's figure.
 *
 * ONE ARGUMENT, THE SHIP CLASS: an escort's fee follows its CURRENT hull, so
 * an escort upgraded to a bigger ship starts drawing the bigger wage with
 * nothing else to update.
 */
export function escortDailyFee(ship: ShipData, priceMod?: number): number {
    return Math.floor(
        modifiedPrice(ship.price, priceMod) * ESCORT_DAILY_FRACTION + 1e-7);
}

/**
 * The whole flock's daily wage bill: {@link escortDailyFee} summed over the
 * escorts on the player's payroll (nova_plugin/player/player_escort.ts's
 * EscortPayrollComponent holds their ship-class ids).
 *
 * A ship class the data set cannot produce is skipped rather than guessed
 * at, exactly as the shops skip an unloadable hull — better to undercharge
 * than to invent a fee.
 */
export function escortPayrollFee(shipIds: Iterable<string>,
    getShip: (id: string) => ShipData | undefined): number {
    let total = 0;
    for (const id of shipIds) {
        const ship = getShip(id);
        if (ship) {
            total += escortDailyFee(ship);
        }
    }
    return total;
}

/**
 * The ship class an escort of this class upgrades to, or null when it has
 * none. Both of the Bible's "can't be upgraded" sentinels (0 and -1) are
 * already normalized to null by the parser (novaparse ship_parse.ts), so
 * this is a plain read — it exists so that callers name a rule rather than
 * a field, and so the null-handling is documented in one place.
 */
export function escortUpgradeShip(ship: ShipData): string | null {
    return ship.escortUpgradeShip;
}

/**
 * What upgrading an escort of this class to {@link escortUpgradeShip}
 * costs (shïp EscUpgrdCost), or 0 when there is nothing to upgrade to.
 *
 * Never negative: a plug-in that authors a negative cost would otherwise
 * PAY the player to upgrade, on a path where the sim only ever checks
 * "can you afford it".
 */
export function escortUpgradeCost(ship: ShipData, priceMod?: number): number {
    if (ship.escortUpgradeShip === null) {
        return 0;
    }
    return Math.max(0, modifiedPrice(ship.escortUpgradeCost, priceMod));
}

/**
 * What selling a CAPTURED escort of this class pays (shïp EscSellValue),
 * with the Bible's own default applied: "If you input a number that's less
 * than or equal to zero here, Nova will default to 10% of the ship's
 * original cost."
 *
 * The default is taken on the ship's ORIGINAL cost — the Bible's word — so
 * it floors rather than rounds for the same reason modifiedPrice does: a
 * hull the player got for nothing must not sell for a credit.
 */
export function escortSellValue(ship: ShipData, priceMod?: number): number {
    if (ship.escortSellValue > 0) {
        return modifiedPrice(ship.escortSellValue, priceMod);
    }
    return Math.max(0, Math.floor(
        modifiedPrice(ship.price, priceMod) * ESCORT_SELL_DEFAULT_FRACTION));
}
