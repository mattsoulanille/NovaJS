import { MovementState } from 'nova_ecs/plugins/movement_plugin';
import type { GovtDisposition } from '../reputation/index.js';
import { avalanche, hashString } from '../reputation/index.js';
import { boardCaptureOdds, STANDARD_COMMODITY_BASE_PRICES } from '../ship/index.js';

// --- NPC plundering of disabled hulks (gövt Flags 0x1000) ---
//
// EVN Bible, gövt Flags (unofficial-corrections edition, the copy at the
// repo root):
//
//   0x1000     Warships will plunder non-mission, trader-type enemies
//              (including the player) before destroying them
//
// (The original Ambrosia text read "non-mission, non-player enemies";
// Appendix V records the correction. Both agree on "warships",
// "non-mission" and "trader-type".)
//
// That sentence is the ONLY NPC-side boarding rule in the whole Bible.
// Everything it does not say is a judgment call, so each one is a named
// constant here and every one of them is listed in the report as wanting
// a ruling:
//
//  - "Warships" -> AIType 3 only. AIType 3 IS "Warship"; AIType 4 is
//    "Interceptor", whose documented job is the opposite one — it "acts
//    as 'piracy police' by attacking any ship that fires on or attempts
//    to board another, non-enemy ship". Putting interceptors on the
//    plundering side would have them police themselves.
//  - "trader-type" -> AIType 1 and 2, which is how the Bible spells the
//    same idea everywhere else: gövt Flags 0x0080 says "Freighters (i.e.
//    AiTypes 1 and 2)" and flët Flags 0x0001 says "Freighters
//    (InherentAI <= 2)".
//  - "(including the player)" IS implemented (Matthew's ruling): a
//    DISABLED player is boarded exactly like a hulk, and the pirates take
//    cargo and a share of the cash, then let him go — measured on the
//    original (reference "Pirates and a disabled player (A9), wave 38";
//    see below). The player's HULL type does not matter (a warship-type
//    player hull was plundered the same way), and the Bible's "before
//    destroying them" did not happen: the pirate left him disabled.
//    Not only an ENEMY player: the stock Association robbed a disabled
//    player it was neutral to, and then its warships destroyed him
//    (reference "NPC plunder of disabled ships (npcplunder)", cell pl).
//  - A NATURAL (non-mission) trader-type NPC hulk of any non-ally govt is
//    BOARDED, armed plunderer or not, and usually CAPTURED: it takes the
//    boarder's gövt and flies on (reference "NPC boarding of natural
//    hulks (npcboard2)"; npcCaptureOdds, npc_plunder_board.ts). A hulk
//    whose one boarding is spent, a mission hulk and a warship-type hulk
//    are SHOT until destroyed instead (npcPlunderFinishesHulk; reference
//    "NPC plunder of disabled ships (npcplunder)", whose victims were all
//    mission ships).
//  - DISABLED FIRST: the flag says only "before destroying them", but the
//    original's pirate fired until "Ship disabled.", stopped, and boarded
//    (reference A9, wave 38). Boarding in NovaJS is defined against a
//    disabled hulk (boarding_component.ts) anyway, so an NPC plunder run
//    waits for the hulk like the player does — the player included.
//  - From an NPC HULK it fails to capture the boarder takes nothing
//    material (GUESS, unmeasured): there is nowhere for an NPC's booty to
//    go and no way for anyone to observe it, so the point of a failed
//    capture is the DENIAL — the hulk's one plunder is spent, the player
//    is refused ("You can't board this ship.") and the plunderers shoot it
//    (npcboard2, finding 3). From a PLAYER there is somewhere for it to
//    go, so cargo and credits actually move.
//
// This module holds the RULES (pure predicates and tunables). The
// decision system consults them when gathering candidates, the steering
// system flies the approach, and NpcPlunderBoardSystem
// (npc_plunder_board.ts) performs the claim.

/**
 * TUNABLE (Bible-ambiguous). AI types that run a plunder-boarding
 * approach when their government carries gövt Flags 0x1000.
 */
export const NPC_PLUNDER_BOARDER_AI_TYPES: ReadonlySet<number> = new Set([3]);
/**
 * TUNABLE (Bible-ambiguous). AI types that count as the flag's
 * "trader-type" victims.
 */
