/**
 * The two debug odds settings (Matthew's ruling on Forgejo #388,
 * 2026-12-02: "We can have a determinism debug checkbox that shows up in
 * the debug settings ... which sets all the chances to 100%. It may also
 * be worth adding a fate choice debug option that lets you control
 * missions that can go one way or another").
 *
 * "ALL CHANCES 100%". Every percent roll the original makes over what the
 * player is OFFERED passes:
 *  - the outfitter's and the shipyard's oütf / shïp BuyRandom day roll
 *    (day_roll.ts passesDayRoll);
 *  - the bar's shïp HireRandom day roll (shipyard_stock_rules.ts
 *    shipHireRandomPasses);
 *  - mïsn AvailRandom, on every board, in the bar, at the venues and in a
 *    përs's hail (mission_offers.ts passesAvailRandom).
 * A ZERO chance keeps its data meaning whatever this says: BuyRandom /
 * HireRandom 0 is the Bible's "never be made available", and AvailRandom
 * 0 is how the data writes a mission that only an Sxxx operator starts.
 * Neither is a chance, so neither is forced. Crön Random (a world event's
 * daily activation chance) is not an offer and is left alone: forcing it
 * would fire every Aurora/Federation border change at once.
 *
 * "FATE". The forks the GAME decides at random, rather than the player:
 *  - an NCB set expression's R(a b) (Bible: "you can make Nova randomly
 *    pick one of the two possible choices"): "first" always runs a,
 *    "second" always b (fateChooser). Stock uses it for the Wild Geese
 *    string (mïsn 635 "Take Michaleen to Sol" OnSuccess `b802 R(b804
 *    b805)`: b804 = Michaleen is killed, 636 "Return Michaleen's body";
 *    b805 = 642 "Return to New Ireland with Michaleen"; mïsn 645 "Take
 *    Peace-Proposal to McGowan" OnSuccess `R(b816 b817)`: 646 McGowan
 *    accepts / 647 he rejects), mïsn 154, 448, 590, crön 170 and 288;
 *  - a choice between ALTERNATIVE missions, each with its own AvailRandom
 *    and otherwise identical availability (mission_offers.ts
 *    randomAlternatives). The Cunjo hunt is one: mïsn 834 (AvailRandom 25,
 *    an uneventful hunt) and 906 (AvailRandom 5, the hunt that makes you
 *    a "Cunjo Hunter", ränk 151) share one offer text and one AvailBits,
 *    and taking either shuts out the other, so the bar's roll decides
 *    which story the player gets. "first" offers only the first of such a
 *    group (data order), always; "second" only the second.
 *
 * Neither reaches the simulation. Every roll above is player-local UI
 * randomness: the shops are pure functions of the day, the offer rolls
 * and the set strings run in the owning client's MissionSession (and the
 * crons and shïp / chär set strings alongside it), and only the resulting
 * state rides an input record into the sim. So a peer's debug setting
 * changes what that player is offered and what their own set strings do,
 * never the shared world, and determinism is untouched.
 *
 * Two writers, like display/debug_buttons_setting.ts:
 *  - Preferences > Display saves them for this browser
 *    (client_prefs.ts DEBUG_ODDS_KEY);
 *  - `novaSettings.allChances = true` / `novaSettings.fate = 'second'` in
 *    the console (browser.ts) and the specs set session-only overrides
 *    that are never persisted.
 * Read live by every roll, so a change applies to the next roll made. A
 * mission board's offers are frozen for the system visit (mission_offers
 * landingOffers), so a changed setting shows on the boards from the next
 * system entry.
 */
import {
    DebugOdds, FateSetting, loadDebugOdds, saveDebugOdds,
} from '../title/client_prefs.js';

export type { FateSetting } from '../title/client_prefs.js';

/** The saved values, read once (node and the worker have no storage:
 * there they are the defaults, OFF). */
let stored: DebugOdds | undefined;
/** The session-only overrides, if set. */
let allChancesOverride: boolean | undefined;
let fateOverride: FateSetting | undefined;

function saved(): DebugOdds {
    stored ??= loadDebugOdds();
    return stored;
}

/** Whether "All chances 100%" is on right now. */
export function allChancesPass(): boolean {
    return allChancesOverride ?? saved().allChances;
}

/** The "Fate" setting right now. */
export function fateSetting(): FateSetting {
    return fateOverride ?? saved().fate;
}

/**
 * Saves the debug odds for this browser and applies them. Drops any
 * session overrides, so the saved values are what apply.
 */
export function saveDebugOddsSetting(odds: Partial<DebugOdds>): void {
    const next = { ...saved(), ...odds };
    saveDebugOdds(next);
    stored = next;
    allChancesOverride = undefined;
    fateOverride = undefined;
}

/**
 * Overrides "All chances 100%" for this session only (the console, the
 * headless harness, the specs); `undefined` drops the override. Specs
 * that set one restore it in afterEach.
 */
export function overrideAllChances(on: boolean | undefined): void {
    allChancesOverride = on;
}

/** Overrides "Fate" for this session only; `undefined` drops it. */
export function overrideFate(fate: FateSetting | undefined): void {
    fateOverride = fate;
}

/**
 * The chooser an NCB set expression's R(a b) should use: ncb.ts runs `a`
 * when it returns below 0.5 and `b` otherwise, so "first" answers 0 and
 * "second" 0.5, and "random" hands back `random` itself. Read when the
 * chooser is CALLED, not when it is made, so a session built before the
 * setting changed still follows it.
 */
export function fateChooser(random: () => number): () => number {
    return () => {
        switch (fateSetting()) {
            case 'first':
                return 0;
            case 'second':
                return 0.5;
            default:
                return random();
        }
    };
}
