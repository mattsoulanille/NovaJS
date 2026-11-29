import {
    DEFAULT_CARGO_ABBREVS, DEFAULT_CARGO_NAMES, DEFAULT_CARGO_NAMES_LOWER,
} from 'novadatainterface/player_start_data';
import { cargoUsed } from '../ship/index.js';
import type { MissionWorkingState } from './mission_machinery.js';
import { ActiveMission, missionCargoKey } from '../player/index.js';

/**
 * Mission cargo bookkeeping: cargo names, the CargoComponent key mission
 * freight is held under, and loading/unloading it against the working
 * state. Split out of mission_logic.ts.
 */

/**
 * The standard cargo names (STR# 4000 in stock Nova). Kept as a
 * fallback for the built-in six commodities; the live names come from
 * the parsed PlayerStartData.cargoNames (DEFAULT_CARGO_NAMES).
 */
export const STANDARD_CARGO_NAMES = [...DEFAULT_CARGO_NAMES];

/**
 * The display name for a cargo type, resolved from the scenario's
 * parsed STR# 4000 names when supplied, else the built-in fallback.
 */
export function cargoName(cargoType: number,
    names: readonly string[] = STANDARD_CARGO_NAMES): string {
    return names[cargoType] || STANDARD_CARGO_NAMES[cargoType]
        || `Cargo ${cargoType}`;
}

/** The lowercase standard cargo names (STR# 4001 in stock Nova), the
 * fallback for the built-in six. */
export const STANDARD_CARGO_NAMES_LOWER = [...DEFAULT_CARGO_NAMES_LOWER];

/**
 * A mission cargo name as the screen shows it. The EVN Bible's note on
 * mission cargo: "Mission cargo names that start with the asterisk
 * character ('*') are treated as \"quantityless\" - i.e. their quantity
 * is never shown in the player-info dialog and the word \"the\" is
 * omitted in the message that appears when the player retrieves that
 * type of cargo from a ship". The '*' itself is a marker and never
 * shown (STR# 4000 index 27 "*Admiral Raczak" is retrieved as "Admiral
 * Raczak", reference "Boarding a rescue ship", wave 13).
 */
export interface MissionCargoName {
    /** The STR# 4000 name without its '*': "Admiral Raczak". */
    name: string;
    /**
     * The STR# 4001 lowercase name without its '*', for running text
     * (<CT>, the player-info list, the retrieval line): "artwork",
     * "space probe", "Admiral Raczak". The STR# 4000 name when the
     * lowercase list has no entry.
     */
    lower: string;
    /** Whether the name was marked '*' (in either list). */
    quantityless: boolean;
}

/** Splits a raw STR# cargo name into its shown text and its '*' mark. */
export function parseCargoName(raw: string):
    { text: string, quantityless: boolean } {
    return raw.startsWith('*')
        ? { text: raw.slice(1), quantityless: true }
        : { text: raw, quantityless: false };
}

/**
 * Resolves cargo type `cargoType` against the scenario's STR# 4000
 * (`names`) and STR# 4001 (`lowerNames`) tables, with the '*' rule
 * applied. Every place a mission cargo name reaches the screen goes
 * through here.
 */
export function missionCargoName(cargoType: number,
    names: readonly string[] = STANDARD_CARGO_NAMES,
    lowerNames: readonly string[] = STANDARD_CARGO_NAMES_LOWER):
    MissionCargoName {
    const upper = parseCargoName(cargoName(cargoType, names));
    // A scenario's own lowercase entry, else the stock one only when the
    // proper-case name is the stock one too (a plug-in's renamed Food
    // must not read "food" in running text).
    const lowerRaw = lowerNames[cargoType]
        || (names[cargoType] ? undefined
            : STANDARD_CARGO_NAMES_LOWER[cargoType]);
    const lower = lowerRaw !== undefined ? parseCargoName(lowerRaw) : upper;
    return {
        name: upper.text,
        lower: lower.text,
        quantityless: upper.quantityless || lower.quantityless,
    };
}

/** The standard cargo abbreviations (STR# 4002 in stock Nova), the
 * fallback for the built-in six. */
export const STANDARD_CARGO_ABBREVS = [...DEFAULT_CARGO_ABBREVS];

