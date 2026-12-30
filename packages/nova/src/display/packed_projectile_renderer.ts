import { wrapNearestDelta } from "nova_ecs/datatypes/position";
import { Optional } from "nova_ecs/optional";
import { Plugin } from "nova_ecs/plugin";
import { MovementSystem, MovementTimeLimitResource } from "nova_ecs/plugins/movement_plugin";
import { TimeResource, TimeSystem } from "nova_ecs/plugins/time_plugin";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import { SpriteSheetFramesData } from "novadatainterface/sprite_sheet_data";
import { ProjectileWeaponData } from "novadatainterface/weapon_data";
import * as PIXI from "pixi.js";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import {
    PACKED_PROJECTILE_STRIDE, ProjectileRenderStore, ProjectileRenderStoreResource,
} from "../communication/packed_render_frame.js";
import {
    DisplayAssetDataResource, SimulationGameDataResource,
} from "../nova_plugin/core/index.js";
import { VIEWPORT_CULL_PADDING_PX } from "./animation_graphic_plugin.js";
import { BeamDisplaySystem } from "./beam_display_plugin.js";
import { GpuParticleSystem, warmUpShader } from "./gpu_particles.js";
import { sharedModelLibrary } from "./models/model_library.js";
import { PixiAppResource } from "./pixi_app_resource.js";
import {
    BurstConfig, MAX_TRAIL_PARTICLES_PER_STEP, meanParticleLife,
    spawnTrailSegment, TRAIL_EMIT_HZ, trailEmitPad, weaponBurst,
} from "./particle_effects.js";
import {
    ParticleSystemResource, ParticleTimeSystem, PlayerTopSpeedResource,
    PlayerTopSpeedSystem,
} from "./particles_plugin.js";
import { projectileFadeAlpha } from "./projectile_fade_plugin.js";
import { SPIN_FRAME_MS } from "./projectile_spin_plugin.js";
import {
    FADE_LEVELS, fadedOutColor, fadeLevel, MURK_DISTANCE_UNIT_SQ, screenColor,
} from "./quantized_fade.js";
import { enhancementEnabled } from "../enhancements.js";
import { WorldScreenSize } from "./screen_size_plugin.js";
import { defaultSimulationTime, SimulationTimeResource } from "./simulation_time.js";
import { CameraFocus, layerForZIndex, Space } from "./space_resource.js";
import {
    effectiveMurk, MurkCentreResource, MurkResource,
    SystemBackgroundColorResource,
} from "./system_environment_plugin.js";
import { texturesFromFrames } from "./textures_from_frames.js";
import { ZIndex } from "./z_index.js";

const TWO_PI = 2 * Math.PI;
const MAX_EXTRAP_MS = 500;
const FALLBACK_VIEWPORT_W = 2048;
const FALLBACK_VIEWPORT_H = 1536;

/**
 * Per-instance vertex layout for packed projectiles (12 floats = 48 bytes):
 *   0  aPosRot        vec4  (worldX, worldY, cosR, sinR)
 *  16  aSizeAlphaAdd  vec4  (halfW, halfH, alpha, mode)
 *  32  aUv            vec4  (u0, v0, u1, v1)
 * `mode`: 0 NORMAL, 1 ADD, or {@link QUANTIZED_MODE_BASE} + n for a shot
 * drawn at the original's fade level n (0..31) with Smooth fades off.
 */
export const PROJECTILE_INSTANCE_FLOATS = 12;
export const PROJECTILE_INSTANCE_BYTES = PROJECTILE_INSTANCE_FLOATS * 4;
const INITIAL_BATCH_CAPACITY = 256;

/** Stride in `frameUvs` per frame: `[u0, v0, u1, v1, halfW, halfH, offX, offY]`. */
const FRAME_UV_STRIDE = 8;

/**
 * `mode` of an instance drawn through the 32-level fade: this + its level.
 * (0 and 1 are the plain NORMAL / ADD modes.)
 */
export const QUANTIZED_MODE_BASE = 2;

const VERTEX_SRC = `
precision highp float;

attribute vec2 aQuad;
attribute vec4 aPosRot;
attribute vec4 aSizeAlphaAdd;
attribute vec4 aUv;

uniform mat3 translationMatrix;
uniform mat3 projectionMatrix;

varying vec2 vUv;
varying float vAlpha;
varying float vAdditive;

void main(void) {
    vec2 local = aQuad * aSizeAlphaAdd.xy;
    float c = aPosRot.z;
    float s = aPosRot.w;
    vec2 world = aPosRot.xy + vec2(
        local.x * c - local.y * s,
        local.x * s + local.y * c
    );
    gl_Position = vec4(
        (projectionMatrix * translationMatrix * vec3(world, 1.0)).xy, 0.0, 1.0);
    vUv = mix(aUv.xy, aUv.zw, aQuad * 0.5 + 0.5);
    vAlpha = aSizeAlphaAdd.z;
    vAdditive = aSizeAlphaAdd.w;
}
`;

