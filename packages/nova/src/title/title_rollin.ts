/**
 * The title screen's button roll-in: the original's sequence, measured on
 * the reference Mac (docs/reference_experiments.md, "Title button
 * roll-in" and "Remeasure: findings that had leaned on the original's
 * code"). The sounds are a GUESS (the recordings have no audio).
 *
 * Every time the main screen appears (first open and every return from the
 * game) the original plays three "slide" filmstrips over the centre panel,
 * one per button row (PICTs 8030 "Slide upper", 8031 "Slide middle", 8032
 * "Slide lower"; spïn 608-610 give their 1 x 11 / 1 x 10 / 1 x 11 grids).
 * The red button blanks slide in from the panel's outer edges; when a row's
 * strip ends, that row's real buttons (rlëD 8050-8055, with their labels)
 * are drawn instead. The centre emblem (rlëD 8020) stays hidden until all
 * three rows are done and then fades in.
 *
 * The clock is the Mac's TickCount (60.15 Hz). One strip frame a tick,
 * and each row starts 5 ticks after the one above (MEASURED: in every
 * recorded roll-in the middle row trails the upper by 5 frames and the
 * lower the middle by 5), written as starting indices -1, -6 and -11
 * (GUESS for other strips: half the previous row's frame count, which is
 * 5 for the stock 11 / 10). Every unfinished row advances one a tick; a
 * negative index draws nothing (the background's empty slot shows). The
 * sounds are a GUESS from their names: snd 602 "Menu button start" as a
 * row starts, snd 603 "Menu button end" as it lands. So:
 *
 *   tick  1: upper strip frame 0 shows
 *   tick  2: 602 (upper)            tick 12: 603 (upper), 602 (lower)
 *   tick  7: 602 (middle)           tick 16: 603 (middle)
 *                                   tick 22: 603 (lower): all done
 *
 * and the emblem's alpha (0..32, 4 a tick) runs up from that last tick,
 * full at tick 29 (MEASURED: the emblem fades in over about 4 recorded
 * frames right after the last row lands). 22 ticks is 0.37 s, which the
 * recordings match frame for frame.
 *
 * Input: a click on the logo mid-roll SKIPS the roll-in (MEASURED,
 * remeasure 2026-11-28: every row that had not landed showed its buttons
 * 2-3 recorded frames after the click, a row that had not started never
 * showed its strip); whether the skip plays 603 is a GUESS (no audio: here
 * it does not). A click on a button whose row has not landed presses it
 * too (MEASURED: About Nova, clicked before its row started, opened).
 * Keys never skip (MEASURED: Space), but the hotkeys act at once
 * (MEASURED: `a` opened About mid-roll). When the page is in the
 * background as the screen appears there is no roll-in at all and the
 * emblem is shown at full strength (GUESS: not measured).
 *
 * Pure (no Pixi, no DOM), so the sequencing is unit-testable; TitleScreen
 * draws it and plays the sounds.
 */

/** One Mac tick (TickCount runs at 60.15 Hz). */
export const MAC_TICK_MS = 1000 / 60.15;

/** One button row's slide filmstrip and where it is drawn. */
export interface SlideRow {
    /** PICT holding the vertical filmstrip. */
    pict: string;
    /** Frames in the strip (spïn 608-610 yTiles). */
    frames: number;
    /** Frame size in pixels. */
    width: number;
    height: number;
    /** Top-left in background-local (PICT 8000, 1024x768) coordinates,
     * measured against the reference recordings. */
    x: number;
    y: number;
}

/** The original's three rows, top to bottom. */
export const SLIDE_ROWS: readonly SlideRow[] = [
    { pict: 'nova:8030', frames: 11, width: 338, height: 63, x: 343, y: 399 },
    { pict: 'nova:8031', frames: 10, width: 351, height: 64, x: 337, y: 462 },
    { pict: 'nova:8032', frames: 11, width: 351, height: 65, x: 337, y: 526 },
];

/** snd played as a row starts sliding / as it lands. */
export const ROLL_IN_START_SOUND = 'nova:602';
export const ROLL_IN_END_SOUND = 'nova:603';

/** rolloverAlpha's full strength and its step a tick. */
export const EMBLEM_ALPHA_MAX = 32;
const EMBLEM_ALPHA_STEP = 4;

/** A sound cue raised by one tick. */
export interface RollInCue {
    kind: 'start' | 'end';
    row: number;
}

