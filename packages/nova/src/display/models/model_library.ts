/**
 * The 3D models that stand in for sprite sheets (docs/model_assets.md), and
 * the pictures drawn of them.
 *
 * A model is drawn into a texture, and the display goes on handling an
 * ordinary sprite (tints, cloaks, murk, the target pane). Each ship has a
 * picture of its own, drawn again at its exact pose whenever that changes
 * (model_graphic.ts): turning a picture instead looks wrong, as the ship is
 * seen from an angle. One flying straight costs nothing. What does not turn,
 * such as a planet or an asteroid, shares its pictures with all of its kind.
 *
 * Whatever is not ready, the sprite sheet still draws.
 */
import type { ModelLayer } from "novadatainterface/model_tags";
import * as PIXI from "pixi.js";
import type {
    DisplayAssetDataInterface, DisplayAssetDataResources,
} from "../../client/gamedata/display_asset_data.js";
import { enhancementEnabled } from "../../enhancements.js";
import type { ModelPose } from "./model_pose.js";
import type {
    LoadedModel, ModelJob, ModelRenderer,
} from "./model_renderer.js";

export const MODEL_RENDERER_URL = '/model_renderer_bundle.js';

/** Texture memory the pictures may fill before old ones are dropped. */
const MAX_PICTURE_BYTES = 128 * 1024 * 1024;
/** A picture shown this recently is still on screen: never dropped. */
const PICTURE_IN_USE_MS = 1000;
/** Pictures drawn per display frame, but for those a ship cannot wait for. */
const DRAWS_PER_FRAME = 32;
/** Milliseconds a display frame may spend on such pictures. */
const DRAW_MS_PER_FRAME = 5;
/** The largest square a model is drawn in, in texels. */
const MAX_TEXTURE_SIZE = 1024;
/** Headings of a shot, all drawn at once into one texture. */
const SHOT_HEADINGS = 72;
/** The most steps of a spinning shot's clip in its texture. */
const MAX_SHOT_STEPS = 144;
/** Steps kept of a clip that plays at one heading (an asteroid), if they
 * fit in LOOP_BYTES; else it is drawn as it plays. */
const LOOP_STEPS = 240;
const LOOP_BYTES = 16 * 1024 * 1024;

const LAYERS: readonly ModelLayer[] = ['thrust', 'lights', 'weapon'];

/** What a picture shows of a model: one glow alone, or the hull. */
export interface ModelPart {
    readonly layer?: ModelLayer;
    /** The glows drawn lit in the hull, having no sprite of their own. */
    readonly lit?: ReadonlySet<ModelLayer>;
}

/** One drawn picture of a model. */
export interface ModelPicture {
    readonly texture: PIXI.RenderTexture;
    /** How it was posed. */
    pose: ModelPose;
    readonly bytes: number;
    lastUsed: number;
    /** Told when the picture is dropped, before it is destroyed. */
    readonly holders: Set<() => void>;
    /** Uses of the texture that outlive its ship: see
     * {@link ModelLibrary.borrow}. */
    borrowed: number;
    /** Out of use but for those. */
    dropped: boolean;
}

export class ModelSource {
    /** The pictures all of a kind share, by the clip's step and the part. */
    readonly shared = new Map<number, ModelPicture>();
    /** The pictures that belong to one ship each. */
    readonly own = new Set<ModelPicture>();
    loaded?: LoadedModel;
    loading = false;
    /** All of a shot's pictures, once drawn. */
    shotFrames?: PIXI.Texture[];

    constructor(readonly id: string) { }
}

type ModelAssets = Pick<DisplayAssetDataResources, 'Model' | 'ModelFile'>;

export class ModelLibrary {
    private readonly sources: ReadonlyMap<string, ModelSource>;
    private modelRenderer?: Promise<ModelRenderer>;
    private drawing?: ModelRenderer;
    private resolution = 0;
    private bytes = 0;
    private drawsLeft = DRAWS_PER_FRAME;
    private msLeft = DRAW_MS_PER_FRAME;
    private wasEnabled = true;
    private contentVersion = 0;
    private drawn = 0;