/**
 * Premultiplied output with PIXI NORMAL blend (`ONE, ONE_MINUS_SRC_ALPHA`):
 *   - NORMAL (`vAdditive = 0`): outputs `(tex.rgb * alpha, tex.a * alpha)`
 *   - ADD    (`vAdditive = 1`): outputs `(tex.rgb * alpha, 0.0)`
 * so normal and additive projectiles sharing a BaseTexture render in ONE draw call.
 *
 * - QUANTIZED (`vAdditive = QUANTIZED_MODE_BASE + n`): Smooth fades off and
 *   the shot part-faded by murk. A shot drawn as an entity gets
 *   QuantizedFadeFilter (quantized_fade.ts) on its container: the sprite,
 *   life fade included, is drawn into an 8-bit render target, then each
 *   pixel's colour is taken to the original's RGB555 level n with the
 *   background term OR-ed in, keeping its alpha, and the result is
 *   composited NORMAL (whatever the sprite's own blend). This reproduces
 *   that per fragment: the same 8-bit rounding, the same arithmetic.
 */
const FRAGMENT_SRC = `
precision mediump float;

uniform sampler2D uSampler;
/** The background's 5-bit channels where below 0x80, else 0. */
uniform vec3 uBackground5;

varying vec2 vUv;
varying float vAlpha;
varying float vAdditive;

// a | b for whole numbers 0..31 (as QuantizedFadeFilter).
float or5(float a, float b) {
    float result = 0.0;
    float bit = 1.0;
    for (int i = 0; i < 5; i++) {
        float hasA = mod(floor(a / bit), 2.0);
        float hasB = mod(floor(b / bit), 2.0);
        result += bit * max(hasA, hasB);
        bit *= 2.0;
    }
    return result;
}

void main(void) {
    vec4 tex = texture2D(uSampler, vUv);
    vec4 outColor = tex * vAlpha;
    if (vAdditive < 1.5) {
        gl_FragColor = vec4(outColor.rgb, outColor.a * (1.0 - vAdditive));
        return;
    }
    // The filter's 8-bit render target.
    vec4 color = floor(outColor * 255.0 + 0.5) / 255.0;
    if (color.a <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }
    float level = floor(vAdditive + 0.5) - ${QUANTIZED_MODE_BASE}.0;
    vec3 term = min(uBackground5,
        floor(uBackground5 * (32.0 - level) / 30.0));
    vec3 src = floor(color.rgb / color.a * 31.0 + 0.5);
    vec3 scaled = floor(src * level / 32.0 + 0.0001);
    vec3 out5 = vec3(or5(scaled.r, term.r), or5(scaled.g, term.g),
        or5(scaled.b, term.b));
    vec3 rgb = (out5 * 8.0 + floor(out5 / 4.0)) / 255.0;
    gl_FragColor = vec4(rgb * color.a, color.a);
}
`;

/** `background` (0xRRGGBB) as the 5-bit channels the fade ORs in where a
 * channel is below 0x80 (backgroundTerm), else 0: uBackground5. */
function background5(background: number, out: Float32Array): void {
    for (let i = 0; i < 3; i++) {
        const channel = (background >> (16 - 8 * i)) & 0xff;
        out[i] = channel >= 0x80 ? 0 : channel >> 3;
    }
}

function pixiBuffer(data: Float32Array | Uint16Array,
    isStatic: boolean, index: boolean): PIXI.Buffer {
    return new PIXI.Buffer(data as unknown as PIXI.IArrayBuffer, isStatic, index);
}

/**
 * Cached visual metadata for one projectile weapon ID. Built once per weapon
 * ID and reused across all live shots of that weapon with zero per-frame
 * allocations.
 */
export interface WeaponVisualEntry {
    readonly baseTexture: PIXI.BaseTexture;
    readonly textures: readonly PIXI.Texture[];
    readonly frameStart: number;
    readonly frameCount: number;
    readonly frameUvs: Float32Array;
    uvsReady: boolean;
    readonly maxRadius: number;
    readonly additive: number;
    readonly falloff: number;
    readonly shotDuration: number;
    readonly spinFrameInterval: number;
    readonly trailBurst: BurstConfig | null;
    readonly trailRate: number;
    /** The trail particles' mean lifespan, s (0 without a trail). */
    readonly trailMeanLifeS: number;
    readonly batchIndex: number;
}

/**
 * Pre-allocated open-addressed table mapping packed projectile `idKey` (24-bit
 * positive int) to its trail emission accumulator and previous world position.
 *
 * Uses generation stamping so dead or offscreen projectiles are lazily evicted
 * without ever allocating Maps, Sets, or per-projectile objects.
 */
export class TrailStateTable {
    private readonly mask: number;
    private readonly keys: Int32Array;
    private readonly gen: Uint32Array;
    private readonly acc: Float32Array;
    private readonly lastX: Float32Array;
    private readonly lastY: Float32Array;
    private currentGen = 1;

    constructor(powerOfTwoCapacity = 4096) {
        this.mask = powerOfTwoCapacity - 1;
        this.keys = new Int32Array(powerOfTwoCapacity);
        this.gen = new Uint32Array(powerOfTwoCapacity);
        this.acc = new Float32Array(powerOfTwoCapacity);
        this.lastX = new Float32Array(powerOfTwoCapacity);
        this.lastY = new Float32Array(powerOfTwoCapacity);
    }

    beginFrame(): void {
        this.currentGen++;
        // Handle 32-bit wrap safely (takes >1 year at 120 FPS).
        if (this.currentGen === 0) {
            this.gen.fill(0);
            this.currentGen = 1;
        }
    }

