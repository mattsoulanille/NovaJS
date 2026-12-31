import 'jasmine';
import { NovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { sha256Hex } from 'novaparse/data_fingerprint';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { GameTablesCache, makeGameTables } from './game_tables.js';
import { buildSystemOrder } from './system_order.js';

const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** `gameData`, but for the rows ('Ship nova:128') that `broken` names. */
function withBroken(gameData: SimulationGameDataInterface, broken: readonly string[],
    asked: string[] = []): SimulationGameDataInterface {
    const data = Object.fromEntries(Object.entries(gameData.data).map(([type, table]) => [type, {
        get: async (id: string) => {
            asked.push(`${type} ${id}`);
            if (broken.includes(`${type} ${id}`)) {
                throw new NovaIDNotFoundError(`no ${type} ${id}`);
            }
            return table.get(id);
        },
    }]));
    return { data, ids: gameData.ids } as unknown as SimulationGameDataInterface;
}

describe("the Rust engine's tables", () => {
    let gameData: SimulationGameDataInterface;
    beforeAll(async () => { gameData = await getSyntheticGameData(); });

    it('are all of the game that the engine reads, in the order it takes them', async () => {
        const { bytes, missing } = await makeGameTables(gameData);
        const tables = JSON.parse(textOf(bytes));
        expect(missing).toEqual([]);
        expect(Object.keys(tables)).toEqual(['dataId', 'systemOrder', 'gameData', 'outfitOrder',
            'weaponOrder', 'hulls', 'otherIds', 'systems', 'law', 'junk']);
        const ids = await gameData.ids;
        expect(tables.systemOrder).toEqual(await buildSystemOrder());
        expect(Object.keys(tables.gameData.Ship)).toEqual([...ids.Ship].sort());
        expect(Object.keys(tables.gameData.Weapon)).toEqual([...ids.Weapon].sort());
        expect(Object.keys(tables.gameData.Govt)).toEqual([...ids.Govt].sort());
        expect(Object.keys(tables.systems)).toEqual([...ids.System].sort());
        expect(tables.law.junk.map((junk: { id: string }) => junk.id)).toEqual(ids.Junk);
        const outfits = Object.keys(tables.gameData.Outfit);
        expect(outfits).toEqual([...ids.Outfit].sort());
        for (const ship of Object.values(tables.gameData.Ship) as { outfits: object }[]) {
            for (const outfit of Object.keys(ship.outfits)) {
                expect(outfits).toContain(outfit);
            }
        }
    });

    it('have the oütfs that only a shïp names, and pass over one that is nowhere', async () => {
        const { Ship: ships, Outfit: outfits } = await gameData.ids;
        const [some, { outfits: stock }] = [await gameData.data.Outfit.get(outfits[0]!),
            await gameData.data.Ship.get(ships[0]!)];
        const made = withBroken(gameData, []);
        const tableOf = made.data as unknown as Record<string, { get(id: string): Promise<unknown> }>;
        const [ship, outfit] = [tableOf['Ship']!.get, tableOf['Outfit']!.get];
        tableOf['Ship'] = { get: async id => {
            const row = await ship(id) as object;
            return id === ships[0] ? { ...row, outfits: { 'x:1:builtInWeapon': 1, ...stock, 'x:2': 1 } } : row;
        } };
        tableOf['Outfit'] = { get: async id => {
            if (id === 'x:2') {
                throw new NovaIDNotFoundError('nowhere');
            }
            return id === 'x:1:builtInWeapon' ? { ...some, id } : outfit(id);
        } };
        const { bytes } = await makeGameTables(made);
        const tables = JSON.parse(textOf(bytes));
        // Behind the listed ones; and the shïp's in the order it has them.
        expect(Object.keys(tables.gameData.Outfit)).toEqual([...outfits].sort().concat('x:1:builtInWeapon'));
        expect(tables.outfitOrder[ships[0]!]).toEqual(['x:1:builtInWeapon', ...Object.keys(stock), 'x:2']);
    });

    it('are named by the hash of all the rest', async () => {
        const { bytes, dataId } = await makeGameTables(gameData);
        const text = textOf(bytes);
        const head = `{"dataId":"${dataId}",`;
        expect(text.startsWith(head)).toBeTrue();
        expect(await sha256Hex(new TextEncoder().encode('{' + text.slice(head.length)))).toBe(dataId);
    });

    it('are the same bytes at each making, and with others having their turn between', async () => {
        const once = await makeGameTables(gameData);
        let turns = 0;
        const again = await makeGameTables(gameData, {
            breathe: async () => { turns++; await new Promise(resolve => setTimeout(resolve)); },
        });
        expect(turns).toBeGreaterThan((await gameData.ids).Ship.length);
        expect(again.dataId).toBe(once.dataId);
        expect(Buffer.compare(again.bytes, once.bytes)).toBe(0);
    });

    it('are others when one number of the data is', async () => {
        const [id] = (await gameData.ids).Ship;
        const ship = await gameData.data.Ship.get(id!);
        const changed = { ...withBroken(gameData, []) } as SimulationGameDataInterface;
        (changed.data as { Ship: unknown }).Ship = {
            get: async (which: string) => which === id
                ? { ...ship, physics: { ...ship.physics, freeMass: ship.physics.freeMass + 1 } } : gameData.data.Ship.get(which),
        };
        expect((await makeGameTables(changed)).dataId)
            .not.toBe((await makeGameTables(gameData)).dataId);
    });

    it('do without a row that does not load, and say so', async () => {
        const { Ship: ships } = await gameData.ids;
        const tables = await makeGameTables(withBroken(gameData, [`Ship ${ships[0]}`]));
        expect(tables.missing).toEqual([{ type: 'Ship', id: ships[0]!, reason: `no Ship ${ships[0]}` }]);
        expect(Object.keys(JSON.parse(textOf(tables.bytes)).gameData.Ship))
            .toEqual(ships.slice(1).sort());
    });

    it('do without what is drawn with a sheet that does not load', async () => {
        const { Ship: ids } = await gameData.ids;
        const ship = await gameData.data.Ship.get(ids[0]!);
        const sheet = ship.animation.images.baseImage.id;
        const { missing, bytes } = await makeGameTables(withBroken(gameData, [`SpriteSheet ${sheet}`]));
        expect(missing.map(row => `${row.type} ${row.id}`)).toContain(`Ship ${ids[0]}`);
        expect(missing[0]!.reason).toContain('sprite sheet');
        const tables = JSON.parse(textOf(bytes));
        expect(tables.gameData.Ship[ids[0]!]).toBeUndefined();
        expect(tables.hulls.spriteSheets[sheet]).toBeUndefined();
    });

    it('are not made without a row that every room needs', async () => {
        const ids = await gameData.ids;
        for (const row of [`Govt ${ids.Govt[0]}`, `System ${ids.System[0]}`, `Junk ${ids.Junk[0]}`]) {
            await expectAsync(makeGameTables(withBroken(gameData, [row])))
                .withContext(row).toBeRejectedWithError(`no ${row}`);
        }
    });

    it('are made at the first asking, once, and again after a failure', async () => {
        const asked: string[] = [];
        const broken = [`Govt ${(await gameData.ids).Govt[0]}`];
        const cache = new GameTablesCache(withBroken(gameData, broken, asked));
        expect(asked).toEqual([]);
        await expectAsync(cache.get()).toBeRejected();
        broken.pop();
        const [one, two] = await Promise.all([cache.get(), cache.get()]);
        expect(one).toBe(two);
        const times = asked.length;
        expect(await cache.get()).toBe(one);
        expect(asked.length).toBe(times);
    });
});
