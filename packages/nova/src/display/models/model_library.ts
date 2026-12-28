/**
 * The 3D models that stand in for sprite sheets (docs/display_packs.md),
 * and the pictures drawn of them.
 *
 * A model is drawn into a texture whenever a sprite first needs it at some
 * pose, and the texture kept: every ship of a class shares them, a ship
 * flying straight costs nothing, and the rest of the display (tints,
 * cloaks, murk, the target pane) goes on handling an ordinary sprite.
 *
 * Whatever is not ready, the sprite sheet still draws.
 */
import type { Animation } from "novadatainterface/animation";
import { ModelData, parseModelData } from "novadatainterface/model_data";
import * as PIXI from "pixi.js";
import type {
    DisplayAssetDataInterface, DisplayAssetDataResources,
} from "../../client/gamedata/display_asset_data.js";
import { enhancementEnabled } from "../../enhancements.js";
import { headingAngle, MODEL_HEADINGS, ModelPose } from "./model_pose.js";
import type { LoadedModel, ModelRenderer, ModelTarget } from "./model_renderer.js";

export const MODEL_RENDERER_URL = '/model_renderer_bundle.js';

/** Texture memory the drawn poses may fill before old ones are dropped. */
const MAX_POSE_BYTES = 128 * 1024 * 1024;
/** A pose drawn this recently is still on screen: never dropped. */
const POSE_IN_USE_MS = 1000;
/** New poses drawn per display frame, but for those a ship cannot wait for. */
const POSES_PER_FRAME = 12;
/** The largest square a model is drawn in, in texels. */
const MAX_TEXTURE_SIZE = 1024;
/** Headings of a shot, all drawn at once into one texture. */
const SHOT_HEADINGS = 72;

/** One drawn picture of a model. */
export interface PoseTexture {
    readonly texture: PIXI.RenderTexture;
    readonly heading: number;
    readonly bytes: number;
    lastUsed: number;
    /** Told when the texture is dropped, before it is destroyed. */
    readonly holders: Set<() => void>;
}

export class ModelSource {
    readonly poses = new Map<number, PoseTexture>();
    loaded?: LoadedModel;
    loading = false;
    /** All of a shot's headings, once drawn. */
    shotFrames?: PIXI.Texture[];

    constructor(readonly data: ModelData) { }
}

type ModelAssets = Pick<DisplayAssetDataResources, 'Model' | 'ModelFile'>;

export class ModelLibrary {
    private readonly bySheet = new Map<string, ModelSource>();
    private readonly byWeapon = new Map<string, ModelSource>();
    private modelRenderer?: Promise<ModelRenderer>;
    private drawing?: ModelRenderer;
    private resolution = 0;
    private bytes = 0;
    private posesLeft = POSES_PER_FRAME;
    private refillRequested = false;
    private wasEnabled = true;
    private contentVersion = 0;

    constructor(private readonly renderer: PIXI.Renderer,
        private readonly assets: ModelAssets,
        private readonly createRenderer: (renderer: PIXI.Renderer) =>
            Promise<ModelRenderer>) {
        // The poses' textures come back empty from a lost context.
        (renderer.view as Partial<HTMLCanvasElement>).addEventListener?.(
            'webglcontextrestored', () => this.dropPictures());
    }

    /** Reads which models there are. Their files are not loaded until
     * something they draw appears. */
    async loadIndex(ids: readonly string[]) {
        const sources = await Promise.all([...new Set(ids)].map(async id => {
            try {
                return new ModelSource(
                    parseModelData(id, await this.assets.Model.get(id)));
            } catch (e) {
                console.warn(e instanceof Error ? e.message : e);
                return undefined;
            }
        }));
        // In the order of `ids`, which has the winning pack's first.
        for (const source of sources) {
            if (source) {
                this.add(source);
            }
        }
        this.contentVersion++;
    }

    private add(source: ModelSource) {
        const claim = (table: Map<string, ModelSource>, ids: string[]) => {
            for (const id of ids) {
                const winner = table.get(id);
                if (winner) {
                    console.warn(`Models ${winner.data.id} and ${source.data.id}`
                        + ` both replace ${id}; using ${winner.data.id}`);
                } else {
                    table.set(id, source);
                }
            }
        };
        claim(this.bySheet, source.data.replaces.spriteSheets);
        claim(this.byWeapon, source.data.replaces.weapons);
    }

    get enabled(): boolean {
        return enhancementEnabled('enh3dModels');
    }

    /**
     * Changes whenever {@link shotFrames} may answer differently, for the
     * packed shots, which keep what it answered.
     */
    get version(): number {
        const { enabled } = this;
        if (enabled !== this.wasEnabled) {
            this.wasEnabled = enabled;
            this.contentVersion++;
        }
        this.checkResolution();
        return this.contentVersion;
    }