    /**
     * Updates trail state for a visible projectile `idKey` at `(x, y)` and
     * emits any owed trail particles into `particles`.
     */
    stepAndEmit(
        idKey: number,
        x: number,
        y: number,
        rate: number,
        deltaS: number,
        burst: BurstConfig,
        particles: GpuParticleSystem,
    ): void {
        if (idKey <= 0 || !(rate > 0) || !(deltaS > 0)) {
            return;
        }
        const mask = this.mask;
        const keys = this.keys;
        const gen = this.gen;
        const curGen = this.currentGen;
        const prevGen = curGen - 1;

        // Knuth multiplicative hash on 24-bit positive idKey.
        let slot = (Math.imul(idKey, 2654435761) >>> 0) & mask;
        let staleSlot = -1;
        for (let probe = 0; probe < 16; probe++) {
            const k = keys[slot];
            const g = gen[slot];
            if (k === idKey && (g === prevGen || g === curGen)) {
                if (g === curGen) {
                    // Duplicate idKey collision within same frame: skip.
                    return;
                }
                // Consecutive visible frame: advance accumulator and emit.
                let nextAcc = this.acc[slot] + rate * deltaS;
                if (!Number.isFinite(nextAcc)) {
                    nextAcc = 0;
                }
                const owed = Math.floor(nextAcc);
                this.acc[slot] = nextAcc - owed;
                const count = owed < MAX_TRAIL_PARTICLES_PER_STEP
                    ? owed : MAX_TRAIL_PARTICLES_PER_STEP;
                if (count > 0) {
                    spawnTrailSegment(
                        particles, burst, count,
                        this.lastX[slot], this.lastY[slot], x, y,
                    );
                }
                this.lastX[slot] = x;
                this.lastY[slot] = y;
                gen[slot] = curGen;
                return;
            }
            if (k === 0) {
                const target = staleSlot >= 0 ? staleSlot : slot;
                keys[target] = idKey;
                gen[target] = curGen;
                this.acc[target] = 0;
                this.lastX[target] = x;
                this.lastY[target] = y;
                return;
            }
            if (staleSlot < 0 && g !== curGen && g !== prevGen) {
                staleSlot = slot;
            }
            slot = (slot + 1) & mask;
        }
        // Fallback: overwrite first stale slot if found, else probe start.
        const target = staleSlot >= 0 ? staleSlot
            : ((Math.imul(idKey, 2654435761) >>> 0) & mask);
        keys[target] = idKey;
        gen[target] = curGen;
        this.acc[target] = 0;
        this.lastX[target] = x;
        this.lastY[target] = y;
    }

    clear(): void {
        this.keys.fill(0);
        this.gen.fill(0);
        this.currentGen = 1;
    }
}

/**
 * Dynamic instanced vertex buffer + PIXI.Geometry for one unique weapon
 * `PIXI.BaseTexture`. All visible projectiles sharing that texture pack into
 * this batch and render in a single WebGL instanced draw call.
 */
export class ProjectileTextureBatch {
    readonly baseTexture: PIXI.BaseTexture;
    readonly sampleTexture: PIXI.Texture;
    capacity: number;
    data: Float32Array;
    bytes: Uint8Array;
    count = 0;

    /** Lazily constructed on first real WebGL render so headless tests stay GL-free. */
    instanceBuffer?: PIXI.Buffer;
    geometry?: PIXI.Geometry;
    private needsFullUpload = true;

    constructor(baseTexture: PIXI.BaseTexture, initialCapacity = INITIAL_BATCH_CAPACITY) {
        this.baseTexture = baseTexture;
        this.sampleTexture = new PIXI.Texture(baseTexture);
        this.capacity = initialCapacity;
        const buf = new ArrayBuffer(initialCapacity * PROJECTILE_INSTANCE_BYTES);
        this.data = new Float32Array(buf);
        this.bytes = new Uint8Array(buf);
    }

    reset(): void {
        this.count = 0;
    }

    push(
        x: number, y: number, cosR: number, sinR: number,
        halfW: number, halfH: number, alpha: number, additive: number,
        u0: number, v0: number, u1: number, v1: number,
    ): void {
        if (this.count >= this.capacity) {
            this.grow();
        }
        const o = this.count * PROJECTILE_INSTANCE_FLOATS;
        const d = this.data;
        d[o] = x;
        d[o + 1] = y;
        d[o + 2] = cosR;
        d[o + 3] = sinR;
        d[o + 4] = halfW;
        d[o + 5] = halfH;
        d[o + 6] = alpha;
        d[o + 7] = additive;
        d[o + 8] = u0;
        d[o + 9] = v0;
        d[o + 10] = u1;
        d[o + 11] = v1;
        this.count++;
    }

    private grow(): void {
        const nextCap = this.capacity * 2;
        const buf = new ArrayBuffer(nextCap * PROJECTILE_INSTANCE_BYTES);
        const nextData = new Float32Array(buf);
        nextData.set(this.data);
        this.capacity = nextCap;
        this.data = nextData;
        this.bytes = new Uint8Array(buf);
        if (this.instanceBuffer) {
            this.instanceBuffer.update(nextData as unknown as PIXI.IArrayBuffer);
        }
        this.needsFullUpload = true;
    }

