import { BaseData, getDefaultBaseData } from "./base_data.js";
import type { ModelClip, ModelFrames, ModelLayer, ModelTags } from "./model_tags.js";

/**
 * A 3D model drawn in place of a sprite sheet (docs/model_assets.md). Its id
 * is the sheet's (rlëD), and so is that of its ModelFile, the binary glTF.
 *
 * DISPLAY ONLY. Nothing here reaches the simulation: hit shapes, muzzle
 * positions, sizes and frame counts still come from the sprite sheet the
 * model stands in for, so a player with a model and one without it fly in
 * the same room.
 */
export interface ModelData extends BaseData {
    /** What the frames of the sheet are, and so how the model is posed. */
    frames: ModelFrames;
    /** Pixels per model unit, at the sprite's own scale. */
    scale: number;
    /** The camera's height above the plane of flight, in degrees; 90 looks
     * straight down. */
    elevation: number;
    /** From the camera to `center`, in model units; absent, four times as far
     * as the hull reaches. */
    distance?: number;
    /** What the light on the hull is multiplied by, to match its sprites. */
    exposure: number;
    /** The model-space point (glTF axes) drawn at the sprite's centre. */
    center: [number, number, number];
    /** Degrees of roll in the banking frames (shän 0x0001). */
    bank: number;
    /** The glows the model has of its own. */
    layers: ModelLayer[];
    clips: ModelClip[];
}

export type ModelFileData = ArrayBuffer;

export const DEFAULT_MODEL_ELEVATION = 45;

export function getDefaultModelData(): ModelData {
    return {
        ...getDefaultBaseData(),
        frames: "headings",
        scale: 1,
        elevation: DEFAULT_MODEL_ELEVATION,
        exposure: 1,
        center: [0, 0, 0],
        bank: 0,
        layers: [],
        clips: [],
    };
}

/** What a model file's tags say of how to draw it. */
export function modelDataOf(id: string, name: string, tags: ModelTags): ModelData {
    return {
        ...getDefaultModelData(),
        id, name,
        frames: tags.frames,
        scale: tags.scale ?? 1,
        elevation: tags.elevation ?? DEFAULT_MODEL_ELEVATION,
        distance: tags.distance,
        exposure: tags.exposure,
        center: tags.center ?? [0, 0, 0],
        bank: tags.bank,
        layers: [...tags.layers],
        clips: [...tags.clips],
    };
}
