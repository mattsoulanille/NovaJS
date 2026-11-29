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
import seedrandom from 'seedrandom';
const { alea } = seedrandom;
import { DisplayAssetDataResource } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { ResizeEvent, ResizeSystem, WorldScreenSize } from "./screen_size_plugin.js";
import { WorldLayer } from "./stage_resource.js";
import { texturesFromFrames } from "./textures_from_frames.js";

const STAR_ID = "nova:700";

/**
 * Uniform spatial grid resolution over [-BOUNDARY, +BOUNDARY]^2.
 * Each star's screen-independent anchor `position / (1 - factor)` lies in
 * [-BOUNDARY, +BOUNDARY], so indexing stars into a fixed grid makes
 * construction O(N) and `resize()` O(1) — avoiding RBush's O(N²) quickselect
 * degeneration when `StarfieldResize` re-loaded STR-sorted stars on frame 1.
 */
const GRID_SIZE = 32;
const GRID_SPAN = 2 * BOUNDARY;
const CELL_SIZE = GRID_SPAN / GRID_SIZE;

interface StarfieldArgs {
    textures: PIXI.Texture[],
    density: number,
    positionFactorRange: [number, number],
    seed?: string,
}

interface Star {
    texture: PIXI.Texture,
    /** Lazily materialized when the star first enters the viewport. */
    sprite: PIXI.Sprite | undefined,
    /** Cached alpha set by `dim()`, applied when the sprite is created or live. */
    alpha: number,
    position: Vector,
    factor: number,
    /** The draw() generation that last found this star on screen. */
    seen: number,
}

function gridCellIndex(coord: number): number {
    const idx = Math.floor((coord + BOUNDARY) / CELL_SIZE);
    if (idx < 0) return 0;
    if (idx >= GRID_SIZE) return GRID_SIZE - 1;
    return idx;
}

export class Starfield {
    private textures: PIXI.Texture[];
    private positionFactorRange: [number, number];
    private maxFactor: number;
    container = new PIXI.Container();
    private allStars: Star[] = [];
    private cells: Star[][];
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
        this.maxFactor = Math.min(0.999, Math.max(
            positionFactorRange[0], positionFactorRange[1]));
        this.container.addChild(this.graphics);
        const count = density * (2 * BOUNDARY) ** 2;
        this.container.name = 'Starfield';

        this.cells = Array.from({ length: GRID_SIZE * GRID_SIZE }, () => []);
        this.random = alea(seed ?? 'stars');
        for (let i = 0; i < count; i++) {
            const star = this.makeStar();
            this.allStars.push(star);
            const inv = 1 / (1 - star.factor);
            const col = gridCellIndex(star.position.x * inv);
            const row = gridCellIndex(star.position.y * inv);
            this.cells[row * GRID_SIZE + col]!.push(star);
        }

        this.fudge = this.textures.length > 0
            ? Math.max(...this.textures.map(t => Math.max(t.width, t.height))) + 1
            : 1;
    }

    private sampleRange(min: number, max: number) {
        return this.random() * (max - min) + min
    }

    private makeStar(): Star {
        const texture = this.textures[
            Math.floor(this.random() * this.textures.length)];
        // Tracker issue: stars with a larger parallax factor are packed
        // into a smaller square, so density is not uniform across layers.
        const factor = this.sampleRange(...this.positionFactorRange);

        const maxDistance = BOUNDARY * (1 - factor);

        const position = new Vector(
            this.sampleRange(-maxDistance, maxDistance),
            this.sampleRange(-maxDistance, maxDistance),
        );

        return {
            texture,
            sprite: undefined,
            alpha: 1,
            position,
            factor,
            seen: -1,
        }
    }

    draw(shipPos: Vector) {
        const { x, y } = shipPos;
        const halfW = this.screen.width / 2;
        const halfH = this.screen.height / 2;
        // A star at (px, py) with factor f is on screen iff
        //   |px + x * (f - 1)| <= halfW  <=>  |px / (1 - f) - x| <= halfW / (1 - f).
        // Using maxFactor gives a conservative screen-independent cell window.
        const searchHalfX = halfW / (1 - this.maxFactor);
        const searchHalfY = halfH / (1 - this.maxFactor);
        const minCol = gridCellIndex(x - searchHalfX);
        const maxCol = gridCellIndex(x + searchHalfX);
        const minRow = gridCellIndex(y - searchHalfY);
        const maxRow = gridCellIndex(y + searchHalfY);

        const generation = ++this.generation;
        const nowVisible: Star[] = [];
        for (let row = minRow; row <= maxRow; row++) {
            const rowOffset = row * GRID_SIZE;
            for (let col = minCol; col <= maxCol; col++) {
                const cell = this.cells[rowOffset + col]!;
                for (let i = 0; i < cell.length; i++) {
                    const star = cell[i]!;
                    const scale = star.factor - 1;
                    const sx = star.position.x + x * scale;
                    const sy = star.position.y + y * scale;
                    if (sx >= -halfW && sx <= halfW && sy >= -halfH && sy <= halfH) {
                        star.seen = generation;
                        let sprite = star.sprite;
                        if (!sprite) {
                            sprite = new PIXI.Sprite(star.texture);
                            sprite.alpha = star.alpha;
                            star.sprite = sprite;
                        }
                        sprite.position.x = sx;
                        sprite.position.y = sy;
                        if (sprite.parent !== this.container) {
                            this.container.addChild(sprite);
                        }
                        nowVisible.push(star);
                    }
                }
            }
        }
        // Detach stars that left the screen since the last frame.
        for (const star of this.visibleStars) {
            if (star.seen !== generation && star.sprite) {
                this.container.removeChild(star.sprite);
            }
        }
        this.visibleStars = nowVisible;
    }

    /**
     * Sets each star's alpha from its parallax depth factor. Used by murk to
     * dim the starfield: a higher factor reads as deeper in the background,
     * so those stars fade more under dust.
     */
    dim(alphaFor: (factor: number) => number) {
        for (let i = 0; i < this.allStars.length; i++) {
            const star = this.allStars[i]!;
            const alpha = alphaFor(star.factor);
            star.alpha = alpha;
            if (star.sprite) {
                star.sprite.alpha = alpha;
            }
        }
    }

    resize(width: number, height: number) {
        this.screen.width = width + this.fudge * 2;
        this.screen.height = height + this.fudge * 2;
        this.container.position.x = this.screen.width / 2 - this.fudge;
        this.container.position.y = this.screen.height / 2 - this.fudge;

        // The next draw() re-attaches whatever the resized screen shows.
        for (const star of this.visibleStars) {
            if (star.sprite) {
                this.container.removeChild(star.sprite);
            }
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