    ensureGeometry(quadBuffer: PIXI.Buffer, indexBuffer: PIXI.Buffer): PIXI.Geometry {
        if (this.geometry) {
            return this.geometry;
        }
        this.instanceBuffer = pixiBuffer(this.data, false, false);
        const stride = PROJECTILE_INSTANCE_BYTES;
        this.geometry = new PIXI.Geometry()
            .addAttribute('aQuad', quadBuffer, 2, false, PIXI.TYPES.FLOAT)
            .addAttribute('aPosRot', this.instanceBuffer, 4, false,
                PIXI.TYPES.FLOAT, stride, 0, true)
            .addAttribute('aSizeAlphaAdd', this.instanceBuffer, 4, false,
                PIXI.TYPES.FLOAT, stride, 16, true)
            .addAttribute('aUv', this.instanceBuffer, 4, false,
                PIXI.TYPES.FLOAT, stride, 32, true)
            .addIndex(indexBuffer);
        this.needsFullUpload = true;
        return this.geometry;
    }

    upload(renderer: PIXI.Renderer): void {
        const buffer = this.instanceBuffer!;
        const glBuffer = buffer._glBuffers[renderer.CONTEXT_UID];
        if (this.needsFullUpload || !glBuffer
            || glBuffer.byteLength < buffer.data.byteLength) {
            buffer.update(this.data as unknown as PIXI.IArrayBuffer);
            this.needsFullUpload = false;
            return;
        }
        const byteCount = this.count * PROJECTILE_INSTANCE_BYTES;
        const gl = renderer.gl;
        renderer.buffer.bind(buffer);
        gl.bufferSubData(buffer.type, 0, this.bytes.subarray(0, byteCount));
        glBuffer.updateID = buffer._updateID;
    }

    destroy(): void {
        this.geometry?.destroy();
        this.geometry = undefined;
        this.instanceBuffer?.destroy();
        this.instanceBuffer = undefined;
        this.sampleTexture.destroy(false);
    }
}

/**
 * Populate `[u0, v0, u1, v1, halfW, halfH, offX, offY]` for every frame in
 * `[frameStart, frameStart + frameCount)`. Returns true if the base texture
 * has valid dimensions and UVs are populated.
 */
function populateFrameUvs(entry: WeaponVisualEntry): boolean {
    const base = entry.baseTexture;
    const bw = base.realWidth || base.width;
    const bh = base.realHeight || base.height;
    if (!(bw > 0) || !(bh > 0)) {
        return false;
    }
    const res = base.resolution || 1;
    const uvs = entry.frameUvs;
    const start = entry.frameStart;
    const count = entry.frameCount;
    const textures = entry.textures;
    for (let i = 0; i < count; i++) {
        const tex = textures[start + i]!;
        const f = tex.frame;
        const orig = tex.orig;
        const trim = tex.trim;
        const o = i * FRAME_UV_STRIDE;
        uvs[o] = (f.x * res) / bw;
        uvs[o + 1] = (f.y * res) / bh;
        uvs[o + 2] = ((f.x + f.width) * res) / bw;
        uvs[o + 3] = ((f.y + f.height) * res) / bh;
        uvs[o + 4] = f.width * 0.5;
        uvs[o + 5] = f.height * 0.5;
        if (trim) {
            uvs[o + 6] = (trim.x + trim.width * 0.5) - orig.width * 0.5;
            uvs[o + 7] = (trim.y + trim.height * 0.5) - orig.height * 0.5;
        } else {
            uvs[o + 6] = 0;
            uvs[o + 7] = 0;
        }
    }
    entry.uvsReady = true;
    return true;
}

/**
 * Instanced WebGL renderer for all packed projectiles delivered through
 * `ProjectileRenderStoreResource`. One draw call per unique weapon BaseTexture,
 * combining NORMAL and ADD blend modes in the same draw call via premultiplied
 * alpha output.
 */
export class PackedProjectileRenderer extends PIXI.Container {
    readonly batches: ProjectileTextureBatch[] = [];
    private readonly batchByBase = new Map<PIXI.BaseTexture, number>();
    private readonly weaponCache = new Map<string, WeaponVisualEntry | 'loading' | 'none'>();
    private readonly trailStates = new TrailStateTable(4096);
    private indexedWeapons: (WeaponVisualEntry | undefined)[] = [];
    private indexedWeaponIds: string[] = [];

    /** uBackground5 for the quantized fade (see background5). */
    private readonly background5 = new Float32Array(3);
    private lastStoreVersion = -1;
    private accumulatedExtrapMs = 0;
    private visibleCount = 0;

    // Lazily created WebGL resources (only when _render actually runs with a WebGL renderer).
    private quadBuffer?: PIXI.Buffer;
    private indexBuffer?: PIXI.Buffer;
    private shader?: PIXI.Shader;
    private state?: PIXI.State;

    constructor() {
        super();
        this.name = 'PackedProjectiles';
        this.visible = false;
    }

    /** Number of visible projectiles packed into GPU batches on the last frame. */
    get renderedCount(): number {
        return this.visibleCount;
    }

