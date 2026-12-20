import 'jasmine';
import { armTestHull } from '../../test_support/armed_hull_fixture.js';
import { getDefaultFleetData } from 'novadatainterface/fleet_data';
import { GovtData, getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultRankData, getDefaultRankFlags } from 'novadatainterface/rank_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { WeaponDamage } from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Random } from 'nova_ecs/plugins/random_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { ActiveRanksComponent } from '../ncb/index.js';
import {
    DistressCallEvent, DistressCallEventData, NpcAttackStartEvent,
    NpcAttackStartEventData, NpcComponent, SystemHoldComponent,
} from '../npc/index.js';
import { extractSaveData, restorePlayerState, SaveData } from '../pilot/index.js';
import {
    ControlledByComponent, dayNumber, GameDateComponent, MissionShipComponent,
    PlayerEscortComponent, ReinforcementCallsComponent,
} from '../player/index.js';
import {
    DamagedEvent, ExplodingComponent, FiringGroupComponent, makeShip,
    OutfitsStateComponent, ShieldComponent, ShipDataComponent, SourceComponent,
    TargetComponent,
} from '../ship/index.js';
import { completeEntity } from './entity_data_loader.js';
import { trafficCount } from './npc_spawn_plugin.js';
import {
    inhibitsReinforcements, REINFORCEMENT_ARRIVAL_CENTER,
    REINFORCEMENT_ARRIVAL_DISTANCE, REINFORCEMENT_FRAMES_PER_SECOND, REINFORCEMENT_LINE_PREFIX_INDEX,
    REINFORCEMENT_LINE_SUFFIX_INDEX, REINFORCEMENT_TRADER_CALL_RANGE,
    ReinforcementArrivalEvent, ReinforcementArrivalEventData,
    reinforcementArrivalMessage, reinforcementArrivalState,
    reinforcementAvailable, ReinforcementCallComponent,
    reinforcementCallInRange, reinforcementDelayMs,
    REINFORCEMENT_NPC_CALL_DAY_MS, reinforcementNpcCallAvailable,
    reinforcementNpcOddsCall, reinforcementOddsCall, REINFORCEMENTS_UUID,
} from './reinforcements.js';

/**
 * ============================================================================
 * Reinforcement fleets (reference "R19 reinforcement fleets", waves 19-20)
 * ============================================================================
 *
 * The rig mirrors the reference's: gövt OWNER (MaxOdds 100, MediumName
 * "Kit Reinf") owns the system, whose ReinfFleet is a lead and two guards
 * of OWNER; two Strength-50 traders of OWNER sit by the player. A
 * Strength-100 player's first hit (3000 of a 30000 shield) calls the fleet;
 * a Strength-1 player's does not; an NPC's never does. Wave 20: the delay
 * is ReinfTime / 39 s, the fleet does not come to the player, an
 * anchored victim never calls, and a victim that leaves before
 * the arrival takes the call with it (a GUESS since wave 21). Wave 22: a
 * trader victim (AI 1 / AI 2) calls only when hit from near (600 px, a
 * GUESS between 475 that called and 700 that did not), whatever its speed,
 * and the call sends no distress line. Wave 26: an ARMED AI 3 victim calls
 * from near and far, the fleet comes in around the SYSTEM'S CENTRE, and an
 * NPC of the fleet's side that starts attacking the player calls it with
 * no hit at all (the trigger a GUESS).
 */

const SYSTEM = 'test:system';
const SYSTEM_2 = 'test:system-2';
const FLEET = 'test:reinf-fleet';
const OWNER = 'test:owner';
const ALLY = 'test:ally';
const OTHER = 'test:other';
const RAIDER = 'test:raider';
const QUIET_ALLY = 'test:quiet-ally';

const TRADER_HULL = 'test:trader';
const ANCHORED_HULL = 'test:anchored';
const SLOW_HULL = 'test:slow';
const PLAYER_HULL = 'test:lancer';
const WEAK_HULL = 'test:lancer-weak';
const LEAD_HULL = 'test:lead';
const GUARD_HULL = 'test:guard';
const JAMMER = 'test:jammer';
const AFFILIATED_RANK = 'test:rank-0400';
// Wave 35's NPC-fight rig: a Strength-10 hunter of the fleet's side
// against armed preys of a govt hostile to it.
const HUNTER_HULL = 'test:hunter';
const PREY_6_HULL = 'test:prey-6';
const PREY_5_HULL = 'test:prey-5';

function govt(id: string, classes: number[], more: Partial<GovtData> = {})
    : GovtData {
    return { ...getDefaultGovtData(), ...more, id, classes };
}

const GOVTS: GovtData[] = [
    govt(OWNER, [30], {
        maxOdds: 100, mediumName: 'Kit Reinf', name: 'Kit Reinf Owner',
        crimeTol: 30000,
    }),
    govt(ALLY, [31], { allies: [30] }),
    govt(OTHER, [32]),
    govt(RAIDER, [33], { enemies: [30] }),
    // gövt Flags2 0x0008: its ships send no distress messages.
    govt(QUIET_ALLY, [34], {
        allies: [30],
        flags2: { ...getDefaultGovtData().flags2, noDistressMessages: true },
    }),
];

function hull(id: string, strength: number): ShipData {
    const base = getDefaultShipData();
    return {
        ...base, id, strength,
        physics: {
            ...base.physics, shield: 30000, armor: 30000, shieldRecharge: 0,
        },
    };
}

/** 3,000 shield: the reference's Disable Gun hit (100% -> 90%). */
const HIT: WeaponDamage = {
    shield: 3000, armor: 0, ionization: 0, ionizationColor: 0xffffff,
    passThroughShield: 0, knockback: 0,
};

/** Never thinks until a test says so. */
const ASLEEP = Number.MAX_SAFE_INTEGER;

const JUNE_23 = { day: 23, month: 6, year: 1177 };
const JUNE_24 = { day: 24, month: 6, year: 1177 };
const JUNE_26 = { day: 26, month: 6, year: 1177 };

