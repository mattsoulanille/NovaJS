import type { InputRecord } from "../communication/simulation_input.js";

/**
 * The records by tick, for an engine that takes them as text and gives none
 * back. What it has is what the standard core's RollbackSimulation has after
 * the same calls (rollback_plugin.ts), to the very arrays: the host tells
 * records apart by identity (SimulationTimeline.getInputs).
 *
 * Whoever drives the engine says here what the ring did, before the host can
 * look: `ringFrom` after a step, a rollback and a fast forward, and in a fast
 * forward also before each time that it lets other work in, for the host may
 * look and add records then. Not if no state was kept since the last time: the
 * standard core forgets only as it keeps one. `rewoundTo` after going back for
 * good, `clear` when the room starts over from its genesis or from a baseline.
 *
 * When the engine refuses a tick (SimulationCore.refusal), in a step, a
 * rollback or a fast forward, it stays at the last sound one, which may lie
 * before the tick that the room had reached. That is not going back for good:
 * `ringFrom` as ever, if ticks were played before the refusal, and neither
 * `rewoundTo` nor `clear`. `futureInputs` of the tick at which it stays then
 * has every record after that tick, also those that had been played once. A
 * ship on its way back into the room may be in no other place.
 */
export class TickInputs {
    private readonly byTick = new Map<number, InputRecord[]>();
    /** Of ticks that the ring has left, as far back as `ringFrom` was told. */
    private readonly left = new Map<number, InputRecord[]>();

    get(tick: number): InputRecord[] | undefined {
        return this.byTick.get(tick);
    }

    set(tick: number, records: InputRecord[]) {
        this.byTick.set(tick, records);
    }

    /**
     * The records of the ticks after `present`, the last one played: a list
     * for each tick that has one (it may be empty, when what was there was
     * taken out), in the order of the ticks, whatever order they came in.
     */
    futureInputs(present: number): InputRecord[][] {
        return [...this.left, ...this.byTick].filter(([tick]) => tick > present)
            .sort(([a], [b]) => a - b).map(([, records]) => records);
    }

    /** States were kept, and the oldest there is now is `earliest`'s: nothing
     * goes back to before it, so its records are never played again. Those after
     * `needed` are still among `futureInputs`, for an engine that may find itself
     * at that tick, earlier than any it could go back to (RustCore.leaveWasm). */
    ringFrom(earliest: number, needed = earliest) {
        for (const tick of this.left.keys()) {
            if (tick <= needed) {
                this.left.delete(tick);
            }
        }
        for (const [tick, records] of this.byTick) {
            if (tick <= earliest) {
                this.byTick.delete(tick);
                if (tick > needed) {
                    this.left.set(tick, records);
                }
            }
        }
    }

    /** The room is at `tick` and stays: what was to come is discarded. */
    rewoundTo(tick: number) {
        for (const later of this.byTick.keys()) {
            if (later > tick) {
                this.byTick.delete(later);
            }
        }
    }

    clear() {
        this.byTick.clear();
        this.left.clear();
    }
}
