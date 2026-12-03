import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { getDefaultCronData } from 'novadatainterface/cron_data';
import { getDefaultMissionData, MissionData } from 'novadatainterface/mission_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import {
    MissionContext, runCronsForDays, runMissionSetString,
} from '../nova_plugin/missions/index.js';
import {
    ActiveRanksComponent, ControlBitsComponent,
} from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, CronStates, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import { CombatRatingComponent } from '../nova_plugin/reputation/index.js';
import { CargoComponent, makeShip } from '../nova_plugin/ship/index.js';
import { passesAvailRandom, randomAlternatives } from './avail_random.js';
import { dayRoll } from './day_roll.js';
import {
    allChancesPass, fateChooser, fateSetting, overrideAllChances,
    overrideFate,
} from './debug_odds_setting.js';
import { OfferRolls, resetOfferRolls, rollOffers } from './mission_offers.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';
import { offeredToday } from './outfitter_rules.js';
import { buildShipMissionOffer } from './ship_mission_accept.js';
import {
    shipBuyRandomPasses, shipHireable, ShipyardContext,
} from './shipyard_stock_rules.js';

/**
 * ============================================================================
 * The debug odds: "All chances 100%" and "Fate" (Forgejo #388)
 * ============================================================================
 *
 * Matthew, 2026-12-02: "Let's turn all the random stuff back on ... We can
 * have a determinism debug checkbox ... which sets all the chances to
 * 100%. It may also be worth adding a fate choice debug option that lets
 * you control missions that can go one way or another." One spec per roll
 * site for the first (outfitter, shipyard, bar hire pool, mission boards /
 * bar / venues, a përs's hail), then the two kinds of random fork the
 * second steers (debug_odds_setting.ts has the survey).
 */

const DAYS = 200;

afterEach(() => {
    overrideAllChances(undefined);
    overrideFate(undefined);
    resetOfferRolls();
});

describe('debug odds: defaults', () => {
    it('are off where there is no storage (node, the worker)', () => {
        expect(allChancesPass()).toBeFalse();
        expect(fateSetting()).toBe('random');
    });
});

describe('All chances 100%: the outfitter (oütf BuyRandom)', () => {
    const outfit: OutfitData = {
        ...getDefaultOutfitData(), id: 'nova:506', buyRandom: 50,
    };
    const daysOffered = () => {
        let open = 0;
        for (let day = 0; day < DAYS; day++) {
            if (offeredToday(outfit, { day, stellarId: 472 })) open++;
        }
        return open;
    };

    it('off: a 50% item is on the shelf only some days', () => {
        const open = daysOffered();
        expect(open).toBeGreaterThan(50);
        expect(open).toBeLessThan(150);
    });

    it('on: it is on the shelf every day', () => {
        overrideAllChances(true);
        expect(daysOffered()).toBe(DAYS);
    });

    it('on: BuyRandom 0 is still never on sale (not a chance)', () => {
        overrideAllChances(true);
        expect(offeredToday({ ...outfit, buyRandom: 0 },
            { day: 3, stellarId: 472 })).toBeFalse();
    });
});

function ship(id: string, over: Partial<ShipData>): ShipData {
    return { ...getDefaultShipData(), id, ...over };
}

function shipContext(day: number): ShipyardContext {
    return {
        bits: new Set(), contribute: 0n, day, stellarId: 472,
        planet: { techLevel: 5, specialTech: [] },
    };
}

describe('All chances 100%: the shipyard (shïp BuyRandom)', () => {
    const shuttle = ship('nova:128', { buyRandom: 35, techLevel: 1 });
    const daysOnTheLot = () => {
        let open = 0;
        for (let day = 0; day < DAYS; day++) {
            if (shipBuyRandomPasses(shuttle, shipContext(day))) open++;
        }
        return open;
    };

    it('off: a 35% hull is on the lot only some days', () => {
        const open = daysOnTheLot();
        expect(open).toBeGreaterThan(30);
        expect(open).toBeLessThan(120);
    });

    it('on: every day', () => {
        overrideAllChances(true);
        expect(daysOnTheLot()).toBe(DAYS);
    });

    it('on: BuyRandom 0 is still never sold', () => {
        overrideAllChances(true);
        expect(shipBuyRandomPasses({ ...shuttle, buyRandom: 0 },
            shipContext(1))).toBeFalse();
    });
});

