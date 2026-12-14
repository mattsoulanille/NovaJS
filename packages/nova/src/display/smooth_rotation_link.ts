import {
    sharedSmoothRotationScheduler, SmoothLayerSource, SmoothRotationGroup,
    smoothRotationGroupFor, SmoothRotationOptions,
} from "./smooth_rotation.js";

/**
 * A ship graphic's handle on its in-betweens (smooth_rotation.ts), shared
 * by all its sprites. Resolves the group lazily (the page's worker starts
 * only when a ship first needs it) and again after the group was dropped
 * for memory.
 */
export class SmoothRotationLink {
    private current?: SmoothRotationGroup;
    /** The layers cannot be interpolated together: never ask again. */
    private none = false;

    constructor(private readonly layers: readonly SmoothLayerSource[],
        private readonly options: SmoothRotationOptions = {}) {}

    group(): SmoothRotationGroup | undefined {
        if (this.current && !this.current.disposed) {
            return this.current;
        }
        if (this.none) {
            return undefined;
        }
        const scheduler = sharedSmoothRotationScheduler();
        if (!scheduler || !scheduler.available) {
            return undefined;
        }
        this.current = smoothRotationGroupFor(scheduler, this.layers,
            this.options);
        this.none = this.current === undefined;
        return this.current;
    }
}
