import { Resource } from 'nova_ecs/resource';

/**
 * Default main-thread slice budget (ms) while keeping an overlay animation
 * (such as JumpStarfield) drawing smoothly at 60 fps. Leaves headroom in a
 * 16.7 ms frame for PIXI's ticker update, WebGL render, and browser commit.
 */
export const DEFAULT_SLICE_BUDGET_MS = 5;

/** Fallback timeout (ms) when `requestAnimationFrame` is paused in a hidden tab. */
const HIDDEN_TAB_FALLBACK_MS = 50;

let postTaskChannel: MessageChannel | undefined;
const postTaskQueue: Array<() => void> = [];

function schedulePostRafMacrotask(callback: () => void): void {
    if (typeof MessageChannel !== 'undefined') {
        if (!postTaskChannel) {
            postTaskChannel = new MessageChannel();
            postTaskChannel.port1.onmessage = () => {
                const next = postTaskQueue.shift();
                next?.();
            };
        }
        postTaskQueue.push(callback);
        postTaskChannel.port2.postMessage(null);
    } else {
        setTimeout(callback, 0);
    }
}

/**
 * Yields until after the next animation frame has run its `rAF` callbacks
 * (including PIXI's ticker render) and returned to the macrotask queue so the
 * browser can paint/commit the frame. Falls back to a timer in hidden tabs
 * (where `rAF` is suspended) and in non-browser (Node) environments.
 */
export function nextFrame(): Promise<void> {
    if (typeof requestAnimationFrame !== 'function') {
        return new Promise(resolve => setTimeout(resolve, 0));
    }
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(fallback);
            resolve();
        };
        const fallback = setTimeout(finish, HIDDEN_TAB_FALLBACK_MS);
        requestAnimationFrame(() => {
            if (settled) {
                return;
            }
            schedulePostRafMacrotask(finish);
        });
    });
}

export interface FrameBudgetOptions {
    /** Monotonic clock in ms (defaults to `performance.now`). */
    now?: () => number;
    /** Frame-yield implementation (defaults to {@link nextFrame}). */
    yieldFrame?: () => Promise<void>;
    /**
     * Optional guard invoked right after every yield (e.g. `() => scope.check()`
     * so an exit-to-title aborts an in-flight sliced build promptly).
     */
    onResume?: () => void;
}

/**
 * Cooperative main-thread frame-budget scheduler for display-side work
 * (building/tearing down a display world or applying an initial frame during a
 * jump load). Display-only: never touches simulation state.
 */
export class FrameBudget {
    private readonly now: () => number;
    private readonly yieldFrame: () => Promise<void>;
    private readonly onResume?: () => void;
    private sliceStart: number;
    private yieldCount = 0;

    constructor(
        readonly budgetMs = DEFAULT_SLICE_BUDGET_MS,
        options: FrameBudgetOptions = {},
    ) {
        this.now = options.now ?? (() => performance.now());
        this.yieldFrame = options.yieldFrame ?? nextFrame;
        this.onResume = options.onResume;
        this.sliceStart = this.now();
    }

    /** Number of frame yields performed so far (for tests/diagnostics). */
    get yields(): number {
        return this.yieldCount;
    }

    /** Resets the current slice timer to now. */
    reset(): void {
        this.sliceStart = this.now();
    }

    /** Elapsed ms since the current slice began. */
    elapsed(): number {
        return this.now() - this.sliceStart;
    }

    /** Whether the current slice has reached or exceeded `budgetMs`. */
    overBudget(): boolean {
        return this.elapsed() >= this.budgetMs;
    }

    /** Unconditionally yields one frame and starts a fresh slice. */
    async yieldNow(): Promise<void> {
        this.yieldCount++;
        await this.yieldFrame();
        this.sliceStart = this.now();
        this.onResume?.();
    }

    /**
     * Yields one frame if the current slice has spent at least `budgetMs`.
     * Returns true if a yield occurred, false if work stayed within budget.
     */
    async yieldIfOver(): Promise<boolean> {
        if (!this.overBudget()) {
            return false;
        }
        await this.yieldNow();
        return true;
    }
}

/**
 * Optional display-world resource carrying a {@link FrameBudget} while
 * `Display.build` or `Display.remove` runs during a transition. Absent in
 * unit tests and non-sliced builds (in which case plugins run straight through).
 */
export const FrameSliceResource = new Resource<FrameBudget>('FrameSlice');
