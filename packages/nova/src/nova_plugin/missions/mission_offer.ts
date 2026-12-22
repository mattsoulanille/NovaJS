import { MissionData } from 'novadatainterface/mission_data';
import { isInhabited, isPort } from '../core/index.js';
import { MissionContext } from './mission_context.js';
import { setStringPrefix } from './mission_ids.js';
import { resolveShipObjective } from './mission_ship_logic.js';
import { ShipObjective } from '../player/index.js';
import { matchesStellarRef, StellarInfo, stellarVisible } from './mission_stellar.js';
import { MAX_ACTIVE_MISSIONS } from '../player/index.js';

/**
 * Offer resolution: freezing a mïsn's random destination and cargo
 * choices into a concrete MissionOffer (as EV Nova does at offer time) and
 * re-checking whether it can be accepted. Split out of mission_logic.ts.
 */

/**
 * A concrete offer: the mission with its random choices (destination,
 * cargo) already frozen, ready to show and accept.
 */
export interface MissionOffer {
    data: MissionData;
    travelPlanet: string | null;
    returnPlanet: string | null;
    /** Resolved cargo type (0-255) or -1. A type with cargoQty 0 is a
     * cargo that weighs nothing (a passenger). */
    cargoType: number;
    cargoQty: number;
    /** Frozen special-ship objective; absent without special ships. */
    shipObjective?: ShipObjective;
    /** Whether Accept may be clicked (cargo fits, mission cap). */
    acceptable: boolean;
    /** Why not, when !acceptable. */
    reason?: string;
    /**
     * Accepting this offer swaps the offering përs's hull for the
     * mission's special ship (përs Flags 0x0040, shipOfferConsequence
     * 'replace'). Set only by the in-flight ship-offer accept; it is what
     * lets a board/rescue auto-abort mission defer its abort to the
     * boarding (deferredAutoAbort).
     */
    replacesPers?: boolean;
}

/**
 * Whether the offer text of `mission` — dësc 4000 + (id - 128),
 * MissionData.offerText — is absent or blank. Judged on the RAW text (see
 * offerAutoAccepts).
 */
export function offerTextBlank(mission: MissionData): boolean {
    return mission.offerText.trim() === '';
}

/**
 * Whether an offer of `mission` is AUTO-ACCEPTED rather than asked: its
 * offer text is absent or blank AND it cannot be refused (mïsn Flags
 * 0x0004) (#319).
 *
 * The original (reference_experiments "A mission with no offer text
 * (R14), wave 40"): a text-less mïsn with Flags 0 is still PUT to the
 * player, in an EMPTY No / Yes offer dialog that Yes accepts and No
 * refuses (OnRefuse runs); the same mïsn with Flags 0x0004 | 0x0400
 * (can't refuse, invisible: Death's shape below) is accepted with no
 * dialog at all. Which of the two flags does it was not separated: GUESS
 * can't-refuse, since an empty dialog with only a Yes would ask nothing.
 * The offer sites show a blank refusable offer as an empty dialog.
 *
 * The Bible is silent on the case; the ruling ("I think they're supposed
 * to be auto-accepted") rests on how the data uses it. Every text-less
 * mïsn the stock scenario has is AvailRandom 0 (never offered; reached
 * only through an Sxxx), so stock never exercises the rule — but ARPIA
 * builds its death mechanic on it (ARPIA's raw bit numbers): mïsn
 * arpia:1123 "Death" (AvailLoc 3, AvailRandom 100, Flags cantRefuse |
 * invisible, AvailBits `b993 & !(b2018 | b2015)`, no offer or briefing
 * dësc at all) is the landing event that fires once a mission's
 * OnShipDone `R(b993)` rolls have killed the player: its OnAccept `b993
 * G485 A946 ... A1043 M800 Q25090` aborts the running story, grants the
 * outfit, moves the player to system 800 and throws them off the planet
 * with a message. arpia:1124 is its twin for a death during the Pirate
 * Strike (AvailBits `b993 & b2015`; OnAccept `s1123 !b2015 ...`). A
 * mission the player cannot
 * refuse, cannot see, and is never shown a word of only does anything if
 * it is taken on unasked — skipping it, as the offer sites used to, made
 * the whole mechanic dead data.
 *
 * Blank is judged on the RAW text: a dësc whose conditional {bxxx ...}
 * text merely expands to nothing for this player is still an authored
 * offer, and stays the skip it always was.
 */
