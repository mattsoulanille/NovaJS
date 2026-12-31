import 'jasmine';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { readEngine } from '../server/engine_routes.js';
import { EngineBrokenError, EngineLoader, engineLoader } from './engine_loader.js';
import { engineNeeds } from './engine_manifest.js';
import { makeGameTables } from './game_tables.js';
import { makeRoom, roomText } from './room_text.js';
import { whatRustCannotPlay } from './unplayable.js';

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('what the Rust engine cannot play', () => {
    /** An engine that refuses each shïp and oütf for the reason `why` has of it. */
    function fake(why: { [id: string]: string }) {
        let rooms = 0;
        const engine: EngineLoader = {
            loadTables: () => { },
            loadRoom: text => {
                rooms++;
                const [{ components: { NpcSpawner: { entries, persEntries } } }] = JSON.parse(text).statics;
                const ids = [...entries.flatMap((e: { dude: { ships: { id: string }[] } }) => e.dude.ships.map(s => s.id)),
                    ...persEntries.flatMap((p: { grant: { outfits: string[] } }) => p.grant.outfits)];
                const bad = ids.find(id => id in why);
                if (bad) {
                    throw new Error(why[bad]);
                }
            },
        };
        return { engine, rooms: () => rooms };
    }
    const rows = (type: string, n: number) =>
        Object.fromEntries(Array.from({ length: n }, (_, i) => [`${type}:${i}`, { name: `${type} no. ${i}` }]));
    const tables = encode({
        dataId: 'x', systems: { 'a:1': {} }, outfitOrder: {}, weaponOrder: {},
        gameData: { Ship: rows('ship', 300), Weapon: rows('weapon', 5), Outfit: rows('outfit', 300) },
    });

    it('is nothing, in two rooms, for a game without any of it', () => {
        const { engine, rooms } = fake({});
        expect(whatRustCannotPlay(engine, tables)).toBeUndefined();
        expect(rooms()).toBe(2);
    });

    it('is not what is only missing, and is found behind that', () => {
        const gone = 'unsupported: oütf x: wëap y is not in the data';
        const some = { 'ship:7': gone, 'ship:299': gone, 'outfit:0': gone };
        const { engine, rooms } = fake(some);
        expect(whatRustCannotPlay(engine, tables)).toBeUndefined();
        expect(rooms()).toBeLessThan(70);
        const why = whatRustCannotPlay(fake({
            ...some, 'outfit:200': 'a përs\' gift: unsupported in the missions stage: wëap weapon:3 submunitions into a bay, wëap weapon:4',
        }).engine, tables);
        expect(why).toBe(`This game's data has the weapon "weapon no. 3" (weapon:3), which releases a fighter where its shot ends`);
    });

    it('is what the engine says of the tables themselves', () => {
        const { engine } = fake({});
        const refusing = (why: string) => whatRustCannotPlay(
            { ...engine, loadTables: () => { throw new Error(why); } }, tables);
        expect(refusing('17 of something, at most 16')).toBe(
            "This game's data has something that the Rust engine does not take (17 of something, at most 16)");
        // On one line, and not without end.
        const long = refusing('these:\n  ' + 'a thing, '.repeat(100))!;
        expect(long).toContain('(these: a thing, a thing,');
        expect(long).not.toContain('\n');
        expect(long.length).toBeLessThan(250);
    });

    it('is the engine itself where it breaks down, and nothing is asked of it after that', () => {
        const { engine, rooms } = fake({});
        const broken = new EngineBrokenError('a room', new Error('unreachable'));
        const why = whatRustCannotPlay({ ...engine, loadRoom: text => { engine.loadRoom(text); throw broken; } }, tables);
        expect(why).toBe('The Rust engine broke down while it loaded a room (unreachable), and has to be started anew');
        expect(rooms()).toBe(1);
    });

    // With the engine itself, where it is built (npm run build:rust).
    describe('by the engine built beside this', () => {
        let load: () => Promise<EngineLoader>;
        let gameData: SimulationGameDataInterface;
        let game: any;
        beforeAll(async () => {
            const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../rust');
            const { engine } = await readEngine(dir, await engineNeeds());
            gameData = await getSyntheticGameData();
            game = JSON.parse(new TextDecoder().decode((await makeGameTables(gameData)).bytes));
            if (engine) {
                const wasm = await WebAssembly.compile(fs.readFileSync(path.join(dir, engine.file)));
                load = async () => engineLoader(await WebAssembly.instantiate(wasm, {}));
            }
        });
        const built = () => load ?? pending('the Rust engine is not built (npm run build:rust)');

        /** The game with its first gun (which a shïp has) changed, or its oütfs. */
        async function after(change: (gun: any, game: any) => void) {
            const changed = structuredClone(game);
            const gun = Object.values<any>(changed.gameData.Weapon).find(w => w.type === 'ProjectileWeaponData');
            change(gun, changed);
            return { gun, why: whatRustCannotPlay(await built()(), encode(changed)) };
        }
        const endsInFighter = ({ name, id }: { name: string, id: string }) =>
            `This game's data has the weapon "${name}" (${id}), which releases a fighter where its shot ends`;
        const releasing = (id: string) =>
            [{ id, count: 1, theta: 0, limit: 0, fireAtNearest: false, subIfExpire: true }];

        it('is nothing in the synthetic game', async () => {
            expect((await after(() => { })).why).toBeUndefined();
        });

        it('is a shot that ends in a fighter', async () => {
            const { gun, why } = await after((gun, { gameData: { Weapon } }) => {
                gun.submunitions = releasing(
                    Object.values<any>(Weapon).find(w => w.type === 'BayWeaponData').id);
            });
            expect(why).toBe(endsInFighter(gun));
        });

        // A shïp names an oütf that is nowhere: TypeScript can't fly it, and
        // the engine says no more of it than that.
        const lacking = (game: any, ships: any[]) => {
            for (const ship of ships) {
                ship.outfits = { 'gone:1': 1, ...ship.outfits };
                game.outfitOrder[ship.id] = Object.keys(ship.outfits);
            }
        };

        it('is that shot also on shïps that all lack a part, and of an oütf that nobody has', async () => {
            for (const ofShips of [true, false]) {
                const { gun, why } = await after((gun, game) => {
                    const { Weapon, Outfit, Ship } = game.gameData;
                    const bay = Object.values<any>(Weapon).find(w => w.type === 'BayWeaponData').id;
                    if (ofShips) {
                        gun.submunitions = releasing(bay);
                    } else {
                        gun = Weapon['x:0'] = { ...gun, id: 'x:0', name: 'Lone\nWolf', submunitions: releasing(bay) };
                        Outfit['x:1'] = { ...Object.values<any>(Outfit)[0], id: 'x:1', weapons: { 'x:0': 1, 'gone:2': 1 } };
                        game.weaponOrder['x:1'] = ['gone:2', 'x:0'];
                    }
                    lacking(game, Object.values(Ship));
                });
                expect(why).withContext(`${ofShips}`).toBe(
                    endsInFighter(ofShips ? gun : { id: 'x:0', name: 'Lone Wolf' }));
            }
        });

        it('is an oütf too where no shïp can be flown as it is sold', async () => {
            // Each has a gun whose shot has no picture.
            const { why } = await after((gun, { gameData: { Weapon, Outfit, Ship } }) => {
                const bay = Object.values<any>(Weapon).find(w => w.type === 'BayWeaponData').id;
                const some = Object.values<any>(Outfit)[0];
                Weapon['x:0'] = { ...gun, id: 'x:0', animation: undefined };
                Weapon['x:1'] = { ...gun, id: 'x:1', name: 'Lone', submunitions: releasing(bay) };
                Outfit['x:0'] = { ...some, id: 'x:0', weapons: { 'x:0': 1 } };
                Outfit['x:1'] = { ...some, id: 'x:1', weapons: { 'x:1': 1 } };
                for (const ship of Object.values<any>(Ship)) {
                    ship.outfits = { 'x:0': 1 };
                }
            });
            expect(why).toBe(endsInFighter({ id: 'x:1', name: 'Lone' }));
        });

        it('leaves the tables there that it was given', async () => {
            const engine = await built()();
            const changed = structuredClone(game);
            lacking(changed, Object.values(changed.gameData.Ship));
            const loaded: Uint8Array[] = [];
            const bytes = encode(changed);
            expect(whatRustCannotPlay({ ...engine, loadTables: tables => {
                loaded.push(tables);
                engine.loadTables(tables);
            } }, bytes)).toBeUndefined();
            expect(loaded.length).toBeGreaterThan(2);
            expect(loaded.at(-1)).toBe(bytes);
        });

        it('is another system order, and not by the names of all systems', async () => {
            const { why } = await after((_gun, game) => { game.systemOrder.reverse(); });
            expect(why).toBe('The Rust engine was made for another version of this game (its systems are others)');
        });

        it('is a chain of more than 8 weapons, also of an oütf that no shïp has', async () => {
            const { why } = await after((gun, { gameData: { Weapon, Outfit } }) => {
                for (let k = 0; k < 10; k++) {
                    Weapon[`x:${k}`] = { ...gun, id: `x:${k}`, name: 'Matryoshka',
                        submunitions: k < 9 ? releasing(`x:${k + 1}`) : [] };
                }
                const [id, outfit] = Object.entries<any>(Outfit)[0]!;
                Outfit['x:1'] = { ...outfit, id: 'x:1', weapons: { 'x:0': 1 } };
                expect(id).not.toBe('x:1');
            });
            expect(why).toMatch(/^This game's data has the weapon "Matryoshka" \(x:0\), which releases .* more than 8 kinds in a chain$/);
        });

        it('is no weapon that is only missing', async () => {
            expect((await after((_gun, { gameData: { Ship, Outfit } }) => {
                Object.values<any>(Outfit)[0].weapons = { 'gone:1': 1 };
                Object.values<any>(Ship)[1].outfits = { 'gone:2': 1 };
            })).why).toBeUndefined();
        });

        it('is no room of the synthetic game: each is loaded', async () => {
            const { bytes, dataId } = await makeGameTables(gameData);
            const engine = await built()();
            engine.loadTables(bytes);
            for (const system of (await gameData.ids).System) {
                const world = await makeSystem(system, gameData, 'node');
                // The engine takes a room from its first tick on: what the
                // game's systems give an entity in that tick must be there.
                world.step();
                const text = roomText(dataId, await makeRoom(world));
                expect(() => engine.loadRoom(text)).withContext(system).not.toThrow();
                expect(() => engine.loadRoom(text.replace(dataId, 'another'))).toThrowError(/dataId|tables/);
            }
        });
    });
});
