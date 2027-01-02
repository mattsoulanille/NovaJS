import * as PIXI from "pixi.js";
import type { CloakFadeTrack } from "./cloak_fade.js";
import { detachFade, QuantizedFadeFilter } from "./quantized_fade.js";
import { Animation, BlinkPattern } from "novadatainterface/animation";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SpriteSheetSprite } from "./sprite_sheet_sprite.js";
import { ShipMotionDisplayState } from "./ship_motion_display.js";
import { SmoothRotationLink } from "./smooth_rotation_link.js";
import { ModelGraphic } from "./models/model_graphic.js";
import type { ModelLibrary, ModelSource } from "./models/model_library.js";
import type { ClipPosition } from "./models/model_pose.js";
import { graphicOfContainer } from "./ship_glow_order.js";

/**
 * An AnimationGraphic is responsible for managing all the PIXI Sprites
 * needed to draw a single animation, be it a ship, explosion, asteroid,
 * or planet.
 */
export class AnimationGraphic {
    // AnimationGraphic is not a Drawable since it doesn't draw a state.
    readonly container = new PIXI.Container();
    /**
     * Optional companion container holding ADD-blend layers (`glowImage`,
     * `lightImage`, `weapImage`) split from NORMAL hull layers (`baseImage`,
     * `altImage`) so all ships' hulls batch together in `shipBase` and all
     * ships' additive glows/lights/flashes batch together in `shipAdd`.
     * Only created when an animation has both NORMAL and ADD layers.
     */
    addContainer?: PIXI.Container;
    /** Cached running-light blink phase derived from the entity's UUID. */
    blinkPhase?: number;
    blinkPhaseUuid?: string;
    protected readonly displayAssets: DisplayAssetDataInterface;
    readonly sprites = new Map<string, SpriteSheetSprite>();
    private wrappedProgress = 0;
    private wrappedRotation = 0;
    /**
     * Display-only fold animation progress in [0, 1] (0 = folded/rest, 1 =
     * fully unfolded), advanced by ShipBaseSetAnimationSystem for
     * jump-folding ships (the Argosy's nacelles). Miner claws use the SIM-side
     * FoldStateComponent instead, since their fold gates weapon fire.
     *
     * Note this is the FOLD's semantics, not the art's: the stock fold
     * sprite sets run deployed (set 0) -> folded (last set), so
     * foldSetIndex maps this in reverse.
     */
    foldProgress = 0;
    /**
     * Display-only alpha of the shän `weapImage` weapon-effect overlay, in
     * [0, 1]. Snapped to 1 while the ship is firing and decayed back toward
     * 0 at the shän's WeapDecay rate afterwards (ShipAnimationSystem).
     */
    weaponFlashAlpha = 0;
    /**
     * The `WeaponState.lastFired` this graphic saw on its previous frame —
     * the simulation time of the last shot its ship actually emitted from
     * a glow-flagged weapon. ShipAnimationSystem pulses the overlay
     * whenever this changes, which is what makes a projectile weapon flash
     * once per real shot instead of glowing for as long as the trigger is
     * held.
     *
     * `weaponFireSeen` separates "this ship has never fired" from "this
     * graphic has not looked yet": on the first frame the system adopts
     * whatever the ship has already done as the baseline, so a ship that
     * fired before it came on screen (or before a pooled graphic was
     * handed to it) does not flash on arrival.
     */
    lastWeaponFired?: number;
    weaponFireSeen = false;
    /**
     * The delayed bank set and smoothed engine glow (ship_motion_display.ts,
     * #357), advanced by ObjectDrawSystem on the display clock. Tagged
     * with the entity it was built for; cleared by reset() when a pooled
     * graphic is reused, so a new ship never inherits a bank or a glow.
     */
    motionDisplay?: ShipMotionDisplayState;
    /**
     * The animation this graphic's sprites were actually BUILT from,
     * resolved once `build()` gets past awaiting `animation`.
     *
     * This is the only trustworthy identity of what the graphic draws. The
     * sprite sheets, blend modes and frame ranges in `sprites` are captured
     * from this animation at construction and are never re-read afterwards,
     * so an entity whose `AnimationComponent` is later reassigned (a
     * `Provide` with an `update:` list replaces it; AnimationGraphicLoader
     * has no `update:` and so never rebuilds) keeps drawing THIS animation.
     * The pool therefore keys graphics by this, never by whatever animation
     * the entity happens to carry at release time.
     */
    builtAnimation?: Animation;
    readonly buildPromise: Promise<AnimationGraphic>;
    built = false;
    /** The largest frame of ANY layer (glow, lights, weapon...). */
    size = { x: 0, y: 0 }
    /**
     * The frame size of the BASE layer alone (the shän base image, the
     * spïn frame), or `size` when the animation has no base layer. The
     * original sizes the target brackets from this: a glow layer bigger
     * than the hull does not widen them (wave 9, K10).
     */
    baseSize = { x: 0, y: 0 }
    /**
     * The running-lights blink pattern for this animation, or null for a
     * steady light / no lights. Resolved once the graphic is built.
     */
    blink: BlinkPattern | null = null;
    /**
     * The shän's WeapDecay (percent of the weapon overlay's alpha burned
     * per 30th-of-a-second frame once firing stops). Static per animation,
     * so it is resolved once at build time like `blink`, and survives
     * pooling (the pool keys graphics by animation).
     */
    weapDecay = 0;

