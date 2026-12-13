/**
 * ============================================================================
 * A sprite sheet's three views, each computed only when asked for (#399)
 * ============================================================================
 *
 * One rlëD gives the parser three things: the collision hulls of its
 * frames (SpriteSheet, simulation geometry), the PIXI frame table
 * (SpriteSheetFrames) and the packed sheet as a PNG (SpriteSheetImage).
 * They used to come from one memoized conversion that always packed and
 * encoded the PNG, so every hull read — the simulation's staging, the
 * server's per-system resource lists — paid for an image nobody had asked
 * for: over the 282 stock sheets, 3.9 s of a 6.6 s geometry-only pass.
 *
 * Here each view is computed on its own request, and requests that meet
 * share the work:
 *
 *  - A BATCH is one decode of one rlëD. Every view asked for before the
 *    batch starts its pixel work (it first awaits the id space and the
 *    hull overlay map, so requests made in the same tick, as the
 *    display's are, all land in time) is computed from that one decode:
 *    one decode and at most one encode however the requests mix.
 *  - Done here (no converter), the decoded frames are held while any of
 *    the batch's views is still in flight (the PNG's deflate is
 *    asynchronous), and a view asked for in that time is computed from
 *    them too. Done by a converter (another thread), a batch's views are
 *    fixed once its job is sent; a later request for another view starts
 *    its own batch.
 *  - Nothing keeps the decoded frames once the batch's last view has
 *    settled. A later request decodes again. That is the retention
 *    policy, and why it is not a cache of pixels: decoding all 282 stock
 *    sheets takes 0.14 s, while their decoded RGBA is 640 MB (one
 *    SuperNova Graphics sheet alone is up to 96 MB). The views
 *    themselves are kept by the caller (NovaParse's Gettables), as the
 *    PNG always was.
 *  - The frame table is a by-product of every decode (0.02 s for all of
 *    them) and small, so it is kept here once made: a frame-table request
 *    after any other view of the sheet decodes nothing.
 *
 * What each view holds is unchanged byte for byte: the same functions
 * compute it (sprite_sheet_multi_parse.ts), from the same pixels.
 */
import { Hull, SpriteSheetFramesData, SpriteSheetImageData } from "novadatainterface/sprite_sheet_data";
import type { RgbaImage } from "../png_encode.js";
import type { RledResource } from "../resource_parsers/rled_resource.js";
import {
    buildSpriteSheetFrames, copyBytes, encodeSheet, makeHulls, SpriteSheetConverter,
} from "./sprite_sheet_multi_parse.js";

export type SpriteSheetView = "hulls" | "frames" | "image";

interface ViewData {
    hulls: Hull[];
    frames: SpriteSheetFramesData;
    image: SpriteSheetImageData;
}

/** A base sheet's hull overlay (hull_overlay_map.ts). */
export interface SheetOverlay {
    readonly overlayId: string;
    readonly framesPer: number;
    /** Undefined when the overlay's rlëD is not in the data. */
    readonly rled: RledResource | undefined;
}

/** Where a {@link SpriteSheetViews} finds its resources. */
export interface SpriteSheetSource {
    /** The rlëD; rejects (NovaIDNotFoundError) when there is none. */
    rled(id: string): Promise<RledResource>;
    /** The rlëD's hull overlay, if it has one. */
    overlay(rled: RledResource): Promise<SheetOverlay | undefined>;
}

interface Deferred<T> {
    readonly promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** One decode of one rlëD, and the views computed from it. */
class Batch {
    constructor(readonly id: string) { }
    readonly views: { [V in SpriteSheetView]?: Deferred<ViewData[V]> } = {};
    /** Whether the pixel work has begun (the batch's views are then fixed, unless `decoded`). */
    started = false;
    rled?: RledResource;
    overlay?: SheetOverlay;
    /** The decoded frames, while views of a batch done here are in flight. */
    decoded?: Array<RgbaImage>;
    /** Views in flight, plus one while the batch is starting them. */
    inFlight = 0;
}

export class SpriteSheetViews {
    private readonly batches = new Map<string, Batch>();
    private readonly tables = new Map<string, SpriteSheetFramesData>();

    constructor(private readonly source: SpriteSheetSource,
        private readonly notFound: (message: string) => void,
        private readonly converter?: SpriteSheetConverter) { }

