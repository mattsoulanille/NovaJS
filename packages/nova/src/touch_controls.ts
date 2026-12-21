import { ControlAction, ControlEvent } from './nova_plugin/core/index.js';
import { AnalogControlState } from './nova_plugin/player/index.js';

/**
 * On-screen touch controls, sized for tablets:
 * - A virtual joystick (left thumb): direction turns the ship toward
 *   the stick's heading, deflection past a deadzone is throttle. Sent
 *   as analog input, which the simulation applies via the same
 *   turnTo/accelerating machinery the digital controls use.
 * - Fire buttons (right thumb) with gestures: hold fires normally,
 *   double-tap latches fire on, a single tap turns it off.
 * - Target cycle and secondary-weapon cycle buttons (TGT, SEC), only
 *   while the "Touch gestures" enhancement is off: with it on, a tap on
 *   the target display or the secondary-weapon line does the same, so
 *   the buttons go (Matthew 2026-12-20) and the secondary fire button
 *   rises into the space they leave.
 *
 * Buttons emit the same ControlEvents the keyboard produces ('start'
 * on press, false on release), so held and edge-triggered actions work
 * without special casing.
 */

/** Where the touch controls send their input (the live bridge). Any
 * joystick input ends the landing autopilot in the simulation
 * (applyAnalogControl), so nothing here cancels it. */
export interface ControlSinks {
    controlEvents(events: ControlEvent[]): void;
    analogControl(control: AnalogControlState): void;
}

export interface TouchControlsOptions {
    sinks: ControlSinks;
    /**
     * Whether the touch gestures stand in for the TGT and SEC buttons
     * (enhancement "Touch gestures"), read when the controls install and
     * again on every `onChange` call. Absent: the buttons always show.
     */
    gestures?: {
        on(): boolean;
        onChange(listener: () => void): void;
    };
}

/** One on-screen button. */
export interface TouchButton {
    readonly action: ControlAction;
    readonly label: string;
    readonly size: 'large' | 'small';
    /** Hold to fire, double-tap to latch on, tap to turn off. */
    readonly latchable?: boolean;
    /** A touch gesture does the same (a tap on the target display, on the
     * secondary-weapon line), so the button goes while gestures are on. */
    readonly gestureDuplicate?: boolean;
}

/** The right-thumb cluster's buttons, in grid order (two columns: the
 * small cycle buttons above the two fire buttons). */
export const TOUCH_BUTTONS: readonly TouchButton[] = [
    { action: 'nextTarget', label: 'TGT', size: 'small', gestureDuplicate: true },
    { action: 'nextSecondary', label: 'SEC', size: 'small', gestureDuplicate: true },
    { action: 'firePrimary', label: '✹', size: 'large', latchable: true },
    { action: 'fireSecondary', label: '◆', size: 'large', latchable: true },
];

/** The buttons on screen with the touch gestures on or off. */
export function shownTouchButtons(gesturesOn: boolean): TouchButton[] {
    return TOUCH_BUTTONS.filter(button =>
        !(gesturesOn && button.gestureDuplicate));
}

/**
 * When the touch controls appear:
 * - 'always': at once, when the player first enters space.
 * - 'onFirstTouch': on the first real touch in flight (and, once shown,
 *   they hide while the keyboard flies the ship and come back on the
 *   next touch).
 * - 'never'.
 */
export type TouchControlsMode = 'always' | 'onFirstTouch' | 'never';

/**
 * Decides the mode. `?touch=1` / `?touch=0` override everything (for
 * testing on desktop). Otherwise only a device whose PRIMARY pointer is
 * touch (`(pointer: coarse)`: phones, tablets) shows them at once.
 * Touch support alone doesn't decide: touchscreen laptops and Chrome on
 * Linux/Wayland report touch points (maxTouchPoints > 0, ontouchstart)
 * with a mouse as the main pointer, so those wait for a real touch.
 */
export function touchControlsMode(search: string,
    primaryPointerCoarse: boolean): TouchControlsMode {
    const touchParam = new URLSearchParams(search).get('touch');
    if (touchParam !== null) {
        return touchParam !== '0' && touchParam !== 'false'
            ? 'always' : 'never';
    }
    return primaryPointerCoarse ? 'always' : 'onFirstTouch';
}

