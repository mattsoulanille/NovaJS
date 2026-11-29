/**
 * The title's FORK flow: copy a pilot, at one of its checkpoints or as it
 * stands, into a new pilot under a name the player picks
 * (pilot_registry.ts forkPilot does the copy).
 *
 * Reached from two places on the title, both while no game is running
 * (forking, like rewinding, is title-only): the rollback view's "Fork…"
 * (the selected checkpoint) and the Open Pilot dialog's "Fork…" (the
 * pilot's current state). Both run runPilotFork with the title's name
 * prompt; it is kept apart from the DOM so the flow can be specified
 * headlessly.
 *
 * A NovaJS addition: the original keeps no pilot history to fork from.
 */

import {
    forkDefaultName, forkPilot, ForkPoint, PilotRecord,
} from './pilot_registry.js';
import { PrefsStorage } from './client_prefs.js';

/**
 * Asks the player for the fork's name, offering `defaultName`. Resolves
 * the entered text (possibly empty), or null when they cancel.
 */
export type ForkNamePrompt = (defaultName: string) => Promise<string | null>;

export interface ForkOutcome {
    /** The status line to show; empty when the player cancelled. */
    readonly message: string;
    /** The new pilot, when one was made. */
    readonly pilot?: PilotRecord;
}

/**
 * Prompts for a name and forks pilot `id` at `at`. Never throws for a
 * storage failure: forkPilot reports it, and nothing is written then.
 */
export async function runPilotFork(id: string, at: ForkPoint,
    prompt: ForkNamePrompt, storage?: PrefsStorage): Promise<ForkOutcome> {
    const defaultName = forkDefaultName(id, at, storage);
    if (defaultName === undefined) {
        return {
            message: at === 'current' ? 'That pilot no longer exists.'
                : 'That checkpoint no longer exists.',
        };
    }
    const entered = await prompt(defaultName);
    if (entered === null) {
        return { message: '' };
    }
    const result = forkPilot(id, at, entered, storage);
    if (!result.ok) {
        return { message: result.reason };
    }
    const { pilot } = result;
    return {
        pilot,
        message: result.renamed
            ? `Copied as "${pilot.name}" (a pilot with that name already `
            + 'existed).'
            : `Copied as "${pilot.name}".`,
    };
}