    constructor({ displayAssets, animation }: { displayAssets: DisplayAssetDataInterface, animation: Animation | Promise<Animation> }) {
        this.displayAssets = displayAssets;
        graphicOfContainer.set(this.container, this);
        this.rotation = 0;
        this.buildPromise = animation instanceof Promise
            ? animation.then(resolved => this.build(resolved))
            : this.build(animation);
    }

    /**
     * Whether a graphic of `animation` would be BUILT the moment it is
     * constructed (`built` true, no await): every sprite sheet it draws
     * has its frame list loaded already. AnimationGraphicSyncLoader uses
     * this to draw a new projectile on the display step it arrives.
     */
    static isReady(displayAssets: DisplayAssetDataInterface,
        animation: Animation): boolean {
        return Object.values(animation.images).every(image =>
            !image || SpriteSheetSprite.isReady(displayAssets, image));
    }

    /**
     * Synchronous whenever every sheet is already loaded (`built` is then
     * true by the time the constructor returns); otherwise finishes when
     * the last sheet loads.
     */
    private build(animation: Animation): Promise<AnimationGraphic> {
        const promises: Promise<unknown>[] = [];
        // Record what we are building from BEFORE any sprite is made, so the
        // graphic's identity always matches the sheets it actually holds.
        this.builtAnimation = animation;
        this.blink = animation.blink;
        this.weapDecay = animation.weapDecay;
        let allLoaded = true;
        // Detect whether this animation mixes NORMAL and ADD blend layers
        // (ships: baseImage/altImage NORMAL + glowImage/lightImage/weapImage
        // ADD). Splitting them into separate base & add containers lets PIXI
        // batch all ships' hulls together and all ships' additive overlays
        // together instead of flushing WebGL twice per ship.
        let hasNormal = false;
        let hasAdd = false;
        for (const imageName in animation.images) {
            const image = animation.images[imageName];
            if (!image) {
                continue;
            }
            if (image.blendMode === PIXI.BLEND_MODES.ADD) {
                hasAdd = true;
            } else {
                hasNormal = true;
            }
        }
        const splitAdd = hasNormal && hasAdd;
        if (splitAdd) {
            this.addContainer = new PIXI.Container();
        }
        for (const imageName in animation.images) {
            const image = animation.images[imageName];
            if (!image) {
                // A sprite layer the shän does not define (most ships
                // have no weapImage / altImage / shieldImage). Draw
                // NOTHING for it — never fall back to a default sheet.
                continue;
            }
            const sprite = new SpriteSheetSprite({
                image,
                displayAssets: this.displayAssets
            });

            sprite.layerName = imageName;
            this.sprites.set(imageName, sprite);
            if (splitAdd && image.blendMode === PIXI.BLEND_MODES.ADD) {
                this.addContainer!.addChild(sprite.pixiSprite);
            } else {
                this.container.addChild(sprite.pixiSprite);
            }
            promises.push(sprite.buildPromise);
            allLoaded &&= sprite.loaded;
        }
        if (allLoaded) {
            return Promise.resolve(this.finishBuild());
        }
        return Promise.all(promises).then(() => this.finishBuild());
    }

