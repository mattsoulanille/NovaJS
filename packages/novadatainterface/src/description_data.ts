import { BaseData, getDefaultBaseData } from "./base_data.js";

/**
 * A block of descriptive text (a dësc resource): spaceport bar descriptions,
 * mission briefings, outfit and ship descriptions, and so on.
 */
export interface DescriptionData extends BaseData {
    /**
     * The description text. Line endings are normalized to "\n" by the parser
     * (the resource itself stores classic-Mac "\r").
     */
    text: string;
    /** 'PICT' id shown alongside the text; -1 = none. */
    graphic: number;
    /**
     * The global id of that PICT, resolved in the id space of the file that
     * wrote the dësc (a plug-in's About text names its own picture: "SAE
     * ...:20416", not "nova:20416"). Absent when there is no graphic, or
     * when the data has no such PICT.
     */
    graphicId?: string;
    /**
     * The QuickTime movie file the dësc names (its MovieFile field), a
     * bare file name in the game's data folder; "" = none. The stock data
     * uses it only on the Galactic Racing Network's race dëscs
     * (32760-32763 name "Race 1.mov" .. "Race 4.mov").
     */
    movieFile: string;
}

export function getDefaultDescriptionData(): DescriptionData {
    return {
        ...getDefaultBaseData(),
        text: "",
        graphic: -1,
        movieFile: "",
    };
}
