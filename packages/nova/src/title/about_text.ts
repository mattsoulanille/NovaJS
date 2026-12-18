/**
 * What the title reads out of the game data for its own boxes: the credits'
 * text and picture, the credits dialog's layout, and the no-pilot line.
 */
import { NovaDataType } from 'novadatainterface/nova_data_interface';
import type { NovaIDs } from 'novadatainterface/nova_ids';
import { getDefaultPictData } from 'novadatainterface/pict_data';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { dataDialogId } from '../spaceport/map_dialog_layout.js';
import {
    DESCRIPTION_DIALOG_NUMBER, descriptionLayout, DescriptionLayout,
} from '../spaceport/popup_layout.js';
import { existingAssetIds } from '../spaceport/status_quote.js';

/**
 * The dësc resources holding the original's About box text: 32767 is
 * the credits proper, 32766 the "special thanks" continuation the
 * original reaches through the box's scroll arrows. The About text is
 * NOT in a STR# table -- it lives in these two dëscs.
 */
export const ABOUT_DESC_IDS: readonly string[] = ['nova:32767', 'nova:32766'];
/** The acknowledgements dësc the title's `x` key shows on its own. */
export const ACKNOWLEDGEMENTS_DESC_ID = 'nova:32766';

/** The data's id lists (GameData.ids). When they cannot be read, everything
 * is asked for as if it existed. */
type KnownIds = Promise<Pick<NovaIDs,
    NovaDataType.Description | NovaDataType.PictImage | NovaDataType.Dialog>>;

/**
 * Reads the About credits out of the game data. Returns undefined when
 * the data has no About dësc, so the dialog falls back to its built-in
 * text rather than showing an empty box.
 *
 * `pict` is the picture beside the text: the first dësc's Graphic, in the
 * namespace of the file that wrote the dësc. A Graphic the data has no PICT
 * for (White Dwarf's and Starfleet Adventures' 5005) is the "no picture"
 * id, which still selects the picture frame and leaves its pane empty, as
 * the original does (reference "Scenario titles (scencheck)").
 */
export async function loadAboutText(
    displayAssets: Pick<DisplayAssetDataInterface, 'data'>,
    knownIds: KnownIds, descIds: readonly string[] = ABOUT_DESC_IDS):
    Promise<{ text: string, pict: string | null } | undefined> {
    const known = await knownIds.catch(() => undefined);
    const parts: string[] = [];
    let pict: string | null = null;
    for (const id of descIds) {
        if (known && !known.Description.includes(id)) {
            continue;
        }
        try {
            const desc = await displayAssets.data.Description.get(id);
            if (desc.text.trim()) {
                parts.push(desc.text.trim());
            }
            if (pict === null && desc.graphic > 0) {
                const image = desc.graphicId ?? `nova:${desc.graphic}`;
                pict = known && !known.PictImage.includes(image)
                    ? getDefaultPictData().id : image;
            }
        } catch (e) {
            console.warn(`About text dësc ${id} could not be loaded:`, e);
        }
    }
    return parts.length ? { text: parts.join('\n\n'), pict } : undefined;
}

/**
 * The layout of the data set's own description dialog (DLOG / DITL 3003),
 * which a credits text without a picture is shown in; undefined when it has
 * none (the stock data), so the stock geometry stays.
 */
export async function loadCreditsLayout(
    displayAssets: Pick<DisplayAssetDataInterface, 'data'>,
    knownIds: KnownIds): Promise<DescriptionLayout | undefined> {
    try {
        const id = dataDialogId((await knownIds).Dialog,
            DESCRIPTION_DIALOG_NUMBER);
        return id === undefined ? undefined
            : descriptionLayout(await displayAssets.data.Dialog.get(id));
    } catch (e) {
        console.warn(`Dialog ${DESCRIPTION_DIALOG_NUMBER} could not be loaded:`, e);
        return undefined;
    }
}

/** The stock no-pilot line, for a data set without the table. */
const NO_PILOT_LINE = 'No Pilot File Loaded';
/** Its place in STR# 2002 "misc strings" (0-based). */
const NO_PILOT_STRING = 275;

/**
 * What the original's title shows in place of the pilot block while no
 * pilot is loaded: STR# 2002's "No Pilot File Loaded", or the data set's own
 * (Colosseum: "No pilot file detected. ..."), reference "Total-conversion
 * title screens (tctitle)".
 */
export async function loadNoPilotLine(
    displayAssets: Pick<DisplayAssetDataInterface, 'data' | 'ids'>):
    Promise<string> {
    try {
        const [id] = await existingAssetIds(displayAssets,
            NovaDataType.StringTable, 2002, 'nova');
        const table = id && await displayAssets.data.StringTable.get(id);
        return (table && table.strings[NO_PILOT_STRING]) || NO_PILOT_LINE;
    } catch (e) {
        console.warn('STR# 2002 could not be loaded:', e);
        return NO_PILOT_LINE;
    }
}
