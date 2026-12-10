/**
 * Smooth ship rotation (NovaJS Enhancements "Smooth ship rotation",
 * enhSmoothShipRotation): a ship between two of its sheet's headings is
 * drawn with an IN-BETWEEN frame made by optical flow (rotation_flow.ts)
 * instead of the nearer frame rotated by the remainder.
 *
 * How a heading is drawn (SpriteSheetSprite's rotation setter):
 *  - toggle OFF: the original's snap, the nearest frame, unrotated;
 *  - toggle ON: each gap between frames is cut into `subStepsPerGap`
 *    positions (about 2.5 degrees apart: 4 for a 36-frame sheet, 2 for a
 *    64-frame one); the nearest position shows its sheet frame or its
 *    in-between, unrotated. Until a gap's in-betweens exist the sprite
 *    draws as it used to (the nearer frame rotated by the remainder), so
 *    nothing looks worse than before while they are made;
 *  - projectiles, asteroids and everything else that is not a ship keep
 *    the residual rotation regardless.
 *
 * Delivery: in-betweens are computed per heading gap, lazily, in a
 * worker (smooth_rotation_worker.ts), from whatever sheets the client has
 * loaded (nothing is precomputed into the repo, so BYO game data works).
 * The gap a ship is drawn in is computed first; the rest of its sheet
 * follows in the background, nearest gaps first. One job at a time, and
 * the background fill rests as long as it works, so a weak machine gives
 * up half a core to it (a 64-frame hull takes 3-6 s of worker time,
 * measured in node). The main thread only turns results into textures
 * (about 0.1 ms a gap) and hands each sheet over once (an ImageBitmap
 * copy). Each finished gap is a handful
 * of small textures (one per layer and set, cropped to what is opaque),
 * uploaded when first drawn. Display-only: the simulation, collision
 * hulls and determinism never see any of it.
 *
 * Memory: in-betweens cost (steps - 1) x the sheet's cropped frames. The
 * groups are kept until the total passes {@link SMOOTH_ROTATION_BUDGET_BYTES};
 * then the groups not drawn for a while are dropped (and recomputed if
 * they come back).
 */
import * as PIXI from "pixi.js";
import { AnimationImage } from "novadatainterface/animation";
import { mod } from "../util/mod.js";
import type { GapJob, GapJobLayer, GapResult } from "./smooth_rotation_job.js";
import type { PixelRect } from "./rotation_flow.js";

const TWO_PI = 2 * Math.PI;

/** The in-between spacing aimed for, in radians (2.5 degrees). */
export const SMOOTH_ROTATION_TARGET_STEP = 2.5 * Math.PI / 180;
/** Sheets with fewer frames a turn are not interpolated (their gaps are
 * too wide for the flow to follow): they keep the residual rotation. */
export const SMOOTH_ROTATION_MIN_FRAMES = 18;
const MAX_SUB_STEPS = 8;

/**
 * How many positions each gap between neighbouring frames is cut into
 * (1 = no in-betweens): the frame step over the 2.5 degree target,
 * rounded. 36 frames (10 degrees) -> 4, 64 frames (5.6 degrees) -> 2.
 */
export function subStepsPerGap(framesPer: number): number {
    if (framesPer < SMOOTH_ROTATION_MIN_FRAMES) {
        return 1;
    }
    const step = TWO_PI / framesPer;
    return Math.max(1, Math.min(MAX_SUB_STEPS,
        Math.round(step / SMOOTH_ROTATION_TARGET_STEP)));
}

/**
 * Where heading `angle` falls on a set of `framesPer` frames cut into
 * `steps` positions a gap: the gap (its first frame, set-local) and the
 * position within it (0 = the sheet frame itself, k = the k-th
 * in-between toward the next frame). The nearest position, so a heading
 * exactly on a frame shows that frame, as the snap does.
 */
export function smoothHeading(angle: number, framesPer: number,
    steps: number): { gap: number, sub: number } {
    const total = framesPer * steps;
    const k = mod(Math.round((angle / TWO_PI) * total), total);
    return { gap: Math.floor(k / steps), sub: k % steps };
}

/** What a group needs from each of its sprites. */
export interface SmoothLayerSource {
    readonly name: string;
    readonly image: AnimationImage;
    /** The sheet's frame textures, in order. */
    readonly textures: readonly PIXI.Texture[];
}

