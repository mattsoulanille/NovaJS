import { BaseData, getDefaultBaseData } from "./base_data.js";

/** A calendar date as EV Nova stores it. */
export interface GameDate {
    /** Day of the month, 1-31. */
    day: number;
    /** Month, 1-12. */
    month: number;
    year: number;
}

/**
 * A "character template" ("chär"): an entry point for a new pilot.
 * Selecting one sets the starting ship, credits, systems, legal
 * records, and start date, and gives the new pilot its intro sequence:
 * the IntroPict1-4 pictures, then the IntroTextID dësc (resolved to its
 * text, picture and movie at parse time like mission briefings are).
 */
export interface PlayerStartData extends BaseData {
    /** Credits the player starts with. */
    credits: number;
    /** Global id of the starting ship type (e.g. "nova:128"). */
    ship: string;
    /**
     * Global ids of the systems the player may (randomly) start in.
     * Empty means the scenario's default start system.
     */
    systems: string[];
    /** The game date at the start of a new pilot. */
    date: GameDate;
    /** String shown before the date whenever it is displayed. */
    datePrefix: string;
    /** String shown after the date whenever it is displayed. */
    dateSuffix: string;
    /** NCB set expression run when a new pilot of this type starts. */
    onStart: string;
    /** Intro text shown at game start; "" if none. */
    introText: string;
    /**
     * The intro dësc's Graphic, a global PICT id ("nova:5000"); null
     * when it has none (or there is no intro dësc).
     */
    introTextPict: string | null;
    /** The intro dësc's MovieFile (a QuickTime file name); "" if none. */
    introMovie: string;
    /**
     * chär IntroPict1-4 / PictDelay1-4: the pictures shown in sequence
     * when a new pilot of this type starts, before the intro text, each
     * for at most `delay` seconds. Global PICT ids; a picture the data
     * does not hold is dropped at parse time.
     */
    introPicts: { pict: string, delay: number }[];
    /** Starting combat rating (kills). */
    combatRating: number;
    /** Whether this chär is the default in the new-pilot menu. */
    isDefault: boolean;
    /**
     * Starting legal statuses, keyed by global gövt id. The negative
     * of the status applies in enemy-owned systems.
     */
    govtStatuses: { govt: string, status: number }[];
    /**
     * The scenario's standard-cargo display names, resolved from STR#
     * 4000 at parse time (the six standard commodities plus any extra
     * mission cargo names). Indexed by mïsn CargoType (0-based). Carried
     * here because it's a single global table and PlayerStart is the
     * game-wide config resource; empty falls back to the built-in names.
     */
    cargoNames: string[];
    /**
     * The same table's lowercase variants, STR# 4001 (the Bible's
     * "Lowercase cargo names", 'STR ' patch range 9100-9355): what the
     * original puts into running text. The <CT> mission tag expands to
     * it (the stock "Un. Shipping Delivery" briefing reads "1 ton of
     * artwork", STR# 4000 being "Artwork"), and so does the player-info
     * cargo list ("Space probe." for STR# 4001 "*space probe"). Indexed
     * like cargoNames; empty (or a missing entry) falls back to the
     * cargoNames entry.
     */
    cargoNamesLower: string[];
    /**
     * The same table's abbreviations, STR# 4002 (the Bible's "Cargo
     * abbreviations for status display"): what the status bar's
     * "Special:" readout shows for a mission's cargo ("Raczak" for STR#
     * 4000 "*Admiral Raczak", "Probe" for "*Space Probe"). Indexed like
     * cargoNames; empty (or a missing entry) falls back to the
     * cargoNames entry. The manifest of standard commodities does NOT
     * use it: the original's manifest reads "Ind" / "Med" / "LuxG"
     * where STR# 4002 says "IndGds" / "MedGds" / "LuxGds".
     */
    cargoAbbrevs: string[];
    /**
     * Base prices of the six standard commodities in credits per ton,
     * from STR# 4004 (stock: 75, 350, 750, 900, 200, 550), in STR# 4000
     * order. Always six: parseCommodityBasePrices fills what the data
     * does not give with the stock price. A plug-in that replaces STR#
     * 4004 reprices the commodity exchange and its öops price events
     * (#311). Carried here for the same reason as cargoNames.
     */
    commodityBasePrices: number[];
}

/** The stock scenario's standard cargo names (STR# 4000), the fallback
 * when the data provides none. */
export const DEFAULT_CARGO_NAMES = ['Food', 'Industrial',
    'Medical Supplies', 'Luxury Goods', 'Metal', 'Equipment'];

/** The stock scenario's lowercase standard cargo names (STR# 4001), the
 * fallback when the data provides none. */
export const DEFAULT_CARGO_NAMES_LOWER = ['food', 'industrial goods',
    'medical supplies', 'luxury goods', 'metal', 'equipment'];

/** The stock scenario's standard cargo abbreviations (STR# 4002), the
 * fallback when the data provides none. */
export const DEFAULT_CARGO_ABBREVS = ['Food', 'IndGds', 'MedGds', 'LuxGds',
    'Metal', 'Equpt'];

/** The stock scenario's standard commodity base prices (STR# 4004), the
 * fallback for whatever the data does not provide. */
export const DEFAULT_COMMODITY_BASE_PRICES: readonly number[] =
    [75, 350, 750, 900, 200, 550];

/**
 * The six base prices from STR# 4004's strings. Each string is read as a
 * whole number of credits; one that is missing, not a number or below 1
 * falls back to the stock price of that commodity, so a short or partly
 * blank table still prices every commodity. Strings past the sixth are
 * ignored: only the six standard commodities trade at a price tier.
 *
 * GUESS: what the original does with a string that is not a positive
 * whole number is unmeasured (no stock or bundled table has one). Zero
 * and negative prices fall back too, since a free commodity has no
 * "all you can afford" and the öops floor is 1 credit.
 */
export function parseCommodityBasePrices(
    strings: readonly string[] | undefined): number[] {
    return DEFAULT_COMMODITY_BASE_PRICES.map((fallback, index) => {
        const text = strings?.[index]?.trim() ?? '';
        // Digits only, so "1,000" or "75cr" is not half-read as 1 or 75.
        const price = /^\d+$/.test(text) ? Number(text) : NaN;
        return Number.isSafeInteger(price) && price >= 1 ? price : fallback;
    });
}

export function getDefaultGameDate(): GameDate {
    // EV Nova's stock scenario starts in October 1177 NC; a neutral
    // default for scenarios with no chär.
    return { day: 1, month: 1, year: 1177 };
}

export function getDefaultPlayerStartData(): PlayerStartData {
    return {
        ...getDefaultBaseData(),
        credits: 10000,
        ship: "default",
        systems: [],
        date: getDefaultGameDate(),
        datePrefix: "",
        dateSuffix: "",
        onStart: "",
        introText: "",
        introTextPict: null,
        introMovie: "",
        introPicts: [],
        combatRating: 0,
        isDefault: false,
        govtStatuses: [],
        cargoNames: [...DEFAULT_CARGO_NAMES],
        cargoNamesLower: [...DEFAULT_CARGO_NAMES_LOWER],
        cargoAbbrevs: [...DEFAULT_CARGO_ABBREVS],
        commodityBasePrices: [...DEFAULT_COMMODITY_BASE_PRICES],
    };
}
