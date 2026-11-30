import { dateFromDayNumber, formatDate, ActiveMission } from '../nova_plugin/player/index.js';
import {
    acceptOffer,
    AcceptResult,
    checkAcceptable,
    LOCATION_BAR,
    LOCATION_MAIN_SPACEPORT,
    LOCATION_MISSION_COMPUTER,
    LOCATION_OUTFIT,
    LOCATION_SHIPYARD,
    LOCATION_TRADING,
    missionCargoName,
    makeMissionOffer,
    MissionOffer,
    missionMatchesLocation,
    offerAutoAccepts,
} from '../nova_plugin/missions/index.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';

/**
 * Offer plumbing shared by the mission BBS, the bar, the main spaceport
 * and the trade/shipyard/outfitter venues: rolling the visit's offers and
 * building the wildcard substitution table for expandMissionText.
 */

/**
 * The AvailRandom rolls of one SYSTEM VISIT: mission id -> a uniform
 * number in [0, 100), compared against the mïsn's AvailRandom percentage.
 *
 * EVN Bible, AvailRandom: "Mission randomizing values are recalculated
 * each time you warp into a system." So a 40% mission is either on offer
 * for the whole visit or not at all — every landing in the system, every
 * opening of the BBS, every walk into the bar sees the same answer. The
 * rolls used to be made afresh on every board opening, which let a
 * player close and reopen the BBS until a 10% mission appeared.
 *
 * Player-local UI randomness (like the outfitter's R(a b) rolls), so
 * plain Math.random fills it — only accepted-mission state ever reaches
 * the simulation. A plain Map so a spec can pre-seed a roll.
 */
export type OfferRolls = Map<string, number>;

/** The one visit's rolls this client holds (see offerRollsForSystem). */
let visitRolls: { systemId: string | undefined, rolls: OfferRolls } = {
    systemId: undefined, rolls: new Map(),
};

/**
 * The rolls for the visit to `systemId`, started afresh when the system
 * differs from the last one asked about.
 *
 * A jump out and straight back in, landing nowhere in between, is a new
 * visit too: client/system_entry.ts calls {@link resetOfferRolls} on every
 * system entry, so the rolls (and the frozen offer sets keyed by them)
 * start afresh. MEASURED (reference "#324 wave 24"): on the original a
 * jump out and back brought the setter's shipyard / outfitter offers that
 * a re-landing alone never did, and re-drew the AvailRandom set. Several
 * landings in ONE visit share their rolls, as the original's do (wave 22).
 */
export function offerRollsForSystem(systemId: string | undefined): OfferRolls {
    if (systemId !== visitRolls.systemId) {
        visitRolls = { systemId, rolls: new Map() };
    }
    return visitRolls.rolls;
}

/** Forgets the current visit's rolls (a new system entry; specs). */
export function resetOfferRolls(): void {
    visitRolls = { systemId: undefined, rolls: new Map() };
}

/**
 * The missions AUTO-ACCEPTED (offerAutoAccepts: no offer text, can't
 * refuse) during a
 * system visit, keyed by that visit's {@link OfferRolls} so they share its
 * lifetime: a new system visit is a new rolls map, and a fresh record.
 *
 * THE AUTO-ACCEPT LOOP GUARD (#319). A clicked offer is re-shown every
 * time the player walks back into the bar, and that is harmless — the
 * player decides each time. An auto-accept decides for them, so a
 * text-less mission whose availability survives its own accept would
 * otherwise be taken again on every walk-in, every landing in the system,
 * every reopening of the BBS. Most of the data guards itself: ARPIA's
 * "Death" (arpia:1123) stays ACTIVE once taken, and an active mission is
 * never offered; its Pirate-Strike twin arpia:1124 clears its own b2015
 * in OnAccept. What is left — an auto-ABORT mission (it never becomes
 * active) whose AvailBits it leaves true — is taken at most once per
 * system visit: the same scope the Bible gives AvailRandom ("Mission
 * randomizing values are recalculated each time you warp into a system"),
 * so a mission that is on offer for the visit is taken once for it.
 */