export const NPC_PLUNDER_VICTIM_AI_TYPES: ReadonlySet<number> = new Set([1, 2]);
/**
 * Which disabled NPCs an armed plunderer finishes (npcPlunderFinishesHulk):
 * every AI type, not only the boarding rule's "trader-type". MEASURED for
 * AI 1 (npcplunder n1, p1, st, f1) and AI 3 (n3: a disabled warship-type hulk
 * of a neutral govt, destroyed about 4.5 s after the first pass);
 * AI 2 and 4 are a GUESS by the same rule.
 */
export const NPC_FINISH_VICTIM_AI_TYPES: ReadonlySet<number> = new Set([1, 2, 3, 4]);
/**
 * Whether NPCs plunder ships somebody is FLYING. The corrected Bible text
 * says gövt Flags 0x1000 includes the player, and Matthew's ruling agrees:
 * they do. Kept as a named constant so the predicate reads as a rule
 * rather than an omission, and so the specs can quote it.
 */
export const NPC_PLUNDER_TAKES_FROM_PLAYERS = true;

/**
 * ============================================================================
 * What pirates take off a disabled PLAYER
 * ============================================================================
 *
 * MEASURED (reference "Pirates and a disabled player (A9), wave 38", seven
 * runs): a 0x1000 warship that has disabled the player comes alongside,
 * sits on him about 5 s (NPC_PLUNDER_DOCK_MS) and takes CARGO AND CREDITS
 * in one go — "<N> tons of cargo and <M> credits stolen!" — then lets him
 * go (npc/let_go.ts): non-hostile, off out of the system, the player left
 * disabled and not shot again.
 *
 *  - CARGO: as much as the pirate's own free hold takes (all 20 t of food;
 *    50 of 80 t into a 50 t hold), one commodity after another in a DRAWN
 *    order (npcPlunderCargoPlan; not the costliest first, backlog
 *    follow-up to cargofirst).
 *  - CREDITS: a drawn share of the purse. npcPlunderCredits.
 */

/**
 * The credit share, in steps of NPC_PLUNDER_CREDIT_STEP of the purse: a
 * uniform integer draw in [MIN_STEPS, MAX_STEPS].
 *
 * MEASURED (reference "Pirate plunder share (A9), wave 39", with wave 38's
 * five draws): every take is a whole number of 0.3% steps of the purse,
 * eighteen of eighteen at purses from 10,000 to 5,000,000, and the number
 * of steps ran 17 to 35 (sorted: 17, 19, 21, 22, 22, 23, 25, 25, 26, 27,
 * 27, 27, 28, 30, 33, 34, 35, 35) with no dependence on the purse (17 at
 * 200,000, 34 at 10,000, 35 at 1,000,000). GUESS on the shape: uniform on
 * 17-35 (the edges from eighteen draws; 15-35 or 17-36 is not ruled out).
 * Wave 38's five 50,000 readings, all in 25-28, were a narrow sample.
 */
export const NPC_PLUNDER_CREDIT_STEP = 0.003;
export const NPC_PLUNDER_CREDIT_MIN_STEPS = 17;
export const NPC_PLUNDER_CREDIT_MAX_STEPS = 35;

/**
 * The credits pirates take off a disabled player with `playerCredits`,
 * given ONE uniform draw `roll` in [0, 1) from the seeded RandomResource:
 * floor(purse x steps x 0.3%), never more than the purse.
 */
export function npcPlunderCredits(playerCredits: number,
    roll: number): number {
    const purse = Math.max(0, Math.floor(playerCredits));
    const span = NPC_PLUNDER_CREDIT_MAX_STEPS
        - NPC_PLUNDER_CREDIT_MIN_STEPS + 1;
    const steps = NPC_PLUNDER_CREDIT_MIN_STEPS
        + Math.min(span - 1, Math.floor(roll * span));
    // Integer arithmetic: steps x 3 / 1000 of the purse, so a 50,000 purse
    // gives exactly 150 x steps (2,550 .. 5,250) on every peer.
    return Math.min(purse, Math.floor(purse * steps * 3 / 1000));
}

