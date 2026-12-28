import * as PIXI from "pixi.js";
import { ModelLibrary, ModelSource, PoseTexture } from "./model_library.js";
import { headingIndex, ModelPose, signedAngle } from "./model_pose.js";

/** A picture this far from the ship's heading is not good enough to show
 * for another frame. */
const MAX_LAG = 6 * Math.PI / 180;

/** One sprite's use of a 3D model in place of its sheet's frames. */
export class ModelView {
    private pose?: PoseTexture;

    /** @param onDropped called when the picture the sprite shows is about to
     * be destroyed: the sprite must show something else at once. */
    constructor(private readonly library: ModelLibrary,
        private readonly source: ModelSource,
        private readonly onDropped: () => void) { }

    private readonly dropped = () => {
        this.pose = undefined;
        this.onDropped();
    };

    /** Shows the model on `sprite`; false when there is no picture of it to
     * show, and the sprite sheet must be drawn instead. */
    apply(sprite: PIXI.Sprite, angle: number, bank: ModelPose['bank'],
        phase: number): boolean {
        if (!this.library.enabled) {
            this.hold(undefined);
            return false;
        }
        const urgent = !this.pose
            || Math.abs(signedAngle(angle - this.pose.heading)) > MAX_LAG;
        const pose = this.library.pose(this.source, headingIndex(angle),
            bank, phase, urgent);
        if (pose) {
            this.hold(pose);
        }
        if (!this.pose) {
            return false;
        }
        sprite.texture = this.pose.texture;
        sprite.rotation = signedAngle(angle - this.pose.heading);
        // A shot's own sheet may be an additive glow; a solid one is not.
        sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
        return true;
    }

    private hold(pose: PoseTexture | undefined) {
        if (this.pose !== pose) {
            this.pose?.holders.delete(this.dropped);
            this.pose = pose;
            pose?.holders.add(this.dropped);
        }
    }
}
