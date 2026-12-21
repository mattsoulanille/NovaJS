import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementState, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { PlanetComponent } from './nova_plugin/travel/index.js';
import { ShipComponent } from './nova_plugin/ship/index.js';
import {
    classifyPress, GestureRegion, HOLD_MS, installCtrlClickGuard, pickNearest,
    TAP_MS, TAP_SLOP_PX,
} from './tap_targeting.js';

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
            targetShip: (uuid: string) => targeted.push(uuid),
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

describe('classifyPress: tap against hold against drag', () => {
    it('is a tap released within TAP_MS without straying', () => {
        expect(classifyPress(0, 0, true)).toBe('tap');
        expect(classifyPress(TAP_MS, TAP_SLOP_PX, true)).toBe('tap');
    });

    it('is a hold once held HOLD_MS, down or up', () => {
        expect(classifyPress(HOLD_MS, 0, false)).toBe('hold');
        expect(classifyPress(HOLD_MS + 500, TAP_SLOP_PX, true)).toBe('hold');
    });

    it('is still pending while down and short of HOLD_MS', () => {
        expect(classifyPress(0, 0, false)).toBe('pending');
        expect(classifyPress(HOLD_MS - 1, 3, false)).toBe('pending');
    });

    it('is neither when released between the two (no ambiguity)', () => {
        expect(HOLD_MS).toBeGreaterThan(TAP_MS);
        expect(classifyPress(TAP_MS + 1, 0, true)).toBe('none');
        expect(classifyPress(HOLD_MS - 1, 0, true)).toBe('none');
    });

    it('is a drag once it strays past TAP_SLOP_PX, however long', () => {
        expect(classifyPress(10, TAP_SLOP_PX + 1, true)).toBe('drag');
        expect(classifyPress(HOLD_MS * 3, TAP_SLOP_PX + 1, false)).toBe('drag');
    });
});

