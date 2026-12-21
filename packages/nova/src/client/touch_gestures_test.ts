import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TouchPane } from '../display/status_bar_layout.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { DisabledComponent, TargetComponent } from '../nova_plugin/ship/index.js';
import {
    pressAndRelease, tapShip, TouchGestureDeps, touchGestureHandlers,
} from './touch_gestures.js';

/**
 * Each touch gesture sends what the keyboard (or a tap) sends, through
 * the same path: a control press and its release, or the tap's targeting
 * input. Nothing else.
 */
describe('touch gestures: what each one sends', () => {
    function harness(options: {
        active?: boolean, modal?: boolean, pane?: TouchPane,
        shipTarget?: string, disabled?: string[],
    } = {}) {
        const sent: (ControlEvent[] | string)[] = [];
        const player = new Entity();
        player.components.set(TargetComponent, { target: options.shipTarget });
        const ships = new Map<string, Entity>();
        for (const uuid of ['hulk', 'trader']) {
            const ship = new Entity();
            if (options.disabled?.includes(uuid)) {
                ship.components.set(DisabledComponent, { repairAt: null });
            }
            ships.set(uuid, ship);
        }
        const state = { active: options.active ?? true,
            modal: options.modal ?? false };
        const deps: TouchGestureDeps = {
            active: () => state.active,
            modalOpen: () => state.modal,
            paneAt: () => options.pane,
            playerShip: () => player,
            entity: uuid => ships.get(uuid),
            emit: events => sent.push(events),
            setTarget: uuid => sent.push(`setTarget ${uuid}`),
            setPlanetTarget: uuid => sent.push(`setPlanetTarget ${uuid}`),
        };
        return { deps, handlers: touchGestureHandlers(deps), sent, state };
    }

    it('presses and releases a key in one batch, press first', () => {
        expect(pressAndRelease('map')).toEqual([
            { action: 'map', state: 'start' }, { action: 'map', state: false },
        ]);
    });

    it('is a gesture for a finger only, and only while active', () => {
        const { handlers, state } = harness();
        expect(handlers.enabled('touch')).toBeTrue();
        expect(handlers.enabled('mouse')).toBeFalse();
        expect(handlers.enabled('pen')).toBeFalse();
        state.active = false;
        expect(handlers.enabled('touch')).toBeFalse();
    });

    it('names the status-bar regions, none under a modal', () => {
        expect(harness({ pane: 'radar' }).handlers.regionAt(0, 0)).toBe('radar');
        expect(harness({ pane: 'weapons' }).handlers.regionAt(0, 0))
            .toBe('secondary');
        expect(harness({ pane: 'targeting' }).handlers.regionAt(0, 0))
            .toBe('target');
        expect(harness({}).handlers.regionAt(0, 0)).toBeUndefined();
        expect(harness({ pane: 'radar', modal: true }).handlers.regionAt(0, 0))
            .toBeUndefined();
    });

    it('1. a tap on the radar presses m (the map)', () => {
        const { handlers, sent } = harness();
        handlers.regionTap('radar');
        expect(sent).toEqual([pressAndRelease('map')]);
    });

    it('2. a tap on the secondary weapon presses w (nextSecondary)', () => {
        const { handlers, sent } = harness();
        handlers.regionTap('secondary');
        expect(sent).toEqual([pressAndRelease('nextSecondary')]);
    });

    it('4. a tap on the target display presses Tab (nextTarget)', () => {
        const { handlers, sent } = harness();
        handlers.regionTap('target');
        expect(sent).toEqual([pressAndRelease('nextTarget')]);
    });

    it('5. a hold on the target display presses y (hail)', () => {
        const { handlers, sent } = harness({ shipTarget: 'trader' });
        handlers.regionHold('target');
        expect(sent).toEqual([pressAndRelease('hail')]);
    });

    it('gives a hold on the radar or the weapon line nothing', () => {
        const { handlers, sent } = harness();
        handlers.regionHold('radar');
        handlers.regionHold('secondary');
        expect(sent).toEqual([]);
    });

    it('3. a hold on a stellar selects it and presses y', () => {
        const { handlers, sent } = harness();
        handlers.holdPlanet('planet nova:128');
        expect(sent).toEqual(['setPlanetTarget planet nova:128',
            pressAndRelease('hail')]);
    });

    it('3. ...dropping a ship target first, which y would hail instead',
        () => {
        const { handlers, sent } = harness({ shipTarget: 'trader' });
        handlers.holdPlanet('planet nova:128');
        expect(sent).toEqual(['setTarget null',
            'setPlanetTarget planet nova:128', pressAndRelease('hail')]);
    });

    it('6. a finger\'s tap on a disabled ship targets it and presses b',
        () => {
        const { deps, sent } = harness({ disabled: ['hulk'] });
        tapShip(deps, 'hulk', 'touch');
        expect(sent).toEqual(['setTarget hulk', pressAndRelease('board')]);
    });

    it('6. ...but only targets a live ship, or for a mouse click, or with '
        + 'the gestures off', () => {
        const live = harness({ disabled: ['hulk'] });
        tapShip(live.deps, 'trader', 'touch');
        tapShip(live.deps, 'hulk', 'mouse');
        expect(live.sent).toEqual(['setTarget trader', 'setTarget hulk']);
        const off = harness({ disabled: ['hulk'], active: false });
        tapShip(off.deps, 'hulk', 'touch');
        expect(off.sent).toEqual(['setTarget hulk']);
    });

    it('sends nothing while a modal owns the screen or once inactive', () => {
        const modal = harness({ modal: true, disabled: ['hulk'] });
        modal.handlers.regionTap('radar');
        modal.handlers.regionHold('target');
        modal.handlers.holdPlanet('planet nova:128');
        tapShip(modal.deps, 'hulk', 'touch');
        expect(modal.sent).toEqual(['setTarget hulk']);
        const off = harness({ active: false });
        off.handlers.regionTap('radar');
        off.handlers.holdPlanet('planet nova:128');
        expect(off.sent).toEqual([]);
    });
});
