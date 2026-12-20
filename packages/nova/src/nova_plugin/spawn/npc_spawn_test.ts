import 'jasmine';
import { getDefaultDudeData } from 'novadatainterface/dude_data';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPersData } from 'novadatainterface/pers_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { Random } from 'nova_ecs/plugins/random_plugin';
import { World } from 'nova_ecs/world';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { SimulationGameDataResource } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import {
    buildNpcSpawnTable, buildPersSpawnTable,
    fleetAllowedInSystem, NpcSpawnEntry, MAX_NPC_POPULATION, persAllowedInSystem,
    PERS_SPAWN_CHANCE, pickPersEntry, pickWeighted, populationTarget,
} from './npc_spawn_plugin.js';
import { effectiveNpcSpawnEntries, NO_SPAWN_BITS, spawnTableBits } from './spawn_bits.js';

function govt(overrides: Partial<ReturnType<typeof getDefaultGovtData>>) {
    return { ...getDefaultGovtData(), ...overrides };
}

describe('pickWeighted', () => {
    it('is deterministic for a given seed', () => {
        const entries = [
            { weight: 10, name: 'a' },
            { weight: 20, name: 'b' },
            { weight: 70, name: 'c' },
        ];
        const picksA = [], picksB = [];
        const randomA = new Random(42), randomB = new Random(42);
        for (let i = 0; i < 50; i++) {
            picksA.push(pickWeighted(entries, randomA)!.name);
            picksB.push(pickWeighted(entries, randomB)!.name);
        }
        expect(picksA).toEqual(picksB);
        // All entries get picked over enough draws.
        expect(new Set(picksA)).toEqual(new Set(['a', 'b', 'c']));
    });

    it('consumes exactly one draw regardless of which entry wins', () => {
        const random = new Random(7);
        const reference = new Random(7);
        pickWeighted([{ weight: 1 }, { weight: 1 }, { weight: 1 }], random);
        reference.next();
        expect(random.next()).toEqual(reference.next());
    });

    it('never picks zero-weight entries', () => {
        const random = new Random(3);
        for (let i = 0; i < 100; i++) {
            const picked = pickWeighted([
                { weight: 0, name: 'never' },
                { weight: 5, name: 'always' },
            ] as const, random);
            expect(picked!.name).toBe('always');
        }
    });

    it('returns undefined for empty or all-zero tables', () => {
        const random = new Random(1);
        expect(pickWeighted([], random)).toBeUndefined();
        expect(pickWeighted([{ weight: 0 }], random)).toBeUndefined();
    });
});

