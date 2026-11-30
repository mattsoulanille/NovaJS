/**
 * How a cloaking device fades a ship out and back in (display only).
 *
 * MEASURED: reference "How a cloak fades (cloakfade)" (2026-11-29,
 * docs/reference_experiments.md): the player and its escorts flying solid
 * 255 disc hulls in open space, read frame by frame at 30 fps on the
 * original, 13 transitions per run in two runs:
 *  - Every fade runs CLOAK_FADE_MS (39-40 recorded frames, about 1.32 s),
 *    out and in alike.
 *  - Escorts (and, by the same rule, other ships) fade LINEARLY between
 *    fully visible and nothing. The player's own cloaked escorts then show
 *    a faint silhouette (CLOAKED_ALPHA_OWN_ESCORT, ship_animation_plugin.ts)
 *    that pops in a few frames after the fade-out ends and drops out as the
 *    fade-in starts.
 *  - The player's own ship goes down to a ghost of CLOAKED_ALPHA_SELF, not
 *    to nothing, on a curve with a STEP half way (selfCloakAlpha): its level
 *    falls about 0.73 over the whole fade, drops 0.155 at once at half way,
 *    and so reaches the ghost a few frames early (37 frames end to end).
 *    Decloaking runs the same curve backwards, which is why its rise starts
 *    a few frames after the key and its step comes at about 0.8 s.
 *  - A cloak turned the other way mid-fade turns round from where it is
 *    (the one press the original accepted mid-fade did; see the reference
 *    for the presses it ignored); see CloakFadeTrack.
 *  - oütf ModVal 0x0001 "Faster fading" (EVN Bible) changed NOTHING: a
 *    0x0003 device faded the player and an escort frame for frame like the
 *    stock Wraith device (0x0002) beside it, so NovaJS ignores the bit.
 *
 * Not modelled: the original ignores a `u` pressed early in a fade (0.4 and
 * 0.65 s into a cloak, 0.4 and 1.17 s into a decloak) and accepted one
 * 1.13 s into a cloak. NovaJS's sim toggles at once, and this turns the
 * fade round instead.
 */

/** Every cloak fade, out or in (ms). MEASURED: 39.3-40.5 recorded frames
 * at 30 fps for every full escort fade of both runs (the linear fit
 * between 15 % and 85 %). */
export const CLOAK_FADE_MS = 1320;

/** How visible the player's own cloaked ship stays (a solid cyan disc of
 * 253 read 56 cloaked, every cycle). */
export const CLOAKED_ALPHA_SELF = 0.22;
/** The player's own ship: how far its level falls over a whole fade, not
 * counting the step (0.018 a recorded frame on both sides of the step). */
export const SELF_FADE_SLOPE = 0.73;
/** The player's own ship: the level's step at half way (0.67 -> 0.51 on
 * the way out, 0.51 -> 0.66 on the way in, every fade). */
export const SELF_FADE_STEP = 0.155;

/**
 * One ship's fade. `progress` runs from 0 (fully visible) to 1 (fully
 * cloaked); `start` is the display time (ms) the current direction began
 * and `from` the progress it began at, so a toggle mid-fade turns the fade
 * round from where it was.
 */
export interface CloakFadeTrack {
    cloaked: boolean;
    start: number;
    from: number;
}

/** The fade's progress at display time `now` (0 visible .. 1 cloaked). */
export function cloakFadeProgress(track: CloakFadeTrack, now: number,
    fadeMs = CLOAK_FADE_MS): number {
    const moved = fadeMs > 0 ? Math.max(0, now - track.start) / fadeMs
        : Infinity;
    return track.cloaked ? Math.min(1, track.from + moved)
        : Math.max(0, track.from - moved);
}

/**
 * Advances a ship's fade to display time `now` for its current cloak
 * state. `ageMs` is how long ago the cloak actually switched, when that is
 * known (the pilot's synced CloakActiveState.since against the sim clock),
 * so a fade seen late (a graphic made mid-fade, a slow frame) is still in
 * phase; without it (NPC and escort cloaks) the switch is taken to be now.
 * A ship seen for the first time with no age starts settled in its state
 * (no fade for a ship that comes on screen already cloaked).
 */
export function stepCloakFade(track: CloakFadeTrack | undefined,
    cloaked: boolean, now: number, ageMs?: number,
    fadeMs = CLOAK_FADE_MS): CloakFadeTrack {
    const age = ageMs === undefined || !Number.isFinite(ageMs)
        ? undefined : Math.max(0, ageMs);
    if (!track) {
        if (age === undefined) {
            return { cloaked, start: now, from: cloaked ? 1 : 0 };
        }
        return { cloaked, start: now - age, from: cloaked ? 0 : 1 };
    }
    if (track.cloaked === cloaked) {
        return track;
    }
    const switchedAt = now - (age ?? 0);
    return {
        cloaked,
        start: switchedAt,
        from: cloakFadeProgress(track, switchedAt, fadeMs),
    };
}

/** Who is looking at a cloaked ship, which sets how much of it is left. */
export type CloakViewer =
    /** The local player's own ship: a ghost of CLOAKED_ALPHA_SELF. */
    | 'self'
    /** The local player's own escort: gone, then a faint silhouette. */
    | 'ownEscort'
    /** Revealed by the local player's cloak scanner (ModVal 0x0002). */
    | 'revealed'
    /** Anyone else's ship: gone. */
    | 'other';

/** The player's own ship's level at fade `progress` (see the module
 * comment): a straight fall with a step at half way, held at the ghost. */
export function selfCloakAlpha(progress: number): number {
    const p = Math.min(1, Math.max(0, progress));
    const level = 1 - SELF_FADE_SLOPE * p - (p >= 0.5 ? SELF_FADE_STEP : 0);
    return Math.max(CLOAKED_ALPHA_SELF, level);
}

/**
 * A ship's cloak alpha at fade `progress`, `cloaked` being the way the
 * fade is going. The player's own ship fades to its ghost
 * (selfCloakAlpha). Other ships fade linearly to nothing; the player's own
 * escorts then show their silhouette (`floor`) once fully cloaked, and lose
 * it the moment a fade-in starts. GUESS: a scanner-revealed ship fades
 * linearly to its `floor` (not measured).
 */
export function cloakFadeAlpha(progress: number, cloaked: boolean,
    viewer: CloakViewer, floor: number): number {
    const p = Math.min(1, Math.max(0, progress));
    switch (viewer) {
        case 'self':
            return selfCloakAlpha(p);
        case 'revealed':
            return 1 - p * (1 - floor);
        case 'ownEscort':
            return cloaked && p >= 1 ? floor : 1 - p;
        case 'other':
            return 1 - p;
    }
}
