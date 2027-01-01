/**
 * Display-side smoothing of the two sprite effects that follow a ship's
 * steering inputs: the banking sprite set (shän Flags 0x0001: "the first
 * set of sprites is used for level flight, the second for banking left,
 * and the third for banking right") and the engine glow (shän GlowImage).
 *
 * Both used to be a direct, per-display-frame function of the simulation's
 * `MovementState.turning` / `.accelerating`, so a ship whose steering
 * flickers those inputs for single ticks — an NPC converging on a heading,
 * or briefly turning retrograde for one tick (#357) — flickered between
 * its level and banked sprite sets and blinked its engine glow off and on.
 * The original waits before banking and fades its glow in and out.
 *
 * DISPLAY-ONLY: nothing here feeds back into the simulation or the wire.
 * The state lives with the display entity's AnimationGraphic and is driven
 * by the display world's clock (TimeResource), never Date.now.
 */
import { MovementPhysics, MovementType } from 'nova_ecs/plugins/movement_plugin';

/**
 * How long a ship must turn continuously in the same direction before it
 * shows its bank-left / bank-right sprite set. The maintainer's estimate of
 * the original ("it waits for like half a second of turning before
 * rendering the turning frames", #357); to be tuned against the original.
 */
export const BANK_DELAY_MS = 500;

/**
 * How long `turning` may read zero inside a turn before the turn counts as
 * over: a shorter gap neither drops a bank already shown nor restarts the
 * BANK_DELAY_MS clock. A longer zero un-banks (back to level flight) and
 * the next turn starts the delay from scratch.
 *
 * Why not un-bank on the first zero frame: a ship holding a turn does not
 * always read a steady ±1. An NPC steering with `turnTo` snaps onto its
 * goal heading — and reads turning 0 for that frame — whenever the goal is
 * within one frame's turn, which while tracking a moving goal means
 * isolated zero frames inside a sustained turn (measured in a headless
 * browser on #357: zero runs of 1-2 display frames inside same-direction
 * turns of a Fed Destroyer, 37-75 ms at that run's 27 fps). The display
 * world also re-runs that snap on its own clock between snapshots.
 * Measured the other way, the player's held arrow key (keydown + repeat
 * keydowns, no keyup) gave an unbroken run of -1 for the whole hold, so
 * the hold costs a deliberately released key only this much extra bank.
 * 100 ms bridges those gaps (≈6 frames at 60 Hz) while staying far below
 * BANK_DELAY_MS, so a genuine wiggle — a direction change, which always
 * resets — still never banks. The hold is measured from the first ZERO
 * frame, not from the last frame, so a slow display (frames further apart
 * than the hold) never mistakes a steady turn for a gap.
 */
export const BANK_GAP_HOLD_MS = 100;

/**
 * How long the engine glow takes to fade fully in when thrust starts, and
 * fully out when it stops: a linear ramp at a CONSTANT rate of one
 * thrust level per GLOW_FADE_MS, so the afterburner's brighter level
 * (AFTERBURNER_GLOW_LEVEL) takes proportionally longer to reach from dark
 * and the step between thrust and burner is quick. The EV Nova Bible's
 * shän text says nothing about an engine-glow fade (WeapDecay is the
 * WEAPON glow's).
 *
 * MEASURED (reference "Engine glow under the afterburner (abglow)", four
 * stock hulls, 60 fps recordings): 10%-90% of the fade took 0.28-0.35 s
 * either way (0.37-0.44 s for the whole ramp); from dark to the burner's
 * 1.4x level 0.45-0.53 s (about 0.43 s per thrust level), the burner back
 * down to dark 0.35-0.40 s, thrust <-> burner 0.07-0.18 s. Was 500, the
 * maintainer's estimate ("Takes ~1/2 a second", #357).
 */
export const GLOW_FADE_MS = 400;

/**
 * The engine glow's brightness at full thrust, as a fraction of the glow
 * sprite's own (the layer's alpha; the glow is drawn additively), before
 * the flicker: the original draws the plume DIMMER than its art.
 * MEASURED (abglow): the screen glow is linear in the sprite's pixel
 * values (rms 2-4 grey levels), at 0.52-0.59 of them in the dimmest
 * frames of a steady thrust and 0.66-0.76 in the brightest (Starbridge,
 * Fed Destroyer, Thunderhead, Leviathan); the hull's own pixels came
 * through the capture unchanged, so the capture did not dim it.
 */
export const ENGINE_GLOW_ALPHA = 0.57;

/**
 * The engine glow's flicker: each drawn frame adds a uniform random
 * 0..ENGINE_GLOW_FLICKER (in the same art-brightness units) on top of the
 * level, so the depth is the same whether the engine thrusts or burns.
 * MEASURED (abglow): a new level nearly every drawn frame, spanning 0.14-
 * 0.18 of the art's brightness under thrust AND under the afterburner
 * (0.14-0.16), on every hull: a fixed depth that is relatively shallower
 * on the brighter burner glow (min/max 0.84-0.86 against 0.77-0.80).
 * Was a multiplicative 0.8-1.0 shimmer.
 */
