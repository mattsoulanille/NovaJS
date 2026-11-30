/**
 * The text the shipyard's price pane shows, kept free of PIXI so it can
 * be unit-tested the way display/status_bar_content.ts is.
 *
 * The layout and wording come from the original, measured against
 * ui_screenshots/original_macos_screenshots/shipyard/earth_spaceport.png,
 * which shows the pane under the ship picture reading:
 *
 *     Ship Price:    10,000 cr
 *     Trade-In:      70,500 cr
 *
 *     Final Price:   0 cr
 *
 *     You Have:      546,553 cr
 *
 * (that shot is a Shuttle selected while flying something far more
 * valuable, which is why the trade-in dwarfs the price and the final
 * price is the clamped 0 of shipPurchasePrice's judgment call 4).
 *
 * Every number here is produced by the same shipyard_rules functions the
 * purchase itself charges through -- shipListPrice, tradeInValue and
 * shipPurchasePrice -- so the quoted price can never drift from the amount
 * debited. In particular the exclusion of persistent (oütf 0x0004) outfits
 * from the trade-in, and the ränk PriceMod applied to the "Ship Price" line
 * (price_mod.ts), are inherited rather than restated.
 */
import { ShipData } from 'novadatainterface/ship_data';
import { ButtonLabel, ButtonLabelIndex } from './button_labels.js';
import { formatPrice } from './format_price.js';
import {
    ShipPurchaseContext,
    shipListPrice,
    shipPurchasePrice,
    tradeInValue,
} from './shipyard_rules.js';

/** The four label/value rows of the shipyard's price pane. */
export interface ShipyardPriceReadout {
    /** The selected ship's list price (shïp Cost). */
    shipPrice: string;
    /** What the current ship and its non-persistent outfits are worth. */
    tradeIn: string;
    /** What the player is actually charged: price - trade-in, min 0. */
    finalPrice: string;
    /** The player's credits. */
    youHave: string;
}

/** The labels, in the original's wording and row order. */
export const SHIPYARD_PRICE_LABELS = {
    shipPrice: 'Ship Price:',
    tradeIn: 'Trade-In:',
    finalPrice: 'Final Price:',
    youHave: 'You Have:',
} as const;

/**
 * The price pane's two columns, in menu-container coordinates (the menu
 * is centred, so screen x = 960 + these).
 *
 * Measured on earth_spaceport.png: the labels' ink begins at screen x
 * 1192 and the values' at 1262. Our PIXI.Text draws its first glyph at
 * the box's left edge, so the boxes go at 1192 / 1262.
 *
 * These are NOT the outfitter's columns, which an earlier comment here
 * asserted: the SAME string "You Have:" starts at x 1192 in
 * shipyard/earth_spaceport.png but at x 1196 in
 * outfitter/earth_outfitter_cant_hold_any.png. The original's outfitter
 * info pane sits four pixels right (and one pixel down) of the
 * shipyard's, so each menu carries its own numbers.
 */
export const SHIPYARD_PRICE_COLUMNS = { label: 232, value: 302 } as const;

/**
 * The y of each price row: the PIXI.Text box top, whose ink starts 2px
 * lower. Measured at ink rows 598 / 610 / 634 / 658 in
 * earth_spaceport.png -- a 12px line pitch with a blank line before
 * "Final Price:" and another before "You Have:".
 */
export const SHIPYARD_PRICE_ROWS = {
    shipPrice: 56,
    tradeIn: 68,
    finalPrice: 92,
    youHave: 116,
} as const;

/** One pill in the shipyard's button row. */
export interface ShipyardButtonSpec {
    /** The caption the original prints on the pill: an STR# 150 index
     * (button_labels.ts), or literal text for a NovaJS-only pill. */
    label: string | ButtonLabelIndex;
    /**
     * The width handed to Button: the tiling middle only. The two end
     * caps add roughly BUTTON_CAP_WIDTH each, so the pill on screen is
     * wider than this by about 2 * BUTTON_CAP_WIDTH.
     */
    width: number;
    x: number;
    y: number;
}

/**
 * Button.LEFT_POS -- the cap sprites' inset, which stands in for the cap
 * texture's width (a tracker issue, noted at button.ts). Mirrored here so the
 * layout specs can reason about a pill's rendered extent.
 */
export const BUTTON_CAP_WIDTH = 13;

/**
 * The shipyard's button row: "Info", "Buy Ship", "Done", measured off
 * earth_spaceport.png rather than guessed.
 *
 * How the numbers were taken: the pills' red faces sit at screen x
 * 836-910 / 948-1042 / 1063-1157, all on the same row. Against our own
 * capture, a pill's red face starts a fixed offset right of the
 * container's x and runs (width + 12)px, which inverts to the x and
 * width here (confirmed by sweeping the row horizontally: dx=0 is the
 * minimum).
 *
 * The y is NOT inferrable the same way -- the red face sits low inside
 * the 25px pill sprite, so matching red-face rows lands the sprite
 * wrong. It was swept instead, moving the row a pixel at a time in the
 * live page and diffing the region against the reference
 * (visual_compare/sweep_button_y.mjs): a clean V with its minimum at
 * 128, 20.4% against 46-63% for the neighbourhood.
 *
 * The original's middle pill says "Buy Ship", not "Buy" -- and it is
 * visibly wider than the Info pill, which is what gave the old
 * uniform-60 row away.
 */
