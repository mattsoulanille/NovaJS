import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementState, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { PlanetComponent } from './nova_plugin/travel/index.js';
import { ShipComponent } from './nova_plugin/ship/index.js';
import { installCtrlClickGuard, pickNearest } from './tap_targeting.js';

/**
 * A ctrl-click fires the secondary and still clicks (reference "Map keys,
 * minimap routes and ctrl-clicks (K4, M2, M3), wave 41"): on macOS it must
 * not open the browser's context menu over the game.
 */
describe('a ctrl-click on the game view (M3, wave 41)', () => {
    it('keeps the browser\'s context menu off a ctrl-click only', () => {
        const listeners: ((event: { ctrlKey: boolean,
            preventDefault(): void }) => void)[] = [];
        const view = {
            addEventListener: (type: string, listener: never) => {
                expect(type).toBe('contextmenu');
                listeners.push(listener);
            },
        } as unknown as HTMLElement;
        installCtrlClickGuard(view);
        expect(listeners.length).toBe(1);
        const fire = (ctrlKey: boolean) => {
            let prevented = false;
            listeners[0]!({ ctrlKey, preventDefault: () => prevented = true });
            return prevented;
        };
        expect(fire(true)).toBeTrue();
        expect(fire(false)).toBeFalse();
    });
});

function makeMovement(x: number, y: number): MovementState {
    return {
        position: new Position(x, y),
        velocity: new Vector(0, 0),
        rotation: new Angle(0),
        turning: 0,
        turnBack: false,
        accelerating: 0,
        turnTo: null,
    };
}

function planetAt(x: number, y: number): Entity {
    return new Entity()
        .addComponent(MovementStateComponent, makeMovement(x, y))
        .addComponent(PlanetComponent, { id: 'test:planet' });
}

function shipAt(x: number, y: number): Entity {
    return new Entity()
        .addComponent(MovementStateComponent, makeMovement(x, y))
        .addComponent(ShipComponent, { id: 'test:ship' });
}

describe('pickNearest', () => {
    it('selects a planet within the pick radius', () => {
        const entities: [string, Entity][] = [['planet', planetAt(100, 100)]];
        const { bestPlanet } = pickNearest(entities, undefined, 130, 100);
        expect(bestPlanet?.uuid).toEqual('planet');
    });

    it('hit-tests against the toroidal-nearest copy across the seam', () => {
        // The planet sits at the -x edge; the tap lands just short of the +x
        // edge. Literal distance is nearly a whole world, but across the seam
        // they are 50 units apart — the tap must still select it.
        const entities: [string, Entity][] = [['worm', planetAt(-10000, 0)]];
        const { bestPlanet } = pickNearest(entities, undefined, 9950, 0);
        expect(bestPlanet?.uuid).toEqual('worm');
    });

    it('wraps ship hit-testing the same way', () => {
        const entities: [string, Entity][] = [['ship', shipAt(0, -10000)]];
        const { bestShip } = pickNearest(entities, undefined, 0, 9980);
        expect(bestShip?.uuid).toEqual('ship');
    });

    it('still misses objects genuinely out of range', () => {
        const entities: [string, Entity][] = [['planet', planetAt(-10000, 0)]];
        const { bestPlanet } = pickNearest(entities, undefined, 9000, 0);
        expect(bestPlanet).toBeUndefined();
    });
});