/** Whether the page's primary pointer is coarse (a finger). */
export function primaryPointerIsCoarse(): boolean {
    return typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches;
}

/** A real touch: a finger, not a mouse or a pen. */
export function isTouchPointer(event: { pointerType: string }): boolean {
    return event.pointerType === 'touch';
}

/** The installed controls, as the presence logic drives them. */
export interface TouchControlsView {
    /**
     * Hides or shows the controls. Hiding also turns off a latched fire
     * button, so nothing keeps firing with no button on screen.
     */
    setHidden(hidden: boolean): void;
    /**
     * The window lost focus (client/focus_loss.ts, #461): every finger's
     * lift will go elsewhere, so let go now of what fingers hold — the
     * stick, and each pressed button, with a release through the sinks.
     * A latched button stays latched (#465's business); returns the
     * actions latched buttons keep on.
     */
    releaseHeld(): ReadonlySet<ControlAction>;
}

const NOTHING_LATCHED: ReadonlySet<ControlAction> = new Set();

/**
 * Whether the touch controls are on screen, per the mode. The controls
 * are installed (mounted) at most once per page and then stay; in
 * 'onFirstTouch' mode they hide while the keyboard flies the ship and
 * come back on the next touch.
 *
 * Pointer events arrive through `listen` (capture phase on the document)
 * and are only observed, never consumed: the touch that brings the
 * controls up still does what it would have done (tap targeting, ...).
 */
export class TouchControlsPresence {
    private view: TouchControlsView | undefined;
    private hidden = false;
    /** Pointers (any type) down now, so a hide never lands mid-press. */
    private readonly pointersDown = new Set<number>();

    constructor(readonly mode: TouchControlsMode,
        private readonly mount: () => TouchControlsView) {}

    /** Whether the controls are installed and not hidden. */
    get shown(): boolean {
        return this.view !== undefined && !this.hidden;
    }

    /** Entering space: 'always' mode installs the controls now. */
    start() {
        if (this.mode === 'always') {
            this.show();
        }
    }

    pointerDown(event: { pointerId: number, pointerType: string },
        flying: boolean) {
        this.pointersDown.add(event.pointerId);
        if (this.mode === 'onFirstTouch' && flying && isTouchPointer(event)) {
            this.show();
        }
    }

    pointerEnd(event: { pointerId: number }) {
        this.pointersDown.delete(event.pointerId);
    }

    /**
     * The keyboard drove the ship. In 'onFirstTouch' mode the controls
     * step aside until the next touch (a touchscreen laptop touched once
     * by accident shouldn't keep them on screen). Not while a pointer is
     * down: a held stick or fire button keeps its controls.
     */
    keyboardFlightInput() {
        if (this.mode !== 'onFirstTouch' || !this.view || this.hidden
            || this.pointersDown.size > 0) {
            return;
        }
        this.hidden = true;
        this.view.setHidden(true);
    }

    /**
     * The window lost focus (client/focus_loss.ts): no pointer still down
     * will be heard lifting, so none counts as down any more, and the
     * controls let go of what they hold. Returns the actions a latched
     * button keeps on.
     */
    focusLost(): ReadonlySet<ControlAction> {
        this.pointersDown.clear();
        return this.view?.releaseHeld() ?? NOTHING_LATCHED;
    }

    /**
     * Watches the document's pointers (capture phase, passive: observed,
     * never consumed) with `flying()` saying whether a touch counts now.
     * Returns the disposer. Nothing to watch in 'always' / 'never' mode.
     */
    listen(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
        flying: () => boolean): () => void {
        if (this.mode !== 'onFirstTouch') {
            return () => {};
        }
        const options = { capture: true, passive: true };
        const down = (event: Event) =>
            this.pointerDown(event as PointerEvent, flying());
        const end = (event: Event) => this.pointerEnd(event as PointerEvent);
        target.addEventListener('pointerdown', down, options);
        target.addEventListener('pointerup', end, options);
        target.addEventListener('pointercancel', end, options);
        return () => {
            target.removeEventListener('pointerdown', down, options);
            target.removeEventListener('pointerup', end, options);
            target.removeEventListener('pointercancel', end, options);
            this.pointersDown.clear();
        };
    }