export function offerAutoAccepts(mission: MissionData): boolean {
    return offerTextBlank(mission) && mission.flags.cantRefuse;
}

/** One dialog an accept puts up: a mission dësc's raw text (wildcards and
 * conditionals not yet expanded) and its picture. */
export interface AcceptPage {
    text: string;
    pict: string | null;
}

/**
 * The dialogs an accept puts up, in order, each an Okay popup: the
 * BriefText ("the dialog that comes up when you accept a mission", EVN
 * Bible, mïsn), then, for cargo loaded at the start (PickupMode 0, and
 * -1, which NovaJS also loads at the accept: mission_accept_offer.ts),
 * the LoadCargText ("when special mission cargo is loaded from a
 * planet"): the start planet IS where that cargo comes aboard. Every
 * accept site shows these (the BBS, the bar / spaceport / venue offer
 * popups, a ship's offer); the BBS never puts them in its description
 * pane, which shows only the job's own text (dësc 4000 + id - 128).
 *
 * The ORDER is the data's: stock "Take Supplies to <RST>;Auroran 001"
 * (nova:653) briefs "If you'll come with me now, I'll supervise the
 * loading of your cargo" and its LoadCargText goes on "A group of huge
 * men hastily load the crates on board your ship." GUESS (unmeasured on
 * the original): the load text is shown even when the job carries no
 * cargo; ARPIA (arpia:931, :1025, :1026, CargoQty 0, PickupMode 0) writes
 * its LoadCargText as the next page of the story it briefs.
 *
 * `active`: whether the accept made the mission active. An immediate
 * auto-abort (mission_accept_offer.ts) shows its BriefText as the notice
 * and loads no cargo, so it has no load page.
 */
export function acceptPages(mission: MissionData, active: boolean):
    AcceptPage[] {
    const pages: AcceptPage[] = [];
    if (mission.briefText.trim()) {
        pages.push({ text: mission.briefText, pict: mission.briefPict });
    }
    const load = acceptLoadCargoPage(mission, active);
    if (load) {
        pages.push(load);
    }
    return pages;
}

/** The second of {@link acceptPages}: the LoadCargText an accept shows
 * after its briefing, when the cargo comes aboard at the start. */
export function acceptLoadCargoPage(mission: MissionData, active: boolean):
    AcceptPage | undefined {
    if (active && (mission.pickupMode === 0 || mission.pickupMode === -1)
        && mission.loadCargoText.trim()) {
        return { text: mission.loadCargoText, pict: mission.loadCargoPict };
    }
    return undefined;
}

/**
 * Resolves a travel/return stellar reference to a concrete planet id.
 * Returns undefined when the reference cannot be satisfied (which
 * makes the mission unofferable), null for "no destination".
 */
