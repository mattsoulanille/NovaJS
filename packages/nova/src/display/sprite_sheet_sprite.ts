import { AnimationImage } from "novadatainterface/animation";
import * as PIXI from "pixi.js";
import { AnimationImageIndex } from "novadatainterface/animation";
import { SpriteSheetFramesData } from "novadatainterface/sprite_sheet_data";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { texturesFromFrames } from "./textures_from_frames.js";
import { mod } from "../util/mod.js";
import { getFrameAndAngle } from "../util/get_frame_and_angle.js";
import { enhancementEnabled } from "../enhancements.js";
import type { SmoothRotationLink } from "./smooth_rotation_link.js";


const TWO_PI = 2 * Math.PI;

/**
 * How a sprite draws a heading between two of its sheet's frames:
 * 'residual' rotates the nearer frame by the remainder (projectiles,
 * asteroids, anything that is not a ship); 'ship' follows the Smooth ship
 * rotation enhancement (smooth_rotation.ts): flow in-betweens when on,
 * the original's snap to the nearest frame when off.
 */
export type RotationStyle = 'residual' | 'ship';

/** What the rotation setter actually did ('fallback': a ship whose
 * in-between is not made yet, drawn the residual way meanwhile). */
type AppliedRotation = 'residual' | 'snap' | 'smooth' | 'fallback';

export class SpriteSheetSprite {
    readonly pixiSprite = new PIXI.Sprite();
    private readonly displayAssets: DisplayAssetDataInterface;
    private readonly image: AnimationImage;
    private textures?: PIXI.Texture[];
    frames: number = 0;
    readonly buildPromise: Promise<SpriteSheetSprite>;
    private textureSet: AnimationImageIndex;
    private wrappedRotation: number;
    private wrappedFrame: number = 0;
    /**
     * What the rotation setter last applied — its input (angle, texture
     * set) and its output (frame, residual sprite rotation) — so an
     * unchanged heading skips the recomputation. The output is checked
     * too: other systems repaint a sprite after ObjectDrawSystem (a
     * spinning shot's frame, a tumbling rock's, a gate's, an explosion's
     * progress), and their write must not survive a frame in which they
     * do not run.
     */
    private lastRotationSet?: AnimationImageIndex;
    private lastRotationFrame = -1;
    private lastPixiRotation = NaN;
    private lastTexture?: PIXI.Texture;
    private lastApplied?: AppliedRotation;
    size = { x: 0, y: 0 };
    /** See {@link RotationStyle}; set per graphic (AnimationGraphic
     * .shipRotation). */
    rotationStyle: RotationStyle = 'residual';
    /** The shän layer this sprite draws and the in-betweens its graphic
     * shares, for the 'ship' style. */
    layerName = '';
    /** Draw frame 0 unturned at every heading (a shield image of one frame:
     * AnimationGraphic). */
    fixedFrame = false;
    smoothLink?: SmoothRotationLink;
    /** Shows a 3D model's picture instead of the sheet ({@link cover}). */
    private covered = false;
    /** What the 3D model's picture was drawn of, a new object each time it
     * is drawn: the picture changes, but its texture stays the same one. */
    coveredBy?: object;

    constructor({ displayAssets, image }: { displayAssets: DisplayAssetDataInterface, image: AnimationImage }) {
        this.displayAssets = displayAssets;
        this.image = image;
        this.textureSet = this.image.frames.normal;
        this.wrappedRotation = 0;
        this.pixiSprite.blendMode = image.blendMode;

        const useFrames = (framesData: SpriteSheetFramesData) => {
            this.textures = texturesFromFrames(framesData.frames);
            this.size.x = Math.max(0, ...this.textures.map(t => t.width));
            this.size.y = Math.max(0, ...this.textures.map(t => t.height));
            this.frames = this.textures.length;
            return this;
        };

        this.pixiSprite.anchor.x = 0.5;
        this.pixiSprite.anchor.y = 0.5;
        // A sheet whose frame list is already loaded is set up NOW, so a
        // graphic built from it can be drawn on the display step it was
        // made (see SpriteSheetSprite.isReady / AnimationGraphicSyncLoader).
        const cached = this.displayAssets.data.SpriteSheetFrames
            .gotten?.[this.image.id];
        this.buildPromise = cached
            ? Promise.resolve(useFrames(cached))
            : this.displayAssets.data.SpriteSheetFrames
                .get(this.image.id).then(useFrames);
    }

