/**
 * The rules a 3D model file keeps (docs/model_assets.md): what its `nova_`
 * tags mean and what is wrong with a file that breaks them.
 *
 * Works on the JSON half of a binary glTF, so that the import tool, the
 * parser and the page can all ask the same questions.
 */

/** What of a ship glows by itself, each with its own brightness. */
export const MODEL_LAYERS = ["thrust", "lights", "weapon"] as const;
export type ModelLayer = typeof MODEL_LAYERS[number];

/** What the frames of the model's sprite sheet are. */
export const MODEL_FRAMES = ["headings", "loop", "gate", "static"] as const;
export type ModelFrames = typeof MODEL_FRAMES[number];

export const MODEL_CLIPS = ["loop", "fold", "open"] as const;
export type ModelClip = typeof MODEL_CLIPS[number];

export const MODEL_MOUNTS = ["gun", "turret", "guided", "beam"] as const;
export type ModelMountKind = typeof MODEL_MOUNTS[number];

/** A file above any of these is refused. A first guess (1.10). */
export const MODEL_LIMITS = {
    triangles: 200_000,
    materials: 48,
    textureSide: 2048,
    bytes: 8 * 1024 * 1024,
};

/** The least and the most a hull's light may be multiplied by. */
export const MODEL_EXPOSURE = [0.25, 4] as const;

/** Shots each kind of mount has (a shän's exit points). */
const MOUNTS_PER_KIND = 4;

/** Extensions drawn as they should be. */
const DRAWN_EXTENSIONS = new Set([
    "KHR_materials_emissive_strength", "KHR_materials_unlit",
    "KHR_materials_specular", "KHR_materials_ior",
    "KHR_materials_clearcoat", "KHR_texture_transform",
    "KHR_mesh_quantization", "EXT_meshopt_compression", "EXT_texture_webp",
]);

type Extras = Record<string, unknown>;

interface GltfMaterial {
    name?: string;
    extras?: Extras;
    emissiveFactor?: number[];
    extensions?: Record<string, unknown>;
}

interface GltfNode {
    name?: string;
    extras?: Extras;
    children?: number[];
    mesh?: number;
    skin?: number;
    camera?: number;
    extensions?: Record<string, unknown>;
}

interface GltfPrimitive {
    mode?: number;
    material?: number;
    indices?: number;
    attributes: Record<string, number>;
    targets?: unknown[];
}

/** The parts of a glTF file's JSON the rules are about. */
export interface GltfJson {
    asset?: { version?: string };
    scene?: number;
    scenes?: Array<{ nodes?: number[], extras?: Extras }>;
    nodes?: GltfNode[];
    meshes?: Array<{
        name?: string, extras?: Extras, primitives: GltfPrimitive[],
    }>;
    materials?: GltfMaterial[];
    accessors?: Array<{ count: number }>;
    animations?: Array<{
        name?: string,
        channels: Array<{ target: { node?: number, path: string } }>,
    }>;
    buffers?: Array<{ uri?: string }>;
    images?: Array<{ name?: string, uri?: string }>;
    extensionsUsed?: string[];
    extensionsRequired?: string[];
}

export interface ModelMount {
    kind: ModelMountKind;
    order: number;
    name: string;
}

/** What a file's tags say. */
export interface ModelTags {
    frames: ModelFrames;
    /** Game pixels per model unit. */
    scale?: number;
    /** Degrees above the plane of flight the camera looks from. */
    elevation?: number;
    /** From the camera to the centre, in model units. */
    distance?: number;
    /** What the light on the hull is multiplied by. */
    exposure: number;
    /** Degrees of roll in the banked pose; 0: it has none. */
    bank: number;
    headings: number;
    /** The point, in glTF axes, drawn at the sprite's centre. */
    center?: [number, number, number];
    /** Start of the SHA-256 of the rlëD the model was fitted to. */
    sheetHash?: string;
    layers: Set<ModelLayer>;
    clips: Set<ModelClip>;
    mounts: ModelMount[];
    triangles: number;
    materials: number;
}