const autoAcceptedByVisit = new WeakMap<OfferRolls, Set<string>>();

/** Whether `missionId` was auto-accepted already in the `rolls` visit. */
export function autoAcceptedThisVisit(rolls: OfferRolls | undefined,
    missionId: string): boolean {
    return rolls !== undefined
        && (autoAcceptedByVisit.get(rolls)?.has(missionId) ?? false);
}

/**
 * Takes a text-less offer on unasked (offerAutoAccepts), through the ONE
 * accept path a clicked Accept takes — acceptOffer, so OnAccept, the
 * start-time PayVal, PickupMode 0 cargo, an immediate auto-abort's
 * OnAbort/Pay and its special ships all run exactly as they would for a
 * click — and records it against the visit's rolls (see
 * autoAcceptedByVisit). A refused accept (a full hold, the 16-mission
 * cap) is not recorded, so the next opportunity tries again, as a
 * clicked offer would be shown again.
 */
export function autoAcceptOffer(session: MissionSession, offer: MissionOffer,
    rolls?: OfferRolls): AcceptResult {
    const result = acceptOffer(session.machinery, offer, session.outfits);
    if (result.accepted && rolls) {
        let accepted = autoAcceptedByVisit.get(rolls);
        if (!accepted) {
            accepted = new Set();
            autoAcceptedByVisit.set(rolls, accepted);
        }
        accepted.add(offer.data.id);
    }
    return result;
}

/**
 * Auto-accepts every acceptable text-less, unrefusable offer in `offers`,
 * in order (see autoAcceptOffer), and returns the offers that remain to be
 * ASKED — the rest; a refusable text-less one is asked with an empty text
 * (R14, wave 40). For the BBS, which lists its offers rather
 * than asking them one popup at a time; the popup sites go through
 * presentOffers, which interleaves the same accept with its popups.
 */
export function autoAcceptOffers(session: MissionSession,
    offers: readonly MissionOffer[], rolls?: OfferRolls): {
        accepted: MissionOffer[], remaining: MissionOffer[],
    } {
    const accepted: MissionOffer[] = [];
    const remaining: MissionOffer[] = [];
    for (const offer of offers) {
        if (!offerAutoAccepts(offer.data)) {
            remaining.push(offer);
            continue;
        }
        // An earlier accept's set string may have started it (Sxxx), or
        // falsified its availability (two mutually exclusive missions,
        // #324): re-asked against the working copy (stillOffered).
        if (!offer.acceptable || !stillOffered(session, offer)) {
            continue;
        }
        if (autoAcceptOffer(session, offer, rolls).accepted) {
            accepted.push(offer);
        }
    }
    return { accepted, remaining };
}

/**
 * Rolls availability and freezes the offers, sorted by display weight.
 *
 * With `rolls` (the visit's — see OfferRolls) each mission's AvailRandom
 * roll is made once and reused for the rest of the system visit; without
 * it every call rolls afresh, which is what the older specs exercise.
 * The in-flight përs offer reads the same visit's rolls
 * (ship_mission_accept.ts buildShipMissionOffer).
 */
export function rollOffers(session: MissionSession,
    universe: MissionUniverse, location: number,
    rolls?: OfferRolls, random: () => number = Math.random): MissionOffer[] {
    const ctx = session.machinery.offerContext();
    const offers: MissionOffer[] = [];
    for (const mission of universe.missions) {
        if (!missionMatchesLocation(mission, location, ctx)) {
            continue;
        }
        // Already taken on unasked this visit (the auto-accept loop
        // guard, autoAcceptedByVisit).
        if (autoAcceptedThisVisit(rolls, mission.id)) {
            continue;
        }
        if (mission.availRandom < 100) {
            let roll = rolls?.get(mission.id);
            if (roll === undefined) {
                roll = random() * 100;
                rolls?.set(mission.id, roll);
            }
            if (roll >= mission.availRandom) {
                continue;
            }
        }
        const offer = makeMissionOffer(mission, ctx);
        if (offer) {
            offers.push(offer);
        }
    }
    offers.sort((a, b) => b.data.dispWeight - a.data.dispWeight);
    return offers;
}