export const ENGINE_GLOW_FLICKER = 0.15;

/**
 * The glow level an engaged afterburner drives toward, in thrust levels
 * (thrust is 1). The SAME glow image (per-pixel ratio burner / thrust
 * 1.40-1.45, no new pixels), just brighter: the 4-hull floors 0.75-0.86
 * against 0.52-0.59 (x 1.44), means 0.81-0.94 against 0.58-0.68 (x 1.39-
 * 1.41). MEASURED (abglow), the player's own burner with or without Up.
 */
export const AFTERBURNER_GLOW_LEVEL = 1.44;

/**
 * How far over its own (ion-cut) acceleration a ship's effective
 * acceleration must be for the display to read its afterburner as
 * engaged. The simulation keeps no "burning" flag the display could read,
 * but every burner raises the effective acceleration it syncs: the
 * player's by AFTERBURNER_THRUST_FACTOR (5.4), an AI burner by
 * AI_AFTERBURNER_FACTOR (1.6), and nothing else raises it outside a jump
 * (the jump burn replaces it; the caller leaves jumps out).
 */
export const AFTERBURNER_DETECT_RATIO = 1.3;

/**
 * Whether a ship's afterburner reads as engaged on the display: its
 * synced effective acceleration (MovementPhysics) against the hull's own
 * acceleration times the ionization cut. Never during a jump sequence,
 * whose departure burn replaces the acceleration outright. Pure.
 */
export function afterburnerEngaged(effectiveAcceleration: number,
    ownAcceleration: number, jumping: boolean): boolean {
    return !jumping && ownAcceleration > 0
        && effectiveAcceleration > ownAcceleration * AFTERBURNER_DETECT_RATIO;
}

/** What drives a ship's engine glow: its thrust input and whether its
 * afterburner reads as engaged (afterburnerEngaged). */
export interface GlowDrive {
    readonly accelerating: number;
    readonly afterburning: boolean;
}

/**
 * The glow drive of a ship, given its own and, while it is CARRIED on its
 * formation station (Formation.carried: the simulation moves it at its
 * leader's velocity with no thrust of its own), its leader's: a carried
 * follower shows its leader's drive, so its engines glow while the
 * leader thrusts, brighter while the leader burns, and go dark when the
 * leader coasts. Pure; display-only.
 *
 * MEASURED (reference "Fighters joining an afterburning carrier
 * (fighterjoin)", Matthew 2026-11-30: escorts "keeping pace with the
 * parent ship ... are not showing their engine glow, while in original
 * Nova, they do"): three Fed Vipers and two hired Lightnings held in their
 * slots behind a Starbridge glowed while it thrust, from rest AND at its
 * steady top speed; at the burner level while it burned (Up + z, and z
 * alone from a coast: the Vipers' lit pixels about twice the thrust
 * count, as the Starbridge's own); dark while it coasted, and dark while
 * it turned about on Down. They faded with the leader, in the same
 * frames (Up released: the Starbridge's glow and the Vipers' faded out
 * together, both gone 0.2-0.3 s after the release).
 */
export function glowDrive(own: GlowDrive, carried: boolean,
    leader: GlowDrive | undefined): GlowDrive {
    return carried && leader ? leader : own;
}

/**
 * How hard an inertialess ship's engines work to hold its speed: its speed as
 * a share of its top speed. They never go dark while it moves, since it would
 * stop without them (Matthew 2026-12-29; not measured on the original). 0 for
 * any other ship, which coasts, and for a disabled one. Pure; display-only.
 */
export function cruiseGlow(physics: MovementPhysics | undefined,
    speed: number, disabled: boolean): number {
    return physics?.movementType === MovementType.INERTIALESS && !disabled
        && physics.maxVelocity > 0
        ? Math.min(1, speed / physics.maxVelocity) : 0;
}

export type BankDirection = -1 | 0 | 1;
export type FrameSetName = 'normal' | 'left' | 'right';

export interface BankState {
    /** The direction of the turn in progress (0: not turning). */
    readonly direction: BankDirection;
    /** Display time the turn in progress started. */
    readonly since: number;
    /**
     * Display time of the first frame of the zero run the turn is in the
     * middle of, or null while `turning` reads `direction`. The gap hold
     * is measured from here — never from the last frame, so a slow or
     * stalled display (long frames) does not break a steady turn.
     */
    readonly zeroSince: number | null;
    /** Display time of the frame this state was computed for. */
    readonly at: number;
    /** The set shown: -1 bank left, 1 bank right, 0 level. */
    readonly banked: BankDirection;
}

export interface GlowState {
    /**
     * Smoothed glow level in thrust levels: 0 dark, 1 full thrust, up to
     * AFTERBURNER_GLOW_LEVEL on the burner (before the flicker; see
     * engineGlowAlpha).
     */
    readonly level: number;
    /** Display time `level` was computed at. */
    readonly at: number;
}