/** What the sprites a model replaces have, for the model to match. */
export interface ModelSpriteNeeds {
    /** The layers there are glow sheets for. */
    layers: readonly ModelLayer[];
    /** Of those, the ones whose sprites are to be kept. */
    keep?: readonly ModelLayer[];
    frames: ModelFrames;
    /** The clip that plays what the sheet's extra sets show. */
    clip?: ModelClip;
}

export interface ModelCheckOptions {
    /** Absent for a model of something new. */
    sprites?: ModelSpriteNeeds;
    /** Hold it to {@link MODEL_LIMITS}: a finished file, not the modeller's
     * own. `bytes` and `textureSide` are what the JSON does not say. */
    finished?: { bytes: number, textureSide?: number };
}

export interface ModelCheck {
    /** Why the file is refused. */
    errors: string[];
    /** What will probably look wrong. */
    warnings: string[];
    tags: ModelTags;
}

/** The JSON of a binary glTF; throws if it is not one. */
export function glbJson(bytes: Uint8Array): GltfJson {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
        throw new Error("not a binary glTF (.glb) file");
    }
    if (view.getUint32(4, true) !== 2) {
        throw new Error("not glTF version 2");
    }
    const length = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a
        || 20 + length > bytes.byteLength) {
        throw new Error("a damaged .glb file");
    }
    const json: unknown = JSON.parse(
        new TextDecoder().decode(bytes.subarray(20, 20 + length)));
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
        throw new Error("a damaged .glb file");
    }
    return json as GltfJson;
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
    (list as readonly unknown[]).includes(value);
const isNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);

