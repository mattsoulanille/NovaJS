/**
 * ============================================================================
 * The interface buttons' captions: STR# 150 "button labels"
 * ============================================================================
 *
 * "STR# resource 150 is used to store the text that appears on each button
 * type" (EVN Bible, the cölr resource). A plug-in that ships its own STR#
 * 150 replaces the whole list (an STR# override is whole-resource, by id):
 * ARPIA2's "ARPIA2 - Data 1" carries the stock list with entry 6 spelled
 * "Trade Centre", and the spaceport's button then reads "Trade Centre".
 *
 * Every Button whose caption is one of these is built from its INDEX here
 * (`new Button(displayAssets, ButtonLabel.TradeCenter, ...)`), and the
 * caption is the merged data's string at that index, or the stock
 * wording below when the data lacks the table or leaves that entry
 * empty. The stock wording is also the button's scene-graph name
 * (`Button:Trade Center`), so headless drivers and specs find a button
 * by one name whatever the plug-ins call it.
 *
 * The table is read once per data set and cached here; browser.ts starts
 * that read at startup so a button built later (every landed dialog, the
 * hail and boarding dialogs) is captioned from the data at construction.
 * A button built before the read lands is captioned in the stock wording
 * and re-captioned when it does.
 *
 * Client-local display text: nothing here touches simulation state.
 */
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';

/** The STR# that holds the button captions. */
export const BUTTON_LABELS_TABLE = 'nova:150';

/**
 * Stock Nova's STR# 150, verbatim, in list order (the 0-based index is
 * what {@link ButtonLabel} names). The fallbacks when the data lacks the
 * table or an entry.
 */
export const STOCK_BUTTON_LABELS: readonly string[] = [
    'Leave', 'Buy', 'Sell', 'Buy Ship', 'Done', 'Recharge', 'Trade Center',
    'Outfitter', 'Shipyard', 'Bar', 'Gamble', 'Holovid', 'Hire Escort',
    'Bet 1000', 'Bet 5000', 'Mission BBS', '-', '+', '^', '&',
    'Close Channel', 'Greetings', 'Request Assistance', 'Offer Bribe',
    'Beg For Mercy', 'Accept', 'Okay', 'Accept Payment', 'Demand More',
    'Accept Price', 'Lower Price', 'Release', 'Select', 'Cancel', 'Abort',
    'General', 'Cargo', 'Extras', 'Honors', 'Cargo', 'Credits', 'Ammo',
    'Energy', 'Capture Ship', 'Demand Tribute', 'Use As Escort',
    'Use As My Ship', 'Info', 'Clear Route', 'Yes', 'No', 'Upgrade Escort',
    'Cancel Upgrade', 'Sell Escort', 'Cancel Sale', 'Show Borders',
    'Hide Borders', 'Help', 'Bet', 'Find', 'Jettison Cargo',
];

/** STR# 150's entries by name: the 0-based index of each caption. */
export const ButtonLabel = {
    Leave: 0,
    Buy: 1,
    Sell: 2,
    BuyShip: 3,
    Done: 4,
    Recharge: 5,
    TradeCenter: 6,
    Outfitter: 7,
    Shipyard: 8,
    Bar: 9,
    Gamble: 10,
    Holovid: 11,
    HireEscort: 12,
    Bet1000: 13,
    Bet5000: 14,
    MissionBBS: 15,
    CloseChannel: 20,
    Greetings: 21,
    RequestAssistance: 22,
    OfferBribe: 23,
    BegForMercy: 24,
    Accept: 25,
    Okay: 26,
    AcceptPayment: 27,
    DemandMore: 28,
    AcceptPrice: 29,
    LowerPrice: 30,
    Release: 31,
    Select: 32,
    Cancel: 33,
    Abort: 34,
    /** The player-info dialog's four tabs. */
    General: 35,
    InfoCargo: 36,
    Extras: 37,
    Honors: 38,
    /** The plunder dialog's buttons. */
    PlunderCargo: 39,
    PlunderCredits: 40,
    PlunderAmmo: 41,
    PlunderEnergy: 42,
    CaptureShip: 43,
    DemandTribute: 44,
    UseAsEscort: 45,
    UseAsMyShip: 46,
    Info: 47,
    ClearRoute: 48,
    Yes: 49,
    No: 50,
    UpgradeEscort: 51,
    CancelUpgrade: 52,
    SellEscort: 53,
    CancelSale: 54,
    ShowBorders: 55,
    HideBorders: 56,
    Help: 57,
    Bet: 58,
    Find: 59,
    JettisonCargo: 60,
} as const;

/** An index into STR# 150. */
export type ButtonLabelIndex = typeof ButtonLabel[keyof typeof ButtonLabel];

/** The stock caption at `index` (the fallback, and the button's name). */
export function stockButtonLabel(index: ButtonLabelIndex): string {
    return STOCK_BUTTON_LABELS[index] ?? '';
}

/**
 * The caption at `index` out of a read STR# 150 (`strings`), or the stock
 * one when the entry is missing or blank.
 */
export function resolveButtonLabel(strings: readonly string[] | undefined,
    index: ButtonLabelIndex): string {
    const text = strings?.[index];
    return text?.trim() ? text : stockButtonLabel(index);
}

/** One data set's table: what was read (undefined: none), once settled. */
interface CacheEntry {
    strings?: readonly string[];
    settled: boolean;
    promise: Promise<readonly string[] | undefined>;
}

/**
 * Keyed by the data set's StringTable gettable: one read per data set,
 * and a spec's mock data never sees another spec's table.
 */
const cache = new WeakMap<object, CacheEntry>();

/** A data set without string tables (a spec's bare display stub). */
const NO_TABLE: CacheEntry = {
    settled: true, promise: Promise.resolve(undefined),
};

function entryFor(displayAssets: DisplayAssetDataInterface): CacheEntry {
    const key = displayAssets?.data?.StringTable;
    if (typeof key?.get !== 'function') {
        return NO_TABLE;
    }
    let entry = cache.get(key);
    if (!entry) {
        const created: Omit<CacheEntry, 'promise'> = { settled: false };
        const promise = (async () => {
            try {
                const table = await displayAssets.data.StringTable
                    .get(BUTTON_LABELS_TABLE);
                created.strings = table.strings;
            } catch {
                // No STR# 150: every caption keeps its stock wording.
            }
            created.settled = true;
            return created.strings;
        })();
        entry = Object.assign(created, { promise });
        cache.set(key, entry);
    }
    return entry;
}

/**
 * Starts (or joins) the read of STR# 150 for this data set; resolves when
 * the captions are known. Never rejects.
 */
export async function loadButtonLabels(
    displayAssets: DisplayAssetDataInterface): Promise<void> {
    await entryFor(displayAssets).promise;
}

/**
 * The caption at `index` as known right now: the data's, once the table
 * has been read, else the stock one. Starts the read if nothing has.
 */
export function buttonLabelNow(displayAssets: DisplayAssetDataInterface,
    index: ButtonLabelIndex): string {
    return resolveButtonLabel(entryFor(displayAssets).strings, index);
}

/** Whether this data set's STR# 150 read has settled (found or not). */
export function buttonLabelsSettled(
    displayAssets: DisplayAssetDataInterface): boolean {
    return entryFor(displayAssets).settled;
}

/** The caption at `index`, waiting for the table's read. */
export async function buttonLabel(displayAssets: DisplayAssetDataInterface,
    index: ButtonLabelIndex): Promise<string> {
    return resolveButtonLabel(await entryFor(displayAssets).promise, index);
}