    private finishBuild(): AnimationGraphic {
        this.size.x = Math.max(0, ...[...this.sprites.values()].map(s => s.size.x));
        this.size.y = Math.max(0, ...[...this.sprites.values()].map(s => s.size.y));
        const base = this.sprites.get('baseImage')?.size ?? this.size;
        this.baseSize.x = base.x;
        this.baseSize.y = base.y;
        // A shield image is nearly always ONE frame, drawn the same at
        // every heading (measured: reference "The shän ShieldImage (wave
        // 55)", finding 8), where the shän's other layers have a whole
        // turn of them.
        const shield = this.sprites.get('shieldImage');
        if (shield) {
            shield.fixedFrame = shield.frames
                < shield.animationImage.frames.normal.length;
        }
        this.rotation = this.rotation;
        // The weapon-effect overlay only shows while firing, and the shield
        // image after a hit, so a freshly built graphic starts with both
        // transparent rather than flashing for the frame before
        // ShipAnimationSystem first runs.
        this.weapAlpha = 0;
        this.shieldAlpha = 0;
        this.built = true;
        return this;
    }

    /**
     * Resets mutable display state so a pooled graphic looks like a freshly
     * built one when it is reused for a new entity. Visibility of the
     * container itself is managed by whoever attaches the graphic.
     */
    reset() {
        this.setFramesToUse('normal');
        for (const sprite of this.sprites.values()) {
            sprite.pixiSprite.visible = true;
            sprite.pixiSprite.tint = 0xFFFFFF;
            sprite.pixiSprite.alpha = 1;
        }
        // The container's alpha (murk fade) and scale (debris chunk
        // scale) may have been changed.
        this.container.alpha = 1;
        if (this.addContainer) {
            this.addContainer.alpha = 1;
            this.addContainer.scale.set(1);
        }
        detachFade(this);
        this.cloakAlpha = 1;
        this.cloakFade = undefined;
        this.blinkPhase = undefined;
        this.blinkPhaseUuid = undefined;
        this.container.scale.set(1);
        this.wrappedProgress = 0;
        this.foldProgress = 0;
        this.weaponFlashAlpha = 0;
        this.weapAlpha = 0;
        this.shieldAlpha = 0;
        // A pooled graphic must not inherit the previous ship's shot
        // clock, or the new ship flashes on its first frame (or, worse,
        // misses its first real shot because the stale value happens to
        // match).
        this.lastWeaponFired = undefined;
        this.weaponFireSeen = false;
        this.motionDisplay = undefined;
        this.clipPosition = undefined;
        this.rotation = 0;
    }

    /**
     * How visible the ship's cloak leaves it, in [0, 1]; 1 when not
     * cloaked. Written by ShipAnimationSystem and COMPOSED into the
     * container alpha by MurkFadeSystem (murk * cloak), which owns that
     * property: two systems assigning it in turn meant whichever ran
     * last won, and ships never faded into the murk. Kept here rather
     * than on the child sprites because every layer of a cloaked ship
     * fades together.
     */
    cloakAlpha = 1;

    /** The original-look fade (quantized_fade.ts) MurkFadeSystem attaches
     * while the graphic is part faded with Smooth fades off; made on first
     * use and kept for the graphic's life. */
    fadeFilter: QuantizedFadeFilter | undefined = undefined;

    /** The ship's cloak fade (cloak_fade.ts), kept by ShipAnimationSystem
     * from frame to frame; cleared when a pooled graphic is reused. */
    cloakFade: CloakFadeTrack | undefined = undefined;

    set glowAlpha(alpha: number) {
        const glowImage = this.sprites.get('glowImage');
        if (glowImage) {
            glowImage.pixiSprite.alpha = alpha;
        }
    }

    /**
     * Alpha of the weapon-effect overlay (shän WeapImage), the same
     * per-sprite-alpha composition the engine glow uses. Fully transparent
     * hides the sprite outright so a ship that never fires costs nothing.
     */
    set weapAlpha(alpha: number) {
        const weapImage = this.sprites.get('weapImage');
        if (weapImage) {
            weapImage.pixiSprite.alpha = alpha;
            weapImage.pixiSprite.visible = alpha > 0;
        }
    }

