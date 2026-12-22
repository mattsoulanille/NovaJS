import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultMissionData } from 'novadatainterface/mission_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { makeMissionOffer, MissionOffer } from '../nova_plugin/missions/index.js';
import { offerSubstitutions } from './mission_offers.js';
import { MissionUniverse } from './mission_universe.js';
import { getIntegrationGameData }
    from '../communication/simulation_test_fixture.js';
import { novaDataInstalled, requireNovaData }
    from '../test_support/nova_data_gate.js';

describe('MissionUniverse name lookups', () => {
    it('hides the "; comment" authoring suffix on stellar and system names '
        + '(a mission read "Sol;GM" where the original shows "Sol")',
        async () => {
            const gameData = new MockGameData();
            gameData.data.Planet.map.set('nova:128', {
                ...getDefaultPlanetData(), id: 'nova:128', name: 'Earth;GM',
            });
            gameData.data.System.map.set('nova:128', {
                ...getDefaultSystemData(), id: 'nova:128', name: 'Sol;GM',
                planets: ['nova:128'],
            });
            const universe = new MissionUniverse(gameData);
            await universe.load();

            expect(universe.planetName('nova:128')).toBe('Earth');
            expect(universe.systemNameOfPlanet('nova:128', new Set()))
                .toBe('Sol');
            // Unknown ids still fall back to the id itself.
            expect(universe.planetName('nova:999')).toBe('nova:999');
        });
});

describe('MissionUniverse.systemIdOfPlanet across stacked duplicate systems', () => {
    async function universe() {
        const gameData = new MockGameData();
        gameData.data.Planet.map.set('nova:333', {
            ...getDefaultPlanetData(), id: 'nova:333', name: 'Auroran LP I',
        });
        // SPC-1421 twice: nova:308 while !b995, nova:765 once b995 is set.
        gameData.data.System.map.set('nova:308', {
            ...getDefaultSystemData(), id: 'nova:308', name: 'SPC-1421',
            planets: ['nova:333'], visibility: '!b995', position: [10, 20],
        });
        gameData.data.System.map.set('nova:765', {
            ...getDefaultSystemData(), id: 'nova:765', name: 'SPC-1421',
            planets: ['nova:333'], visibility: 'b995', position: [10, 20],
        });
        const u = new MissionUniverse(gameData);
        await u.load();
        return u;
    }

    it('resolves the return stellar to the copy the player can SEE '
        + '(the Moash fleet spawned in the invisible nova:765)', async () => {
            const u = await universe();
            expect(u.systemIdOfPlanet('nova:333', new Set())).toBe('nova:308');
            expect(u.systemIdOfPlanet('nova:333', new Set([995])))
                .toBe('nova:765');
        });

    it('picks deterministically for an empty bit set (bits are required: '
        + '#325), and treats the two copies as the same system', async () => {
            const u = await universe();
            expect(u.systemIdOfPlanet('nova:333', new Set())).toBe('nova:308');
            expect(u.sameSystem('nova:308', 'nova:765')).toBeTrue();
            expect(u.sameSystem('nova:308', 'nova:128')).toBeFalse();
        });
});

/**
 * Playtest 2026-11-28 ("can't get to Culuria"): ARPIA stacks one Residio
 * per riddle variant, "Residio" and "Residio;b" ... "Residio;f", holding
 * "Culuria" and "Culuria;b" ... "Culuria;f", and mïsn arpia:925 names only
 * the first (ShipSyst Residio, ReturnStel Culuria). The "; note" suffix is
 * authoring text the player never sees, so the copies are the same system
 * and the same stellar.
 */
describe('MissionUniverse duplicates whose names differ only by a '
    + '"; note" suffix', () => {
    async function universe() {
        const gameData = new MockGameData();
        for (const [id, name] of [
            ['test:518', 'Culuria'], ['test:567', 'Culuria;d'],
            ['test:600', 'Culuria Minor'],
        ]) {
            gameData.data.Planet.map.set(id, {
                ...getDefaultPlanetData(), id, name,
            });
        }
        gameData.data.System.map.set('test:769', {
            ...getDefaultSystemData(), id: 'test:769', name: 'Residio',
            planets: ['test:518'], visibility: 'b1 & !b2',
            position: [-332, -227],
        });
        gameData.data.System.map.set('test:835', {
            ...getDefaultSystemData(), id: 'test:835', name: 'Residio;d',
            planets: ['test:567'], visibility: 'b2', position: [-332, -227],
        });
        // A different stellar in the same place, and a same-named system
        // somewhere else.
        gameData.data.System.map.set('test:836', {
            ...getDefaultSystemData(), id: 'test:836', name: 'Residio;e',
            planets: ['test:600'], visibility: 'b3', position: [-332, -227],
        });
        gameData.data.System.map.set('test:900', {
            ...getDefaultSystemData(), id: 'test:900', name: 'Residio',
            planets: [], position: [0, 0],
        });
        const u = new MissionUniverse(gameData);
        await u.load();
        return u;
    }

    it('treats "Residio;d" as the same system as "Residio" in the same place',
        async () => {
            const u = await universe();
            expect(u.sameSystem('test:769', 'test:835')).toBeTrue();
            expect(u.sameSystem('test:835', 'test:769')).toBeTrue();
            expect(u.sameSystem('test:769', 'test:900')).toBeFalse();
        });

    it('treats "Culuria;d" as the same stellar as "Culuria" there',
        async () => {
            const u = await universe();
            expect(u.sameStellar('test:518', 'test:567')).toBeTrue();
            expect(u.sameStellar('test:567', 'test:518')).toBeTrue();
            expect(u.sameStellar('test:518', 'test:600')).toBeFalse();
        });
});

