import 'jasmine';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimePlugin, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { FinishJumpEvent } from '../nova_plugin/travel/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { AnimationGraphicComponent } from './animation_graphic_plugin.js';
import {
    addBelowJumpFade, getJumpVisual, jumpFadeCovering, JumpFadePlugin,
    resetJumpFade, setJumpVisual, whiteOutDeparture,
} from './jump_fade_plugin.js';
import { jumpStarfield } from './jump_starfield.js';
import { PixiAppResource } from './pixi_app_resource.js';
import { WorldLayer } from './stage_resource.js';
import { Starfield, StarfieldResource } from './starfield_plugin.js';

/**
 * The white-out overlay is owned by the PIXI app's root stage, not by any
 * display world, so it outlives the world that made it: a session that
 * exits to the title mid-jump leaves it up, and resetJumpFade (called from
 * browser.ts's teardownGame) is what takes it down (issue #30). Headless:
 * the app is a bare stage with a screen size; nothing is rendered (the
 * fixture's stub canvas only lets a PIXI.Graphics be constructed).
 */
describe('resetJumpFade', () => {
    beforeAll(() => installHeadlessPixi());

    const OVERLAY_NAME = 'JumpFadeOverlay';

    /** An app with the two things the plugin reads: a stage and a screen. */
    function app() {
        return {
            stage: new PIXI.Container(),
            screen: { width: 800, height: 600 },
        } as unknown as PIXI.Application;
    }
    const overlayOn = (a: PIXI.Application) =>
        a.stage.getChildByName(OVERLAY_NAME) as PIXI.Graphics | null;

    /**
     * A session that jumped and died mid-jump: the display world built the
     * overlay on `a`'s stage, the local player's departure (a hypergate's)
     * turned it full white, and the world was torn down before any
     * destination world could clear it.
     */
    async function whiteScreen(a: PIXI.Application) {
        const world = new World();
        world.resources.set(PixiAppResource, a);
        await world.addPlugin(TimePlugin);
        await world.addPlugin(JumpFadePlugin);
        whiteOutDeparture(world);
        await world.removePlugin(JumpFadePlugin);
        const overlay = overlayOn(a);
        expect(overlay).withContext('the overlay outlived its world')
            .not.toBeNull();
        expect(overlay!.alpha).toBe(1);
        expect(overlay!.visible).toBe(true);
        return overlay!;
    }

    it('clears the white-out and takes the overlay off the stage', async () => {
        const a = app();
        const overlay = await whiteScreen(a);
        resetJumpFade(a);
        expect(overlayOn(a)).toBeNull();
        expect(a.stage.children).not.toContain(overlay);
        // Cleared too, so a stale handle could not show white again.
        expect(overlay.alpha).toBe(0);
        expect(overlay.visible).toBe(false);
    });

    it('is a no-op on an app whose session never jumped', () => {
        const a = app();
        const bystander = new PIXI.Container();
        a.stage.addChild(bystander);
        expect(() => resetJumpFade(a)).not.toThrow();
        expect(a.stage.children).toEqual([bystander]);
    });

    it('is idempotent: a second reset finds nothing and changes nothing',
        async () => {
            const a = app();
            const bystander = new PIXI.Container();
            a.stage.addChild(bystander);
            await whiteScreen(a);
            resetJumpFade(a);
            expect(() => resetJumpFade(a)).not.toThrow();
            expect(a.stage.children).toEqual([bystander]);
        });

    it('leaves the next session starting with no overlay at all', async () => {
        // The stage, not module state, is the overlay's home: after a reset
        // a new world builds a fresh one rather than reviving the old.
        const a = app();
        const first = await whiteScreen(a);
        resetJumpFade(a);
        const second = await whiteScreen(a);
        expect(second).not.toBe(first);
        expect(a.stage.children.filter(c => c.name === OVERLAY_NAME).length)
            .toBe(1);
        resetJumpFade(a);
        expect(overlayOn(a)).toBeNull();
    });
});

/**
 * The flash itself (reference "The hyperspace white flash, 2026-11-28"):
 * the original draws ONE white frame between the departing system's last
 * frame and the destination's first, a hard cut both ways. Through a
 * HYPERGATE, NovaJS keeps the white up through the destination's load
 * and clears it outright on the destination's first frame: no decay, no
 * partial alpha. (A hyperjump spends the load in hyperspace: below.)
 */