describe('reinforcement rules', () => {
    it('the delay is ReinfTime / 39 s, MEASURED at four points (reference '
        + 'R19 wave 20), not the Bible\'s 30 a second', () => {
            expect(REINFORCEMENT_FRAMES_PER_SECOND).toBe(39);
            // Measured: 300 -> 7.7 s (mean of seven), 600 -> 15.2 s,
            // 900 -> 23.2-24.8 s (wave 19), 1800 -> 45.7-46.8 s.
            expect(reinforcementDelayMs(300) / 1000).toBeCloseTo(7.69, 2);
            expect(reinforcementDelayMs(600) / 1000).toBeCloseTo(15.38, 2);
            expect(reinforcementDelayMs(900) / 1000).toBeCloseTo(23.08, 2);
            expect(reinforcementDelayMs(1800) / 1000).toBeCloseTo(46.15, 2);
            expect(reinforcementDelayMs(-1)).toBe(0);
        });

    it('no cap: the delay stays linear past 1800', () => {
        expect(reinforcementDelayMs(3900)).toBe(100_000);
        expect(reinforcementDelayMs(7800)).toBe(2 * reinforcementDelayMs(3900));
    });

    it('once a day: ReinfIntrval 0 and 1 both mean the next day', () => {
        const day = dayNumber(JUNE_23);
        for (const interval of [0, 1]) {
            expect(reinforcementAvailable(undefined, day, interval))
                .toBeTrue();
            expect(reinforcementAvailable(day, day, interval)).toBeFalse();
            expect(reinforcementAvailable(day, day + 1, interval))
                .toBeTrue();
        }
    });

    it('ReinfIntrval 2: day d and d + 2, not d + 1 (MEASURED, wave 20)',
        () => {
            const day = dayNumber(JUNE_23);
            expect(reinforcementAvailable(day, day + 1, 2)).toBeFalse();
            expect(reinforcementAvailable(day, day + 2, 2)).toBeTrue();
            // Called again on d + 2: d + 3 refused.
            expect(reinforcementAvailable(day + 2, day + 3, 2)).toBeFalse();
        });

    it('every ReinfIntrval days after the last call (GUESS over 2)', () => {
        const day = dayNumber(JUNE_23);
        expect(reinforcementAvailable(day, day + 2, 3)).toBeFalse();
        expect(reinforcementAvailable(day, day + 3, 3)).toBeTrue();
        // A pilot restored to an earlier date is not held back.
        expect(reinforcementAvailable(day, day - 1, 3)).toBeTrue();
    });

    it('the odds call it when they EXCEED MaxOdds (100 = 1-to-1)', () => {
        // Strength 100 against two 50s, the hit one at 90% shield (93%).
        expect(reinforcementOddsCall(100, 100, 46.5 + 50)).toBeTrue();
        // Exactly even does not exceed.
        expect(reinforcementOddsCall(100, 100, 100)).toBeFalse();
        // Strength 1 against them does not.
        expect(reinforcementOddsCall(100, 1, 96.5)).toBeFalse();
        // MaxOdds 200: only more than twice as strong.
        expect(reinforcementOddsCall(200, 150, 100)).toBeFalse();
        expect(reinforcementOddsCall(200, 201, 100)).toBeTrue();
        // Nobody left standing on the govt's side: any attacker does.
        expect(reinforcementOddsCall(100, 1, 0)).toBeTrue();
        expect(reinforcementOddsCall(100, 0, 0)).toBeFalse();
    });

    it('an NPC-caused call: the attackers over HALF of MaxOdds / 100 times '
        + 'the friends, strict (MEASURED, waves 35-37)', () => {
            // MaxOdds 100: 0.6 calls, exactly 0.5 and 0.4 do not.
            expect(reinforcementNpcOddsCall(100, 6, 10)).toBeTrue();
            expect(reinforcementNpcOddsCall(100, 5, 10)).toBeFalse();
            expect(reinforcementNpcOddsCall(100, 4, 10)).toBeFalse();
            // MaxOdds 200: 1.1 calls, 1.0 and 0.6 do not.
            expect(reinforcementNpcOddsCall(200, 11, 10)).toBeTrue();
            expect(reinforcementNpcOddsCall(200, 10, 10)).toBeFalse();
            expect(reinforcementNpcOddsCall(200, 6, 10)).toBeFalse();
            // Summed (wave 34): three Strength-8 preys on one hunter call,
            // one on three hunters does not.
            expect(reinforcementNpcOddsCall(100, 24, 10)).toBeTrue();
            expect(reinforcementNpcOddsCall(100, 8, 30)).toBeFalse();
            // A player's bar is higher: 0.6 does not call him in.
            expect(reinforcementOddsCall(100, 6, 10)).toBeFalse();
            expect(reinforcementNpcOddsCall(100, 0, 10)).toBeFalse();
            expect(reinforcementNpcOddsCall(100, 1, 0)).toBeTrue();
        });

    it('an NPC-caused call\'s cooldown: ReinfIntrval (at least 1) sim-time '
        + 'days of REINFORCEMENT_NPC_CALL_DAY_MS (ten minutes)', () => {
            const day = REINFORCEMENT_NPC_CALL_DAY_MS;
            expect(day).toBe(600_000);
            expect(reinforcementNpcCallAvailable(undefined, 0, 0)).toBeTrue();
            for (const interval of [0, 1]) {
                expect(reinforcementNpcCallAvailable(5_000,
                    5_000 + day - 1, interval)).toBeFalse();
                expect(reinforcementNpcCallAvailable(5_000, 5_000 + day,
                    interval)).toBeTrue();
            }
            expect(reinforcementNpcCallAvailable(0, 2 * day, 3)).toBeFalse();
            expect(reinforcementNpcCallAvailable(0, 3 * day, 3)).toBeTrue();
        });

    it('oütf ModType 44: a class value inhibits that class\'s govts, -1 '
        + 'every govt', () => {
            const owner = GOVTS[0]!;
            const outfit = (inhibitor: number | null) => ({
                ...getDefaultOutfitData(),
                reinforcementInhibitorClass: inhibitor,
            });
            expect(inhibitsReinforcements(outfit(-1), owner)).toBeTrue();
            expect(inhibitsReinforcements(outfit(30), owner)).toBeTrue();
            expect(inhibitsReinforcements(outfit(31), owner)).toBeFalse();
            expect(inhibitsReinforcements(outfit(null), owner)).toBeFalse();
            expect(inhibitsReinforcements(undefined, owner)).toBeFalse();
        });

    it('a trader calls only from near: 475 px yes, 700 no (MEASURED, wave '
        + '22), 600 the GUESS between; AI 3 and AI 4 from anywhere', () => {
            expect(REINFORCEMENT_TRADER_CALL_RANGE).toBe(600);
            const sq = (d: number) => d * d;
            for (const aiType of [1, 2]) {
                expect(reinforcementCallInRange(aiType, sq(40))).toBeTrue();
                expect(reinforcementCallInRange(aiType, sq(475))).toBeTrue();
                expect(reinforcementCallInRange(aiType, sq(600))).toBeTrue();
                expect(reinforcementCallInRange(aiType, sq(601))).toBeFalse();
                expect(reinforcementCallInRange(aiType, sq(700))).toBeFalse();
                expect(reinforcementCallInRange(aiType, sq(1080)))
                    .toBeFalse();
                // A shooter with no position does not block it.
                expect(reinforcementCallInRange(aiType, undefined))
                    .toBeTrue();
            }
            // Wave 21's AI 4 call came from 1,600+ px.
            expect(reinforcementCallInRange(4, sq(1600))).toBeTrue();
            expect(reinforcementCallInRange(4, undefined)).toBeTrue();
            // Wave 26: an armed AI 3 victim called from 86 px, 89 px and
            // about 1,100 px (wave 24's "never" withdrawn).
            for (const distance of [0, 86, 89, 1125, 1600]) {
                expect(reinforcementCallInRange(3, sq(distance))).toBeTrue();
            }
            expect(reinforcementCallInRange(3, undefined)).toBeTrue();
        });

    it('the line: "Sensors detect <MediumName> reinforcement fleet '
        + 'approaching.", from STR# 2002 306 / 307', () => {
            const misc: string[] = [];
            misc[REINFORCEMENT_LINE_PREFIX_INDEX] = 'Sensors detect';
            misc[REINFORCEMENT_LINE_SUFFIX_INDEX] =
                'reinforcement fleet approaching.';
            expect(reinforcementArrivalMessage(misc, 'Kit Reinf')).toBe(
                'Sensors detect Kit Reinf reinforcement fleet approaching.');
            misc[REINFORCEMENT_LINE_PREFIX_INDEX] = 'Radar shows';
            expect(reinforcementArrivalMessage(misc, 'Kit Reinf')).toBe(
                'Radar shows Kit Reinf reinforcement fleet approaching.');
            // A scenario without the strings: the Bible's wording.
            expect(reinforcementArrivalMessage([], 'Federation')).toBe(
                'Sensors detect Federation reinforcement fleet approaching.');
        });

    it('the fleet comes in around the system\'s centre (MEASURED, wave '
        + '26, medium confidence)', () => {
            expect(REINFORCEMENT_ARRIVAL_CENTER).toEqual({ x: 0, y: 0 });
        });

    it('the fleet comes in 1,800 px out, heading in', () => {
        const state = reinforcementArrivalState({ x: 100, y: -50 }, 200,
            new Random(7));
        const offset = new Vector(state.position.x - 100,
            state.position.y + 50);
        expect(offset.length).toBeCloseTo(REINFORCEMENT_ARRIVAL_DISTANCE, 6);
        expect(state.velocity.length).toBeCloseTo(200, 6);
        // Velocity points back at the centre.
        const inward = offset.scale(-1).normalize();
        expect(state.velocity.normalize().x).toBeCloseTo(inward.x, 6);
        expect(state.velocity.normalize().y).toBeCloseTo(inward.y, 6);
    });

    it('the fleet is not traffic: held \'reinforcement\' ships are left '
        + 'out of the population count', () => {
            expect(trafficCount([
                [{}, undefined, 'a'],
                [{}, { reason: 'reinforcement' }, 'b'],
                [{}, { reason: 'missionGoal' }, 'c'],
                [{}, { reason: 'reinforcement' }, 'd'],
            ], () => undefined)).toBe(2);
        });
});