/**
 * #325 and Matthew's ruling on it: "If it's something specific to the
 * player, it should probably consider what systems are active for them."
 * A stellar stacked in NCB-duplicate systems is NAMED by the copy active
 * for the player, as it is resolved (systemIdOfPlanet): a plug-in that
 * renames its story copy prints the post-story name in <DSY>/<RSY> once
 * the story bit is set. `systemNameOfPlanet` used to name the id-sorted
 * first claimant whatever the bits.
 */
describe('MissionUniverse.systemNameOfPlanet across stacked duplicate systems',
    () => {
        async function universe() {
            const gameData = new MockGameData();
            gameData.data.Planet.map.set('nova:333', {
                ...getDefaultPlanetData(), id: 'nova:333', name: 'Auroran LP I',
            });
            gameData.data.System.map.set('nova:308', {
                ...getDefaultSystemData(), id: 'nova:308', name: 'SPC-1421',
                planets: ['nova:333'], visibility: '!b995', position: [10, 20],
            });
            // The story copy, renamed by its plug-in.
            gameData.data.System.map.set('nova:765', {
                ...getDefaultSystemData(), id: 'nova:765', name: 'Moash Reach',
                planets: ['nova:333'], visibility: 'b995', position: [10, 20],
            });
            const u = new MissionUniverse(gameData);
            await u.load();
            return u;
        }

        it('names the copy the player can see', async () => {
            const u = await universe();
            expect(u.systemNameOfPlanet('nova:333', new Set()))
                .toBe('SPC-1421');
            expect(u.systemNameOfPlanet('nova:333', new Set([995])))
                .toBe('Moash Reach');
        });

        it('fills <DSY>/<RSY> from the player\'s copy', async () => {
            const u = await universe();
            const offer: MissionOffer = {
                data: getDefaultMissionData(), travelPlanet: 'nova:333',
                returnPlanet: 'nova:333', cargoType: -1, cargoQty: 0,
                acceptable: true,
            };
            const subs = offerSubstitutions(u, 0, offer, new Set([995]));
            expect(subs.destinationSystem).toBe('Moash Reach');
            expect(subs.returnSystem).toBe('Moash Reach');
        });
    });

/**
 * Review finding #66: `load()` memoised its promise with `??=`, so ONE
 * rejected resource fetch (a 502 / timeout / ERR_INSUFFICIENT_RESOURCES
 * during the first landing's fetch storm) left every later landing, BBS,
 * bar, mission-info and starmap open failing with the same stale error
 * until the page was reloaded.
 *
 * Since #130 one rejected RESOURCE no longer fails the load at all: it is
 * skipped and logged, and the load resolves with everything else (see
 * venue_warmup_skip_test.ts). The #66 backoff now governs retrying that
 * partial load, and a load whose id lists themselves fail.
 */