    /**
     * Resolves or kicks off lazy loading of a weapon's visual entry.
     * Synchronous whenever WeaponData and SpriteSheetFrames are already cached.
     */
    private resolveWeapon(
        weaponId: string,
        gameData: SimulationGameDataInterface,
        displayAssets: DisplayAssetDataInterface,
    ): WeaponVisualEntry | undefined {
        const cached = this.weaponCache.get(weaponId);
        if (cached !== undefined) {
            return cached === 'loading' || cached === 'none' ? undefined : cached;
        }
        const weaponData = gameData.data.Weapon.getCached(weaponId);
        if (!weaponData) {
            this.weaponCache.set(weaponId, 'loading');
            void gameData.data.Weapon.get(weaponId).then(loaded => {
                if (this.weaponCache.get(weaponId) === 'loading') {
                    this.weaponCache.delete(weaponId);
                    if (loaded.type !== 'ProjectileWeaponData') {
                        this.weaponCache.set(weaponId, 'none');
                    } else {
                        // Trigger sprite sheet load right away too.
                        const sheetId = loaded.animation.images.baseImage?.id;
                        if (sheetId) {
                            void displayAssets.data.SpriteSheetFrames.get(sheetId)
                                .catch(() => { /* ignored */ });
                        }
                    }
                }
            }, () => {
                this.weaponCache.set(weaponId, 'none');
            });
            return undefined;
        }
        if (weaponData.type !== 'ProjectileWeaponData') {
            this.weaponCache.set(weaponId, 'none');
            return undefined;
        }
        const baseImage = weaponData.animation.images.baseImage;
        if (!baseImage) {
            this.weaponCache.set(weaponId, 'none');
            return undefined;
        }
        const sheetId = baseImage.id;
        const framesData = displayAssets.data.SpriteSheetFrames.gotten?.[sheetId];
        if (!framesData) {
            this.weaponCache.set(weaponId, 'loading');
            void displayAssets.data.SpriteSheetFrames.get(sheetId).then(() => {
                if (this.weaponCache.get(weaponId) === 'loading') {
                    this.weaponCache.delete(weaponId);
                }
            }, () => {
                this.weaponCache.set(weaponId, 'none');
            });
            return undefined;
        }
        const entry = this.buildWeaponEntry(weaponData, framesData);
        this.weaponCache.set(weaponId, entry ?? 'none');
        return entry;
    }

    /** The {@link ModelLibrary.version} the weapon entries were built at. */
    private modelVersion?: number;

    /** Forgets how every weapon looks when the 3D models have changed (one
     * has loaded, or they were switched on or off). */
    private checkModels() {
        const version = sharedModelLibrary()?.version;
        if (version === this.modelVersion) {
            return;
        }
        this.modelVersion = version;
        for (const batch of this.batches) {
            batch.destroy();
        }
        this.batches.length = 0;
        this.batchByBase.clear();
        this.weaponCache.clear();
        this.indexedWeapons = [];
        this.indexedWeaponIds = [];
    }

    /** The pictures of the 3D model that draws a weapon's shots, if any. */
    private modelFrames(weaponData: ProjectileWeaponData, sheetFrames: number) {
        const models = sharedModelLibrary();
        const image = weaponData.animation.images.baseImage;
        const model = models?.forSheet(image?.id);
        return model && models!.shotFrames(model,
            weaponData.spinFrameInterval > 0,
            Math.min(sheetFrames, image!.frames.normal.length));
    }

    private buildWeaponEntry(
        weaponData: ProjectileWeaponData,
        framesData: SpriteSheetFramesData,
    ): WeaponVisualEntry | undefined {
        const modelFrames = this.modelFrames(weaponData,
            Object.keys(framesData.frames).length);
        const textures = modelFrames ?? texturesFromFrames(framesData.frames);
        if (textures.length === 0) {
            return undefined;
        }
        const baseImage = weaponData.animation.images.baseImage!;
        const normal = modelFrames
            ? { start: 0, length: modelFrames.length }
            : baseImage.frames.normal;
        const frameStart = Math.max(0, Math.min(textures.length - 1, normal.start));
        const frameCount = Math.max(1, Math.min(normal.length, textures.length - frameStart));
        const baseTexture = textures[frameStart]!.baseTexture;

        let batchIndex = this.batchByBase.get(baseTexture);
        if (batchIndex === undefined) {
            batchIndex = this.batches.length;
            this.batches.push(new ProjectileTextureBatch(baseTexture));
            this.batchByBase.set(baseTexture, batchIndex);
        }

        let maxDim = 0;
        for (let i = 0; i < frameCount; i++) {
            const t = textures[frameStart + i]!;
            if (t.width > maxDim) maxDim = t.width;
            if (t.height > maxDim) maxDim = t.height;
        }

        const trail = weaponData.trailParticles;
        const hasTrail = trail.count > 0;
        const trailBurst = hasTrail ? weaponBurst(trail) : null;
        const entry: WeaponVisualEntry = {
            baseTexture,
            textures,
            frameStart,
            frameCount,
            frameUvs: new Float32Array(frameCount * FRAME_UV_STRIDE),
            uvsReady: false,
            maxRadius: maxDim * 0.75 + VIEWPORT_CULL_PADDING_PX,
            additive: !modelFrames
                && baseImage.blendMode === PIXI.BLEND_MODES.ADD ? 1 : 0,
            falloff: weaponData.falloff,
            shotDuration: weaponData.shotDuration,
            // A model's clip has more steps than the sheet, in the same time.
            spinFrameInterval: weaponData.spinFrameInterval * (modelFrames
                ? Math.min(Object.keys(framesData.frames).length,
                    baseImage.frames.normal.length) / modelFrames.length : 1),
            trailBurst,
            trailRate: hasTrail ? trail.count * TRAIL_EMIT_HZ : 0,
            trailMeanLifeS: trailBurst ? meanParticleLife(trailBurst) : 0,
            batchIndex,
        };
        if (baseTexture.valid) {
            populateFrameUvs(entry);
        }
        return entry;
    }