/**
 * What a pirate takes from a disabled player's hold: up to `freeSpace`
 * tons, whole commodities one after another, given ONE uniform draw `roll`
 * in [0, 1) from the seeded RandomResource. The standard commodities go in
 * their own order (food, industrial, medical, luxury, metal, equipment)
 * from a DRAWN starting one, wrapping round; then jünk (by key; GUESS:
 * unmeasured); mission cargo never (GUESS: no run carried any; taking it
 * would leave a mission no way to finish). Returns [key, tons] entries
 * with tons > 0.
 *
 * MEASURED, three takes into the Kit Pirate's 50 t hold: industrial 50 /
 * equipment 30 -> all 30 equipment, then 20 industrial (A9, wave 38,
 * a9_xp); food 40 / equipment 40 -> all 40 food, then 10 equipment; food
 * 15 / industrial 45 / equipment 25 -> all 45 industrial, then 5
 * equipment, the food untouched (backlog follow-up to cargofirst,
 * blc_pirate / blc_order). Whole commodities in turn, but no fixed order:
 * equipment came before industrial once and after it once, at the same
 * port, so neither price (wave 38's "costliest first") nor the stack sizes
 * decide it. A drawn start, then the commodity order, fits all three
 * (starts 2-5, 0 and 1). GUESS on the shape: a full shuffle fits too.
 */
export function npcPlunderCargoPlan(cargo: ReadonlyMap<string, number>,
    freeSpace: number, roll: number): [string, number][] {
    const count = STANDARD_COMMODITY_BASE_PRICES.length;
    const start = Math.min(count - 1, Math.max(0, Math.floor(roll * count)));
    const order: string[] = [];
    for (let i = 0; i < count; i++) {
        order.push(`cargo:${(start + i) % count}`);
    }
    order.push(...[...cargo.keys()].filter(key => key.startsWith('junk:'))
        .sort());
    let remaining = Math.max(0, Math.floor(freeSpace));
    const plan: [string, number][] = [];
    for (const key of order) {
        if (remaining <= 0) {
            break;
        }
        const take = Math.min(Math.max(0, Math.floor(cargo.get(key) ?? 0)),
            remaining);
        if (take > 0) {
            plan.push([key, take]);
            remaining -= take;
        }
    }
    return plan;
}

/**
 * MEASURED. How long a plunder boarder sits on its prize before the take:
 * reference A9, wave 38 — the pirate came alongside about 76 s and the
 * line came at 81.3 s (12.5-14 s after the disable in all seven runs, the
 * approach included). Frame-stepped ("NPC boarding approach (npcboard)"):
 * 3.9-6.2 s at rest on the player before the line, about 5 s on
 * average, in every plunder read; a fixed 5 s here (GUESS: the spread is
 * not modelled). The same
 * dock for an NPC hulk (GUESS: only the player was watched).
 */
export const NPC_PLUNDER_DOCK_MS = 5000;

/** TUNABLE. How far away a warship will notice a plunderable hulk. */
export const NPC_PLUNDER_SEEK_RANGE = 4000;
/**
 * ============================================================================
 * The approach and the dock: a boarder comes to rest ON its prize
 * ============================================================================
 *
 * MEASURED (docs/reference_experiments.md, "NPC boarding approach
 * (npcboard)"): on the original, frame by frame, in every plunder of a
 * disabled player read (wave 38's A9 runs, the 2026-11-28 overkill runs
 * and the npcboard runs: the stock Pirate govt and a hull with the stock
 * Manticore's motion among them), the pirate flies the last stretch
 * straight at the player at a steady 28-30 px/s relative (every long
 * approach, from 112-242 px, whatever the hull's top speed; 14 px/s in a
 * short hop), STOPS DEAD on top of him, centre on centre (the same 1-3 px offset
 * as the player's own sprite centre in every run), sits there with no
 * relative motion at all for 3.9-6.2 s (NPC_PLUNDER_DOCK_MS is their
 * mean), and the take ("... stolen!") comes on the very frame it starts
 * to move off (at about 20 px/s). It never takes anything while passing.
 *
 * NovaJS used to count a boarder as "alongside" anywhere within 140 px
 * below 60 px/s relative and then only waited out the dock: an inertial
 * hull (the stock Manticore, 90 px/s top speed) cruised in at 59.7 px/s,
 * started the dock 139 px out, coasted straight over the player and took
 * his cash 158 px out on the far side, still moving (Matthew, 2026-12-01:
 * "flew past me rather quickly ... and was able to take my credits").
 */
