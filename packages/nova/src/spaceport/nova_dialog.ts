import * as PIXI from 'pixi.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { Button } from './button.js';
import { POPUP_FONT, POPUP_FRAMES } from './offer_popup.js';
import {
    OFFER_BUTTON_MIN_WIDTH, offerButtonBoxes, POPUP_BUTTON_BOTTOM_GAP,
    POPUP_BUTTON_CAP_WIDTH, POPUP_BUTTON_X, POPUP_OKAY_WIDTH,
    POPUP_TEXT_MARGIN, POPUP_TEXT_TOP, POPUP_TOP_HEIGHT, POPUP_WIDTH,
    tiledPopupLayout, wrapMissionText,
} from './popup_layout.js';

/**
 * An in-game confirm or notice alert drawn on the game's own briefing
 * popup frame (PICTs 8524-8526, the frame of the bar's "There are no
 * ships available for hire." notice) with its red pill buttons, instead
 * of a white Mac OS alert. Drawn by alert_confirm.ts.
 *
 * - The outfitter's sell refusals always draw this way: the original
 *   shows them in exactly this frame, 441 x 115, text 14 px down to the
 *   caps, a lone Okay where a notice's goes (reference "Outfitter sell
 *   refusals and quantity dialogs (dialogs)", 2026-12-01).
 * - Every other in-game confirm / notice (the hangar's sell confirm, the
 *   jettison confirm) draws this way with the "Nova-style game dialogs"
 *   enhancement on (enhNovaStyleDialogs, the default; Matthew 2026-12-01),
 *   though the original shows them as Mac alerts. The refuse / accept
 *   pair sits at the mission offer's No / Yes anchors (popup_layout.ts).
 *
 * Dialogs the player types into (the quantity and bet dialogs, Find, the
 * ship name prompts) and the title screen's stay Mac style: Matthew,
 * "everywhere except where the player has to enter a quantity. (and also
 * not on the main menu cases I mentioned earlier)".
 *
 * Built fresh for each show: the frame's height follows the text.
 */
export interface NovaDialogSpec {
    /** The message, wrapped as mission text wraps. */
    text: string;
    /** The default button's caption (Return presses it). */
    accept: string;
    /** The cancel button's caption; none for a one-button notice. */
    refuse?: string;
}

export interface NovaDialogParts {
    /** Everything drawn, centred on (0, 0). */
    root: PIXI.Container;
    accept: Button;
    refuse?: Button;
}

/** The briefing frame: a notice, not a mission offer. */
const FRAME = POPUP_FRAMES.briefing;

/**
 * Lays out and draws one Nova-style dialog. `onAccept` / `onRefuse` are
 * wired to the buttons' clicks.
 */
export function buildNovaDialog(displayAssets: DisplayAssetDataInterface,
    spec: NovaDialogSpec, onAccept: () => void, onRefuse: () => void):
    NovaDialogParts {
    const root = new PIXI.Container();
    root.name = 'NovaDialog';
    const style = new PIXI.TextStyle(POPUP_FONT);
    const wrapWidth = POPUP_WIDTH - 2 * POPUP_TEXT_MARGIN - 1;
    const lines = spec.text === '' ? [] : wrapMissionText(spec.text,
        wrapWidth, s => PIXI.TextMetrics.measureText(s, style).width);
    const layout = tiledPopupLayout(Math.max(1, lines.length));

    const originX = -Math.floor(POPUP_WIDTH / 2);
    const originY = -Math.floor(layout.totalHeight / 2);
    const [topId, middleId, bottomId] = FRAME;
    const top = displayAssets.spriteFromPict(topId);
    const middle = new PIXI.TilingSprite(
        displayAssets.textureFromPict(middleId), POPUP_WIDTH,
        layout.middleHeight);
    const bottom = displayAssets.spriteFromPict(bottomId);
    top.position.set(originX, originY);
    middle.position.set(originX, originY + POPUP_TOP_HEIGHT);
    bottom.position.set(originX,
        originY + POPUP_TOP_HEIGHT + layout.middleHeight);
    for (const piece of [top, middle, bottom]) {
        piece.eventMode = 'static';
    }
    root.addChild(top, middle, bottom);

    if (lines.length > 0) {
        const message = new PIXI.Text(lines.join('\n'), style);
        message.name = 'NovaDialogText';
        message.position.set(originX + POPUP_TEXT_MARGIN,
            originY + POPUP_TEXT_TOP);
        root.addChild(message);
    }

    const buttonY = originY + layout.totalHeight - POPUP_BUTTON_BOTTOM_GAP;
    const add = (caption: string, x: number, width: number,
        onClick: () => void) => {
        const button = new Button(displayAssets, caption,
            width - 2 * POPUP_BUTTON_CAP_WIDTH,
            { x: originX + x, y: buttonY });
        button.click.subscribe(onClick);
        root.addChild(button.container);
        return button;
    };
    let accept: Button;
    let refuse: Button | undefined;
    if (spec.refuse !== undefined) {
        const boxes = offerButtonBoxes(OFFER_BUTTON_MIN_WIDTH, true);
        refuse = add(spec.refuse, boxes.refuse!.x, boxes.refuse!.width,
            onRefuse);
        accept = add(spec.accept, boxes.accept.x, boxes.accept.width,
            onAccept);
    } else {
        accept = add(spec.accept, POPUP_BUTTON_X.single, POPUP_OKAY_WIDTH,
            onAccept);
    }
    return { root, accept, refuse };
}