    /**
     * Whether a sprite of `image` would be fully set up the moment it is
     * constructed: its sheet's frame list is already loaded.
     */
    static isReady(displayAssets: DisplayAssetDataInterface,
        image: AnimationImage): boolean {
        return Boolean(displayAssets.data.SpriteSheetFrames.gotten?.[image.id]);
    }

    /** Textures are set up (synchronously or by a finished load). */
    get loaded(): boolean {
        return this.textures !== undefined;
    }

    setFramesToUse(frames: string) {
        if (frames in this.image.frames) {
            this.textureSet = this.image.frames[frames];
        }
    }

    /** Whether the sheet (once loaded) holds the whole named frame set. */
    holdsFrames(frames: string): boolean {
        const set = this.image.frames[frames];
        return set !== undefined && set.start + set.length <= this.frames;
    }

    /**
     * How many full `framesPer`-frame rotation sets this sprite sheet holds
     * (its BaseSetCount / AltSetCount). At least 1 while textures are still
     * loading (this.frames === 0).
     */
    setCountForFramesPer(framesPer: number): number {
        return framesPer > 0 ? Math.max(1, Math.floor(this.frames / framesPer)) : 1;
    }

    /**
     * Selects base sprite set `setIndex` (clamped to what the sheet holds)
     * as the active rotation set and recomputes the displayed frame from the
     * current heading. This is how the ship base-set animation (continuous
     * spin, folding wings, the alt-image overlay) composes with rotation:
     * the animation picks the SET, the heading picks the frame within it.
     */
    selectBaseSet(setIndex: number, framesPer: number) {
        if (!this.textures || framesPer <= 0) {
            return;
        }
        const sets = this.setCountForFramesPer(framesPer);
        const clamped = Math.max(0, Math.min(sets - 1, Math.floor(setIndex)));
        this.textureSet = { start: clamped * framesPer, length: framesPer };
        // Re-apply the stored heading so the frame recomputes within the set.
        this.rotation = this.wrappedRotation;
    }

    /**
     * The active texture set's absolute frame range, i.e. which slice of
     * the sheet `rotation` currently spreads the headings over. Callers
     * that drive the frame themselves (a spinning shot's animation cycle,
     * ProjectileSpinSystem) need it to stay inside the active set rather
     * than assuming the set is the whole sheet. A copy, since the backing
     * object is shared game data.
     */
    get frameRange(): { start: number, length: number } {
        return { start: this.textureSet.start, length: this.textureSet.length };
    }

    get frame() {
        return this.wrappedFrame;
    }

    set frame(frame: number) {
        if (!this.textures) {
            return;
        }
        if (frame < 0 || frame >= this.textures.length) {
            //console.warn(`Frame out of range [0, ${this.textures.length})`);
            return;
        }
        if (frame % 1 !== 0) {
            console.warn('frame must be an integer');
            return;
        }
        if (this.covered) {
            this.wrappedFrame = frame;
            return;
        }
        const texture = this.textures[frame];
        if (this.wrappedFrame === frame && this.pixiSprite.texture === texture) {
            return;
        }

        this.wrappedFrame = frame;
        this.pixiSprite.texture = texture;
    }

    set rotation(angle: number) {
        if (!this.textures) {
            return;
        }
        if (this.fixedFrame) {
            this.frame = 0;
            this.wrappedRotation = mod(angle, TWO_PI);
            return;
        }
        // Divide rotation equally among the available rotation textures
        angle = mod(angle, TWO_PI);
        if (this.covered) {
            this.wrappedRotation = angle;
            this.wrappedFrame = this.textureSet.start
                + getFrameAndAngle(angle, this.textureSet.length).frame;
            return;
        }
        const style = this.rotationStyle === 'residual' ? 'residual'
            : enhancementEnabled('enhSmoothShipRotation') ? 'smooth' : 'snap';
        if (this.wrappedRotation === angle
            && this.lastRotationSet === this.textureSet
            && this.wrappedFrame === this.lastRotationFrame
            && this.pixiSprite.rotation === this.lastPixiRotation
            && this.pixiSprite.texture === this.lastTexture
            // (A destroyed texture, e.g. a dropped in-between, has none.)
            && this.lastTexture?.baseTexture
            // A ship still waiting for its in-between ('fallback') looks
            // again every frame.
            && this.lastApplied === style) {
            if (style === 'smooth') {
                this.smoothLink?.group()?.touch();
            }
            return;
        }
        const count = this.textureSet.length;
        let applied: AppliedRotation = style;
        if (style === 'smooth') {
            applied = this.applySmooth(angle) ? 'smooth' : 'fallback';
        }
        if (style === 'snap') {
            const r = getFrameAndAngle(angle, count);
            this.frame = r.frame + this.textureSet.start;
            this.pixiSprite.rotation = 0;
        } else if (applied !== 'smooth') {
            // Center the textures around the rotations they
            // best represent instead of having them offset to the right.
            const r = getFrameAndAngle(angle, count);
            this.frame = r.frame + this.textureSet.start;
            this.pixiSprite.rotation = r.angle;
        }
        this.wrappedRotation = angle;
        this.lastRotationSet = this.textureSet;
        this.lastRotationFrame = this.wrappedFrame;
        this.lastPixiRotation = this.pixiSprite.rotation;
        this.lastTexture = this.pixiSprite.texture;
        this.lastApplied = applied;
    }