/** MEASURED. The relative speed a boarder flies its last stretch in at:
 * steerArrive cruises inside its slow radius at 0.9 x this (28.8 px/s),
 * the original's 28-30 px/s. Farther out (beyond the slow radius) it
 * flies at top speed (GUESS: the longest measured approach began 240 px
 * out, already at 29 px/s). */
export const NPC_BOARD_APPROACH_SPEED = 32;
/** How near the prize's centre a boarder has to come to stop on it. The
 * original stops centre on centre (within the 1-3 px a disc centroid
 * reads); 8 px is a GUESS that a hull flying in at the approach speed
 * (0.5 px a tick) cannot skip over, and too small to see. */
export const NPC_BOARD_REACH = 8;
/** The most relative speed a boarder may still have when it reaches the
 * prize and stops dead on it (the original came in at 28-29 px/s and
 * stopped within a frame or two). GUESS: above the approach speed with
 * room to spare, well under the 59.7 px/s flyby it must refuse. */
export const NPC_BOARD_STOP_SPEED = 40;
/** Once docked, the boarder stays docked while it is this close (it sits
 * velocity-matched on the prize, so it only drifts off if something shoves
 * one of them); farther, the dock is broken and starts again on the next
 * arrival. GUESS: twice the reach, a margin for one tick's drift. */
export const NPC_BOARD_HOLD_REACH = 2 * NPC_BOARD_REACH;

/**
 * Whether this NPC is a plunderer at all: the "Warships ... of this govt"
 * half of gövt Flags 0x1000. Split out so the decision step can decide in
 * one cheap test whether to look at hulks at all.
 */
export function npcPlundersHulks(aiType: number,
    plundersBeforeDestroying: boolean | undefined): boolean {
    return plundersBeforeDestroying === true
        && NPC_PLUNDER_BOARDER_AI_TYPES.has(aiType);
}

/**
 * Whether a warship of a plundering government would run a boarding
 * approach on this victim — the gövt Flags 0x1000 rule, as a pure
 * predicate over already-resolved facts so it can be pinned directly.
 */
export function npcPlunderEligible(boarder: {
    aiType: number, plundersBeforeDestroying: boolean | undefined,
}, victim: {
    /** The victim's NpcComponent aiType; undefined when it has no NPC
     * brain (a player's ship, a dev-spawned hull). */
    aiType: number | undefined,
    disabled: boolean,
    /** Its one plunder has already been spent (plunderSpent). */
    plunderSpent: boolean,
    /** It is a mission special ship — the flag's "non-mission". */
    missionShip: boolean,
    /** Somebody is flying it (ControlledByComponent). */
    controlled: boolean,
    /** It is a player's escort (PlayerEscortComponent). */
    playerEscort?: boolean,
    /** How the boarder's government regards it (govtDispositionTo). */
    disposition: GovtDisposition,
}): boolean {
    if (!npcPlundersHulks(boarder.aiType,
        boarder.plundersBeforeDestroying)) {
        return false;
    }
    if (!victim.disabled || victim.plunderSpent || victim.missionShip) {
        return false;
    }
    if (victim.controlled) {
        // ANY disabled player it does not count as an ally, not only an
        // enemy: MEASURED (reference "NPC plunder of disabled ships
        // (npcplunder)", cell pl): two warships of the stock Association
        // (gövt 176: 0x1000, not xenophobic, the player a clean neutral
        // they never fired on) came to a player who had disabled HIMSELF,
        // one sat on him and "20 tons of cargo and 7,650 credits
        // stolen!". GUESS: an ally is left alone.
        return NPC_PLUNDER_TAKES_FROM_PLAYERS
            && victim.disposition !== 'ally';
    }
    // A natural NPC hulk of any govt it does not count as an ally, if it
    // is trader-type. MEASURED (reference "NPC boarding of natural hulks
    // (npcboard2)"): stock Association warships (gövt 176) docked on a
    // disabled Pegasus of the NEUTRAL Tough Trader govt and captured it,
    // twice; Pirate warships captured Pegasus and Terrapin traders. GUESS:
    // "trader-type" (the Bible's word) keeps a warship-type hulk off the
    // list (no natural one was watched); it is finished instead. GUESS: an
    // unarmed plunderer boards the same hulks (cell u1 never met its hulk).
    return victim.disposition !== 'ally' && npcBoardsNpcHulk(victim);
}