/**
 * The rows' starting indices: -1 for the first, then each the previous
 * one plus half the previous row's frame count, truncated toward zero.
 * MEASURED only for the stock strips (11, 10, 11: rows 5 ticks apart);
 * the halving and the truncation for other counts are a GUESS.
 */
export function initialSlideIndices(frameCounts: readonly number[]): number[] {
    const indices: number[] = [];
    frameCounts.forEach((_count, i) => {
        indices.push(i === 0 ? -1
            : Math.trunc(indices[i - 1] + frameCounts[i - 1] * -0.5));
    });
    return indices;
}

/** What a row draws right now. */
export type RowView =
    /** Nothing: the background's empty slot (index still negative). */
    | { kind: 'hidden' }
    /** This frame of the slide strip. */
    | { kind: 'slide', frame: number }
    /** Done: the row's real buttons. */
    | { kind: 'buttons' };

/**
 * Which picture the centre emblem shows and how strongly: the one on show
 * fades OUT to the empty glass, and only then the wanted one fades IN, both
 * at 4/32 a tick, so the two are never drawn together. MEASURED (reference
 * "The title's centre emblem on hover", #410, wave 55: 34 pointer moves at
 * 60 fps): a straight 8 ticks out and 8 in; the idle picture fades like the
 * others; only the picture wanted NOW counts, so a move during a fade-out
 * changes what will come in, back to the picture on show turns the fade
 * round where it stands, and a move during a fade-in fades that picture out
 * again from where it had got to.
 *
 * The roll-in's fade-in is this same fade from strength 0 (TitleRollIn
 * owns it), so the two cannot disagree about the emblem.
 */
export class EmblemFade {
    /** The frame on show, at `alpha` (0..EMBLEM_ALPHA_MAX). */
    shown: number;

    constructor(public wanted: number, private alpha = EMBLEM_ALPHA_MAX) {
        this.shown = wanted;
    }

    /** The shown frame's opacity, 0..1. */
    get opacity(): number {
        return this.alpha / EMBLEM_ALPHA_MAX;
    }

    /** The wanted frame is up at full strength: nothing left to do. */
    get settled(): boolean {
        return this.shown === this.wanted && this.alpha >= EMBLEM_ALPHA_MAX;
    }

    /** One Mac tick. */
    tick() {
        if (this.shown !== this.wanted && this.alpha > 0) {
            this.alpha = Math.max(0, this.alpha - EMBLEM_ALPHA_STEP);
            return;
        }
        this.shown = this.wanted;
        this.alpha = Math.min(EMBLEM_ALPHA_MAX,
            this.alpha + EMBLEM_ALPHA_STEP);
    }
}

export class TitleRollIn {
    private readonly counts: number[];
    private indices: number[];
    /**
     * Rows whose strip ended after a LATER row had landed: they never
     * land, their strip stays on its last frame and their buttons are not
     * drawn (still pressable, as any hidden button). MEASURED (reference
     * "Total-conversion title screens (tctitle)"): Starfleet Adventures
     * over the stock Nova Files has a zero-frame lower row (its spïn 610
     * is 0 x 0) and the stock 11- and 10-frame upper rows; the lower row's
     * Quit and About landed about 12 ticks in, the upper rows ran on to
     * their strips' last frames (matched frame for frame against PICT
     * 8031) and stayed there, and New Pilot, Open Pilot, Enter Ship and Set
     * Prefs were never drawn. In the stock (11, 10, 11) and Colosseum (2,
     * 2, 2) roll-ins the rows land top to bottom, so it never happens. The
     * rule "a later row landed first" is the simplest reading of that one
     * case (GUESS beyond it).
     */
    private stuck: boolean[];
    /** The centre emblem: hidden until every row is done, then fading
     * with the hover for as long as the title is up. */
    private readonly emblem: EmblemFade;

    /**
     * @param background The page is in the background as the title
     *     appears: no roll-in, emblem at full strength (GUESS: not
     *     measured).
     * @param emblemFrame The rollover frame the emblem comes up with.
     */
    constructor(rows: readonly SlideRow[] = SLIDE_ROWS, background = false,
        emblemFrame = 0) {
        this.counts = rows.map(row => row.frames);
        this.indices = background ? [...this.counts]
            : initialSlideIndices(this.counts);
        this.stuck = this.counts.map(() => false);
        this.emblem = new EmblemFade(emblemFrame,
            background ? EMBLEM_ALPHA_MAX : 0);
    }

