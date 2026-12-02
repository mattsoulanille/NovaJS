import 'jasmine';
import {
    hasIntroSequence, IntroChar, IntroUi, introPictMaxMs, playIntroSequence,
} from './intro_sequence.js';

/** An IntroUi that records every call, advancing at once. */
function recordingUi(): { ui: IntroUi, calls: string[] } {
    const calls: string[] = [];
    return {
        calls,
        ui: {
            showPict: async (pict) => { calls.push(`pict ${pict}`); },
            waitForAdvance: async (maxMs) => { calls.push(`wait ${maxMs}`); },
            showText: async (text, pict) => {
                calls.push(`text ${text} | ${pict}`);
            },
        },
    };
}

const TURBULENCE: IntroChar = {
    // Galvenic Pirates' chär 140: the stock PICTs at 45 s, dësc 32000.
    introPicts: [
        { pict: 'nova:8200', delay: 45 },
        { pict: 'nova:8201', delay: 45 },
        { pict: 'nova:8202', delay: 45 },
    ],
    introText: 'Now the story of the Turbulence division...',
    introTextPict: 'galvenic:32000',
    introMovie: '',
};

describe('the new pilot intro sequence', () => {
    it('shows each picture for its delay in seconds, then the text', async () => {
        const { ui, calls } = recordingUi();
        await playIntroSequence(TURBULENCE, ui);
        expect(calls).toEqual([
            'pict nova:8200', 'wait 45000',
            'pict nova:8201', 'wait 45000',
            'pict nova:8202', 'wait 45000',
            'text Now the story of the Turbulence division... | galvenic:32000',
        ]);
    });

    it('shows only the pictures of a chär without intro text', async () => {
        const { ui, calls } = recordingUi();
        await playIntroSequence({
            ...TURBULENCE, introText: '', introTextPict: null,
            introPicts: [{ pict: 'nova:8200', delay: 3 }],
        }, ui);
        expect(calls).toEqual(['pict nova:8200', 'wait 3000']);
    });

    it('a non-positive delay waits for the player alone', () => {
        expect(introPictMaxMs(6)).toBe(6000);
        expect(introPictMaxMs(0)).toBeNull();
        expect(introPictMaxMs(-1)).toBeNull();
    });

    it('has nothing to play without pictures or text', () => {
        expect(hasIntroSequence(TURBULENCE)).toBe(true);
        expect(hasIntroSequence({
            introPicts: [], introText: '  ', introTextPict: null, introMovie: '',
        })).toBe(false);
        expect(hasIntroSequence({
            introPicts: [], introText: 'Hello', introTextPict: null,
            introMovie: '',
        })).toBe(true);
    });
});
