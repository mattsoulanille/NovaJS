import { TitlePoint, TitleScreenData, TitleSpriteData } from "novadatainterface/title_screen_data";
import { ColrResource, Point } from "../resource_parsers/colr_resource.js";
import { NovaResources } from "../resource_parsers/resource_holder_base.js";
import { SpinResource } from "../resource_parsers/spin_resource.js";
import { BaseParse } from "./base_parse.js";

/** The reserved title spïns (EVN Bible, "The spïn resource"). */
export const TITLE_BUTTON_SPINS = [600, 601, 602, 603, 604, 605];
export const TITLE_LOGO_SPIN = 606;
export const TITLE_ROLLOVER_SPIN = 607;
export const TITLE_SLIDE_SPINS = [608, 609, 610];
/** The in-flight cursor's spïn (stock rlëD 8080). */
export const CURSOR_SPIN = 650;
/** The main-menu background. */
export const TITLE_BACKGROUND_PICT = 8000;

/**
 * Which picture a spïn's SpritesID names, and its mask. "Nova sprites are
 * stored as paired sprite and mask PICT resources, or as rleD/rle8
 * resources" (EVN Bible), so the number may be either.
 *
 * When BOTH exist the rlëD is drawn: MEASURED on the original (reference
 * "Total-conversion title screens (tctitle)"): Colosseum installed as
 * plug-ins over the stock Nova Files draws the STOCK red rlëD 8050-8055
 * buttons (and the stock rlëD 8020 emblem) at ITS cölr positions, over its
 * own buttons painted into its background; its PICT 8050-8055 / 8020 are
 * drawn only when no rlëD of that number exists (Colosseum installed as
 * its readme says, in place of the Nova Files: its developer's own
 * screenshot shows its PICT buttons).
 *
 * A mask the data does not have (Star Wars SAE's spïns still name the stock
 * 8060-8065, which no file defines) draws the sprite opaque.
 */
export function titleSprite(idSpace: NovaResources, spin: SpinResource | undefined)
    : TitleSpriteData {
    if (!spin) {
        return {
            source: 'none', image: '', mask: '', frameWidth: 0,
            frameHeight: 0, columns: 1, rows: 1,
        };
    }
    const [frameWidth, frameHeight] = spin.spriteSize;
    const [columns, rows] = spin.spriteTiles;
    const shape = {
        frameWidth: Math.max(0, frameWidth), frameHeight: Math.max(0, frameHeight),
        // As the data says, 0 included: Starfleet Adventures' spïn 610 is
        // 0 x 0 tiles, a slide of NO frames (its row lands at once).
        columns: Math.max(0, columns), rows: Math.max(0, rows),
    };
    const rled = idSpace.rlëD[spin.spriteID];
    if (rled) {
        return { source: 'rled', image: rled.globalID, mask: '', ...shape };
    }
    const pict = idSpace.PICT[spin.spriteID];
    if (pict) {
        const mask = spin.maskID > 0 ? idSpace.PICT[spin.maskID] : undefined;
        return {
            source: 'pict', image: pict.globalID, mask: mask?.globalID ?? '',
            ...shape,
        };
    }
    return { source: 'none', image: '', mask: '', ...shape };
}

function at(sprite: TitleSpriteData, point: Point)
    : TitleSpriteData & { position: TitlePoint } {
    return { ...sprite, position: { x: point.x, y: point.y } };
}

/**
 * The main menu as the data sets it: the cölr's layout, menu font and
 * colours, and the reserved spïns' sprites, looked up in the cölr's own id
 * space (a plug-in's cölr finds its plug-in's spïns and pictures, and a
 * stock spïn a plug-in overrides is the plug-in's).
 */
export async function TitleScreenParse(colr: ColrResource,
    notFoundFunction: (m: string) => void): Promise<TitleScreenData> {
    const base = await BaseParse(colr, notFoundFunction);
    const idSpace = colr.idSpace;
    const spin = (id: number) => idSpace.spïn[id] as SpinResource | undefined;
    const slidePoints = [colr.slide1, colr.slide2, colr.slide3];
    return {
        ...base,
        background: idSpace.PICT[TITLE_BACKGROUND_PICT]?.globalID ?? '',
        menuFont: colr.menuFont,
        menuFontSize: colr.menuFontSize,
        menuBright: colr.menuBright & 0xffffff,
        menuDim: colr.menuDim & 0xffffff,
        buttons: TITLE_BUTTON_SPINS.map((id, i) =>
            at(titleSprite(idSpace, spin(id)), colr.menuButtons[i])),
        logo: at(titleSprite(idSpace, spin(TITLE_LOGO_SPIN)), colr.logoPosition),
        rollover: at(titleSprite(idSpace, spin(TITLE_ROLLOVER_SPIN)),
            colr.rolloverPosition),
        slides: TITLE_SLIDE_SPINS.map((id, i) =>
            at(titleSprite(idSpace, spin(id)), slidePoints[i])),
        cursor: titleSprite(idSpace, spin(CURSOR_SPIN)),
    };
}
