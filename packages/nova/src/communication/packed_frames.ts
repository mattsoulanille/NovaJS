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
    private readonly changes = new ChangesPacker();

    constructor(private readonly host: FrameSource) { }

    stepAndSnapshot(count?: number): StepResult {
        const result = this.host.stepAndSnapshot(count);
        return { ...result, frame: this.changes.pack(result.frame) };
    }

    snapshot(): SimulationFrame {
        return this.changes.pack(this.host.snapshot());
    }

    /** One with every entity in full (SimulationFrame.complete), for a page that
     * lacks a frame: what follows on it does not build on what was told before. */
    completeSnapshot(): SimulationFrame {
        this.host.resetSync();
        this.changes.beginAnew();
        return this.snapshot();
    }
}
