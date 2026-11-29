import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimePlugin, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { FinishJumpEvent } from '../nova_plugin/travel/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import {
    getJumpVisual, JumpFadePlugin, resetJumpFade, setJumpVisual,
    whiteOutDeparture,
} from './jump_fade_plugin.js';
import { PixiAppResource } from './pixi_app_resource.js';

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
     * overlay on `a`'s stage, the local player's departure turned it full
     * white, and the world was torn down before any destination world
     * could clear it.
     */
    async function whiteScreen(a: PIXI.Application) {
        const world = new World();
        world.resources.set(PixiAppResource, a);
        await world.addPlugin(TimePlugin);
        await world.addPlugin(JumpFadePlugin);
        world.emit(FinishJumpEvent, {
            entity: new Entity().addComponent(PlayerShipSelector, undefined),
            uuid: 'player', to: 'nova:129',
        });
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
 * frame and the destination's first, a hard cut both ways. NovaJS keeps
 * the white up through the destination's load and clears it outright on
 * the destination's first frame: no decay, no partial alpha.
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

    it('stays white through the load and clears on the destination\'s '
        + 'first frame, a hard cut', async () => {
        const a = app();
        const origin = await displayWorld(a);
        const ship = player();
        origin.entities.set('player', ship);
        origin.step();
        expect(overlayOn(a).alpha).toBe(0);

        origin.emit(FinishJumpEvent,
            { entity: ship, uuid: 'player', to: 'nova:129' });
        expect(overlayOn(a).alpha).toBe(1);
        // The departing world may step once more before the display
        // drops the ship: still white.
        origin.step();
        expect(overlayOn(a).alpha).toBe(1);
        origin.entities.delete('player');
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
        resetJumpFade(a);
    });

    it('whitens a hypergate departure (whiteOutDeparture) the same way',
        async () => {
            const a = app();
            const origin = await displayWorld(a);
            // Docked at the gate: the ship has already left the world.
            whiteOutDeparture(origin);
            expect(overlayOn(a).alpha).toBe(1);
            expect(overlayOn(a).visible).toBe(true);
            await origin.removePlugin(JumpFadePlugin);

            const destination = await displayWorld(a);
            destination.entities.set('player', player());
            destination.step();
            expect(overlayOn(a).alpha).toBe(0);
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
