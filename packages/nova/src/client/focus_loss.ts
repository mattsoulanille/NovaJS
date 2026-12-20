import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';

/**
 * Letting go of everything held when the window loses focus (#461).
 *
 * Hold Up, press Cmd+Tab (or Alt+Tab, or click another window), and let go
 * of Up over there: its key-up goes to the other window, never to this
 * page. In the simulation a held action stays down from its 'start' until
 * a release (nova_plugin/player/ship_control.ts), so without one the ship
 * would thrust, turn or fire for as long as the player is away, and other
 * players would see it do so. Likewise a phone switching apps (the page is
 * hidden, maybe with no blur) and a finger whose lift goes elsewhere.
 *
 * So on focus loss the client makes the key-ups itself: a release for
 * every action held, by a key or a touch, sent the way a real key-up is
 * (game_session.ts emitControlEvents: the display world, the UI's control
 * stream, and ControlRouter to the live bridge). On the bridge that is an
 * ordinary input record, so it reaches the room's log, the other players,
 * and the direct connections (#420) like any other key. Nothing is sent
 * when nothing is held, and nothing here touches ordinary input.
 *
 * A LATCHED touch fire button is not held by a finger: the player turned it
 * on and it stays on, lit, until tapped off (touch_controls.ts). It is left
 * as it is (#465 covers latched buttons).
 */
export interface HeldInputs {
    /**
     * The touch controls let go of what fingers hold (buttons, the stick),
     * through their own sinks. Returns the actions a latched button keeps
     * on, which are not released. Absent when no touch controls exist.
     */
    touch?(): ReadonlySet<ControlAction>;
    /** The keyboard's held actions, forgotten (KeyActions.releaseAll). */
    keyboard(): readonly ControlAction[];
    /** What the live bridge has been told is down (ControlRouter.heldBy),
     * read AFTER the touch controls let go. */
    simulation(): Iterable<ControlAction>;
    /** Sends releases the way a key-up's are sent. */
    emit(events: ControlEvent[]): void;
}

/** Releases everything `held` holds (see above); returns what it sent. */
export function releaseHeldInputs(held: HeldInputs): ControlEvent[] {
    const kept = held.touch?.() ?? new Set<ControlAction>();
    const actions = new Set<ControlAction>(held.keyboard());
    for (const action of held.simulation()) {
        actions.add(action);
    }
    const releases: ControlEvent[] = [];
    for (const action of actions) {
        if (!kept.has(action)) {
            releases.push({ action, state: false });
        }
    }
    if (releases.length > 0) {
        held.emit(releases);
    }
    return releases;
}

/**
 * Calls `lost` when the window loses focus (`blur`) or the page is hidden
 * (`visibilitychange` to hidden). Either may come alone, or both together;
 * `lost` must be idempotent. Returns the disposer.
 */
export function onFocusLoss(
    win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
    doc: Pick<Document, 'visibilityState'>
        & Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
    lost: () => void): () => void {
    const onBlur = () => lost();
    const onVisibility = () => {
        if (doc.visibilityState === 'hidden') {
            lost();
        }
    };
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onVisibility);
    return () => {
        win.removeEventListener('blur', onBlur);
        doc.removeEventListener('visibilitychange', onVisibility);
    };
}
