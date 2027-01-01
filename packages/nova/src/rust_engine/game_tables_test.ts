import 'jasmine';
import { BrokenResourceError } from 'novadatainterface/broken_resource_error';
import { NovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { sha256Hex } from 'novaparse/data_fingerprint';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { alteredGameData } from '../test_support/altered_game_data.js';
import { misread } from '../test_support/engine_text.js';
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
        expect(tables.gameData.Outfit[outfits[0]!].name).toBeTruthy();
        for (const ship of Object.values(tables.gameData.Ship) as { outfits: object }[]) {
            for (const outfit of Object.keys(ship.outfits)) {
                expect(outfits).toContain(outfit);
            }
        }
    });

    it('say of every row what the game data say', async () => {
        const { data } = gameData;
        const all = await gameData.ids;
        const sheet = (await data.Ship.get(all.Ship[1]!)).animation.images.baseImage.id;
        // With what only some data sets have: numbers that JSON has no word
        // for, a stellar and a rock that are not drawn, ids in no order.
        const ids = {
            System: [...all.System.slice(2), ...all.System.slice(0, 2)],
            Rank: [...all.Rank].reverse(), Junk: [...all.Junk].reverse(),
        };
        const altered = alteredGameData(gameData, {
            Ship: { [all.Ship[0]!]: ship => ({ ...ship, physics: { ...ship.physics, fuelRecharge: Infinity, shield: -0 } }) },
            SpriteSheet: { [sheet]: row => ({ ...row, hulls: [[[-0, 1, 2, -0]], ...row.hulls.slice(1)] }) },
            Planet: { [all.Planet[3]!]: planet => ({ ...planet, animation: undefined }) },
            Asteroid: { [all.Asteroid[0]!]: rock => ({ ...rock, debrisAnimation: null }) },
        }, ids);
        const text = textOf((await makeGameTables(altered)).bytes);
        const tables = JSON.parse(text);
        const rows = async (type: 'Ship' | 'Weapon' | 'Outfit' | 'Govt' | 'System' | 'Planet' | 'Rank' | 'Junk' | 'Asteroid') =>
            Promise.all((await altered.ids)[type].map(async id => [id, await altered.data[type].get(id) as any] as const));

        for (const type of ['Ship', 'Weapon', 'Outfit', 'Govt'] as const) {
            for (const [id, row] of await rows(type)) {
                expect(misread(tables.gameData[type][id], row)).withContext(`${type} ${id}`).toBeUndefined();
            }
        }
        const drawn = [...await rows('Ship'), ...await rows('Weapon')]
            .flatMap(([, row]) => row.animation?.images.baseImage.id ?? []);
        expect(Object.keys(tables.hulls.spriteSheets).sort()).toEqual([...new Set(drawn)].sort());
        for (const id of drawn) {
            expect(misread(tables.hulls.spriteSheets[id], (await altered.data.SpriteSheet.get(id)).hulls))
                .withContext(id).toBeUndefined();
        }
        expect(text).toContain('[-0.0,1,2,-0.0]');
        // (The order of an object's names, which the engine's reader loses.)
        for (const [id, { outfits }] of await rows('Ship')) {
            const names = Object.keys(outfits);
            expect(tables.outfitOrder[id]).withContext(id).toEqual(names.length > 1 ? names : undefined);
        }
        for (const [id, { weapons }] of await rows('Outfit')) {
            const names = Object.keys(weapons);
            expect(tables.weaponOrder[id]).withContext(id).toEqual(names.length > 1 ? names : undefined);
        }
        const planets = [...all.Planet].sort();
        expect(tables.otherIds).toEqual({
            Planet: planets, planet: planets.filter(id => id !== all.Planet[3]),
            asteroid: [...all.Asteroid].sort(), asteroidDebris: [...all.Asteroid].sort().slice(1),
        });
        const systems = await rows('System');
        expect(misread(tables.systems, Object.fromEntries(systems.map(
            ([id, { links, position, planets, avgShips }]) => [id, { links, position, planets, avgShips }]))))
            .toBeUndefined();
        expect(misread(tables.law, {
            systems: systems.map(([id, { govt, links, position }]) => ({ id, govt: govt ?? null, links, position })),
            ranks: (await rows('Rank')).map(([id, { affilGovt, weight, rankFlags }]) => ({ id, affilGovt, weight, rankFlags })),
            junk: (await rows('Junk')).map(([id, { name, lcName, scanMask, multiplies, decays }]) => ({ id, name, lcName, scanMask, multiplies, decays })),
        })).toBeUndefined();
        expect(misread(tables.junk, Object.fromEntries((await rows('Junk')).map(
            ([id, { multiplies, decays }]) => [id, { multiplies, decays }])))).toBeUndefined();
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

    // (They are for the eye, and players with different ones share a room.)
    it('have nothing of the 3D models, and are the same with and without them', async () => {
        const asked: string[] = [];
        const { SpriteSheet } = await gameData.ids;
        const models = { ...withBroken(gameData, [], asked),
            ids: gameData.ids.then(ids => ({ ...ids, Model: SpriteSheet, ModelFile: SpriteSheet })) };
        const tables = await makeGameTables(models);
        expect(tables.dataId).toBe((await makeGameTables(gameData)).dataId);
        expect(tables.missing).toEqual([]);
        expect(asked.filter(row => row.startsWith('Model'))).toEqual([]);
    });

    it('do without a row that the data set cannot give, and say so', async () => {
        const { Ship: ships } = await gameData.ids;
        const tables = await makeGameTables(withBroken(gameData, [`Ship ${ships[0]}`]));
        expect(tables.missing).toEqual([{ type: 'Ship', id: ships[0]!, reason: `no Ship ${ships[0]}` }]);
        expect(Object.keys(JSON.parse(textOf(tables.bytes)).gameData.Ship))
            .toEqual(ships.slice(1).sort());
        // One that is there and broken is lacking as well, at the first try.
        let tries = 0;
        const broken = await makeGameTables(alteredGameData(gameData, {
            Weapon: { 'nova:128': () => { tries++; throw new BrokenResourceError('wëap nova:128', new Error('no such guidance')); } },
        }));
        expect(broken.missing).toEqual(
            [{ type: 'Weapon', id: 'nova:128', reason: 'wëap nova:128 is broken: no such guidance' }]);
        expect(tries).toBe(1);
    });

    it('are not made while a row fails to load that is there, and have it afterwards', async () => {
        const { Ship: ships } = await gameData.ids;
        const sheet = (await gameData.data.Ship.get(ships[0]!)).animation.images.baseImage.id;
        const warn = spyOn(console, 'warn');
        await Promise.all([['Ship', ships[2]!], ['SpriteSheet', sheet], ['Asteroid', 'nova:128']].map(async ([type, id]) => {
            // Longer than it is tried for.
            let failures = 3;
            const cache = new GameTablesCache(alteredGameData(gameData, {
                [type!]: { [id!]: row => {
                    if (failures-- > 0) {
                        throw new Error('EMFILE: too many open files');
                    }
                    return row;
                } },
            }));
            await expectAsync(cache.get()).withContext(type!).toBeRejectedWithError(/EMFILE/);
            const { missing, bytes } = await cache.get();
            expect(missing).toEqual([]);
            expect(Object.keys(JSON.parse(textOf(bytes)).gameData.Ship)).toEqual([...ships].sort());
        }));
        expect(warn).not.toHaveBeenCalled();
    });

    it('say in the log what they lack, once', async () => {
        const warn = spyOn(console, 'warn');
        const { Ship: ships } = await gameData.ids;
        const cache = new GameTablesCache(withBroken(gameData, [`Ship ${ships[0]}`]));
        await cache.get();
        await cache.get();
        expect(warn).toHaveBeenCalledOnceWith(
            `The Rust engine's tables lack 1 rows that the game data cannot give: Ship ${ships[0]} (no Ship ${ships[0]})`);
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
