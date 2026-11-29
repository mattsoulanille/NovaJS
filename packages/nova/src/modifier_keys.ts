// Whether the Option (Alt) key is held right now, for UI that changes LIVE
// with it rather than only at a click: the shipyard's Buy Ship, greyed for
// the hull you fly and live while Option is held with ship storage on
// (spaceport/shipyard.ts).
//
// Fed by the session's keyboard relay (client/game_session.ts): every key
// event reports the modifier state, so the Option key's own press and
// release, and any key pressed with it, keep this current. Window blur
// clears it: a release while another window has focus never reaches the
// page, and Option must not stay "held" when the player comes back.
//
// Purely client-side presentation: never read by the simulation.

import { BehaviorSubject, Observable } from 'rxjs';
import { distinctUntilChanged, skip } from 'rxjs/operators';

const optionHeld = new BehaviorSubject<boolean>(false);

/** Whether Option/Alt is held now. */
export function isOptionHeld(): boolean {
    return optionHeld.value;
}

/**
 * Changes of the Option state only (no replay of the current value on
 * subscribe).
 */
export const optionHeldChanges: Observable<boolean> =
    optionHeld.pipe(distinctUntilChanged(), skip(1));

/** A key (or pointer) event's modifier state, as the browser reports it. */
export function noteModifierKeys(event: { altKey?: boolean }) {
    const held = event.altKey === true;
    if (held !== optionHeld.value) {
        optionHeld.next(held);
    }
}

/** Focus left the page: nothing is held any more. */
export function releaseModifierKeys() {
    if (optionHeld.value) {
        optionHeld.next(false);
    }
}

/**
 * Tracks the modifiers on `target` (the window): capture-phase key
 * listeners, so a text field or prompt that stops a key's propagation
 * (the ship name prompt, the shop search) cannot leave Option stuck, plus
 * blur. Returns the uninstaller.
 */
export function installModifierTracking(target: Pick<Window,
    'addEventListener' | 'removeEventListener'>): () => void {
    const onKey = (event: Event) => noteModifierKeys(event as KeyboardEvent);
    const onBlur = () => releaseModifierKeys();
    // The options object, not a bare `true`: Node's EventTarget (the
    // specs) does not match a boolean capture flag on removal.
    const capture = { capture: true };
    target.addEventListener('keydown', onKey, capture);
    target.addEventListener('keyup', onKey, capture);
    target.addEventListener('blur', onBlur);
    return () => {
        target.removeEventListener('keydown', onKey, capture);
        target.removeEventListener('keyup', onKey, capture);
        target.removeEventListener('blur', onBlur);
        releaseModifierKeys();
    };
}