describe('pickPersEntry (sÿst Person chances inside the Bible 5%)', () => {
    /** Sol's own Person fields (sÿst nova:130), chances and all. */
    const sol = [
        { id: 'nova:128', chance: 12 },  // Terrapin
        { id: 'nova:227', chance: 1 },   // Valkyrie
        { id: 'nova:156', chance: 2 },   // Drifting Derelict (Heavy Shuttle)
        { id: 'nova:299', chance: 15 },  // Galadriel
    ];
    /** The roll at which entry `index`'s sub-interval starts. */
    const start = (index: number) => sol.slice(0, index)
        .reduce((sum, entry) => sum + entry.chance, 0)
        * PERS_SPAWN_CHANCE / 100;

    it('gives each listed person 5% x their own percent chance', () => {
        // Each person owns a sub-interval of width 5% x chance%, laid
        // end to end in table order: Terrapin [0, 0.6%), Valkyrie
        // [0.6%, 0.65%), the derelict [0.65%, 0.75%), Galadriel
        // [0.75%, 1.5%).
        for (let i = 0; i < sol.length; i++) {
            const middle = (start(i) + start(i + 1)) / 2;
            expect(pickPersEntry(sol, middle)).toBe(sol[i]);
        }
        // Sol's chances sum to 30, so 1.5% of draws create someone and
        // the other 98.5% create nobody.
        expect(pickPersEntry(sol, 0.0151)).toBeUndefined();
        expect(pickPersEntry(sol, 0.049)).toBeUndefined();
        expect(pickPersEntry(sol, 0.9)).toBeUndefined();
    });

    it("matches the Bible's flat 5% when the chances sum to 100", () => {
        const even = [{ chance: 50 }, { chance: 50 }];
        expect(pickPersEntry(even, 0)).toBe(even[0]);
        expect(pickPersEntry(even, 0.024)).toBe(even[0]);
        expect(pickPersEntry(even, 0.026)).toBe(even[1]);
        expect(pickPersEntry(even, PERS_SPAWN_CHANCE * 0.999)).toBe(even[1]);
        expect(pickPersEntry(even, PERS_SPAWN_CHANCE * 1.001)).toBeUndefined();
    });

    it('saturates the window when the chances sum past 100 '
        + '(stock data reaches 600)', () => {
            const crowded = Array.from({ length: 8 }, () => ({ chance: 75 }));
            expect(pickPersEntry(crowded, PERS_SPAWN_CHANCE * 0.999))
                .toBe(crowded[7]);
            // Never more than the Bible's 5%.
            expect(pickPersEntry(crowded, PERS_SPAWN_CHANCE * 1.001))
                .toBeUndefined();
        });

    it('gives an empty or all-zero table nobody', () => {
        expect(pickPersEntry([], 0)).toBeUndefined();
        expect(pickPersEntry([{ chance: 0 }], 0)).toBeUndefined();
        expect(pickPersEntry([{ chance: 0 }, { chance: 5 }], 0))
            .toEqual({ chance: 5 });
    });

    it('holds its stated frequencies over a seeded run', () => {
        const random = new Random(20260814);
        const counts = new Map<string, number>();
        const draws = 200_000;
        for (let i = 0; i < draws; i++) {
            const picked = pickPersEntry(sol, random.next());
            if (picked) {
                counts.set(picked.id, (counts.get(picked.id) ?? 0) + 1);
            }
        }
        for (const entry of sol) {
            const rate = (counts.get(entry.id) ?? 0) / draws;
            const expected = PERS_SPAWN_CHANCE * entry.chance / 100;
            // Within 20% of the analytic rate (the rarest, the 2%
            // derelict, is 0.1% per draw => ~200 hits here).
            expect(rate).toBeGreaterThan(expected * 0.8);
            expect(rate).toBeLessThan(expected * 1.2);
        }
        // Nobody who isn't listed: the derelict Leviathan përs nova:180
        // is not in Sol's Person fields, so it can never be picked.
        expect(counts.has('nova:180')).toBeFalse();
    });
});

describe('populationTarget', () => {
    it('is zero for an empty system', () => {
        expect(populationTarget(0)).toBe(0);
    });

    it('is AvgShips exactly, no +/- 50% roll (reference "Stock traffic, '
        + 'wave 17": Sol 6 of 6, Arcturus 4 of 4, Tau Ceti 4 of 4)', () => {
        expect(populationTarget(6)).toBe(6);
        expect(populationTarget(4)).toBe(4);
        expect(populationTarget(1)).toBe(1);
    });

    it('caps runaway plugin AvgShips', () => {
        expect(populationTarget(50)).toBe(MAX_NPC_POPULATION);
    });
});

