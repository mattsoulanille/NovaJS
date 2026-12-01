import * as PIXI from 'pixi.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { Button } from './button.js';
import { SELECTION_COLOR } from './dialog_layout.js';
import { POPUP_FONT, POPUP_FRAMES } from './offer_popup.js';
import {
    OFFER_BUTTON_MIN_WIDTH, offerButtonBoxes, POPUP_BUTTON_BOTTOM_GAP,
    POPUP_BUTTON_CAP_WIDTH, POPUP_BUTTON_X, POPUP_LINE_HEIGHT,
    POPUP_OKAY_WIDTH, POPUP_TEXT_MARGIN, POPUP_TEXT_TOP, POPUP_TOP_HEIGHT,
    POPUP_WIDTH, tiledPopupLayout, wrapMissionText,
} from './popup_layout.js';

/**
 * The "Nova-style game dialogs" enhancement (enhNovaStyleDialogs, OFF by
 * default): an in-game alert or quantity dialog drawn on the game's own
 * briefing popup frame (PICTs 8524-8526, the frame of the bar's "There
 * are no ships available for hire." notice) with its red pill buttons,
 * instead of the white Mac OS alert the original shows for most of them.
 * The outfitter's sell refusals draw this way always: the original shows
 * them in exactly this frame, 441 x 115, text 14 px down to the caps, a
 * lone Okay where a notice's goes (reference "Outfitter sell refusals and
 * quantity dialogs (dialogs)", 2026-12-01). For the others it is a NovaJS
 * look (Matthew 2026-12-01 asked to see it): the refuse / accept pair at
 * the mission offer's No / Yes anchors (popup_layout.ts). Built fresh for each show (the frame's height
 * follows the text), by alert_confirm.ts and quantity_dialog.ts.
 */
export interface NovaDialogSpec {
    /** The message, wrapped as mission text wraps; '' for none. */
    text: string;
    /** The default button's caption (Return presses it). */
    accept: string;
    /** The cancel button's caption; none for a one-button notice. */
    refuse?: string;
    /** A one-line entry field, centred in the frame: the quantity row. */
    field?: { label: string, width: number };
}

/** Where the entry field went, for the owner to draw its contents. */
export interface NovaDialogField {
    /** The field's box, in the dialog's container coordinates. */
    box: PIXI.Rectangle;
    label: PIXI.Text;
}

export interface NovaDialogParts {
    /** Everything drawn, centred on (0, 0). */
    root: PIXI.Container;
    accept: Button;
    refuse?: Button;
    field?: NovaDialogField;
}

/** The field's height: one 12 px text line and a 2 px margin each side. */
export const NOVA_FIELD_HEIGHT = 16;
/** Gap between the field's label and its box. */
const FIELD_LABEL_GAP = 8;
/** The digits' inset from the field's left edge. */
export const NOVA_FIELD_TEXT_INSET = 4;
/** The field's selection highlight: the lists' dark red selection bar. */
export const NOVA_SELECTION_COLOR = SELECTION_COLOR;
/** Lines of frame the field row takes (its 16 px and some air). */
const FIELD_ROW_LINES = 2;
/** The briefing frame: a notice, not a mission offer. */
const FRAME = POPUP_FRAMES.briefing;

/** Text in the mission popups' face (Geneva 9.4 on a 12 px pitch). */
export function novaDialogText(text: string): PIXI.Text {
    return new PIXI.Text(text, new PIXI.TextStyle(POPUP_FONT));
}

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
    const lineCount = lines.length + (spec.field ? FIELD_ROW_LINES : 0);
    const layout = tiledPopupLayout(Math.max(1, lineCount));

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

    const textTop = originY + POPUP_TEXT_TOP;
    if (lines.length > 0) {
        const message = new PIXI.Text(lines.join('\n'), style);
        message.name = 'NovaDialogText';
        message.position.set(originX + POPUP_TEXT_MARGIN, textTop);
        root.addChild(message);
    }

    let field: NovaDialogField | undefined;
    if (spec.field) {
        const label = novaDialogText(spec.field.label);
        const rowWidth = Math.round(label.width) + FIELD_LABEL_GAP
            + spec.field.width;
        // With a message the row follows it; alone (the quantity dialog)
        // it is centred in the frame's text area.
        const rowTop = lines.length > 0
            ? textTop + lines.length * POPUP_LINE_HEIGHT + 4
            : originY + POPUP_TOP_HEIGHT
                + Math.floor((layout.middleHeight - NOVA_FIELD_HEIGHT) / 2);
        const rowLeft = -Math.floor(rowWidth / 2);
        // Geneva's caps sit 3 px into its box (dialog_layout.ts): one
        // pixel up puts them in the middle of the 16 px field.
        label.position.set(rowLeft, rowTop + 1);
        const box = new PIXI.Rectangle(
            rowLeft + Math.round(label.width) + FIELD_LABEL_GAP, rowTop,
            spec.field.width, NOVA_FIELD_HEIGHT);
        const edge = new PIXI.Graphics()
            .lineStyle(1, 0x8c8c8c)
            .beginFill(0x000000)
            .drawRect(box.x + 0.5, box.y + 0.5, box.width - 1,
                box.height - 1)
            .endFill();
        root.addChild(label, edge);
        field = { box, label };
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
    return { root, accept, refuse, field };
}