/** A gap's progress; 'urgent' is queued and asked for by a drawn sprite. */
type GapState = 'queued' | 'urgent' | 'running' | 'done' | 'failed';

/** In-between textures of one gap: layer -> set start -> textures. */
type GapTextures = Map<string, Map<number, PIXI.Texture[]>>;

/** Maximum completed gaps committed (atlas-blitted + GPU-uploaded) per frame. */
export const MAX_GAPS_PER_FRAME = 4;
/** Maximum atlas texture dimension (px) per page. */
const MAX_ATLAS_DIM = 2048;
/** 1px gutter between packed frames so LINEAR filtering never bleeds across cells. */
const ATLAS_PADDING = 1;

class LayerAtlasPage {
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8Array;
    readonly baseTexture: PIXI.BaseTexture;
    private cursorX = 0;
    private cursorY = 0;
    private rowHeight = 0;
    dirty = false;

    constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.rgba = new Uint8Array(width * height * 4);
        // Resolution 1: one texel per sheet pixel (see Retina comment below).
        this.baseTexture = PIXI.BaseTexture.fromBuffer(
            this.rgba, width, height, {
                alphaMode: PIXI.ALPHA_MODES.PMA,
                scaleMode: PIXI.SCALE_MODES.LINEAR,
                resolution: 1,
            });
    }

    /**
     * Reserves a `(w, h)` slot on this page using shelf packing, or returns
     * null if this page does not have enough space left.
     */
    allocate(w: number, h: number): { x: number, y: number } | null {
        const pw = w + ATLAS_PADDING;
        const ph = h + ATLAS_PADDING;
        if (this.cursorX + w > this.width) {
            this.cursorX = 0;
            this.cursorY += this.rowHeight;
            this.rowHeight = 0;
        }
        if (this.cursorY + h > this.height || w > this.width) {
            return null;
        }
        const x = this.cursorX;
        const y = this.cursorY;
        this.cursorX += pw;
        if (ph > this.rowHeight) {
            this.rowHeight = ph;
        }
        return { x, y };
    }

    /** Copies one cropped sub-frame's premultiplied RGBA pixels into `(dx, dy)`. */
    blit(src: Uint8Array, srcByteOffset: number, w: number, h: number,
        dx: number, dy: number): void {
        const rowBytes = w * 4;
        const dstStride = this.width * 4;
        let dstOff = (dy * this.width + dx) * 4;
        let srcOff = srcByteOffset;
        for (let row = 0; row < h; row++) {
            this.rgba.set(src.subarray(srcOff, srcOff + rowBytes), dstOff);
            srcOff += rowBytes;
            dstOff += dstStride;
        }
        this.dirty = true;
    }

    flush(): void {
        if (this.dirty) {
            this.baseTexture.update();
            this.dirty = false;
        }
    }

    dispose(): void {
        this.baseTexture.destroy();
    }
}

function nextPow2(n: number): number {
    let p = 1;
    while (p < n) {
        p <<= 1;
    }
    return p;
}

/**
 * Per-(hull, layer) texture atlas packing every completed gap's in-between
 * frames into a single shared `PIXI.BaseTexture` (spilling to a second page
 * only if a giant multi-set hull exceeds 2048x2048). Replaces 108-192 separate
 * BaseTextures per hull with 1 so PIXI keeps batching ships together.
 */
class LayerAtlas {
    private readonly pages: LayerAtlasPage[] = [];
    private readonly pageW: number;
    private readonly pageH: number;

    constructor(maxFrameW: number, maxFrameH: number, estimatedFrames: number) {
        const cw = Math.max(1, maxFrameW) + ATLAS_PADDING;
        const ch = Math.max(1, maxFrameH) + ATLAS_PADDING;
        const estArea = Math.max(1, estimatedFrames) * cw * ch;
        const side = Math.min(MAX_ATLAS_DIM,
            Math.max(64, nextPow2(Math.ceil(Math.sqrt(estArea))),
                nextPow2(cw), nextPow2(ch)));
        const cols = Math.max(1, Math.floor(side / cw));
        const rows = Math.ceil(Math.max(1, estimatedFrames) / cols);
        this.pageW = side;
        this.pageH = Math.min(MAX_ATLAS_DIM,
            Math.max(64, nextPow2(rows * ch), nextPow2(ch)));
    }

