/**
 * One graphic's use of a 3D model in place of its sprite sheets: the hull
 * (and the alt sheet, which the model includes), and each glow the model has
 * of its own. A glow it lacks stays a sprite, and so does the shield.
 *
 * Runs after every system that picks frames (model_draw_plugin.ts) and reads
 * what they decided: the heading, the lean, how far through its clip the
 * ship is, and how bright each layer is.
 */
import type { ModelLayer } from "novadatainterface/model_tags";
import type { SpriteSheetSprite } from "../sprite_sheet_sprite.js";
import type {
    ModelLibrary, ModelPart, ModelPicture, ModelSource,
} from "./model_library.js";
import {
    bankOfFrameSet, ClipPosition, ModelPose, signedAngle,
} from "./model_pose.js";
import type { LoadedModel } from "./model_renderer.js";

/** A picture this far from the ship's heading is not good enough to show
 * for another frame. */
const MAX_LAG = 6 * Math.PI / 180;

/** The sprite that shows each glow. */
const GLOW_SPRITES: ReadonlyArray<readonly [ModelLayer, string]> =
    [['thrust', 'glowImage'], ['lights', 'lightImage'], ['weapon', 'weapImage']];

/** What the graphic's own systems say of how to draw it. */
export interface ModelGraphicState {
    readonly rotation: number;
    readonly clipPosition?: ClipPosition;
}

/** One sprite that shows the model. */
class PartView {
    private picture?: ModelPicture;

    constructor(readonly sprite: SpriteSheetSprite,
        private readonly part: ModelPart,
        private readonly library: ModelLibrary,
        private readonly source: ModelSource) { }

    private readonly dropped = () => {
        this.picture = undefined;
        this.sprite.uncover();
    };

    /** Whether what it shows is no good for a ship heading `heading`. */
    stale(heading: number): boolean {
        return !this.picture
            || Math.abs(signedAngle(heading - this.picture.pose.heading)) > MAX_LAG;
    }

    /** @param rotation to add to the picture's on the screen. */
    show(model: LoadedModel, pose: ModelPose, rotation: number, keep: boolean,
        mayDraw: boolean) {
        const { library, source, part } = this;
        if (keep) {
            this.hold(library.sharedPicture(source, model, pose, part,
                mayDraw || !this.picture) ?? this.picture);
        } else {
            const fresh = !this.picture;
            if (fresh) {
                this.hold(library.ownPicture(source, model));
            }
            const picture = this.picture!;
            if (fresh || mayDraw && !samePose(picture.pose, pose)) {
                library.redraw(model, picture, pose, part);
            }
            picture.lastUsed = performance.now();
        }
        const { texture, pose: drawn } = this.picture!;
        this.sprite.cover(texture,
            rotation + signedAngle(pose.heading - drawn.heading), drawn);
    }

    hide() {
        // First: the picture may go with it.
        this.sprite.uncover();
        this.hold(undefined);
    }

    private hold(picture: ModelPicture | undefined) {
        const old = this.picture;
        if (old !== picture) {
            this.picture = picture;
            picture?.holders.add(this.dropped);
            if (old) {
                old.holders.delete(this.dropped);
                this.library.discard(this.source, old);
            }
        }
    }
}

export class ModelGraphic {
    private hull?: PartView;
    private glows: PartView[] = [];
    private keep = false;

    /** @param allLit draws every glow as part of the hull: a shot's, whose
     * sprites have no layers. */
    constructor(private readonly library: ModelLibrary,
        readonly source: ModelSource,
        private readonly sprites: ReadonlyMap<string, SpriteSheetSprite>,
        private readonly allLit: boolean) { }

    /** Puts the model's pictures on the sprites, or their sheets back if
     * there is no model to show. */
    draw(state: ModelGraphicState) {
        const { library } = this;
        const model = library.enabled ? library.ready(this.source) : undefined;
        if (!model) {
            this.hide();
            return;
        }
        try {
            this.drawModel(model, state);
        } catch (e) {
            library.fail(this.source, e);
            this.hide();
        }
    }

    private drawModel(model: LoadedModel, state: ModelGraphicState) {
        const { library } = this;
        const hull = this.hull ??= this.attach(model);
        const { frames } = model.data;
        const turns = frames === 'headings';
        const { clip, phase } = clipPose(model, state.clipPosition);
        const pose: ModelPose = {
            heading: turns ? state.rotation : 0,
            bank: turns && model.data.bank ? bankOfFrameSet(
                hull.sprite.animationImage, hull.sprite.frameRange) : 0,
            clip, phase,
        };
        // A lone picture is turned to its heading, as its sprite would be.
        const rotation = frames === 'static' && hull.sprite.frameRange.length === 1
            ? signedAngle(state.rotation) : 0;
        const mayDraw = library.canDraw || hull.stale(pose.heading);
        hull.show(model, pose, rotation, this.keep, mayDraw);
        for (const glow of this.glows) {
            const { visible, alpha } = glow.sprite.pixiSprite;
            if (visible && alpha > 0) {
                // One that was out may be as it was when it last shone.
                glow.show(model, pose, rotation, this.keep,
                    mayDraw || glow.stale(pose.heading));
            }
        }
    }

    /** Gives every sprite its sheet back. */
    hide() {
        if (!this.hull) {
            return;
        }
        this.hull.hide();
        this.glows.forEach(glow => glow.hide());
        this.hull = undefined;
        this.glows = [];
        this.showAlt(true);
    }

    private attach(model: LoadedModel): PartView {
        const { library, source, sprites } = this;
        this.keep = library.keeps(model);
        const lit = new Set<ModelLayer>();
        this.glows = [];
        for (const layer of model.layers.present) {
            const name = GLOW_SPRITES.find(([glow]) => glow === layer)![1];
            const sprite = sprites.get(name);
            if (this.allLit || layer === 'lights' && !sprite) {
                // Lights with no sheet to blink stay on.
                lit.add(layer);
            } else if (sprite) {
                this.glows.push(new PartView(sprite, { layer }, library, source));
            }
        }
        this.showAlt(false);
        return new PartView(sprites.get('baseImage')!, { lit }, library, source);
    }

    /** The alt sheet's own `visible` is the ship animation's. */
    private showAlt(shown: boolean) {
        const alt = this.sprites.get('altImage');
        if (alt) {
            alt.pixiSprite.renderable = shown;
        }
    }
}

/** Where the model's clips are: `position`, if it has that clip. */
function clipPose(model: LoadedModel, position: ClipPosition | undefined):
    Pick<ModelPose, 'clip' | 'phase'> {
    const { clips } = model.data;
    return position && clips.includes(position.clip)
        ? position : { clip: clips.includes('open') ? 'open' : clips[0], phase: 0 };
}

function samePose(a: ModelPose, b: ModelPose): boolean {
    return a.heading === b.heading && a.bank === b.bank
        && a.phase === b.phase && a.clip === b.clip;
}
