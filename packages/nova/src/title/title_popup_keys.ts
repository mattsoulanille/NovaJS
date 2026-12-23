import type { Observer } from 'rxjs';
import { isTextEntryActive } from '../input_focus.js';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import { MenuControls } from '../spaceport/menu_controls.js';

/**
 * The keyboard of the box the title raises in the About frame (PICT
 * 8527): About, the acknowledgements (`x`) and a failed entry's notice,
 * one OfferPopup built with these control events. The title has no game
 * controls pipeline, so this keydown listener stands in for the in-game
 * relay (client/game_session.ts) while the box is up.
 *
 * - Return (and Enter, the same key to the browser: isReturnPress)
 *   presses the box's default button, Okay. MEASURED on the original:
 *   Return closed the acknowledgements box (reference "Remeasure:
 *   findings that had leaned on the original's code", rr_title2), and
 *   the title's other dialogs treat Return and Enter alike.
 * - Escape is 'depart', which closes a one-button box as its Okay would
 *   and leaves a two-button one up (OfferPopup popupDepartChoice),
 *   unless its accept is a Cancel (PopupOptions.departAccepts: the
 *   missing-content notice, Matthew 2026-12-22), which it presses.
 *   MEASURED for About: the same section's second About trial found the
 *   first About still up, and its Escape closed it. The acknowledgements
 *   box is the same frame and dialog (GUESS: Escape there not measured).
 *
 * Plain Return only, never a key repeat or while a text field has the
 * keyboard (MenuControls.pressDefaultButton); the same guards for
 * Escape. Other keys are left alone. Returns the listener, for
 * add/removeEventListener around each show.
 */
export function titlePopupKeyListener(controls: Observer<ControlEvent>):
    (event: TitlePopupKey) => void {
    return (event) => {
        if (MenuControls.pressDefaultButton(event)) {
            event.preventDefault();
            return;
        }
        if (event.key !== 'Escape' || event.repeat || isTextEntryActive()) {
            return;
        }
        event.preventDefault();
        controls.next({ action: 'depart', state: 'start' });
    };
}

/** The parts of a KeyboardEvent the listener reads. */
export interface TitlePopupKey {
    key: string;
    altKey?: boolean;
    repeat?: boolean;
    preventDefault(): void;
}
