import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import type { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { AnimationGraphicComponent } from './animation_graphic_plugin.js';
import { sharedModelLibrary } from './models/model_library.js';
import { WorldLayer } from './stage_resource.js';
import { Starfield, takeStarfield } from './starfield_plugin.js';

/** A rectangle in app-stage (= app.screen) coordinates. */
export interface ScreenRect {
    x: number, y: number, width: number, height: number,
}

/**
 * A flat sheet over the whole screen but `hole`: the jump's white-out
 * (jump_fade_plugin.ts JumpFadeOverlay) and, in the space background's
 * colour, the backdrop of the hyperspace layer below. The hole is the
 * status bar's rectangle, which the reference engine never covers (the
 * arrival frame of the 2026-11-28 jumpflash recording is white across
 * the play area, x 0-639 of the 832 px window, while the bar beside it
 * keeps its normal luma). Below the bar, on a screen taller than it, is
 * space, and is covered (a GUESS: the reference window was no taller
 * than its bar). Redrawn only when the geometry changes.
 */
export class ScreenCover extends PIXI.Graphics {
    private geometryKey = '';
    /** The rectangle left uncovered, as last drawn (for specs). */
    hole: ScreenRect | undefined;

    constructor(readonly color: PIXI.ColorSource = 0xffffff) {
        super();
    }

    cover(screen: { width: number, height: number }, hole?: ScreenRect) {
        const key = hole
            ? `${screen.width},${screen.height},${hole.x},${hole.y},`
                + `${hole.width},${hole.height}`
            : `${screen.width},${screen.height}`;
        if (key === this.geometryKey) {
            return;
        }
        this.geometryKey = key;
        this.hole = hole && { ...hole };
        this.clear();
        this.beginFill(this.color);
        this.drawRect(0, 0, screen.width, screen.height);
        if (hole) {
            this.beginHole();
            this.drawRect(hole.x, hole.y, hole.width, hole.height);
            this.endHole();
        }
        this.endFill();
    }
}

/** The layer's name on the app stage, which is where it is found. */
const JUMP_STARFIELD_NAME = 'JumpStarfield';

/**
 * The longest step the layer's clock takes in one ticker frame. The
 * destination's load runs on the same main thread, so a frame can stall
 * for a good while; the ship coasting a whole stall's distance at once
 * would read as a jump cut.
 */
const MAX_STEP_MS = 50;

/**
 * IN HYPERSPACE: what a hyperjump shows between the departure and the
 * destination's first frame (Matthew, 2026-11-28: "show them moving on a
 * starfield during loading instead of white for many frames"). The
 * original needs no such thing, since its destination is up a frame after
 * the departure: it draws ONE white frame between the two and nothing
 * else (reference "The hyperspace white flash", 2026-11-28). NovaJS's
 * destination takes about a second to load, so the player's ship keeps
 * flying, centred, along its departure heading at its exit speed, over
 * the stars of the system it left, until the destination is ready; then
 * the one white frame, then the destination (JumpFadeSystem).
 *
 * Like the white overlay it lives on the PIXI app's ROOT STAGE, owned by
 * neither display world: the one it left is torn down under it and the
 * one it goes to is built under it. Its own ticker listener moves it,
 * since no display world steps for most of the load. It is drawn from:
 *
 *  - the departing world's own Starfield, taken over whole
 *    (takeStarfield): the same stars, parallax and murk dimming, so the
 *    hand-over cannot pop;
 *  - a copy of the player ship's sprites as last drawn (each layer's
 *    current texture, i.e. its current frame, blend mode and alpha,
 *    engine glow included) at the same screen point;
 *  - the system's background colour behind, and its murk haze over, them.
 *
 * Display-only: it reads the display world as it stands and never
 * touches the simulation.
 */
export class JumpStarfield extends PIXI.Container {
    readonly backdrop: ScreenCover;
    readonly ship: PIXI.Container;
    private readonly haze?: ScreenCover;
    private shipPosition: Position;
    private ticker?: PIXI.Ticker;

    constructor(private readonly app: PIXI.Application,
        private readonly hole: ScreenRect | undefined,
        readonly stars: Starfield | undefined,
        ship: PIXI.Container | undefined,
        position: Position,
        readonly velocity: Vector,
        background: PIXI.ColorSource,
        hazeAlpha: number) {
        super();
        this.name = JUMP_STARFIELD_NAME;
        this.eventMode = 'none';
        this.backdrop = new ScreenCover(background);
        this.addChild(this.backdrop);
        if (stars) {
            this.addChild(stars.container);
        }
        this.ship = ship ?? new PIXI.Container();
        this.addChild(this.ship);
        if (hazeAlpha > 0) {
            this.haze = new ScreenCover(background);
            this.haze.alpha = hazeAlpha;
            this.addChild(this.haze);
        }
        this.shipPosition = position;
        this.coverScreen();
        this.stars?.draw(this.shipPosition);
        const ticker = app.ticker;
        if (ticker) {
            this.ticker = ticker;
            ticker.add(this.onTick, this);
        }
    }

    /** Where the ship is now, in the departed system's coordinates. */
    get shipAt(): Position {
        return this.shipPosition;
    }

    private coverScreen() {
        this.backdrop.cover(this.app.screen, this.hole);
        this.haze?.cover(this.app.screen, this.hole);
    }

    private onTick() {
        this.advance(this.ticker?.deltaMS ?? 0);
    }

    /** Moves the ship on by `deltaMs` of coasting and scrolls the stars. */
    advance(deltaMs: number) {
        if (this.destroyed) {
            return;
        }
        const dt = Math.min(Math.max(deltaMs, 0), MAX_STEP_MS) / 1000;
        this.shipPosition = new Position(
            this.shipPosition.x + this.velocity.x * dt,
            this.shipPosition.y + this.velocity.y * dt);
        this.coverScreen();
        this.stars?.draw(this.shipPosition);
    }

    override destroy() {
        this.ticker?.remove(this.onTick, this);
        this.ticker = undefined;
        this.parent?.removeChild(this);
        // Sprites and geometry only: every texture here is the shared
        // sprite-sheet cache's, or borrowed from a 3D model's pictures.
        super.destroy({ children: true });
    }
}

/** The layer on `app`'s stage, if a hyperjump is in flight. */
export function jumpStarfield(app: PIXI.Application):
    JumpStarfield | undefined {
    const existing = app.stage.getChildByName(JUMP_STARFIELD_NAME);
    return existing instanceof JumpStarfield ? existing : undefined;
}

/** Takes the layer down; whether there was one. */
export function dropJumpStarfield(app: PIXI.Application): boolean {
    const layer = jumpStarfield(app);
    if (!layer) {
        return false;
    }
    layer.destroy();
    return true;
}

/**
 * A copy of the ship's graphic as it was last drawn, at the same point on
 * the app stage. Undefined when it has none on screen.
 *
 * `add` is the graphic's additive companion (AnimationGraphic.addContainer:
 * engine glow, running lights, weapon flash), which lives in its own space
 * layer so every ship's glows batch together. It shares the hull
 * container's position, scale and alpha, so its sprites are copied into
 * the same stand-in after the hull's: hull then glow, as one ship.
 *
 * The ship is gone long before the copy, and the pictures of its 3D model go
 * with it. `borrow` keeps one until the function it returns is called, which
 * is when the copy's sprite is destroyed (ModelLibrary.borrow).
 */
export function copyShip(graphic: PIXI.Container | undefined,
    add?: PIXI.Container,
    borrow?: (texture: PIXI.Texture) => (() => void) | undefined):
    PIXI.Container | undefined {
    if (!graphic || graphic.destroyed || !graphic.parent) {
        return undefined;
    }
    const ship = new PIXI.Container();
    ship.name = 'JumpStarfieldShip';
    const copySprites = (from: PIXI.Container) => {
        for (const child of from.children) {
            if (!(child instanceof PIXI.Sprite)) {
                continue;
            }
            const sprite = new PIXI.Sprite(child.texture);
            const giveBack = borrow?.(child.texture);
            if (giveBack) {
                sprite.once('destroyed', giveBack);
            }
            sprite.anchor.copyFrom(child.anchor);
            sprite.position.copyFrom(child.position);
            sprite.scale.copyFrom(child.scale);
            sprite.rotation = child.rotation;
            sprite.alpha = child.alpha;
            sprite.visible = child.visible;
            sprite.tint = child.tint;
            sprite.blendMode = child.blendMode;
            ship.addChild(sprite);
        }
    };
    copySprites(graphic);
    if (add && !add.destroyed) {
        copySprites(add);
    }
    ship.alpha = graphic.alpha;
    ship.visible = graphic.visible;
    ship.rotation = graphic.rotation;
    ship.scale.copyFrom(graphic.scale);
    const at = graphic.getGlobalPosition();
    ship.position.set(at.x, at.y);
    return ship;
}

/**
 * Puts the hyperspace layer up for `world`'s local player, `uuid`, who
 * has just left it: the moment the simulation removed the ship, before
 * the display world drops its entity (a frame's events are applied before
 * its removals), so the ship's graphic and motion are as last drawn.
 * `hole` is the status bar's rectangle, which it leaves uncovered. It
 * goes on top of the app stage; the caller orders the white overlay and
 * the bar's stand-in above it.
 */
export function startJumpStarfield(app: PIXI.Application, world: World,
    uuid: string, hole: ScreenRect | undefined): JumpStarfield {
    dropJumpStarfield(app);
    const entity = world.entities.get(uuid);
    const movement = entity?.components.get(MovementStateComponent);
    const graphic = entity?.components.get(AnimationGraphicComponent);
    const haze = world.resources.get(WorldLayer)?.getChildByName('MurkHaze');
    const layer = new JumpStarfield(app, hole, takeStarfield(world),
        copyShip(graphic?.container, graphic?.addContainer,
            texture => sharedModelLibrary()?.borrow(texture)),
        movement ? new Position(movement.position.x, movement.position.y)
            : new Position(0, 0),
        movement?.velocity ?? new Vector(0, 0),
        app.renderer?.background?.color ?? 0x000000,
        haze?.visible ? haze.alpha : 0);
    app.stage.addChild(layer);
    return layer;
}
