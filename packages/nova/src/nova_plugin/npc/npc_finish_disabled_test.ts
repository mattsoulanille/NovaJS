import 'jasmine';
import { armTestHull } from '../../test_support/armed_hull_fixture.js';
import { getDefaultGovtData, GovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { GovtComponent, Stat } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { ArmorComponent, DisabledComponent, makeShip, TargetComponent }
    from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { huntsDisabledShips } from './npc_decision.js';
import { NpcComponent } from './npc_component.js';
import { MissionShipComponent } from '../player/index.js';
import { BoardedComponent } from '../ship/index.js';

/**
 * An armed warship or interceptor still HUNTS its disabled enemies:
 * reference "Disabled targets: jammers, finishing, boarding (distarget)".
 * On the original armed AI 3 / AI 4 ships of the stock Pirate govt
 * (xenophobic, 0x1000) and of the Federation went on strafing an unarmed
 * AI 1 trader for 11-18 s after it read "Disabled" and destroyed it while a
 * live enemy sat 450-600 px away, and flew to and destroyed a trader that
 * started out disabled, nearer than the live enemy, before turning to the
 * live one. A 0x1000 govt still boards a disabled PLAYER instead (wave 38).
 */

const HUNTER_HULL = 'test:hunter';
const TRADER_HULL = 'test:trader';
const TANK_HULL = 'test:tank';
const HUNTER_GOVT = 'test:hunters';
const VICTIM_GOVT = 'test:victims';
const NEUTRAL_GOVT = 'test:neutrals';
const ALLY_GOVT = 'test:friends';

function govt(id: string, overrides: Partial<GovtData>): GovtData {
    return { ...getDefaultGovtData(), id, maxOdds: 1000, ...overrides };
}

async function finishWorld(options: { plunders?: boolean,
    player?: boolean, hunterAi?: number, unarmed?: boolean,
    /** How the hunter's govt regards V1's (default: an enemy). */
    victim?: 'enemy' | 'neutral' | 'ally',
    /** Make V1 a live mission's special ship. */
    missionShip?: boolean,
    /** No live enemy V2: V1 is all there is. */
    lone?: boolean,
    /** V1's AI type (default 1, a trader). */
    victimAi?: number } = {}) {
    const gameData = new MockGameData();
    const base = getDefaultShipData();
    const hull = (id: string, over: Partial<ShipData>): ShipData =>
        ({ ...base, id, ...over });
    const hunterHull = hull(HUNTER_HULL, { strength: 100 });
    gameData.data.Ship.map.set(HUNTER_HULL, options.unarmed ? hunterHull
        : armTestHull(gameData, hunterHull));
    gameData.data.Ship.map.set(TRADER_HULL, hull(TRADER_HULL,
        { strength: 1 }));
    gameData.data.Ship.map.set(TANK_HULL, hull(TANK_HULL, {
        strength: 1, physics: { ...base.physics, shield: 1e7, armor: 1e7 },
    }));
    gameData.data.Govt.map.set(HUNTER_GOVT, govt(HUNTER_GOVT, {
        classes: [5], enemies: [1], allies: [3],
        flags: { ...getDefaultGovtData().flags,
            plundersBeforeDestroying: options.plunders ?? false },
    }));
    gameData.data.Govt.map.set(VICTIM_GOVT,
        govt(VICTIM_GOVT, { classes: [1], enemies: [5] }));
    gameData.data.Govt.map.set(NEUTRAL_GOVT,
        govt(NEUTRAL_GOVT, { classes: [2] }));
    gameData.data.Govt.map.set(ALLY_GOVT,
        govt(ALLY_GOVT, { classes: [3] }));
    const world = await makeSystem('test:system', gameData, undefined,
        { npcs: false });

    async function addShip(uuid: string, hullId: string, x: number,
        setup: (ship: Entity) => void) {
        const ship = makeShip(gameData.data.Ship.map.get(hullId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(x, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        setup(ship);
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
    }
    // V1, the trader, at 300 px: the nearer enemy, attacked first. The
    // player variant has no NPC brain and a legal record, as a player has.
    await addShip('v1', TRADER_HULL, 300, ship => {
        ship.components.set(GovtComponent, { id: {
            enemy: VICTIM_GOVT, neutral: NEUTRAL_GOVT, ally: ALLY_GOVT,
        }[options.victim ?? 'enemy'] });
        if (options.missionShip) {
            ship.components.set(MissionShipComponent,
                { mission: 'test:mission', owner: 'some player' });
        }
        if (options.player) {
            ship.components.set(LegalRecordsComponent, new Map());
        } else {
            ship.components.set(NpcComponent,
                { aiType: options.victimAi ?? 1 });
        }
    });
    // V2, a live, unkillable warship 900 px the other way.
    if (!options.lone) {
        await addShip('v2', TANK_HULL, -900, ship => {
            ship.components.set(GovtComponent, { id: VICTIM_GOVT });
            ship.components.set(NpcComponent, { aiType: 3 });
        });
    }
    await addShip('hunter', HUNTER_HULL, 0, ship => {
        ship.components.set(GovtComponent, { id: HUNTER_GOVT });
        ship.components.set(NpcComponent, { aiType: options.hunterAi ?? 3 });
    });
    return world;
}

function hunter(world: World) {
    const entity = world.entities.get('hunter')!;
    return { npc: entity.components.get(NpcComponent)!,
        target: entity.components.get(TargetComponent)?.target };
}

function run(world: World, ms: number) {
    const time = () => world.resources.get(TimeResource)!.time;
    const until = time() + ms;
    while (time() < until) {
        world.step();
    }
}

/** Disables V1 and keeps it so (armor under the line, no recharge). */
function disable(world: World) {
    const ship = world.entities.get('v1')!;
    const max = ship.components.get(ArmorComponent)?.max
        ?? getDefaultShipData().physics.armor;
    ship.components.set(ArmorComponent, new Stat({
        current: max * 0.05, max, min: 0, recharge: 0,
    }));
    ship.components.set(DisabledComponent, { repairAt: null });
}

describe('a warship hunts its disabled enemies', () => {
    it('is the armed warship rule only', () => {
        expect(huntsDisabledShips(3, true)).toBeTrue();
        expect(huntsDisabledShips(4, true)).toBeTrue();
        expect(huntsDisabledShips(3, false)).toBeFalse();
        expect(huntsDisabledShips(1, true)).toBeFalse();
        expect(huntsDisabledShips(2, true)).toBeFalse();
    });

    for (const [plunders, hunterAi] of [[false, 3], [true, 3], [true, 4]] as const) {
        it(`keeps shooting the NPC trader it disabled, before a farther live enemy (AI ${hunterAi}${plunders ? ', 0x1000 govt' : ''})`,
            async () => {
                // A 0x1000 warship (AI 3) BOARDS a natural TRADER hulk
                // (npcboard2) and finishes the rest, so its victim here is
                // a warship-type hull.
                const world = await finishWorld({ plunders, hunterAi,
                    victimAi: plunders && hunterAi === 3 ? 3 : 1 });
                run(world, 2000);
                expect(hunter(world).target).toBe('v1');
                expect(hunter(world).npc.mode).toBe('attack');
                disable(world);
                run(world, 10000);
                expect(hunter(world).npc.mode).toBe('attack');
                expect(hunter(world).target).toBe('v1');
                // Once it is gone, the live one.
                world.entities.delete('v1');
                run(world, 2000);
                expect(hunter(world).target).toBe('v2');
            });
    }

    it('goes for a hulk it was not attacking, nearer than a live enemy', async () => {
        const world = await finishWorld();
        disable(world);
        run(world, 4000);
        expect(hunter(world).npc.mode).toBe('attack');
        expect(hunter(world).target).toBe('v1');
    });

    it('leaves hulks alone when unarmed', async () => {
        const world = await finishWorld({ unarmed: true });
        disable(world);
        run(world, 4000);
        expect(hunter(world).target).not.toBe('v1');
    });

    it('stops shooting a disabled PLAYER to board him (0x1000 govt)', async () => {
        const world = await finishWorld({ plunders: true, player: true });
        run(world, 2000);
        expect(hunter(world).target).toBe('v1');
        disable(world);
        run(world, 2000);
        // Off him: on to the live V2 now, his board after (npc_plunder).
        expect(hunter(world).target).not.toBe('v1');
    });
});

/**
 * gövt Flags 0x1000: an armed plunderer FINISHES every disabled ship it
 * does not count as an ally, not only its enemies' (reference "NPC plunder
 * of disabled ships (npcplunder)", 2026-12-21): the stock Association
 * (0x1000, at war with the pirate classes only) destroyed a disabled
 * trader of a NEUTRAL govt (n1, st) as it did an enemy's (p1), while the
 * same warship in a govt without the flag left the neutral hulk alone
 * (ctl). Those victims were all mission ships: a NATURAL trader hulk it
 * boards (and usually captures) instead, and shoots once its boarding is
 * spent (reference "NPC boarding of natural hulks (npcboard2)").
 */
describe('a plundering warship finishes any non-ally hulk (npcplunder)', () => {
    it('BOARDS a natural NEUTRAL trader hulk, holding its fire (npcboard2)',
        async () => {
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true });
            run(world, 2000);
            // Alive, the neutral trader is nobody's target.
            expect(hunter(world).target).not.toBe('v1');
            disable(world);
            run(world, 1000);
            expect(hunter(world).npc.mode).toBe('board');
            expect(hunter(world).npc.boardTarget).toBe('v1');
            // Never shot meanwhile, through the dock (npcboard2 181742: a
            // second warship hovered by the dock and held its fire).
            const time = () => world.resources.get(TimeResource)!.time;
            const until = time() + 8000;
            while (time() < until && world.entities.get('v1')?.components
                .get(BoardedComponent) === undefined) {
                expect(hunter(world).target).not.toBe('v1');
                world.step();
            }
        });

    it('shoots a natural hulk whose boarding is SPENT (npcboard2, finding 3)',
        async () => {
            // Boarded and not captured (by an NPC or the player): "You
            // can't board this ship.", and the beams destroyed it.
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true });
            disable(world);
            world.entities.get('v1')!.components.set(BoardedComponent,
                { boarder: 'somebody', plundered: true });
            run(world, 4000);
            expect(hunter(world).npc.mode).toBe('attack');
            expect(hunter(world).target).toBe('v1');
        });

    it('shoots a natural WARSHIP-type hulk rather than board it (GUESS)',
        async () => {
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true, victimAi: 3 });
            disable(world);
            run(world, 4000);
            expect(hunter(world).npc.mode).toBe('attack');
            expect(hunter(world).target).toBe('v1');
        });

    it('leaves the neutral hulk alone without the flag (the control)',
        async () => {
            const world = await finishWorld({ victim: 'neutral', lone: true });
            disable(world);
            run(world, 4000);
            expect(hunter(world).target).not.toBe('v1');
        });

    it('leaves an ALLY\'s hulk alone', async () => {
        const world = await finishWorld({ plunders: true, victim: 'ally', lone: true });
        disable(world);
        run(world, 4000);
        expect(hunter(world).target).not.toBe('v1');
    });

    it('leaves a neutral live mission ship\'s hulk alone ("non-mission")',
        async () => {
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true, missionShip: true });
            disable(world);
            run(world, 4000);
            expect(hunter(world).target).not.toBe('v1');
        });

    it('is for ARMED warships (AI 3) only', async () => {
        for (const options of [{ unarmed: true }, { hunterAi: 4 }]) {
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true, victimAi: 3, ...options });
            disable(world);
            run(world, 4000);
            expect(hunter(world).target)
                .withContext(JSON.stringify(options)).not.toBe('v1');
        }
    });

    it('boards a disabled NEUTRAL player instead of shooting him (cell pl)',
        async () => {
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true, player: true });
            disable(world);
            run(world, 1000);
            expect(hunter(world).npc.mode).toBe('board');
            expect(hunter(world).npc.boardTarget).toBe('v1');
            expect(hunter(world).target).not.toBe('v1');
        });

    it('finishes a disabled player once somebody else has robbed him',
        async () => {
            // Cell pl: after "... stolen!" the Association warships made
            // passes through him and "Ship destroyed." came 17 s later.
            const world = await finishWorld({ plunders: true,
                victim: 'neutral', lone: true, player: true });
            disable(world);
            world.entities.get('v1')!.components.set(BoardedComponent,
                { boarder: 'another pirate', plundered: true });
            run(world, 2000);
            expect(hunter(world).npc.mode).toBe('attack');
            expect(hunter(world).target).toBe('v1');
        });
});
