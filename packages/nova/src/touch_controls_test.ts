import 'jasmine';
import {
    isTouchPointer, shownTouchButtons, TOUCH_BUTTONS, touchControlsMode,
    TouchControlsPresence, TouchControlsView,
} from './touch_controls.js';

// Node specs (no DOM): the decision and presence logic only. The browser
// side (matchMedia, the real elements) is checked headless.
describe('touch controls mode', () => {
    it('shows them at once only when the primary pointer is coarse', () => {
        expect(touchControlsMode('', true)).toBe('always');
        // A fine primary pointer (a mouse) with a touchscreen beside it:
        // touchscreen laptops, Chrome on Linux/Wayland.
        expect(touchControlsMode('', false)).toBe('onFirstTouch');
        expect(touchControlsMode('?pilot=x', false)).toBe('onFirstTouch');
    });

    it('lets ?touch=1 / ?touch=0 override the pointer', () => {
        expect(touchControlsMode('?touch=1', false)).toBe('always');
        expect(touchControlsMode('?touch=true', false)).toBe('always');
        expect(touchControlsMode('?touch=0', true)).toBe('never');
        expect(touchControlsMode('?touch=false', true)).toBe('never');
        expect(touchControlsMode('?touch=0', false)).toBe('never');
        expect(touchControlsMode('?a=b&touch=1', true)).toBe('always');
    });

    it('counts a finger as a touch, not a mouse or a pen', () => {
        expect(isTouchPointer({ pointerType: 'touch' })).toBeTrue();
        expect(isTouchPointer({ pointerType: 'mouse' })).toBeFalse();
        expect(isTouchPointer({ pointerType: 'pen' })).toBeFalse();
    });
});

describe('touch buttons', () => {
    const actions = (gesturesOn: boolean) =>
        shownTouchButtons(gesturesOn).map(button => button.action);

    it('drops TGT and SEC while the touch gestures stand in for them', () => {
        expect(actions(true)).toEqual(['firePrimary', 'fireSecondary']);
    });

    it('brings TGT and SEC back with the gestures off', () => {
        expect(actions(false)).toEqual(
            ['nextTarget', 'nextSecondary', 'firePrimary', 'fireSecondary']);
    });

    it('keeps the fire buttons latchable and the cycle buttons not', () => {
        for (const button of TOUCH_BUTTONS) {
            const fire = button.action === 'firePrimary'
                || button.action === 'fireSecondary';
            expect(!!button.latchable).withContext(button.action).toBe(fire);
            expect(!!button.gestureDuplicate).withContext(button.action)
                .toBe(!fire);
        }
    });
});

describe('touch controls presence', () => {
    let mounts: number;
    let hiddenCalls: boolean[];
    const view: TouchControlsView = {
        setHidden: hidden => hiddenCalls.push(hidden),
        releaseHeld: () => new Set(),
    };
    const mount = () => {
        mounts++;
        return view;
    };
    const touch = (pointerId = 1) => ({ pointerId, pointerType: 'touch' });
    const mouse = (pointerId = 2) => ({ pointerId, pointerType: 'mouse' });

    beforeEach(() => {
        mounts = 0;
        hiddenCalls = [];
    });

    it('installs at once in always mode, and only once', () => {
        const presence = new TouchControlsPresence('always', mount);
        expect(presence.shown).toBeFalse();
        presence.start();
        presence.start();
        expect(presence.shown).toBeTrue();
        expect(mounts).toBe(1);
        // Never steps aside for the keyboard (?touch=1, a tablet).
        presence.keyboardFlightInput();
        expect(presence.shown).toBeTrue();
        expect(hiddenCalls).toEqual([]);
    });

    it('never installs in never mode, whatever the input', () => {
        const presence = new TouchControlsPresence('never', mount);
        presence.start();
        presence.pointerDown(touch(), true);
        expect(presence.shown).toBeFalse();
        expect(mounts).toBe(0);
    });

    it('waits for the first touch in flight on a mouse-first device', () => {
        const presence = new TouchControlsPresence('onFirstTouch', mount);
        presence.start();
        expect(presence.shown).toBeFalse();
        presence.pointerDown(mouse(), true);
        presence.pointerDown({ pointerId: 3, pointerType: 'pen' }, true);
        expect(presence.shown).toBeFalse();
        // Docked / at the title: a touch doesn't count.
        presence.pointerDown(touch(4), false);
        expect(presence.shown).toBeFalse();
        presence.pointerDown(touch(5), true);
        expect(presence.shown).toBeTrue();
        presence.pointerDown(touch(6), true);
        expect(mounts).toBe(1);
    });

    it('steps aside for the keyboard and comes back on the next touch', () => {
        const presence = new TouchControlsPresence('onFirstTouch', mount);
        // No controls yet: nothing to hide.
        presence.keyboardFlightInput();
        expect(hiddenCalls).toEqual([]);

        presence.pointerDown(touch(1), true);
        presence.pointerEnd(touch(1));
        presence.keyboardFlightInput();
        expect(presence.shown).toBeFalse();
        presence.keyboardFlightInput();
        expect(hiddenCalls).toEqual([true]);

        // A mouse click doesn't bring them back; a touch in flight does.
        presence.pointerDown(mouse(), true);
        presence.pointerEnd(mouse());
        expect(presence.shown).toBeFalse();
        presence.pointerDown(touch(7), false);
        presence.pointerEnd(touch(7));
        expect(presence.shown).toBeFalse();
        presence.pointerDown(touch(8), true);
        expect(presence.shown).toBeTrue();
        expect(hiddenCalls).toEqual([true, false]);
        expect(mounts).toBe(1);
    });

    it('never hides while a pointer is down', () => {
        const presence = new TouchControlsPresence('onFirstTouch', mount);
        presence.pointerDown(touch(1), true);
        presence.keyboardFlightInput();
        expect(presence.shown).toBeTrue();
        presence.pointerEnd(touch(1));
        presence.keyboardFlightInput();
        expect(presence.shown).toBeFalse();
    });

    it('listens on the capture phase, passively, and only when it must', () => {
        const added: [string, unknown][] = [];
        const removed: string[] = [];
        const target = {
            addEventListener: (type: string, _listener: unknown,
                options: unknown) => added.push([type, options]),
            removeEventListener: (type: string) => removed.push(type),
        } as unknown as EventTarget;

        new TouchControlsPresence('always', mount).listen(target, () => true)();
        new TouchControlsPresence('never', mount).listen(target, () => true)();
        expect(added).toEqual([]);

        const dispose = new TouchControlsPresence('onFirstTouch', mount)
            .listen(target, () => true);
        expect(added.map(([type]) => type).sort())
            .toEqual(['pointercancel', 'pointerdown', 'pointerup']);
        for (const [, options] of added) {
            expect(options).toEqual({ capture: true, passive: true });
        }
        dispose();
        expect(removed.sort())
            .toEqual(['pointercancel', 'pointerdown', 'pointerup']);
    });
});
