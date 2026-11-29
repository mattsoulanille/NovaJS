// The system boundary should probably not be defined in position.ts.
// This is the distance from the center of the system to the boundary.
// The system width and height are both 2*BOUNDARY
import { BOUNDARY } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent, MovementSystem } from "nova_ecs/plugins/movement_plugin";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import type { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import RBush, { BBox } from "rbush";
import seedrandom from 'seedrandom';
const { alea } = seedrandom;
import { DisplayAssetDataResource } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { ResizeEvent, ResizeSystem, WorldScreenSize } from "./screen_size_plugin.js";
import { WorldLayer } from "./stage_resource.js";
import { texturesFromFrames } from "./textures_from_frames.js";

const STAR_ID = "nova:700";

interface StarfieldArgs {
    textures: PIXI.Texture[],
    density: number,
    positionFactorRange: [number, number],
    seed?: string,
}

interface Star extends BBox {
    sprite: PIXI.Sprite,
    position: Vector,
    factor: number,
    /** The draw() generation that last found this star on screen. */
    seen: number,
}

export class Starfield {
    private textures: PIXI.Texture[];
    private positionFactorRange: [number, number];
    container = new PIXI.Container();
    private rbush = new RBush<Star>();
    private screen = { width: 100, height: 100 };
    private graphics = new PIXI.Graphics();
    private fudge: number;
    private random: () => number;
    /**
     * Stars currently on screen — the only ones attached to the
     * container. Every star used to be a permanent (mostly hidden)
     * child, which made PIXI walk all ~8000 of them per frame in
     * render, updateTransform and the cursor plugin's modal-shield
     * scan; keeping the display list to the visible few hundred is
     * what makes the starfield cheap.
     */
    private visibleStars: Star[] = [];
    private generation = 0;

    constructor({ textures, density, positionFactorRange, seed }: StarfieldArgs) {
        this.textures = textures;
        this.positionFactorRange = positionFactorRange;
        this.container.addChild(this.graphics);
        const count = density * (2 * BOUNDARY) ** 2;
        this.container.name = 'Starfield';

        this.random = alea(seed ?? 'stars');
        for (let i = 0; i < count; i++) {
            this.rbush.insert(this.makeStar());
        }

        this.fudge = Math.max(
            ...this.textures.map(t => Math.max(t.width, t.height))) + 1;
    }

    private sampleRange(min: number, max: number) {
        return this.random() * (max - min) + min
    }

    private makeStar(): Star {
        const texture = this.textures[
            Math.floor(this.random() * this.textures.length)];
        const sprite = new PIXI.Sprite(texture);
        // Tracker issue: stars with a larger parallax factor are packed
        // into a smaller square, so density is not uniform across layers.
        const factor = this.sampleRange(...this.positionFactorRange);

        const maxDistance = BOUNDARY * (1 - factor);

        const position = new Vector(
            this.sampleRange(-maxDistance, maxDistance),
            this.sampleRange(-maxDistance, maxDistance),
        );

        return {
            ...this.getBBox(position, factor),
            position,
            sprite,
            factor,
            seen: -1,
        }
    }

    private getBBox(position: Vector, factor: number): BBox {
        // Sprite position when shipPos === spritePos.
        // Given: spritePos = pos + shipPos * factor
        // And:   ship === sprite
        // Then:  spritePos = pos / (1 - factor)
        const spritePos = position.scale(1 / (1 - factor));

        // Hitbox size scales depending on factor and screen size.
        // Start the ship at the star and move to where the star is at the edge.
        // Then the bbox radius is how far from that star a star with factor 0 would be,
        // since that's where we're testing the collision from.
        // Let everything start at the origin.
        // Then, we can solve for starPos to get distance from a star with factor 0:
        //     starPos = shipPos * factor
        //     shipPos - starPos = screenWidth / 2
        //     shipPos * (1 - factor) = screenWidth / 2
        //     shipPos = screenWidth / (2 * (1 - factor))
        //     starPos = factor * screenWidth / (2 * (1 - factor))

        const hitboxX = factor * this.screen.width / (2 * (1 - factor));
        const hitboxY = factor * this.screen.height / (2 * (1 - factor));
        return {
            minX: spritePos.x - hitboxX,
            minY: spritePos.y - hitboxY,
            maxX: spritePos.x + hitboxX,
            maxY: spritePos.y + hitboxY,
        }
    }

    draw(shipPos: Vector) {
        const { x, y } = shipPos;
        const screenBBox: BBox = {
            minX: x - this.screen.width / 2,
            minY: y - this.screen.height / 2,
            maxX: x + this.screen.width / 2,
            maxY: y + this.screen.height / 2,
        }

        const generation = ++this.generation;
        const nowVisible = this.rbush.search(screenBBox);
        for (const star of nowVisible) {
            star.seen = generation;
        }
        // Detach stars that left the screen since the last frame.
        for (const star of this.visibleStars) {
            if (star.seen !== generation) {
                this.container.removeChild(star.sprite);
            }
        }
        this.visibleStars = nowVisible;

        for (const star of nowVisible) {
            const spritePos = star.position
                .add(shipPos.scale(star.factor))
                .subtract(shipPos);

            star.sprite.position.x = spritePos.x;
            star.sprite.position.y = spritePos.y;
            if (star.sprite.parent !== this.container) {
                this.container.addChild(star.sprite);
            }
        }
    }

    /**
     * Sets each star's alpha from its parallax depth factor. Used by murk to
     * dim the starfield: a higher factor reads as deeper in the background,
     * so those stars fade more under dust.
     */
    dim(alphaFor: (factor: number) => number) {
        for (const star of this.rbush.all()) {
            star.sprite.alpha = alphaFor(star.factor);
        }
    }

    resize(width: number, height: number) {
        this.screen.width = width + this.fudge * 2;
        this.screen.height = height + this.fudge * 2;
        this.container.position.x = this.screen.width / 2 - this.fudge;
        this.container.position.y = this.screen.height / 2 - this.fudge;

        const stars = this.rbush.all();
        this.rbush.clear();
        for (const star of stars) {
            const bbox = this.getBBox(star.position, star.factor);
            star.minX = bbox.minX;
            star.minY = bbox.minY;
            star.maxX = bbox.maxX;
            star.maxY = bbox.maxY;
        }
        this.rbush.load(stars);
        // The next draw() re-attaches whatever the resized screen shows.
        for (const star of this.visibleStars) {
            this.container.removeChild(star.sprite);
        }
        this.visibleStars = [];

        // this.graphics.clear();
        // this.graphics.lineStyle(1, 0xff0000, 0.5);
        // this.graphics.drawRect(-this.screen.width / 2, -this.screen.height / 2, this.screen.width, this.screen.height);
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

export function starfield({ density = 0.00002,
    positionFactorRange = [0, 0.5] as [number, number] } = {}): Plugin {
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