    /** @param ids of the sprite sheets there are models for. */
    constructor(private readonly renderer: PIXI.Renderer,
        private readonly assets: ModelAssets, ids: Iterable<string>,
        private readonly createRenderer: (renderer: PIXI.Renderer) =>
            Promise<ModelRenderer>) {
        this.sources = new Map(
            [...ids].map(id => [id, new ModelSource(id)]));
        // The pictures come back empty from a lost context.
        (renderer.view as Partial<HTMLCanvasElement>).addEventListener?.(
            'webglcontextrestored', () => this.dropPictures());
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

    /** The model that stands in for a sprite sheet, by the sheet's id. */
    forSheet(id: string | undefined): ModelSource | undefined {
        return id === undefined ? undefined : this.sources.get(id);
    }

    /** Lets this display frame draw its share. */
    beginFrame() {
        this.drawsLeft = DRAWS_PER_FRAME;
        this.msLeft = DRAW_MS_PER_FRAME;
        this.checkResolution();
    }

    /** Whether this display frame may still draw a picture that can wait. */
    get canDraw(): boolean {
        return this.drawsLeft > 0 && this.msLeft > 0;
    }

    /** The loaded model; the first call for a model starts loading it. */
    ready(source: ModelSource): LoadedModel | undefined {
        if (!source.loaded && !source.loading) {
            source.loading = true;
            // A model that fails stays `loading`: its sprites are drawn.
            this.load(source).catch(e =>
                console.warn(`The 3D model for ${source.id} is not drawn:`, e));
        }
        return source.loaded;
    }

    private async load(source: ModelSource) {
        // Whether the model can be drawn at all comes first.
        const data = await this.assets.Model.get(source.id);
        this.modelRenderer ??= this.createRenderer(this.renderer);
        const [drawing, bytes] = await Promise.all([
            this.modelRenderer, this.assets.ModelFile.get(source.id),
        ]);
        this.drawing = drawing;
        source.loaded = await drawing.load(bytes, data);
        this.contentVersion++;
    }

    /** Gives a model up for good, as one that did not load: its sprites are
     * drawn. A draw that throws must not take the rest of the frame with it. */
    fail(source: ModelSource, error: unknown) {
        source.loaded = undefined;
        source.loading = true;
        this.contentVersion++;
        console.warn(`The 3D model for ${source.id} is no longer drawn:`, error);
    }

    /** Whether a model's pictures are kept and shared: it does not turn, and
     * has few poses. */
    keeps(model: LoadedModel): boolean {
        const { frames } = model.data;
        if (frames === 'headings' || model.fixed.any) {
            return false;
        }
        if (model.clips.names.length === 0) {
            return true;
        }
        const { size } = this.frameOf(model);
        return frames === 'loop' && size * size * 4 * LOOP_STEPS <= LOOP_BYTES;
    }

    /**
     * The shared picture nearest to `pose`, which has no heading; undefined if
     * it is not drawn yet and `mayDraw` is false.
     */
    sharedPicture(source: ModelSource, model: LoadedModel, pose: ModelPose,
        part: ModelPart, mayDraw: boolean): ModelPicture | undefined {
        const step = Math.round(pose.phase * LOOP_STEPS) % LOOP_STEPS;
        const key = step * 32 + partKey(part);
        let picture = source.shared.get(key);
        if (!picture) {
            if (!mayDraw) {
                return undefined;
            }
            picture = this.makePicture(model);
            this.drawPicture(model, picture,
                { ...pose, phase: step / LOOP_STEPS }, part);
            source.shared.set(key, picture);
        }
        picture.lastUsed = performance.now();
        return picture;
    }

    /** A picture for one ship alone, to be drawn with
     * {@link redraw}. */
    ownPicture(source: ModelSource, model: LoadedModel): ModelPicture {
        const picture = this.makePicture(model);
        source.own.add(picture);
        return picture;
    }

    /** Destroys a ship's own picture once nothing shows it. */
    discard(source: ModelSource, picture: ModelPicture) {
        if (source.own.delete(picture)) {
            this.drop(picture);
        }
    }

    /** Draws a ship's own picture again. */
    redraw(model: LoadedModel, picture: ModelPicture, pose: ModelPose,
        part: ModelPart) {
        this.drawPicture(model, picture, pose, part);
    }

    /** A shot's model at evenly spaced headings (or, for one that spins,
     * steps of its clip), all in one texture; undefined until it has loaded,
     * and if it cannot stand in for this shot's frames. */
    shotFrames(source: ModelSource, spinning: boolean,
        sheetFrames: number): PIXI.Texture[] | undefined {
        if (!this.enabled) {
            return undefined;
        }
        const model = this.ready(source);
        if (!model) {
            return undefined;
        }
        this.checkResolution();
        const { frames } = model.data;
        if (spinning !== (frames === 'loop') || frames === 'gate') {
            return undefined;
        }
        if (!source.shotFrames) {
            const count = frames === 'headings' ? SHOT_HEADINGS
                : frames === 'loop'
                    ? Math.min(MAX_SHOT_STEPS, 2 * sheetFrames) : 1;
            try {
                source.shotFrames = this.drawShot(model,
                    Array.from({ length: count }, (_, i): ModelPose => ({
                        heading: frames === 'headings' ? 2 * Math.PI * i / count : 0,
                        bank: 0, phase: frames === 'loop' ? i / count : 0,
                    })));
            } catch (e) {
                this.fail(source, e);
                return undefined;
            }
        }
        return source.shotFrames;
    }

    private makePicture(model: LoadedModel): ModelPicture {
        const { size, resolution } = this.frameOf(model);
        const bytes = size * size * 4;
        this.bytes += bytes;
        if (this.bytes > MAX_PICTURE_BYTES) {
            this.dropOldPictures();
        }
        return {
            texture: this.makeTexture(size, resolution), bytes,
            pose: { heading: 0, bank: 0, phase: 0 },
            lastUsed: performance.now(), holders: new Set(),
            borrowed: 0, dropped: false,
        };
    }

    private drawPicture(model: LoadedModel, picture: ModelPicture,
        pose: ModelPose, part: ModelPart) {
        const { size, pixelsPerUnit } = this.frameOf(model);
        const start = performance.now();
        this.drawing!.draw(model, pixelsPerUnit, [{
            pose, ...part,
            target: { texture: this.glTexture(picture.texture), x: 0, y: 0, size },
        }]);
        picture.pose = pose;
        this.drawsLeft--;
        this.msLeft -= performance.now() - start;
        this.drawn++;
    }

    private drawShot(model: LoadedModel, poses: ModelPose[]): PIXI.Texture[] {
        const { size, pixelsPerUnit, resolution } = this.frameOf(model);
        const columns = Math.ceil(Math.sqrt(poses.length));
        // A texel to spare: divided by the resolution, the last frame's edge can
        // round to past the sheet's, which PIXI refuses.
        const sheet = this.makeTexture(size * columns + 1, resolution);
        const texture = this.glTexture(sheet);
        const lit = new Set(LAYERS);
        const jobs: ModelJob[] = [];
        const frames: PIXI.Texture[] = [];
        poses.forEach((pose, i) => {
            const x = size * (i % columns);
            const y = size * Math.floor(i / columns);
            jobs.push({ pose, lit, target: { texture, x, y, size } });
            frames.push(new PIXI.Texture(sheet.baseTexture, new PIXI.Rectangle(
                x / resolution, y / resolution,
                size / resolution, size / resolution)));
        });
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

    /** Pictures are drawn at the screen's resolution, so a display scale
     * change draws them again. */
    private checkResolution() {
        if (this.resolution !== this.renderer.resolution) {
            this.resolution = this.renderer.resolution;
            this.dropPictures();
        }
    }

    private dropOldPictures() {
        const cutoff = performance.now() - PICTURE_IN_USE_MS;
        const old: Array<{ picture: ModelPicture, forget(): void }> = [];
        for (const { shared, own } of this.sources.values()) {
            for (const [key, picture] of shared) {
                if (picture.lastUsed < cutoff) {
                    old.push({ picture, forget: () => shared.delete(key) });
                }
            }
            for (const picture of own) {
                if (picture.lastUsed < cutoff) {
                    old.push({ picture, forget: () => own.delete(picture) });
                }
            }
        }
        old.sort((a, b) => a.picture.lastUsed - b.picture.lastUsed);
        for (const { picture, forget } of old) {
            // Well below the limit, so this does not run every frame.
            if (this.bytes <= MAX_PICTURE_BYTES * 0.75) {
                break;
            }
            forget();
            this.drop(picture);
        }
    }

    private dropPictures() {
        for (const source of this.sources.values()) {
            for (const picture of [...source.shared.values(), ...source.own]) {
                this.drop(picture);
            }
            source.shared.clear();
            source.own.clear();
            // Destroyed later: the packed shots draw from it until they
            // next look at `version`.
            const sheet = source.shotFrames?.[0]?.baseTexture;
            if (sheet) {
                setTimeout(() => sheet.destroy(), PICTURE_IN_USE_MS);
            }
            source.shotFrames = undefined;
        }
        this.contentVersion++;
    }

    /**
     * Keeps the picture that has this texture from being destroyed until the
     * function returned is called: for whatever goes on showing a ship's
     * texture without the ship. Undefined if it is no model's.
     */
    borrow(texture: PIXI.Texture): (() => void) | undefined {
        for (const { shared, own } of this.sources.values()) {
            for (const picture of [...shared.values(), ...own]) {
                if (picture.texture !== texture) {
                    continue;
                }
                picture.borrowed++;
                let done = false;
                return () => {
                    if (done) {
                        return;
                    }
                    done = true;
                    picture.borrowed--;
                    if (picture.dropped) {
                        this.drop(picture);
                    }
                };
            }
        }
        return undefined;
    }

    private drop(picture: ModelPicture) {
        for (const dropped of picture.holders) {
            dropped();
        }
        picture.holders.clear();
        picture.dropped = true;
        if (picture.borrowed === 0) {
            this.bytes -= picture.bytes;
            picture.texture.destroy(true);
        }
    }

    /** For the console and the headless checks. */
    stats() {
        const sources = [...this.sources.values()];
        return {
            models: sources.length,
            loaded: sources.filter(s => s.loaded).map(s => s.id),
            failedOrLoading: sources.filter(s => s.loading && !s.loaded)
                .map(s => s.id),
            shared: sources.reduce((n, s) => n + s.shared.size, 0),
            own: sources.reduce((n, s) => n + s.own.size, 0),
            drawn: this.drawn,
            megabytes: this.bytes / (1024 * 1024),
        };
    }
}

/** A number below 32 for each part of a model there can be a picture of. */
function partKey({ layer, lit }: ModelPart): number {
    if (layer) {
        return 8 * (1 + LAYERS.indexOf(layer));
    }
    return LAYERS.reduce((key, name, i) => lit?.has(name) ? key | 1 << i : key, 0);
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
    if (ids.length > 0) {
        shared = new ModelLibrary(renderer, assets.data, ids, createRenderer);
    }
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