function resolveStellarRef(ref: number, refId: string | null,
    mission: MissionData, ctx: MissionContext,
    forReturn: boolean): string | null | undefined {
    if (ref === -1) {
        return null;
    }
    if (refId !== null) {
        return refId;
    }
    if (forReturn && ref === -4) {
        return ctx.stellar.id;
    }
    // Random / govt-ranged destinations sample only currently-VISIBLE
    // stellars: a hidden duplicate (e.g. an alternate-story-state copy of
    // a planet, stacked at the same coordinates under a mutually-exclusive
    // Visibility bit) must never be frozen as a destination — the player
    // would land on the visible copy under a different id and the mission
    // could never complete. Specific-id destinations (refId !== null) are
    // authored deliberately and are left unfiltered.
    //
    // Nor a TRANSIENT one (#302): a stellar that some stacked copy of its
    // system lacks, which a later story change therefore removes, leaving
    // a mission nobody can finish. EVN Bible, mïsn: the random destination
    // is "a stellar which is guaranteed to always exist throughout the
    // course of the game, regardless of system swapping", and a mission
    // that finds none "will be prevented from being offered". So this
    // filter has no fallback, unlike the distance one below.
    const eligible = (s: StellarInfo) =>
        stellarVisible(s, ctx.bits) && !s.transient;
    // Nor a hypergate or a wormhole, for every random and ranged code
    // (reference "Random destinations and hypergates, gatedest"). On the
    // original a working gate was never drawn: 0 of 36 govt-ranged draws
    // (travel and return) against one ordinary port, 0 of 48 whole-galaxy
    // -2 / 20000+ draws with 512 gates in the galaxy, and a mission whose
    // govt owns nothing but a gate was not offered at all. An inhabited
    // (port) wormhole: 0 of 24 against one port. A stock-style
    // uninhabited wormhole for -3: 0 of 32 with 512 in the galaxy. A
    // plain 0x11 station (a gate's flags, no gate bit) was drawn (13 of
    // 24), so it is the gate bit. The star map's Ports line still lists a
    // gate (landable.ts isPort).
    const destination = (s: StellarInfo) => isPort(s) && !s.gate;
    let candidates: StellarInfo[];
    if (ref === -2) {
        candidates = ctx.stellarCandidates.filter(
            s => destination(s) && eligible(s));
    } else if (ref === -3) {
        candidates = ctx.stellarCandidates.filter(
            s => !isInhabited(s) && s.canLand && !s.gate && eligible(s));
    } else {
        // Govt-ranged and the other ranged codes need an INHABITED port:
        // a landable but uninhabited stellar of the govt was never drawn
        // (reference "Random mission destinations (R13), wave 38", finding
        // 4: 0 of 18; GUESS strength).
        candidates = ctx.stellarCandidates.filter(s => destination(s)
            && eligible(s)
            && matchesStellarRef(ref, null, s, setStringPrefix(mission),
                ctx.getGovt));
    }
    // Don't send the player to the planet they're standing on.
    const elsewhere = candidates.filter(s => s.id !== ctx.stellar.id);
    if (elsewhere.length > 0) {
        candidates = elsewhere;
    }
    // Nor anywhere in the offering system or a system one jump from it
    // (R13 wave 38, finding 3). The rest of the galaxy stays in the pool,
    // reachable or not, explored or not (finding 1), and the draw stays
    // uniform with replacement, so two missions may name one stellar
    // (finding 2). If that empties the pool the nearer stellars are drawn
    // after all: the Bible says Nova only "attempts" the distance.
    const near = systemsNearOffering(ctx);
    if (near.size > 0) {
        const far = candidates.filter(s => {
            const system = ctx.systemIdOfStellar!(s.id);
            return system === undefined || !near.has(system);
        });
        if (far.length > 0) {
            candidates = far;
        }
    }
    if (candidates.length === 0) {
        return undefined;
    }
    return candidates[Math.floor(ctx.random() * candidates.length)].id;
}

/**
 * The offering system and the systems one hyperlink from it, whose
 * stellars are never a random destination (reference "Random mission
 * destinations (R13), wave 38", finding 3: over a five-system chain, 18
 * govt-ranged draws named the next-door system 0 times and the system two
 * jumps away 4 times, so the Bible's "more than two hyper jumps away"
 * reads as AT LEAST two; GUESS for the rule's reach). By the hyperlink
 * graph (sÿst links). Empty for a context without system topology, which
 * then excludes nothing.
 */
export function systemsNearOffering(ctx: MissionContext): Set<string> {
    if (!ctx.systems || !ctx.systemIdOfStellar) {
        return new Set();
    }
    const here = ctx.systemIdOfStellar(ctx.stellar.id);
    if (here === undefined) {
        return new Set();
    }
    const origin = ctx.systems.find(system => system.id === here);
    return new Set([here, ...(origin?.links ?? [])]);
}

/**
 * Builds a concrete offer for a mission that matches this location,
 * freezing random destination and cargo choices. Returns null when a
 * destination cannot be resolved.
 */
