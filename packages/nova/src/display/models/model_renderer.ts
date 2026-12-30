/**
 * Draws 3D models into textures, with three.js, in PIXI's own WebGL
 * context. Bundled on its own (esbuild.config.js) and imported by
 * model_library.ts only when there is a model to draw, so a player without
 * a model never downloads three.js. Knows nothing of PIXI.
 *
 * Axes. A model is glTF's: +Y up, its nose +X and its starboard side +Z.
 * The scene is the plane of flight: +X is
 * screen right, -Z is screen up and +Y points out of the plane, with a
 * camera looking down from the bottom of the screen at the model's
 * `elevation`. It stands a few hull lengths away, so the near end of a ship
 * is drawn larger than the far one: Nova's own sprites were rendered so.
 *
 * The lights stay put while the ship turns, as in the sprites, and the hull
 * throws its own shadow on itself.
 *
 * A model's hull and each of its glows (engines, running lights, weapon) are
 * separate pictures of the same pose, for the display to add up.
 */
import {
    BufferAttribute, Color, DirectionalLight,
    Group, HalfFloatType, InterleavedBufferAttribute, LinearFilter,
    Material, MathUtils, Mesh, NoBlending, NoToneMapping,
    Object3D, OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry,
    PMREMGenerator, Quaternion, Scene, ShaderMaterial, Texture, UnsignedByteType, Vector2, Vector3,
    WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { ModelData } from 'novadatainterface/model_data';
import type { ModelLayer } from 'novadatainterface/model_tags';
import type { ModelPose } from './model_pose.js';
import { FixedParts, ModelClips, ModelLayers } from './model_rig.js';

/** Each drawn pixel is averaged from this many samples a side, on top of
 * the multisampling. */
const SUPERSAMPLE = 2;
const MULTISAMPLES = 4;
/** Phases of an animated model measured to find how far it reaches. */
const REACH_PHASES = 8;

export interface LoadedModel {
    readonly data: ModelData;
    readonly root: Object3D;
    /** How far from the middle of its picture it is drawn at most, in its own
     * units: what is nearer the camera is drawn larger. */
    readonly reach: number;
    /** How far it reaches from its centre, glows and all. */
    readonly bounds: number;
    /** How far the hull alone does. */
    readonly hullBounds: number;
    /** From the camera to its centre. */
    readonly distance: number;
    readonly heading: Object3D;
    readonly bank: Object3D;
    readonly clips: ModelClips;
    readonly fixed: FixedParts;
    readonly layers: ModelLayers;
}

/** The light on every model (docs/model_assets.md 1.9): the modelling
 * project's fit to the original sprites. */
const KEY_LIGHT = 4.55;
const FILL_LIGHT = 0.22;
const SURROUNDINGS = 0.108;
/** Where they shine from. */
const KEY_DIRECTION = new Vector3(-0.57, 0.6, -0.55).normalize();
const FILL_DIRECTION = new Vector3(1, 0.6, 0.8);
/** Texels a side of the shadow the hull throws on itself: finer than any
 * picture of it in the game. */
const SHADOW_SIZE = 1024;
/** From the camera to a model that does not say, in lengths of its hull's
 * reach: what suits most of the original sprites best. */
const CAMERA_DISTANCE = 4;

/** One picture to draw. */
export interface ModelJob {
    readonly pose: ModelPose;
    /** A glow alone, to be added over the hull; else the hull with its
     * glows out. */
    readonly layer?: ModelLayer;
    /** Glows to leave on in the hull. */
    readonly lit?: ReadonlySet<ModelLayer>;
    readonly target: ModelTarget;
}

/** A square of a texture to draw into, in texels. */
export interface ModelTarget {
    readonly texture: WebGLTexture;
    readonly x: number;
    readonly y: number;
    readonly size: number;
}

/** How a ship pointing up the screen is turned. */
const UPRIGHT = new Quaternion().setFromAxisAngle(
    new Vector3(0, 1, 0), Math.PI / 2);

export class ModelRenderer {
    private readonly three: WebGLRenderer;
    private readonly loader: GLTFLoader;
    private readonly scene = new Scene();
    private readonly camera = new PerspectiveCamera(50, 1);
    private readonly keyLight = new DirectionalLight(0xfffcf9, KEY_LIGHT);
    private readonly fillLight = new DirectionalLight(0xe6eeff, FILL_LIGHT);
    private readonly hdrTargets = new Map<number, WebGLRenderTarget>();
    private readonly ldrTargets = new Map<number, WebGLRenderTarget>();
    private readonly outputScene = new Scene();
    private readonly outputCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    private readonly output = new ShaderMaterial({
        uniforms: {
            source: { value: null as Texture | null },
            sourceScale: { value: new Vector2(1, 1) },
            glow: { value: false },
        },
        vertexShader: OUTPUT_VERTEX,
        fragmentShader: OUTPUT_FRAGMENT,
        blending: NoBlending,
        depthTest: false,
        depthWrite: false,
    });
    private lit = false;

    /**
     * @param restore puts the host's own idea of the GL state right after
     * three.js has changed it (PIXI's renderer.reset()).
     */
    constructor(private readonly gl: WebGL2RenderingContext,
        canvas: HTMLCanvasElement, private readonly restore: () => void) {
        // three.js uploads textures of its own as it is constructed.
        this.resetPixelStore();
        this.three = new WebGLRenderer({ canvas, context: gl });
        this.three.toneMapping = NoToneMapping;
        this.three.autoClear = true;
        this.three.setClearColor(new Color(0, 0, 0), 0);
        this.loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
        this.fillLight.position.copy(FILL_DIRECTION);
        this.keyLight.castShadow = true;
        this.keyLight.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
        this.keyLight.shadow.bias = -0.00007;
        this.three.shadowMap.enabled = true;
        this.three.shadowMap.type = PCFShadowMap;
        // Drawn for the hull's pictures only: see show().
        this.three.shadowMap.autoUpdate = false;
        this.scene.add(this.keyLight, this.fillLight);
        this.outputScene.add(new Mesh(new PlaneGeometry(2, 2), this.output));
        this.release();
    }

    async load(bytes: ArrayBuffer, data: ModelData): Promise<LoadedModel> {
        const gltf = await this.loader.parseAsync(bytes, '');
        const heading = new Group();
        const bank = new Group();
        const centred = new Group();
        heading.rotation.order = 'YXZ';
        centred.position.set(-data.center[0], -data.center[1], -data.center[2]);
        heading.add(bank);
        bank.add(centred);
        centred.add(gltf.scene);

        const clips = new ModelClips(gltf.scene, gltf.animations);
        const fixed = new FixedParts(gltf.scene, clips);
        const layers = new ModelLayers(gltf.scene);

        for (const object of meshesOf(gltf.scene)) {
            object.receiveShadow = true;
            // Glass and gas do not throw one.
            object.castShadow = !materialsOf(object).some(m => m.transparent);
        }

        layers.show(undefined);
        let bounds = 0, hullBounds = 0;
        // A fixed part reaches as far as the ship lets it at any heading.
        const headings = fixed.any ? REACH_PHASES : 1;
        for (const clip of clips.names.length ? clips.names : [undefined]) {
            for (let i = 0; i <= (clip ? REACH_PHASES : 0); i++) {
                for (let turn = 0; turn < headings; turn++) {
                    clips.pose(clip, i / REACH_PHASES);
                    heading.rotation.y = turn / headings * 2 * Math.PI;
                    fixed.hold(heading, UPRIGHT);
                    bounds = Math.max(bounds, reachOf(heading));
                    hullBounds = Math.max(hullBounds, reachOf(heading, true));
                }
            }
        }
        if (!(hullBounds > 0)) {
            throw new Error('the file has no geometry');
        }
        const distance = data.distance ?? CAMERA_DISTANCE * hullBounds;
        const model: LoadedModel = {
            data, root: heading, heading, bank, bounds, hullBounds, distance,
            // The outline of a ball that size. A camera all but inside it
            // would see it fill the sky.
            reach: bounds / Math.sqrt(1 - Math.min(0.9, bounds / distance) ** 2),
            clips, fixed, layers,
        };
        await this.warmUp(model);
        return model;
    }

    /**
     * Draws `model` in each pose into its square of a texture. The squares
     * are written top row first, as PIXI lays a texture out, with
     * premultiplied alpha.
     */
    draw(model: LoadedModel, pixelsPerUnit: number,
        jobs: Iterable<ModelJob>) {
        const { gl, three } = this;
        this.acquire();
        try {
            this.aim(model);
            for (const { pose, layer, lit, target } of jobs) {
                this.pose(model, pose);
                this.show(model, layer, lit);
                const { size } = target;
                const half = size / (2 * pixelsPerUnit);
                this.camera.fov = MathUtils.radToDeg(
                    2 * Math.atan(half / model.distance));
                this.camera.updateProjectionMatrix();

                const samples = size * SUPERSAMPLE;
                const hdr = this.hdrTarget(samples);
                hdr.viewport.set(0, 0, samples, samples);
                three.setRenderTarget(hdr);
                three.render(this.scene, this.camera);

                const ldr = this.ldrTarget(size);
                ldr.viewport.set(0, 0, size, size);
                this.output.uniforms.source.value = hdr.texture;
                this.output.uniforms.sourceScale.value
                    .setScalar(samples / hdr.width);
                three.setRenderTarget(ldr);
                three.render(this.outputScene, this.outputCamera);

                // `ldr` is still the bound framebuffer.
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, target.texture);
                gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, target.x, target.y,
                    0, 0, size, size);
                three.state.unbindTexture();
            }
        } finally {
            this.show(model, undefined);
            model.root.removeFromParent();
            this.release();
        }
    }

    /** Lights the hull, or puts the lights out and one glow on. */
    private show(model: LoadedModel, layer: ModelLayer | undefined,
        lit?: ReadonlySet<ModelLayer>) {
        model.layers.show(layer, lit);
        // Put out, not removed: that would compile every shader again.
        const light = layer ? 0 : model.data.exposure;
        this.keyLight.intensity = light * KEY_LIGHT;
        this.fillLight.intensity = light * FILL_LIGHT;
        this.scene.environmentIntensity = light * SURROUNDINGS;
        this.three.shadowMap.needsUpdate = !layer;
        this.output.uniforms.glow.value = layer !== undefined;
    }

    /** Compiles the model's shaders and uploads its textures now, so its
     * first drawn frame does not stall on them. */
    private async warmUp(model: LoadedModel) {
        let compiled: Promise<unknown>;
        this.acquire();
        try {
            this.aim(model);
            this.pose(model, { heading: 0, bank: 0, phase: 0 });
            this.show(model, undefined);
            for (const material of new Set(meshesOf(model.root).flatMap(materialsOf))) {
                for (const value of Object.values(material)) {
                    if (value instanceof Texture) {
                        this.three.initTexture(value);
                    }
                }
            }
            this.three.setRenderTarget(this.hdrTarget(64));
            compiled = this.three.compileAsync(this.scene, this.camera);
        } finally {
            model.root.removeFromParent();
            this.release();
        }
        await compiled;
    }

    private aim(model: LoadedModel) {
        if (!this.lit) {
            const generator = new PMREMGenerator(this.three);
            this.scene.environment =
                generator.fromScene(new RoomEnvironment(), 0.04).texture;
            generator.dispose();
            this.lit = true;
        }
        this.scene.add(model.root);
        const elevation = MathUtils.degToRad(model.data.elevation);
        const { distance, bounds, hullBounds } = model;
        this.camera.near = Math.max(distance * 0.05, distance - bounds * 1.01);
        this.camera.far = distance + bounds * 1.01;
        this.camera.position.set(0, distance * Math.sin(elevation),
            distance * Math.cos(elevation));
        // Not +Y: straight down (90) leaves no other way to say which way
        // is up on the screen.
        this.camera.up.set(0, Math.cos(elevation), -Math.sin(elevation));
        this.camera.lookAt(0, 0, 0);

        this.keyLight.position.copy(KEY_DIRECTION).multiplyScalar(3 * hullBounds);
        const { shadow } = this.keyLight;
        shadow.normalBias = 2 * hullBounds / SHADOW_SIZE;
        shadow.camera.left = shadow.camera.bottom = -hullBounds;
        shadow.camera.right = shadow.camera.top = hullBounds;
        shadow.camera.near = 1.9 * hullBounds;
        shadow.camera.far = 4.1 * hullBounds;
        shadow.camera.updateProjectionMatrix();
    }

    private pose(model: LoadedModel, { heading, bank, phase, clip }: ModelPose) {
        model.heading.rotation.y = Math.PI / 2 - heading;
        model.bank.rotation.x = MathUtils.degToRad(bank * model.data.bank);
        model.clips.pose(clip ?? model.clips.names[0], phase);
        model.fixed.hold(model.heading, UPRIGHT);
    }

    /** The render target `size` fits in: one per power of two. */
    private hdrTarget(size: number) {
        return this.target(this.hdrTargets, size, {
            type: HalfFloatType, samples: MULTISAMPLES, depthBuffer: true,
        });
    }

    private ldrTarget(size: number) {
        return this.target(this.ldrTargets, size, {
            type: UnsignedByteType, depthBuffer: false,
        });
    }

    private target(targets: Map<number, WebGLRenderTarget>, size: number,
        options: ConstructorParameters<typeof WebGLRenderTarget>[2]) {
        const side = MathUtils.ceilPowerOfTwo(Math.max(64, size));
        let target = targets.get(side);
        if (!target) {
            target = new WebGLRenderTarget(side, side, {
                minFilter: LinearFilter, magFilter: LinearFilter,
                generateMipmaps: false, ...options,
            });
            targets.set(side, target);
        }
        return target;
    }

    /** Takes the context over: PIXI has changed it behind three's back. */
    private acquire() {
        this.three.resetState();
        this.resetPixelStore();
    }

    /** Hands the context back the way PIXI expects to find it. */
    private release() {
        this.three.setRenderTarget(null);
        this.three.resetState();
        this.resetPixelStore();
        this.restore();
    }

    /** Puts the texture-upload flags at WebGL's defaults: neither PIXI nor
     * three.js expects to meet the other's. */
    private resetPixelStore() {
        const { gl } = this;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
            gl.BROWSER_DEFAULT_WEBGL);
    }
}

