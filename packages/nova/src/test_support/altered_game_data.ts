import { Gettable } from 'novadatainterface/gettable';
import type { NovaIDs } from 'novadatainterface/nova_ids';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';

/** `{Ship: {'nova:128': ship => ({...ship, cost: 1})}}`; may throw, for a row that does not load. */
export type RowChanges = { [type: string]: { [id: string]: (row: any) => unknown } };

/** `gameData` but for the rows of `changes` and the lists of `ids`. Nothing of it is changed itself. */
export function alteredGameData(gameData: SimulationGameDataInterface, changes: RowChanges,
    ids: Partial<NovaIDs> = {}): SimulationGameDataInterface {
    const data = Object.fromEntries(Object.entries(gameData.data).map(([type, table]) => {
        const get = table.get.bind(table) as (id: string) => Promise<unknown>;
        return [type, new Gettable<unknown>(async id => {
            const change = changes[type]?.[id];
            return change ? change(await get(id).catch(() => undefined)) : get(id);
        }, () => { /* Said by whoever asks. */ })];
    }));
    return Object.create(gameData, {
        data: { value: data },
        ids: { value: gameData.ids.then(all => ({ ...all, ...ids })) },
    }) as SimulationGameDataInterface;
}
