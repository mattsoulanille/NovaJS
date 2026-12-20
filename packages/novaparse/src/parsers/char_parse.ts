import { parseCommodityBasePrices, PlayerStartData } from "novadatainterface/player_start_data";
import { BaseData } from "novadatainterface/base_data";
import { CharResource } from "../resource_parsers/char_resource.js";
import { BaseParse } from "./base_parse.js";

/**
 * Maps a parsed chär resource onto the PlayerStartData shape. Local
 * resource ids (ship, systems, govts) are resolved to global ids, and
 * the intro dësc is resolved to its text.
 */
export async function CharParse(char: CharResource,
    notFoundFunction: (m: string) => void): Promise<PlayerStartData> {
    const base: BaseData = await BaseParse(char, notFoundFunction);

    const shipResource = char.idSpace.shïp[char.startingShip];
    let ship = "default";
    if (shipResource) {
        ship = shipResource.globalID;
    } else {
        notFoundFunction("chär " + base.id + " starting shïp "
            + char.startingShip + " not found");
    }

    const systems: string[] = [];
    for (const systemId of char.startingSystems) {
        const system = char.idSpace.sÿst[systemId];
        if (system) {
            systems.push(system.globalID);
        } else {
            notFoundFunction("chär " + base.id + " starting sÿst "
                + systemId + " not found");
        }
    }

    // Bible: "if all four of these fields are set to -1, the player will
    // be placed in system ID 128 as a default" (resolved like any other
    // reference, so a plug-in's sÿst 128 is the one it means).
    if (char.startingSystems.length === 0) {
        const fallback = char.idSpace.sÿst[128];
        if (fallback) {
            systems.push(fallback.globalID);
        }
    }

    // IntroPict1-4 with their PictDelay1-4 (seconds). A picture the data
    // does not hold cannot be shown: it is dropped, not waited out.
    const introPicts: { pict: string, delay: number }[] = [];
    for (const { pict, delay } of char.introPicts) {
        const pictResource = char.idSpace.PICT[pict];
        if (pictResource) {
            introPicts.push({ pict: pictResource.globalID, delay });
        } else {
            notFoundFunction("chär " + base.id + " intro PICT "
                + pict + " not found");
        }
    }
    const introDesc = char.introText >= 0
        ? char.idSpace.dësc[char.introText] : undefined;
    const introGraphic = introDesc && introDesc.graphic > 0
        ? char.idSpace.PICT[introDesc.graphic] : undefined;

    const govtStatuses: { govt: string, status: number }[] = [];
    for (const { govt, status } of char.govtStatuses) {
        const govtResource = char.idSpace.gövt[govt];
        if (govtResource) {
            govtStatuses.push({ govt: govtResource.globalID, status });
        }
    }

    // The standard-cargo display names are STR# 4000 (the proper-case
    // list), STR# 4001 (the lowercase list running text uses) and STR#
    // 4002 (the abbreviations the status bar's "Special:" readout
    // shows). A missing resource falls back to the built-in names.
    const cargoNames = char.idSpace["STR#"][4000]?.strings ?? [];
    const cargoNamesLower = char.idSpace["STR#"][4001]?.strings ?? [];
    const cargoAbbrevs = char.idSpace["STR#"][4002]?.strings ?? [];
    // STR# 4004: the standard commodities' base prices, as strings. A
    // plug-in's table replaces stock's like any other resource (#311).
    const commodityBasePrices = parseCommodityBasePrices(
        char.idSpace["STR#"][4004]?.strings);

    return {
        ...base,
        cargoNames,
        cargoNamesLower,
        cargoAbbrevs,
        commodityBasePrices,
        credits: char.startingCredits,
        ship,
        systems,
        date: {
            day: char.startingDay,
            month: char.startingMonth,
            year: char.startingYear,
        },
        datePrefix: char.datePrefix,
        dateSuffix: char.dateSuffix,
        onStart: char.onStart,
        introText: introDesc?.text ?? "",
        introTextPict: introGraphic?.globalID ?? null,
        introMovie: introDesc?.movieFile ?? "",
        introPicts,
        combatRating: char.combatRating,
        isDefault: char.isDefault,
        govtStatuses,
    };
}
