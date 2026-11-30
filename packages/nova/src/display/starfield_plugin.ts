import { Vector } from "nova_ecs/datatypes/vector";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent, MovementSystem } from "nova_ecs/plugins/movement_plugin";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import type { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import seedrandom from 'seedrandom';
const { alea } = seedrandom;
import { DisplayAssetDataResource } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { ResizeEvent, ResizeSystem, WorldScreenSize } from "./screen_size_plugin.js";
import { WorldLayer } from "./stage_resource.js";
import { texturesFromFrames } from "./textures_from_frames.js";

const STAR_ID = "nova:700";

/**
 * Stars per square pixel of the (padded) view. Measured on the original
 * (docs/reference_experiments.md, "Starfield (starfield)"): about 20 stars
 * in its 1726x1080 play area at 1920x1080, 10-11 per megapixel.
 */
export const STAR_DENSITY = 11e-6;

/**
 * The range of a star's parallax factor: it moves on screen at
 * `1 - factor` of the ship's speed. Measured on the original: 0.65-1.0 of
 * the ship's speed, spread evenly in between (no discrete layers).
 */
export const STAR_FACTOR_RANGE: [number, number] = [0, 0.35];

interface StarfieldArgs {
    textures: PIXI.Texture[],
    /** Stars per square pixel of the view. */
    density: number,
    positionFactorRange: [number, number],
    seed?: string,
}

export interface Star {
    sprite: PIXI.Sprite,
    /** Where the star sits in the wrapped field, as fractions of its size. */
    u: number,
    v: number,
    factor: number,
    /** Seeds the star's new place along an edge each time it wraps. */
    key: number,
}

/**
 * A fraction in [0, 1) from two integers (a 32-bit mix): where a star
 * comes back in along the edge on its `lap`-th wrap.
 */
function hash01(key: number, lap: number) {
    let h = Math.imul(key ^ Math.imul(lap, 0x85ebca6b), 0xc2b2ae35);
    h ^= h >>> 16;
    h = Math.imul(h, 0x27d4eb2d);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
}

/**
 * The space view's starfield, drawn the way the original draws it: a fixed
 * set of stars on a field the size of the view that WRAPS at its edges. A
 * star that leaves one edge comes back in at the opposite one, with the
 * same speed and sprite, at a NEW place along that edge (measured: the
 * original re-places it at random along the edge, after a few hidden
 * pixels). Each star moves at `1 - factor` of the ship's speed. The view
 * always holds the same number of stars, `density` per square pixel of the
 * field (the view plus a margin of one star sprite on every side, so stars
 * wrap off screen).
 *
 * A star's place is a pure function of the ship's position (no per-frame
 * state): along x, `u * W - x * (1 - factor)` taken modulo W, the number of
 * whole laps picking (by a hash) where along y it re-enters, and the same
 * the other way. So the same position always shows the same stars and a
 * jump's coasting layer (jump_starfield.ts) can keep drawing them. Stars are
 * drawn on whole pixels, as the original's are.
 */
export class Starfield {
    private textures: PIXI.Texture[];
    private positionFactorRange: [number, number];
    private density: number;
    container = new PIXI.Container();
    /**
     * Every star made so far, in the order the seeded generator made them;
     * the first `count` are shown. A bigger view makes more (the same
     * first ones), a smaller one hides the rest.
     */
    private allStars: Star[] = [];
    private count = 0;
    private screen = { width: 100, height: 100 };
    private fudge: number;
    private random: () => number;
    private alphaFor: ((factor: number) => number) | undefined;

    constructor({ textures, density, positionFactorRange, seed }: StarfieldArgs) {
        this.textures = textures;
        this.positionFactorRange = positionFactorRange;
        this.density = density;
        this.container.name = 'Starfield';
        this.random = alea(seed ?? 'stars');
        this.fudge = this.textures.length > 0
            ? Math.max(...this.textures.map(t => Math.max(t.width, t.height))) + 1
            : 1;
    }

    /** The stars currently on the field. */
    get stars(): readonly Readonly<Star>[] {
        return this.allStars.slice(0, this.count);
    }

    private sampleRange(min: number, max: number) {
        return this.random() * (max - min) + min
    }

    private makeStar(): Star {
        const texture = this.textures[
            Math.floor(this.random() * this.textures.length)]!;
        const factor = this.sampleRange(...this.positionFactorRange);
        const u = this.random();
        const v = this.random();
        const key = Math.floor(this.random() * 4294967296) | 0;
        const sprite = new PIXI.Sprite(texture);
        sprite.alpha = this.alphaFor ? this.alphaFor(factor) : 1;
        return { sprite, u, v, factor, key };
    }

    draw(shipPos: Vector) {
        const { width, height } = this.screen;
        const halfW = width / 2;
        const halfH = height / 2;
        for (let i = 0; i < this.count; i++) {
            const star = this.allStars[i]!;
            const speed = 1 - star.factor;
            const x = star.u * width - shipPos.x * speed;
            const y = star.v * height - shipPos.y * speed;
            // Laps: how many times the star has wrapped across each edge.
            const lapX = Math.floor(x / width);
            const lapY = Math.floor(y / height);
            // A wrap across the left/right edges re-places it along y, a
            // wrap across the top/bottom along x (both while off screen).
            let sx = x - lapX * width + hash01(star.key ^ 0x5bd1e995, lapY) * width;
            let sy = y - lapY * height + hash01(star.key, lapX) * height;
            if (sx >= width) sx -= width;
            if (sy >= height) sy -= height;
            // Whole pixels, like the original's (and no sub-pixel blur).
            star.sprite.position.x = Math.floor(sx - halfW);
            star.sprite.position.y = Math.floor(sy - halfH);
        }
    }

    /**
     * Sets each star's alpha from its parallax depth factor. Used by murk to
     * dim the starfield: a higher factor reads as deeper in the background,
     * so those stars fade more under dust.
     */
    dim(alphaFor: (factor: number) => number) {
        this.alphaFor = alphaFor;
        for (const star of this.allStars) {
            star.sprite.alpha = alphaFor(star.factor);
        }
    }

    resize(width: number, height: number) {
        this.screen.width = width + this.fudge * 2;
        this.screen.height = height + this.fudge * 2;
        this.container.position.x = Math.floor(this.screen.width / 2) - this.fudge;
        this.container.position.y = Math.floor(this.screen.height / 2) - this.fudge;

        const count = Math.max(0, Math.round(
            this.density * this.screen.width * this.screen.height));
        while (this.allStars.length < count) {
            this.allStars.push(this.makeStar());
        }
        for (let i = 0; i < this.allStars.length; i++) {
            const sprite = this.allStars[i]!.sprite;
            if (i < count && sprite.parent !== this.container) {
                this.container.addChild(sprite);
            } else if (i >= count && sprite.parent === this.container) {
                this.container.removeChild(sprite);
            }
        }
        this.count = count;
    }
}

export const StarfieldResource = new Resource<Starfield>('Starfield');

// Module-level (not per `starfield()` call) so other systems can order
// against them; every starfield plugin instance shares them.
export const StarfieldSystem = new System({
    name: 'StarfieldSystem',
    args: [MovementStateComponent, StarfieldResource,
        PlayerShipSelector] as const,
    step(movementState, starfield) {
        starfield.draw(movementState.position);
    },
    // #156 pin (shared: *): after the extrapolated movement.
    after: [MovementSystem],
});

const StarfieldResize = new System({
    name: 'StarfieldResize',
    events: [ResizeEvent],
    args: [StarfieldResource, ResizeEvent, WorldScreenSize] as const,
    step(starfield, _resize, world) {
        // The starfield covers the WORLD view, so it follows the
        // world-logical viewport, not the (UI-scaled) event payload.
        starfield.resize(world.x, world.y);
    },
    // #156 pin (shared: WorldScreenSize): among the ResizeEvent handlers,
    // after the screen-size plugin's own.
    after: [ResizeSystem],
});

/**
 * Hands `world`'s starfield over to a new owner, which then draws and
 * destroys it: the jump's in-hyperspace layer (jump_starfield.ts) keeps
 * flying the departing ship over these very stars while the world they
 * belonged to is torn down. The world forgets it — its systems and its
 * resource go, so neither its teardown (SystemEnvironmentPlugin's
 * re-brightening, this plugin's removeChild) nor a late resize touches
 * the stars again — and the container comes off the world layer.
 * Undefined when the world has no starfield.
 */
export function takeStarfield(world: World): Starfield | undefined {
    const starfield = world.resources.get(StarfieldResource);
    if (!starfield) {
        return undefined;
    }
    world.removeSystem(StarfieldSystem);
    world.removeSystem(StarfieldResize);
    world.resources.delete(StarfieldResource);
    starfield.container.parent?.removeChild(starfield.container);
    return starfield;
}

export function starfield({ density = STAR_DENSITY,
    positionFactorRange = STAR_FACTOR_RANGE } = {}): Plugin {
    return {
        name: 'Starfield',
        async build(world) {
            const displayAssets = world.resources.get(DisplayAssetDataResource);
            if (!displayAssets) {
                throw new Error('Expected DisplayAssetData resource to exist');
            }
            // const app = world.resources.get(PixiAppResource);
            // if (!app) {
            //     throw new Error('Expected PixiApp resource to exist');
            // }
            const worldLayer = world.resources.get(WorldLayer);
            if (!worldLayer) {
                throw new Error('Expected WorldLayer resource to exist');
            }
            const worldSize = world.resources.get(WorldScreenSize);

            const { frames } = await displayAssets.data.SpriteSheetFrames.get(STAR_ID);
            const textures = texturesFromFrames(frames);
            const starfield = new Starfield({
                textures,
                density,
                positionFactorRange,
                seed: world.name,
            });

            //starfield.resize(app.screen.width, app.screen.height);
            starfield.resize(worldSize?.x ?? window.innerWidth,
                worldSize?.y ?? window.innerHeight);
            worldLayer.addChildAt(starfield.container, 0);
            world.resources.set(StarfieldResource, starfield);
            world.addSystem(StarfieldResize);
            world.addSystem(StarfieldSystem);
        },
        remove(world) {
            world.removeSystem(StarfieldResize);
            world.removeSystem(StarfieldSystem);

            const starfield = world.resources.get(StarfieldResource);
            const worldLayer = world.resources.get(WorldLayer);
            if (starfield && worldLayer) {
                worldLayer.removeChild(starfield.container);
            }
            world.resources.delete(StarfieldResource);
        }
    }
}