/**
 * Whether an NPC hulk is of the kind a plunderer BOARDS rather than shoots:
 * an NPC brain of a trader-type AI (NPC_PLUNDER_VICTIM_AI_TYPES), nobody
 * flying it, and its one boarding not yet spent (by the player, a rival
 * player or another NPC: npcboard2, finding 3: such a hulk "can't be
 * boarded" and is shot). The disposition and the mission test are the
 * callers'.
 */
export function npcBoardsNpcHulk(victim: {
    aiType: number | undefined, plunderSpent: boolean, controlled: boolean,
    /** A player's escort (PlayerEscortComponent): finished, never
     * captured out from under its owner (GUESS, unmeasured). */
    playerEscort?: boolean,
}): boolean {
    return !victim.controlled && !victim.plunderSpent && !victim.playerEscort
        && victim.aiType !== undefined
        && NPC_PLUNDER_VICTIM_AI_TYPES.has(victim.aiType);
}

/**
 * ============================================================================
 * An NPC CAPTURES the natural hulk it boards (npcboard2)
 * ============================================================================
 *
 * MEASURED (reference "NPC boarding of natural hulks (npcboard2)"): in both
 * clean Association runs the boarder docked centre on centre 5.5-6 s and
 * the hulk was CAPTURED the moment it left: the target panel went from
 * "Disabled / Trader" to "Shield 0% / Assoc", and the ship flew on under
 * its own power with its shield regenerating from 0. Pirates captured
 * Pegasus and Terrapin traders the same way.
 *
 * GUESS, the odds (unmeasured: two boards, two captures): the player's own
 * (boardCaptureOdds), the boarder's crew against the hulk's, one board's
 * draw around the table's centre, capped at 75%. A crewless boarder never
 * captures, nor does anyone a derelict (capturable).
 *
 * `roll` is ONE uniform draw in [0, 1) from the seeded RandomResource,
 * taken as the dock ends; the odds' own draw is a salted hash of it
 * (as captureOddsDraw is for the player), so a board costs one draw.
 */
export function npcCaptureOdds(boarderUuid: string, hulkUuid: string,
    boarderCrew: number, hulkCrew: number, roll: number): number {
    const bits = Math.floor(roll * 0x100000000) >>> 0;
    return boardCaptureOdds(boarderCrew, hulkCrew, avalanche(hashString(
        `npc-capture:odds:${boarderUuid}:${hulkUuid}:${bits}`)));
}

/** Whether a board whose odds are `oddsPercent` captures, given the same
 * one draw `roll` the odds were salted with. */
export function npcCaptureSucceeds(oddsPercent: number,
    roll: number): boolean {
    return roll * 100 < oddsPercent;
}