describe('installTapTargeting: taps on UI do not fall through', () => {
    /**
     * A view and the window above it. Listeners are recorded so a tap can
     * be replayed by hand, in the order a browser calls them: the
     * window's capturing listeners first, then the view's own.
     */
    function fakeView() {
        const listeners = new Map<string, ((e: any) => void)[]>();
        const add = (where: string) => (type: string, fn: (e: any) => void) => {
            const key = `${where}:${type}`;
            listeners.set(key, [...(listeners.get(key) ?? []), fn]);
        };
        const view = {
            addEventListener: add('view'),
        } as unknown as HTMLElement;
        const pressRoot = {
            addEventListener: (type: string, fn: (e: any) => void,
                capture?: boolean) => {
                expect(capture).toBeTrue();
                add('root')(type, fn);
            },
        };
        /**
         * What PIXI does with the event before the view's listeners hear
         * it: a pressed button closing its dialog, say. (PIXI listens for
         * pointerdown on the view, capturing and added first, and for
         * pointerup on the window, capturing.)
         */
        const pixi: { down?: () => void, up?: () => void } = {};
        /** `target` is the element under the pointer (default: the view). */
        const fire = (type: 'pointerdown' | 'pointerup',
            e: { target?: unknown, [key: string]: unknown }) => {
            const event = { target: view, ...e };
            (listeners.get(`root:${type}`) ?? []).forEach(fn => fn(event));
            if (event.target === view) {
                (type === 'pointerdown' ? pixi.down : pixi.up)?.();
                (listeners.get(`view:${type}`) ?? []).forEach(fn => fn(event));
            }
        };
        const down = (clientX: number, clientY: number, target?: unknown) =>
            fire('pointerdown', {
                pointerId: 1, clientX, clientY,
                ...(target === undefined ? {} : { target }),
            });
        const up = (clientX: number, clientY: number) =>
            fire('pointerup', { pointerId: 1, clientX, clientY });
        const tap = (clientX: number, clientY: number) => {
            down(clientX, clientY);
            up(clientX, clientY);
        };
        return { view, pressRoot, tap, down, up, pixi };
    }

    async function harness(isBlocked: (x: number, y: number) => boolean) {
        const { World } = await import('nova_ecs/world');
        const PIXI = await import('pixi.js');
        const { Space } = await import('./display/space_resource.js');
        const { installTapTargeting } = await import('./tap_targeting.js');
        const world = new World('tap');
        world.resources.set(Space, new PIXI.Container());
        world.entities.set('planet', planetAt(100, 100));
        world.entities.set('ship', shipAt(400, 400));
        const landed: string[] = [];
        const targeted: string[] = [];
        const { view, pressRoot, tap, down, up, pixi } = fakeView();
        installTapTargeting(view, {
            getWorld: () => world,
            getMyPeerId: () => undefined,
            targetShip: uuid => targeted.push(uuid),
            navigateToPlanet: uuid => landed.push(uuid),
            isBlocked,
        }, pressRoot);
        return { tap, down, up, pixi, landed, targeted };
    }

    it('lands on the planet under a tap on bare space', async () => {
        const { tap, landed } = await harness(() => false);
        tap(100, 100);
        expect(landed).toEqual(['planet']);
    });

    it('targets the ship under a tap on bare space', async () => {
        const { tap, targeted, landed } = await harness(() => false);
        tap(400, 400);
        expect(targeted).toEqual(['ship']);
        expect(landed).toEqual([]);
    });

    it('ignores the tap when it landed on UI (open map, dialog, status '
        + 'bar) even with a planet drawn underneath', async () => {
        const { tap, landed } = await harness(() => true);
        tap(100, 100);
        expect(landed).toEqual([]);
    });

    // #363: the click that closes a dialog must not reach space. A button
    // acts on the release (spaceport/button.ts) or on the press itself
    // (the news dialog, list rows), and PIXI hears both before this
    // module's view listeners do, so by the release the dialog is gone.
    describe('a press that began on a dialog (#363)', () => {
        it('is ignored when the button closed the dialog on the release '
            + '(Close Channel, Done, an offer\'s No)', async () => {
            let open = true;
            const { tap, pixi, landed, targeted } = await harness(() => open);
            pixi.up = () => open = false;
            tap(100, 100);
            expect(landed).toEqual([]);
            open = true;
            tap(400, 400);
            expect(targeted).toEqual([]);
        });

        it('is ignored when the dialog closed on the press itself (the '
            + 'news dialog, a list row)', async () => {
            let open = true;
            const { tap, pixi, landed, targeted } = await harness(() => open);
            pixi.down = () => open = false;
            tap(100, 100);
            expect(landed).toEqual([]);
            open = true;
            tap(400, 400);
            expect(targeted).toEqual([]);
        });

        it('leaves the next, ordinary click working', async () => {
            let open = true;
            const { tap, pixi, landed, targeted } = await harness(() => open);
            pixi.up = () => open = false;
            tap(100, 100);
            expect(landed).toEqual([]);
            tap(100, 100);
            expect(landed).toEqual(['planet']);
            tap(400, 400);
            expect(targeted).toEqual(['ship']);
        });

        it('is ignored when the press began on another element (a DOM '
            + 'overlay) that went away before the release', async () => {
            const { down, up, tap, landed } = await harness(() => false);
            down(100, 100, { some: 'overlay' });
            up(100, 100);
            expect(landed).toEqual([]);
            // An earlier press on the view that never got its release
            // must not carry over either.
            down(100, 100);
            down(100, 100, { some: 'overlay' });
            up(100, 100);
            expect(landed).toEqual([]);
            tap(100, 100);
            expect(landed).toEqual(['planet']);
        });

        it('still ignores a tap when a dialog opened under the pointer '
            + 'during the press', async () => {
            let open = false;
            const { down, up, landed } = await harness(() => open);
            down(100, 100);
            open = true;
            up(100, 100);
            expect(landed).toEqual([]);
        });
    });
});