describe('All chances 100%: the bar\'s hire pool (shïp HireRandom)', () => {
    const viper = ship('nova:167', {
        hireRandom: 20, techLevel: 4, price: 300_000,
    });
    const daysInTheBar = () => {
        let open = 0;
        for (let day = 0; day < DAYS; day++) {
            if (shipHireable(viper, shipContext(day))) open++;
        }
        return open;
    };

    it('off: a 20% pilot is in the bar only some days', () => {
        const open = daysInTheBar();
        expect(open).toBeGreaterThan(10);
        expect(open).toBeLessThan(90);
    });

    it('on: every day', () => {
        overrideAllChances(true);
        expect(daysInTheBar()).toBe(DAYS);
    });

    it('on: HireRandom 0 is still never hired', () => {
        overrideAllChances(true);
        expect(shipHireable({ ...viper, hireRandom: 0 }, shipContext(1)))
            .toBeFalse();
    });
});

/** A session stand-in: rollOffers only reads offerContext(). */
function fakeSession(): MissionSession {
    const ctx: MissionContext = {
        stellar: { id: 'nova:128', govt: null, uninhabited: false,
            canLand: true },
        stellarCandidates: [],
        bits: new Set(),
        shipId: 'nova:128',
        activeMissions: new Map(),
        freeCargoSpace: 10,
        random: () => 0.5,
        getGovt: () => undefined,
        currentDay: 0,
    };
    const session: unknown = { machinery: { offerContext: () => ctx } };
    return session as MissionSession;
}

function mission(id: string, availRandom: number,
    over: Partial<MissionData> = {}): MissionData {
    return { ...getDefaultMissionData(), id, name: id, availRandom, ...over };
}

function fakeUniverse(missions: MissionData[]): MissionUniverse {
    return { missions } as unknown as MissionUniverse;
}

describe('All chances 100%: mission offers (mïsn AvailRandom)', () => {
    it('off: a mission whose visit roll missed is not offered', () => {
        const rolls: OfferRolls = new Map([['nova:1', 75]]);
        expect(rollOffers(fakeSession(),
            fakeUniverse([mission('nova:1', 40)]), 0, rolls, () => 0.99)
            .length).toBe(0);
    });

    it('off: over many visits a 40% mission is sometimes there, sometimes '
        + 'not', () => {
        const universe = fakeUniverse([mission('nova:1', 40)]);
        let offered = 0;
        for (let visit = 0; visit < 100; visit++) {
            const draw = (visit * 0.37) % 1;
            offered += rollOffers(fakeSession(), universe, 0, new Map(),
                () => draw).length;
        }
        expect(offered).toBeGreaterThan(20);
        expect(offered).toBeLessThan(60);
    });

    it('on: offered whatever the roll, the visit\'s included', () => {
        overrideAllChances(true);
        const rolls: OfferRolls = new Map([['nova:1', 75]]);
        expect(rollOffers(fakeSession(),
            fakeUniverse([mission('nova:1', 40)]), 0, rolls, () => 0.99)
            .length).toBe(1);
        expect(rollOffers(fakeSession(),
            fakeUniverse([mission('nova:2', 1)]), 0, new Map(), () => 0.99)
            .length).toBe(1);
    });

    it('on: AvailRandom 0 (only an Sxxx starts it) is still never offered',
        () => {
            overrideAllChances(true);
            expect(rollOffers(fakeSession(),
                fakeUniverse([mission('nova:1', 0)]), 0, new Map(),
                () => 0).length).toBe(0);
        });
});

/** A default pilot (the chär's Shuttle) for the real-data specs. */
async function makePlayer(shipId?: string): Promise<Entity> {
    const gameData = await getIntegrationGameData();
    const start = await gameData.data.PlayerStart.get('nova:128');
    const entity = makeShip(
        await gameData.data.Ship.get(shipId ?? start.ship));
    entity.components.set(GameDateComponent, { ...start.date });
    entity.components.set(CreditsComponent, { credits: start.credits });
    entity.components.set(ControlBitsComponent, new Set());
    entity.components.set(ActiveRanksComponent, new Set());
    entity.components.set(MissionsComponent, new Map());
    entity.components.set(CargoComponent, new Map());
    entity.components.set(CombatRatingComponent, { kills: 0 });
    return entity;
}