    private show() {
        if (!this.view) {
            this.view = this.mount();
            this.hidden = false;
            return;
        }
        if (this.hidden) {
            this.hidden = false;
            this.view.setHidden(false);
        }
    }
}

const JOYSTICK_SIZE = 180;
const KNOB_SIZE = 72;
/** Max knob travel from center, px. */
const JOYSTICK_TRAVEL = (JOYSTICK_SIZE - KNOB_SIZE) / 2 + 12;
/** Below this deflection the stick is direction-only (no thrust). */
const THROTTLE_DEADZONE = 0.35;
/** Below this deflection the stick does nothing (jitter guard). */
const HEADING_DEADZONE = 0.12;
/** Don't resend analog state for changes smaller than these. */
const HEADING_EPSILON = 0.01;
const THROTTLE_EPSILON = 0.02;

/** A press shorter than this is a tap; longer is a hold. */
const TAP_MS = 250;
/** Two taps within this interval are a double-tap. */
const DOUBLE_TAP_MS = 350;

const STYLE = `
/* While docked the spaceport UI owns the screen. */
.nova-docked .nova-touch-cluster,
.nova-docked .nova-joystick {
    display: none;
}
/* Stepped aside while the keyboard flies the ship (TouchControlsPresence). */
.nova-touch-cluster.nova-touch-hidden,
.nova-joystick.nova-touch-hidden {
    display: none;
}
/* A button a touch gesture stands in for (TGT, SEC with gestures on). */
.nova-touch-button.nova-touch-gesture-hidden {
    display: none;
}
/* Without the cycle buttons the secondary fire rises into the space they
 * leave: the two fire buttons then lie on the right thumb's arc (low on
 * the left, higher on the right, pivoting from the bottom-right corner). */
.nova-touch-cluster.nova-touch-gestures .nova-touch-fire-secondary {
    margin-bottom: 48px;
}
.nova-touch-cluster {
    position: fixed;
    bottom: calc(24px + env(safe-area-inset-bottom, 0px));
    display: grid;
    gap: 14px;
    z-index: 10;
    pointer-events: none;
}
.nova-touch-cluster.nova-touch-right {
    /* Clear the status bar, which occupies the right edge. */
    right: calc(220px + env(safe-area-inset-right, 0px));
    grid-template-columns: auto auto;
    justify-items: center;
    align-items: end;
}
.nova-touch-button {
    pointer-events: auto;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.4);
    background: rgba(255, 255, 255, 0.08);
    color: rgba(255, 255, 255, 0.8);
    font: 600 20px system-ui, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
}
.nova-touch-button.nova-touch-small {
    width: 60px;
    height: 60px;
    font-size: 16px;
}
.nova-touch-button.nova-touch-pressed {
    background: rgba(255, 255, 255, 0.35);
}
.nova-touch-button.nova-touch-latched {
    background: rgba(255, 120, 60, 0.35);
    border-color: rgba(255, 160, 90, 0.8);
}
.nova-joystick {
    position: fixed;
    left: calc(28px + env(safe-area-inset-left, 0px));
    bottom: calc(28px + env(safe-area-inset-bottom, 0px));
    width: ${JOYSTICK_SIZE}px;
    height: ${JOYSTICK_SIZE}px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.3);
    background: rgba(255, 255, 255, 0.05);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
    z-index: 10;
}
.nova-joystick-knob {
    position: absolute;
    left: ${(JOYSTICK_SIZE - KNOB_SIZE) / 2}px;
    top: ${(JOYSTICK_SIZE - KNOB_SIZE) / 2}px;
    width: ${KNOB_SIZE}px;
    height: ${KNOB_SIZE}px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.5);
    background: rgba(255, 255, 255, 0.15);
    pointer-events: none;
}
`;

