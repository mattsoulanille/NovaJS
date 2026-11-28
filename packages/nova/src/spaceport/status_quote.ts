import { NovaDataType } from 'novadatainterface/nova_data_interface';
import type {
    DisplayAssetDataInterface, DisplayAssetIds,
} from '../client/gamedata/display_asset_data.js';

/** Each served id list as a Set, built once per list. */
const idSets = new WeakMap<readonly string[], ReadonlySet<string>>();

/**
 * The ids a set string's bare number `n` may name, in the order they are
 * tried: stock's `nova:n`, then the running plug-in's `prefix:n` (the
 * stock-first rule of every sibling operator, resolveNumberedResource),
 * keeping only the ones the served id lists define. A plug-in's own
 * number is never first asked of stock: arpia's 46 `Q25089`s asked for
 * `nova:25089` and logged a 404 each. Without id lists (a display layer
 * built without them, or the list failing to load) both are tried, as
 * before.
 */
export async function existingAssetIds(
    displayAssets: Pick<DisplayAssetDataInterface, 'ids'>,
    type: keyof DisplayAssetIds, n: number, prefix: string)
    : Promise<string[]> {
    const candidates = [...new Set([`nova:${n}`, `${prefix}:${n}`])];
    let list: readonly string[] | undefined;
    try {
        list = (await displayAssets.ids)?.[type];
    } catch {
        list = undefined;
    }
    if (!list) {
        return candidates;
    }
    let set = idSets.get(list);
    if (!set) {
        set = new Set(list);
        idSets.set(list, set);
    }
    const defined = set;
    return candidates.filter(id => defined.has(id));
}

/**
 * One line of STR# `stringId` for a `Qxxx` message, picked at random as
 * the Bible says ("randomly selected from the STR# resource with ID
 * xxx"), the number resolved stock-first like every sibling operator,
 * then under the running plug-in's own prefix, asking only for tables the
 * data defines (existingAssetIds). Display-only, so the pick needs no
 * shared random. Undefined when neither table exists or it is empty.
 */
export async function statusQuoteLine(
    displayAssets: DisplayAssetDataInterface,
    stringId: number, prefix: string,
    random: () => number = Math.random): Promise<string | undefined> {
    for (const id of await existingAssetIds(displayAssets,
        NovaDataType.StringTable, stringId, prefix)) {
        let strings: readonly string[] | undefined;
        try {
            strings = (await displayAssets.data.StringTable.get(id))?.strings;
        } catch {
            continue;
        }
        // The pick is among the NON-EMPTY lines: an empty one shows
        // nothing (and renames nothing). The HypergatePass plug-in's STR#
        // 25077-25079 hold one message and a run of empty strings, so a
        // pick over all of them would almost never show its "Your Four Day
        // HyperGate Pass has Expired." (GUESS: unmeasured; the original
        // shows what the plug-in's author evidently meant either way).
        const lines = strings?.filter(line => line.trim() !== '') ?? [];
        if (lines.length > 0) {
            return lines[Math.min(lines.length - 1,
                Math.floor(random() * lines.length))];
        }
    }
    return undefined;
}