    /** The model that draws a ship's hull. */
    forShip(animation: Animation): ModelSource | undefined {
        return this.bySheet.get(animation.images.baseImage.id);
    }

    /** The model that draws a weapon's shots. */
    forWeapon(weaponId: string, animation: Animation): ModelSource | undefined {
        return this.byWeapon.get(weaponId) ?? this.forShip(animation);
    }

    /**
     * The picture of `source` in the pose `key` stands for, drawing it if
     * need be; undefined while the model loads, or when this frame has
     * drawn its share and the caller is not `urgent`.
     */
    pose(source: ModelSource, headingAt: number, bank: ModelPose['bank'],
        phase: number, urgent: boolean): PoseTexture | undefined {
        const model = this.ready(source);
        if (!model) {
            return undefined;
        }
        this.checkResolution();
        const key = headingAt + MODEL_HEADINGS
            * ((bank + 1) + 3 * Math.round(phase * 1024));
        let pose = source.poses.get(key);
        if (!pose) {
            if (this.posesLeft <= 0 && !urgent) {
                return undefined;
            }
            this.posesLeft--;
            this.requestRefill();
            pose = this.drawPose(model, {
                heading: headingAngle(headingAt), bank, phase,
            });
            source.poses.set(key, pose);
            this.bytes += pose.bytes;
            if (this.bytes > MAX_POSE_BYTES) {
                this.dropOldPoses();
            }
        }
        pose.lastUsed = performance.now();
        return pose;
    }

    /** A shot's model at evenly spaced headings, all in one texture;
     * undefined until it has loaded. */
    shotFrames(source: ModelSource): PIXI.Texture[] | undefined {
        if (!this.enabled) {
            return undefined;
        }
        const model = this.ready(source);
        if (!model) {
            return undefined;
        }
        this.checkResolution();
        source.shotFrames ??= this.drawShot(model);
        return source.shotFrames;
    }

    /** The loaded model; the first call for a model starts loading it. */
    private ready(source: ModelSource): LoadedModel | undefined {
        if (!source.loaded && !source.loading) {
            source.loading = true;
            // A model that fails stays `loading`: its sprites are drawn.
            this.load(source).catch(e =>
                console.warn(`Model ${source.data.id} failed to load:`, e));
        }
        return source.loaded;
    }

    private async load(source: ModelSource) {
        this.modelRenderer ??= this.createRenderer(this.renderer);
        const [drawing, bytes] = await Promise.all([
            this.modelRenderer,
            this.assets.ModelFile.get(source.data.file),
        ]);
        this.drawing = drawing;
        source.loaded = await drawing.load(bytes, source.data);
        this.contentVersion++;
    }

    private drawPose(model: LoadedModel, pose: ModelPose): PoseTexture {
        const { size, pixelsPerUnit, resolution } = this.frameOf(model);
        const texture = this.makeTexture(size, resolution);
        this.drawing!.draw(model, pixelsPerUnit, [
            { pose, target: { texture: this.glTexture(texture), x: 0, y: 0, size } },
        ]);
        return {
            texture, heading: pose.heading, bytes: size * size * 4,
            // Not 0: making room for this one must not drop it as the oldest.
            lastUsed: performance.now(), holders: new Set(),
        };
    }

    private drawShot(model: LoadedModel): PIXI.Texture[] {
        const { size, pixelsPerUnit, resolution } = this.frameOf(model);
        const columns = Math.ceil(Math.sqrt(SHOT_HEADINGS));
        const sheet = this.makeTexture(size * columns, resolution);
        const texture = this.glTexture(sheet);
        const jobs: { pose: ModelPose, target: ModelTarget }[] = [];
        const frames: PIXI.Texture[] = [];
        for (let i = 0; i < SHOT_HEADINGS; i++) {
            const x = size * (i % columns);
            const y = size * Math.floor(i / columns);
            jobs.push({
                pose: {
                    heading: headingAngle(i, SHOT_HEADINGS), bank: 0, phase: 0,
                },
                target: { texture, x, y, size },
            });
            frames.push(new PIXI.Texture(sheet.baseTexture, new PIXI.Rectangle(
                x / resolution, y / resolution,
                size / resolution, size / resolution)));
        }
        this.drawing!.draw(model, pixelsPerUnit, jobs);
        return frames;
    }

    /**
     * The square a model is drawn in: `size` texels that hold it at every
     * heading with a texel to spare, at the screen's own resolution.
     */
    private frameOf(model: LoadedModel) {
        const { scale } = model.data;
        const across = 2 * model.reach * scale;
        const resolution = Math.min(this.renderer.resolution,
            (MAX_TEXTURE_SIZE - 4) / across);
        // Even, so the centre falls between texels at any size.
        const size = 2 * Math.ceil(across * resolution / 2 + 1);
        return { size, resolution, pixelsPerUnit: scale * resolution };
    }