/**
 * One stellar's offers for a SYSTEM VISIT, frozen per location (mïsn
 * AvailLoc -> the offers rolled for it). Kept with the visit's
 * {@link OfferRolls} (visitOfferSets) and handed to each landing's
 * transaction (LandedTransaction.offerSets), so a re-landing on the same
 * stellar in the same visit gets the same sets back; no venue savepoint
 * snapshots it (a rollback does not unroll it) and a hull swap keeps it.
 */
export type LandingOffers = Map<number, MissionOffer[]>;

/**
 * The frozen offer sets of one system visit, by stellar id. Keyed by the
 * visit's {@link OfferRolls} like autoAcceptedByVisit, so they share its
 * lifetime: a system entry (resetOfferRolls, client/system_entry.ts: a
 * jump, a gate or wormhole transit, a mission move, a game start or load)
 * or a landing in another system (offerRollsForSystem) starts a new rolls
 * map and so drops every set. A new day does not.
 */
const offerSetsByVisit = new WeakMap<OfferRolls, Map<string, LandingOffers>>();

/**
 * `planetId`'s frozen offer sets for the `rolls` visit (see
 * offerSetsByVisit), empty until its first touch-down rolls them
 * (rollLandingOffers).
 */
export function visitOfferSets(rolls: OfferRolls,
    planetId: string): LandingOffers {
    let byPlanet = offerSetsByVisit.get(rolls);
    if (!byPlanet) {
        byPlanet = new Map();
        offerSetsByVisit.set(rolls, byPlanet);
    }
    let sets = byPlanet.get(planetId);
    if (!sets) {
        sets = new Map();
        byPlanet.set(planetId, sets);
    }
    return sets;
}

/**
 * Every mïsn AvailLoc a landing offers at: the BBS, the bar, the main
 * spaceport, the trade center, the shipyard and the outfitter (AvailLoc 2,
 * the in-flight përs offer, is not a landing's).
 */
export const LANDING_OFFER_LOCATIONS: readonly number[] = [
    LOCATION_MAIN_SPACEPORT, LOCATION_MISSION_COMPUTER, LOCATION_BAR,
    LOCATION_TRADING, LOCATION_SHIPYARD, LOCATION_OUTFIT,
];

/**
 * How many missions have ENDED in each system visit — completed, failed,
 * aborted (the mission-info Abort, an `Axxx`) or auto-aborted (mïsn Flags
 * 0x0001, the accept itself) — keyed by the visit's {@link OfferRolls}
 * like the frozen sets, so a system entry starts again from 0. Each
 * stellar's sets remember the count they were last brought up to date
 * against (refreshedAt); a touch-down that finds the count moved adds what
 * qualifies now at every location (rollLandingOffers). See
 * {@link noteMissionsEnded} for the measurement.
 */
const endingsByVisit = new WeakMap<OfferRolls, number>();
const refreshedAt = new WeakMap<LandingOffers, number>();

/**
 * Records that `count` missions ended in the `rolls` visit
 * (LandedTransaction.flush and the touch-down's drained in-flight
 * notices call it with the ending events they see).
 *
 * MEASURED (reference "Venue offers after a mission ends in the visit
 * (yardoffer)", 2026-11-29): a mission ENDING is what brings the offers it
 * made available, at the NEXT touch-down in the same visit, at EVERY
 * location. ARPIA's "Adoption" shape (an auto-abort AvailLoc 3 setter
 * whose accept sets the bit a shipyard mission waits on) offered nothing
 * in the shipyard, outfitter, trade center, bar or BBS for the rest of
 * that landing; the take-off and re-landing brought all five, and the
 * spaceport's own AvailLoc 3 follow-up. The same setter WITHOUT the
 * auto-abort (it stays active) brought nothing on the re-landing either
 * (as #324 wave 22's BBS setter and the button-width / special-cargo side
 * findings); its mission-info ABORT then did, at the next re-landing.
 */
