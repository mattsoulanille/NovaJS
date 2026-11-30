import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { WeaponEntries } from '../combat/index.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { ControlledByComponent } from '../player/index.js';
import {
    FiringGroupComponent, makeShip, ShieldComponent, TargetComponent,
} from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';
import {
    clearStrayTally, STRAY_GAP_MS, strayHitDamage, strayProvokeMs,
    strayProvokes,
} from './stray_fire.js';

/**
 * ============================================================================
 * Stray fire from a player's side (reference "Stray shots and hostility
 * (strayshot)")
 * ============================================================================
 *
 * docs/reference_experiments.md: a neutral ship sat on the port the player
 * took off from, so every shot he fired started inside it. One hit with
 * the ship TARGETED turned it hostile. With nothing (or another ship)
 * targeted, what turned it was being kept under stray fire: an AI 3 warship
 * hit every 0.93 s turned about 3.7 s in, never by 2.8 s; five hits in
 * 1.3 s, or ten in pairs 3.3 s apart, never turned it; an AI 4 took about
 * 7-8 s.
 */

describe('strayProvokes (the clock)', () => {
    function npc(aiType = 3): NpcState {
        return { aiType };
    }

    /** Hits every `gapMs` from t = 1000 until one provokes (or `limit`);
     * the time of the provoking hit, or undefined. */
    function volley(state: NpcState, gapMs: number, limit: number,
        source = 'player') {
        for (let k = 0; k < limit; k++) {
            const at = 1000 + k * gapMs;
            if (strayProvokes(state, source, 10, at)) {
                return at - 1000;
            }
        }
        return undefined;
    }

    it('an AI 3 is turned by the hit that lands strayProvokeMs into a '
        + 'volley 0.93 s apart: the fifth (about 3.7 s), never the fourth',
        () => {
            expect(volley(npc(3), 930, 4)).toBeUndefined();
            expect(volley(npc(3), 930, 5)).toBe(4 * 930);
            expect(4 * 930).toBeGreaterThanOrEqual(strayProvokeMs(3));
            expect(3 * 930).toBeLessThan(strayProvokeMs(3));
        });

    it('it is time, not hits: five hits 0.33 s apart do not provoke, '
        + 'nor do pairs 3.3 s apart', () => {
            expect(volley(npc(3), 330, 5)).toBeUndefined();
            // Eleven 0.33 s apart (3.3 s) held out; sixteen (5 s) turned it.
            expect(volley(npc(3), 330, 11)).toBeUndefined();
            expect(volley(npc(3), 330, 16)).toBeDefined();
            const pairs = npc(3);
            let provoked = false;
            for (let k = 0; k < 5; k++) {
                const at = 1000 + k * 3330;
                provoked ||= strayProvokes(pairs, 'player', 10, at);
                provoked ||= strayProvokes(pairs, 'player', 10, at + 170);
            }
            expect(provoked).toBeFalse();
            expect(3330 - 170).toBeGreaterThan(STRAY_GAP_MS);
        });

    it('an AI 4 takes longer: not by 3.7 s, by about 5.6-8.4 s', () => {
        expect(volley(npc(4), 930, 5)).toBeUndefined();
        const at = volley(npc(4), 930, 20);
        expect(at).toBeDefined();
        expect(at!).toBeGreaterThanOrEqual(5_600);
        expect(at!).toBeLessThanOrEqual(8_400);
    });

    it('the clock restarts after a pause of about 1.2 s (backlog '
        + 'follow-up): 1.06 s apart turns an AI 3, 1.33 / 1.73 / 2.13 / '
        + '2.63 s apart never do in eight hits', () => {
            expect(volley(npc(3), 1060, 8)).toBeDefined();
            for (const gap of [1330, 1730, 2130, 2630]) {
                expect(volley(npc(3), gap, 8)).toBeUndefined();
            }
            expect(STRAY_GAP_MS).toBeGreaterThan(1060);
            expect(STRAY_GAP_MS).toBeLessThan(1330);
        });

    it('AI 1 and AI 2 take an interceptor\'s time (backlog follow-up): not '
        + 'by 5.3 s of hits 1.06 s apart, turned within the 25-hit volley',
        () => {
            for (const ai of [1, 2]) {
                expect(volley(npc(ai), 1060, 6)).toBeUndefined();
                const at = volley(npc(ai), 1060, 25);
                expect(at).toBeDefined();
                expect(at!).toBeGreaterThanOrEqual(5_300);
                expect(at!).toBeLessThanOrEqual(8_500);
                expect(strayProvokeMs(ai)).toBe(strayProvokeMs(4));
            }
        });

    it('a hit that does no shield or armor damage does not count', () => {
        const state = npc();
        expect(strayProvokes(state, 'player', 0, 1000)).toBeFalse();
        expect(state.strayFrom).toBeUndefined();
    });

    it('is per shooter: another shooter\'s stray starts the clock over', () => {
        const state = npc();
        strayProvokes(state, 'player', 10, 1000);
        strayProvokes(state, 'player', 10, 2000);
        expect(strayProvokes(state, 'escort', 10, 1000
            + strayProvokeMs(3))).toBeFalse();
        expect(state.strayFrom).toBe('escort');
        expect(state.strayStart).toBe(1000 + strayProvokeMs(3));
    });

    it('once it provokes the clock is spent; clearStrayTally drops it', () => {
        const state = npc();
        volley(state, 500, 20);
        expect(state.strayFrom).toBeUndefined();
        strayProvokes(state, 'player', 10, 1000);
        clearStrayTally(state);
        expect(state.strayFrom).toBeUndefined();
        expect(state.strayStart).toBeUndefined();
        expect(state.strayLast).toBeUndefined();
    });

    it('strayHitDamage reads the larger layer, scaled', () => {
        expect(strayHitDamage({ shield: 10, armor: 6 })).toBe(10);
        expect(strayHitDamage({ shield: 0, armor: 6 }, 0.5)).toBe(3);
        expect(strayHitDamage({ shield: 0, armor: 0 })).toBe(0);
    });
});

