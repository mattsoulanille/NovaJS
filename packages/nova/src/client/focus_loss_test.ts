import 'jasmine';
import * as fs from 'fs';
import * as path from 'path';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Subject } from 'rxjs';
import { ControlAction, ControlEvent, Controls, SavedControls } from '../nova_plugin/core/index.js';
import { TouchControlsPresence, TouchControlsView } from '../touch_controls.js';
import { ControlRouter } from './control_routing.js';
import { onFocusLoss, releaseHeldInputs } from './focus_loss.js';
import { KeyActions } from './key_actions.js';

function stockControls(): Controls {
    const decoded = SavedControls.pipe(Controls).decode(JSON.parse(
        fs.readFileSync(path.resolve(process.cwd(), 'settings/controls.json'),
            'utf8')));
    if (isLeft(decoded)) {
        throw new Error('Failed to decode settings/controls.json');
    }
    return decoded.right;
}

class FakeBridge {
    readonly records: ControlEvent[][] = [];
    controlEvents(events: ControlEvent[]) {
        this.records.push(events.map(e => ({ ...e })));
        return Promise.resolve();
    }
}

class FakeDocument extends EventTarget {
    visibilityState: DocumentVisibilityState = 'visible';
    hide(state: DocumentVisibilityState) {
        this.visibilityState = state;
        this.dispatchEvent(new Event('visibilitychange'));
    }
}

/**
 * The session's keyboard path as game_session.ts wires it: a key event
 * resolves through KeyActions to control events, which go through
 * ControlRouter to the live bridge and to the UI's control stream; the
 * focus-loss handler is the one the session installs.
 */
function session(touch?: () => ReadonlySet<ControlAction>) {
    const controls = stockControls();
    const keys = new KeyActions();
    const router = new ControlRouter();
    const bridge = new FakeBridge();
    const ui: ControlEvent[] = [];
    const controlsSubject = new Subject<ControlEvent>();
    controlsSubject.subscribe(event => ui.push(event));
    const emit = (events: ControlEvent[]) => router.route(events, {
        consumeLocal: () => false,
        displayWorld: undefined,
        controlsSubject,
        bridge,
        send: call => void call,
    });
    const key = (type: 'keydown' | 'keyup', code: string, repeat = false) => {
        const event = {
            type, code, repeat, getModifierState: () => false,
        } as unknown as KeyboardEvent;
        emit(keys.resolve(controls, event).map(action => ({
            action, state: type === 'keyup' ? false as const
                : repeat ? 'repeat' as const : 'start' as const,
        })));
    };
    const pressUnderMenu = (code: string) => {
        const event = {
            type: 'keydown', code, repeat: false, getModifierState: () => false,
        } as unknown as KeyboardEvent;
        for (const action of keys.resolve(controls, event)) {
            controlsSubject.next({ action, state: 'start' });
        }
    };
    const win = new EventTarget();
    const doc = new FakeDocument();
    const dispose = onFocusLoss(win, doc, () => {
        releaseHeldInputs({
            touch,
            keyboard: () => keys.releaseAll(),
            simulation: () => router.heldBy(bridge),
            emit,
        });
        router.releaseKeys();
    });
    /** What the bridge was told after `from` records. */
    const sentSince = (from: number) => bridge.records.slice(from).flat();
    return { key, emit, pressUnderMenu, router, bridge, ui, win, doc, dispose, sentSince };
}

const released = (events: ControlEvent[]) =>
    events.filter(e => e.state === false).map(e => e.action).sort();