describe('the jump flash', () => {
    beforeAll(() => installHeadlessPixi());
    let savedMode: ReturnType<typeof getJumpVisual>;
    beforeEach(() => {
        savedMode = getJumpVisual();
        setJumpVisual('flash');
    });
    afterEach(() => setJumpVisual(savedMode));

    function app() {
        return {
            stage: new PIXI.Container(),
            screen: { width: 800, height: 600 },
        } as unknown as PIXI.Application;
    }
    const overlayOn = (a: PIXI.Application) =>
        a.stage.getChildByName('JumpFadeOverlay') as PIXI.Graphics;
    const player = () =>
        new Entity().addComponent(PlayerShipSelector, undefined);

    async function displayWorld(a: PIXI.Application) {
        const world = new World();
        world.resources.set(PixiAppResource, a);
        await world.addPlugin(TimePlugin);
        useFixedTimestep(world, 1000 / 60);
        await world.addPlugin(JumpFadePlugin);
        return world;
    }

    it('stays white through a hypergate\'s load (whiteOutDeparture) and '
        + 'clears on the destination\'s first frame, a hard cut',
        async () => {
            const a = app();
            const origin = await displayWorld(a);
            origin.entities.set('player', player());
            origin.step();
            expect(overlayOn(a).alpha).toBe(0);
            // Docked at the gate: the ship has already left the world.
            origin.entities.delete('player');
            whiteOutDeparture(origin);
            expect(overlayOn(a).alpha).toBe(1);
            expect(overlayOn(a).visible).toBe(true);
            origin.step();
            await origin.removePlugin(JumpFadePlugin);
            expect(overlayOn(a).alpha).toBe(1);

            const destination = await displayWorld(a);
            // Live, no player yet (JumpFadeSystem waits for one): white.
            destination.step();
            expect(overlayOn(a).alpha).toBe(1);
            // The first frame with the arriving ship: no white at all.
            destination.entities.set('player', player());
            destination.step();
            expect(overlayOn(a).alpha).toBe(0);
            expect(overlayOn(a).visible).toBe(false);
            expect(jumpStarfield(a)).toBeUndefined();
            resetJumpFade(a);
        });

    it('whitens a fade-mode hyperjump as before: no hyperspace',
        async () => {
            setJumpVisual('fade');
            const a = app();
            const origin = await displayWorld(a);
            const ship = player();
            origin.entities.set('player', ship);
            origin.step();
            origin.emit(FinishJumpEvent,
                { entity: ship, uuid: 'player', to: 'nova:129' });
            expect(jumpStarfield(a)).toBeUndefined();
            expect(overlayOn(a).alpha).toBe(1);
            resetJumpFade(a);
        });

    it('clears in the world it left once a failed transit put the ship back',
        async () => {
            const a = app();
            const origin = await displayWorld(a);
            whiteOutDeparture(origin);
            // Lifted back off the origin gate: a player ship in the
            // departed world. A step or two is the departing world's
            // last; a quarter second of them is a return.
            origin.entities.set('player', player());
            origin.step();
            origin.step();
            expect(overlayOn(a).alpha).toBe(1);
            for (let i = 0; i < 20; i++) {
                origin.step();
            }
            expect(overlayOn(a).alpha).toBe(0);
            resetJumpFade(a);
        });

    it('leaves the fade mode\'s gradual return alone', async () => {
        setJumpVisual('fade');
        const a = app();
        const origin = await displayWorld(a);
        whiteOutDeparture(origin);
        await origin.removePlugin(JumpFadePlugin);
        const destination = await displayWorld(a);
        destination.entities.set('player', player());
        // (A world's first step has no elapsed time.)
        destination.step();
        destination.step();
        const alpha = overlayOn(a).alpha;
        expect(alpha).toBeGreaterThan(0.9);
        expect(alpha).toBeLessThan(1);
        resetJumpFade(a);
    });
});

/**
 * IN HYPERSPACE (Matthew, 2026-11-28): through the destination's load, a
 * hyperjump keeps the player's ship flying, centred, along its departure
 * heading at its exit speed over the stars it left — no white — and the
 * destination's first frame is the original's one white frame; the next
 * shows the destination.
 */