    private makeTexture(size: number, resolution: number) {
        return PIXI.RenderTexture.create({
            width: size / resolution, height: size / resolution, resolution,
            scaleMode: PIXI.SCALE_MODES.LINEAR,
        });
    }

    /** The GL texture PIXI keeps for `texture`, allocating it. */
    private glTexture(texture: PIXI.RenderTexture): WebGLTexture {
        const { renderer } = this;
        renderer.texture.bind(texture.baseTexture, 0);
        return texture.baseTexture
            ._glTextures[renderer.CONTEXT_UID]!.texture;
    }

    private requestRefill() {
        if (!this.refillRequested) {
            this.refillRequested = true;
            requestAnimationFrame(() => {
                this.refillRequested = false;
                this.posesLeft = POSES_PER_FRAME;
            });
        }
    }

    /** Pictures are drawn at the screen's resolution, so a display scale
     * change draws them again. */
    private checkResolution() {
        if (this.resolution !== this.renderer.resolution) {
            this.resolution = this.renderer.resolution;
            this.dropPictures();
        }
    }

    private dropOldPoses() {
        const cutoff = performance.now() - POSE_IN_USE_MS;
        const old: Array<[ModelSource, number, PoseTexture]> = [];
        for (const source of this.sources()) {
            for (const [key, pose] of source.poses) {
                if (pose.lastUsed < cutoff) {
                    old.push([source, key, pose]);
                }
            }
        }
        old.sort((a, b) => a[2].lastUsed - b[2].lastUsed);
        for (const [source, key, pose] of old) {
            // Well below the limit, so this does not run every frame.
            if (this.bytes <= MAX_POSE_BYTES * 0.75) {
                break;
            }
            source.poses.delete(key);
            this.dropPose(pose);
        }
    }

    private dropPictures() {
        for (const source of this.sources()) {
            for (const pose of source.poses.values()) {
                this.dropPose(pose);
            }
            source.poses.clear();
            // Destroyed later: the packed shots draw from it until they
            // next look at `version`.
            const sheet = source.shotFrames?.[0]?.baseTexture;
            if (sheet) {
                setTimeout(() => sheet.destroy(), POSE_IN_USE_MS);
            }
            source.shotFrames = undefined;
        }
        this.contentVersion++;
    }

    private dropPose(pose: PoseTexture) {
        this.bytes -= pose.bytes;
        for (const dropped of pose.holders) {
            dropped();
        }
        pose.holders.clear();
        pose.texture.destroy(true);
    }

    private sources(): Set<ModelSource> {
        return new Set([...this.bySheet.values(), ...this.byWeapon.values()]);
    }

    /** For the console and the headless checks. */
    stats() {
        const sources = [...this.sources()];
        return {
            models: sources.length,
            loaded: sources.filter(s => s.loaded).map(s => s.data.id),
            failedOrLoading: sources.filter(s => s.loading && !s.loaded)
                .map(s => s.data.id),
            poses: sources.reduce((n, s) => n + s.poses.size, 0),
            megabytes: this.bytes / (1024 * 1024),
        };
    }
}

let shared: ModelLibrary | undefined;

/** The page's models; undefined where there is nothing to draw them with
 * (specs, no WebGL 2) or before the page has made them. */
export function sharedModelLibrary(): ModelLibrary | undefined {
    return shared;
}

/** Makes the page's models drawable. */
export async function installModelLibrary(renderer: PIXI.IRenderer,
    assets: DisplayAssetDataInterface): Promise<void> {
    if (!(renderer instanceof PIXI.Renderer)
        || renderer.context.webGLVersion !== 2) {
        return;
    }
    // An older server's list has no models in it.
    const ids = (await assets.ids)?.Model ?? [];
    if (ids.length === 0) {
        return;
    }
    const library = new ModelLibrary(renderer, assets.data, createRenderer);
    await library.loadIndex(ids);
    shared = library;
}

async function createRenderer(renderer: PIXI.Renderer): Promise<ModelRenderer> {
    const url = MODEL_RENDERER_URL;
    const bundle = await import(url) as typeof import('./model_renderer.js');
    return bundle.createModelRenderer(renderer.gl as WebGL2RenderingContext,
        renderer.view as HTMLCanvasElement, () => {
            // The shader system first: resetting the render textures
            // uploads the projection to whichever program PIXI believes is
            // bound, and by now none is.
            renderer.shader.reset();
            renderer.reset();
        });
}
