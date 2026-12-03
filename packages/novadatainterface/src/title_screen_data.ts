import { BaseData, getDefaultBaseData } from "./base_data.js";

/**
 * One of the title screen's sprites, from its reserved spïn (EVN Bible,
 * "The spïn resource": 600-605 the main menu buttons, 606 the logo, 607
 * the rollover images, 608-610 the sliding buttons).
 *
 * A spïn names its pictures by number only; "Nova sprites are stored as
 * paired sprite and mask PICT resources, or as rleD/rle8 resources".
 * `source` says which one the data holds for that number (see
 * TitleScreenParse for which wins when both do).
 */
export interface TitleSpriteData {
    /**
     * - `rled`: an rlëD (SpriteSheetFrames `image`; it carries its own
     *   alpha and frame size).
     * - `pict`: a PICT grid (PictImage `image`), with a mask PICT `mask`
     *   ('' when the spïn names none or it does not exist: then opaque).
     *   White in the mask is drawn, black is not.
     * - `none`: the data has neither; nothing is drawn.
     */
    source: 'rled' | 'pict' | 'none';
    /** Global id of the rlëD or PICT. '' for `none`. */
    image: string;
    /** Global id of the mask PICT, or ''. */
    mask: string;
    /** spïn xSize / ySize: one frame's size in pixels. */
    frameWidth: number;
    frameHeight: number;
    /** spïn xTiles / yTiles: the frames' grid, read row by row. Either
     * may be 0 (no frames: Starfleet Adventures' 0 x 0 spïn 610). */
    columns: number;
    rows: number;
}

/** A point on the 1024x768 main-menu background, top-left origin. */
export interface TitlePoint {
    x: number;
    y: number;
}

/**
 * Everything the main menu (title screen) draws, as the data sets it: the
 * cölr resource's layout fields (EVN Bible, "The cölr resource": "Button1x
 * & y ... Position of the six main menu buttons, relative to the top left
 * corner of a 1024x768 main menu background", "LogoX & Y", "RolloverX &
 * Y", "Slide1x & y" ...), its menu font and colours, and the reserved
 * spïns' sprites. Keyed by the cölr's id (the game reads only the first,
 * 128). A total conversion such as Colosseum moves every piece: its own
 * buttons down the left edge, a two-frame logo, a 256x299 rollover, and
 * 2x1 slide strips.
 */
export interface TitleScreenData extends BaseData {
    /** PICT 8000, the 1024x768 background (global id; '' if none). */
    background: string;
    /** cölr MenuFont / MenuFontSize: the pilot block's face. */
    menuFont: string;
    menuFontSize: number;
    /** cölr MenuColor1 & 2 (bright, dim) as 0xRRGGBB. */
    menuBright: number;
    menuDim: number;
    /**
     * The six buttons in spïn order 600-605 (New Pilot, Open Pilot, Quit,
     * Enter Ship, Set Prefs, About), each at cölr Button1..6 (top-left).
     */
    buttons: (TitleSpriteData & { position: TitlePoint })[];
    /** spïn 606 at cölr LogoX & Y (top-left). */
    logo: TitleSpriteData & { position: TitlePoint };
    /** spïn 607 at cölr RolloverX & Y (top-left). */
    rollover: TitleSpriteData & { position: TitlePoint };
    /** spïn 608-610 at cölr Slide1-3 (top-left), upper row first. */
    slides: (TitleSpriteData & { position: TitlePoint })[];
    /**
     * spïn 650, the in-flight mouse cursor (display/cursor_plugin.ts): not
     * on the title, but a reserved spïn read by the same rule. Stock: rlëD
     * 8080; Ashen Galaxy and Acheron: PICT 8080 with mask PICT 8081, a 3x3
     * grid of 23x23 frames.
     */
    cursor: TitleSpriteData;
}

/** The cölr the game reads (as INTERFACE_COLORS_ID). */
export const TITLE_SCREEN_ID = 'nova:128';

function sprite(source: TitleSpriteData['source'], image: string,
    frameWidth: number, frameHeight: number, rows: number, x: number,
    y: number, mask = ''): TitleSpriteData & { position: TitlePoint } {
    return {
        source, image, mask, frameWidth, frameHeight, columns: 1, rows,
        position: { x, y },
    };
}

/**
 * The stock Nova Files title (Nova Graphics 3 spïn 600-610 and cölr 128,
 * Nova Titles 1 PICT 8000): for a data set without a cölr, and the mocks.
 */
export function getDefaultTitleScreenData(): TitleScreenData {
    return {
        ...getDefaultBaseData(),
        background: 'nova:8000',
        menuFont: 'Geneva',
        menuFontSize: 9,
        menuBright: 0xff0000,
        menuDim: 0x800000,
        buttons: [
            sprite('rled', 'nova:8050', 120, 61, 2, 349, 400),
            sprite('rled', 'nova:8051', 99, 60, 2, 344, 464),
            sprite('rled', 'nova:8052', 100, 60, 2, 345, 528),
            sprite('rled', 'nova:8053', 120, 60, 2, 555, 401),
            sprite('rled', 'nova:8054', 99, 61, 2, 581, 464),
            sprite('rled', 'nova:8055', 98, 60, 2, 580, 528),
        ],
        logo: sprite('pict', 'nova:8010', 654, 209, 7, 191, 162),
        rollover: sprite('rled', 'nova:8020', 136, 98, 7, 444, 465),
        slides: [
            sprite('pict', 'nova:8030', 338, 63, 11, 343, 399),
            sprite('pict', 'nova:8031', 351, 64, 10, 337, 462),
            sprite('pict', 'nova:8032', 351, 65, 11, 337, 526),
        ],
        cursor: {
            source: 'rled', image: 'nova:8080', mask: '', frameWidth: 23,
            frameHeight: 23, columns: 3, rows: 3,
        },
    };
}