export function noteMissionsEnded(rolls: OfferRolls | undefined,
    count = 1): void {
    if (rolls && count > 0) {
        endingsByVisit.set(rolls, (endingsByVisit.get(rolls) ?? 0) + count);
    }
}

/**
 * The player's active missions as the `rolls` visit last saw them
 * (noteActiveMissions).
 */
const activeByVisit = new WeakMap<OfferRolls, ReadonlySet<string>>();

/**
 * Records the player's active missions for the `rolls` visit, counting an
 * ending (noteMissionsEnded) for every one the visit saw before that is
 * gone now. The events say most endings; this catches the ones that leave
 * none on the docked side, like an Abort in the in-flight mission dialog
 * between two landings of the visit. Counting an ending twice is harmless:
 * only a change of the count matters.
 */
export function noteActiveMissions(rolls: OfferRolls | undefined,
    active: Iterable<string>): void {
    if (!rolls) {
        return;
    }
    const now = new Set(active);
    const before = activeByVisit.get(rolls);
    if (before) {
        noteMissionsEnded(rolls, [...before].filter(id => !now.has(id)).length);
    }
    activeByVisit.set(rolls, now);
}

/** Whether a mission event of `type` is an ending (see noteMissionsEnded). */
export function isMissionEnding(type: string): boolean {
    return type === 'completed' || type === 'failed'
        || type === 'aborted' || type === 'autoAborted';
}

/**
 * Rolls every location's offer set at the TOUCH-DOWN (#324), against the
 * working copy as the landing pass left it (completions, failures and
 * their set strings applied), before the main spaceport's AvailLoc 3
 * popups. A location the visit already rolled at this stellar is kept: a
 * re-landing adds nothing, UNLESS a mission has ended in the visit since
 * this stellar's sets were last brought up to date (noteMissionsEnded):
 * then every location adds what qualifies now (addNewlyQualifying).
 *
 * MEASURED (reference "#324 wave 22", finding 3): the shipyard and the
 * outfitter, opened for the FIRST time after an accept that made their
 * offers qualify, offered nothing, so the sets are not rolled at a
 * location's first open (main's earlier guess). And finding 4 (one run):
 * a second landing in the same system, on a new day, added nothing either
 * and kept the AvailRandom draw, which points at the Bible's "recalculated
 * each time you warp into a system" for the whole offer set. (That setter
 * stayed active; one that ENDS does bring its offers on the re-landing:
 * yardoffer, noteMissionsEnded.)
 *
 * GUESS: the moment within the visit. The original's set may be fixed at
 * the system entry itself; here it is the stellar's first touch-down in
 * the visit, after the landing pass. The two differ only for what changes
 * between the entry and that touch-down: an in-flight accept (a përs
 * offer), a completion this landing processes (the next job of a string
 * is offered at once here), or an accept at ANOTHER stellar of the same
 * system before landing at this one. None of those was measured.
 */
export function rollLandingOffers(landing: LandingOffers,
    session: MissionSession, universe: MissionUniverse,
    rolls?: OfferRolls): void {
    const endings = rolls ? endingsByVisit.get(rolls) ?? 0 : 0;
    const stale = landing.size > 0
        && (refreshedAt.get(landing) ?? 0) !== endings;
    for (const location of LANDING_OFFER_LOCATIONS) {
        const frozen = landing.get(location);
        if (!frozen) {
            landing.set(location,
                rollOffers(session, universe, location, rolls));
        } else if (stale) {
            addNewlyQualifying(frozen, session, universe, location, rolls);
        }
    }
    refreshedAt.set(landing, endings);
}