    pack(rect: PixelRect, frameWidth: number, frameHeight: number,
        pixels: Uint8Array, count: number): PIXI.Texture[] {
        if (rect.width === 0 || rect.height === 0) {
            return new Array<PIXI.Texture>(count).fill(PIXI.Texture.EMPTY);
        }
        const out: PIXI.Texture[] = new Array(count);
        const frameBytes = rect.width * rect.height * 4;
        for (let i = 0; i < count; i++) {
            let page = this.pages[this.pages.length - 1];
            let slot = page?.allocate(rect.width, rect.height) ?? null;
            if (!slot) {
                const pw = Math.min(MAX_ATLAS_DIM,
                    Math.max(this.pageW, nextPow2(rect.width + ATLAS_PADDING)));
                const ph = Math.min(MAX_ATLAS_DIM,
                    Math.max(this.pageH, nextPow2(rect.height + ATLAS_PADDING)));
                page = new LayerAtlasPage(pw, ph);
                this.pages.push(page);
                slot = page.allocate(rect.width, rect.height);
                if (!slot) {
                    out[i] = PIXI.Texture.EMPTY;
                    continue;
                }
            }
            page!.blit(pixels, i * frameBytes, rect.width, rect.height,
                slot.x, slot.y);
            out[i] = new PIXI.Texture(
                page!.baseTexture,
                new PIXI.Rectangle(slot.x, slot.y, rect.width, rect.height),
                new PIXI.Rectangle(0, 0, frameWidth, frameHeight),
                new PIXI.Rectangle(rect.x, rect.y, rect.width, rect.height),
            );
        }
        return out;
    }

    flush(): void {
        for (let i = 0; i < this.pages.length; i++) {
            this.pages[i]!.flush();
        }
    }

    dispose(): void {
        for (let i = 0; i < this.pages.length; i++) {
            this.pages[i]!.dispose();
        }
        this.pages.length = 0;
    }
}

/**
 * The in-betweens of one ship graphic's layers (shared by every graphic
 * of the same animation). Created by {@link smoothRotationGroupFor}.
 */
export class SmoothRotationGroup {
    readonly steps: number;
    private readonly gaps = new Map<number, GapState>();
    private readonly textures = new Map<number, GapTextures>();
    private readonly atlases = new Map<string, LayerAtlas>();
    lastUsed = 0;
    bytes = 0;
    private queuedAll = false;
    disposed = false;

    constructor(readonly key: string, readonly framesPer: number,
        readonly flowLayer: SmoothLayerSource,
        readonly layers: readonly SmoothLayerSource[],
        private readonly scheduler: SmoothRotationScheduler) {
        this.steps = subStepsPerGap(framesPer);
    }

    private atlasFor(layerName: string): LayerAtlas {
        let atlas = this.atlases.get(layerName);
        if (atlas) {
            return atlas;
        }
        const source = this.layers.find(l => l.name === layerName);
        let maxW = 8;
        let maxH = 8;
        let sets = 1;
        if (source && source.textures.length > 0) {
            sets = Math.max(1, Math.floor(source.textures.length / this.framesPer));
            for (const t of source.textures) {
                if (t.width > maxW) maxW = t.width;
                if (t.height > maxH) maxH = t.height;
            }
        }
        atlas = new LayerAtlas(maxW, maxH,
            this.framesPer * sets * (this.steps - 1));
        this.atlases.set(layerName, atlas);
        return atlas;
    }

    /**
     * The texture for in-between `sub` of `gap` in `layer`'s set starting
     * at `start`, or undefined while it is not made yet, in which case the
     * gap is asked for (first in line) and the rest of the sheet queued.
     */
    texture(layer: string, start: number, gap: number,
        sub: number): PIXI.Texture | undefined {
        this.touch();
        const done = this.textures.get(gap);
        if (done) {
            return done.get(layer)?.get(start)?.[sub - 1];
        }
        if (this.disposed) {
            return undefined;
        }
        const state = this.gaps.get(gap);
        if (state === undefined || state === 'queued') {
            this.gaps.set(gap, 'urgent');
            this.scheduler.enqueue(this, gap, true);
        }
        if (!this.queuedAll) {
            this.queuedAll = true;
            // The rest, nearest the heading first: a turning ship reaches
            // its neighbours soonest.
            for (let d = 1; d <= this.framesPer / 2; d++) {
                for (const g of [gap + d, gap - d]) {
                    const other = mod(g, this.framesPer);
                    if (!this.gaps.has(other)) {
                        this.gaps.set(other, 'queued');
                        this.scheduler.enqueue(this, other, false);
                    }
                }
            }
        }
        return undefined;
    }