export function makeMissionOffer(mission: MissionData,
    ctx: MissionContext): MissionOffer | null {
    const travelPlanet = resolveStellarRef(mission.travelStel,
        mission.travelStelId, mission, ctx, false);
    if (travelPlanet === undefined) {
        return null;
    }
    const returnPlanet = resolveStellarRef(mission.returnStel,
        mission.returnStelId, mission, ctx, true);
    if (returnPlanet === undefined) {
        return null;
    }
    // Special ships: freeze the spawn system and goal state. null
    // means unresolvable (or an unsupported goal): unofferable.
    const shipObjective = resolveShipObjective(mission, ctx,
        travelPlanet, returnPlanet);
    if (shipObjective === null) {
        return null;
    }

    let cargoType = mission.cargoType;
    if (cargoType === 1000) {
        cargoType = Math.floor(ctx.random() * 6);
    }
    let cargoQty = 0;
    if (cargoType >= 0) {
        if (mission.cargoQty >= 0) {
            cargoQty = mission.cargoQty;
        } else if (mission.cargoQty <= -2) {
            // abs(value) tons plus or minus 50%.
            const base = Math.abs(mission.cargoQty);
            cargoQty = Math.max(1,
                Math.round(base / 2 + ctx.random() * base));
        }
    }
    // A cargo type with no tons (CargoQty 0, and CargoQty -1 too, whatever
    // the Bible's "Ignored (no cargo)") is a cargo that weighs nothing, not
    // "no cargo": the stock passengers ("*Michaleen Houge", Wild Geese 1;
    // "*Barry Fletcher", the tutorial; the "Ferry Passengers" jobs'
    // "*Passengers", CargoQty -1). MEASURED: the original keeps the type
    // (its pilot holds cargo type 6, 0 tons, loaded, for a CargoQty -1
    // passenger job), names it on the status bar's "Special:" line
    // ("Special: Passengers" beside a full hold), lists it on the Cargo
    // page and fails its mission on a jettison (reference "Special cargo
    // that weighs nothing", 2026-11-28; "Jettison cargo, wave 55"). So the
    // mission carries it, aboard but taking no space.

    const offer: MissionOffer = {
        data: mission,
        travelPlanet,
        returnPlanet,
        cargoType,
        cargoQty,
        shipObjective,
        acceptable: true,
    };

    // mïsn Flags2 0x0001 (EVN Bible): "Don't offer mission if the player
    // doesn't have enough cargo space to hold the mission cargo (even if
    // the mission cargo won't be picked up until later)". The parenthetical
    // is why this is NOT conditioned on the cargo loading now: a PickupMode
    // 1/2 mission (nova:429-433 "Federation Resupply", the United Shipping
    // deliveries) offered to a hold that cannot take its cargo would be
    // accepted, flown to its travel stellar, and stall there when
    // loadMissionCargo fails with no popup to say why. The "must fit NOW"
    // check for PickupMode 0 is checkAcceptable's, below.
    if (cargoQty > 0 && cargoQty > ctx.freeCargoSpace
        && mission.flags.notOfferedIfInsufficientCargoSpace) {
        return null;
    }
    const check = checkAcceptable(offer, ctx);
    if (!check.acceptable) {
        offer.acceptable = false;
        offer.reason = check.reason;
    }
    return offer;
}

/** The original's refusal of a mission whose cargo will not fit (STR# 2002
 * #354, measured in wave 49 and the remeasure of 2026-11-28). */
export const NOT_ENOUGH_CARGO_SPACE_TO_ACCEPT =
    'Your ship doesn\'t have enough cargo space to accept this mission.';

/**
 * Re-evaluates whether an offer can be accepted against the CURRENT
 * context (cargo already committed by other accepted missions, current
 * active-mission count). `makeMissionOffer` freezes `acceptable` at
 * board-open; this is called again at accept time so a second cargo
 * mission can't slip past a now-full hold, and the 16-mission cap can't
 * be exceeded by a stale offer (L3/L4).
 */
export function checkAcceptable(offer: MissionOffer, ctx: MissionContext):
    { acceptable: true } | { acceptable: false; reason: string } {
    const mission = offer.data;
    // Cargo picked up at mission start must fit now; so must cargo picked
    // up by boarding the special ship (PickupMode 2): MEASURED (reference
    // "Remeasure: findings that had leaned on the original's code",
    // rr_w61_pm2: 200 t of food against a 90 t hold, refused at the offer
    // with this very line). PickupMode 1 (at the travel stellar) is not
    // checked here (GUESS: unmeasured). The line is the original's, STR#
    // 2002 #354 (also wave 49's 90 t BBS job).
    const loadsNow = offer.cargoQty > 0
        && (mission.pickupMode === 0 || mission.pickupMode === -1
            || mission.pickupMode === 2);
    if (loadsNow && offer.cargoQty > ctx.freeCargoSpace) {
        return {
            acceptable: false,
            reason: NOT_ENOUGH_CARGO_SPACE_TO_ACCEPT,
        };
    }
    if (ctx.activeMissions.size >= MAX_ACTIVE_MISSIONS) {
        return {
            acceptable: false,
            reason: `You cannot take on more than `
                + `${MAX_ACTIVE_MISSIONS} missions at once.`,
        };
    }
    return { acceptable: true };
}
