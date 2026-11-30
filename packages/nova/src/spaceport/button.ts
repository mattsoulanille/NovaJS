import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { BUTTON_MASK_PICTS, maskedCapSprite } from './button_mask.js';
import {
    buttonLabel, buttonLabelNow, ButtonLabelIndex, buttonLabelsSettled,
    stockButtonLabel,
} from './button_labels.js';

/**
 * A button's visual state: enabled, held down (pressed sprite, grey text),
 * or greyed out. Each has its own cap/middle PICTs (BUTTON_IDS) and font.
 */
export type ButtonState = 'normal' | 'clicked' | 'grey';

const BUTTON_IDS = new Map<ButtonState, {
    left: string, middle: string, right: string,
}>([
    ['normal', {
        left: 'nova:7500',
        middle: 'nova:7501',
        right: 'nova:7502',
    }],
    ['clicked', {
        left: 'nova:7503',
        middle: 'nova:7504',
        right: 'nova:7505'
    }],
    ['grey', {
        left: 'nova:7506',
        middle: 'nova:7507',
        right: 'nova:7508'
    }],
]);

/** Every button PICT (caps and middles, all three states, and the caps'
 * masks: button_mask.ts). */
export const BUTTON_PICTS: readonly string[] = [...BUTTON_IDS.values()]
    .flatMap(({ left, middle, right }) => [left, middle, right])
    .concat(BUTTON_MASK_PICTS);

// The cap sprites' inset: the left cap (13 px wide) ends here and the
// middle starts here, so the left cap's sprite starts at the container's
// x. A whole pixel, so a button at a whole-pixel position draws its caps
// and middle on the pixel grid (it was 13.2, which put every cap and
// middle a fifth of a pixel off and let LINEAR sampling soften them).
// Tracker issue: derive this and the button height below from the cap
// textures instead of constants (mirrored as shipyard_content.ts
// BUTTON_CAP_WIDTH).
const LEFT_POS = 13;
/** A button's sprite height (the 25 px cap and middle PICTs; see the
 * LEFT_POS note). */
const BUTTON_HEIGHT = 25;
/**
 * The widest a button draws: a wider button shows only its leftmost
 * 200 px (refreshClip; MEASURED on offer buttons of 230 and 360 px, cut
 * flat at their 200th column; GUESS that every other button does too).
 */
export const BUTTON_DRAW_LIMIT = 200;

/** Modifier state of a button click. `option` is the option/alt key,
 * which the original uses for bulk buy/sell quantity entry. */
export interface ButtonClick {
    option: boolean;
    /** The shift key was held: the debug trade override modifier. */
    shift: boolean;
}

/** A pointer event the press state machine reacts to. */
export type PressEvent = 'down' | 'up' | 'upoutside';

/** What a press event does to a button. `state` undefined = unchanged. */
export interface PressResult {
    state: ButtonState | undefined;
    pressedFrom: ButtonState | undefined;
    /** Whether this release fires the click. */
    fire: boolean;
}

/**
 * The button press state machine, pure so it is testable without PIXI.
 *
 * A GREYED button ignores presses entirely: no pressed flash on down,
 * and — because no press was recorded — release (on or off the button)
 * neither fires a click nor bounces the visual back to an
 * enabled-looking 'normal'. (Shipped bug: down unconditionally showed
 * 'clicked' and up unconditionally restored 'normal', so clicking a
 * greyed button made it flash pressed and then look clickable.)
 *
 * A drag-off release restores the state the press started from rather
 * than 'normal', so a button greyed mid-press stays grey; without an
 * active press it changes nothing.
 */
export function pressTransition(currentState: ButtonState,
    pressedFrom: ButtonState | undefined, event: PressEvent,
    /** Let a GREY button take the press anyway (debug override). */
    pressGrey = false): PressResult {
    const unchanged = { state: undefined, pressedFrom, fire: false };
    switch (event) {
        case 'down':
            if (currentState === 'grey' && !pressGrey) {
                return unchanged;
            }
            return { state: 'clicked', pressedFrom: currentState, fire: false };
        case 'up':
            if (pressedFrom === undefined) {
                return unchanged;
            }
            // A grey button pressed through the override goes back to grey
            // (its owner re-greys on refresh anyway); everything else
            // releases to normal.
            return {
                state: pressedFrom === 'grey' ? 'grey' : 'normal',
                pressedFrom: undefined, fire: true,
            };
        case 'upoutside':
            if (pressedFrom === undefined) {
                return unchanged;
            }
            return { state: pressedFrom, pressedFrom: undefined, fire: false };
    }
}

/** The caption face of an enabled button (the cölr button font). */
const NORMAL_FONT: Partial<PIXI.ITextStyle> = {
    fontFamily: "Geneva", fontSize: 12, fill: 0xffffff, align: 'center',
};

/**
 * How wide a caption draws in the buttons' face: what a dialog that sizes
 * its buttons to their labels measures (the mission offer:
 * popup_layout.ts offerButtonWidth).
 */