    /** Marks the group as drawn now (it is not dropped for memory while
     * drawn). */
    touch() {
        this.lastUsed = this.scheduler.now();
    }

    /** Whether every gap has its in-betweens (for the headless checks). */
    get complete(): boolean {
        return this.textures.size === this.framesPer;
    }

    get pending(): number {
        let n = 0;
        for (const state of this.gaps.values()) {
            if (state === 'queued' || state === 'urgent'
                || state === 'running') {
                n++;
            }
        }
        return n;
    }

    /** The job for `gap`. */
    job(gap: number): GapJob {
        const flowFrames = this.flowLayer.textures.length;
        const layers: GapJobLayer[] = this.layers.map(layer => {
            const starts: number[] = [];
            for (let s = 0; s + this.framesPer <= layer.textures.length;
                s += this.framesPer) {
                starts.push(s);
            }
            return {
                name: layer.name, sheet: layer.image.id, starts,
                baseStarts: starts.map(s =>
                    s + this.framesPer <= flowFrames ? s : 0),
            };
        });
        return {
            framesPer: this.framesPer, steps: this.steps, gap,
            flowSheet: this.flowLayer.image.id, layers,
        };
    }

    /** Whether a drawn sprite is waiting for `gap`. */
    isUrgent(gap: number): boolean {
        return this.gaps.get(gap) === 'urgent';
    }

    /** Whether `gap` still waits for the backend. */
    isQueued(gap: number): boolean {
        const state = this.gaps.get(gap);
        return state === 'queued' || state === 'urgent';
    }

    markRunning(gap: number) {
        this.gaps.set(gap, 'running');
    }

    /** Stores a finished gap's in-betweens packed into each layer's shared atlas. */
    finish(gap: number, result: GapResult) {
        if (this.disposed) {
            return;
        }
        const byLayer: GapTextures = new Map();
        const count = this.steps - 1;
        for (const layer of result.layers) {
            const atlas = this.atlasFor(layer.name);
            const bySet = new Map<number, PIXI.Texture[]>();
            for (const entry of layer.entries) {
                bySet.set(entry.start, atlas.pack(entry.rect,
                    entry.frameWidth, entry.frameHeight, entry.pixels,
                    count));
                this.bytes += entry.pixels.byteLength;
            }
            atlas.flush();
            byLayer.set(layer.name, bySet);
        }
        this.textures.set(gap, byLayer);
        this.gaps.set(gap, 'done');
    }

    fail(gap: number) {
        this.gaps.set(gap, 'failed');
    }

    /** Frees every texture and layer atlas; the group can be rebuilt from scratch. */
    dispose() {
        this.disposed = true;
        for (const byLayer of this.textures.values()) {
            for (const bySet of byLayer.values()) {
                for (const textures of bySet.values()) {
                    for (const t of textures) {
                        if (t !== PIXI.Texture.EMPTY) {
                            t.destroy(false);
                        }
                    }
                }
            }
        }
        for (const atlas of this.atlases.values()) {
            atlas.dispose();
        }
        this.atlases.clear();
        this.textures.clear();
        this.gaps.clear();
        this.bytes = 0;
    }
}

/** Runs gap jobs somewhere (the worker; a fake in the specs). */
export interface SmoothRotationBackend {
    /** Resolves false when this backend cannot run (no worker support). */
    readonly ready: Promise<boolean>;
    /** Makes sure the backend holds `layer`'s sheet pixels. */
    loadSheet(layer: SmoothLayerSource): Promise<void>;
    run(job: GapJob): Promise<GapResult>;
    forget(sheets: string[]): void;
    /** Main-thread time the backend itself has spent, if it keeps count. */
    readonly mainThreadMs?: number;
}