async function realUniverse() {
    const gameData = await getIntegrationGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    return { gameData, universe };
}

describe('All chances 100%: a përs\'s hail (mïsn AvailRandom)', () => {
    // përs 188 Deep Rover links mïsn 135 (AvailRandom 30); an Argosy
    // (shïp 138) has the hold it needs (ship_mission_accept_test).
    it('off: a missed visit roll means no offer; on: offered', async () => {
        const { gameData, universe } = await realUniverse();
        const pers = await gameData.data.Pers.get('nova:188');
        const player = await makePlayer('nova:138');
        const ask = () => buildShipMissionOffer(player, pers, 'hail',
            gameData, universe, {
                systemId: 'nova:128', rolls: new Map([['nova:135', 99]]),
                random: () => 0.99,
            });
        expect(await ask()).toBeNull();
        overrideAllChances(true);
        expect((await ask())?.data.id).toBe('nova:135');
    });
});

describe('Fate: alternative missions (the Cunjo hunt)', () => {
    it('groups missions offered under the same conditions, each with its '
        + 'own partial AvailRandom', () => {
        const a = mission('nova:10', 25, { availBits: 'b1 & !b2 ' });
        const b = mission('nova:11', 5, { availBits: 'b1&!b2' });
        const other = mission('nova:12', 25, { availBits: 'b3' });
        const always = mission('nova:13', 100, { availBits: 'b1 & !b2' });
        const groups = randomAlternatives([a, b, other, always]);
        expect(groups.get('nova:10')).toEqual({ index: 0, size: 2 });
        expect(groups.get('nova:11')).toEqual({ index: 1, size: 2 });
        expect(groups.has('nova:12')).toBeFalse();
        expect(groups.has('nova:13')).toBeFalse();
    });

    it('pins the data: mïsn 834 and 906 are one group, 834 first',
        async () => {
            const { universe } = await realUniverse();
            const hunt = universe.getMission('nova:834')!;
            const cunjoHunter = universe.getMission('nova:906')!;
            expect(hunt.name).toContain('Go On Cunjo Hunt');
            expect(cunjoHunter.name).toContain('Go On Cunjo Hunt');
            expect([hunt.availRandom, cunjoHunter.availRandom])
                .toEqual([25, 5]);
            // 906's follow-up, 907, grants the "Cunjo Hunter" rank.
            expect(universe.getMission('nova:907')!.onSuccess)
                .toContain('K151');
            const groups = randomAlternatives(universe.missions);
            expect(groups.get('nova:834')).toEqual({ index: 0, size: 2 });
            expect(groups.get('nova:906')).toEqual({ index: 1, size: 2 });
        });

    it('random: the visit\'s rolls decide, as before', async () => {
        const { universe } = await realUniverse();
        const hunt = universe.getMission('nova:834')!;
        const cunjoHunter = universe.getMission('nova:906')!;
        const rolls: OfferRolls = new Map([
            ['nova:834', 50], ['nova:906', 1],
        ]);
        expect(passesAvailRandom(hunt, universe.missions, rolls, () => 0))
            .toBeFalse();
        expect(passesAvailRandom(cunjoHunter, universe.missions, rolls,
            () => 0)).toBeTrue();
    });

    it('first / second: only that one of the pair is offered, whatever '
        + 'the rolls', async () => {
        const { universe } = await realUniverse();
        const hunt = universe.getMission('nova:834')!;
        const cunjoHunter = universe.getMission('nova:906')!;
        const failing: OfferRolls = new Map([
            ['nova:834', 99], ['nova:906', 99],
        ]);
        overrideFate('second');
        expect(passesAvailRandom(hunt, universe.missions, failing, () => 0))
            .toBeFalse();
        expect(passesAvailRandom(cunjoHunter, universe.missions, failing,
            () => 0.99)).toBeTrue();
        overrideFate('first');
        expect(passesAvailRandom(hunt, universe.missions, failing, () => 0))
            .toBeTrue();
        expect(passesAvailRandom(cunjoHunter, universe.missions, failing,
            () => 0)).toBeFalse();
    });
});