/**
 * ============================================================================
 * A plunderer FINISHES every other disabled ship it comes across
 * ============================================================================
 *
 * MEASURED (docs/reference_experiments.md, "NPC plunder of disabled ships
 * (npcplunder)", 2026-12-21; Matthew's playtest: "assoc ships are not
 * plundering disabled ships"). On the original, an ARMED AI 3 of a 0x1000
 * government goes after a disabled ship of any government it does not
 * count as an ally, not only its enemies, and shoots it until it is
 * destroyed. It never docked on these hulks, all of them MISSION ships
 * (mission 977); a NATURAL trader hulk it boards and captures instead
 * (reference "NPC boarding of natural hulks (npcboard2)",
 * npcBoardsNpcHulk), and finishes only once its boarding is spent:
 *  - n1: an Association warship (gövt 176; its enemies are the pirate and
 *    Marauder classes only) arrived 12 s into the run, made strafing passes
 *    through a disabled AI 1 trader of a NEUTRAL govt and destroyed it
 *    10 s later, then flew off;
 *  - st: the stock Association traffic (düde 228's own hulls) had the same
 *    hulk under fire at the take-off and destroyed it within 2 s;
 *  - p1: a disabled trader of the stock Pirate govt (an Association enemy):
 *    destroyed within 4 s;
 *  - n3: a disabled AI 3 (warship-type) hulk of the neutral govt:
 *    destroyed about 4.5 s after the first pass;
 *  - f1: a disabled Federation (gövt 128) trader: two Association
 *    warships closed on it and destroyed it within about 3 s, no dock;
 *  - ctl, the control: the same warship in a govt WITHOUT 0x1000 (kit
 *    gövt 360) passed the neutral hulk again and again for 150 s and never
 *    destroyed it.
 * With distarget (2026-11-30: the stock Pirate govt destroys a disabled
 * Federation trader, no stop; its victims were mission-placed too), the
 * flag's "plunder ... before destroying them" reads: board a natural
 * trader, destroy what cannot be boarded.
 *
 * A disabled PLAYER is boarded first (npcPlunderEligible); once his one
 * plunder is spent he is a hulk like any other to every plunderer except
 * the one that robbed him, which lets him go (npc/let_go.ts; reference A9,
 * wave 38: a lone pirate never shot him again). MEASURED (pl): with two
 * Association warships about, after the take both made passes through
 * him and "Ship destroyed." came 17 s later. GUESS: which of the two
 * fired is not told apart (two identical discs).
 *
 * Scope: the finisher is AI 3 (NPC_PLUNDER_BOARDER_AI_TYPES; every stock
 * Association düde is AI 3), armed (an unarmed one hunts nobody), and not a mission
 * special ship of a live mission (the flag's "non-mission"; GUESS for the
 * finishing). NPC_FINISH_VICTIM_AI_TYPES says which hulks.
 */
export function npcPlunderFinishesHulk(boarder: {
    aiType: number, plundersBeforeDestroying: boolean | undefined,
    armed: boolean,
}, victim: {
    /** The hulk's NpcComponent aiType; undefined for a player's ship. */
    aiType: number | undefined,
    missionShip: boolean,
    /** Somebody is flying it (ControlledByComponent). */
    controlled: boolean,
    /** Its one plunder is already spent (plunderSpent). */
    plunderSpent: boolean,
    /** It is a player's escort (PlayerEscortComponent). */
    playerEscort?: boolean,
    disposition: GovtDisposition,
}): boolean {
    if (!boarder.armed || !npcPlundersHulks(boarder.aiType,
        boarder.plundersBeforeDestroying)) {
        return false;
    }
    if (victim.missionShip || victim.disposition === 'ally') {
        return false;
    }
    if (victim.controlled) {
        return victim.plunderSpent;
    }
    // A natural trader-type hulk not yet boarded is BOARDED (and usually
    // captured) instead: npcPlunderEligible, reference npcboard2. Its
    // boarders' wingmates hold their fire meanwhile (npcboard2 181742: a
    // larger Association hull hovered by the dock and did not shoot).
    if (npcBoardsNpcHulk(victim)) {
        return false;
    }
    return victim.aiType === undefined
        || NPC_FINISH_VICTIM_AI_TYPES.has(victim.aiType);
}

/**
 * Whether an NPC on a plunder approach has arrived ON the hulk: within
 * NPC_BOARD_REACH of its centre and no faster than NPC_BOARD_STOP_SPEED
 * relative to it. The steering then stops it dead there, velocity matched
 * (NpcSteeringSystem's 'board' arm), and the dock begins. Unlike the
 * player's gate (boardingBlockedReason) no axis alignment is asked for.
 */
export function npcBoardArrived(boarder: MovementState,
    hulk: MovementState): boolean {
    return hulk.position.subtract(boarder.position).lengthSquared
        <= NPC_BOARD_REACH * NPC_BOARD_REACH
        && hulk.velocity.subtract(boarder.velocity).lengthSquared
        <= NPC_BOARD_STOP_SPEED * NPC_BOARD_STOP_SPEED;
}

