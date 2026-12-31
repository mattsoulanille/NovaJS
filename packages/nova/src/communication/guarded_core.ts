import type { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import type { SimulationCore } from "./simulation_core.js";
import type { EntityFrame } from "./simulation_frame.js";
import type { InputRecord } from "./simulation_input.js";

/** What the player reads of it, as all refusals without the full stop. */
const THREW = 'The Rust engine broke down';

/**
 * Another engine's core as the host has it. A core never throws, by its
 * interface (SimulationCore.refusal). If one does all the same, that is a
 * refusal: the host leaves it once and goes on on the standard core. Without
 * this the error would come out of every step, and out of the very call that
 * is to bring the room back.
 *
 * From then on it is asked only for what the host still needs of it, and where
 * it throws again the answer is that there is nothing. (Staging may reject.)
 */
export class GuardedCore implements SimulationCore {
    private threw = false;
    private lastTick = 0;

    constructor(private readonly core: SimulationCore) { }

    private noted(e: unknown) {
        if (!this.threw) {
            console.error('The simulation core threw:', e);
        }
        this.threw = true;
    }

    private asked<Answer>(ask: () => Answer, nothing: Answer): Answer {
        try {
            return ask();
        } catch (e) {
            this.noted(e);
            return nothing;
        }
    }

    private playing<Result>(play: () => Result, not: Result): Result {
        return this.threw ? not : this.asked(play, not);
    }

    get refusal() {
        const refusal = this.asked(() => this.core.refusal, undefined);
        return refusal ?? (this.threw ? THREW : undefined);
    }

    get staging() { return this.core.staging; }
    get systemId() { return this.core.systemId; }
    get systemOrder() { return this.core.systemOrder; }

    restoreGenesis() {
        this.playing(() => this.core.restoreGenesis(), undefined);
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        this.playing(() => this.core.restoreBaseline(snapshot), undefined);
    }

    settled(tick: number) {
        this.playing(() => this.core.settled(tick), undefined);
    }

    get tick() {
        return this.lastTick = this.asked(() => this.core.tick, this.lastTick);
    }

    get earliestTick() {
        return this.asked(() => this.core.earliestTick, this.lastTick);
    }

    getInputs(tick: number) {
        return this.asked(() => this.core.getInputs(tick), undefined);
    }

    setInputs(tick: number, records: InputRecord[]) {
        this.asked(() => this.core.setInputs(tick, records), undefined);
    }

    futureInputs() {
        return this.asked(() => this.core.futureInputs(), []);
    }

    step() {
        this.playing(() => this.core.step(), undefined);
    }

    rollbackTo(tick: number) {
        return this.playing(() => this.core.rollbackTo(tick), false);
    }

    rewindTo(tick: number) {
        return this.playing(() => this.core.rewindTo(tick), false);
    }

    async fastForward(tick: number, yieldEvery?: number) {
        try {
            await this.playing(() => this.core.fastForward(tick, yieldEvery), undefined);
        } catch (e) {
            this.noted(e);
        }
    }

    get time() {
        return this.asked(() => this.core.time, undefined);
    }

    get entityCount() {
        return this.asked(() => this.core.entityCount, 0);
    }

    hashes() {
        return this.asked(() => this.core.hashes(),
            { tick: this.lastTick, hash: '', entities: [], resources: [] });
    }

    stampsOf(uuid: string) {
        return this.asked(() => this.core.stampsOf(uuid), undefined);
    }

    stampedWith(peerIds: ReadonlySet<string>) {
        return this.asked(() => this.core.stampedWith(peerIds), []);
    }

    encodedEntity(uuid: string) {
        return this.asked(() => this.core.encodedEntity(uuid), undefined);
    }

    checkpoints() {
        return this.asked(() => this.core.checkpoints(), []);
    }

    frame(): EntityFrame {
        return this.playing(() => this.core.frame(), { added: [], changed: [], removed: [] });
    }

    resetFrames() {
        this.asked(() => this.core.resetFrames(), undefined);
    }

    displayed() {
        return this.asked(() => this.core.displayed(), []);
    }

    close() {
        this.asked(() => this.core.close(), undefined);
    }
}
