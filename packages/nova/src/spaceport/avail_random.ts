import { MissionData } from 'novadatainterface/mission_data';
import { allChancesPass, fateSetting } from './debug_odds_setting.js';
import type { OfferRolls } from './mission_offers.js';

/**
 * mïsn AvailRandom — "A randomization factor, to ensure that some
 * missions aren't available all the time. Mission randomizing values are
 * recalculated each time you warp into a system. 100: always available;
 * 1-99: available this % of the time" (EVN Bible) — as every offer site
 * applies it: the boards, the bar and the venues (mission_offers.ts
 * rollOffers) and a përs's hail (ship_mission_accept.ts
 * buildShipMissionOffer). One function so the two cannot drift, and so
 * the debug odds settings (debug_odds_setting.ts) reach both.
 */

/** A mission's place in a group of random alternatives. */
export interface RandomAlternative {
    /** 0 for the group's first mission (data order), 1 for the second... */
    index: number;
    /** How many missions the group has (at least 2). */
    size: number;
}

const alternativesCache =
    new WeakMap<readonly MissionData[], Map<string, RandomAlternative>>();

/**
 * The data's other way of writing a random fork: two or more missions
 * offered at the same place under the SAME conditions (AvailStel,
 * AvailLoc, AvailBits ignoring whitespace, AvailRecord, AvailRating,
 * AvailShipType, Require, plug-in), each with its own AvailRandom between
 * 1 and 99 — so which of them is on offer is the roll's to decide. The
 * Cunjo hunt is the one with two outcomes: mïsn 834 "Go On Cunjo Hunt"
 * (AvailRandom 25, an uneventful hunt) and 906 (AvailRandom 5, the hunt
 * that makes the player a "Cunjo Hunter") share their offer text and
 * AvailBits, and accepting either sets bits that shut out the other. Most
 * groups are interchangeable cargo and passenger jobs.
 *
 * Mission id -> its place in its group, for every mission in a group of
 * two or more; memoised per mission list (MissionUniverse.missions).
 */
export function randomAlternatives(missions: readonly MissionData[]):
    Map<string, RandomAlternative> {
    let found = alternativesCache.get(missions);
    if (found) {
        return found;
    }
    const groups = new Map<string, MissionData[]>();
    for (const mission of missions) {
        if (mission.availRandom <= 0 || mission.availRandom >= 100) {
            continue;
        }
        const key = [mission.prefix, mission.availStel, mission.availLoc,
            mission.availBits.replace(/\s+/g, ''), mission.availRecord,
            mission.availRating, mission.availShipType,
            mission.require].join('|');
        let group = groups.get(key);
        if (!group) {
            group = [];
            groups.set(key, group);
        }
        group.push(mission);
    }
    found = new Map();
    for (const group of groups.values()) {
        if (group.length < 2) {
            continue;
        }
        group.forEach((mission, index) =>
            found!.set(mission.id, { index, size: group.length }));
    }
    alternativesCache.set(missions, found);
    return found;
}

/**
 * Whether `mission` is on offer this system visit as far as AvailRandom
 * goes (its other conditions are the caller's).
 *
 * - "Fate" first / second (debug_odds_setting.ts): a mission in a group
 *   of {@link randomAlternatives} is offered exactly when it is the
 *   group's first / second; no roll is made.
 * - 100 and above always pass. 0 and below never do: AvailRandom 0 is how
 *   the data writes a mission only an Sxxx operator starts, and the
 *   debug "All chances 100%" leaves it so.
 * - "All chances 100%" passes everything between.
 * - Otherwise the visit's roll (`rolls`; made with `random` the first
 *   time and kept, so reopening a board cannot reroll it) must come in
 *   under the percentage.
 */
export function passesAvailRandom(mission: MissionData,
    missions: readonly MissionData[], rolls: OfferRolls | undefined,
    random: () => number): boolean {
    const fate = fateSetting();
    if (fate !== 'random') {
        const alternative = randomAlternatives(missions).get(mission.id);
        if (alternative) {
            return alternative.index === (fate === 'first' ? 0 : 1);
        }
    }
    if (mission.availRandom >= 100) {
        return true;
    }
    if (mission.availRandom > 0 && allChancesPass()) {
        return true;
    }
    let roll = rolls?.get(mission.id);
    if (roll === undefined) {
        roll = random() * 100;
        rolls?.set(mission.id, roll);
    }
    return roll < mission.availRandom;
}