export function buttonLabelWidth(text: string): number {
    return PIXI.TextMetrics.measureText(text,
        new PIXI.TextStyle(NORMAL_FONT)).width;
}

export class Button {
    container = new PIXI.Container();
    private states = new Map<ButtonState, PIXI.Container>();
    /**
     * When set, a press on a GREYED button is accepted if this returns true
     * for the pointer event (the outfitter's shift+click debug override).
     */
    pressGreyIf?: (event: PIXI.FederatedPointerEvent) => boolean;
    readonly click = new Subject<ButtonClick>();
    /**
     * Fires on a press-DOWN that the state machine accepted (i.e. never on
     * a greyed button), for press-and-hold controls such as the popup
     * scroll arrows. `click` remains the release-on-button event.
     */
    readonly press = new Subject<void>();
    private text: PIXI.Text;
    /** The draw-box mask, when the button would show outside it. */
    private clip?: PIXI.Graphics;
    private wrappedState: ButtonState = 'normal';
    /** The state to restore if this press is cancelled off the button. */
    private pressedFrom?: ButtonState;

    /** Applies a {@link pressTransition} result; returns its `fire`. */
    private applyPress(result: PressResult): boolean {
        this.pressedFrom = result.pressedFrom;
        if (result.state !== undefined) {
            this.state = result.state;
        }
        return result.fire;
    }
    private width: number;

    // See colr resource                                                              
    private font = new Map<ButtonState, Partial<PIXI.ITextStyle>>([
        ["normal", NORMAL_FONT],
        ["clicked", { fontFamily: "Geneva", fontSize: 12, fill: 0x808080, align: 'center' } as const],
        ["grey", { fontFamily: "Geneva", fontSize: 12, fill: 0x262626, align: 'center' } as const],
    ]);


    /**
     * `label` is the caption, or an index into STR# 150 (button_labels.ts
     * {@link ButtonLabel}): the data's caption there, the stock one as
     * the fallback.
     */
    constructor(private displayAssets: DisplayAssetDataInterface,
        label: string | ButtonLabelIndex,
        width?: number, position?: { x: number, y: number },
        private buttonIds = BUTTON_IDS) {
        const text = typeof label === 'number'
            ? buttonLabelNow(displayAssets, label) : label;
        // Named for scene-graph queries (debugging and headless UI
        // driving); updated captions keep the original name. A caption
        // from STR# 150 is named by its STOCK wording, whatever a plug-in
        // calls it.
        this.container.name = `Button:${typeof label === 'number'
            ? stockButtonLabel(label) : label}`;
        if (typeof label === 'number'
            && !buttonLabelsSettled(displayAssets)) {
            void this.captionWhenLoaded(label, text);
        }
        this.container.position.x = position?.x ?? 0;
        this.container.position.y = position?.y ?? 0;

        this.text = new PIXI.Text(text, this.font.get("normal")!);
        this.text.anchor.x = 0.5;
        this.text.anchor.y = 0.5;

        const textMetrics = PIXI.TextMetrics.measureText(text,
            this.text.style as PIXI.TextStyle); // This required cast may be a types bug
        // A whole pixel too, so the right cap lands on the grid.
        this.width = width ?? Math.round(textMetrics.width);

        const height = BUTTON_HEIGHT;
        this.text.position.x = LEFT_POS + this.width / 2;
        this.text.position.y = height / 2;

        // Create a container for each state
        for (const name of this.buttonIds.keys()) {
            const container = new PIXI.Container();
            this.container.addChild(container);
            this.states.set(name, container);
        }

        // Set the correct container as visible
        this.state = this.wrappedState;

        this.container.interactive = true;
        this.container.cursor = 'pointer';
        this.container.on('pointerdown', (event: PIXI.FederatedPointerEvent) => {
            const result = pressTransition(
                this.wrappedState, this.pressedFrom, 'down',
                this.pressGreyIf?.(event) ?? false);
            this.applyPress(result);
            if (result.state === 'clicked') {
                this.press.next();
            }
        });

        this.container.on('pointerup', (event: PIXI.FederatedPointerEvent) => {
            if (this.applyPress(pressTransition(
                this.wrappedState, this.pressedFrom, 'up'))) {
                this.click.next({ option: event.altKey, shift: event.shiftKey });
            }
        });

        // Releasing the pointer OFF the button cancels the press. Without
        // this the button stays stuck in 'clicked' forever: 'clicked' draws
        // the pressed sprite with grey text, so it is indistinguishable
        // from a disabled button, and refresh loops that skip repainting a
        // 'clicked' row (see the plunder dialog) never recover it. Dialogs
        // are built once per world, so one stray drag-off used to leave a
        // permanently "greyed" button for the rest of the session. Restores
        // the state the button had BEFORE the press, so a genuinely grey
        // button does not come back looking enabled, and fires no click.
        this.container.on('pointerupoutside', () => {
            this.applyPress(pressTransition(
                this.wrappedState, this.pressedFrom, 'upoutside'));
        });

        // The button's rect is what it answers to, overflowing caption or
        // not (the original tracks a click by the dialog item's rect). A
        // button cut by refreshClip's mask answers only where it draws.
        this.container.hitArea = new PIXI.Rectangle(0, 0,
            this.totalWidth, BUTTON_HEIGHT);

        for (const [name, { left, middle, right }] of this.buttonIds) {
            const stateContainer = this.states.get(name);
            if (!stateContainer) {
                throw new Error('Button missing state container');
            }
            // The caps go through their masks (button_mask.ts), so the
            // panel shows around the rounded ends as in the original.
            const leftSprite = maskedCapSprite(this.displayAssets, left);
            leftSprite.anchor.x = 1;
            leftSprite.position.x = LEFT_POS;
            stateContainer.addChild(leftSprite);

            const middleSprite = new PIXI.TilingSprite(
                this.displayAssets.textureFromPict(middle), this.width,
                BUTTON_HEIGHT);
            middleSprite.position.x = LEFT_POS;
            stateContainer.addChild(middleSprite);

            const rightSprite = maskedCapSprite(this.displayAssets, right);
            rightSprite.position.x = LEFT_POS + this.width;
            stateContainer.addChild(rightSprite);

            this.states.set(name, stateContainer);
        }
        this.container.addChild(this.text);
        this.refreshClip();
    }