/** Above this many bytes of in-betweens, idle groups are dropped. */
export const SMOOTH_ROTATION_BUDGET_BYTES = 192 * 1024 * 1024;
/** A group drawn this recently is never dropped. */
const IDLE_BEFORE_EVICTION_MS = 10_000;

/**
 * Hands gap jobs to the backend one at a time: urgent ones (a gap being
 * drawn right now) first, newest first, then the background fill in the
 * order it was queued.
 */
export class SmoothRotationScheduler {
    private readonly urgent: Array<[SmoothRotationGroup, number]> = [];
    private readonly background: Array<[SmoothRotationGroup, number]> = [];
    private readonly pendingFinishes: Array<{
        group: SmoothRotationGroup, gap: number, result: GapResult, started: number,
    }> = [];
    private frameCommitted = 0;
    private frameWindowMs = -Infinity;
    private rafScheduled = false;
    private running = false;
    /** Resting after a background job: only urgent work may start. */
    private resting = false;
    readonly groups = new Map<string, SmoothRotationGroup>();
    /** False once the backend said it cannot run: no in-betweens at all. */
    available = true;
    jobsDone = 0;
    /** Wall time from a job's start to its result (worker time, mostly). */
    jobMs = 0;
    /** Main-thread time spent turning results into textures. */
    finishMs = 0;
    maxFinishMs = 0;

    constructor(private readonly backend: SmoothRotationBackend,
        readonly now: () => number = () => performance.now()) {
        backend.ready.then(ok => {
            this.available &&= ok;
        }, () => {
            this.available = false;
        });
    }

    enqueue(group: SmoothRotationGroup, gap: number, urgent: boolean) {
        if (urgent) {
            this.urgent.push([group, gap]);
        } else {
            this.background.push([group, gap]);
        }
        this.pump();
    }

    private next(): [SmoothRotationGroup, number] | undefined {
        while (this.urgent.length > 0
            || (!this.resting && this.background.length > 0)) {
            const item = this.urgent.pop() ?? this.background.shift()!;
            const [group, gap] = item;
            // Stale entries (a background gap since asked for urgently,
            // a dropped group) are skipped.
            if (!group.disposed && group.isQueued(gap)) {
                return item;
            }
        }
        return undefined;
    }

    private pump() {
        if (this.running) {
            return;
        }
        const item = this.next();
        if (!item) {
            return;
        }
        this.running = true;
        const [group, gap] = item;
        const urgent = group.isUrgent(gap);
        group.markRunning(gap);
        const started = this.now();
        void (async () => {
            try {
                if (!await this.backend.ready) {
                    this.available = false;
                    group.fail(gap);
                    return;
                }
                for (const layer of new Set([group.flowLayer, ...group.layers])) {
                    await this.backend.loadSheet(layer);
                }
                const result = await this.backend.run(group.job(gap));
                this.pendingFinishes.push({ group, gap, result, started });
                this.drainPendingFinishes();
            } catch (e) {
                console.warn('Smooth rotation: a gap failed', e);
                group.fail(gap);
            } finally {
                this.running = false;
                // Background work runs at most half the time (it rests as
                // long as it worked), so filling in a new hull's sheet
                // never takes a whole core from a weak machine's page;
                // a gap being drawn is never kept waiting.
                const worked = this.now() - started;
                if (!urgent && worked > 0) {
                    this.resting = true;
                    setTimeout(() => {
                        this.resting = false;
                        this.pump();
                    }, worked);
                }
                this.pump();
            }
        })();
    }

