import type { SimulationHashes } from "./simulation_bridge_api.js";
import type { CoreDifference } from '../rust_engine/comparing_core.js';

/** What a room found this page to have, and what it goes by itself. */
export interface Conviction {
    /** Date.now(). */
    at: number;
    systemId: string | undefined;
    /** The checkpoint. */
    tick: number;
    hash: { mine: string, room: string };
}

/** Why the engine is left, as the player reads it: a sentence of its own, without
 * the full stop. True whoever is wrong, for the page can't know: its own state
 * may have differed once by chance, when the room convicted somebody else. */
export const DID_NOT_AGREE = 'Twice the Rust engine did not agree with the others in this room, or with the server\'s copy of it';

/**
 * How long one is remembered. An engine with a fault that lasts is convicted
 * again as soon as the relay can: after three checkpoints and the cooldown of
 * the resync, some 12 s, or 25 if the relay waits for a slow player. One whose
 * fault needs something that happens now and then (a weapon, a jump) takes
 * minutes, and is to be caught too. Two that are hours apart are more likely
 * two accidents of the connection, which also happen to the standard engine.
 */
export const CONVICTION_LASTS_MS = 10 * 60_000;

/** The convictions of a page on another engine than TypeScript, from system to
 * system (WorkerEngine has them). */
export class Convictions {
    private list: Conviction[] = [];

    /** True if it is not the first within CONVICTION_LASTS_MS. */
    note(conviction: Conviction): boolean {
        this.list = [...this.list.filter(({ at }) => conviction.at - at < CONVICTION_LASTS_MS), conviction];
        return this.list.length > 1;
    }

    /** For whoever looks for the fault: where and when the room had something
     * else, and the parts of the state that it was convicted with last, to hold
     * against what the server recorded of it. */
    report({ hash, entities, resources }: SimulationHashes): CoreDifference {
        const { systemId, tick } = this.list.at(-1)!;
        return {
            tick, fileName: `rust_convicted_${String(systemId).replace(/\W+/g, '_')}_${tick}.json`,
            report: JSON.stringify({ format: 'convicted', convictions: this.list,
                now: { hash, entities: [...entities], resources: [...resources] } }, null, 1),
        };
    }
}