    /**
     * Alpha of the shield bubble (shän ShieldImage), hidden outright at 0:
     * ShipAnimationSystem lights it when the shield takes a hit
     * (nova_plugin/ship/shield_flash.ts).
     */
    set shieldAlpha(alpha: number) {
        const shieldImage = this.sprites.get('shieldImage');
        if (shieldImage) {
            shieldImage.pixiSprite.alpha = alpha;
            shieldImage.pixiSprite.visible = alpha > 0;
        }
    }

    setFramesToUse(frames: string) {
        const shieldImage = this.sprites.get('shieldImage');
        for (const sprite of this.sprites.values()) {
            // A banking hull's shield image seldom has the banked sets:
            // it keeps its one set of headings.
            sprite.setFramesToUse(sprite === shieldImage
                && !sprite.holdsFrames(frames) ? 'normal' : frames);
        }
    }

    private smoothLink?: SmoothRotationLink;
    private wrappedShipRotation = false;

    /**
     * Whether this graphic is a ship's, whose headings follow the Smooth
     * ship rotation enhancement (smooth_rotation.ts) on every layer
     * together; otherwise (projectiles, asteroids, planets) the nearer
     * frame is rotated by the remainder. Set whenever the graphic is
     * handed to an entity (it may be pooled), once built.
     */
    get shipRotation(): boolean {
        return this.wrappedShipRotation;
    }

    set shipRotation(ship: boolean) {
        if (ship && !this.smoothLink && this.built) {
            const layers = [];
            for (const [name, sprite] of this.sprites) {
                const textures = sprite.frameTextures;
                // A shield image that doesn't turn has no in-betweens, and
                // the layers are only smoothed if all of them have.
                if (textures && !sprite.fixedFrame) {
                    layers.push({
                        name, image: sprite.animationImage, textures,
                    });
                }
            }
            // Every ship's in-betweens are warped from the nearer frame
            // only, so fine detail stays as crisp as a sheet frame
            // (smooth_rotation.ts SmoothRotationOptions; Matthew
            // 2026-12-16, after the Manticore's dome, 2026-12-13).
            this.smoothLink = new SmoothRotationLink(layers,
                { sources: 'nearer' });
        }
        this.wrappedShipRotation = ship;
        for (const [name, sprite] of this.sprites) {
            sprite.rotationStyle = ship ? 'ship' : 'residual';
            sprite.layerName = name;
            sprite.smoothLink = ship ? this.smoothLink : undefined;
        }
        this.rotation = this.wrappedRotation;
    }

    /** The 3D model drawn in place of the sheets, if there is one
     * (display/models). ModelDrawSystem draws it. */
    model?: ModelGraphic;

    /** How far through its animation the entity is, for its model to move
     * smoothly: the systems that step the sheet through its frames or sets
     * say so here. */
    clipPosition?: ClipPosition;

    /**
     * Draws this from a 3D model instead of its sheets, or from its sheets
     * again if `source` is undefined. Set whenever the graphic is handed to
     * an entity, once built.
     * @param allLit see {@link ModelGraphic}.
     */
    setModel(library: ModelLibrary | undefined,
        source: ModelSource | undefined, allLit: boolean) {
        if (source === this.model?.source) {
            return;
        }
        this.model?.hide();
        this.model = library && source && this.sprites.has('baseImage')
            ? new ModelGraphic(library, source, this.sprites, allLit)
            : undefined;
    }

    get rotation() {
        return this.wrappedRotation;
    }

    set rotation(angle: number) {
        this.wrappedRotation = angle;
        for (const sprite of this.sprites.values()) {
            sprite.rotation = angle;
        }
    }

    get progress() {
        return this.wrappedProgress;
    }

    set progress(progress: number) {
        progress = Math.min(1, Math.max(0, progress));
        this.clipPosition = { clip: 'loop', phase: progress };
        for (const sprite of this.sprites.values()) {
            sprite.rotation = 0;
            sprite.frame = Math.min(sprite.frames - 1,
                Math.floor(progress * sprite.frames));
        }
    }
}