describe('fleetAllowedInSystem (flët LinkSyst ranges)', () => {
    const federation = govt({
        id: 'nova:128', classes: [1], allies: [2], enemies: [3],
    });
    const ally = govt({ id: 'nova:131', classes: [2] });
    const enemy = govt({ id: 'nova:129', classes: [3] });
    const bystander = govt({ id: 'nova:132', classes: [9] });

    it('any: every system', () => {
        expect(fleetAllowedInSystem({ type: 'any' }, 'nova:130', null,
            undefined, undefined)).toBeTrue();
    });

    it('system: only the named system', () => {
        const link = { type: 'system', id: 'nova:130' } as const;
        expect(fleetAllowedInSystem(link, 'nova:130', null,
            undefined, undefined)).toBeTrue();
        expect(fleetAllowedInSystem(link, 'nova:131', null,
            undefined, undefined)).toBeFalse();
    });

    it("govtSystems: only the govt's own systems", () => {
        const link = { type: 'govtSystems', govt: 'nova:128' } as const;
        expect(fleetAllowedInSystem(link, 'nova:130', 'nova:128',
            federation, undefined)).toBeTrue();
        expect(fleetAllowedInSystem(link, 'nova:130', 'nova:129',
            enemy, undefined)).toBeFalse();
        expect(fleetAllowedInSystem(link, 'nova:130', null,
            undefined, undefined)).toBeFalse();
    });

    it("notGovtSystems: anywhere but the govt's systems", () => {
        const link = { type: 'notGovtSystems', govt: 'nova:128' } as const;
        expect(fleetAllowedInSystem(link, 'nova:130', 'nova:128',
            federation, undefined)).toBeFalse();
        expect(fleetAllowedInSystem(link, 'nova:130', 'nova:129',
            enemy, undefined)).toBeTrue();
        expect(fleetAllowedInSystem(link, 'nova:130', null,
            undefined, undefined)).toBeTrue();
    });

    it("allySystems: systems whose govt lists the linked govt's classes " +
        'among its allies', () => {
            const link = { type: 'allySystems', govt: 'nova:131' } as const;
            // Federation allies with class 2; nova:131 is class 2.
            expect(fleetAllowedInSystem(link, 'nova:130', 'nova:128',
                federation, ally)).toBeTrue();
            expect(fleetAllowedInSystem(link, 'nova:130', 'nova:132',
                bystander, ally)).toBeFalse();
            // A govt is its own ally.
            expect(fleetAllowedInSystem(
                { type: 'allySystems', govt: 'nova:128' },
                'nova:130', 'nova:128', federation, federation)).toBeTrue();
            // Independent systems have no allies.
            expect(fleetAllowedInSystem(link, 'nova:130', null,
                undefined, ally)).toBeFalse();
        });

    it("enemySystems: systems whose govt lists the linked govt's classes " +
        'among its enemies', () => {
            const link = { type: 'enemySystems', govt: 'nova:129' } as const;
            expect(fleetAllowedInSystem(link, 'nova:130', 'nova:128',
                federation, enemy)).toBeTrue();
            expect(fleetAllowedInSystem(link, 'nova:130', 'nova:132',
                bystander, enemy)).toBeFalse();
            // A govt is never its own enemy.
            expect(fleetAllowedInSystem(
                { type: 'enemySystems', govt: 'nova:128' },
                'nova:130', 'nova:128', federation, federation)).toBeFalse();
        });
});

describe('persAllowedInSystem (përs LinkSyst ranges)', () => {
    const federation = govt({ id: 'nova:128', classes: [1] });

    it('independentSystems: only ungoverned systems', () => {
        const link = { type: 'independentSystems' } as const;
        expect(persAllowedInSystem(link, 'nova:130', null,
            undefined, undefined)).toBeTrue();
        expect(persAllowedInSystem(link, 'nova:130', 'nova:128',
            federation, undefined)).toBeFalse();
    });

    it("'none' (an unrecognised LinkSyst) admits no system (#467)", () => {
        // Wave 56: such a person came in 0 of 76 visits, in systems of
        // its govt, a class mate's, another govt's and none.
        const link = { type: 'none' } as const;
        expect(persAllowedInSystem(link, 'nova:130', null,
            undefined, undefined)).toBeFalse();
        expect(persAllowedInSystem(link, 'nova:130', 'nova:128',
            federation, undefined)).toBeFalse();
    });

    it('delegates the shared ranges to the flët rules', () => {
        expect(persAllowedInSystem({ type: 'any' }, 'nova:130', null,
            undefined, undefined)).toBeTrue();
        expect(persAllowedInSystem({ type: 'system', id: 'nova:132' },
            'nova:132', null, undefined, undefined)).toBeTrue();
        expect(persAllowedInSystem({ type: 'system', id: 'nova:132' },
            'nova:130', null, undefined, undefined)).toBeFalse();
        expect(persAllowedInSystem(
            { type: 'govtSystems', govt: 'nova:128' },
            'nova:130', 'nova:128', federation, undefined)).toBeTrue();
    });
});