describe('MissionUniverse.load after a failed fetch', () => {
    /** Planet nova:128 ("Earth"), whose first `failures` gets fail. */
    function flakyGameData(failures: number) {
        const gameData = new MockGameData();
        gameData.data.Planet.map.set('nova:128', {
            ...getDefaultPlanetData(), id: 'nova:128', name: 'Earth',
        });
        const realGet = gameData.data.Planet.get.bind(gameData.data.Planet);
        const counter = { calls: 0 };
        gameData.data.Planet.get = async (id: string) => {
            if (counter.calls++ < failures) {
                throw new Error(`${id}: HTTP 502`);
            }
            return realGet(id);
        };
        return { gameData, counter };
    }

    /** A turn of the timer queue, so a zero backoff has elapsed. */
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));

    it('loads without a resource that failed, retries it once the backoff '
        + 'has elapsed, and then stays loaded', async () => {
            const universe = new MissionUniverse(flakyGameData(1).gameData);
            universe.retryBackoffMs = 0;
            const warn = spyOn(console, 'warn');
            await expectAsync(universe.load()).toBeResolved();
            expect(warn).toHaveBeenCalled();
            // Skipped for now: the name falls back to the id.
            expect(universe.planetName('nova:128')).toBe('nova:128');
            await tick();
            await expectAsync(universe.load()).toBeResolved();
            expect(universe.planetName('nova:128')).toBe('Earth');
            // Success is memoised as before: the same promise, no refetch.
            const loaded = universe.load();
            expect(universe.load()).toBe(loaded);
        });

    it('keeps a partial load for the backoff window so a burst of callers '
        + 'during an outage shares one attempt', async () => {
            const { gameData, counter } = flakyGameData(2);
            const universe = new MissionUniverse(gameData);
            // A long backoff: within it, load() must not start another
            // fetch storm.
            universe.retryBackoffMs = 60_000;
            spyOn(console, 'warn');
            const first = universe.load();
            await expectAsync(first).toBeResolved();
            // Same attempt handed back, not a new one.
            expect(universe.load()).toBe(first);
            expect(counter.calls).toBe(1);
        });

    it('retries a load whose id lists failed once the backoff has elapsed',
        async () => {
            const gameData = new MockGameData();
            gameData.data.Planet.map.set('nova:128', {
                ...getDefaultPlanetData(), id: 'nova:128', name: 'Earth',
            });
            const realIds = gameData.ids;
            let idsReads = 0;
            Object.defineProperty(gameData, 'ids', {
                get: () => idsReads++ === 0
                    ? Promise.reject(new Error('ids: HTTP 502')) : realIds,
            });
            const universe = new MissionUniverse(gameData);
            universe.retryBackoffMs = 0;
            const warn = spyOn(console, 'warn');
            const first = universe.load();
            await expectAsync(first).toBeRejectedWithError(/502/);
            expect(warn).toHaveBeenCalled();
            await tick();
            await expectAsync(universe.load()).toBeResolved();
            expect(universe.planetName('nova:128')).toBe('Earth');
        });
});

/**
 * #302, EVN Bible mïsn: "if you have multiple systems that occupy the same
 * coordinates at different times in the game and not all of them contain
 * stellar object X, no missions will use stellar object X as their random
 * destination."
 *
 * The stock shape: Procyon is stacked five deep and only some copies hold
 * Nirvana; the Brass system's later copies hold "Nova" in its place.
 */
describe('MissionUniverse marks the stellars a story change removes (#302)',
    () => {
        const INHABITED = {
            ...getDefaultPlanetData().flags, uninhabited: false,
        };
        async function universe() {
            const gameData = new MockGameData();
            const planet = (id: string, name: string) =>
                gameData.data.Planet.map.set(id, {
                    ...getDefaultPlanetData(), id, name,
                    flags: { ...INHABITED },
                });
            planet('nova:128', 'Home');
            planet('nova:200', 'Keeper');       // in both copies, one id
            planet('nova:201', 'Doomed');       // only before the story
            planet('nova:202', 'Twin');         // its duplicate is nova:203
            planet('nova:203', 'Twin;after');
            planet('nova:204', 'Newcomer');     // only after the story
            planet('nova:205', 'Alone');        // an unstacked system
            const system = (id: string, name: string, planets: string[],
                position: [number, number], visibility = '') =>
                gameData.data.System.map.set(id, {
                    ...getDefaultSystemData(), id, name, planets, position,
                    visibility,
                });
            system('nova:128', 'Origin', ['nova:128'], [0, 0]);
            system('nova:300', 'Stack',
                ['nova:200', 'nova:201', 'nova:202'], [50, 50], '!b7');
            system('nova:301', 'Stack',
                ['nova:200', 'nova:203', 'nova:204'], [50, 50], 'b7');
            system('nova:302', 'Single', ['nova:205'], [90, 90]);
            const u = new MissionUniverse(gameData);
            await u.load();
            return u;
        }

        it('a stellar missing from a stacked copy is transient; one every '
            + 'copy holds, by id or as a same-named duplicate, is not',
            async () => {
                const u = await universe();
                const transient = u.stellarCandidates
                    .filter(s => s.transient).map(s => s.id).sort();
                expect(transient).toEqual(['nova:201', 'nova:204']);
            });

        it('no random destination is a stellar the story removes',
            async () => {
                const u = await universe();
                const drawn = new Set<string | null | undefined>();
                for (let i = 0; i < 100; i++) {
                    drawn.add(makeMissionOffer(
                        { ...getDefaultMissionData(), id: 'nova:900',
                            travelStel: -2 },
                        {
                            stellar: u.stellarCandidates.find(
                                s => s.id === 'nova:128')!,
                            stellarCandidates: u.stellarCandidates,
                            bits: new Set<number>(),
                            shipId: 'nova:128',
                            activeMissions: new Map(),
                            freeCargoSpace: 20,
                            random: () => i / 100,
                            getGovt: () => undefined,
                            currentDay: 1000,
                        })?.travelPlanet);
                }
                // nova:201 "Doomed" is visible now (b7 unset) and gone once
                // b7 is set; nova:203/204 are hidden now.
                expect([...drawn].sort())
                    .toEqual(['nova:200', 'nova:202', 'nova:205']);
            });
    });

