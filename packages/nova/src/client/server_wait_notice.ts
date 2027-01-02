import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import { BUTTON_PICTS } from '../spaceport/button.js';
import { OfferPopup, POPUP_FRAMES } from '../spaceport/offer_popup.js';
import { titlePopupKeyListener } from '../title/title_popup_keys.js';
import type { DisplayAssetDataInterface } from './gamedata/display_asset_data.js';
import type { ShownServerWait } from './server_wait.js';

export const SERVER_WAIT_TEXT = 'Waiting for the server…';
/** The box's button, where the player can go back to the title. */
export const SERVER_WAIT_BUTTON = 'Cancel';

/** The box's frame, for the page to load while the server still answers. */
export const SERVER_WAIT_FRAME: readonly string[] = POPUP_FRAMES.briefing;
/** Every picture of the box. */
export const SERVER_WAIT_PICTS: readonly string[] =
    [...SERVER_WAIT_FRAME, ...BUTTON_PICTS];

/** Where the text goes. */
export interface ServerWaitNoticeHost {
    readonly displayAssets: DisplayAssetDataInterface;
    /** The app stage: the text goes on top of whatever it holds. */
    readonly stage: PIXI.Container;
    /** The UI-logical viewport, for centring, and its scale. */
    layout(): { width: number, height: number, scale: number };
    /** Registers a re-layout; returns the unregister. */
    onDisplayScale(listener: () => void): () => void;
    /** The page's keys (`document`). */
    readonly keys: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

/**
 * Puts "Waiting for the server…" on the screen (client/server_wait.ts), in
 * the game's own briefing frame. With `leave` it has a Cancel button, and
 * Escape and Return press it as in the title's other boxes
 * (title/title_popup_keys.ts); without, it is the text alone and takes no
 * key and no click.
 */
export function showServerWait(host: ServerWaitNoticeHost,
    leave?: () => void): ShownServerWait {
    const controls = new Subject<ControlEvent>();
    const popup = new OfferPopup(host.displayAssets,
        leave ? controls : undefined, { pageKeys: false });
    popup.container.name = 'ServerWait';
    const place = () => {
        const { width, height, scale } = host.layout();
        popup.container.scale.set(scale);
        popup.container.position.set(Math.round(width / 2) * scale,
            Math.round(height / 2) * scale);
    };
    place();
    const unregister = host.onDisplayScale(place);
    host.stage.addChild(popup.container);
    const onKey = titlePopupKeyListener(controls);
    if (leave) {
        // Escape is taken here and not from the popup's answer, so that it
        // is still heard once the text is hidden.
        controls.subscribe(({ action }) => {
            if (action === 'depart') {
                leave();
            }
        });
        host.keys.addEventListener('keydown', onKey);
    }
    void popup.show(SERVER_WAIT_TEXT, { accept: SERVER_WAIT_BUTTON },
        { style: 'briefing', textOnly: !leave }).then(choice => {
        if (choice === 'accept') {
            leave?.();
        }
    }).catch(e => console.warn('The wait for the server has no box:', e));
    let closed = false;
    return {
        hide: () => popup.withdraw(),
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            host.keys.removeEventListener('keydown', onKey);
            unregister();
            host.stage.removeChild(popup.container);
            popup.destroy();
        },
    };
}