// #60: the spawn tables are genesis state every world in a room must
// compute identically. A load that still fails after retries used to
// DROP the entry (warn and continue), so the affected world rolled a
// different population and consumed Random differently from tick 0 —
// a fork no rollback can repair. It must fail construction instead,
// like the asteroid loader; the caller retries or resyncs.
describe('NPC genesis load failures', () => {
    const SYSTEM = 'test:system';
    const SHIP = getDefaultShipData();
    const SHEET = SHIP.animation.images.baseImage.id;

    /** A Gettable that fails `transient[id]` times before succeeding. */
    function stubGettable<T>(items: Record<string, T>,
        transient: Record<string, number> = {}) {
        const left = { ...transient };
        return {
            get: async (id: string): Promise<T> => {
                if ((left[id] ?? 0) > 0) {
                    left[id]!--;
                    throw new Error(`transient failure loading ${id}`);
                }
                if (!(id in items)) {
                    throw new Error(`missing ${id}`);
                }
                return items[id]!;
            },
            getCached: (id: string): T | undefined => items[id],
        };
    }

    function makeWorld(failures: {
        dude?: number, pers?: number, ship?: number, sheet?: number,
    } = {}) {
        const dude = { ...getDefaultDudeData(), id: 'test:dude',
            ships: [{ id: SHIP.id, weight: 1 }] };
        const pers = { ...getDefaultPersData(), id: 'test:pers', ship: SHIP.id };
        const gameData = {
            data: {
                Dude: stubGettable({ 'test:dude': dude },
                    { 'test:dude': failures.dude ?? 0 }),
                Fleet: stubGettable({}),
                Pers: stubGettable({ 'test:pers': pers },
                    { 'test:pers': failures.pers ?? 0 }),
                Govt: stubGettable({}),
                Ship: stubGettable({ [SHIP.id]: SHIP },
                    { [SHIP.id]: failures.ship ?? 0 }),
                Outfit: stubGettable({}),
                Weapon: stubGettable({}),
                SpriteSheet: stubGettable({ [SHEET]: {} },
                    { [SHEET]: failures.sheet ?? 0 }),
                Mission: stubGettable({}),
            },
            ids: Promise.resolve({ Fleet: [], Pers: [] }),
        } as unknown as SimulationGameDataInterface;
        const world = new World('npc genesis test');
        world.resources.set(SimulationGameDataResource, gameData);
        return world;
    }

    const withDude = { ...getDefaultSystemData(), id: SYSTEM,
        dudes: [{ id: 'test:dude', weight: 1 }] };
    const withPers = { ...getDefaultSystemData(), id: SYSTEM,
        persons: [{ id: 'test:pers', chance: 50 }] };

    it('fails construction when a düde cannot be loaded after retries', async () => {
        const warn = spyOn(console, 'warn');
        await expectAsync(buildNpcSpawnTable(makeWorld({ dude: 99 }), SYSTEM, withDude))
            .toBeRejectedWithError(/düde test:dude/);
        expect(warn).not.toHaveBeenCalledWith(jasmine.stringMatching(/dropping/));
    });

    it('absorbs a transient düde failure and keeps the entry', async () => {
        const entries = await buildNpcSpawnTable(makeWorld({ dude: 2 }), SYSTEM, withDude);
        expect(entries).toEqual([{
            weight: 1,
            dude: { aiType: 0, govt: null, ships: [{ id: SHIP.id, weight: 1 }] },
        }]);
    });

    it('fails construction when a düde\'s ship class cannot be staged', async () => {
        await expectAsync(buildNpcSpawnTable(makeWorld({ ship: 99 }), SYSTEM, withDude))
            .toBeRejectedWithError(new RegExp(`NPC ship ${SHIP.id}`));
    });

    // The sprite-sheet leg of #60: hull geometry derives from the
    // sheet and is hashed simulation input. A sheet failure used to be
    // warned away inside loadAnimationGameData, leaving the hull to
    // attach at a load-dependent tick on this world alone.
    it('fails construction when a ship class\'s sprite sheet cannot be loaded after retries', async () => {
        const warn = spyOn(console, 'warn');
        await expectAsync(buildNpcSpawnTable(makeWorld({ sheet: 99 }), SYSTEM, withDude))
            .toBeRejectedWithError(new RegExp(`sprite sheet ${SHEET}`));
        // The failure must not be WARNED AWAY: no warning about this
        // sheet. Only warnings that name it count — console.warn is
        // process-wide, and a warning from unrelated work still in
        // flight (a real-data parse outliving an earlier suite, e.g.
        // novaparse's "Missing flët id … for the reinforcement fleet")
        // used to fail this spec intermittently under load (#352).
        const aboutThisSheet = warn.calls.allArgs().filter(args =>
            args.some(arg => /sprite sheet/i.test(String(arg))
                || String(arg).includes(SHEET)));
        expect(aboutThisSheet).toEqual([]);
    });

    it('absorbs a transient sprite sheet failure and keeps the entry', async () => {
        const entries = await buildNpcSpawnTable(makeWorld({ sheet: 1 }), SYSTEM, withDude);
        expect(entries.length).toBe(1);
    });

    it('fails construction when a listed përs cannot be loaded after retries', async () => {
        const warn = spyOn(console, 'warn');
        await expectAsync(buildPersSpawnTable(makeWorld({ pers: 99 }), SYSTEM, withPers))
            .toBeRejectedWithError(/përs test:pers/);
        expect(warn).not.toHaveBeenCalledWith(jasmine.stringMatching(/dropping/));
    });

    it('fails construction when a përs ship class cannot be staged', async () => {
        await expectAsync(buildPersSpawnTable(makeWorld({ ship: 99 }), SYSTEM, withPers))
            .toBeRejectedWithError(new RegExp(`NPC ship ${SHIP.id}`));
    });

    it('builds the përs table when everything loads', async () => {
        const entries = await buildPersSpawnTable(makeWorld({ pers: 1 }), SYSTEM, withPers);
        expect(entries.map(e => [e.id, e.ship, e.chance])).toEqual([
            ['test:pers', SHIP.id, 50]]);
    });
});

