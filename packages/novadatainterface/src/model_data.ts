import { BaseData, getDefaultBaseData } from "./base_data.js";

/**
 * A 3D model drawn in place of a sprite sheet (docs/display_packs.md).
 *
 * DISPLAY ONLY. Nothing here reaches the simulation: hit shapes, muzzle
 * positions, sizes and frame counts still come from the sprite sheet the
 * model stands in for, so a player with a model pack and one without it
 * fly in the same room.
 */
export interface ModelData extends BaseData {
    /** The ModelFile id (a binary glTF) this draws. */
    file: string;
    replaces: ModelReplaces;
    /** Pixels per model unit, at the sprite's own scale. */
    scale: number;
    /** The camera's height above the plane of flight, in degrees; 90 looks
     * straight down. Nova's ships were rendered from about 45. */
    elevation: number;
    /** The model-space point (glTF axes) drawn at the sprite's centre. */
    center: [number, number, number];
    /** Degrees about the model's up axis that bring its nose to +X. */
    yaw: number;
    /** Degrees of roll in the banking frames (shän 0x0001). */
    bank: number;
    /** Multiplies the light on the model. */
    exposure: number;
    /**
     * Materials that glow only while the engines burn. They are drawn
     * dark: the sprite's own engine glow layer is still drawn over the
     * model, and follows the throttle.
     */
    engineMaterials: string[];
}

export interface ModelReplaces {
    /** Sprite sheets (rlëD ids): every ship or shot whose base image is one
     * of these is drawn with the model, whatever its shïp or wëap id. */
    spriteSheets: string[];
    /** Weapons (wëap ids) whose shots it draws. Takes precedence over
     * `spriteSheets`, for weapons that share a sheet. */
    weapons: string[];
}

export type ModelFileData = ArrayBuffer;

export const DEFAULT_MODEL_ELEVATION = 45;

export function getDefaultModelData(): ModelData {
    return {
        ...getDefaultBaseData(),
        file: "default",
        replaces: { spriteSheets: [], weapons: [] },
        scale: 1,
        elevation: DEFAULT_MODEL_ELEVATION,
        center: [0, 0, 0],
        yaw: 0,
        bank: 0,
        exposure: 1,
        engineMaterials: [],
    };
}

/**
 * Reads a hand-written Model file: fills what it leaves out and throws,
 * naming the field, on what it gets wrong. `file` and `scale` have no
 * sensible default and must be given.
 */
export function parseModelData(id: string, raw: unknown): ModelData {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error(`Model ${id}: expected a JSON object`);
    }
    const fields = raw as Record<string, unknown>;
    const defaults = getDefaultModelData();
    const fail = (field: string, expected: string): never => {
        throw new Error(`Model ${id}: "${field}" must be ${expected}`);
    };
    const isNumber = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value);
    const number = (field: "elevation" | "yaw" | "bank" | "exposure") => {
        const value = fields[field] ?? defaults[field];
        return isNumber(value) ? value : fail(field, "a number");
    };
    const strings = (value: unknown, field: string): string[] => {
        if (value === undefined) {
            return [];
        }
        return Array.isArray(value) && value.every(v => typeof v === "string")
            ? value : fail(field, "a list of strings");
    };

    const { file, scale } = fields;
    if (typeof file !== "string" || file === "") {
        return fail("file", "the id of a ModelFile");
    }
    if (!isNumber(scale) || scale <= 0) {
        return fail("scale", "a positive number of pixels per model unit");
    }
    const elevation = number("elevation");
    if (elevation <= 0 || elevation > 90) {
        fail("elevation", "above 0 and at most 90 degrees");
    }
    const center = fields.center ?? defaults.center;
    if (!Array.isArray(center) || center.length !== 3
        || !center.every(isNumber)) {
        return fail("center", "three numbers");
    }
    const replaces = fields.replaces ?? {};
    if (typeof replaces !== "object" || Array.isArray(replaces)) {
        return fail("replaces", "an object");
    }
    const { spriteSheets, weapons } = replaces as Record<string, unknown>;
    return {
        ...defaults,
        id,
        name: typeof fields.name === "string" ? fields.name : id,
        file,
        scale,
        elevation,
        center: [center[0], center[1], center[2]],
        yaw: number("yaw"),
        bank: number("bank"),
        exposure: number("exposure"),
        engineMaterials: strings(fields.engineMaterials, "engineMaterials"),
        replaces: {
            spriteSheets: strings(spriteSheets, "replaces.spriteSheets"),
            weapons: strings(weapons, "replaces.weapons"),
        },
    };
}