describe('Fate: R(a b) in set strings', () => {
    it('fateChooser follows the setting at call time', () => {
        const choose = fateChooser(() => 0.9);
        expect(choose()).toBe(0.9);
        overrideFate('first');
        expect(choose()).toBeLessThan(0.5);
        overrideFate('second');
        expect(choose()).toBeGreaterThanOrEqual(0.5);
    });

    /**
     * mïsn 635 "Take Michaleen to Sol" (Wild Geese 2), OnSuccess
     * `b802 R(b804 b805)`: b804 opens 636 "Return Michaleen's body to New
     * Ireland", b805 opens 642 "Return to New Ireland with Michaleen".
     * mïsn 645 "Take Peace-Proposal to McGowan", OnSuccess `R(b816 b817)`:
     * 646 McGowan's acceptance / 647 his rejection.
     */
    async function runOnSuccess(missionId: string): Promise<Set<number>> {
        const { gameData, universe } = await realUniverse();
        const player = await makePlayer();
        const session = await MissionSession.create(player, gameData,
            universe, 'nova:128');
        const data = universe.getMission(missionId)!;
        runMissionSetString(session.machinery, data.onSuccess, data.prefix);
        return session.state.bits;
    }

    it('pins the data: the two Wild Geese forks are R ops', async () => {
        const { universe } = await realUniverse();
        expect(universe.getMission('nova:635')!.onSuccess)
            .toBe('b802 R(b804 b805)');
        expect(universe.getMission('nova:645')!.onSuccess)
            .toBe('R(b816 b817)');
        expect(universe.getMission('nova:636')!.availBits)
            .toContain('b804');
        expect(universe.getMission('nova:642')!.availBits)
            .toContain('b805');
    });

    it('first: Michaleen is killed (b804); McGowan accepts (b816)',
        async () => {
            overrideFate('first');
            const michaleen = await runOnSuccess('nova:635');
            expect(michaleen.has(802)).toBeTrue();
            expect(michaleen.has(804)).toBeTrue();
            expect(michaleen.has(805)).toBeFalse();
            const mcGowan = await runOnSuccess('nova:645');
            expect(mcGowan.has(816)).toBeTrue();
            expect(mcGowan.has(817)).toBeFalse();
        });

    it('second: Michaleen comes home (b805); McGowan rejects (b817)',
        async () => {
            overrideFate('second');
            const michaleen = await runOnSuccess('nova:635');
            expect(michaleen.has(804)).toBeFalse();
            expect(michaleen.has(805)).toBeTrue();
            const mcGowan = await runOnSuccess('nova:645');
            expect(mcGowan.has(816)).toBeFalse();
            expect(mcGowan.has(817)).toBeTrue();
        });

    it('random: the session\'s randomness picks', async () => {
        const random = spyOn(Math, 'random').and.returnValue(0.9);
        const bits = await runOnSuccess('nova:645');
        expect(random).toHaveBeenCalled();
        expect(bits.has(817)).toBeTrue();
    });

    it('a crön\'s set string follows it too; its Random% does not',
        () => {
            const cron = {
                ...getDefaultCronData(), id: 'nova:170', random: 50,
                onStart: 'R(b6008 b6009)',
            };
            const run = (fate?: () => number) => {
                const bits = new Set<number>();
                const states: CronStates = new Map();
                // random 0.1: the 50% activation passes on day 1.
                runCronsForDays([cron], states, bits, 0, 1, () => 0.1, 0n,
                    { fate });
                return bits;
            };
            expect([...run()]).toEqual([6008]);
            overrideFate('second');
            expect([...run(fateChooser(() => 0.1))]).toEqual([6009]);
            // A failed activation roll stays failed whatever the Fate.
            const bits = new Set<number>();
            runCronsForDays([cron], new Map(), bits, 0, 1, () => 0.9, 0n,
                { fate: fateChooser(() => 0.9) });
            expect(bits.size).toBe(0);
        });
});

describe('the debug odds leave the roll mechanism itself alone', () => {
    it('dayRoll is the same with the settings on', () => {
        const before = dayRoll('buy', 128, { day: 9, stellarId: 472 });
        overrideAllChances(true);
        overrideFate('second');
        expect(dayRoll('buy', 128, { day: 9, stellarId: 472 })).toBe(before);
    });
});