/** How model_library.ts makes one: the bundle's entry point. */
export function createModelRenderer(gl: WebGL2RenderingContext,
    canvas: HTMLCanvasElement, restore: () => void): ModelRenderer {
    return new ModelRenderer(gl, canvas, restore);
}

function meshesOf(root: Object3D): Mesh[] {
    const meshes: Mesh[] = [];
    root.traverse(object => {
        if (object instanceof Mesh) {
            meshes.push(object);
        }
    });
    return meshes;
}

function materialsOf({ material }: Mesh): Material[] {
    return Array.isArray(material) ? material : [material];
}

/** The distance from `root`'s origin to its farthest vertex: of all of it, or
 * of what shows just now. */
function reachOf(root: Object3D, shownOnly = false): number {
    root.updateMatrixWorld(true);
    let squared = 0;
    const point = new Vector3();
    const measure = (object: Object3D) => {
        if (!(object instanceof Mesh)) {
            return;
        }
        const positions = object.geometry.getAttribute('position') as
            BufferAttribute | InterleavedBufferAttribute;
        for (let i = 0; i < positions.count; i++) {
            point.fromBufferAttribute(positions, i)
                .applyMatrix4(object.matrixWorld);
            squared = Math.max(squared, point.lengthSq());
        }
    };
    if (shownOnly) {
        root.traverseVisible(measure);
    } else {
        root.traverse(measure);
    }
    return Math.sqrt(squared);
}