    /**
     * Shows a 3D model's picture (display/models) until {@link uncover}.
     * The frame, frame set and heading go on being set meanwhile, and are
     * what the model is posed by.
     * @param drawn see {@link coveredBy}.
     */
    cover(texture: PIXI.Texture, rotation: number, drawn?: object) {
        this.coveredBy = drawn;
        if (!this.covered) {
            this.covered = true;
            if (this.layerName === 'baseImage') {
                // A shot's sheet may be an additive glow; a model is solid.
                this.pixiSprite.blendMode = PIXI.BLEND_MODES.NORMAL;
            }
        }
        this.pixiSprite.texture = texture;
        this.pixiSprite.rotation = rotation;
    }

    /** Puts the sheet's own frame back. */
    uncover() {
        if (!this.covered) {
            return;
        }
        this.covered = false;
        this.coveredBy = undefined;
        if (this.pixiSprite.destroyed) {
            return; // A graphic torn down while it still held a picture.
        }
        this.pixiSprite.blendMode = this.image.blendMode;
        const frame = this.wrappedFrame;
        this.frame = frame;
        this.pixiSprite.rotation = this.wrappedRotation
            - (frame - this.textureSet.start) * TWO_PI / this.textureSet.length;
    }

    /**
     * Draws `angle` from the flow in-betweens: the nearest position (the
     * sheet frame itself on a frame's own position, else the in-between)
     * rotated by what is left over, at most half a position (about 1.25
     * degrees), so a turn is continuous while the baked lighting turns by
     * no more than that. False when this sprite has no in-betweens or
     * this gap's are not made yet (the caller then draws the residual
     * way). Allocation-free: this runs per ship layer per display frame
     * while a ship turns.
     */
    private applySmooth(angle: number): boolean {
        const group = this.smoothLink?.group();
        const count = this.textureSet.length;
        if (!group || group.framesPer !== count || !this.textures) {
            return false;
        }
        const start = this.textureSet.start;
        const steps = group.steps;
        const total = count * steps;
        const position = Math.round((angle / TWO_PI) * total);
        // The nearest position, as smooth_rotation.ts smoothHeading picks
        // it; the residual is taken before wrapping, so it is signed.
        const residual = angle - position * TWO_PI / total;
        const k = mod(position, total);
        const gap = Math.floor(k / steps);
        const sub = k % steps;
        if (sub === 0) {
            // Same frame and remainder as the fallback would draw, so a
            // gap whose in-betweens are not ready yet joins up with it.
            this.frame = start + gap;
            this.pixiSprite.rotation = residual;
            return true;
        }
        const texture = group.texture(this.layerName, start, gap, sub);
        if (!texture) {
            return false;
        }
        // The nearer sheet frame, for anything that reads `frame`.
        this.wrappedFrame = start
            + (2 * sub < steps ? gap : (gap + 1) % count);
        // The texture's orig is the whole frame and its trim the cropped
        // rect, so the 0.5 anchor (and the rotation) is the frame's
        // centre, as for the sheet's own frames: no wobble.
        this.pixiSprite.texture = texture;
        this.pixiSprite.rotation = residual;
        return true;
    }

    get rotation() {
        return this.wrappedRotation;
    }

    /** The sheet this sprite draws (its shän layer's image). */
    get animationImage(): AnimationImage {
        return this.image;
    }

    /** The sheet's frame textures, once loaded. */
    get frameTextures(): readonly PIXI.Texture[] | undefined {
        return this.textures;
    }

    static getFactory(displayAssets: DisplayAssetDataInterface) {
        return (image: AnimationImage) => {
            return new SpriteSheetSprite({ displayAssets, image }).buildPromise;
        }
    }
}