describe('focus loss (#461)', () => {
    it('releases, on the bridge, every key held when the window loses focus', () => {
        const { key, router, bridge, win, sentSince } = session();
        key('keydown', 'ArrowUp');
        key('keydown', 'Space');
        expect([...router.heldBy(bridge)]).toEqual(
            jasmine.arrayContaining(['accelerate', 'firePrimary']));
        const before = bridge.records.length;

        // Cmd+Tab: the key-ups go to the other app.
        win.dispatchEvent(new Event('blur'));

        expect(released(sentSince(before))).toEqual(
            jasmine.arrayContaining(['accelerate', 'firePrimary']));
        expect(sentSince(before).every(e => e.state === false)).toBeTrue();
        expect([...router.heldBy(bridge)]).toEqual([]);
    });

    it('releases on a hidden page with no blur (a phone switching apps), not on a visible one', () => {
        const { key, router, bridge, doc, sentSince } = session();
        key('keydown', 'ArrowLeft');
        const before = bridge.records.length;
        doc.hide('visible');
        expect(sentSince(before)).toEqual([]);
        doc.hide('hidden');
        expect(released(sentSince(before))).toContain('turnLeft');
        expect([...router.heldBy(bridge)]).toEqual([]);
    });

    it('sends nothing when nothing is held, and nothing twice for a blur and a hide together', () => {
        const { key, bridge, win, doc, sentSince } = session();
        win.dispatchEvent(new Event('blur'));
        expect(bridge.records).toEqual([]);

        key('keydown', 'ArrowRight');
        const before = bridge.records.length;
        win.dispatchEvent(new Event('blur'));
        doc.hide('hidden');
        expect(bridge.records.length).toBe(before + 1);
        expect(released(sentSince(before))).toContain('turnRight');
    });

    it('lets the key-up that comes back later, and a fresh press, behave as ever', () => {
        const { key, router, bridge, win, sentSince } = session();
        key('keydown', 'ArrowUp');
        win.dispatchEvent(new Event('blur'));
        // Back in the window, the player presses Up again: a fresh start.
        const before = bridge.records.length;
        key('keydown', 'ArrowUp');
        expect(sentSince(before)).toContain({ action: 'accelerate', state: 'start' });
        expect(router.heldBy(bridge).has('accelerate')).toBeTrue();
        key('keyup', 'ArrowUp');
        expect(router.heldBy(bridge).has('accelerate')).toBeFalse();
    });

    it('takes hold again at the next auto-repeat of a key still down when the player comes back', () => {
        const { key, router, bridge, win, sentSince } = session();
        key('keydown', 'ArrowUp');
        win.dispatchEvent(new Event('blur'));
        const before = bridge.records.length;
        key('keydown', 'ArrowUp', true);
        key('keydown', 'ArrowUp', true);
        // Once (the router's rule for a press the sim did not see).
        expect(sentSince(before)).toEqual(
            jasmine.arrayContaining([{ action: 'accelerate', state: 'repeat' }]));
        expect(sentSince(before).filter(e => e.action === 'accelerate').length).toBe(1);
        expect(router.heldBy(bridge).has('accelerate')).toBeTrue();
    });

    it('also releases a key whose press a menu swallowed (the menu sees the release)', () => {
        const { pressUnderMenu, bridge, ui, win } = session();
        // Pressed while a menu owned the keyboard: game_session.ts sends
        // such a press to the UI only, but KeyActions saw it.
        pressUnderMenu('ArrowDown');
        expect(bridge.records).toEqual([]);
        win.dispatchEvent(new Event('blur'));
        expect(released(ui)).toEqual(['down', 'reverse']);
    });

    it('releases what a touch button pressed, and leaves a latched fire button firing (#465)', () => {
        // The touch controls let go of their fingers through the session's
        // sinks first (here: a held secondary), and keep a latched primary.
        let touchEmit: (events: ControlEvent[]) => void = () => {};
        const { emit, router, bridge, win, sentSince } = session(() => {
            touchEmit([{ action: 'fireSecondary', state: false }]);
            return new Set<ControlAction>(['firePrimary']);
        });
        touchEmit = emit;
        emit([{ action: 'firePrimary', state: 'start' }]);
        emit([{ action: 'fireSecondary', state: 'start' }]);
        const before = bridge.records.length;
        win.dispatchEvent(new Event('blur'));
        expect(released(sentSince(before))).toEqual(['fireSecondary']);
        expect([...router.heldBy(bridge)]).toEqual(['firePrimary']);
    });

    it('stops listening when disposed', () => {
        const { key, bridge, win, doc, dispose } = session();
        key('keydown', 'ArrowUp');
        dispose();
        const before = bridge.records.length;
        win.dispatchEvent(new Event('blur'));
        doc.hide('hidden');
        expect(bridge.records.length).toBe(before);
    });
});

describe('touch controls presence on focus loss (#461)', () => {
    it('forgets the pointers down and lets the controls go, keeping latched actions', () => {
        const hidden: boolean[] = [];
        let releases = 0;
        const view: TouchControlsView = {
            setHidden: value => hidden.push(value),
            releaseHeld: () => {
                releases++;
                return new Set<ControlAction>(['firePrimary']);
            },
        };
        const presence = new TouchControlsPresence('onFirstTouch', () => view);
        presence.pointerDown({ pointerId: 1, pointerType: 'touch' }, true);
        // A finger is down: the keyboard cannot hide the controls.
        presence.keyboardFlightInput();
        expect(hidden).toEqual([]);
        expect([...presence.focusLost()]).toEqual(['firePrimary']);
        expect(releases).toBe(1);
        // Its lift will never come; the keyboard can hide them now.
        presence.keyboardFlightInput();
        expect(hidden).toEqual([true]);
    });

    it('holds nothing before the controls are installed', () => {
        const presence = new TouchControlsPresence('onFirstTouch', () => {
            throw new Error('not mounted on a focus loss');
        });
        expect([...presence.focusLost()]).toEqual([]);
    });
});