/**
 * Reference "Random destinations and hypergates, gatedest": a working
 * hypergate or a wormhole is never a random destination, though the star
 * map lists a gate among a system's ports.
 */
describe('MissionUniverse never draws a gate as a random destination '
    + '(gatedest)', () => {
        function contextOf(u: MissionUniverse, here: string, i: number) {
            return {
                stellar: u.stellarCandidates.find(s => s.id === here)!,
                stellarCandidates: u.stellarCandidates,
                bits: new Set<number>(),
                shipId: 'nova:128',
                activeMissions: new Map(),
                freeCargoSpace: 20,
                random: () => i / 200,
                getGovt: (id: string) => u.getGovt(id),
                currentDay: 1000,
                systems: u.systemInfos,
                systemIdOfStellar: (id: string) => u.systemIdOfPlanet(id, new Set()),
            };
        }

        it('marks a hypergate and a port wormhole and skips them for -2',
            async () => {
                const gameData = new MockGameData();
                const flags = {
                    ...getDefaultPlanetData().flags, uninhabited: false,
                };
                const planet = (id: string, name: string,
                    gate: 'hypergate' | 'wormhole' | null = null) =>
                    gameData.data.Planet.map.set(id, {
                        ...getDefaultPlanetData(), id, name, flags,
                        gate: gate && { kind: gate, destinations: [],
                            emergenceAngle: null },
                    });
                planet('nova:128', 'Home');
                planet('nova:200', 'Port');
                planet('nova:201', 'Gate', 'hypergate');
                planet('nova:202', 'Worm', 'wormhole');
                gameData.data.System.map.set('nova:128', {
                    ...getDefaultSystemData(), id: 'nova:128', name: 'Home',
                    planets: ['nova:128'], position: [0, 0],
                });
                gameData.data.System.map.set('nova:300', {
                    ...getDefaultSystemData(), id: 'nova:300', name: 'Far',
                    planets: ['nova:200', 'nova:201', 'nova:202'],
                    position: [90, 90],
                });
                const u = new MissionUniverse(gameData);
                await u.load();
                expect(u.stellarCandidates.filter(s => s.gate)
                    .map(s => s.id).sort()).toEqual(['nova:201', 'nova:202']);
                const drawn = new Set<string | null | undefined>();
                for (let i = 0; i < 200; i++) {
                    drawn.add(makeMissionOffer(
                        { ...getDefaultMissionData(), id: 'nova:900',
                            travelStel: -2 },
                        contextOf(u, 'nova:128', i))?.travelPlanet);
                }
                expect([...drawn]).toEqual(['nova:200']);
            });

        describe('against real Nova data', () => {
            let u: MissionUniverse;
            beforeEach(requireNovaData);
            beforeAll(async () => {
                if (!novaDataInstalled()) return; // each spec pends instead
                u = new MissionUniverse(await getIntegrationGameData());
                await u.load();
            }, 60_000);

            it('the 150000 Renegade Bounty (TravelStel 20002) never names '
                + 'HG-V0b, the only port of Korell', () => {
                    const hgV0b = u.stellarCandidates
                        .find(s => s.id === 'nova:1403')!;
                    expect(hgV0b.gate).toBeTrue();
                    const mission = { ...getDefaultMissionData(),
                        id: 'nova:278', travelStel: 20002 };
                    const gates = new Set(u.stellarCandidates
                        .filter(s => s.gate).map(s => s.id));
                    // Offered on Earth (nova:128).
                    let offers = 0;
                    for (let i = 0; i < 200; i++) {
                        const offer = makeMissionOffer(mission,
                            contextOf(u, 'nova:128', i));
                        if (offer?.travelPlanet) {
                            offers++;
                            expect(gates.has(offer.travelPlanet))
                                .withContext(offer.travelPlanet).toBeFalse();
                        }
                    }
                    expect(offers).toBe(200);
                });
        });
    });