interface JoystickHandle {
    element: HTMLElement;
    /** Lets go of the stick as if its finger lifted (a focus loss). */
    releaseHeld(): void;
}

function makeJoystick(options: TouchControlsOptions): JoystickHandle {
    const base = document.createElement('div');
    base.classList.add('nova-joystick');
    const knob = document.createElement('div');
    knob.classList.add('nova-joystick-knob');
    base.appendChild(knob);

    let activePointer: number | undefined;
    let lastHeading: number | null = null;
    let lastThrottle: number | null = null;

    function send(heading: number | null, throttle: number | null) {
        const headingChanged = heading === null || lastHeading === null
            ? heading !== lastHeading
            : Math.abs(heading - lastHeading) > HEADING_EPSILON;
        const throttleChanged = throttle === null || lastThrottle === null
            ? throttle !== lastThrottle
            : Math.abs(throttle - lastThrottle) > THROTTLE_EPSILON;
        if (!headingChanged && !throttleChanged) {
            return;
        }
        lastHeading = heading;
        lastThrottle = throttle;
        options.sinks.analogControl({ heading, throttle });
    }

    function update(event: PointerEvent) {
        const rect = base.getBoundingClientRect();
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        const distance = Math.hypot(dx, dy);
        const clamped = Math.min(distance, JOYSTICK_TRAVEL);
        const scale = distance > 0 ? clamped / distance : 0;
        knob.style.transform =
            `translate(${dx * scale}px, ${dy * scale}px)`;

        const deflection = clamped / JOYSTICK_TRAVEL;
        if (deflection < HEADING_DEADZONE) {
            send(null, 0);
            return;
        }
        // Screen +y is down; Vector.angle convention is atan2(x, -y)
        // (0 = up, clockwise positive), which matches directly.
        const heading = Math.atan2(dx, -dy);
        const throttle = deflection < THROTTLE_DEADZONE ? 0
            : (deflection - THROTTLE_DEADZONE) / (1 - THROTTLE_DEADZONE);
        send(heading, throttle);
    }

    base.addEventListener('pointerdown', event => {
        event.preventDefault();
        if (activePointer !== undefined) {
            return;
        }
        activePointer = event.pointerId;
        try {
            base.setPointerCapture(event.pointerId);
        } catch {
            // Release still arrives via pointerup/pointercancel.
        }
        update(event);
    });
    base.addEventListener('pointermove', event => {
        if (event.pointerId !== activePointer) {
            return;
        }
        update(event);
    });
    function letGo() {
        activePointer = undefined;
        knob.style.transform = '';
        // Hand both axes back to the digital controls.
        send(null, null);
    }
    const release = (event: PointerEvent) => {
        if (event.pointerId !== activePointer) {
            return;
        }
        letGo();
    };
    base.addEventListener('pointerup', release);
    base.addEventListener('pointercancel', release);
    base.addEventListener('contextmenu', event => event.preventDefault());
    return {
        element: base,
        releaseHeld() {
            // (A lift that comes later anyway finds no active pointer.)
            if (activePointer !== undefined) {
                letGo();
            }
        },
    };
}

interface TouchButtonHandle {
    element: HTMLElement;
    /** Turns a latched fire off (when the controls hide). */
    unlatch(): void;
    /** Lets go of the fingers on the button (a focus loss); a latched
     * button stays on. Returns whether it is latched. */
    releaseHeld(): boolean;
}