describe('a hyperjump in hyperspace', () => {
    beforeAll(() => installHeadlessPixi());
    let savedMode: ReturnType<typeof getJumpVisual>;
    beforeEach(() => {
        savedMode = getJumpVisual();
        setJumpVisual('flash');
    });
    afterEach(() => setJumpVisual(savedMode));

    const BACKGROUND = 0x102030;
    const EXIT_VELOCITY = new Vector(600, -300);

    function app() {
        const ticker = new PIXI.Ticker();
        ticker.autoStart = false;
        return {
            stage: new PIXI.Container(),
            screen: { width: 800, height: 600 },
            ticker,
            renderer: { background: { color: BACKGROUND } },
        } as unknown as PIXI.Application;
    }
    const overlayOn = (a: PIXI.Application) =>
        a.stage.getChildByName('JumpFadeOverlay') as PIXI.Graphics;

    function player() {
        return new Entity().addComponent(PlayerShipSelector, undefined);
    }

    async function displayWorld(a: PIXI.Application) {
        const world = new World();
        world.resources.set(PixiAppResource, a);
        await world.addPlugin(TimePlugin);
        useFixedTimestep(world, 1000 / 60);
        await world.addPlugin(JumpFadePlugin);
        return world;
    }

    /**
     * A departing system as display_plugin lays it out: a root holding
     * the world layer, which holds the starfield, the Space container with
     * the player's graphic at the camera centre, and the murk haze; the
     * player's display entity in flight.
     */
    async function origin(a: PIXI.Application) {
        const world = await displayWorld(a);
        const root = new PIXI.Container();
        const worldLayer = new PIXI.Container();
        root.addChild(worldLayer);
        a.stage.addChild(root);
        const stars = new Starfield({
            textures: [PIXI.Texture.WHITE], density: 0.000001,
            positionFactorRange: [0, 0.5], seed: 'nova:128',
        });
        stars.resize(800, 600);
        worldLayer.addChild(stars.container);
        const space = new PIXI.Container();
        space.position.set(-1000 + 300, -2000 + 300);
        worldLayer.addChild(space);
        const haze = new PIXI.Graphics();
        haze.name = 'MurkHaze';
        haze.alpha = 0.25;
        worldLayer.addChild(haze);
        world.resources.set(WorldLayer, worldLayer);
        world.resources.set(StarfieldResource, stars);

        const hull = new PIXI.Sprite(PIXI.Texture.WHITE);
        hull.anchor.set(0.5);
        hull.rotation = 0.1;
        const glow = new PIXI.Sprite(PIXI.Texture.EMPTY);
        glow.anchor.set(0.5);
        glow.alpha = 0.75;
        glow.blendMode = PIXI.BLEND_MODES.ADD;
        const graphic = new PIXI.Container();
        graphic.addChild(hull, glow);
        graphic.position.set(1000, 2000);
        space.addChild(graphic);

        const ship = player()
            .addComponent(MovementStateComponent, {
                position: new Position(1000, 2000),
                velocity: EXIT_VELOCITY,
            } as never)
            .addComponent(AnimationGraphicComponent,
                { container: graphic } as never);
        world.entities.set('player', ship);
        world.step();
        return { world, root, stars, ship };
    }

    it('flies on over the stars it left, then one white frame, then the '
        + 'destination', async () => {
        const a = app();
        const from = await origin(a);
        const drawn: Vector[] = [];
        const draw = from.stars.draw.bind(from.stars);
        spyOn(from.stars, 'draw').and.callFake((at: Vector) => {
            drawn.push(at);
            draw(at);
        });

        from.world.emit(FinishJumpEvent,
            { entity: from.ship, uuid: 'player', to: 'nova:129' });
        const layer = jumpStarfield(a)!;
        expect(layer).withContext('in hyperspace').toBeDefined();
        expect(overlayOn(a).visible).withContext('no white').toBe(false);
        expect(jumpFadeCovering(a)).toBe(true);
        // On top of the departing world, under the (idle) white.
        const order = (child: PIXI.DisplayObject) =>
            a.stage.getChildIndex(child);
        expect(order(layer)).toBeGreaterThan(order(from.root));
        expect(order(layer)).toBeLessThan(order(overlayOn(a)));

        // The departing system's own stars, taken over whole.
        expect(from.stars.container.parent).toBe(layer);
        expect(from.world.resources.has(StarfieldResource)).toBe(false);
        expect(layer.backdrop.color).toBe(BACKGROUND);
        // The ship as last drawn: each layer's texture, blend and alpha,
        // at the same point on screen.
        const [hull, glow] = layer.ship.children as PIXI.Sprite[];
        expect(hull.texture).toBe(PIXI.Texture.WHITE);
        expect(hull.rotation).toBeCloseTo(0.1);
        expect(glow.texture).toBe(PIXI.Texture.EMPTY);
        expect(glow.alpha).toBe(0.75);
        expect(glow.blendMode).toBe(PIXI.BLEND_MODES.ADD);
        expect(layer.ship.position.x).toBeCloseTo(300);
        expect(layer.ship.position.y).toBeCloseTo(300);
        // The stars as they were drawn at the departure.
        expect(drawn.length).toBe(1);
        expect(drawn[0].x).toBe(1000);
        expect(drawn[0].y).toBe(2000);

        // The departing world's last step (no ship) and teardown.
        from.world.entities.delete('player');
        from.world.step();
        await from.world.removePlugin(JumpFadePlugin);
        a.stage.removeChild(from.root);
        expect(jumpStarfield(a)).toBe(layer);

        // The load, on the app's ticker: the ship coasts on at its exit
        // velocity and the stars scroll past it, which stays centred.
        const ticker = a.ticker;
        ticker.update(1000);
        const before = layer.shipAt;
        ticker.update(1000 + 20);
        expect(layer.shipAt.x - before.x).toBeCloseTo(EXIT_VELOCITY.x * 0.02);
        expect(layer.shipAt.y - before.y).toBeCloseTo(EXIT_VELOCITY.y * 0.02);
        expect(drawn[drawn.length - 1]).toBe(layer.shipAt);
        expect(layer.ship.position.x).toBeCloseTo(300);
        // A long stall does not throw the ship across the screen.
        const stalled = layer.shipAt;
        ticker.update(1000 + 20 + 90);
        expect(layer.shipAt.x - stalled.x)
            .toBeCloseTo(EXIT_VELOCITY.x * 0.05);

        // The destination: built and drawn under hyperspace, live, the
        // ship not in it yet.
        const destination = await displayWorld(a);
        const destinationRoot = new PIXI.Container();
        addBelowJumpFade(a, destinationRoot);
        expect(order(destinationRoot)).toBeLessThan(order(layer));
        destination.step();
        expect(jumpStarfield(a)).toBe(layer);
        expect(overlayOn(a).visible).toBe(false);

        // Its first frame with the ship: the one white frame.
        destination.entities.set('player', player());
        destination.step();
        expect(jumpStarfield(a)).toBeUndefined();
        expect(layer.destroyed).toBe(true);
        expect(ticker.count).withContext('the layer\'s clock stopped')
            .toBe(0);
        expect(overlayOn(a).alpha).toBe(1);
        expect(overlayOn(a).visible).toBe(true);
        expect(jumpFadeCovering(a)).toBe(true);

        // The next: the destination, a hard cut.
        destination.step();
        expect(overlayOn(a).alpha).toBe(0);
        expect(overlayOn(a).visible).toBe(false);
        expect(jumpFadeCovering(a)).toBe(false);
        for (let i = 0; i < 10; i++) {
            destination.step();
        }
        expect(overlayOn(a).visible).toBe(false);
        resetJumpFade(a);
        ticker.destroy();
    });

    it('comes out of a jump with no stars or ship to carry the same way',
        async () => {
            // A world without a starfield, and a ship whose graphic has
            // not loaded: the layer is the backdrop alone, and it ends
            // the same way.
            const a = app();
            const world = await displayWorld(a);
            const ship = player();
            world.entities.set('player', ship);
            world.step();
            world.emit(FinishJumpEvent,
                { entity: ship, uuid: 'player', to: 'nova:129' });
            const layer = jumpStarfield(a)!;
            expect(layer).toBeDefined();
            expect(layer.stars).toBeUndefined();
            expect(layer.ship.children.length).toBe(0);
            a.ticker.update(1000);
            a.ticker.update(1016);
            world.entities.delete('player');
            await world.removePlugin(JumpFadePlugin);

            // A failed jump re-enters the origin: the same arrival.
            const reentry = await displayWorld(a);
            reentry.entities.set('player', player());
            reentry.step();
            expect(jumpStarfield(a)).toBeUndefined();
            expect(overlayOn(a).alpha).toBe(1);
            reentry.step();
            expect(overlayOn(a).alpha).toBe(0);
            resetJumpFade(a);
            a.ticker.destroy();
        });

    it('goes when the session ends mid-jump', async () => {
        const a = app();
        const from = await origin(a);
        from.world.emit(FinishJumpEvent,
            { entity: from.ship, uuid: 'player', to: 'nova:129' });
        const layer = jumpStarfield(a)!;
        expect(a.ticker.count).toBe(1);
        resetJumpFade(a);
        expect(jumpStarfield(a)).toBeUndefined();
        expect(layer.destroyed).toBe(true);
        expect(a.ticker.count).toBe(0);
        expect(jumpFadeCovering(a)).toBe(false);
        a.ticker.destroy();
    });
});