    /**
     * Runs the single tight 120 Hz numeric pass over all `store.count` packed
     * projectiles: extrapolates, frustum-culls, fades, spins, emits trails for
     * visible shots only, and packs visible instances into per-BaseTexture GPU
     * batches. Zero heap allocations on the hot path.
     */
    updateFromStore(
        store: ProjectileRenderStore,
        gameData: SimulationGameDataInterface,
        displayAssets: DisplayAssetDataInterface,
        cameraFocus: { x: number, y: number },
        screenW: number,
        screenH: number,
        simTimeMs: number,
        deltaMs: number,
        deltaS: number,
        extrapEnabled: boolean,
        maxDeltaMs: number,
        effMurk: number,
        murkCentreX: number,
        murkCentreY: number,
        particles: GpuParticleSystem | undefined,
        playerTopSpeed = 0,
        smoothFades = true,
        background = 0,
        syncedLeadMs = 0,
    ): void {
        this.checkModels();
        const batches = this.batches;
        for (let i = 0; i < batches.length; i++) {
            batches[i]!.reset();
        }
        this.visibleCount = 0;

        const count = store.count;
        if (count <= 0) {
            this.visible = false;
            this.lastStoreVersion = store.version;
            this.accumulatedExtrapMs = 0;
            return;
        }

        // How far past store.simTimeMs to draw the shots this frame.
        // A fresh packet is drawn as far past its snapshot as the ships
        // synced by the same frame are (MovementTimeLimit.syncedLeadMs,
        // the display clock's lead over the snapshot): drawn AT the
        // snapshot instead, every shot jumped back by that lead on each
        // packet frame while the ships (and the camera) did not, and as
        // snapshots land unevenly against the display's frames (none on
        // one frame, two on the next) the lead changes frame to frame.
        // That was the shot stutter on a 60 Hz display (2026-12-12).
        if (store.version !== this.lastStoreVersion) {
            this.lastStoreVersion = store.version;
            const synced = extrapEnabled && syncedLeadMs > 0
                ? (syncedLeadMs < maxDeltaMs ? syncedLeadMs : maxDeltaMs) : 0;
            const simLead = simTimeMs > store.simTimeMs ? simTimeMs - store.simTimeMs : 0;
            const lead = synced > simLead ? synced : simLead;
            this.accumulatedExtrapMs = lead < MAX_EXTRAP_MS ? lead : MAX_EXTRAP_MS;
        } else if (extrapEnabled && deltaMs > 0) {
            const clampedStep = deltaMs < maxDeltaMs ? deltaMs : maxDeltaMs;
            const next = this.accumulatedExtrapMs + clampedStep;
            this.accumulatedExtrapMs = next < MAX_EXTRAP_MS ? next : MAX_EXTRAP_MS;
        }
        if (simTimeMs > store.simTimeMs + this.accumulatedExtrapMs) {
            const simLead = simTimeMs - store.simTimeMs;
            this.accumulatedExtrapMs = simLead < MAX_EXTRAP_MS ? simLead : MAX_EXTRAP_MS;
        }
        const extrapMs = this.accumulatedExtrapMs > 0 ? this.accumulatedExtrapMs : 0;
        const extrapSec = extrapMs * 0.001;
        store.drawnExtrapMs = extrapMs;

        // Refresh indexed weapon table for O(1) array lookup inside the loop.
        const weaponIds = store.weaponIds;
        const weaponCount = weaponIds.length;
        if (this.indexedWeaponIds !== weaponIds || this.indexedWeapons.length < weaponCount) {
            this.indexedWeaponIds = weaponIds;
            this.indexedWeapons.length = weaponCount;
            for (let i = 0; i < weaponCount; i++) {
                this.indexedWeapons[i] = this.resolveWeapon(
                    weaponIds[i]!, gameData, displayAssets);
            }
        } else {
            // Re-check any weapon slot that was still loading on an earlier frame.
            for (let i = 0; i < weaponCount; i++) {
                const existing = this.indexedWeapons[i];
                if (!existing) {
                    const resolved = this.resolveWeapon(
                        weaponIds[i]!, gameData, displayAssets);
                    if (resolved) {
                        this.indexedWeapons[i] = resolved;
                    }
                } else if (!existing.uvsReady && existing.baseTexture.valid) {
                    populateFrameUvs(existing);
                }
            }
        }

        const camX = cameraFocus.x;
        const camY = cameraFocus.y;
        const halfW = screenW * 0.5;
        const halfH = screenH * 0.5;
        const data = store.data;
        const indexedWeapons = this.indexedWeapons;
        const hasMurk = effMurk > 0;
        const murkInvDenom = hasMurk ? effMurk / (MURK_DISTANCE_UNIT_SQ * FADE_LEVELS) : 0;
        // Smooth fades off: murk takes the original's 32 steps, as
        // applyGraphicFade gives a shot drawn as an entity; a shot faded
        // out entirely is hidden when it would be drawn in the background
        // colour anyway.
        const hideFadedOut = !smoothFades
            && fadedOutColor(background) === screenColor(background);
        if (!smoothFades) {
            background5(background, this.background5);
        }

        this.trailStates.beginFrame();
        let visibleCount = 0;

        for (let i = 0; i < count; i++) {
            const o = i * PACKED_PROJECTILE_STRIDE;
            const weaponIdx = data[o + 6] | 0;
            const entry = indexedWeapons[weaponIdx];
            if (!entry || !entry.uvsReady) {
                continue;
            }

            // 1. Extrapolate position & wrap relative to camera.
            const worldX = data[o] + data[o + 2] * extrapSec;
            const worldY = data[o + 1] + data[o + 3] * extrapSec;
            const dx = wrapNearestDelta(worldX - camX);
            const dy = wrapNearestDelta(worldY - camY);

            // 2. Trail: emitted near the view only, but padded by the
            // player's top speed x the trail's mean particle life
            // (trailEmitPad) so a missile flying into view arrives with
            // the trail it laid just before. Independent of the sprite's
            // fade and murk, as for a shot drawn as an entity.
            if (particles && entry.trailBurst !== null) {
                const reach = VIEWPORT_CULL_PADDING_PX
                    + trailEmitPad(playerTopSpeed, entry.trailMeanLifeS);
                if (dx >= -halfW - reach && dx <= halfW + reach
                    && dy >= -halfH - reach && dy <= halfH + reach) {
                    this.trailStates.stepAndEmit(
                        data[o + 7] | 0, worldX, worldY,
                        entry.trailRate, deltaS, entry.trailBurst, particles,
                    );
                }
            }

            // 3. Immediate frustum cull of the sprite.
            const cullX = halfW + entry.maxRadius;
            const cullY = halfH + entry.maxRadius;
            if (dx < -cullX || dx > cullX || dy < -cullY || dy > cullY) {
                continue;
            }

            // 3. Visible projectile: compute fade + murk alpha.
            const elapsedMs = data[o + 5] + extrapMs;
            let alpha = entry.falloff > 0
                ? projectileFadeAlpha(entry.falloff, entry.shotDuration, elapsedMs)
                : 1;
            let mode = entry.additive;
            if (hasMurk && alpha > 0) {
                const mdx = wrapNearestDelta(worldX - murkCentreX);
                const mdy = wrapNearestDelta(worldY - murkCentreY);
                const mAlpha = 1 - (mdx * mdx + mdy * mdy) * murkInvDenom;
                if (smoothFades) {
                    if (mAlpha <= 0) {
                        continue;
                    }
                    if (mAlpha < 1) {
                        alpha *= mAlpha;
                    }
                } else {
                    const level = fadeLevel(mAlpha);
                    if (level < FADE_LEVELS) {
                        if (level <= 0 && hideFadedOut) {
                            continue;
                        }
                        mode = QUANTIZED_MODE_BASE + level;
                    }
                }
            }
            if (alpha <= 0.001) {
                continue;
            }

            // 4. Frame index + residual rotation (spin vs directional heading).
            const fc = entry.frameCount;
            let frameIdx: number;
            let cosR = 1;
            let sinR = 0;
            if (entry.spinFrameInterval > 0) {
                const raw = Math.floor(elapsedMs / (entry.spinFrameInterval * SPIN_FRAME_MS));
                frameIdx = ((raw % fc) + fc) % fc;
            } else {
                const rawAngle = data[o + 4];
                const wrappedAngle = ((rawAngle % TWO_PI) + TWO_PI) % TWO_PI;
                const raw = Math.round((wrappedAngle / TWO_PI) * fc);
                frameIdx = ((raw % fc) + fc) % fc;
                const residual = wrappedAngle - (frameIdx * TWO_PI) / fc;
                if (residual !== 0) {
                    cosR = Math.cos(residual);
                    sinR = Math.sin(residual);
                }
            }

            // 6. Pack instance directly into the texture's GPU batch.
            const uo = frameIdx * FRAME_UV_STRIDE;
            const uvs = entry.frameUvs;
            const offX = uvs[uo + 6];
            const offY = uvs[uo + 7];
            const drawX = camX + dx + (offX * cosR - offY * sinR);
            const drawY = camY + dy + (offX * sinR + offY * cosR);

            batches[entry.batchIndex]!.push(
                drawX, drawY, cosR, sinR,
                uvs[uo + 4], uvs[uo + 5], alpha, mode,
                uvs[uo], uvs[uo + 1], uvs[uo + 2], uvs[uo + 3],
            );
            visibleCount++;
        }

        this.visibleCount = visibleCount;
        this.visible = visibleCount > 0;
    }