    /** Every row's strip has ended (landed, or stuck on its last frame). */
    get rowsDone(): boolean {
        return this.indices.every((index, i) => index >= this.counts[i]);
    }

    /** Nothing left to animate: rows done and the wanted emblem at full
     * strength. A hover that wants another one sets it going again. */
    get finished(): boolean {
        return this.rowsDone && this.emblem.settled;
    }

    /** The centre emblem's opacity, 0..1. */
    get emblemOpacity(): number {
        return this.emblem.opacity;
    }

    /** The rollover frame the emblem shows at that opacity. */
    get emblemFrame(): number {
        return this.emblem.shown;
    }

    /** Asks for rollover frame `frame`: the emblem fades over to it. */
    wantEmblem(frame: number) {
        this.emblem.wanted = frame;
    }

    row(i: number): RowView {
        const index = this.indices[i];
        if (index >= this.counts[i]) {
            return this.stuck[i]
                ? { kind: 'slide', frame: this.counts[i] - 1 }
                : { kind: 'buttons' };
        }
        return index < 0 ? { kind: 'hidden' } : { kind: 'slide', frame: index };
    }

    /**
     * One Mac tick: advance every unfinished row and, once all rows are
     * done, the emblem fade. Returns the sound cues this tick raised.
     */
    tick(): RollInCue[] {
        const cues: RollInCue[] = [];
        this.indices = this.indices.map((index, row) => {
            if (index >= this.counts[row]) {
                return index;
            }
            if (index === 0) {
                cues.push({ kind: 'start', row });
            }
            const next = index + 1;
            if (next === this.counts[row]) {
                if (this.laterRowLanded(row)) {
                    this.stuck[row] = true;
                } else {
                    cues.push({ kind: 'end', row });
                }
            }
            return next;
        });
        // The fade's first step lands on the very tick the last row does
        // (the recordings show the emblem coming up from the frame after
        // the lower row lands).
        if (this.rowsDone) {
            this.emblem.tick();
        }
        return cues;
    }

    /**
     * A click during the roll-in: every row jumps to done (MEASURED) with
     * no end sound (GUESS). The emblem then fades in as usual (MEASURED:
     * about 4 recorded frames). Returns whether anything was still sliding.
     */
    skip(): boolean {
        const wasRunning = !this.rowsDone;
        if (wasRunning) {
            // Every row lands, a row that would have stuck too (GUESS).
            this.indices = [...this.counts];
            this.stuck = this.counts.map(() => false);
        }
        return wasRunning;
    }

    /** A row below `row` has already landed (before this tick). */
    private laterRowLanded(row: number): boolean {
        for (let j = row + 1; j < this.counts.length; j++) {
            if (this.indices[j] >= this.counts[j] && !this.stuck[j]) {
                return true;
            }
        }
        return false;
    }
}

/**
 * Turns frame time into whole Mac ticks. At most `maxTicks` are returned
 * per call so a long stall (a hidden tab) cannot fire a burst of sounds
 * in one frame; the remainder is dropped rather than queued.
 */
export class TickClock {
    private carry = 0;

    constructor(private readonly tickMs = MAC_TICK_MS,
        private readonly maxTicks = 4) {}

    advance(deltaMs: number): number {
        this.carry += Math.max(0, deltaMs);
        const ticks = Math.floor(this.carry / this.tickMs);
        this.carry -= ticks * this.tickMs;
        if (ticks > this.maxTicks) {
            this.carry = 0;
            return this.maxTicks;
        }
        return ticks;
    }

    reset() {
        this.carry = 0;
    }
}

/** The logo (PICT 8010, spïn 606, 7 frames) changes every 5 ticks. */
export const LOGO_TICKS = 5;

/**
 * The logo's next frame: a random one of the OTHER frames, so the flames
 * flicker at random rather than cycling in order. MEASURED (remeasure
 * 2026-11-28, two title recordings): about 270 changes, every 2-3
 * recorded frames (5 ticks), never to the same frame, and spread over
 * every possible change rather than a fixed order. `random` returns
 * [0, 1).
 */
export function nextLogoFrame(current: number, frames: number,
    random: () => number = Math.random): number {
    if (frames <= 1) {
        return 0;
    }
    // One draw over the other frames: the same distribution as redrawing
    // until it differs, without the loop.
    const pick = Math.min(frames - 2, Math.floor(random() * (frames - 1)));
    return pick >= current ? pick + 1 : pick;
}