/**
 * A RE-LANDING AFTER A MISSION ENDED ADDS WHAT QUALIFIES NOW, at every
 * location (yardoffer, 2026-11-29; see noteMissionsEnded for the
 * measurement). The offers already in a set keep their frozen choices
 * (destination, cargo), and a mission's AvailRandom answer is still the
 * visit's (the rolls map); withdrawals stay live at every read
 * (landingOffers).
 *
 * History: onedaylater (2026-11-29, reference "A next-day AvailLoc 3
 * mission on a re-landing") first added the main spaceport's newly
 * qualifying missions at EVERY re-landing — ARPIA's "Silent mission - X4"
 * tip (arpia:1021) and its next-day follow-up X5 (arpia:1022). That tip
 * auto-aborts, which is the ending this rule keys on: the measurement
 * that followed (a setter that stays active brings nothing on the
 * re-landing, at the spaceport or anywhere else) replaced "always, at the
 * spaceport only" with "after an ending, everywhere". It also explains the
 * earlier side findings ("Offer buttons fit their labels" side finding 1,
 * "Special cargo that weighs nothing" finding 4) whose bit-chained
 * AvailLoc 3 offers went unasked on re-landings: their setters stayed
 * active.
 */
function addNewlyQualifying(frozen: MissionOffer[], session: MissionSession,
    universe: MissionUniverse, location: number, rolls?: OfferRolls): void {
    const held = new Set(frozen.map(offer => offer.data.id));
    const added = rollOffers(session, universe, location, rolls)
        .filter(offer => !held.has(offer.data.id));
    if (added.length === 0) {
        return;
    }
    frozen.push(...added);
    frozen.sort((a, b) => b.data.dispWeight - a.data.dispWeight);
}

/**
 * The offers at `location` for this landing (#324).
 *
 * THE SET IS ROLLED ONCE PER SYSTEM VISIT, PER STELLAR AND LOCATION, at the
 * stellar's first touch-down in the visit (rollLandingOffers), and never
 * grows within a landing; a later touch-down in the visit adds to it only
 * after a mission has ended (noteMissionsEnded, addNewlyQualifying). The
 * original adds nothing in the landing (reference "#324 mission BBS after an accept, wave 21", finding 2;
 * "#324 wave 22", findings 3 and 4): a BBS job, a bar offer and a venue
 * offer that an accept made available were not offered on reopening the
 * BBS, walking back into the bar or the trade center, opening the shipyard
 * or the outfitter for the first time, or landing again in the same
 * system. They used to be rolled afresh on every open, so a reopened board
 * listed what the last accept unlocked. A location nothing rolled yet (a
 * standalone venue's transaction in a spec) is rolled here, on its first
 * read.
 *
 * WITHDRAWALS STAY LIVE: every read re-filters the frozen set against the
 * working copy (stillOffered), so an accept anywhere in the visit — the
 * BBS, the bar, a popup — withdraws what no longer qualifies. MEASURED
 * (reference "#324 wave 22", finding 1): a job whose bits a BAR accept
 * falsified was gone when the BBS was reopened, with no BBS accept in
 * between. (Wave 21's reopen after an `i` ABORT's record change still
 * listed the record-gated job until the next accept: either every accept
 * re-checks every location, or a reopen re-checks bits but not records.
 * Re-filtering every read gives the measured bar case; the abort case is
 * the known difference.)
 *
 * An offer this visit auto-accepted (autoAcceptedThisVisit) is dropped
 * too, so the #319 loop guard holds over the frozen set, and every offer
 * comes back with its `acceptable` flag re-judged (checkAcceptable: the
 * hold and the mission cap as they stand now) — a gate on TAKING an offer,
 * not on offering it. The frozen choices (destinations, cargo, the
 * AvailRandom answer) are untouched.
 */
