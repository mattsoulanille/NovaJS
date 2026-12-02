import { Vector } from "nova_ecs/datatypes/vector";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent, MovementSystem } from "nova_ecs/plugins/movement_plugin";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import type { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import seedrandom from 'seedrandom';
const { alea } = seedrandom;
import { enhancementEnabled, onEnhancementsChanged } from "../enhancements.js";
import { DisplayAssetDataResource } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { ResizeEvent, ResizeSystem, WorldScreenSize } from "./screen_size_plugin.js";
import { DEFAULT_STAR_DENSITY_PER_MP, starDensityPerPixel } from "./star_density.js";
import { onStarDensityChanged, starDensityPerMp } from "./star_density_setting.js";
import { WorldLayer } from "./stage_resource.js";
import { texturesFromFrames } from "./textures_from_frames.js";

const STAR_ID = "nova:700";

/**
 * The default stars per square pixel of the view: the WINDOWED original's
 * density (display/star_density.ts; Matthew 2026-11-30). Players move it
 * with Preferences > Display "Star density".
 */
export const STAR_DENSITY = starDensityPerPixel(DEFAULT_STAR_DENSITY_PER_MP);

/**
 * The range of a star's parallax factor: it moves on screen at
 * `1 - factor` of the ship's speed. Measured on the original: 0.65-1.0 of
 * the ship's speed, spread evenly in between (no discrete layers).
 */
export const STAR_FACTOR_RANGE: [number, number] = [0, 0.35];

/**
 * The world-anchored field's depth slices: each slice's stars are dealt
 * per CELL-sized square of that slice's parallax plane, with speeds spread
 * evenly across the slice, so the speeds stay continuous.
 */
const ANCHORED_SLICES = 16;
/** The side of a world-anchored cell, in parallax-plane pixels. */
const ANCHORED_CELL = 1024;
/** Cells kept beyond the ones on screen before the cache is pruned. */
const ANCHORED_CACHE_LIMIT = 2048;

interface StarfieldArgs {
    textures: PIXI.Texture[],
    /** Stars per square pixel of the view. */
    density: number,
    positionFactorRange: [number, number],
    seed?: string,
    /**
     * true: stars anchored in the world (the "Fixed starfield"
     * enhancement, the default); false: the original's wrapping field.
     */
    anchored?: boolean,
}

export interface Star {
    sprite: PIXI.Sprite,
    factor: number,
    /** Wrapping field: where the star sits, as fractions of the field. */
    u: number,
    v: number,
    /** Wrapping field: seeds the star's new place along an edge each lap. */
    key: number,
    /** World-anchored field: the star's place on its parallax plane. */
    ax: number,
    ay: number,
    /** World-anchored field: draw() generation that last marked this star visible. */
    seen?: number,
}

interface AnchoredCell {
    stars: Star[],
    /** The draw() generation that last looked at this cell. */
    seen: number,
}

/**
 * Packs `(slice, cx, cy)` into an exact IEEE-754 integer key (36 bits: 4-bit
 * slice + 16-bit cx + 16-bit cy) so anchored cell lookups allocate zero strings.
 */
function anchoredCellKey(slice: number, cx: number, cy: number): number {
    const coord = (((cx & 0xffff) << 16) | (cy & 0xffff)) >>> 0;
    return slice * 0x100000000 + coord;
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
 * The space view's starfield: the original's look (measured,
 * docs/reference_experiments.md "Starfield (starfield)"): spïn 700's 16
 * sprites picked evenly with no link to depth, each star moving at
 * `1 - factor` of the ship's speed with the factors spread evenly over
 * the range (0.65-1.0 of the ship's speed), drawn on whole pixels,
 * `density` stars per square pixel of the view. Two ways to place them:
 *
 * - **World-anchored** (`anchored`, the "Fixed starfield" enhancement,
 *   ON by default; Matthew 2026-11-30: "I prefer that stars are consistent
 *   across the whole system and don't change as you fly around"): the same
 *   place in a system always shows the same stars. Each star has a fixed
 *   place `a` on its parallax plane and is drawn at `a - ship * speed`;
 *   the planes are cut into ANCHORED_SLICES depth slices and
 *   ANCHORED_CELL squares, and each cell's stars are dealt from a
 *   generator seeded by the system, the slice and the cell, so they are
 *   the same every visit (and the field is infinite and evenly dense).
 * - **Wrapping** (the enhancement OFF: the original): a fixed set of stars
 *   on a field the size of the view that WRAPS at its edges. A star that
 *   leaves one edge comes back in at the opposite one, with the same speed
 *   and sprite, at a NEW place along that edge (measured: the original
 *   re-places it at random along the edge, after a few hidden pixels).
 *   Along x the star is at `u * W - x * speed` taken modulo W, the number
 *   of whole laps picking (by a hash) where along y it re-enters, and the
 *   same the other way.
 *
 * Both are pure functions of the ship's position (and the density), so a
 * jump's coasting layer (jump_starfield.ts) can keep drawing them.
 */
export class Starfield {
    private textures: PIXI.Texture[];
    private positionFactorRange: [number, number];
    private density: number;
    private anchored: boolean;
    private seed: string;
    container = new PIXI.Container();
    private screen = { width: 100, height: 100 };
    private fudge: number;
    private alphaFor: ((factor: number) => number) | undefined;
    private generation = 0;

    // The wrapping field.
    /**
     * Every star made so far, in the order the seeded generator made them;
     * the first `count` are shown. A bigger view makes more (the same
     * first ones), a smaller one hides the rest.
     */
    private allStars: Star[] = [];
    private count = 0;
    private random: () => number;

    // The world-anchored field.
    private cells = new Map<number, AnchoredCell>();
    /** Double-buffered visible star lists (swapped each frame, zero allocs). */
    private visibleStars: Star[] = [];
    private nextVisibleStars: Star[] = [];

    constructor({ textures, density, positionFactorRange, seed,
        anchored = true }: StarfieldArgs) {
        this.textures = textures;
        this.positionFactorRange = positionFactorRange;
        this.density = density;
        this.anchored = anchored;
        this.seed = seed ?? 'stars';
        this.container.name = 'Starfield';
        this.random = alea(this.seed);
        this.fudge = this.textures.length > 0
            ? Math.max(...this.textures.map(t => Math.max(t.width, t.height))) + 1
            : 1;
    }

    /** Whether the stars are anchored in the world (else they wrap). */
    get isAnchored(): boolean {
        return this.anchored;
    }

    /** Stars per square pixel of the view. */
    get starDensity(): number {
        return this.density;
    }

    /** The stars on the field: wrapping, all of them; world-anchored, the
     * ones the last draw() put on screen. */
    get stars(): readonly Readonly<Star>[] {
        return this.anchored ? this.visibleStars
            : this.allStars.slice(0, this.count);
    }

    private sampleRange(min: number, max: number) {
        return this.random() * (max - min) + min
    }

    private newSprite(texture: PIXI.Texture, factor: number) {
        const sprite = new PIXI.Sprite(texture);
        sprite.alpha = this.alphaFor ? this.alphaFor(factor) : 1;
        return sprite;
    }

    private makeStar(): Star {
        const texture = this.textures[
            Math.floor(this.random() * this.textures.length)]!;
        const factor = this.sampleRange(...this.positionFactorRange);
        const u = this.random();
        const v = this.random();
        const key = Math.floor(this.random() * 4294967296) | 0;
        return { sprite: this.newSprite(texture, factor), u, v, factor, key,
            ax: 0, ay: 0 };
    }

    /** Takes every star off the container and forgets the anchored cells. */
    private detachAll() {
        this.container.removeChildren();
        this.visibleStars.length = 0;
        this.nextVisibleStars.length = 0;
        this.cells.clear();
    }

    /** Switches between the world-anchored and the wrapping field. */
    setAnchored(anchored: boolean) {
        if (anchored === this.anchored) {
            return;
        }
        this.anchored = anchored;
        this.detachAll();
        this.updateCount();
    }

    /** Changes the density (stars per square pixel); the next draw()
     * shows the new field. */
    setDensity(density: number) {
        if (density === this.density) {
            return;
        }
        this.density = density;
        this.detachAll();
        this.updateCount();
    }

    draw(shipPos: Vector) {
        if (this.anchored) {
            this.drawAnchored(shipPos);
        } else {
            this.drawWrapping(shipPos);
        }
    }

    private drawWrapping(shipPos: Vector) {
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

    /** The stars of one world-anchored cell, dealt once and cached. */
    private anchoredCell(slice: number, cx: number, cy: number): AnchoredCell {
        const key = anchoredCellKey(slice, cx, cy);
        let cell = this.cells.get(key);
        if (cell) {
            return cell;
        }
        const random = alea(`${this.seed}:${slice}:${cx}:${cy}`);
        const [f0, f1] = this.positionFactorRange;
        const sliceWidth = (f1 - f0) / ANCHORED_SLICES;
        const mean = this.density * ANCHORED_CELL * ANCHORED_CELL
            / ANCHORED_SLICES;
        const count = Math.floor(mean) + (random() < mean % 1 ? 1 : 0);
        const stars: Star[] = [];
        for (let i = 0; i < count; i++) {
            const texture = this.textures[
                Math.floor(random() * this.textures.length)]!;
            const factor = f0 + (slice + random()) * sliceWidth;
            const ax = (cx + random()) * ANCHORED_CELL;
            const ay = (cy + random()) * ANCHORED_CELL;
            stars.push({ sprite: this.newSprite(texture, factor), factor,
                u: 0, v: 0, key: 0, ax, ay, seen: 0 });
        }
        cell = { stars, seen: -1 };
        this.cells.set(key, cell);
        return cell;
    }

    private drawAnchored(shipPos: Vector) {
        const { width, height } = this.screen;
        const halfW = width / 2;
        const halfH = height / 2;
        const [f0, f1] = this.positionFactorRange;
        const sliceWidth = (f1 - f0) / ANCHORED_SLICES;
        // A star's speed differs from its slice's fastest by up to one
        // slice width, so its drift from the slice's plane is bounded.
        const marginX = Math.abs(shipPos.x) * sliceWidth + this.fudge;
        const marginY = Math.abs(shipPos.y) * sliceWidth + this.fudge;
        const generation = ++this.generation;
        const nextVisible = this.nextVisibleStars;
        nextVisible.length = 0;
        const container = this.container;
        for (let slice = 0; slice < ANCHORED_SLICES; slice++) {
            // The slice's fastest speed: every star in it is drawn at
            // a - ship * speed with speed in (top - sliceWidth, top].
            const top = 1 - (f0 + slice * sliceWidth);
            const cx0 = Math.floor((shipPos.x * top - halfW - marginX) / ANCHORED_CELL);
            const cx1 = Math.floor((shipPos.x * top + halfW + marginX) / ANCHORED_CELL);
            const cy0 = Math.floor((shipPos.y * top - halfH - marginY) / ANCHORED_CELL);
            const cy1 = Math.floor((shipPos.y * top + halfH + marginY) / ANCHORED_CELL);
            for (let cx = cx0; cx <= cx1; cx++) {
                for (let cy = cy0; cy <= cy1; cy++) {
                    const cell = this.anchoredCell(slice, cx, cy);
                    cell.seen = generation;
                    const cellStars = cell.stars;
                    for (let i = 0; i < cellStars.length; i++) {
                        const star = cellStars[i]!;
                        const speed = 1 - star.factor;
                        const sx = star.ax - shipPos.x * speed;
                        const sy = star.ay - shipPos.y * speed;
                        if (sx < -halfW || sx >= halfW
                            || sy < -halfH || sy >= halfH) {
                            continue;
                        }
                        // Whole pixels, like the original's.
                        const sprite = star.sprite;
                        sprite.position.x = Math.floor(sx);
                        sprite.position.y = Math.floor(sy);
                        if (sprite.parent !== container) {
                            container.addChild(sprite);
                        }
                        sprite.visible = true;
                        star.seen = generation;
                        nextVisible.push(star);
                    }
                }
            }
        }
        const prevVisible = this.visibleStars;
        for (let i = 0; i < prevVisible.length; i++) {
            const star = prevVisible[i]!;
            if (star.seen !== generation) {
                star.sprite.visible = false;
            }
        }
        // Swap double-buffered lists (zero array or Set allocation per frame).
        this.visibleStars = nextVisible;
        this.nextVisibleStars = prevVisible;
        if (this.cells.size > ANCHORED_CACHE_LIMIT) {
            for (const [key, cell] of this.cells) {
                if (cell.seen !== generation) {
                    const cellStars = cell.stars;
                    for (let i = 0; i < cellStars.length; i++) {
                        const sprite = cellStars[i]!.sprite;
                        if (sprite.parent === container) {
                            container.removeChild(sprite);
                        }
                    }
                    this.cells.delete(key);
                }
            }
        }
    }

    /**
     * Sets each star's alpha from its parallax depth factor (stars made
     * later get it too). Used by murk to dim the starfield.
     */
    dim(alphaFor: (factor: number) => number) {
        this.alphaFor = alphaFor;
        for (const star of this.allStars) {
            star.sprite.alpha = alphaFor(star.factor);
        }
        for (const cell of this.cells.values()) {
            for (const star of cell.stars) {
                star.sprite.alpha = alphaFor(star.factor);
            }
        }
    }

    /** The wrapping field's star count for the current size and density
     * (the anchored field shows none of those). */
    private updateCount() {
        const count = this.anchored ? 0 : Math.max(0, Math.round(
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

    resize(width: number, height: number) {
        this.screen.width = width + this.fudge * 2;
        this.screen.height = height + this.fudge * 2;
        this.container.position.x = Math.floor(this.screen.width / 2) - this.fudge;
        this.container.position.y = Math.floor(this.screen.height / 2) - this.fudge;
        this.updateCount();
    }
}

export const StarfieldResource = new Resource<Starfield>('Starfield');

/** Each live starfield's unsubscribe from the density / mode settings. */
const settingsSubscriptions = new WeakMap<Starfield, () => void>();

/**
 * Keeps `starfield` on the player's "Star density" (unless the plugin was
 * given a fixed density) and "Fixed starfield" settings, live.
 */
function followSettings(starfield: Starfield, followDensity: boolean) {
    const offDensity = followDensity
        ? onStarDensityChanged(perMp =>
            starfield.setDensity(starDensityPerPixel(perMp)))
        : () => undefined;
    const offMode = onEnhancementsChanged(() =>
        starfield.setAnchored(enhancementEnabled('enhFixedStarfield')));
    settingsSubscriptions.set(starfield, () => {
        offDensity();
        offMode();
    });
}

function unfollowSettings(starfield: Starfield) {
    settingsSubscriptions.get(starfield)?.();
    settingsSubscriptions.delete(starfield);
}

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
 * the stars again — and the container comes off the world layer. The
 * stars keep the density and mode they had (no more settings changes).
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
    unfollowSettings(starfield);
    starfield.container.parent?.removeChild(starfield.container);
    return starfield;
}

/** The missing-stars warning is said once per page, not per system. */
let warnedNoStars = false;

/**
 * The starfield plugin. With no `density` it follows the player's "Star
 * density" (Preferences > Display) live; it always follows the "Fixed
 * starfield" enhancement live.
 */
export function starfield({ density, positionFactorRange = STAR_FACTOR_RANGE }:
    { density?: number, positionFactorRange?: [number, number] } = {}): Plugin {
    return {
        name: 'Starfield',
        async build(world) {
            const displayAssets = world.resources.get(DisplayAssetDataResource);
            if (!displayAssets) {
                throw new Error('Expected DisplayAssetData resource to exist');
            }
            const worldLayer = world.resources.get(WorldLayer);
            if (!worldLayer) {
                throw new Error('Expected WorldLayer resource to exist');
            }
            const worldSize = world.resources.get(WorldScreenSize);

            let frames;
            try {
                ({ frames } = await displayAssets.data.SpriteSheetFrames.get(STAR_ID));
            } catch (e) {
                // A data set without the stars' rlëD (a total conversion
                // missing it, or plug-ins loaded without the stock Nova
                // Files): no starfield, not a world that fails to build.
                if (!warnedNoStars) {
                    warnedNoStars = true;
                    console.warn(`No starfield: rlëD ${STAR_ID} could not be loaded.`, e);
                }
                return;
            }
            const textures = texturesFromFrames(frames);
            const starfield = new Starfield({
                textures,
                density: density ?? starDensityPerPixel(starDensityPerMp()),
                positionFactorRange,
                seed: world.name,
                anchored: enhancementEnabled('enhFixedStarfield'),
            });
            followSettings(starfield, density === undefined);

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
            if (starfield) {
                unfollowSettings(starfield);
            }
            if (starfield && worldLayer) {
                worldLayer.removeChild(starfield.container);
            }
            world.resources.delete(StarfieldResource);
        }
    }
}