/**
 * shïp AppearOn — "Ships of this type will not show up in dude resources
 * if this expression evaluates to false" (EVN Bible ~:2594) — filters
 * each düde's ship list. A test that reads no control bit is decided when
 * the table is built; one that reads a bit stays in the CANDIDATE table
 * with its test, for the room's spawn bits to decide (spawn_bits.ts, #140:
 * the bits of the first player to enter the empty system). Before that
 * latch — the genesis population — the table is read under the EMPTY set.
 */
describe('buildNpcSpawnTable and shïp AppearOn', () => {
    const SYSTEM = 'test:system';

    function mockData(dudes: Array<{ id: string, ships: string[] }>,
        ships: Record<string, string>) {
        const gameData = new MockGameData();
        for (const [id, appearOn] of Object.entries(ships)) {
            gameData.data.Ship.map.set(id,
                { ...getDefaultShipData(), id, appearOn });
        }
        for (const { id, ships: dudeShips } of dudes) {
            gameData.data.Dude.map.set(id, {
                ...getDefaultDudeData(), id, aiType: 2, govt: null,
                ships: dudeShips.map(ship => ({ id: ship, weight: 1 })),
            });
        }
        const systemData = {
            ...getDefaultSystemData(), id: SYSTEM,
            dudes: dudes.map(({ id }) => ({ id, weight: 1 })),
        };
        gameData.data.System.map.set(SYSTEM, systemData);
        return { gameData, systemData };
    }

    async function tableFor(dudes: Array<{ id: string, ships: string[] }>,
        ships: Record<string, string>) {
        const { gameData, systemData } = mockData(dudes, ships);
        const world = await makeSystem(SYSTEM, gameData, undefined,
            { npcs: false });
        return buildNpcSpawnTable(world, SYSTEM, systemData);
    }

    const shipsOf = (entries: NpcSpawnEntry[]) =>
        entries.map(entry => entry.dude?.ships.map(({ id }) => id));

    it('drops, under the empty set, a ship class whose AppearOn needs a bit '
        + 'set — and admits it under bits that set it', async () => {
            const entries = await tableFor(
                [{ id: 'test:dude', ships: ['test:plain', 'test:gated',
                    'test:negated'] }],
                { 'test:plain': '', 'test:gated': 'b1', 'test:negated': '!b1' });
            // The candidates carry the bit-reading tests; the plain class
            // carries none (its state is what it always was).
            expect(entries.length).toBe(1);
            expect(entries[0].dude?.ships).toEqual([
                { id: 'test:plain', weight: 1 },
                { id: 'test:gated', weight: 1, appearOn: 'b1' },
                { id: 'test:negated', weight: 1, appearOn: '!b1' },
            ]);
            expect(shipsOf(effectiveNpcSpawnEntries(entries, NO_SPAWN_BITS)))
                .toEqual([['test:plain', 'test:negated']]);
            expect(shipsOf(effectiveNpcSpawnEntries(entries, new Set([1]))))
                .toEqual([['test:plain', 'test:gated']]);
            expect(spawnTableBits({ entries })).toEqual([1]);
        });

    it('drops the düde altogether when the bits admit none of its classes, '
        + 'so its weight goes to the rest of the table', async () => {
            const entries = await tableFor([
                { id: 'test:story', ships: ['test:gated', 'test:gated2'] },
                { id: 'test:common', ships: ['test:plain'] },
            ], { 'test:gated': 'b1', 'test:gated2': 'b2 & !b3',
                'test:plain': '' });
            expect(shipsOf(effectiveNpcSpawnEntries(entries, NO_SPAWN_BITS)))
                .toEqual([['test:plain']]);
            expect(shipsOf(effectiveNpcSpawnEntries(entries, new Set([2]))))
                .toEqual([['test:gated2'], ['test:plain']]);
            expect(shipsOf(effectiveNpcSpawnEntries(entries, new Set([2, 3]))))
                .toEqual([['test:plain']]);
        });

    it('treats an unparseable AppearOn as false rather than crashing the '
        + 'table', async () => {
            const warn = spyOn(console, 'warn');
            const entries = await tableFor(
                [{ id: 'test:dude', ships: ['test:broken', 'test:plain'] }],
                { 'test:broken': 'b1 &', 'test:plain': '' });
            expect(shipsOf(entries)).toEqual([['test:plain']]);
            expect(warn).toHaveBeenCalled();
        });

    it('decides a test that reads no bit once, at build time', async () => {
        // `o128` (owns an outfit) is false for a shared spawn whatever the
        // bits: dropped here, not stored for the latch.
        const entries = await tableFor(
            [{ id: 'test:dude', ships: ['test:outfit', 'test:plain'] }],
            { 'test:outfit': 'o128', 'test:plain': 'p0 | !o128' });
        expect(entries[0].dude?.ships).toEqual([{ id: 'test:plain', weight: 1 }]);
        expect(spawnTableBits({ entries })).toEqual([]);
    });

    it('stages a gated class (a latched table spawns it synchronously) but '
        + 'not one no bit set can admit', async () => {
            const { gameData, systemData } = mockData(
                [{ id: 'test:dude', ships: ['test:never', 'test:gated'] }],
                { 'test:never': 'o128', 'test:gated': 'b1' });
            const world = await makeSystem(SYSTEM, gameData, undefined,
                { npcs: false });
            // Staging a class fetches its sprite sheet (entity_data_loader's
            // loadShipGameData).
            const sheetGet = spyOn(gameData.data.SpriteSheet, 'get')
                .and.callThrough();
            const entries = await buildNpcSpawnTable(world, SYSTEM, systemData);
            expect(shipsOf(entries)).toEqual([['test:gated']]);
            expect(sheetGet).toHaveBeenCalledTimes(1);
        });

    it('filters the story variants of real parsed düdes by the bits', async () => {
        // düde "Story Variants" mixes a gated class (the Shrike Ghost,
        // AppearOn `b102`), its complement (the Bastion Hulk, `!b102`)
        // and an ungated one (the Mote Drone); düde "Gated Only" is the
        // Ghost and the Hulk and nothing else. Against the empty bit set
        // the Ghost goes and the rest stay; with b102 set, the Hulk goes.
        const gameData = await getSyntheticGameData();
        const system = SYNTHETIC.systems.thessaly;
        const world = await makeSystem(system, gameData, undefined,
            { npcs: false });
        const systemData = {
            ...await gameData.data.System.get(system),
            dudes: [{ id: SYNTHETIC.dudes.variants, weight: 50 },
                { id: SYNTHETIC.dudes.gatedOnly, weight: 50 }],
            fleets: [],
        };
        const entries = await buildNpcSpawnTable(world, system, systemData);
        // (Roaming flëts whose LinkSyst admits this system join the table
        // too; only the düde entries are under test.)
        const dudeShips = (bits: ReadonlySet<number>) =>
            shipsOf(effectiveNpcSpawnEntries(entries, bits)
                .filter(entry => entry.dude));
        expect(dudeShips(NO_SPAWN_BITS)).toEqual([
            [SYNTHETIC.ships.hulk, SYNTHETIC.ships.mote],
            [SYNTHETIC.ships.hulk],
        ]);
        expect(dudeShips(new Set([102]))).toEqual([
            [SYNTHETIC.ships.ghost, SYNTHETIC.ships.mote],
            [SYNTHETIC.ships.ghost],
        ]);
    }, 120_000);
});