/**
 * What the status bar's "Special:" readout shows for a mission carrying
 * cargo type `cargoType`: its STR# 4002 abbreviation ("Cargo
 * abbreviations for status display", Bible Appendix III), with the '*'
 * rule's mark stripped. The original shows "Raczak" for stock STR# 4000
 * 27 "*Admiral Raczak" (reference "Boarding a rescue ship", wave 13)
 * and "Probe" for 75 "*Space Probe" (p_properties/cargo_with_stuff.png);
 * no stock 4002 entry carries a '*', but a plug-in's would not be shown.
 *
 * Fallbacks, mirroring missionCargoName: a scenario's own 4002 entry,
 * else the stock one only when the proper-case name is the stock one
 * too, else (a GUESS: no reference shows a cargo type that STR# 4002
 * does not cover) the STR# 4000 name without its '*'.
 */
export function missionCargoAbbrev(cargoType: number,
    names: readonly string[] = STANDARD_CARGO_NAMES,
    abbrevs: readonly string[] = STANDARD_CARGO_ABBREVS): string {
    const raw = abbrevs[cargoType]
        || (names[cargoType] ? undefined
            : STANDARD_CARGO_ABBREVS[cargoType]);
    return raw !== undefined
        ? parseCargoName(raw).text
        : parseCargoName(cargoName(cargoType, names)).text;
}

/** `text` with its first letter capitalized ("space probe" ->
 * "Space probe"), for a cargo name that starts a sentence. */
export function capitalizeFirst(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The player-info dialog's cargo-list line for a mission's cargo. A
 * quantityless ('*') name is the lowercase name alone, sentence-cased:
 * the original's player info shows "Space probe." for STR# 4001
 * "*space probe" (p_properties/cargo_with_stuff.png), and stock "*Admiral
 * Raczak" reads "Admiral Raczak.". Any other mission cargo shows its
 * quantity, which is what the Bible's note implies by exempting only the
 * '*' names: "5 tons of artwork.".
 */
export function playerInfoMissionCargoLine(cargo: MissionCargoName,
    tons: number): string {
    if (cargo.quantityless) {
        return `${capitalizeFirst(cargo.lower)}.`;
    }
    return `${tons} ton${tons === 1 ? '' : 's'} of ${cargo.lower}.`;
}

/** The part of an ActiveMission weightlessCargoAboard reads (the status
 * bar's and the Cargo page's specs pass bare slices). */
export interface WeightlessCargoFields {
    cargoType: number;
    /** Absent in a bare slice: a held cargo, then. */
    cargoQty?: number;
    cargoLoaded?: boolean;
    failed?: boolean;
}

/**
 * Whether `active` carries a cargo that weighs nothing and has it aboard:
 * a cargo type with no tons (the stock passengers, "*Michaleen Houge"),
 * loaded (loadMissionCargo), so no hold entry names it. The original names
 * it all the same: on the status bar's "Special:" line (reference
 * "Special cargo that weighs nothing", 2026-11-28) and on the Cargo page
 * ("... and Barry Fletcher.", "Jettison cargo, wave 55").
 */
export function weightlessCargoAboard(active: WeightlessCargoFields): boolean {
    return active.cargoType >= 0 && active.cargoQty !== undefined
        && active.cargoQty <= 0 && active.cargoLoaded === true
        && !active.failed;
}

/** The CargoComponent key that holds a mission's cargo (defined in the
 * player domain, which the rescue board below the missions shares). */
export { missionCargoKey };

export function freeCargoSpace(state: MissionWorkingState): number {
    return state.cargoCapacity - cargoUsed(state.cargo);
}

/**
 * Puts `active`'s cargo aboard: its tons into the hold under
 * missionCargoKey, and `cargoLoaded` set. False when it does not fit.
 *
 * A cargo that weighs nothing (a cargo type with CargoQty 0: the stock
 * passengers) takes no hold entry, but it is still ABOARD from here on
 * (`cargoLoaded`): the status bar names it on its "Special:" line, the
 * Cargo page lists it, and a jettison fails its mission, as the original
 * does (mission_offer.ts keeps its type for this).
 */
export function loadMissionCargo(state: MissionWorkingState,
    active: ActiveMission): boolean {
    if (active.cargoType < 0 || active.cargoLoaded) {
        return true;
    }
    if (active.cargoQty <= 0) {
        active.cargoLoaded = true;
        return true;
    }
    if (active.cargoQty > freeCargoSpace(state)) {
        return false;
    }
    state.cargo.set(missionCargoKey(active.id), active.cargoQty);
    active.cargoLoaded = true;
    return true;
}

export function unloadMissionCargo(state: MissionWorkingState,
    active: ActiveMission): void {
    state.cargo.delete(missionCargoKey(active.id));
    active.cargoLoaded = false;
}