/**
 * Whether a DOCKED boarder is still sitting on its hulk: within
 * NPC_BOARD_HOLD_REACH and not moving off it (NPC_BOARD_STOP_SPEED).
 * NpcPlunderBoardSystem asks this every tick of the dock, so the take
 * only ever happens with the boarder on top of its prize; a dock that
 * breaks starts again from the next arrival.
 */
export function npcBoardDocked(boarder: MovementState,
    hulk: MovementState): boolean {
    return hulk.position.subtract(boarder.position).lengthSquared
        <= NPC_BOARD_HOLD_REACH * NPC_BOARD_HOLD_REACH
        && hulk.velocity.subtract(boarder.velocity).lengthSquared
        <= NPC_BOARD_STOP_SPEED * NPC_BOARD_STOP_SPEED;
}

/**
 * ============================================================================
 * A plunderer's fire never kills its prize
 * ============================================================================
 *
 * MEASURED (docs/reference_experiments.md, "Plunder overkill (A9)",
 * 2026-11-28). On the original, a xenophobic gövt 0x1000 warship (AI 3)
 * with a 3000-damage bolt fired point-blank at a 1500-armor, shieldless
 * player hull (AI 1) as it took off: one hit of twice the hull's whole
 * armor, and the player was NOT destroyed. The line read "Ship
 * disabled.", the armor bar was empty, and 4.2 s later "20 tons of cargo
 * and 2,850 credits stolen!", then the pirate left. The CONTROL was the
 * same hull and the same gun in a govt with the same flags minus 0x1000
 * (0x0001 only). It destroyed the player with the same first hit ("Ship
 * destroyed."). So the clamp comes from the plunderer, not from a general
 * "no single hit kills from above the disable line" rule: the Bible's
 * "plunder ... before destroying them" holds even against overkill.
 * Nine plunder runs in all, never a kill: a hit from 40% armor to below
 * zero, a four-bolt volley landing together, a warship-type (AI 3) player
 * hull, and the stock Pirate govt 137 were all clamped and plundered.
 *
 * NovaJS: a hit whose FIRING SHIP would plunder the victim floors the
 * victim's armor at NPC_PLUNDER_ARMOR_FLOOR instead of 0. The victim ends
 * up disabled and gets boarded rather than destroyed. The weapon
 * collision handlers ask combat/plunder_spare.ts and put the floor on
 * DamagedEvent.armorFloor; ship/death_plugin.ts's DamageSystem applies
 * it. The test is npcPlunderEligible, asked as if the victim were already disabled and
 * hostile (the shot is the hostility). Scope, as measured:
 *  - the firer is an AI 3 of a 0x1000 govt (MEASURED).
 *  - the victim is the player (MEASURED). NOT an NPC: the stock Pirate
 *    govt's AI 3 shot an unarmed AI 1 trader of the Federation through its
 *    disable and destroyed it, no plunder stop (reference "Disabled
 *    targets: jammers, finishing, boarding (distarget)"; the earlier GUESS
 *    spared a non-mission AI 1/2 NPC too).
 *  - the victim's one plunder is not yet spent (GUESS: once it has been
 *    robbed, nothing holds the next shot back).
 */
export function npcPlunderSparesVictim(firer: {
    aiType: number, plundersBeforeDestroying: boolean | undefined,
}, victim: {
    aiType: number | undefined,
    plunderSpent: boolean,
    missionShip: boolean,
    controlled: boolean,
}): boolean {
    return victim.controlled && npcPlunderEligible(firer,
        { ...victim, disabled: true, disposition: 'enemy' });
}

/**
 * The least armor a plunderer's hit leaves: MEASURED, 1 point. On a
 * 30-armor hull (5 px of the bar a point) the 3000-damage hit left 4 px
 * past the bar's edge, where the non-plunder control's kill left none
 * (reference "Plunder overkill (A9)", weak_trp / weak_trc). The same as a
 * disable-only weapon's floor (DISABLE_ONLY_ARMOR_FLOOR).
 */
export const NPC_PLUNDER_ARMOR_FLOOR = 1;
