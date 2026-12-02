/**
 * A new pilot's intro sequence (Bible chär IntroPict1-4 / PictDelay1-4 /
 * IntroTextID): the pictures one after another, then the intro dësc.
 *
 * MEASURED on the original (reference "Choosing a starting character
 * (charpick)"), with Galvenic Pirates' Turbulence chär (the stock PICTs
 * 8200-8202 at 45 s each, intro dësc 32000):
 * - It plays at the pilot's FIRST Enter Ship, not when New Pilot closes
 *   (the title comes back with the new pilot loaded first).
 * - Each picture is cut in at once, on black, and stays PictDelay seconds
 *   (the second advanced by itself 45.07 s after it appeared) unless a
 *   key (Space) or a mouse click advances it at once.
 * - Then the intro text, in the desc+pict frame (PICT 8527) over black
 *   with the dësc's Graphic in its right pane and an Okay; Okay puts the
 *   ship in space.
 *
 * The sequencing here is pure (the picture / wait / text steps come from
 * an IntroUi), so specs can drive it; title_flow.ts draws it.
 */
import type { PlayerStartData } from 'novadatainterface/player_start_data';

/** The parts of a chär the intro reads. */
export type IntroChar = Pick<PlayerStartData,
    'introPicts' | 'introText' | 'introTextPict' | 'introMovie'>;

/** What the intro needs drawn. */
export interface IntroUi {
    /** Puts the picture up (on black), replacing the previous one. */
    showPict(pict: string): Promise<void>;
    /**
     * Resolves on the player's advance (a key press or a click), or after
     * `maxMs` when it is a number.
     */
    waitForAdvance(maxMs: number | null): Promise<void>;
    /** The intro text in the desc+pict frame; resolves on Okay. */
    showText(text: string, pict: string | null): Promise<void>;
}

/**
 * How long a picture stays up at most: PictDelay seconds. A delay of 0 or
 * less (never seen in data on a USED picture) waits for the player alone
 * (GUESS: not measured).
 */
export function introPictMaxMs(delay: number): number | null {
    return delay > 0 ? delay * 1000 : null;
}

/** Whether the chär has anything to show at all. */
export function hasIntroSequence(char: IntroChar): boolean {
    return char.introPicts.length > 0 || char.introText.trim() !== '';
}

/**
 * Plays the sequence through `ui`: each picture for its delay or until the
 * player advances, then the text (when the chär has one). The intro
 * dësc's MovieFile is not played (NovaJS plays no QuickTime movies).
 */
export async function playIntroSequence(char: IntroChar, ui: IntroUi):
    Promise<void> {
    for (const { pict, delay } of char.introPicts) {
        await ui.showPict(pict);
        await ui.waitForAdvance(introPictMaxMs(delay));
    }
    if (char.introText.trim() !== '') {
        await ui.showText(char.introText, char.introTextPict);
    }
}