    /**
     * Commits completed worker gap results into their layer atlases, budgeted
     * to at most {@link MAX_GAPS_PER_FRAME} gaps per animation frame so a burst
     * of turning ships never spikes frame time past 8.33 ms.
     */
    private drainPendingFinishes() {
        const hasRaf = typeof requestAnimationFrame === 'function';
        const now = this.now();
        if (now - this.frameWindowMs >= 8) {
            this.frameWindowMs = now;
            this.frameCommitted = 0;
        }
        while (this.pendingFinishes.length > 0
            && (!hasRaf || this.frameCommitted < MAX_GAPS_PER_FRAME)) {
            const next = this.pendingFinishes.shift()!;
            const finishing = this.now();
            next.group.finish(next.gap, next.result);
            const finished = this.now();
            this.finishMs += finished - finishing;
            this.maxFinishMs = Math.max(this.maxFinishMs,
                finished - finishing);
            this.jobsDone++;
            this.jobMs += finishing - next.started;
            this.frameCommitted++;
            if (next.group.complete) {
                this.forgetSheets(next.group);
            }
            this.evict();
        }
        if (this.pendingFinishes.length > 0 && hasRaf && !this.rafScheduled) {
            this.rafScheduled = true;
            requestAnimationFrame(() => {
                this.rafScheduled = false;
                this.frameCommitted = 0;
                this.frameWindowMs = this.now();
                this.drainPendingFinishes();
            });
        }
    }

    /** Lets the backend drop a finished group's sheets unless another
     * unfinished group still reads them. */
    private forgetSheets(group: SmoothRotationGroup) {
        const needed = new Set<string>();
        for (const other of this.groups.values()) {
            if (other !== group && !other.complete && !other.disposed) {
                for (const layer of [other.flowLayer, ...other.layers]) {
                    needed.add(layer.image.id);
                }
            }
        }
        const ids = [...new Set([group.flowLayer, ...group.layers]
            .map(l => l.image.id))].filter(id => !needed.has(id));
        if (ids.length > 0) {
            this.backend.forget(ids);
        }
    }

    get bytes(): number {
        let total = 0;
        for (const group of this.groups.values()) {
            total += group.bytes;
        }
        return total;
    }

    /** Drops the longest-idle groups while over budget. */
    evict(budget = SMOOTH_ROTATION_BUDGET_BYTES) {
        let total = this.bytes;
        if (total <= budget) {
            return;
        }
        const now = this.now();
        const idle = [...this.groups.values()]
            .filter(g => now - g.lastUsed > IDLE_BEFORE_EVICTION_MS)
            .sort((a, b) => a.lastUsed - b.lastUsed);
        for (const group of idle) {
            if (total <= budget) {
                break;
            }
            total -= group.bytes;
            group.dispose();
            this.groups.delete(group.key);
        }
    }

    stats() {
        const groups = [...this.groups.values()];
        return {
            available: this.available,
            groups: groups.length,
            complete: groups.filter(g => g.complete).length,
            pending: groups.reduce((n, g) => n + g.pending, 0),
            bytes: this.bytes,
            jobsDone: this.jobsDone,
            meanJobMs: this.jobsDone ? this.jobMs / this.jobsDone : 0,
            mainThreadMs: this.finishMs,
            sheetMainThreadMs: this.backend.mainThreadMs ?? 0,
            maxMainThreadMs: this.maxFinishMs,
        };
    }
}

/**
 * The group for a ship graphic's layers, made on first use and shared by
 * every graphic of the same sheets; undefined when the layers cannot be
 * interpolated together (too few frames a turn, or layers whose sets
 * disagree), in which case the ship keeps the residual rotation.
 */
export function smoothRotationGroupFor(scheduler: SmoothRotationScheduler,
    layers: readonly SmoothLayerSource[]): SmoothRotationGroup | undefined {
    if (!scheduler.available || layers.length === 0) {
        return undefined;
    }
    const flowLayer = layers.find(l => l.name === 'baseImage') ?? layers[0];
    const framesPer = flowLayer.image.frames.normal?.length ?? 0;
    if (subStepsPerGap(framesPer) <= 1) {
        return undefined;
    }
    for (const layer of layers) {
        if (layer.image.frames.normal?.length !== framesPer
            || layer.textures.length < framesPer
            || layer.textures.length % framesPer !== 0
            // The worker reads frame rects as sheet pixels and the
            // in-betweens are made one texel a sheet pixel, which holds
            // for a sheet PIXI loaded at resolution 1 (every sheet: its
            // URL has no @2x); any other keeps the residual rotation
            // rather than drawing at the wrong size.
            || layer.textures.some(t => t.baseTexture.resolution !== 1)) {
            return undefined;
        }
    }
    const key = `${framesPer}:` + layers
        .map(l => `${l.name}=${l.image.id}`).join('|');
    let group = scheduler.groups.get(key);
    if (!group || group.disposed) {
        group = new SmoothRotationGroup(key, framesPer, flowLayer, layers,
            scheduler);
        scheduler.groups.set(key, group);
    }
    return group;
}