function makeButton(button: TouchButton,
    options: TouchControlsOptions): TouchButtonHandle {
    const element = document.createElement('div');
    element.classList.add('nova-touch-button');
    if (button.size === 'small') {
        element.classList.add('nova-touch-small');
    }
    if (button.action === 'fireSecondary') {
        element.classList.add('nova-touch-fire-secondary');
    }
    element.textContent = button.label;
    const { sinks } = options;

    let latched = false;
    let pressStart = 0;
    let lastTapTime = -Infinity;
    // A button counts as held while any pointer is down on it, so two
    // overlapping fingers don't release the control early.
    const pointers = new Set<number>();

    function setLatched(value: boolean) {
        latched = value;
        element.classList.toggle('nova-touch-latched', value);
    }

    element.addEventListener('pointerdown', event => {
        event.preventDefault();
        // Keep receiving this pointer's up event even if the finger
        // slides off the button. Capture can fail for pointers that
        // are already gone; the pointercancel handler covers those.
        try {
            element.setPointerCapture(event.pointerId);
        } catch {
            // Release still arrives via pointerup/pointercancel.
        }
        pointers.add(event.pointerId);
        if (pointers.size !== 1) {
            return;
        }
        element.classList.add('nova-touch-pressed');
        pressStart = performance.now();
        if (!latched) {
            sinks.controlEvents([{ action: button.action, state: 'start' }]);
        }
    });
    const release = (event: PointerEvent) => {
        if (!pointers.delete(event.pointerId)) {
            return;
        }
        if (pointers.size !== 0) {
            return;
        }
        element.classList.remove('nova-touch-pressed');
        const now = performance.now();
        const isTap = now - pressStart < TAP_MS;

        if (!button.latchable) {
            sinks.controlEvents([{ action: button.action, state: false }]);
            return;
        }
        if (!isTap) {
            // A hold fires while pressed and stops on release.
            setLatched(false);
            sinks.controlEvents([{ action: button.action, state: false }]);
            return;
        }
        if (latched) {
            // Single tap turns latched fire off.
            setLatched(false);
            sinks.controlEvents([{ action: button.action, state: false }]);
        } else if (now - lastTapTime < DOUBLE_TAP_MS) {
            // Double-tap: keep firing (the press already started it).
            setLatched(true);
        } else {
            sinks.controlEvents([{ action: button.action, state: false }]);
        }
        lastTapTime = now;
    };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);
    // Long-press context menus would interrupt held controls.
    element.addEventListener('contextmenu', event => event.preventDefault());
    return {
        element,
        unlatch() {
            if (latched) {
                setLatched(false);
                sinks.controlEvents([{ action: button.action, state: false }]);
            }
        },
        releaseHeld() {
            if (pointers.size > 0) {
                // A lift that comes later anyway finds no pointer and
                // sends nothing. Not a tap: no double-tap latch from it.
                pointers.clear();
                element.classList.remove('nova-touch-pressed');
                lastTapTime = -Infinity;
                if (!latched) {
                    sinks.controlEvents([{ action: button.action, state: false }]);
                }
            }
            return latched;
        },
    };
}

export function installTouchControls(
    options: TouchControlsOptions): TouchControlsView {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    const stick = makeJoystick(options);
    const joystick = stick.element;
    document.body.appendChild(joystick);

    const cluster = document.createElement('div');
    cluster.classList.add('nova-touch-cluster', 'nova-touch-right');
    const buttons = TOUCH_BUTTONS;
    const handles = buttons.map(button => makeButton(button, options));
    for (const handle of handles) {
        cluster.appendChild(handle.element);
    }
    document.body.appendChild(cluster);

    // TGT and SEC go while the touch gestures stand in for them, and come
    // back when a player turns the gestures off. A finger on one as it
    // goes lets go of it (its lift would land on nothing).
    function applyGestures() {
        const on = options.gestures?.on() ?? false;
        cluster.classList.toggle('nova-touch-gestures', on);
        const shown = new Set(shownTouchButtons(on));
        buttons.forEach((button, i) => {
            const hide = !shown.has(button);
            if (hide) {
                handles[i].releaseHeld();
            }
            handles[i].element.classList.toggle('nova-touch-gesture-hidden', hide);
        });
    }
    applyGestures();
    options.gestures?.onChange(applyGestures);
    return {
        setHidden(hidden: boolean) {
            if (hidden) {
                for (const handle of handles) {
                    handle.unlatch();
                }
            }
            joystick.classList.toggle('nova-touch-hidden', hidden);
            cluster.classList.toggle('nova-touch-hidden', hidden);
        },
        releaseHeld() {
            stick.releaseHeld();
            const latched = new Set<ControlAction>();
            buttons.forEach((button, i) => {
                if (handles[i].releaseHeld()) {
                    latched.add(button.action);
                }
            });
            return latched;
        },
    };
}