export const SHIPYARD_BUTTONS = {
    info: { label: ButtonLabel.Info, width: 63, x: -129, y: 128 },
    buy: { label: ButtonLabel.BuyShip, width: 83, x: -17, y: 128 },
    done: { label: ButtonLabel.Done, width: 83, x: 98, y: 128 },
} as const satisfies Record<string, ShipyardButtonSpec>;

/**
 * The 8501 frame's lower-right price pane -- the black well the four price
 * rows sit in -- in menu-container coordinates (the frame is centred, so
 * PICT x 610..756 / y 214..313 land here). Nothing NovaJS adds may go in
 * it: the original draws only the price rows there.
 */
export const SHIPYARD_PRICE_PANE = {
    left: 227, top: 52, right: 374, bottom: 152,
} as const;

/**
 * The scroll arrows' disc centres, the original's (R8 wave-5
 * 05-shipyard.png: screen (731, 678.5) and (761, 678.5)). Each arrow's
 * caps reach 13px either side of its centre (scroll_arrow.ts's
 * SCROLL_ARROW_PIVOT).
 */
export const SHIPYARD_SCROLL_ARROWS = {
    up: { x: -229, y: 138.5 },
    down: { x: -199, y: 138.5 },
    halfWidth: 13,
} as const;

/** A search field's well: top-left corner and width (its height is
 * shop_search.ts's SEARCH_FIELD_SIZE.height). */
export interface SearchFieldSpec {
    x: number;
    y: number;
    width: number;
}

/** The shipyard's two NovaJS additions on its bottom rail. */
export interface ShipyardRailLayout {
    /** The shop search field (enhShopSearch). */
    search: SearchFieldSpec;
    /** The hangar's Your Ships pill (enhShipStorage, docs/ship_storage.md);
     * absent while ship storage is off, when the pill is hidden. Kept out
     * of SHIPYARD_BUTTONS, which is the original's set as measured. */
    hangar?: ShipyardButtonSpec;
}

/** The search field's usual spot, the outfitter's too: the rail's left
 * end, under the grid, its middle level with the arrows'. */
const SEARCH_WIDE: SearchFieldSpec = { x: -370, y: 130, width: 122 };

/**
 * Where the shipyard puts its two NovaJS additions, neither of which the
 * original has, on the 8501 frame.
 *
 * The frame leaves them only the bottom rail under the grid: the price
 * pane fills the lower right down to the frame's edge
 * ({@link SHIPYARD_PRICE_PANE}), the original's Info / Buy Ship / Done
 * row fills the rail under the description, and the scroll arrows sit
 * where the original draws them. That leaves two free stretches: the
 * rail's left end (x -374 .. -242, 132px) and the gap between the down
 * arrow and Info (x -186 .. -129, 57px).
 *
 * - Ship storage off: the search field keeps its usual 122px at the left
 *   end, as in the outfitter.
 * - Ship storage on: the Your Ships pill (83 wide, as Buy Ship and Done)
 *   takes the left end, on the other pills' row -- a pill needs 76px at
 *   the very least, so the left end is the only stretch it fits -- and the
 *   search field moves into the gap, narrowed to 50px (about eight
 *   characters; a longer query scrolls, shop_search.ts).
 *
 * (Until 2026-11-28 the pill sat inside the price pane, under "You
 * Have:".)
 */
export function shipyardRailLayout(shipStorage: boolean): ShipyardRailLayout {
    if (!shipStorage) {
        return { search: SEARCH_WIDE };
    }
    const gapLeft = SHIPYARD_SCROLL_ARROWS.down.x
        + SHIPYARD_SCROLL_ARROWS.halfWidth;
    const gapRight = SHIPYARD_BUTTONS.info.x;
    const margin = 3;
    return {
        search: {
            x: gapLeft + margin, y: SEARCH_WIDE.y,
            width: gapRight - gapLeft - 2 * margin - 1,
        },
        hangar: {
            label: 'Your Ships', width: 83, x: SEARCH_WIDE.x,
            y: SHIPYARD_BUTTONS.info.y,
        },
    };
}

/**
 * How far right a pill reaches in container coordinates: its x plus the
 * tiling middle, plus a cap at each end.
 */
export function buttonRightEdge(spec: ShipyardButtonSpec): number {
    return spec.x + spec.width + 2 * BUTTON_CAP_WIDTH;
}

/**
 * The price pane for `newShip` given the player's current state, or
 * undefined when there is nothing to price yet -- no selection, or the
 * current hull's ShipData still loading. The menu blanks the pane in
 * that case rather than quote a trade-in computed from an incomplete
 * valuation, which is the same reason canBuyShip is refused there.
 */
export function shipyardPriceReadout(newShip: ShipData | undefined,
    context: ShipPurchaseContext | undefined,
    /** A buy-and-keep (ship storage): nothing traded in, the full price. */
    keep = false): ShipyardPriceReadout | undefined {
    if (!newShip || !context) {
        return undefined;
    }
    const listPrice = shipListPrice(newShip, context);
    return {
        shipPrice: formatPrice(listPrice),
        tradeIn: formatPrice(keep ? 0 : tradeInValue(context)),
        finalPrice: formatPrice(keep ? listPrice
            : shipPurchasePrice(newShip, context)),
        youHave: formatPrice(context.credits),
    };
}
