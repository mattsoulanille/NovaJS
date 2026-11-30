import 'jasmine';
import {
    CLOAK_FADE_MS, CLOAKED_ALPHA_SELF, cloakFadeAlpha, cloakFadeProgress,
    selfCloakAlpha, stepCloakFade,
} from './cloak_fade.js';
import { CLOAKED_ALPHA_REVEALED } from './ship_animation_plugin.js';

/**
 * The cloak fade measured on the original (reference "How a cloak fades
 * (cloakfade)", 2026-11-29): about 1.32 s both ways, escorts linear to
 * nothing (then the own-flock silhouette), the player's own ship down to a
 * 0.22 ghost with a step half way.
 */
describe('cloak fade', () => {
    const T = CLOAK_FADE_MS;

    it('runs about 1.32 s (measured: 39-40 frames at 30 fps)', () => {
        expect(CLOAK_FADE_MS).toBeGreaterThanOrEqual(1290);
        expect(CLOAK_FADE_MS).toBeLessThanOrEqual(1360);
    });

    it('starts a ship seen for the first time settled, with no age', () => {
        const visible = stepCloakFade(undefined, false, 5000);
        expect(cloakFadeProgress(visible, 5000)).toEqual(0);
        const cloaked = stepCloakFade(undefined, true, 5000);
        expect(cloakFadeProgress(cloaked, 5000)).toEqual(1);
    });

    it('runs linearly from the switch, then holds', () => {
        let track = stepCloakFade(undefined, false, 0);
        track = stepCloakFade(track, true, 1000);
        expect(cloakFadeProgress(track, 1000)).toEqual(0);
        expect(cloakFadeProgress(track, 1000 + T / 2)).toBeCloseTo(0.5, 6);
        expect(cloakFadeProgress(track, 1000 + T)).toEqual(1);
        expect(cloakFadeProgress(track, 1000 + 5 * T)).toEqual(1);
        track = stepCloakFade(track, false, 10000);
        expect(cloakFadeProgress(track, 10000 + T / 4)).toBeCloseTo(0.75, 6);
        expect(cloakFadeProgress(track, 10000 + T)).toEqual(0);
    });

    it('turns round from where it is when toggled mid-fade', () => {
        let track = stepCloakFade(undefined, false, 0);
        track = stepCloakFade(track, true, 1000);
        track = stepCloakFade(track, false, 1000 + 0.8 * T);
        expect(cloakFadeProgress(track, 1000 + 0.8 * T)).toBeCloseTo(0.8, 6);
        expect(cloakFadeProgress(track, 1000 + 1.3 * T)).toBeCloseTo(0.3, 6);
        expect(cloakFadeProgress(track, 1000 + 1.8 * T)).toEqual(0);
    });

    it('back-dates the switch by a known age (the pilot\'s synced since)', () => {
        let track = stepCloakFade(undefined, false, 0);
        // Seen 300 ms after the sim switched it on.
        track = stepCloakFade(track, true, 2000, 300);
        expect(cloakFadeProgress(track, 2000)).toBeCloseTo(300 / T, 6);
        // A graphic made mid-fade picks the fade up in phase.
        const late = stepCloakFade(undefined, true, 2000, T / 2);
        expect(cloakFadeProgress(late, 2000)).toBeCloseTo(0.5, 6);
        const lateOff = stepCloakFade(undefined, false, 2000, T / 4);
        expect(cloakFadeProgress(lateOff, 2000)).toBeCloseTo(0.75, 6);
    });

    it('keeps the same track while nothing switches', () => {
        const track = stepCloakFade(undefined, true, 0);
        expect(stepCloakFade(track, true, 4000)).toBe(track);
    });

    describe("the player's own ship", () => {
        it('falls straight, steps down half way and holds at the ghost', () => {
            expect(selfCloakAlpha(0)).toEqual(1);
            // Measured 0.67 just before the step (0.48 of the way) and
            // about 0.51 just after.
            expect(selfCloakAlpha(0.48)).toBeCloseTo(0.65, 1);
            expect(selfCloakAlpha(0.5)).toBeCloseTo(0.48, 1);
            expect(selfCloakAlpha(0.49) - selfCloakAlpha(0.5))
                .toBeGreaterThan(0.15);
            expect(selfCloakAlpha(1)).toBeCloseTo(CLOAKED_ALPHA_SELF, 6);
            expect(CLOAKED_ALPHA_SELF).toBeCloseTo(0.22, 2);
        });

        it('reaches the ghost a few frames before the fade ends', () => {
            // Measured: 37 recorded frames end to end, against the 39-40 of
            // an escort's linear fade.
            let reached = 1;
            for (let p = 0; p <= 1; p += 0.001) {
                if (selfCloakAlpha(p) <= CLOAKED_ALPHA_SELF + 1e-9) {
                    reached = p;
                    break;
                }
            }
            expect(reached * T / (1000 / 30)).toBeGreaterThan(32);
            expect(reached * T / (1000 / 30)).toBeLessThan(38);
        });

        it('never rises as the fade goes on', () => {
            for (let p = 0; p < 1; p += 0.01) {
                expect(selfCloakAlpha(p + 0.01))
                    .toBeLessThanOrEqual(selfCloakAlpha(p) + 1e-12);
            }
        });
    });

    describe('alpha', () => {
        it('uses the self curve for the player\'s own ship', () => {
            expect(cloakFadeAlpha(0.3, true, 'self', CLOAKED_ALPHA_SELF))
                .toEqual(selfCloakAlpha(0.3));
        });

        it('takes anyone else\'s ship to nothing', () => {
            expect(cloakFadeAlpha(0.25, true, 'other', 0)).toBeCloseTo(0.75, 6);
            expect(cloakFadeAlpha(1, true, 'other', 0)).toEqual(0);
        });

        it('shows an own escort\'s silhouette only once fully cloaked', () => {
            const floor = 24 / 255;
            expect(cloakFadeAlpha(0.9, true, 'ownEscort', floor)).toBeCloseTo(0.1, 6);
            expect(cloakFadeAlpha(1, true, 'ownEscort', floor)).toEqual(floor);
            // The fade-in starts from nothing, not from the silhouette.
            expect(cloakFadeAlpha(1, false, 'ownEscort', floor)).toEqual(0);
            expect(cloakFadeAlpha(0.5, false, 'ownEscort', floor)).toBeCloseTo(0.5, 6);
        });

        it('fades a scanner-revealed ship to the self ghost level (~0.22)', () => {
            expect(CLOAKED_ALPHA_REVEALED).toEqual(CLOAKED_ALPHA_SELF);
            expect(cloakFadeAlpha(1, true, 'revealed', CLOAKED_ALPHA_REVEALED))
                .toBeCloseTo(CLOAKED_ALPHA_SELF, 6);
            expect(cloakFadeAlpha(0.5, true, 'revealed', CLOAKED_ALPHA_REVEALED))
                .toBeCloseTo(0.5 + 0.5 * CLOAKED_ALPHA_SELF, 6);
        });
    });
});