    /**
     * Compiles and links the projectile shader now, while the display world
     * is built (see warmUpShader): lazily, its first link stalled the frame
     * the first packed shot was drawn by up to ~120 ms.
     */
    warmUp(renderer: unknown) {
        if (!(renderer as Partial<PIXI.Renderer> | undefined)?.gl
            || !this.ensureGlResources()) {
            return;
        }
        warmUpShader(renderer, this.shader!);
    }

    private ensureGlResources(): boolean {
        if (this.shader && this.quadBuffer && this.indexBuffer && this.state) {
            return true;
        }
        try {
            this.quadBuffer = pixiBuffer(
                new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), true, false);
            this.indexBuffer = pixiBuffer(
                new Uint16Array([0, 1, 2, 0, 2, 3]), true, true);
            this.shader = PIXI.Shader.from(VERTEX_SRC, FRAGMENT_SRC, {
                uSampler: PIXI.Texture.WHITE,
                uBackground5: this.background5,
            });
            this.state = PIXI.State.for2d();
            this.state.blendMode = PIXI.BLEND_MODES.NORMAL;
            this.state.depthTest = false;
            return true;
        } catch {
            // Headless / non-WebGL environment: gracefully skip GPU rendering.
            return false;
        }
    }

    protected override _render(renderer: PIXI.Renderer): void {
        if (this.visibleCount <= 0 || !renderer.gl) {
            return;
        }
        if (!this.ensureGlResources()) {
            return;
        }
        const shader = this.shader!;
        const quadBuffer = this.quadBuffer!;
        const indexBuffer = this.indexBuffer!;
        const batches = this.batches;

        renderer.batch.flush();
        shader.uniforms.translationMatrix =
            this.transform.worldTransform.toArray(true);
        renderer.state.set(this.state!);

        for (let i = 0; i < batches.length; i++) {
            const batch = batches[i]!;
            if (batch.count <= 0 || !batch.baseTexture.valid) {
                continue;
            }
            const geometry = batch.ensureGeometry(quadBuffer, indexBuffer);
            batch.upload(renderer);
            shader.uniforms.uSampler = batch.sampleTexture;
            renderer.shader.bind(shader);
            renderer.geometry.bind(geometry, shader);
            renderer.geometry.draw(PIXI.DRAW_MODES.TRIANGLES, 6, 0, batch.count);
        }
    }

    protected override _calculateBounds(): void { }

    override destroy(options?: boolean | PIXI.IDestroyOptions): void {
        for (const batch of this.batches) {
            batch.destroy();
        }
        this.batches.length = 0;
        this.batchByBase.clear();
        this.weaponCache.clear();
        this.trailStates.clear();
        this.quadBuffer?.destroy();
        this.indexBuffer?.destroy();
        this.shader?.destroy();
        super.destroy(options);
    }
}