const CORSAIR = SYNTHETIC.ships.corsair;
const SKIFF = SYNTHETIC.ships.skiff;
/** guidance -1, a forward gun: it fires with or without a target. */
const BLASTER = SYNTHETIC.weapons.blaster;
const MERIDIAN = SYNTHETIC.govts.meridian;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

describe('stray fire in the sim: the reference rig (a ship sitting on the '
    + 'player, who fires a forward gun)', () => {
    let gameData: GameData;
    let world: World;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
    });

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

    async function addShip(uuid: string, shipId: string, x: number, y: number,
        setup: (ship: Entity) => void) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        pin(ship, x, y);
        world.entities.set(uuid, ship);
        return ship;
    }

    /** The player, a neutral AI 3 warship ON him (B) and another neutral
     * ship 250 px off (A), all asleep. */
    async function scene() {
        const player = await addShip('player', SKIFF, 1000, 1000, ship =>
            ship.components.set(ControlledByComponent, { peerId: 'peer' }));
        const neutral = (ship: Entity) => {
            ship.components.set(NpcComponent, {
                aiType: 3, nextDecision: Number.MAX_SAFE_INTEGER,
                departAt: 1e12,
            });
            ship.components.set(GovtComponent, { id: MERIDIAN });
        };
        const b = await addShip('b', CORSAIR, 1000, 1000, neutral);
        const a = await addShip('a', CORSAIR, 1250, 1000, neutral);
        for (let i = 0; i < 20; i++) {
            world.step(); // Providers attach hulls, weapon state, the rest.
        }
        pin(player, 1000, 1000);
        pin(b, 1000, 1000);
        pin(a, 1250, 1000);
        await loadWeaponsGameData(world, [BLASTER]);
        return { player, b, a };
    }

    function now() {
        return world.resources.get(TimeResource)!.time;
    }

    /** Steps until the sim clock has moved `ms` on. */
    function advance(ms: number) {
        const until = now() + ms;
        while (now() < until) {
            world.step();
        }
    }

    /** One blaster shot from `firer`; the sim then runs on `gapMs` (the
     * shot lands within the first few ticks: it starts inside B). */
    function fire(gapMs: number, firer = 'player') {
        const weapon = world.resources.get(WeaponEntries)!.getCached(BLASTER)!;
        expect(weapon.fireFromEntity(firer, false)).toBeDefined();
        advance(gapMs);
    }

    function target(uuid: string | undefined) {
        const player = world.entities.get('player')!;
        if (uuid === undefined) {
            player.components.delete(TargetComponent);
        } else {
            player.components.set(TargetComponent, { target: uuid });
        }
    }

    function aggressor(uuid = 'b') {
        return world.entities.get(uuid)!.components.get(NpcComponent)!
            .aggressor;
    }

    function shield(uuid = 'b') {
        return world.entities.get(uuid)!.components.get(ShieldComponent)!
            .current;
    }

    /** Hits every `gapMs` until B is provoked or `limit` hits; how many. */
    function volley(gapMs: number, limit: number, firer = 'player') {
        for (let k = 1; k <= limit; k++) {
            fire(gapMs, firer);
            if (aggressor() !== undefined) {
                return k;
            }
        }
        return undefined;
    }

    it('one hit with B TARGETED provokes it at once', async () => {
        await scene();
        target('b');
        const before = shield();
        fire(100);
        expect(shield()).toBeLessThan(before);
        expect(aggressor()).toBe('player');
    });

    it('with NOTHING targeted, hits 0.93 s apart leave B neutral until about '
        + '3.7 s of them, then provoke it', async () => {
            await scene();
            target(undefined);
            const before = shield();
            const provokedBy = volley(930, 12);
            // Every shot lands (the rig): B lost a shield's worth per hit.
            expect(shield()).toBeLessThan(before);
            expect(provokedBy).toBe(5);
            expect(aggressor()).toBe('player');
        });

    it('with ANOTHER ship (A) targeted it is the same', async () => {
        await scene();
        target('a');
        expect(volley(930, 12)).toBe(5);
        // A, never hit, is not provoked by B's provocation.
        expect(aggressor('a')).toBeUndefined();
    });

    it('five quick hits (0.33 s apart) do not provoke', async () => {
        await scene();
        target(undefined);
        expect(volley(330, 5)).toBeUndefined();
    });

    it('an escort\'s strays run their own clock', async () => {
        await scene();
        await addShip('escort', SKIFF, 1000, 1000, ship => {
            ship.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            ship.components.set(FiringGroupComponent, { group: 'player' });
        });
        for (let i = 0; i < 5; i++) {
            world.step();
        }
        pin(world.entities.get('escort')!, 1000, 1000);
        target(undefined);
        expect(volley(930, 4)).toBeUndefined();
        // Back on B (the formation step has been taking it to its slot).
        pin(world.entities.get('escort')!, 1000, 1000);
        fire(300, 'escort');
        expect(aggressor()).toBeUndefined();
        expect(world.entities.get('b')!.components.get(NpcComponent)!
            .strayFrom).toBe('escort');
    });
});