/** Reads a file's tags and checks it against part 1 of the spec. */
export function checkModel(json: GltfJson,
    options: ModelCheckOptions = {}): ModelCheck {
    const errors: string[] = [];
    const warnings: string[] = [];
    const error = (message: string) => { errors.push(message); };
    const warn = (message: string) => { warnings.push(message); };
    const tags: ModelTags = {
        frames: "headings", exposure: 1, bank: 0, headings: 36, layers: new Set(),
        clips: new Set(), mounts: [], triangles: 0, materials: 0,
    };
    const nodes = json.nodes ?? [];
    const meshes = json.meshes ?? [];
    const materials = json.materials ?? [];

    // ── The container ──────────────────────────────────────────────────
    if (json.asset?.version !== "2.0") {
        error("the file is not glTF 2.0");
    }
    for (const { uri } of [...json.buffers ?? [], ...json.images ?? []]) {
        if (uri !== undefined && !uri.startsWith("data:")) {
            error(`refers to another file, "${uri}": embed everything`);
        }
    }
    const required = new Set(json.extensionsRequired);
    for (const extension of new Set([...json.extensionsUsed ?? [], ...required])) {
        if (DRAWN_EXTENSIONS.has(extension)) {
            continue;
        }
        if (extension === "KHR_lights_punctual") {
            if (nodes.some(node => node.extensions?.[extension])) {
                error("has lights in it: the game brings its own");
            }
        } else if (required.has(extension)) {
            error(`needs the glTF extension ${extension}, which the game does not draw`);
        } else if (materials.some(m => m.extensions?.[extension])) {
            const names = materials.filter(m => m.extensions?.[extension])
                .map(m => `"${m.name}"`);
            warn(`${extension} is ignored (material ${names.join(", ")}): check `
                + "that it looks right without it");
        }
    }

    // ── Tags ───────────────────────────────────────────────────────────
    const tagsOf = (extras: Extras | undefined, what: string,
        allowed: readonly string[]) => {
        const found: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(extras ?? {})) {
            if (!key.startsWith("nova_")) {
                // Blender's own properties, such as "Mount", are fine.
                continue;
            }
            if (allowed.includes(key)) {
                found[key] = value;
            } else if (NODE_TAGS.includes(key) || SCENE_TAGS.includes(key)
                || key === "nova_layer") {
                error(`${what}: ${key} does not belong there`);
            } else {
                error(`${what}: unknown tag ${key}`);
            }
        }
        return found;
    };
    const layerOf = (value: unknown, what: string): ModelLayer | undefined => {
        if (value === undefined || isOneOf(MODEL_LAYERS, value)) {
            return value;
        }
        error(`${what}: nova_layer must be ${listOf(MODEL_LAYERS)}, `
            + `not ${JSON.stringify(value)}`);
        return undefined;
    };

    const scene = json.scenes?.[json.scene ?? 0];
    if ((json.scenes?.length ?? 0) > 1) {
        warn("has several scenes: only the default one is drawn");
    }
    const sceneTags = tagsOf(scene?.extras, "the scene", SCENE_TAGS);
    const number = (key: string, expected: string,
        ok: (value: number) => boolean): number | undefined => {
        const value = sceneTags[key];
        if (value === undefined) {
            return undefined;
        }
        if (isNumber(value) && ok(value)) {
            return value;
        }
        error(`the scene: ${key} must be ${expected}, not ${JSON.stringify(value)}`);
        return undefined;
    };
    tags.scale = number("nova_scale", "above 0", v => v > 0);
    tags.elevation = number("nova_elevation", "above 0 and at most 90",
        v => v > 0 && v <= 90);
    tags.distance = number("nova_distance", "above 0", v => v > 0);
    tags.exposure = number("nova_exposure",
        `from ${MODEL_EXPOSURE.join(" to ")}`,
        v => v >= MODEL_EXPOSURE[0] && v <= MODEL_EXPOSURE[1]) ?? 1;
    tags.bank = number("nova_bank", "from 0 to 90 degrees",
        v => v >= 0 && v < 90) ?? 0;
    tags.headings = number("nova_headings", "a whole number above 0",
        v => Number.isInteger(v) && v > 0) ?? 36;
    const center = sceneTags.nova_center;
    if (Array.isArray(center) && center.length === 3 && center.every(isNumber)) {
        tags.center = [center[0], center[1], center[2]];
    } else if (center !== undefined) {
        error("the scene: nova_center must be three numbers");
    }
    const hash = sceneTags.nova_sheet_hash;
    if (typeof hash === "string" && /^[0-9a-f]{16}$/.test(hash)) {
        tags.sheetHash = hash;
    } else if (hash !== undefined) {
        error("the scene: nova_sheet_hash must be 16 hex digits");
    }
    const frames = sceneTags.nova_frames;
    if (isOneOf(MODEL_FRAMES, frames)) {
        tags.frames = frames;
    } else if (frames !== undefined) {
        error(`the scene: nova_frames must be ${listOf(MODEL_FRAMES)}, `
            + `not ${JSON.stringify(frames)}`);
    }

    const materialName = (index: number) =>
        `material "${materials[index]?.name ?? index}"`;
    const materialLayers = materials.map((material, i) => layerOf(
        tagsOf(material.extras, materialName(i), ["nova_layer"]).nova_layer,
        materialName(i)));
    const emits = (index: number | undefined) => index !== undefined
        && (materials[index]?.emissiveFactor ?? []).some(v => v > 0)
        && !materials[index]?.extensions?.KHR_materials_unlit;
    materialLayers.forEach((layer, i) => {
        if (layer && !emits(i)) {
            error(`${materialName(i)}: is tagged ${layer} but gives no light: `
                + "a layer shows only emission");
        }
    });
    meshes.forEach((mesh, i) =>
        tagsOf(mesh.extras, `mesh "${mesh.name ?? i}" (tag the object, not its mesh)`,
            []));

    // ── The objects ────────────────────────────────────────────────────
    const used = new Set<number>();
    const drawn = new Set<number>();
    let hullTriangles = 0;
    const visit = (index: number, inLayer: ModelLayer | undefined,
        lit: { any: boolean } | undefined) => {
        const node = nodes[index];
        if (!node || drawn.has(index)) {
            return;
        }
        drawn.add(index);
        const what = `object "${node.name ?? index}"`;
        const own = tagsOf(node.extras, what, NODE_TAGS);
        const layer = layerOf(own.nova_layer, what);
        if (layer && inLayer && layer !== inLayer) {
            error(`${what}: is tagged ${layer} inside an object tagged ${inLayer}`);
        }
        if (layer && !inLayer) {
            lit = { any: false };
        }
        const here = inLayer ?? layer;
        if (own.nova_turn !== undefined && own.nova_turn !== "fixed") {
            error(`${what}: nova_turn must be fixed, not ${JSON.stringify(own.nova_turn)}`);
        }
        if (own.nova_mount !== undefined) {
            if (!isOneOf(MODEL_MOUNTS, own.nova_mount)) {
                error(`${what}: nova_mount must be ${listOf(MODEL_MOUNTS)}, `
                    + `not ${JSON.stringify(own.nova_mount)}`);
            } else {
                if (node.mesh !== undefined) {
                    error(`${what}: a mount must be an empty`);
                }
                const order = own.nova_order;
                if (order !== undefined && !(isNumber(order)
                    && Number.isInteger(order) && order >= 1
                    && order <= MOUNTS_PER_KIND)) {
                    error(`${what}: nova_order must be 1 to ${MOUNTS_PER_KIND}, `
                        + `not ${JSON.stringify(order)}`);
                }
                tags.mounts.push({
                    kind: own.nova_mount, name: node.name ?? String(index),
                    order: isNumber(order) ? order : 0,
                });
            }
        } else if (own.nova_order !== undefined) {
            error(`${what}: nova_order is for mounts`);
        }
        if (node.camera !== undefined) {
            error(`${what}: is a camera: leave cameras out`);
        }
        if (node.skin !== undefined) {
            error(`${what}: skinning is not supported`);
        }
        for (const primitive of node.mesh === undefined ? []
            : meshes[node.mesh]?.primitives ?? []) {
            if (primitive.targets?.length) {
                error(`${what}: morph targets are not supported`);
            }
            const count = trianglesOf(json, primitive);
            tags.triangles += count;
            const { material } = primitive;
            const own = material === undefined ? undefined : materialLayers[material];
            if (material !== undefined) {
                used.add(material);
            }
            if (here) {
                tags.layers.add(here);
                if (own && own !== here) {
                    error(`${what}: ${materialName(material!)} is tagged ${own} `
                        + `inside an object tagged ${here}`);
                }
                lit!.any ||= emits(material);
            } else {
                hullTriangles += count;
                if (own) {
                    tags.layers.add(own);
                }
            }
        }
        for (const child of node.children ?? []) {
            visit(child, here, lit);
        }
        if (layer && !inLayer && !lit!.any) {
            error(`${what}: is tagged ${layer} but gives no light: `
                + "a layer shows only emission");
        }
    };
    for (const root of scene?.nodes ?? []) {
        visit(root, undefined, undefined);
    }
    tags.materials = used.size;
    if (hullTriangles === 0) {
        error("has no hull: everything in it is a glow, or it is empty");
    }
    for (const kind of MODEL_MOUNTS) {
        const mounts = tags.mounts.filter(m => m.kind === kind);
        if (mounts.length > MOUNTS_PER_KIND) {
            error(`has ${mounts.length} ${kind} mounts: at most ${MOUNTS_PER_KIND}`);
        } else if (mounts.length > 1
            && new Set(mounts.map(m => m.order || NaN)).size < mounts.length) {
            error(`${kind} mounts ${mounts.map(m => `"${m.name}"`).join(", ")}: `
                + "each needs its own nova_order");
        } else if (mounts.length > 1 && mounts.some(m => m.order === 0)) {
            error(`${kind} mounts: each needs its own nova_order`);
        }
    }
    tags.mounts.sort((a, b) => a.order - b.order);

    // ── The clips ──────────────────────────────────────────────────────
    for (const { name, channels } of json.animations ?? []) {
        if (!isOneOf(MODEL_CLIPS, name)) {
            error(`clip "${name}": a clip must be named ${listOf(MODEL_CLIPS)}`);
        } else if (tags.clips.has(name)) {
            error(`clip "${name}": there are two`);
        } else {
            tags.clips.add(name);
        }
        if (channels.some(({ target }) => target.path === "weights")) {
            error(`clip "${name}": morph targets are not supported`);
        }
        const strays = channels.filter(({ target }) =>
            target.node !== undefined && !drawn.has(target.node));
        if (strays.length) {
            warn(`clip "${name}": moves objects that are not in the scene`);
        }
    }
    const { clips } = tags;
    const wanted: Record<ModelFrames, readonly ModelClip[]> = {
        headings: clips.has("fold") ? ["fold"] : clips.has("loop") ? ["loop"] : [],
        loop: ["loop"], gate: ["open", "loop"], static: [],
    };
    for (const clip of wanted[tags.frames]) {
        if (!clips.has(clip)) {
            error(`nova_frames is ${tags.frames}, which needs a clip named ${clip}`);
        }
    }
    for (const clip of clips) {
        if (!wanted[tags.frames].includes(clip)) {
            error(tags.frames === "headings" && clip === "loop"
                ? "has both a loop and a fold: Nova allows one or the other"
                : `nova_frames is ${tags.frames}, which has no use for the clip ${clip}`);
        }
    }

    // ── Against the sprites ────────────────────────────────────────────
    const { sprites, finished } = options;
    if (sprites) {
        for (const layer of sprites.layers) {
            if (!tags.layers.has(layer) && !sprites.keep?.includes(layer)) {
                error(`the sprites have a ${layer} glow, but nothing in the model is `
                    + `tagged ${layer}`);
            }
        }
        for (const layer of tags.layers) {
            if (!sprites.layers.includes(layer)) {
                warn(`the sprites have no ${layer} glow, so nothing tells the game when `
                    + (layer === "lights" ? "these blink: they stay on"
                        : `the model's ${layer} glow should show`));
            }
        }
        if (sprites.frames !== tags.frames) {
            error(`the sprites are ${FRAMES_ARE[sprites.frames]}: set nova_frames to `
                + sprites.frames);
        } else if (sprites.clip && !clips.has(sprites.clip)) {
            warn(`the sprites move, but the model has no clip named ${sprites.clip}`);
        } else if (tags.frames === "headings") {
            for (const clip of clips) {
                if (clip !== sprites.clip) {
                    warn(`the sprites have no ${clip} animation, so the game never `
                        + "plays the model's");
                }
            }
        }
    } else if (tags.scale === undefined) {
        error("new art needs nova_scale on the scene");
    }

    if (finished) {
        const over = (value: number | undefined, limit: number, unit: string) => {
            if (value !== undefined && value > limit) {
                error(`${value.toLocaleString("en")} ${unit}: the limit is `
                    + limit.toLocaleString("en"));
            }
        };
        over(tags.triangles, MODEL_LIMITS.triangles, "triangles");
        over(tags.materials, MODEL_LIMITS.materials, "materials");
        over(finished.textureSide, MODEL_LIMITS.textureSide, "pixels a texture side");
        over(finished.bytes, MODEL_LIMITS.bytes, "bytes");
    }
    return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], tags };
}

const NODE_TAGS: readonly string[] =
    ["nova_layer", "nova_turn", "nova_mount", "nova_order"];
const SCENE_TAGS: readonly string[] = [
    "nova_scale", "nova_bank", "nova_headings", "nova_frames",
    "nova_elevation", "nova_distance", "nova_center", "nova_exposure",
    "nova_sheet_hash",
];

const FRAMES_ARE: Record<ModelFrames, string> = {
    headings: "headings", loop: "an animation at one heading",
    gate: "a gate opening and working", static: "one picture",
};

function listOf(names: readonly string[]): string {
    return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

function trianglesOf(json: GltfJson, primitive: GltfPrimitive): number {
    const accessor = primitive.indices ?? primitive.attributes.POSITION;
    const count = json.accessors?.[accessor ?? -1]?.count ?? 0;
    switch (primitive.mode ?? 4) {
        case 4: return Math.floor(count / 3);
        case 5: case 6: return Math.max(0, count - 2);
        default: return 0;
    }
}