export const PackedProjectileRendererResource =
    new Resource<PackedProjectileRenderer>('PackedProjectileRenderer');

export const PackedProjectileRenderSystem = new System({
    name: 'PackedProjectileRenderSystem',
    args: [
        PackedProjectileRendererResource,
        Optional(ProjectileRenderStoreResource),
        SimulationGameDataResource,
        DisplayAssetDataResource,
        CameraFocus,
        Optional(WorldScreenSize),
        SimulationTimeResource,
        TimeResource,
        Optional(MovementTimeLimitResource),
        Optional(MurkResource),
        Optional(MurkCentreResource),
        Optional(ParticleSystemResource),
        Optional(PlayerTopSpeedResource),
        Optional(SystemBackgroundColorResource),
        SingletonComponent,
    ] as const,
    step(
        renderer,
        store,
        gameData,
        displayAssets,
        cameraFocus,
        worldScreenSize,
        simTime,
        time,
        moveLimit,
        murk,
        murkCentre,
        particles,
        topSpeed,
        background,
    ) {
        if (!store || store.count === 0) {
            if (renderer.visible) {
                renderer.visible = false;
                for (let i = 0; i < renderer.batches.length; i++) {
                    renderer.batches[i]!.reset();
                }
            }
            return;
        }
        const effMurk = murk ? effectiveMurk(murk) : 0;
        const murkCentreX = murkCentre?.position?.x ?? cameraFocus.x;
        const murkCentreY = murkCentre?.position?.y ?? cameraFocus.y;
        renderer.updateFromStore(
            store,
            gameData,
            displayAssets,
            cameraFocus,
            worldScreenSize?.x ?? FALLBACK_VIEWPORT_W,
            worldScreenSize?.y ?? FALLBACK_VIEWPORT_H,
            simTime.time,
            time.delta_ms,
            time.delta_s,
            moveLimit?.enabled !== false,
            moveLimit?.maxDeltaMs ?? 100,
            effMurk,
            murkCentreX,
            murkCentreY,
            particles,
            topSpeed?.speed ?? 0,
            enhancementEnabled('enhSmoothFades'),
            background ?? 0,
            moveLimit?.syncedLeadMs ?? 0,
        );
    },
    after: [MovementSystem, TimeSystem, ParticleTimeSystem,
        PlayerTopSpeedSystem],
    // It sets ProjectileRenderStore.drawnExtrapMs, which a beam aimed at a
    // packed shot (point defense at a missile) must draw to this frame.
    // The edge lives here, not as BeamDisplaySystem's `after`, because
    // beam_display_plugin is imported (via planet_corners_plugin) by
    // modules this one imports.
    before: [BeamDisplaySystem],
});

export const PackedProjectilePlugin: Plugin = {
    name: 'PackedProjectilePlugin',
    build(world) {
        const space = world.resources.get(Space);
        if (!space) {
            throw new Error('Expected world to have Space resource');
        }
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource, defaultSimulationTime());
        }
        const renderer = new PackedProjectileRenderer();
        renderer.warmUp(world.resources.get(PixiAppResource)?.renderer);
        renderer.zIndex = ZIndex.PROJECTILE;
        layerForZIndex(space, ZIndex.PROJECTILE).addChild(renderer);
        world.resources.set(PackedProjectileRendererResource, renderer);
        world.addSystem(PackedProjectileRenderSystem);
    },
    remove(world) {
        world.removeSystem(PackedProjectileRenderSystem);
        const renderer = world.resources.get(PackedProjectileRendererResource);
        if (renderer) {
            renderer.parent?.removeChild(renderer);
            renderer.destroy();
        }
        world.resources.delete(PackedProjectileRendererResource);
    },
};