    /** Rlëd `id`'s `view`. */
    get<V extends SpriteSheetView>(id: string, view: V): Promise<ViewData[V]> {
        if (view === "frames") {
            const table = this.tables.get(id);
            if (table) {
                return Promise.resolve(table as ViewData[V]);
            }
        }
        let batch = this.batches.get(id);
        const shared = batch?.views[view];
        if (shared) {
            return shared.promise;
        }
        // A batch takes a view until it starts; one done here, while it
        // holds the decoded frames; one done by a converter, the frame
        // table (every job's result has it).
        if (batch && (!batch.started || batch.decoded || view === "frames")) {
            const request = this.add(batch, view);
            if (batch.decoded) {
                this.compute(batch, view);
            }
            return request.promise;
        }
        batch = new Batch(id);
        this.batches.set(id, batch);
        const request = this.add(batch, view);
        this.start(batch);
        return request.promise;
    }

    private add<V extends SpriteSheetView>(batch: Batch, view: V): Deferred<ViewData[V]> {
        const request = deferred<ViewData[V]>();
        (batch.views as { [K in V]?: Deferred<ViewData[V]> })[view] = request;
        return request;
    }

    private async start(batch: Batch) {
        batch.inFlight++;
        try {
            const rled = await this.source.rled(batch.id);
            batch.rled = rled;
            batch.overlay = await this.source.overlay(rled);
            batch.started = true;
            if (this.converter) {
                await this.convertElsewhere(rled, batch);
            } else {
                batch.decoded = rled.frames;
                this.tables.set(batch.id, buildSpriteSheetFrames(rled, batch.decoded));
                for (const view of Object.keys(batch.views) as SpriteSheetView[]) {
                    this.compute(batch, view);
                }
            }
        } catch (e) {
            for (const request of Object.values(batch.views)) {
                request.reject(e);
            }
        } finally {
            this.release(batch);
        }
    }

    /** All of the batch's views, by one job on the converter. */
    private async convertElsewhere(rled: RledResource, batch: Batch) {
        const { views } = batch;
        const want = { hulls: !!views.hulls, image: !!views.image };
        const overlay = want.hulls ? this.overlayFor(batch) : undefined;
        const pixels = await this.converter!({
            globalID: rled.globalID,
            rled: copyBytes(rled.data),
            want,
            ...(overlay ? { overlay: { rled: copyBytes(overlay.rled.data), framesPer: overlay.framesPer } } : {}),
        });
        this.tables.set(batch.id, pixels.frames);
        views.frames?.resolve(pixels.frames);
        if (views.hulls) {
            if (pixels.hulls) {
                views.hulls.resolve(pixels.hulls);
            } else {
                views.hulls.reject(new Error(`rlëD ${rled.globalID}: no hulls from the converter`));
            }
        }
        if (views.image) {
            if (pixels.image) {
                views.image.resolve(pixels.image);
            } else {
                views.image.reject(new Error(`rlëD ${rled.globalID}: no image from the converter`));
            }
        }
    }

    /** The batch's overlay with its rlëD, or undefined (reporting a missing one). */
    private overlayFor(batch: Batch): { rled: RledResource, framesPer: number } | undefined {
        const overlay = batch.overlay;
        if (!overlay) {
            return undefined;
        }
        if (!overlay.rled) {
            this.notFound(`rlëD id ${batch.rled!.globalID} names hull`
                + ` overlay ${overlay.overlayId}, which is not available.`);
            return undefined;
        }
        return { rled: overlay.rled, framesPer: overlay.framesPer };
    }

    /** One view of a batch done here, from its decoded frames. */
    private compute(batch: Batch, view: SpriteSheetView) {
        const frames = batch.decoded!;
        const request = batch.views[view]!;
        batch.inFlight++;
        const done = () => this.release(batch);
        try {
            if (view === "image") {
                encodeSheet(frames).then(
                    image => (request as Deferred<ViewData["image"]>).resolve(image),
                    error => request.reject(error)).finally(done);
                return;
            }
            if (view === "hulls") {
                const overlay = this.overlayFor(batch);
                (request as Deferred<ViewData["hulls"]>).resolve(makeHulls(frames,
                    overlay && { frames: overlay.rled.frames, framesPer: overlay.framesPer }));
            } else {
                (request as Deferred<ViewData["frames"]>).resolve(this.tables.get(batch.id)!);
            }
        } catch (e) {
            request.reject(e);
        }
        done();
    }

    /** One view (or the start) of the batch is done; the last drops it. */
    private release(batch: Batch) {
        if (--batch.inFlight > 0) {
            return;
        }
        batch.decoded = undefined;
        if (this.batches.get(batch.id) === batch) {
            this.batches.delete(batch.id);
        }
    }
}