/**
 * The browser backend: one module worker, the sheets sent to it once as
 * ImageBitmaps copied from the textures PIXI already loaded (so whatever
 * the client loaded is what gets interpolated).
 */
export class SmoothRotationWorkerClient implements SmoothRotationBackend {
    readonly ready: Promise<boolean>;
    private readonly worker: Worker;
    private readonly sent = new Map<string, Promise<void>>();
    private readonly calls = new Map<number, {
        resolve: (r: GapResult) => void, reject: (e: Error) => void,
    }>();
    private nextId = 1;
    /** Main-thread time spent handing sheets to the worker. */
    mainThreadMs = 0;

    constructor(url: string) {
        this.worker = new Worker(url, { type: 'module' });
        let readyResolve!: (ok: boolean) => void;
        this.ready = new Promise(resolve => { readyResolve = resolve; });
        this.worker.onerror = () => readyResolve(false);
        this.worker.onmessage = (event: MessageEvent) => {
            const message = event.data as
                | { kind: 'ready', supported: boolean }
                | { kind: 'done', id: number, result: GapResult }
                | { kind: 'failed', id: number, error: string };
            if (message.kind === 'ready') {
                readyResolve(message.supported
                    && typeof createImageBitmap === 'function');
                return;
            }
            const call = this.calls.get(message.id);
            this.calls.delete(message.id);
            if (message.kind === 'done') {
                call?.resolve(message.result);
            } else {
                call?.reject(new Error(message.error));
            }
        };
    }

    loadSheet(layer: SmoothLayerSource): Promise<void> {
        let sent = this.sent.get(layer.image.id);
        if (!sent) {
            sent = (async () => {
                const base = layer.textures[0].baseTexture;
                const source = (base.resource as { source?: unknown })
                    ?.source as ImageBitmapSource | undefined;
                if (!source) {
                    throw new Error(`no pixels for sheet ${layer.image.id}`);
                }
                const t0 = performance.now();
                const pending = createImageBitmap(source);
                const t1 = performance.now();
                const bitmap = await pending;
                const t2 = performance.now();
                const rects = layer.textures.map(t => ({
                    x: t.frame.x, y: t.frame.y,
                    width: t.frame.width, height: t.frame.height,
                }));
                this.worker.postMessage({
                    kind: 'sheet', id: layer.image.id, bitmap, rects,
                }, [bitmap]);
                this.mainThreadMs += t1 - t0 + performance.now() - t2;
            })();
            this.sent.set(layer.image.id, sent);
            sent.catch(() => this.sent.delete(layer.image.id));
        }
        return sent;
    }

    run(job: GapJob): Promise<GapResult> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.calls.set(id, { resolve, reject });
            this.worker.postMessage({ kind: 'job', id, job });
        });
    }

    forget(sheets: string[]) {
        for (const id of sheets) {
            this.sent.delete(id);
        }
        this.worker.postMessage({ kind: 'forget', ids: sheets });
    }
}

/** Where the worker bundle is served (setup_routes.ts). */
export const SMOOTH_ROTATION_WORKER_URL = '/smooth_rotation_worker_bundle.js';

let shared: SmoothRotationScheduler | undefined;
let sharedTried = false;

/**
 * The page's scheduler, made on first use; undefined where there are no
 * workers (node, the specs), so ships keep the residual rotation there.
 */
export function sharedSmoothRotationScheduler():
    SmoothRotationScheduler | undefined {
    if (!sharedTried) {
        sharedTried = true;
        if (typeof Worker !== 'undefined'
            && typeof createImageBitmap === 'function') {
            try {
                shared = new SmoothRotationScheduler(
                    new SmoothRotationWorkerClient(SMOOTH_ROTATION_WORKER_URL));
            } catch (e) {
                console.warn('Smooth rotation unavailable:', e);
            }
        }
    }
    return shared;
}

/** For the specs: replace (or clear) the page's scheduler. */
export function setSharedSmoothRotationScheduler(
    scheduler: SmoothRotationScheduler | undefined) {
    shared = scheduler;
    sharedTried = true;
}
