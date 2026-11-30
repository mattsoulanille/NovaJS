import { NpcState } from './npc_component.js';

/**
 * ============================================================================
 * Stray fire from a player's side: how much it takes to provoke an NPC
 * ============================================================================
 *
 * Reference "Stray shots and hostility (strayshot)" in
 * docs/reference_experiments.md (Matthew, 2026-11-29: "I think ships are a
 * bit too eager to become hostile due to stray shots"). A neutral ship sat
 * ON the port the player took off from, so every shot he fired started
 * inside it and hit it, whatever he was aiming at:
 *
 *  - a hit while the player TARGETS the ship turns it hostile at once (one
 *    10-damage bolt: red brackets, "Status: Hostile", it fires back);
 *  - a STRAY hit, with nothing targeted or with another ship targeted,
 *    does not, nor do a few more. What turns the ship is being kept UNDER
 *    stray fire: it is neither the number of hits nor their damage. An AI 3
 *    warship hit every 0.93 s turned on the hit that came about 3.7 s into
 *    the volley (three times in four) and never within 2.8 s; hit every
 *    0.33 s it held out 3.3 s (eleven hits) and turned 4.3-5.3 s in; ten
 *    hits in pairs 3.3 s apart never turned it, nor one or two 50-damage
 *    hits, nor four hits and one more 45 or 95 s later. An AI 4
 *    interceptor took about 5.6-8.4 s of it.
 *
 * So a player-side stray is not an attack until it has gone on long
 * enough: each shooter's stray hits on the victim are timed (NpcState
 * `strayFrom` / `strayStart` / `strayLast`), a pause longer than
 * STRAY_GAP_MS starts the clock over, and the stray hit that lands
 * strayProvokeMs(aiType) or more after the first provokes the victim, as
 * an aimed hit does. A hit from another shooter starts over for that one.
 */

/** A pause in one shooter's stray fire longer than this starts its clock
 * over. MEASURED (strayshot and its backlog follow-up, AI 3, eight-hit
 * volleys): hits 0.93 and 1.06 s apart kept it running (turned 3.7 / 5.3 s
 * in); 1.33, 1.73 (x2), 2.13 (x2) and 2.63 s apart never added up in 9-18
 * s; the edge is soft: 1.13 s never, 1.21 s once in two, 1.28 s twice in
 * two, each of those late (7-9 s in). 1.2 s splits it. */
export const STRAY_GAP_MS = 1_200;

/** How long under one shooter's stray fire turns a ship, by AI type.
 * MEASURED for AI 3: hits 0.93 s apart turned it on the fifth (3.72 s in,
 * three times in four), never by the fourth (2.79 s); hits 0.33 s apart
 * never within 3.3 s and always by 4.3-5.3 s. AI 4: not by 3.72 s, turned
 * about 5.6-8.4 s in (three volleys). AI 1 and AI 2 (backlog follow-up,
 * hits 1.06 s apart): neither by 5.3 s; AI 1 turned 5.3, 7.4-8.5 and 8.5
 * s in, AI 2 4.3-5.3, 6.4-7.4 and 6.4 s in, where an AI 3 at that pace
 * took about 5.3 s: slower than a warship, about an interceptor's time. */
export function strayProvokeMs(aiType: number): number {
    return aiType === 3 ? 3_700 : 6_500;
}

/**
 * Times one STRAY hit (not aimed at `npc`, from a ship on a player's side)
 * on `npc` and says whether it now provokes. Only a hit that does shield or
 * armor damage counts (`dealt` > 0; GUESS: every measured stray did
 * damage). Once it provokes, the clock is dropped (the provocation is
 * recorded as the aggressor instead).
 *
 * Mutates synced NpcState fields in place, from sim-only inputs (the sim
 * clock `now`), so every peer keeps the same clock.
 */
export function strayProvokes(npc: NpcState, source: string,
    dealt: number, now: number): boolean {
    if (dealt <= 0) {
        return false;
    }
    const running = npc.strayFrom === source && npc.strayStart !== undefined
        && npc.strayLast !== undefined && now - npc.strayLast <= STRAY_GAP_MS;
    const start = running ? npc.strayStart! : now;
    if (now - start >= strayProvokeMs(npc.aiType)) {
        clearStrayTally(npc);
        return true;
    }
    npc.strayFrom = source;
    npc.strayStart = start;
    npc.strayLast = now;
    return false;
}

/** Drops `npc`'s stray clock. */
export function clearStrayTally(npc: NpcState): void {
    delete npc.strayFrom;
    delete npc.strayStart;
    delete npc.strayLast;
}

/**
 * What a hit takes off: the larger of its shield and armor damage, scaled
 * like DamageSystem scales it. strayProvokes only asks whether it is above
 * zero.
 */
export function strayHitDamage(damage: { shield: number, armor: number },
    scale = 1): number {
    return Math.max(0, damage.shield * scale, damage.armor * scale);
}