describe('installTapTargeting: touch gestures', () => {
    /** A view, its window, a hand-driven clock and timers. */
    async function harness(options: {
        enabled?: (pointerType: string) => boolean,
        regionAt?: (x: number, y: number) => GestureRegion | undefined,
        isBlocked?: (x: number, y: number) => boolean,
    } = {}) {
        const { World } = await import('nova_ecs/world');
        const PIXI = await import('pixi.js');
        const { Space } = await import('./display/space_resource.js');
        const { installTapTargeting } = await import('./tap_targeting.js');
        const world = new World('gestures');
        world.resources.set(Space, new PIXI.Container());
        world.entities.set('planet', planetAt(100, 100));
        world.entities.set('ship', shipAt(400, 400));

        const listeners = new Map<string, ((e: any) => void)[]>();
        const add = (where: string) => (type: string, fn: (e: any) => void) => {
            const key = `${where}:${type}`;
            listeners.set(key, [...(listeners.get(key) ?? []), fn]);
        };
        const view = { addEventListener: add('view') } as unknown as HTMLElement;
        const pressRoot = { addEventListener: add('root') };
        let time = 0;
        let timers: { at: number, fn: () => void, live: boolean }[] = [];
        const advance = (ms: number) => {
            const until = time + ms;
            for (;;) {
                const next = timers.filter(t => t.live && t.at <= until)
                    .sort((a, b) => a.at - b.at)[0];
                if (!next) {
                    break;
                }
                time = next.at;
                next.live = false;
                next.fn();
            }
            time = until;
        };
        const log: string[] = [];
        installTapTargeting(view, {
            getWorld: () => world,
            getMyPeerId: () => undefined,
            targetShip: (uuid, pointerType) =>
                log.push(`target ${uuid} ${pointerType}`),
            navigateToPlanet: uuid => log.push(`land ${uuid}`),
            isBlocked: options.isBlocked ?? (() => false),
            gestures: {
                enabled: options.enabled
                    ?? (pointerType => pointerType === 'touch'),
                regionAt: options.regionAt ?? (() => undefined),
                regionTap: region => log.push(`tap ${region}`),
                regionHold: region => log.push(`hold ${region}`),
                holdPlanet: uuid => log.push(`hail ${uuid}`),
                setTimeout: (fn, ms) => {
                    const timer = { at: time + ms, fn, live: true };
                    timers.push(timer);
                    return timer;
                },
                clearTimeout: handle => {
                    (handle as { live: boolean }).live = false;
                },
            },
        }, pressRoot, () => time);

        const fire = (type: string, e: Record<string, unknown>) => {
            const event = { target: view, pointerType: 'touch', pointerId: 1,
                ...e };
            if (type === 'pointerdown') {
                (listeners.get('root:pointerdown') ?? []).forEach(fn => fn(event));
            }
            if (event.target === view) {
                (listeners.get(`view:${type}`) ?? []).forEach(fn => fn(event));
            }
        };
        const down = (x: number, y: number, e: Record<string, unknown> = {}) =>
            fire('pointerdown', { clientX: x, clientY: y, ...e });
        const move = (x: number, y: number, e: Record<string, unknown> = {}) =>
            fire('pointermove', { clientX: x, clientY: y, ...e });
        const up = (x: number, y: number, e: Record<string, unknown> = {}) =>
            fire('pointerup', { clientX: x, clientY: y, ...e });
        const press = (x: number, y: number, ms: number,
            e: Record<string, unknown> = {}) => {
            down(x, y, e);
            advance(ms);
            up(x, y, e);
        };
        return { log, down, move, up, press, advance,
            pendingTimers: () => timers.filter(t => t.live).length };
    }

    it('keeps a quick tap a tap: a planet is flown to, a ship targeted '
        + '(with the pointer type)', async () => {
        const { log, press } = await harness();
        press(100, 100, 80);
        press(400, 400, 80);
        press(400, 400, 80, { pointerType: 'mouse' });
        expect(log).toEqual(['land planet', 'target ship touch',
            'target ship mouse']);
    });

    it('hails a stellar held HOLD_MS, at once, with the finger still '
        + 'down; the release does nothing more', async () => {
        const { log, down, up, advance } = await harness();
        down(100, 100);
        advance(HOLD_MS - 1);
        expect(log).toEqual([]);
        advance(1);
        expect(log).toEqual(['hail planet']);
        advance(1000);
        up(100, 100);
        expect(log).toEqual(['hail planet']);
    });

    it('lets a finger that wobbles within the slop still hold',
        async () => {
        const { log, down, move, advance } = await harness();
        down(100, 100);
        move(100 + TAP_SLOP_PX * 0.6, 100 - TAP_SLOP_PX * 0.6);
        advance(HOLD_MS);
        expect(log).toEqual(['hail planet']);
    });

    it('gives a hold on a ship nothing (ships answer no hold)', async () => {
        const { log, press } = await harness();
        press(400, 400, HOLD_MS + 100);
        expect(log).toEqual([]);
    });

    it('makes a drag neither a tap nor a hold, even back where it '
        + 'began', async () => {
        const { log, down, move, up, advance, pendingTimers } =
            await harness();
        down(100, 100);
        move(100 + TAP_SLOP_PX + 1, 100);
        expect(pendingTimers()).toBe(0);
        move(100, 100);
        advance(HOLD_MS * 2);
        up(100, 100);
        // ...and a quick one too.
        down(100, 100);
        move(130, 100);
        up(100, 100);
        expect(log).toEqual([]);
    });

    it('reads a release between TAP_MS and HOLD_MS as nothing',
        async () => {
        const { log, press } = await harness();
        press(100, 100, TAP_MS + 20);
        expect(log).toEqual([]);
    });

    it('never holds for a mouse, or with the gestures off', async () => {
        const mouse = await harness();
        mouse.press(100, 100, HOLD_MS * 2, { pointerType: 'mouse' });
        expect(mouse.log).toEqual([]);
        const off = await harness({ enabled: () => false });
        off.press(100, 100, HOLD_MS * 2);
        off.press(100, 100, 50);
        expect(off.log).toEqual(['land planet']);
    });

    it('holds through another finger on a touch control (the stick, a '
        + 'fire button), but not through a second finger on space',
        async () => {
        const stick = { some: 'joystick' };
        const both = await harness();
        both.down(100, 100);
        both.down(30, 700, { target: stick, pointerId: 2 });
        both.advance(HOLD_MS);
        expect(both.log).toEqual(['hail planet']);
        // A tap with the stick held is a tap.
        both.down(400, 400, { pointerId: 3 });
        both.up(400, 400, { pointerId: 3 });
        expect(both.log).toEqual(['hail planet', 'target ship touch']);

        const pinch = await harness();
        pinch.down(100, 100);
        pinch.down(300, 300, { pointerId: 2 });
        pinch.advance(HOLD_MS);
        pinch.up(100, 100);
        expect(pinch.log).toEqual([]);
    });

    it('drops a press whose own pointer turns up on another element '
        + '(its release was lost)', async () => {
        const { log, down, advance } = await harness();
        down(100, 100);
        down(100, 100, { target: { some: 'overlay' } });
        advance(HOLD_MS);
        expect(log).toEqual([]);
    });

    it('stands a hold down when a dialog opened under the finger',
        async () => {
        let open = false;
        const { log, down, advance } = await harness({ isBlocked: () => open });
        down(100, 100);
        open = true;
        advance(HOLD_MS);
        expect(log).toEqual([]);
    });

    it('stands a hold down when the finger lifted (pointercancel too)',
        async () => {
        const { log, down, up, advance, pendingTimers } = await harness();
        down(100, 100);
        up(100, 100);
        expect(pendingTimers()).toBe(0);
        advance(HOLD_MS);
        expect(log).toEqual(['land planet']);
    });

    describe('status-bar panes', () => {
        const regionAt = (x: number, y: number): GestureRegion | undefined =>
            x < 900 ? undefined
                : y < 200 ? 'radar' : y < 330 ? 'secondary' : 'target';

        it('taps and holds a pane the bar otherwise blocks', async () => {
            const { log, press } = await harness({
                regionAt, isBlocked: x => x >= 900,
            });
            press(950, 100, 60);
            press(950, 300, 60);
            press(950, 400, 60);
            press(950, 400, HOLD_MS + 50);
            press(950, 100, HOLD_MS + 50);
            expect(log).toEqual(['tap radar', 'tap secondary', 'tap target',
                'hold target', 'hold radar']);
        });

        it('gives a mouse click on the bar nothing (it stays blocked)',
            async () => {
            const { log, press } = await harness({
                regionAt, isBlocked: x => x >= 900,
            });
            press(950, 100, 60, { pointerType: 'mouse' });
            expect(log).toEqual([]);
        });

        it('acts only if the release is still on the pane it began on',
            async () => {
            const { log, down, up } = await harness({
                regionAt, isBlocked: x => x >= 900,
            });
            down(950, 325);
            up(950, 334);
            expect(log).toEqual([]);
        });

        it('takes no hold from a pane a modal covered meanwhile',
            async () => {
            let modal = false;
            const { log, down, advance } = await harness({
                regionAt: (x, y) => modal ? undefined : regionAt(x, y),
                isBlocked: x => x >= 900,
            });
            down(950, 400);
            modal = true;
            advance(HOLD_MS);
            expect(log).toEqual([]);
        });
    });
});