/**
 * Everything this module keeps for one graphic. `owner` is the display
 * entity the state was built for: a pooled AnimationGraphic is reused for
 * other entities, and a stale bank or glow must never carry over.
 */
export interface ShipMotionDisplayState {
    readonly owner: string;
    readonly bank: BankState;
    readonly glow: GlowState;
}

function level(now: number): BankState {
    return { direction: 0, since: now, zeroSince: null, at: now, banked: 0 };
}

function frameSet(banked: BankDirection): FrameSetName {
    return banked < 0 ? 'left' : banked > 0 ? 'right' : 'normal';
}

/**
 * The bank rule: (previous state, turning, now) → (state, frame set).
 *
 * - Banks only after `turning` has held the same sign for BANK_DELAY_MS.
 * - A change of direction restarts the delay at once (and levels the
 *   ship): a ±1 wiggle faster than the delay never banks.
 * - A zero no longer than BANK_GAP_HOLD_MS is bridged (bank and clock
 *   kept); a longer one un-banks and ends the turn.
 * - The display clock running backwards (a rebuilt world) starts afresh.
 */
export function stepBank(prev: BankState | undefined, turning: number,
    now: number): { state: BankState, frames: FrameSetName } {
    const sign = Math.sign(turning) as BankDirection;
    // No state yet, or the display clock ran backwards: start level.
    const p = !prev || now < prev.at ? level(now) : prev;
    // Is the turn in progress still alive? Yes while turning reads its
    // direction, and through a zero run no longer than the hold.
    const alive = p.direction !== 0
        && (p.zeroSince === null || now - p.zeroSince <= BANK_GAP_HOLD_MS);

    let state: BankState;
    if (sign === 0) {
        if (alive) {
            // Bridging a gap: keep the bank and the delay clock.
            state = { ...p, zeroSince: p.zeroSince ?? now, at: now };
        } else {
            state = level(now);
        }
    } else if (alive && sign === p.direction) {
        const banked = now - p.since >= BANK_DELAY_MS ? sign : p.banked;
        state = { ...p, zeroSince: null, at: now, banked };
    } else {
        // A new turn, or a reversal: level until the delay elapses again.
        state = {
            direction: sign, since: now, zeroSince: null, at: now,
            banked: BANK_DELAY_MS <= 0 ? sign : 0,
        };
    }
    return { state, frames: frameSet(state.banked) };
}

/**
 * The glow rule: a linear ramp at one thrust level per GLOW_FADE_MS toward
 * the target: `accelerating` clamped to [0, 1] (an inertialess ship
 * braking reads -1, which never lit the glow), times
 * AFTERBURNER_GLOW_LEVEL while the ship's afterburner is engaged. First
 * sight of a ship starts AT the target, so a ship that is already
 * thrusting when it comes on screen (or a pooled graphic handed to one)
 * shows its glow without fading in.
 */
export function stepGlow(prev: GlowState | undefined, accelerating: number,
    now: number, afterburning = false): GlowState {
    const target = Math.min(1, Math.max(0, accelerating))
        * (afterburning ? AFTERBURNER_GLOW_LEVEL : 1);
    if (!prev || now < prev.at) {
        return { level: target, at: now };
    }
    const maxStep = GLOW_FADE_MS <= 0 ? Infinity
        : (now - prev.at) / GLOW_FADE_MS;
    const delta = target - prev.level;
    const level = Math.abs(delta) <= maxStep
        ? target : prev.level + Math.sign(delta) * maxStep;
    return { level, at: now };
}

/**
 * The glow layer's alpha for a smoothed glow `level` (stepGlow) and a
 * uniform random `flicker` in [0, 1) drawn afresh every frame: the level's
 * share of ENGINE_GLOW_ALPHA plus up to ENGINE_GLOW_FLICKER on top. The
 * flicker's depth follows the level up to full thrust (a fading glow
 * flickers less) and stays at full depth above it, as the original's
 * does on the afterburner. Pure (the caller supplies the randomness:
 * display-only, never the simulation's RNG).
 */
export function engineGlowAlpha(level: number, flicker: number): number {
    const alpha = level * ENGINE_GLOW_ALPHA
        + Math.min(1, level) * ENGINE_GLOW_FLICKER * flicker;
    return Math.min(1, Math.max(0, alpha));
}

/**
 * One display frame of both rules for the graphic drawing entity `owner`.
 * State built for a different entity (a pooled graphic reused) is
 * discarded first. `glow` is the smoothed level (engineGlowAlpha turns it
 * into the layer's alpha).
 */
export function stepShipMotionDisplay(
    prev: ShipMotionDisplayState | undefined, owner: string,
    turning: number, accelerating: number, now: number,
    afterburning = false,
): { state: ShipMotionDisplayState, frames: FrameSetName, glow: number } {
    const own = prev?.owner === owner ? prev : undefined;
    const bank = stepBank(own?.bank, turning, now);
    const glow = stepGlow(own?.glow, accelerating, now, afterburning);
    return {
        state: { owner, bank: bank.state, glow },
        frames: bank.frames,
        glow: glow.level,
    };
}