    /** The whole button, both caps included: its rect's width. */
    private get totalWidth(): number {
        return this.width + 2 * LEFT_POS;
    }

    /**
     * A button shows only inside its rect, and only its leftmost
     * BUTTON_DRAW_LIMIT px: a caption wider than the rect is cut at the
     * rect's edges, and a button wider than 200 px (an offer sized to a
     * long label) loses its right end, cap and all (reference "Offer
     * buttons fit their labels, 2026-11-28": 200 px pills cut flat). The
     * mask is only built when something would show outside that box.
     */
    private refreshClip() {
        const clipWidth = Math.min(this.totalWidth, BUTTON_DRAW_LIMIT);
        const needed = this.totalWidth > BUTTON_DRAW_LIMIT
            || this.text.width > clipWidth;
        if (!needed) {
            if (this.clip) {
                this.container.mask = null;
                this.clip.destroy();
                this.clip = undefined;
            }
            return;
        }
        if (!this.clip) {
            this.clip = new PIXI.Graphics();
            this.container.addChild(this.clip);
            this.container.mask = this.clip;
        }
        this.clip.clear().beginFill(0xffffff)
            .drawRect(0, 0, clipWidth, BUTTON_HEIGHT).endFill();
    }

    /**
     * A keyboard shortcut's press: fires `click` exactly as a pointer click
     * on the button does, so the key runs the button's own handler rather
     * than a parallel copy of it. A GREYED button ignores it, the same way
     * {@link pressTransition} ignores a pointer press on one. Returns
     * whether the click fired.
     */
    activate(): boolean {
        if (this.wrappedState === 'grey') {
            return false;
        }
        this.click.next({ option: false, shift: false });
        return true;
    }

    /**
     * A button built before STR# 150 was read: once it is, the data's
     * caption replaces the stock one, unless the caption was set since.
     */
    private async captionWhenLoaded(index: ButtonLabelIndex,
        built: string) {
        const caption = await buttonLabel(this.displayAssets, index);
        if (caption !== built && !this.text.destroyed
            && this.text.text === built) {
            this.setLabel(caption);
        }
    }

    /**
     * Replaces the button caption (e.g. a mïsn's custom accept/refuse
     * label), from text or an STR# 150 index. The button keeps its
     * constructed width.
     */
    setLabel(label: string | ButtonLabelIndex) {
        this.text.text = typeof label === 'number'
            ? buttonLabelNow(this.displayAssets, label) : label;
        this.refreshClip();
    }

    /** The button's caption as drawn. */
    get label(): string {
        return this.text.text;
    }

    /**
     * Restyles the caption in every state; the per-state colours (the colr
     * ones) stay unless `style` sets a fill. The comm dialogs set their
     * labels in a lighter face than the spaceport's (hail_layout
     * COMM_BUTTON_FONT).
     */
    setLabelFont(style: Partial<PIXI.ITextStyle>) {
        for (const [state, font] of this.font) {
            this.font.set(state, { ...font, ...style });
        }
        this.state = this.wrappedState;
        this.refreshClip();
    }

    set state(state: ButtonState) {
        for (const container of this.states.values()) {
            container.visible = false;
        }
        const container = this.states.get(state);
        if (container) {
            container.visible = true;
        }

        const font = this.font.get(state);
        if (font) {
            this.text.style = font;
        }

        this.wrappedState = state;
    }

    get state() {
        return this.wrappedState;
    }
}
