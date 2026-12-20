import 'jasmine';
import {
    LANDING_SOUND_MAX_GAP_MS, LANDING_SOUND_MIN_GAP_MS, landingSoundGapMs,
    SpaceportAmbientStateData, stepSpaceportAmbient,
} from './spaceport_plugin.js';

/**
 * The landed stellar's sound when spöb Flags2 0x0010 is NOT set (reference
 * "The landing sound without spöb Flags2 0x0010: its gaps", Forgejo #417,
 * wave 56): it plays at the touch-down, then again a random 8-16 s after
 * each START (uniform: a GUESS), however long the sound, so a long one is
 * laid over its last play; it is silent in a venue. The whole-visit
 * behaviour (landing, a venue, the Leave) is pinned in
 * display_lifecycle_test.ts; these pin the timing.
 */
describe('the landing sound without Flags2 0x0010 (#417)', () => {
    const SOUND = 'test:ambient';
    const main = { id: SOUND, loop: false };

    function fresh(): SpaceportAmbientStateData {
        return { currentId: null, looping: false, nextPlayAt: null };
    }

    /** A random source that returns `values` in turn, then repeats. */
    function sequence(...values: number[]) {
        let i = 0;
        return () => values[i++ % values.length];
    }

    /** The display times (ms) the sound starts at between 0 and `untilMs`,
     * stepping a 60 Hz display clock. */
    function starts(untilMs: number, random: () => number,
        desiredAt: (t: number) => typeof main | null = () => main) {
        const state = fresh();
        const at: number[] = [];
        for (let t = 0; t <= untilMs; t += 1000 / 60) {
            for (const event of stepSpaceportAmbient(state, desiredAt(t), t,
                random)) {
                if (!event.stop && !event.loop) {
                    at.push(t);
                }
            }
        }
        return at;
    }

    it('draws its pause uniformly from 8 to 16 s', () => {
        expect(landingSoundGapMs(() => 0)).toBe(LANDING_SOUND_MIN_GAP_MS);
        expect(landingSoundGapMs(() => 0.5)).toBe(12000);
        expect(landingSoundGapMs(() => 0.999999))
            .toBeCloseTo(LANDING_SOUND_MAX_GAP_MS, -1);
        expect(LANDING_SOUND_MIN_GAP_MS).toBe(8000);
        expect(LANDING_SOUND_MAX_GAP_MS).toBe(16000);
    });

    it('plays at the touch-down, then again 8-16 s after each start, '
        + 'never stopping the last play', () => {
        const state = fresh();
        // The touch-down: one play at once, no loop, no stop.
        expect(stepSpaceportAmbient(state, main, 1000, () => 0.25))
            .toEqual([{ id: SOUND }]);
        // 10 s later (8 + 0.25 x 8) and not before.
        expect(stepSpaceportAmbient(state, main, 10999, () => 0)).toEqual([]);
        expect(stepSpaceportAmbient(state, main, 11000, () => 0.75))
            .toEqual([{ id: SOUND }]);
        // The next 14 s after THAT start (8 + 0.75 x 8), counted from the
        // start, not from the end of the sound; no stop in between, so a
        // sound longer than the pause is laid over itself.
        expect(stepSpaceportAmbient(state, main, 24999, () => 0)).toEqual([]);
        expect(stepSpaceportAmbient(state, main, 25000, () => 0))
            .toEqual([{ id: SOUND }]);
    });

    it('keeps every gap between 8 and 16 s over a long visit', () => {
        let seed = 12345;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const at = starts(600000, random);
        expect(at[0]).toBe(0);
        const gaps = at.slice(1).map((t, i) => t - at[i]);
        expect(gaps.length).toBeGreaterThan(35);
        for (const gap of gaps) {
            // Within one 60 Hz frame of the drawn pause.
            expect(gap).toBeGreaterThanOrEqual(LANDING_SOUND_MIN_GAP_MS);
            expect(gap).toBeLessThan(LANDING_SOUND_MAX_GAP_MS + 17);
        }
    });

    it('is cut in a venue and plays at once back on the main screen', () => {
        // On the main screen 0-20 s, in the outfitter 20-60 s, back after.
        const at = starts(70000, sequence(0.5),
            t => t < 20000 || t >= 60000 ? main : null);
        expect(at.filter(t => t >= 20000 && t < 60000)).toEqual([]);
        expect(at[0]).toBe(0);
        expect(at[1]).toBeCloseTo(12000, -2);
        expect(at[2]).toBeCloseTo(60000, -2);
        const state = fresh();
        stepSpaceportAmbient(state, main, 0, () => 0.5);
        expect(stepSpaceportAmbient(state, null, 100, () => 0.5))
            .toEqual([{ id: SOUND, stop: true }]);
    });

    it('still loops a Flags2 0x0010 sound without a gap', () => {
        const state = fresh();
        const loop = { id: SOUND, loop: true };
        expect(stepSpaceportAmbient(state, loop, 0)).toEqual(
            [{ id: SOUND, loop: true }]);
        expect(stepSpaceportAmbient(state, loop, 30000)).toEqual(
            [{ id: SOUND, loop: true }]);
        expect(stepSpaceportAmbient(state, null, 30100)).toEqual(
            [{ id: SOUND, stop: true }]);
    });
});