export function landingOffers(landing: LandingOffers,
    session: MissionSession, universe: MissionUniverse, location: number,
    rolls?: OfferRolls): MissionOffer[] {
    let frozen = landing.get(location);
    if (!frozen) {
        frozen = rollOffers(session, universe, location, rolls);
        landing.set(location, frozen);
    }
    const ctx = session.machinery.offerContext();
    return frozen
        .filter(offer => !autoAcceptedThisVisit(rolls, offer.data.id)
            && stillOffered(session, offer))
        .map(offer => {
            const check = checkAcceptable(offer, ctx);
            return check.acceptable
                ? { ...offer, acceptable: true, reason: undefined }
                : { ...offer, acceptable: false, reason: check.reason };
        });
}

/**
 * Whether an offer rolled earlier in this visit is STILL on offer: its
 * mïsn's availability (AvailBits, AvailRecord, AvailRating, "not already
 * active", ...) judged again against the session's working copy as it
 * stands NOW. The offers are frozen when they are rolled — destinations,
 * cargo and the AvailRandom answer must not change while the player looks
 * at them — but an accept or a refuse in the same visit can change what
 * the player qualifies for: a plug-in's two mutually exclusive missions
 * (each `!bX` in its AvailBits, `bX` in its OnAccept) must not both be
 * acceptable in one sitting (#324's ruling). The AvailRandom roll and the
 * frozen choices are untouched; only the gates are re-asked.
 */
export function stillOffered(session: MissionSession,
    offer: MissionOffer): boolean {
    return missionMatchesLocation(offer.data, offer.data.availLoc,
        session.machinery.offerContext());
}

/**
 * The <DST>/<RET>/... substitution table for one offer. `currentDay`
 * is the player's day number, used only to derive an offer's deadline
 * when the (not-yet-active) offer has a time limit; an already-active
 * mission carries its own resolved deadlineDay, so this dialog works in
 * flight (no MissionSession) as well as docked.
 */
export function offerSubstitutions(universe: MissionUniverse,
    currentDay: number, offer: MissionOffer,
    /** The player's control bits: <DSY>/<RSY> name the copy of a stacked
     * system that is active for THEM (#325). */
    bits: ReadonlySet<number>,
    active?: ActiveMission) {
    const travel = active?.travelPlanet ?? offer.travelPlanet;
    const ret = active?.returnPlanet ?? offer.returnPlanet;
    const deadlineDay = active?.deadlineDay
        ?? (offer.data.timeLimit > 0
            ? currentDay + offer.data.timeLimit : null);
    return {
        destinationStellar: universe.planetName(travel ?? ret),
        destinationSystem: universe.systemNameOfPlanet(travel ?? ret, bits),
        returnStellar: universe.planetName(ret),
        returnSystem: universe.systemNameOfPlanet(ret, bits),
        // <CT>: the running-text (STR# 4001) name, '*' dropped ("1 ton
        // of artwork" in the stock Un. Shipping Delivery briefing).
        cargoType: offer.cargoType >= 0
            ? missionCargoName(offer.cargoType, universe.cargoNames,
                universe.cargoNamesLower).lower : undefined,
        cargoQty: offer.cargoQty > 0 ? offer.cargoQty : undefined,
        deadline: deadlineDay !== null
            ? formatDate(dateFromDayNumber(deadlineDay)) : undefined,
        payment: offer.data.payVal > 0 ? offer.data.payVal : undefined,
        // <SN>: only an ACCEPTED mission has a special ship name (the
        // pick happens at accept — EVN Bible). A bare offer leaves it
        // undefined, which expandMissionText renders as its generic
        // fallback.
        specialShipName: active?.shipName,
    };
}

/** A pseudo-offer view of an already-active mission, for display. */
export function activeAsOffer(universe: MissionUniverse,
    active: ActiveMission): MissionOffer | undefined {
    const mission = universe.getMission(active.id);
    if (!mission) {
        return undefined;
    }
    return {
        data: mission,
        travelPlanet: active.travelPlanet,
        returnPlanet: active.returnPlanet,
        cargoType: active.cargoType,
        cargoQty: active.cargoQty,
        acceptable: true,
    };
}
