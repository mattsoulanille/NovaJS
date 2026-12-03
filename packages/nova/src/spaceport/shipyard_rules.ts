/**
 * The rules for buying a ship in the shipyard, per the EVN Bible's shïp
 * Cost field (~:2420):
 *
 *   "The cost of buying a ship is always the cost of the new ship minus
 *    25% of the original cost of your current ship and upgrades. (i.e.
 *    you always 'trade up' to a new ship)"
 *
 * plus the oütf persistence flag 0x0004 (~:1962): "This item stays with
 * you when you trade ships (persistent)".
 *
 * The original does not do what that sentence says for the outfits
 * (reference "Trade center at Schmoo, and the trade-in's outfits, wave
 * 12"): it credits 25% of the hull's price and 50% of the non-persistent
 * outfits' -- the outfits at the outfitter's own resale fraction. Cargo
 * and persistent outfits count for nothing.
 *
 * Pure logic; the Shipyard menu supplies the context. This is the
 * shipyard's counterpart to outfitter_rules.ts. See the JUDGMENT CALLS
 * block below for the points the measurements leave open.
 */
import { OutfitData } from 'novadatainterface/outfit_data';
import { ShipData } from 'novadatainterface/ship_data';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import {
    Cargo, CargoComponent, cargoUsed, makeShip, OutfitsStateComponent, ShipPhysicsComponent,
    WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import {
    ActiveRanksComponent, ControlBitsComponent,
    makeControlBitHooks, NCBParseError, NCBSetHooks, NCBSetOperation,
    parseNCBSet, runNCBSet, ShipChangeMode, commitActiveRanks,
} from '../nova_plugin/ncb/index.js';
import {
    PlayerShipSelector, CreditsComponent, DiscoveryAccess,
} from '../nova_plugin/player/index.js';
import {
    PendingEscortCargoComponent, PendingEscortsComponent,
} from './pending_escorts.js';
import { DeployedOutfitCounts } from './deployed_outfits.js';
import { ensurePlayerStateComponents } from './mission_session.js';
import { OUTFIT_RESALE_FRACTION, outfitPrice } from './outfitter_rules.js';
import { fateChooser } from './debug_odds_setting.js';
import {
    floorShopPrice, stellarShipPrice, techMarkdownPercent, UNMODIFIED_PRICE_MOD,
} from './price_mod.js';
import {
    CronDisplayOperators,
    outfitsAfterShipChange, PLAYER_STATE_COMPONENTS, resolveNumberedResource,
    setStringPrefix, systemDiscoveryOperators,
} from '../nova_plugin/missions/index.js';
import { RankData } from 'novadatainterface/rank_data';

/**
 * The fraction of the current HULL's price that is credited against the
 * new ship's price (EVN Bible ~:2421; the original, reference wave 12).
 */
export const SHIP_TRADE_IN_FRACTION = 0.25;

/**
 * The fraction of each traded-in (non-persistent) outfit's price credited
 * with it: the outfitter's resale fraction, 50%. Measured on the original
 * (reference "Trade center at Schmoo, and the trade-in's outfits, wave
 * 12"): Kit Mass Roomy 100 (100,000) with five 1,000-credit outfits trades
 * in for 27,500 = 25,000 + 2,500.
 */
export const SHIP_TRADE_IN_OUTFIT_FRACTION = OUTFIT_RESALE_FRACTION;

export interface ShipPurchaseContext {
    /** The hull the player is flying right now. */
    currentShip: ShipData;
    /** The outfits aboard the current ship: outfit id -> count. */
    outfits: ReadonlyMap<string, number>;
    /**
     * Already-loaded outfit data. An id this returns undefined for is
     * valued at 0 and treated as non-persistent — see JUDGMENT CALLS.
     * The Shipyard menu preloads every owned outfit before enabling
     * Buy, so that fallback should never fire in the real UI.
     */
    getOutfit(id: string): OutfitData | undefined;
    /** The player's credits (the working copy while docked). */
    credits: number;
    /**
     * Outfit id -> units the player owns that are NOT aboard the docked
     * ship: bay fighters still flying, or landed as escorts (see
     * spaceport/deployed_outfits.ts, the same provider the outfitter
     * uses). Absent or empty means everything owned is aboard.
     *
     * A trade-in hands the whole hull over, bays included, so any deployed
     * fighter would be left with no hangar to come home to — canBuyShip
     * refuses the purchase while one is out. See judgment call 8.
     */
    deployedCounts?: ReadonlyMap<string, number>;
    /**
     * The ränk PriceMod percentage in force at the docked stellar
     * (price_mod.ts). Absent means 100 -- prices unchanged. It scales the NEW
     * hull's price and, squared, the trade-in (judgment call 9).
     */
    priceMod?: number;
    /**
     * The docked stellar's TechLevel (spöb TechLevel). A new hull below it
     * is marked down 3% a level (price_mod.ts's stellarShipPrice; reference
     * "Hire fees and the tech-level markdown (hirefee)"). Absent means no
     * markdown.
     */
    stellarTechLevel?: number;
}

/*
 * JUDGMENT CALLS. The Bible states the trade-in in one sentence and the
 * original's measurements (25% of the hull + 50% of the outfits) leave
 * these open; each is decided here and pinned by a spec in
 * shipyard_rules_test.ts.
 *
 * 1. "upgrades" includes AMMUNITION outfits. Ammo rounds are ordinary
 *    oütf resources with a Cost, and the Bible draws no distinction, so
 *    each round is valued like any other outfit: at 50% on a trade, as
 *    selling it over the counter would pay. (Not measured for ammo.)
 *
 * 2. Both fractions are taken on the ORIGINAL (list) cost --
 *    OutfitData.price (outfitPrice: times the hull's Mass for 0x0200)
 *    and ShipData.price -- not on any depreciated value, and the SUM is
 *    floored once, not each outfit's share (the rounding of each part is
 *    not measured).
 *
 * 3. STOCK outfits count. The player's outfit list does not record
 *    which units arrived with the hull and which were bought, so every
 *    non-persistent outfit aboard is valued. This DOES double-count:
 *    a shïp's Cost is its price as sold, with the standard loadout
 *    already installed (see ShipData.freeSpace, "free outfit space with
 *    the ship's stock outfits already installed"). The simple uniform
 *    rule is kept anyway -- it is the only one expressible from the
 *    state the game actually keeps, and it errs in the player's favour
 *    rather than against them. The alternative (subtract the hull's
 *    ShipData.outfits from the valued set) is a one-line change flagged
 *    as a seam at the bottom of this file.
 *
 * 4. CLAMP AT ZERO. If the trade-in exceeds the new ship's price the
 *    purchase is free, not profitable: the shipyard never pays you to
 *    take a ship. The Bible is silent; this matches the common
 *    understanding of the original and avoids an infinite-money loop
 *    (buy expensive, trade down repeatedly).
 *
 * 5. PERSISTENT outfits (0x0004) are excluded from the trade-in
 *    valuation AND carried onto the new hull. You keep them, so you are
 *    not selling them, so they must not be paid for twice.
 *
 * 6. Persistence IGNORES the new hull's limits -- gun/turret
 *    hardpoints, free mass, and the outfit's own Max. This is forced by
 *    the stock data: the four Vell-os beams (oütf 221 Flower Of Spring
 *    and 224 Winter Tempest are fixed guns; 222 Summer Bloom and 223
 *    Autumn Petal are turrets) are persistent, cantSell, price 0 and
 *    mass 0, and are granted by the Vell-os plot rather than bought. A
 *    limit check would silently destroy plot-critical, unrebuyable
 *    items when the player trades into a hull with fewer hardpoints.
 *    The outfitter's own caps still prevent BUYING past a limit
 *    (outfitter_rules.ts); a granted item is allowed to exceed it.
 *    MEASURED for free mass (docs/reference_experiments.md, "Persistent
 *    heavy outfits across a ship purchase"): the original carried a
 *    Starbridge's 15 t Fed Cloaking Device onto an 8 t Shuttle and then a
 *    12 t Heavy Shuttle, no warning, no refusal, nothing dropped, leaving
 *    free mass negative (its outfitter reads "Available: 0 tons",
 *    outfitter.ts formatAvailableMass). Ship STORAGE swaps are different:
 *    there a persistent outfit with Mass stays on its hull (ship_storage.ts,
 *    the mass rule), since that hull is kept, not traded in.
 *
 * 7. An UNKNOWN outfit id (game data not loaded) is valued at 0 and
 *    treated as non-persistent. Valuing it would invent credits, and
 *    the menu preloads owned outfits before enabling Buy.
 *
 * 8. DEPLOYED FIGHTERS BLOCK THE TRADE. A player who lands with bay
 *    fighters out and trades hulls hands over the bay with the old ship,
 *    so those fighters have no hangar left. The two available answers
 *    were "let them be lost" (what falls out of doing nothing) and
 *    "refuse the trade"; the trade is refused.
 *
 *    Doing nothing is not merely lossy, it is inconsistent: the fighters
 *    are not in `outfits`, so they are never valued in the trade-in, yet
 *    the player is charged nothing for destroying them either. Worse, a
 *    new hull whose STANDARD LOADOUT happens to mount the same bay weapon
 *    would collect the returning fighters into ITS magazine
 *    (refundFighterToBay keys on the bay weapon id, not on the ship), so
 *    "trade into a carrier while your fighters are out" quietly moved a
 *    free complement onto the new ship. Refusing closes both.
 *
 *    It also matches how this file already treats player property that a
 *    trade would otherwise eat: mission cargo is never jettisoned
 *    (cargoForNewShip) and hired-but-unspawned escorts are carried across
 *    (CARRIED_COMPONENTS), both on the principle that shopping must not
 *    silently destroy something the player paid for.
 *
 *    Nothing DOWNSTREAM crashes if a fighter is stranded anyway (an older
 *    save, or a mission Dxxx that removes the bay — see the seam at the
 *    bottom of this file): bay_plugin's ReturnAI only needs the carrier
 *    entity, which still exists, and refundFighterToBay finds zero bays
 *    mounted, so the magazine capacity is zero and the fighter is absorbed
 *    on docking without a refund. The graceful-loss path is the fallback,
 *    not the plan.
 *
 * 9. THE TRADE-IN IS BENT BY THE STELLAR TOO -- TWICE. Measured (reference
 *    "Hire fees and the tech-level markdown (hirefee)"): the base pilot's
 *    Shuttle with its Light Blaster is worth 25% x 10,000 + 50% x 5,000 =
 *    5,000, and the shipyard offered 4,410 at New Ireland (the Shuttle's
 *    tech-level markdown there is 94%: 5,000 x 0.94^2 = 4,418), 1,100 there
 *    with a PriceMod-50 rank (0.47^2: 1,104) and 3,610 at Earth with a
 *    PriceMod-85 rank (0.85^2: 3,612), each floored to a shop price. So the
 *    current hull's price factor at this stellar (its markdown times the
 *    PriceMod) is applied to the valuation SQUARED. That is what the
 *    original does, odd as it reads; where nothing bends prices the
 *    valuation is the plain sum (wave 12's 27,500). Nothing can be farmed:
 *    the trade-in only ever offsets a purchase and is clamped at zero
 *    (judgment call 4), so it never pays out cash. (This replaces the old
 *    judgment call that PriceMod must not devalue the trade-in.)
 */

/** Whether this outfit survives a ship trade (oütf flag 0x0004). */
export function isPersistent(outfit: OutfitData | undefined): boolean {
    return outfit?.persistent ?? false;
}

/**
 * Splits the outfits aboard into the units that follow the player onto
 * the new hull (0x0004) and the units traded in with the old one.
 */
export function partitionOutfits(context: ShipPurchaseContext): {
    kept: Map<string, number>,
    tradedIn: Map<string, number>,
} {
    const kept = new Map<string, number>();
    const tradedIn = new Map<string, number>();
    for (const [id, count] of context.outfits) {
        if (count <= 0) {
            continue;
        }
        if (isPersistent(context.getOutfit(id))) {
            kept.set(id, count);
        } else {
            tradedIn.set(id, count);
        }
    }
    return { kept, tradedIn };
}

/**
 * What the player's current ship and its non-persistent outfits are
 * worth against a new hull: 25% of the hull's list price plus 50% of
 * every traded-in outfit's list price, floored to whole credits (the
 * original's, reference wave 12: 25,000 + 2,500 = 27,500 where NovaJS
 * said 26,250), then -- at a stellar that bends ship prices -- times the
 * current hull's price factor there SQUARED and floored to a shop price
 * (judgment call 9). Cargo and persistent (0x0004) outfits count for
 * nothing.
 */
export function tradeInValue(context: ShipPurchaseContext): number {
    const { tradedIn } = partitionOutfits(context);
    let outfits = 0;
    for (const [id, count] of tradedIn) {
        const outfit = context.getOutfit(id);
        // The "original cost" of an outfit flagged oütf 0x0200 is what it
        // cost ON THIS HULL -- its Cost times the current ship's Mass
        // (outfitter_rules' outfitPrice), which is what the player paid.
        outfits += (outfit ? outfitPrice(outfit, context.currentShip) : 0)
            * count;
    }
    const valuation = context.currentShip.price * SHIP_TRADE_IN_FRACTION
        + outfits * SHIP_TRADE_IN_OUTFIT_FRACTION;
    // Judgment call 9: the current hull's price factor here, squared.
    const factor = techMarkdownPercent(context.currentShip.techLevel,
        context.stellarTechLevel, context.currentShip.price) / 100
        * (context.priceMod ?? UNMODIFIED_PRICE_MOD) / 100;
    if (factor === 1) {
        return Math.floor(valuation);
    }
    return floorShopPrice(valuation * factor * factor);
}

/**
 * `newShip`'s asking price at this shipyard: its shïp Cost after the docked
 * stellar's tech-level markdown and ränk PriceMod, floored to a shop price
 * (price_mod.ts's stellarShipPrice). This is the figure the grid's "Ship
 * Price" line shows and the one shipPurchasePrice deducts the trade-in from,
 * so the display and the charge can never disagree.
 */
export function shipListPrice(newShip: ShipData,
    context: ShipPurchaseContext): number {
    return stellarShipPrice(newShip.price, newShip.techLevel,
        context.stellarTechLevel, context.priceMod);
}

/**
 * The credits the player is actually charged for `newShip`: its asking price
 * less the trade-in, never below zero (judgment call 4).
 */
export function shipPurchasePrice(newShip: ShipData,
    context: ShipPurchaseContext): number {
    return Math.max(0, shipListPrice(newShip, context) - tradeInValue(context));
}

export type ShipDenialReason = 'ownShip' | 'fightersDeployed' | 'credits';

export type ShipyardCheck =
    | { allowed: true }
    | { allowed: false, reason: ShipDenialReason, message: string };

/**
 * Units the player owns that are not aboard the ship being traded in —
 * bay fighters still flying or landed as escorts. Every such unit would
 * lose its hangar with the hull, so the total is all canBuyShip needs;
 * WHICH bay each fighter came from does not change the answer.
 */
export function deployedUnitCount(
    context: Pick<ShipPurchaseContext, 'deployedCounts'>): number {
    let deployed = 0;
    for (const count of context.deployedCounts?.values() ?? []) {
        if (count > 0) {
            deployed += count;
        }
    }
    return deployed;
}

/**
 * The original's own caption under a greyed Buy Ship for the class you
 * already fly: none. Measured (reference "Buy Ship on the class you fly",
 * 2026-11-28): a Shuttle pilot at Earth sees the Shuttle listed with Buy
 * Ship greyed, the price pane blank and no caption, Option held or not;
 * a click or an Option-click does nothing (no name prompt). The "used"
 * Shuttle (another shïp) and the Heavy Shuttle stay buyable.
 */
export const OWN_SHIP_MESSAGE = '';

/**
 * Whether `newShip` is the very class the player is flying: the same shïp
 * resource, so a sibling hull (the Heavy Shuttle to a Shuttle, a "used"
 * copy) is another class.
 */
export function isOwnShipClass(newShip: ShipData,
    context: Pick<ShipPurchaseContext, 'currentShip'>): boolean {
    return newShip.id === context.currentShip.id;
}

/**
 * Whether the player can buy `newShip` right now: not the class they
 * already fly (a trade-in of a hull for its twin; the original greys Buy
 * Ship for it, OWN_SHIP_MESSAGE), no bay fighters may be deployed
 * (judgment call 8 — the trade would hand over their hangar), and the
 * charge must not exceed the player's credits, so a trade can never drive
 * the balance negative. Ship storage's buy-and-keep (ship_storage.ts
 * canBuyAndKeep) is the one way to buy a second of your class.
 *
 * The class and fighter checks come first because they are structural:
 * coming back with more money does not make the trade possible, whereas
 * recalling the fighters does.
 */
export function canBuyShip(newShip: ShipData,
    context: ShipPurchaseContext): ShipyardCheck {
    if (isOwnShipClass(newShip, context)) {
        return { allowed: false, reason: 'ownShip', message: OWN_SHIP_MESSAGE };
    }
    if (deployedUnitCount(context) > 0) {
        return {
            allowed: false, reason: 'fightersDeployed',
            message: "You must recall your fighters before trading in "
                + "your ship!",
        };
    }
    const price = shipPurchasePrice(newShip, context);
    if (price > context.credits) {
        return {
            allowed: false, reason: 'credits',
            message: "You can't afford this ship!",
        };
    }
    return { allowed: true };
}

/**
 * The outfits the newly bought hull starts with: its own standard
 * loadout (shïp StandardOutfits, which ShipData exposes as `outfits`)
 * plus every persistent unit carried over from the old ship. Counts add
 * where both supply the same outfit.
 *
 * Returned in OutfitsStateComponent's shape so the caller can set it
 * directly. Setting it matters: ShipOutfitsProvider only derives the
 * stock loadout when the component is ABSENT, so a carried-over outfit
 * has to be merged with the stock list here rather than added later.
 */
export function outfitsForNewShip(newShip: ShipData,
    context: ShipPurchaseContext): Map<string, { count: number }> {
    const merged = new Map<string, { count: number }>();
    for (const [id, count] of Object.entries(newShip.outfits)) {
        if (count > 0) {
            merged.set(id, { count });
        }
    }
    for (const [id, count] of partitionOutfits(context).kept) {
        const existing = merged.get(id);
        merged.set(id, { count: (existing?.count ?? 0) + count });
    }
    return merged;
}

/**
 * The cargo hold the new ship starts with.
 *
 * The original (reference_experiments "Cargo into a smaller hold (R11),
 * wave 40") neither refuses nor questions the sale: a 20 t hull bought
 * with 100 t food + 50 t industrial aboard kept 13 t + 6 t. Every
 * commodity is scaled by the same fraction, capacity / load, and floored
 * on its own, so a ton or two may stay free. Junk scales like a
 * commodity.
 *
 * MISSION cargo ("mission:" keys) is never dropped -- losing it would
 * fail a mission as a side effect of shopping -- so it is taken off the
 * capacity first and the commodities share what is left (GUESS: the
 * reference run carried no mission cargo). A hold packed with mission
 * freight can therefore still end up over capacity. Each key's share is
 * computed from the totals alone, so nothing depends on Map order.
 */
export function cargoForNewShip(cargo: Cargo, newCapacity: number): Cargo {
    const result = new Map(cargo);
    if (cargoUsed(result) <= newCapacity) {
        return result;
    }
    let missionLoad = 0;
    let ordinaryLoad = 0;
    for (const [key, tons] of result) {
        if (key.startsWith('mission:')) {
            missionLoad += tons;
        } else {
            ordinaryLoad += tons;
        }
    }
    const room = Math.max(0, newCapacity - missionLoad);
    for (const [key, tons] of cargo) {
        if (key.startsWith('mission:')) {
            continue;
        }
        const kept = Math.floor(tons * room / ordinaryLoad);
        if (kept > 0) {
            result.set(key, kept);
        } else {
            result.delete(key);
        }
    }
    return result;
}

/**
 * The player-scoped components that follow the player onto a newly
 * bought hull. Everything ship-scoped or derived (ShipData, physics,
 * weapons, shield/armor/fuel/ionization, animation) is deliberately
 * absent so the providers rebuild it for the new ship -- which is also
 * what makes the new hull arrive fully repaired and fuelled.
 *
 * Credits, outfits and cargo are NOT listed: each is transformed by the
 * purchase rather than copied, so buildPurchasedShip sets them itself.
 */
export const CARRIED_COMPONENTS: readonly Component<any>[] = [
    // The pilot's own state, shared with the in-flight change of ship
    // (nova_plugin/missions/mission_ship_change.ts, where each entry's
    // reason is recorded).
    ...PLAYER_STATE_COMPONENTS,
    // Escorts hired at the bar THIS landing, not yet spawned (they spawn
    // at liftoff, browser.ts). Buying a ship between hiring and lifting
    // off must not discard them - the hire fee is already paid. (Review
    // round 6 finding; the loss predated the shipyard-economy rework.)
    // Docked-only: the lift-off pops it before the hull is encoded.
    PendingEscortsComponent,
    // ... and those hires' holds, which the trade center may already have
    // filled (pending_escorts.ts): the goods are paid for too.
    PendingEscortCargoComponent,
];

/**
 * The purchase context describing an entity as it stands: the hull it
 * flies, the outfits aboard and the credits it holds.
 *
 * `currentShip` must be the ShipData for the entity's OWN ShipComponent
 * -- after a purchase that is the ship just bought, not the one traded
 * in, which is what makes a second trade in the same visit price
 * correctly.
 *
 * `deployedCounts` is the provider the spaceport hands every venue
 * (spaceport/deployed_outfits.ts). It is resolved against the ids this
 * entity owns, because a flying fighter names only its bay weapon and has
 * to be attributed back to one of the player's ammo outfits -- the same
 * resolution the Outfitter's makeContext does.
 */
export function purchaseContextFrom(entity: Entity, currentShip: ShipData,
    getOutfit: (id: string) => OutfitData | undefined,
    deployedCounts?: DeployedOutfitCounts,
    priceMod?: number, stellarTechLevel?: number): ShipPurchaseContext {
    const outfitsState = entity.components.get(OutfitsStateComponent);
    const outfits = new Map([...outfitsState ?? []].map(
        ([id, { count }]) => [id, count]));
    return {
        currentShip,
        outfits,
        getOutfit,
        credits: entity.components.get(CreditsComponent)?.credits ?? 0,
        deployedCounts: deployedCounts?.(outfits.keys()),
        priceMod,
        stellarTechLevel,
    };
}

/** The new hull's hold: its own capacity plus freeCargo from its outfits. */
export function newShipCargoCapacity(newShip: ShipData,
    outfits: ReadonlyMap<string, { count: number }>,
    context: Pick<ShipPurchaseContext, 'getOutfit'>): number {
    let capacity = newShip.physics.freeCargo;
    for (const [id, { count }] of outfits) {
        capacity += (context.getOutfit(id)?.physics.freeCargo ?? 0) * count;
    }
    return Math.max(0, capacity);
}

/**
 * Builds the entity the player flies away in after buying `newShip`,
 * given the entity they arrived in. Charges the trade-up price, carries
 * the player-scoped state across, merges persistent outfits into the new
 * hull's stock loadout and moves the cargo that still fits.
 *
 * Callers must have checked canBuyShip first -- this charges
 * unconditionally, and would drive credits negative for an unaffordable
 * ship.
 *
 * The old entity is left untouched, so a caller that abandons the
 * purchase still has a valid ship.
 */
export function buildPurchasedShip(oldShip: Entity, newShip: ShipData,
    context: ShipPurchaseContext): Entity {
    const price = shipPurchasePrice(newShip, context);
    const outfits = outfitsForNewShip(newShip, context);
    return buildShipEntity(oldShip, newShip, outfits, context.credits - price,
        context.getOutfit);
}

/**
 * The lookups a shïp OnRetire / OnPurchase set string resolves its
 * numbered references through — MissionUniverse's, in the real shipyard.
 * Every one is optional: without them a Gxxx/Kxxx/Xxxx number is read
 * under the writing plug-in's own prefix, the documented no-id-space
 * behaviour everywhere else.
 */
export interface TradeSetStringLookups {
    outfitExists?(globalId: string): boolean;
    getRank?(globalId: string): RankData | undefined;
    systemExists?(globalId: string): boolean;
    discovery?: DiscoveryAccess;
    /** `Qxxx` / `Mxxx` / `Nxxx` / `Txxx` / `Pxxx` (the landing's
     * transaction's, LandedTransaction.setStringOperators); absent, each
     * is reported unimplemented. None in stock or the bundled plug-ins. */
    operators?: CronDisplayOperators;
}

/**
 * The set-string operators a hull that is KEPT skips (KeptHulls): every
 * one that adds or removes items or changes the ship itself. Matthew
 * (2026-11-30): "just run anything that doesn't add / remove items when
 * swapping the ship out." From the Bible's operator list (~:212):
 *
 *   SKIPPED  Gxxx grant outfit, Dxxx remove outfit: a hull's OnPurchase
 *            mints or consumes items (arpia's Illyana `g520 g520` Bay
 *            Tokens, its Subarashii `d517 d517 g517 g517`, Extra Outfits'
 *            hull kits `D563`...), and a swap would mint them again on
 *            every round trip. Cxxx / Exxx / Hxxx change the player's
 *            ship, which a swap has just done.
 *   RUN      bits (set / clear / toggle) and R(...) (an R whose pick is a
 *            skipped operator does nothing); Kxxx / Lxxx ranks; Xxxx
 *            explore; Pxxx sound; and, as far as a trade runs them (see
 *            runShipTradeSetStrings), Axxx / Fxxx / Sxxx missions, Mxxx /
 *            Nxxx moves, Qxxx leave, Txxx rename, Yxxx / Uxxx stellars.
 *
 * The set-string language has no credits, cargo or ammunition operator.
 * Census of every loaded hull (stock and the plug-ins seen, 2026-11-30):
 * OnPurchase uses bit sets, Gxxx and Dxxx; OnRetire only clears bits.
 */
export const SWAP_SKIPPED_SET_HOOKS = [
    'grantOutfit', 'removeOutfit', 'changeShip',
] as const satisfies readonly (keyof NCBSetHooks)[];

/**
 * Which of a trade's two hulls the pilot still OWNS afterwards: its string
 * then runs without SWAP_SKIPPED_SET_HOOKS. A hangar swap keeps both (the
 * outgoing hull is stored or flies escort; the incoming one was owned
 * already), and a buy-and-keep keeps the retired one. A real purchase or
 * sale keeps neither and runs everything.
 */
export interface KeptHulls {
    retired?: boolean;
    bought?: boolean;
}

/**
 * A hangar swap (ship_storage.ts): the outgoing hull's OnRetire, then the
 * incoming hull's OnPurchase, both without the operators that add or
 * remove items (SWAP_SKIPPED_SET_HOOKS). So a bit that means "is flying
 * an X" (arpia's Subarashii b20219-21, Illyana b20222-24) is cleared when
 * the X is put away and set again when it is taken out.
 */
export function runShipSwapSetStrings(entity: Entity,
    outgoing: ShipData | undefined, incoming: ShipData | undefined,
    lookups: TradeSetStringLookups = {}): void {
    runShipTradeSetStrings(entity, outgoing, incoming, lookups,
        { retired: true, bought: true });
}

/**
 * The bits a hull's OnPurchase sets with PLAIN TOP-LEVEL `bxxx` terms, in
 * the order written, for re-asserting them after a stored ship's sale
 * (runStoredShipSaleSetStrings). Everything else in the string is left
 * out:
 *
 *   - `!bxxx` / `^bxxx`, and a set that a later plain `!bxxx` / `^bxxx` of
 *     the same bit in the same string undoes (`b5 !b5` leaves b5 clear on
 *     purchase, so there is nothing to re-assert);
 *   - `R(...)`, even `R(b1 b2)`: re-rolling it could set the bit the
 *     purchase did not pick; and a set that a LATER `R(...)` might have
 *     cleared or toggled (`b5 R(!b5 b6)`) is not re-asserted either;
 *   - every other operator (Gxxx, Dxxx, ranks, missions, moves...).
 *
 * Census (SWAP_SKIPPED_SET_HOOKS's, 2026-11-30): OnPurchase strings use
 * only bit sets, Gxxx and Dxxx, so no loaded hull has an `R(`, a `!b` or a
 * `^b` there and the first two exclusions are only for safety. A string
 * that does not parse gives no bits (the purchase itself would have warned
 * and run nothing).
 */
export function purchaseBitSets(ship: ShipData): number[] {
    if (!ship.onPurchase) {
        return [];
    }
    let operations;
    try {
        operations = parseNCBSet(ship.onPurchase);
    } catch (error) {
        if (error instanceof NCBParseError) {
            return [];
        }
        throw error;
    }
    const bits = new Set<number>();
    const undo = (operation: NCBSetOperation) => {
        if (operation.type === 'clear' || operation.type === 'toggle') {
            bits.delete(operation.bit);
        } else if (operation.type === 'random') {
            operation.choices.forEach(undo);
        }
    };
    for (const operation of operations) {
        if (operation.type === 'set') {
            bits.add(operation.bit);
        } else {
            undo(operation);
        }
    }
    return [...bits];
}

/**
 * The SALE OF A STORED SHIP (the hangar's Sell, ship_storage sellStored):
 * the sold class's OnRetire in full, as a trade-in runs it, then the bits
 * the FLOWN class's OnPurchase sets (purchaseBitSets) set again, and
 * nothing else of that string. Matthew (2026-11-30). Plug-in hulls share
 * "flying an X" bits (arpia's ten Hayai variants all set b20206 and clear
 * it on retire; Subarashii 420 and its ;sp twin 500 share b20219), so
 * selling a stored Hayai while flying another cleared the flown one's bit
 * and hid the Hayai Blaster until the next swap or purchase.
 *
 * Nothing runs when the sold class has no OnRetire: no bit was cleared,
 * so there is nothing to put back. The bits are written as a NEW set (the
 * new hull may share ControlBitsComponent with the old one).
 */
export function runStoredShipSaleSetStrings(entity: Entity,
    sold: ShipData, flown: ShipData | undefined,
    lookups: TradeSetStringLookups = {}): void {
    if (!sold.onRetire) {
        return;
    }
    runShipTradeSetStrings(entity, sold, undefined, lookups);
    const reassert = flown ? purchaseBitSets(flown) : [];
    if (reassert.length) {
        const bits = new Set(entity.components.get(ControlBitsComponent) ?? []);
        reassert.forEach(bit => bits.add(bit));
        entity.components.set(ControlBitsComponent, bits);
    }
}

/**
 * Runs the two shïp set strings a shipyard trade fires, ON THE NEW ENTITY
 * (`bought` is the class it is; `retired` the class traded in). Either may
 * be absent: the hangar's sale of a stored ship buys nothing (it runs
 * through runStoredShipSaleSetStrings). A hull named in `kept` runs its
 * string without the operators that add or remove items
 * (SWAP_SKIPPED_SET_HOOKS): a buy-and-keep's
 * stored hull, and both hulls of a hangar swap (runShipSwapSetStrings).
 *
 *   OnRetire    "Control bit set expression, evaluated when you sell a
 *               ship of this type and/or replace it with a captured ship"
 *               (EVN Bible ~:2639) — a trade-in sells the current hull.
 *   OnPurchase  "Control bit set expression. Leave blank if unused."
 *               (~:2598), on the hull just bought.
 *
 * In that order, retiring before buying: stock nova:377 "Pegasus;rogue"
 * sets b4322 on purchase and clears it on retire, and a plug-in whose
 * purchase bit is shared between hulls (ShipVariants v2's b20289-91) would
 * otherwise have the new hull's set undone by the old hull's clear. Each
 * string runs under its own class's writer prefix. 171 stock hulls set
 * `b8888` on purchase, which crön nova:222 ("Advanced Pirate news") and
 * the second-hand hulls' AppearOn test; arpia gates its own upgrade
 * outfits (arpia:511-518) on its OnPurchase bits.
 *
 * Run through makeControlBitHooks rather than a MissionSession: the
 * shipyard prices and charges from the LIVE entity at the click
 * (credit_commit.ts), so there is no working copy to thread the strings
 * through, and the purchase must stay synchronous. That covers bit ops,
 * Gxxx/Dxxx, Kxxx/Lxxx, Xxxx and R(); an Sxxx/Axxx/Fxxx in a shïp string
 * (none in stock or the bundled plug-ins) is reported as unimplemented
 * by ncb.ts's missingHook. The bits are written back as a NEW set: the
 * purchase shares ControlBitsComponent by reference with the old entity
 * (CARRIED_COMPONENTS), and the traded-in hull must stay as it was.
 */
export function runShipTradeSetStrings(entity: Entity,
    retired: ShipData | undefined, bought: ShipData | undefined,
    lookups: TradeSetStringLookups = {},
    kept: KeptHulls = {}): void {
    const bits = new Set(entity.components.get(ControlBitsComponent) ?? []);
    const outfits = new Map([...entity.components.get(OutfitsStateComponent)
        ?? []].map(([id, { count }]) => [id, count]));
    const ranks = new Set(entity.components.get(ActiveRanksComponent) ?? []);
    const rankExists = lookups.getRank
        && ((id: string) => lookups.getRank!(id) !== undefined);
    const run = (expression: string, ship: ShipData, keptHull?: boolean) => {
        if (!expression) {
            return;
        }
        const prefix = setStringPrefix(ship);
        try {
            // Player-local, like the outfitter's: only the resulting
            // state reaches the simulation, so plain randomness is fine
            // for R(a b).
            const hooks = makeControlBitHooks(bits, {
                outfits,
                resolveId: id => resolveNumberedResource(
                    id, prefix, lookups.outfitExists),
            }, {
                active: ranks,
                resolveId: id => resolveNumberedResource(id, prefix, rankExists),
                getRank: id => lookups.getRank?.(id),
            }, systemDiscoveryOperators(lookups.discovery, prefix,
                lookups.systemExists));
            const ops = lookups.operators;
            if (ops?.leaveStellar) {
                hooks.leaveStellar = id => ops.leaveStellar!(id, prefix);
            }
            if (ops?.moveToSystem) {
                hooks.moveToSystem = (id, keep) => ops.moveToSystem!(
                    resolveNumberedResource(id, prefix, lookups.systemExists),
                    keep);
            }
            if (ops?.renameShip) {
                hooks.renameShip = id => ops.renameShip!(id, prefix);
            }
            if (ops?.playSound) {
                hooks.playSound = id => ops.playSound!(id, prefix);
            }
            if (keptHull) {
                // Silenced, not left unwired: an unwired hook warns
                // "not implemented", and an R(...) still makes its pick.
                for (const name of SWAP_SKIPPED_SET_HOOKS) {
                    hooks[name] = () => { };
                }
            }
            // R(a b) follows the debug "Fate" (debug_odds_setting.ts).
            runNCBSet(expression, hooks, fateChooser(Math.random));
        } catch (error) {
            if (error instanceof NCBParseError) {
                console.warn(`Bad shïp set string on ${ship.id}:`, error);
                return;
            }
            throw error;
        }
    };
    if (retired) {
        run(retired.onRetire, retired, kept.retired);
    }
    if (bought) {
        run(bought.onPurchase, bought, kept.bought);
    }

    entity.components.set(ControlBitsComponent, bits);
    commitActiveRanks(entity, ranks, id => lookups.getRank?.(id));
    const previous = entity.components.get(OutfitsStateComponent);
    const live = [...outfits].filter(([, count]) => count > 0);
    const outfitsChanged = !previous || previous.size !== live.length
        || live.some(([id, count]) => previous.get(id)?.count !== count);
    if (outfitsChanged) {
        entity.components.set(OutfitsStateComponent,
            new Map(live.map(([id, count]) => [id, { count }])));
        // Re-derived from the new outfits (see spaceport.ts).
        entity.components.delete(WeaponsStateComponent);
        entity.components.delete(ShipPhysicsComponent);
    }
}

/**
 * The hull-swap common to a shipyard purchase and a mission set string's
 * ship change: a fresh entity of class `newShip` carrying the player-scoped
 * state (CARRIED_COMPONENTS), the given outfits and credits, and as much of
 * the old hold as fits. See buildPurchasedShip for the contract; the old
 * entity is left untouched. Also the hangar's (ship_storage.ts), which
 * then puts its own pooled hold and the stored fuel on the result.
 */
export function buildShipEntity(oldShip: Entity, newShip: ShipData,
    outfits: Map<string, { count: number }>, credits: number,
    getOutfit: (id: string) => OutfitData | undefined): Entity {
    const entity = makeShip(newShip);

    entity.components.set(PlayerShipSelector, undefined);
    const multiplayerData = oldShip.components.get(MultiplayerData);
    if (multiplayerData) {
        entity.components.set(MultiplayerData, multiplayerData);
    }
    for (const component of CARRIED_COMPONENTS) {
        const value = oldShip.components.get(component);
        if (value !== undefined) {
            entity.components.set(component, value);
        }
    }
    // Set explicitly: ShipOutfitsProvider only derives the stock loadout
    // when the component is ABSENT, so a carried-over persistent outfit
    // has to be merged with the stock list here rather than added later.
    entity.components.set(OutfitsStateComponent, outfits);
    entity.components.set(CargoComponent, cargoForNewShip(
        oldShip.components.get(CargoComponent) ?? new Map(),
        newShipCargoCapacity(newShip, outfits, { getOutfit })));
    entity.components.set(CreditsComponent, { credits });
    // Safety net for state an older save never carried.
    ensurePlayerStateComponents(entity);
    return entity;
}

/**
 * How a Cxxx / Exxx / Hxxx ship change treats the player's outfits: the
 * three names ncb.ts's parser produces for the C/E/H letters, defined
 * there (with the Bible text) and re-exported here for the venues.
 */
export type { ShipChangeMode } from '../nova_plugin/ncb/index.js';

/**
 * The outfits aboard after a Cxxx/Exxx/Hxxx ship change: defined beside
 * the in-flight change of ship (nova_plugin/missions/mission_ship_change.ts),
 * which shares it, and re-exported for the venues.
 */
export { outfitsAfterShipChange };

/**
 * Builds the entity the player is in after a mission set operator changed
 * their ship to `newShip` (Cxxx / Exxx / Hxxx — see ShipChangeMode). No
 * price and no trade-in: the credits are carried over as they stand on
 * `oldShip`, and the outfits are what outfitsAfterShipChange says. The old
 * entity is left untouched, as in buildPurchasedShip.
 *
 * `outfits` is the caller's CURRENT view of the player's outfits — for the
 * outfitter that is its mission session's working copy, which is ahead of
 * the entity's component mid-visit (the permit whose OnPurchase is running
 * has just been bought).
 *
 * The new class's OnPurchase and the old one's OnRetire are deliberately
 * NOT run: the Bible ties those to buying/selling/capturing (shïp
 * OnPurchase ~:2598, OnRetire ~:2639), and a mission handing the player a
 * ship is none of those.
 */
export function buildChangedShip(oldShip: Entity, newShip: ShipData,
    outfits: ReadonlyMap<string, number>,
    getOutfit: (id: string) => OutfitData | undefined,
    mode: ShipChangeMode): Entity {
    return buildShipEntity(oldShip, newShip,
        outfitsAfterShipChange(newShip, outfits, getOutfit, mode),
        oldShip.components.get(CreditsComponent)?.credits ?? 0, getOutfit);
}

/**
 * Every shïp class a set string could change the player to: defined with
 * the warm-up that uses it (change_ship_targets.ts), re-exported here for
 * the outfitter.
 */
export { changeShipTargets } from './change_ship_targets.js';
