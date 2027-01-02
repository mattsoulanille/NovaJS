import { ChangesPacker } from './packed_changes.js';
import { StepResult } from './simulation_bridge_api.js';
import { SimulationFrame } from './simulation_frame.js';

/** What of the host makes frames (SimulationBridgeHost). */
export interface FrameSource {
    stepAndSnapshot(count?: number): StepResult;
    snapshot(): SimulationFrame;
    resetSync(): void;
}

/**
 * The frames of a host as the worker gives them to the page, with their changes
 * packed (packed_changes.ts). Without worker globals, so that specs have the
 * very same that simulation_bridge_browser_worker_entry.ts has.
 */
export class PackedFrames {
    private readonly changes?: ChangesPacker;

    /**
     * `pack`: whether the page can read packed changes. A page that was open
     * while the server got a new build fetches the new worker with its next
     * jump, and would leave out of every frame what it does not know.
     */
    constructor(private readonly host: FrameSource, pack: boolean) {
        this.changes = pack ? new ChangesPacker() : undefined;
    }

    stepAndSnapshot(count?: number): StepResult {
        const result = this.host.stepAndSnapshot(count);
        return { ...result, frame: this.packed(result.frame) };
    }

    snapshot(): SimulationFrame {
        return this.packed(this.host.snapshot());
    }

    private packed(frame: SimulationFrame): SimulationFrame {
        return this.changes?.pack(frame) ?? frame;
    }

    /** One with every entity in full (SimulationFrame.complete), for a page that
     * lacks a frame: what follows on it does not build on what was told before. */
    completeSnapshot(): SimulationFrame {
        this.host.resetSync();
        this.changes?.beginAnew();
        return this.snapshot();
    }
}