const OUTPUT_VERTEX = `
varying vec2 vUv;
void main() {
    // Upside down: PIXI's textures start at their top row.
    vUv = vec2(uv.x, 1.0 - uv.y);
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Averages the samples (the linear filter, at the corner four texels
 * share), then takes the light to the screen: a filmic shoulder (Narkowicz's
 * ACES fit) and the sRGB curve, on the colour without its coverage; and
 * for a hull the common contrast curve.
 */
const OUTPUT_FRAGMENT = `
uniform sampler2D source;
uniform vec2 sourceScale;
uniform bool glow;
varying vec2 vUv;
void main() {
    vec4 light = texture2D(source, vUv * sourceScale);
    float alpha = clamp(light.a, 0.0, 1.0);
    if (alpha <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }
    vec3 c = max(light.rgb / alpha, 0.0) * 0.6;
    c = clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
    c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
        step(0.0031308, c));
    if (!glow) {
        // The sprites' hard contrast: darker shade, brighter highlights.
        float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = min(c * (0.73 + 0.52 * smoothstep(0.37, 0.76, y)), 1.0);
    }
    c *= alpha;
    // A glow is added to what is behind it, and covers none of it.
    gl_FragColor = vec4(c, glow ? max(c.r, max(c.g, c.b)) : alpha);
}
`;