describe('reinforcement fleets in the sim', () => {
    let gameData: MockGameData;
    let world: World;
    let arrivals: ReinforcementArrivalEventData[];
    let distress: DistressCallEventData[];

    async function build({ delayFrames = 300, regenerationDays = 0 } = {}) {
        gameData = new MockGameData();
        for (const g of GOVTS) {
            gameData.data.Govt.map.set(g.id, g);
        }
        for (const [id, strength] of [[TRADER_HULL, 50], [PLAYER_HULL, 100],
            [WEAK_HULL, 1], [LEAD_HULL, 80], [GUARD_HULL, 40],
            [HUNTER_HULL, 10], [PREY_6_HULL, 6], [PREY_5_HULL, 5]] as const) {
            // Armed (an inert gun): an unarmed warship fights nobody
            // (on_sight.ts).
            gameData.data.Ship.map.set(id,
                armTestHull(gameData, hull(id, strength)));
        }
        const anchored = armTestHull(gameData, hull(ANCHORED_HULL, 50));
        gameData.data.Ship.map.set(ANCHORED_HULL, {
            ...anchored, physics: { ...anchored.physics, speed: 0 },
        });
        // Wave 21's slow S50 (Speed 20), which called from near in wave 22.
        gameData.data.Ship.map.set(SLOW_HULL, {
            ...anchored, id: SLOW_HULL,
            physics: { ...anchored.physics, speed: 20 },
        });
        gameData.data.Fleet.map.set(FLEET, {
            ...getDefaultFleetData(), id: FLEET, name: 'Kit Reinf Fleet',
            leadShip: LEAD_HULL, escorts: [{ id: GUARD_HULL, min: 2, max: 2 }],
            govt: OWNER,
        });
        for (const id of [SYSTEM, SYSTEM_2]) {
            gameData.data.System.map.set(id, {
                ...getDefaultSystemData(), id, govt: OWNER,
                reinforcements: { fleet: FLEET, delayFrames, regenerationDays },
            });
        }
        gameData.data.Outfit.map.set(JAMMER, {
            ...getDefaultOutfitData(), id: JAMMER,
            reinforcementInhibitorClass: -1,
        });
        gameData.data.Rank.map.set(AFFILIATED_RANK, {
            ...getDefaultRankData(), id: AFFILIATED_RANK, affilGovt: OWNER,
            flags: 0x0400,
            rankFlags: {
                ...getDefaultRankFlags(), canRequestBattleAssistance: true,
            },
        });
        world = await makeSystem(SYSTEM, gameData, undefined, { npcs: false });
        arrivals = [];
        world.events.get(ReinforcementArrivalEvent).subscribe(
            ({ data }) => arrivals.push(data));
        distress = [];
        world.events.get(DistressCallEvent).subscribe(
            ({ data }) => distress.push(data));
    }

    function pin(ship: Entity, x: number, y: number) {
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
    }

    async function addShip(uuid: string, hullId: string, x: number, y: number,
        setup: (ship: Entity) => void) {
        const ship = makeShip(gameData.data.Ship.map.get(hullId)!);
        setup(ship);
        await completeEntity(world, ship);
        pin(ship, x, y);
        world.entities.set(uuid, ship);
        return ship;
    }

    const npcShip = (aiType: number, govtId: string) => (ship: Entity) => {
        ship.components.set(NpcComponent,
            { aiType, nextDecision: ASLEEP, departAt: 1e12 });
        ship.components.set(GovtComponent, { id: govtId });
    };

    const pilot = (date = JUNE_23) => (ship: Entity) => {
        ship.components.set(ControlledByComponent, { peerId: 'peer' });
        ship.components.set(GameDateComponent, { ...date });
    };

    /** The reference rig: the player beside two Strength-50 traders of the
     * fleet's govt. */
    async function scene(playerHull = PLAYER_HULL,
        traderGovt = OWNER, more: (ship: Entity) => void = () => { }) {
        await addShip('player', playerHull, 0, 0, ship => {
            pilot()(ship);
            more(ship);
        });
        await addShip('trader1', TRADER_HULL, 0, -150, npcShip(1, traderGovt));
        await addShip('trader2', TRADER_HULL, 300, 0, npcShip(1, traderGovt));
        world.step();
    }

    /** A hit on `victim` through the real DamagedEvent path. */
    function hit(victim: string, firer: string, damage = HIT) {
        const shot = new Entity('shot')
            .addComponent(SourceComponent, firer)
            .addComponent(FiringGroupComponent, { group: firer })
            .addComponent(TargetComponent, { target: victim });
        const shotUuid = `shot ${now()}`;
        world.entities.set(shotUuid, shot);
        world.step();
        world.emit(DamagedEvent, { damage, damager: shotUuid }, [victim]);
        world.step();
        world.entities.delete(shotUuid);
        world.step();
    }

    function now() {
        return world.resources.get(TimeResource)!.time;
    }

    function advance(ms: number) {
        const until = now() + ms;
        while (now() < until) {
            world.step();
        }
    }

    function call() {
        return world.entities.get(REINFORCEMENTS_UUID)!.components
            .get(ReinforcementCallComponent)!;
    }

    function fleetShips() {
        return [...world.entities].filter(([, entity]) =>
            entity.components.get(SystemHoldComponent)?.reason
            === 'reinforcement');
    }

    /** The fleet leaves the scene (as a new visit would find it gone), so
     * the odds are the traders' alone again. */
    function dismissFleet() {
        for (const [uuid] of fleetShips()) {
            world.entities.delete(uuid);
        }
        world.step();
    }

    function calls(uuid = 'player') {
        return world.entities.get(uuid)!.components
            .get(ReinforcementCallsComponent);
    }

    it('the system\'s fleet is staged at genesis, nothing called', async () => {
        await build();
        expect(call()).toEqual({});
    });

    it('a Strength-100 player\'s FIRST hit on a Strength-50 trader calls '
        + 'it (100 against 46.5 + 50)', async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            expect(world.entities.get('trader1')!.components
                .get(ShieldComponent)!.current).toBe(27000);
            expect(call().caller).toBe('player');
            expect(call().arriveAt).toBeDefined();
            expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
        });

    it('at exactly even odds it does not (a hit that takes no shield: '
        + '100 against 100)', async () => {
            await build();
            await scene();
            hit('trader1', 'player', { ...HIT, shield: 0 });
            expect(call()).toEqual({});
        });

    it('a Strength-1 player\'s hit does not call it', async () => {
        await build();
        await scene(WEAK_HULL);
        hit('trader1', 'player');
        expect(call()).toEqual({});
        expect(calls()).toBeUndefined();
    });

    it('an NPC\'s hit calls it with the odds against the side (wave 33): '
        + 'nobody\'s day is stamped, the system\'s is', async () => {
            await build();
            await scene();
            await addShip('raider', PLAYER_HULL, 200, 200, npcShip(3, RAIDER));
            world.step();
            // 100 x 200 > 100 x (50 + 50).
            hit('trader1', 'raider');
            expect(call().caller).toBe('raider');
            expect(call().victim).toBe('trader1');
            expect(call().npcCalledAt).toBe(call().arriveAt!
                - reinforcementDelayMs(300));
            expect(calls()).toBeUndefined();
            advance(11_000);
            expect(fleetShips().length).toBe(3);
        });

    it('a hit on an ALLY\'s ship calls it (MEASURED, wave 20); an '
        + 'unrelated govt\'s does not', async () => {
            await build();
            await scene(PLAYER_HULL, OTHER);
            hit('trader1', 'player');
            expect(call()).toEqual({});
            await addShip('allied', TRADER_HULL, -300, 0, npcShip(1, ALLY));
            world.step();
            hit('allied', 'player');
            expect(call().caller).toBe('player');
        });

    describe('who calls: a trader only from near, and without a distress '
        + 'line (MEASURED, wave 22)', () => {
            /** The player at the origin, one victim `distance` px north. */
            async function lone(aiType: number, distance: number,
                hullId = TRADER_HULL, govtId = OWNER) {
                await addShip('player', PLAYER_HULL, 0, 0, pilot());
                await addShip('victim', hullId, 0, -distance,
                    npcShip(aiType, govtId));
                world.step();
            }

            it('an AI 1 victim hit from 475 px calls; from 700 px it does '
                + 'not, and the day stays unspent', async () => {
                    await build();
                    await lone(1, 700);
                    hit('victim', 'player');
                    hit('victim', 'player');
                    expect(call()).toEqual({});
                    expect(calls()).toBeUndefined();

                    await build();
                    await lone(1, 475);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
                });

            it('the same far victim calls once the player closes in',
                async () => {
                    await build();
                    await lone(1, 1080);
                    hit('victim', 'player');
                    expect(call()).toEqual({});
                    pin(world.entities.get('player')!, 0, -930);
                    world.step();
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');
                });

            it('an AI 2 victim from near calls, from far does not',
                async () => {
                    await build();
                    await lone(2, 140);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');

                    await build();
                    await lone(2, 815);
                    hit('victim', 'player');
                    expect(call()).toEqual({});
                });

            it('a SLOW AI 1 hull (Speed 20) calls from near: speed plays '
                + 'no part', async () => {
                    await build();
                    await lone(1, 150, SLOW_HULL);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');
                });

            it('an AI 4 victim calls from far (wave 21: from 1,600+ px)',
                async () => {
                    await build();
                    await lone(4, 1600);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');
                });

            it('an AI 3 victim calls, near and far (MEASURED, wave 26: '
                + 'an armed AI 3 from 86 px, 89 px and about 1,100 px)',
                async () => {
                    for (const distance of [86, 1125]) {
                        await build();
                        await lone(3, distance);
                        hit('victim', 'player');
                        expect(call().victim).withContext(`${distance} px`)
                            .toBe('victim');
                        expect(calls()?.get(SYSTEM))
                            .withContext(`${distance} px`)
                            .toBe(dayNumber(JUNE_23));
                        advance(reinforcementDelayMs(300) + 200);
                        expect(fleetShips().length)
                            .withContext(`${distance} px`).toBe(3);
                    }
                });

            it('an AI 3 victim that leaves at once takes its call along '
                + '(waves 22 and 24: three unarmed ones gone within 2-10 s, '
                + 'no fleet; GUESS: the cancel)', async () => {
                    await build();
                    await lone(3, 70);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');
                    advance(2_000);
                    world.entities.delete('victim');
                    advance(reinforcementDelayMs(300));
                    expect(fleetShips().length).toBe(0);
                    expect(arrivals).toEqual([]);
                    expect(call()).toEqual({});
                });

            it('the call sends no distress line, AI 1, 2, 3 and 4',
                async () => {
                for (const aiType of [1, 2, 3, 4]) {
                    await build();
                    await lone(aiType, 150);
                    hit('victim', 'player');
                    expect(call().victim).withContext(`AI ${aiType}`)
                        .toBe('victim');
                    expect(distress).withContext(`AI ${aiType}`).toEqual([]);
                }
            });

            it('a Flags2-0x0008 govt\'s victim still calls (finding 5), as '
                + 'does a mission ship', async () => {
                    await build();
                    await lone(1, 150, TRADER_HULL, QUIET_ALLY);
                    hit('victim', 'player');
                    expect(call().victim).toBe('victim');

                    await build();
                    await addShip('player', PLAYER_HULL, 0, 0, pilot());
                    await addShip('special', TRADER_HULL, 0, -150, ship => {
                        npcShip(1, OWNER)(ship);
                        // Untethered, so the finished-mission sweep (the
                        // pilot holds no such mission) leaves it be.
                        ship.components.set(MissionShipComponent, {
                            mission: 'test:mission', owner: 'player',
                            untethered: true,
                        });
                    });
                    world.step();
                    hit('special', 'player');
                    expect(call().victim).toBe('special');
                    expect(distress).toEqual([]);
                });
        });

    describe('an NPC of the fleet\'s side that STARTS attacking a player '
        + 'calls it with no hit (MEASURED, wave 26; the trigger a GUESS)',
        () => {
            let starts: NpcAttackStartEventData[];

            /** The player at the origin, an NPC `guard` `distance` px
             * north. */
            async function attackerScene({ aiType = 4, govtId = OWNER,
                distance = 150, playerHull = PLAYER_HULL,
                more = (_ship: Entity) => { } } = {}) {
                await addShip('player', playerHull, 0, 0, ship => {
                    pilot()(ship);
                    more(ship);
                });
                await addShip('guard', TRADER_HULL, 0, -distance,
                    npcShip(aiType, govtId));
                world.step();
                starts = [];
                world.events.get(NpcAttackStartEvent).subscribe(
                    ({ data }) => starts.push(data));
            }

            /** `attacker` starts attacking `target`, as NpcDecisionSystem
             * announces it. */
            function attack(attacker: string, target: string) {
                world.emit(NpcAttackStartEvent, { attacker, target },
                    [attacker]);
                world.step();
            }

            it('through the real brain: a guard that always attacks the '
                + 'player (mïsn ShipBehav 0) calls at its first think; '
                + 'thinking again emits nothing more; the fleet arrives '
                + 'around the centre and goes for him', async () => {
                    await build();
                    await attackerScene();
                    // ShipBehav 0 as mission_ship_spawn.ts sets it: already
                    // aggressed, targeting the player, and awake.
                    const guard = world.entities.get('guard')!;
                    const npc = guard.components.get(NpcComponent)!;
                    npc.aggressor = 'player';
                    npc.nextDecision = 0;
                    guard.components.set(TargetComponent,
                        { target: 'player' });
                    world.step();
                    expect(starts).toEqual(
                        [{ attacker: 'guard', target: 'player' }]);
                    expect(npc.mode).toBe('attack');
                    expect(call().caller).toBe('player');
                    expect(call().victim).toBe('guard');
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
                    // Nobody fired a shot.
                    expect(world.entities.get('player')!.components
                        .get(ShieldComponent)!.current).toBe(30000);
                    advance(reinforcementDelayMs(300) + 200);
                    // Several more thinks on the same target: one start.
                    expect(starts.length).toBe(1);
                    const fleet = fleetShips();
                    expect(fleet.length).toBe(3);
                    expect(arrivals).toEqual(
                        [{ govt: OWNER, name: 'Kit Reinf' }]);
                    for (const [, ship] of fleet) {
                        const position = ship.components
                            .get(MovementStateComponent)!.position;
                        expect(position.length).toBeGreaterThan(1_500);
                        expect(position.length).toBeLessThan(2_100);
                        expect(ship.components.get(NpcComponent)!.aggressor)
                            .toBe('player');
                    }
                });

            it('the odds still decide: a Strength-1 player attacked calls '
                + 'nothing and keeps his day', async () => {
                    await build();
                    await attackerScene({ playerHull: WEAK_HULL });
                    attack('guard', 'player');
                    expect(call()).toEqual({});
                    expect(calls()).toBeUndefined();
                });

            it('once a day: an attack after the day\'s call calls nothing; '
                + 'the next day it does', async () => {
                    await build();
                    await attackerScene();
                    attack('guard', 'player');
                    advance(reinforcementDelayMs(300) + 200);
                    expect(fleetShips().length).toBe(3);
                    dismissFleet();
                    attack('guard', 'player');
                    expect(call()).toEqual({});
                    world.entities.get('player')!.components
                        .set(GameDateComponent, { ...JUNE_24 });
                    attack('guard', 'player');
                    expect(call().caller).toBe('player');
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_24));
                });

            it('a pending call is left alone', async () => {
                await build();
                await scene();
                await addShip('guard', TRADER_HULL, 0, -300,
                    npcShip(4, OWNER));
                world.step();
                hit('trader1', 'player');
                const pending = { ...call() };
                attack('guard', 'player');
                expect(call()).toEqual(pending);
            });

            it('an attacker off the fleet\'s side calls nothing; an ally\'s '
                + 'does (as an ally\'s ship hit does)', async () => {
                    for (const govtId of [RAIDER, OTHER]) {
                        await build();
                        await attackerScene({ govtId });
                        attack('guard', 'player');
                        expect(call()).withContext(govtId).toEqual({});
                    }
                    await build();
                    await attackerScene({ govtId: ALLY });
                    attack('guard', 'player');
                    expect(call().victim).toBe('guard');
                });

            it('an attack on another NPC calls nothing', async () => {
                await build();
                await attackerScene();
                await addShip('raider', TRADER_HULL, 200, 0,
                    npcShip(3, RAIDER));
                world.step();
                attack('guard', 'raider');
                expect(call()).toEqual({});
            });

            it('an attack on the player\'s escort calls it for the player '
                + '(GUESS, as an escort\'s hit)', async () => {
                    await build();
                    await attackerScene({ playerHull: WEAK_HULL });
                    await addShip('escort', PLAYER_HULL, 50, 0, ship => {
                        ship.components.set(PlayerEscortComponent, {
                            player: 'player', parent: 'player',
                            deal: { kind: 'none' },
                        });
                    });
                    world.step();
                    attack('guard', 'escort');
                    expect(call().caller).toBe('player');
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
                });

            it('a trader attacker keeps the trader range (GUESS): from 150 '
                + 'px yes, from 700 px no', async () => {
                    await build();
                    await attackerScene({ aiType: 2, distance: 700 });
                    attack('guard', 'player');
                    expect(call()).toEqual({});
                    await build();
                    await attackerScene({ aiType: 2, distance: 150 });
                    attack('guard', 'player');
                    expect(call().victim).toBe('guard');
                });

            it('a warship (AI 3) attacker calls from far', async () => {
                await build();
                await attackerScene({ aiType: 3, distance: 1_600 });
                attack('guard', 'player');
                expect(call().victim).toBe('guard');
            });

            it('the inhibitor stops it', async () => {
                await build();
                await attackerScene({
                    more: ship => ship.components.set(OutfitsStateComponent,
                        new Map([[JAMMER, { count: 1 }]])),
                });
                attack('guard', 'player');
                expect(call()).toEqual({});
            });

            it('an attacker that leaves before the arrival takes the call '
                + 'with it (GUESS, as a victim)', async () => {
                    await build();
                    await attackerScene();
                    attack('guard', 'player');
                    expect(call().victim).toBe('guard');
                    world.entities.delete('guard');
                    advance(reinforcementDelayMs(300) + 200);
                    expect(fleetShips().length).toBe(0);
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
                });
        });

    it('arrives ReinfTime / 39 s later: the whole flët, 1,800 px from the '
        + 'system\'s centre, held, and the line names the MediumName',
        async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            const delay = reinforcementDelayMs(300);
            const calledAt = call().arriveAt! - delay;
            expect(call().victim).toBe('trader1');
            advance(calledAt + delay - 100 - now());
            expect(fleetShips().length).toBe(0);
            expect(arrivals).toEqual([]);
            advance(calledAt + delay + 100 - now());
            const fleet = fleetShips();
            expect(fleet.length).toBe(3);
            expect(arrivals).toEqual([{ govt: OWNER, name: 'Kit Reinf' }]);
            expect(call()).toEqual({});
            for (const [, ship] of fleet) {
                expect(ship.components.get(GovtComponent)?.id).toBe(OWNER);
                const position = ship.components
                    .get(MovementStateComponent)!.position;
                const distance = position.length;
                expect(distance).toBeGreaterThan(1_500);
                expect(distance).toBeLessThan(2_100);
            }
        });

    it('the fleet comes in around the SYSTEM\'S CENTRE, heading for it, '
        + 'not around the victim or the player (MEASURED, wave 26: a victim '
        + 'and player 3,000 px out, the fleet 1,650-2,600+ px from them)',
        async () => {
            await build();
            await scene();
            // The victim far from the system's centre, the player beside it
            // (a trader calls only when hit from near, wave 22): wave 26's
            // port 3,000 px east of the centre.
            pin(world.entities.get('trader1')!, 3_000, 0);
            pin(world.entities.get('trader2')!, 3_100, 100);
            pin(world.entities.get('player')!, 3_000, 150);
            world.step();
            hit('trader1', 'player');
            expect(call().victim).toBe('trader1');
            // Step to the arrival tick.
            while (fleetShips().length === 0 && now() < 60_000) {
                world.step();
            }
            const fleet = fleetShips();
            expect(fleet.length).toBe(3);
            const lead = fleet.find(([, ship]) => ship.components
                .get(ShipDataComponent)?.id === LEAD_HULL)![1].components
                .get(MovementStateComponent)!;
            const fromCenter = new Vector(lead.position.x, lead.position.y);
            expect(fromCenter.length).toBeGreaterThan(1_700);
            expect(fromCenter.length).toBeLessThan(1_850);
            // Heading for the centre, not for the victim or the player.
            const inward = fromCenter.scale(-1).normalize();
            const heading = lead.velocity.normalize();
            expect(heading.x).toBeCloseTo(inward.x, 3);
            expect(heading.y).toBeCloseTo(inward.y, 3);
            // So at least 1,200 px from the victim on any bearing (it is
            // 3,000 px from the centre, the fleet 1,800 px; the escorts'
            // formation spread aside).
            const victim = new Vector(3_000, 0);
            for (const [, ship] of fleet) {
                const position = ship.components
                    .get(MovementStateComponent)!.position;
                expect(position.subtract(victim).length)
                    .toBeGreaterThan(1_100);
            }
        });

    it('ReinfTime 900 waits 23.1 s and 1800 waits 46.2 s: no cap',
        async () => {
            for (const [frames, seconds] of [[900, 23.08], [1800, 46.15]]) {
                await build({ delayFrames: frames });
                await scene();
                hit('trader1', 'player');
                const calledAt = now();
                advance(calledAt + (seconds - 0.3) * 1000 - now());
                expect(fleetShips().length).toBe(0);
                advance(calledAt + (seconds + 0.3) * 1000 - now());
                expect(fleetShips().length).toBe(3);
            }
        });

    it('an ANCHORED victim (hull Speed 0) never calls it (MEASURED, wave '
        + '20: its AI does not run)', async () => {
            await build();
            await addShip('player', PLAYER_HULL, 0, 0, pilot());
            await addShip('anchored', ANCHORED_HULL, 0, -150,
                npcShip(1, OWNER));
            world.step();
            // 100 against one anchored 50 alone: the odds favour him.
            hit('anchored', 'player');
            hit('anchored', 'player');
            expect(call()).toEqual({});
            expect(calls()).toBeUndefined();
            advance(30_000);
            expect(fleetShips().length).toBe(0);
        });

    it('a victim that left the system before the arrival takes the call '
        + 'with it (GUESS: no supporting run since wave 21); the caller\'s '
        + 'day stays spent',
        async () => {
            await build({ delayFrames: 600 });
            await scene();
            hit('trader1', 'player');
            expect(call().victim).toBe('trader1');
            // It jumps out 10.4 s after the hit (the reference's AI 1).
            advance(10_400);
            world.entities.delete('trader1');
            advance(10_000);
            expect(fleetShips().length).toBe(0);
            expect(arrivals).toEqual([]);
            expect(call()).toEqual({});
            expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
            // The day is spent: another hit calls nothing today.
            hit('trader2', 'player');
            expect(call()).toEqual({});
        });

    it('a victim that is destroyed (dying or gone) before the arrival '
        + 'cancels it too (GUESS)', async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            world.entities.get('trader1')!.components
                .set(ExplodingComponent, now() + 60_000);
            advance(reinforcementDelayMs(300) + 200);
            expect(fleetShips().length).toBe(0);
            expect(arrivals).toEqual([]);
            expect(call()).toEqual({});
        });

    it('a victim still in the system at the arrival gets its fleet, '
        + 'wherever it went', async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            pin(world.entities.get('trader1')!, 2_500, 0);
            advance(reinforcementDelayMs(300) + 200);
            expect(fleetShips().length).toBe(3);
        });

    it('the fleet attacks a caller still fighting the govt\'s side '
        + '(MEASURED, wave 20)', async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            advance(11_000);
            for (const [, ship] of fleetShips()) {
                expect(ship.components.get(NpcComponent)!.aggressor)
                    .toBe('player');
            }
        });

    it('and leaves him to its govt\'s politics once nobody is fighting him '
        + '(OPEN: wave 19\'s neutral fleet)', async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            // The victim has calmed down (no NPC of the side holds him).
            for (const id of ['trader1', 'trader2']) {
                const npc = world.entities.get(id)!.components
                    .get(NpcComponent)!;
                delete npc.aggressor;
                delete npc.aggressorSince;
            }
            advance(11_000);
            expect(fleetShips().length).toBe(3);
            for (const [, ship] of fleetShips()) {
                expect(ship.components.get(NpcComponent)!.aggressor)
                    .toBeUndefined();
            }
        });

    it('once a day: no second call the same day, one the next day',
        async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            advance(11_000);
            expect(fleetShips().length).toBe(3);
            dismissFleet();
            // The odds still favour him (100 against 43 + 46.5), but the
            // fleet was called today.
            hit('trader2', 'player');
            expect(call()).toEqual({});
            // The next day (a landing and take-off advance the date).
            world.entities.get('player')!.components
                .set(GameDateComponent, { ...JUNE_24 });
            hit('trader2', 'player');
            expect(call().caller).toBe('player');
            expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_24));
        });

    it('ReinfIntrval 3: not two days later, three days later', async () => {
        await build({ regenerationDays: 3 });
        await scene();
        hit('trader1', 'player');
        advance(11_000);
        dismissFleet();
        world.entities.get('player')!.components
            .set(GameDateComponent, { ...JUNE_24 });
        hit('trader2', 'player');
        expect(call()).toEqual({});
        world.entities.get('player')!.components
            .set(GameDateComponent, { ...JUNE_26 });
        hit('trader2', 'player');
        expect(call().caller).toBe('player');
    });

    it('a call stamps only the caller: the other pilot calls his own on '
        + 'his own day (Matthew\'s ruling)', async () => {
            await build();
            await scene();
            // The other pilot's date is the SAME day: the cooldown is
            // private to each player all the same.
            await addShip('wingman', PLAYER_HULL, 0, 400, pilot(JUNE_23));
            world.step();
            // Two Strength-100 pilots: the hitter alone is the enemy side.
            hit('trader1', 'player');
            expect(call().caller).toBe('player');
            expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
            expect(calls('wingman')).toBeUndefined();
            advance(11_000);
            dismissFleet();
            // The caller cannot call a second one that day...
            hit('trader2', 'player');
            expect(call()).toEqual({});
            // ...but the other pilot can, and only he is stamped for it.
            hit('trader2', 'wingman');
            expect(call().caller).toBe('wingman');
            expect(calls('wingman')?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
            advance(11_000);
            expect(fleetShips().length).toBe(3);
            expect(arrivals.length).toBe(2);
        });

    it('while one pilot\'s fleet is pending, another\'s hit calls nothing '
        + 'and stamps nobody (CHOICE)', async () => {
            await build();
            await scene();
            await addShip('wingman', PLAYER_HULL, 0, 400, pilot(JUNE_26));
            world.step();
            hit('trader1', 'player');
            const pending = { ...call() };
            hit('trader2', 'wingman');
            expect(call()).toEqual(pending);
            expect(calls('wingman')).toBeUndefined();
            advance(11_000);
            expect(fleetShips().length).toBe(3);
            expect(arrivals.length).toBe(1);
        });

    it('once it is present, its ships are the govt\'s friends: another '
        + 'pilot\'s hit is outnumbered (CHOICE)', async () => {
            await build();
            await scene();
            await addShip('wingman', PLAYER_HULL, 0, 400, pilot(JUNE_26));
            world.step();
            hit('trader1', 'player');
            advance(11_000);
            expect(fleetShips().length).toBe(3);
            // 100 against two traders and a lead and two guards.
            hit('trader2', 'wingman');
            expect(call()).toEqual({});
            expect(calls('wingman')).toBeUndefined();
        });

    it('an escort\'s hit stamps the pilot it escorts (GUESS: it counts as '
        + 'his)', async () => {
            await build();
            await scene(WEAK_HULL);
            await addShip('wingman', PLAYER_HULL, 0, 400, pilot(JUNE_26));
            await addShip('escort', PLAYER_HULL, 50, 0, ship => {
                ship.components.set(PlayerEscortComponent, {
                    player: 'player', parent: 'player', deal: { kind: 'none' },
                });
            });
            world.step();
            // A Strength-1 pilot with a Strength-100 escort: 101 against
            // 46.5 + 50.
            hit('trader1', 'escort');
            expect(call().caller).toBe('player');
            expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
            expect(calls('wingman')).toBeUndefined();
            expect(world.entities.get('escort')!.components
                .has(ReinforcementCallsComponent)).toBeFalse();
        });

    it('the fleet does not fill the traffic\'s slots and never leaves',
        async () => {
            await build();
            await scene();
            hit('trader1', 'player');
            advance(11_000);
            for (const [, ship] of fleetShips()) {
                expect(ship.components.get(SystemHoldComponent))
                    .toEqual({ reason: 'reinforcement' });
            }
        });

    it('a pilot carrying a ModType 44 inhibitor never calls it (MEASURED, '
        + 'wave 20)',
        async () => {
            await build();
            await scene(PLAYER_HULL, OWNER, ship => ship.components.set(
                OutfitsStateComponent, new Map([[JAMMER, { count: 1 }]])));
            hit('trader1', 'player');
            expect(call()).toEqual({});
        });

    it('a ränk 0x0400 pilot under an NPC\'s attack gets no fleet: nobody '
        + 'calls it on his behalf (reference R19)', async () => {
            await build();
            await scene();
            world.entities.get('player')!.components.set(ActiveRanksComponent,
                new Set([AFFILIATED_RANK]));
            // A Strength-1 raider: its own hits on the govt's ships stay
            // under an NPC-caused call's odds (1 x 200 against 100 x 100),
            // as wave 19's Kit Raider's did (wave 33, finding 5).
            await addShip('raider', WEAK_HULL, 200, 200, npcShip(3, RAIDER));
            world.step();
            hit('player', 'raider');
            hit('player', 'raider');
            // The raider wears down a ship of the affiliated govt too.
            hit('trader1', 'raider');
            hit('trader1', 'raider');
            expect(call()).toEqual({});
            advance(30_000);
            expect(fleetShips().length).toBe(0);
            expect(arrivals).toEqual([]);
        });

    it('the cooldown is saved with the pilot', async () => {
        await build();
        await scene();
        hit('trader1', 'player');
        const player = world.entities.get('player')!;
        const save = extractSaveData(player, SYSTEM)!;
        expect(save.reinforcementCalls)
            .toEqual([[SYSTEM, dayNumber(JUNE_23)]]);
        const restored = new Entity('restored');
        restorePlayerState(restored, save as SaveData);
        expect(restored.components.get(ReinforcementCallsComponent))
            .toEqual(new Map([[SYSTEM, dayNumber(JUNE_23)]]));
        // A pilot with no calls writes nothing and restores none.
        player.components.delete(ReinforcementCallsComponent);
        const clean = extractSaveData(player, SYSTEM)!;
        expect(clean.reinforcementCalls).toBeUndefined();
        restorePlayerState(restored, clean);
        expect(restored.components.has(ReinforcementCallsComponent))
            .toBeFalse();
    });

    describe('an NPC-caused call: an NPC of the fleet\'s side attacked by '
        + 'NPCs with the odds against it, no player in the fight (MEASURED, '
        + 'waves 33-37; Forgejo #382)', () => {
            /** `attacker` starts attacking `target`, as NpcDecisionSystem
             * announces it. */
            function attack(attacker: string, target: string) {
                world.emit(NpcAttackStartEvent, { attacker, target },
                    [attacker]);
                world.step();
            }

            /** Wave 35's pair: a Strength-10 hunter of the fleet's govt at
             * the centre, a prey of a govt hostile to it 100 px east. */
            async function hunt(preyHull = PREY_6_HULL) {
                await addShip('hunter', HUNTER_HULL, 0, 0, npcShip(3, OWNER));
                await addShip('prey', preyHull, 100, 0, npcShip(3, RAIDER));
                world.step();
            }

            it('a hit at 0.6 calls it once: the attacker is the caller, the '
                + 'system is stamped, the fleet comes in and fights the '
                + 'attacker', async () => {
                    await build();
                    await hunt();
                    hit('hunter', 'prey');
                    expect(call().caller).toBe('prey');
                    expect(call().victim).toBe('hunter');
                    const calledAt = call().npcCalledAt!;
                    expect(call().arriveAt)
                        .toBe(calledAt + reinforcementDelayMs(300));
                    advance(reinforcementDelayMs(300) + 200);
                    expect(arrivals).toEqual(
                        [{ govt: OWNER, name: 'Kit Reinf' }]);
                    const fleet = fleetShips();
                    expect(fleet.length).toBe(3);
                    for (const [, ship] of fleet) {
                        expect(ship.components.get(NpcComponent)!.aggressor)
                            .toBe('prey');
                    }
                    // The arrival keeps the system's stamp.
                    expect(call()).toEqual({ npcCalledAt: calledAt });
                });

            it('exactly half (0.5) does not; a second attacker of the same '
                + 'govt is summed and does (wave 34)', async () => {
                    await build();
                    await hunt(PREY_5_HULL);
                    hit('hunter', 'prey');
                    expect(call()).toEqual({});
                    await addShip('prey2', PREY_5_HULL, 100, 100,
                        npcShip(3, RAIDER));
                    world.step();
                    hit('hunter', 'prey');
                    expect(call().caller).toBe('prey');
                });

            it('the friends are summed at PLAIN Strength: two hunters at 0% '
                + 'shield against one Strength-6 prey do not call (wave 35)',
                async () => {
                    await build();
                    await hunt();
                    await addShip('hunter2', HUNTER_HULL, 0, 100,
                        npcShip(3, OWNER));
                    world.step();
                    for (const id of ['hunter', 'hunter2']) {
                        const shield = world.entities.get(id)!.components
                            .get(ShieldComponent)!;
                        shield.current = 0;
                    }
                    // 6 x 200 against 100 x 20 (shield-weighted: 6 vs 6).
                    hit('hunter', 'prey', { ...HIT, shield: 0 });
                    expect(call()).toEqual({});
                });

            it('the one ATTACKED calls; the fleet\'s side attacking calls '
                + 'nothing (wave 33)', async () => {
                    await build();
                    await hunt();
                    attack('hunter', 'prey');
                    expect(call()).toEqual({});
                    attack('prey', 'hunter');
                    expect(call().caller).toBe('prey');
                    expect(call().victim).toBe('hunter');
                    expect(call().npcCalledAt).toBeDefined();
                });

            it('the attackers are summed by GOVT: an idle unarmed trader of '
                + 'the attacker\'s govt, far off and never fighting, turns '
                + 'exactly half into a call (MEASURED, wave 37 backlog '
                + 'follow-up)', async () => {
                    await build();
                    await hunt(PREY_5_HULL);
                    hit('hunter', 'prey');
                    expect(call()).toEqual({});
                    await addShip('idler', TRADER_HULL, 3_000, 0,
                        npcShip(1, RAIDER));
                    world.step();
                    hit('hunter', 'prey');
                    expect(call().caller).toBe('prey');
                    expect(call().victim).toBe('hunter');
                });

            it('a TRADER victim calls with no player anywhere near; its range '
                + 'is the attacker\'s (MEASURED, wave 37 backlog follow-up)',
                async () => {
                    // The player 6,000 px from the fight (the far run: every
                    // call with no ship on his radar).
                    await build();
                    await addShip('player', PLAYER_HULL, 6_000, 0, pilot());
                    await addShip('trader', HUNTER_HULL, 0, 0,
                        npcShip(1, OWNER));
                    await addShip('prey', PREY_6_HULL, 100, 0,
                        npcShip(3, RAIDER));
                    world.step();
                    hit('trader', 'prey');
                    expect(call().caller).toBe('prey');
                    expect(call().victim).toBe('trader');
                    // A hit from 800 px calls nothing, the player beside
                    // the trader or not (trader run: 700-1,050 px, none).
                    await build();
                    await addShip('player', PLAYER_HULL, 50, 0, pilot());
                    await addShip('trader', HUNTER_HULL, 0, 0,
                        npcShip(1, OWNER));
                    await addShip('prey', PREY_6_HULL, 800, 0,
                        npcShip(3, RAIDER));
                    world.step();
                    hit('trader', 'prey');
                    expect(call()).toEqual({});
                });

            it('a hit by a ship of the fleet\'s own side calls nothing',
                async () => {
                    await build();
                    await hunt();
                    await addShip('friend', PLAYER_HULL, 0, 100,
                        npcShip(3, ALLY));
                    world.step();
                    hit('hunter', 'friend');
                    expect(call()).toEqual({});
                });

            it('the cooldown: a second fight in the system within the '
                + 'sim-time day calls nothing, one after it does',
                async () => {
                    await build();
                    await hunt();
                    hit('hunter', 'prey');
                    const calledAt = call().npcCalledAt!;
                    advance(reinforcementDelayMs(300) + 200);
                    expect(fleetShips().length).toBe(3);
                    dismissFleet();
                    // The first prey gone, a second fight: no call.
                    world.entities.delete('prey');
                    await addShip('prey2', PREY_6_HULL, -100, 0,
                        npcShip(3, RAIDER));
                    world.step();
                    hit('hunter', 'prey2');
                    expect(call()).toEqual({ npcCalledAt: calledAt });
                    // Just before the day is out: still none.
                    advance(calledAt + REINFORCEMENT_NPC_CALL_DAY_MS - now()
                        - 100);
                    hit('hunter', 'prey2');
                    expect(call().arriveAt).toBeUndefined();
                    // After it: the system calls again.
                    advance(200);
                    hit('hunter', 'prey2');
                    expect(call().caller).toBe('prey2');
                    expect(call().npcCalledAt).toBeGreaterThanOrEqual(
                        calledAt + REINFORCEMENT_NPC_CALL_DAY_MS);
                    advance(reinforcementDelayMs(300) + 200);
                    expect(arrivals.length).toBe(2);
                });

            it('ReinfIntrval 2: two sim-time days', async () => {
                await build({ regenerationDays: 2 });
                await hunt();
                hit('hunter', 'prey');
                const calledAt = call().npcCalledAt!;
                advance(reinforcementDelayMs(300) + 200);
                dismissFleet();
                const day = REINFORCEMENT_NPC_CALL_DAY_MS;
                // Rewind the system's stamp instead of flying 20 minutes
                // (a hit takes a few steps: a second's margin).
                call().npcCalledAt = now() - 2 * day + 1_000;
                hit('hunter', 'prey');
                expect(call().arriveAt).toBeUndefined();
                call().npcCalledAt = now() - 2 * day;
                hit('hunter', 'prey');
                expect(call().caller).toBe('prey');
                expect(call().npcCalledAt).toBeGreaterThan(calledAt);
            });

            /** Wave 33's Strength-100 raider by the scene's two
             * Strength-50 traders: 100 x 200 against 100 x 100. */
            async function raid() {
                await addShip('raider', PLAYER_HULL, 200, 200,
                    npcShip(3, RAIDER));
                world.step();
            }

            it('player-caused calls are unaffected: the system\'s NPC stamp '
                + 'does not hold a player back, and his call stamps him, not '
                + 'the system', async () => {
                    await build();
                    await scene();
                    await raid();
                    hit('trader1', 'raider');
                    const calledAt = call().npcCalledAt!;
                    expect(calls()).toBeUndefined();
                    advance(reinforcementDelayMs(300) + 200);
                    dismissFleet();
                    // 100 against 46.5 + 46.5 (the raider off the side).
                    hit('trader2', 'player');
                    expect(call().caller).toBe('player');
                    expect(call().npcCalledAt).toBe(calledAt);
                    expect(calls()?.get(SYSTEM)).toBe(dayNumber(JUNE_23));
                });

            it('a player-caused call does not spend the system\'s NPC call',
                async () => {
                    await build();
                    await scene();
                    await raid();
                    hit('trader1', 'player');
                    expect(call().caller).toBe('player');
                    expect(call().npcCalledAt).toBeUndefined();
                    advance(reinforcementDelayMs(300) + 200);
                    dismissFleet();
                    hit('trader2', 'raider');
                    expect(call().caller).toBe('raider');
                });

            it('a pending call of either kind holds back the other',
                async () => {
                    await build();
                    await scene();
                    await raid();
                    hit('trader1', 'raider');
                    const pending = { ...call() };
                    hit('trader2', 'player');
                    expect(call()).toEqual(pending);
                    expect(calls()).toBeUndefined();
                });

            it('the inhibitor stops it (any player in the system)',
                async () => {
                    await build();
                    await scene(PLAYER_HULL, OWNER, ship => ship.components
                        .set(OutfitsStateComponent,
                            new Map([[JAMMER, { count: 1 }]])));
                    await raid();
                    hit('trader1', 'raider');
                    expect(call()).toEqual({});
                });

            it('a different system is independent: its own cooldown',
                async () => {
                    await build();
                    const first = world;
                    await hunt();
                    hit('hunter', 'prey');
                    expect(call().npcCalledAt).toBeDefined();
                    world = await makeSystem(SYSTEM_2, gameData, undefined,
                        { npcs: false });
                    await hunt();
                    hit('hunter', 'prey');
                    expect(call().caller).toBe('prey');
                    world = first;
                    expect(call().arriveAt).toBeDefined();
                });
        });
});
