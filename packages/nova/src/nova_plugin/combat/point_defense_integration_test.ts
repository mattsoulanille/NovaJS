import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { System } from 'nova_ecs/system';
import { UUID } from 'nova_ecs/arg_types';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { BayFighterComponent } from '../escorts/index.js';
import { CollisionVulnerabilityComponent } from '../core/index.js';
import { DamagedEvent } from '../ship/index.js';
import {
    completeEntity, loadWeaponsGameData,
} from '../spawn/index.js';
import {
    OwnerComponent, VulnerableToPD, WeaponEntries, WeaponEntry,
} from './fire_weapon_plugin.js';
import { GovtComponent } from '../core/index.js';
import { NpcComponent } from '../npc/index.js';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { TargetComponent } from '../ship/index.js';
import {
    ControlledByComponent, NO_DEAL, PlayerEscortComponent,
} from '../player/index.js';
import { FormationComponent } from '../npc/index.js';
import {
    applyRoomRules, DEFAULT_ROOM_RULES, roomRulesOf,
} from '../core/index.js';

// The battlefield ship: a Wren Skiff, which the flag happens to mark too,
// but it is only ever the SHOOTER here.
const SKIFF = SYNTHETIC.ships.skiff;
// shïp Flags2 0x0008 ("Ship can be fired on by point defense systems"):
const PD_FIGHTER = SYNTHETIC.ships.skiff;   // set - and the Skiff Bay's payload
const TOUGH_FIGHTER = SYNTHETIC.ships.ghost; // clear - and the Ghost Bay's payload
const CAPITAL_SHIP = SYNTHETIC.ships.warden; // clear - a capital ship
/**
 * wëap Guidance 9, "Point defense turret". Its reach is
 * shotSpeed x shotDuration, exactly as ProjectileWeapon computes
 * pointDefenseRangeSquared. The Flak Point Defense's wëap Speed of 1400
 * parses to 1400 x WEAP_SPEED_FACTOR (3/10) = 420 px/s, and its Count of
 * 15 frames is 15 / 30 fps = 500 ms, so it reaches 420 x 0.5 = 210
 * units. (The stock spec derived 240 the same way, from a parsed
 * 600 px/s over 400 ms.)
 */
const FLAK_POINT_DEFENSE = SYNTHETIC.weapons.pointDefense;
const PD_RANGE = (1400 * 3 / 10) * (15 / 30);
const SKIFF_BAY = SYNTHETIC.weapons.skiffBay;  // launches PD_FIGHTER
// (TOUGH_FIGHTER is the Ghost Bay's payload; the specs below place one
// directly rather than launching it, as the stock spec did with the Manta.)
// Xenophobic: hostile to a flagless ship.
const RAIDER_GOVT = SYNTHETIC.govts.raiders;

/**
 * POINT DEFENSE AGAINST FIGHTERS, end to end on parsed game data.
 *
 * The EVN Bible describes point defense as firing "at incoming guided
 * weapons and nearby ships" (wëap Guidance 9/10, ~:3103), and marks the
 * eligible ships with shïp Flags2 0x0008, "Ship can be fired on by point
 * defense systems" (~:2572). Only the missile half was ever implemented:
 * ship_parse hardcoded `vulnerableTo: ["normal"]` with a TODO, so no
 * ship ever carried the marker a PD turret scans for.
 *
 * These specs pin the whole chain: the flag off the parsed resources, the
 * marker and collision tag it becomes on a live entity, the
 * missiles-first choice, and the rule that keeps a turret off its own
 * wing.
 */
describe('point defense against fighters', () => {
    type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

    describe('shïp Flags2 0x0008 parsing', () => {
        it('marks the Wren Skiff, a bay fighter, vulnerable to point defense',
            async () => {
                const gameData = await getSyntheticGameData();
                const skiff = await gameData.data.Ship.get(PD_FIGHTER);
                expect(skiff.vulnerableTo).toContain('pointDefense');
                // Still hit by ordinary weapons, of course.
                expect(skiff.vulnerableTo).toContain('normal');
            }, 120_000);

        it('leaves the Heron Warden, a capital ship, invulnerable to it',
            async () => {
                const gameData = await getSyntheticGameData();
                const warden = await gameData.data.Ship.get(CAPITAL_SHIP);
                expect(warden.vulnerableTo).not.toContain('pointDefense');
                expect(warden.vulnerableTo).toEqual(['normal']);
            }, 120_000);

        it('is per ship class, not per size: the Shrike Ghost bay fighter '
            + 'is clear', async () => {
                // A useful reminder that this is DATA. The Ghost is a bay
                // fighter (the Ghost Bay's payload) whose class does not
                // set the flag, so point defense leaves it alone.
                const gameData = await getSyntheticGameData();
                const ghost = await gameData.data.Ship.get(TOUGH_FIGHTER);
                expect(ghost.vulnerableTo).not.toContain('pointDefense');
            }, 120_000);
    });

    // --- battlefield helpers -------------------------------------------

    function pin(entity: Entity, x: number, y: number) {
        entity.components.set(MovementStateComponent, {
            position: new Position(x, y),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
    }

    /** Thessaly Reach is asteroid-free, so nothing strays in. */
    async function makeBattlefield() {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
        // Neither ship below carries these, so stage them the way the
        // loader stages a ship's own weapons: closure (the bay's fighter,
        // its hull sprite sheet, both weapons' shot sprites) plus this
        // world's entries. Building the entries straight from
        // WeaponEntries.get skipped the closure, and a launched fighter
        // then grew its hull on whichever tick the sprite sheet's
        // background load landed — one event-loop turn later with a cold
        // shared cache, never during a synchronous settle with a warm
        // one, which is why the damage spec below failed whenever
        // another spec had warmed every Weapon first (#240).
        await loadWeaponsGameData(world, [SKIFF_BAY, FLAK_POINT_DEFENSE]);
        return { gameData, world };
    }

    async function addShip(world: World, gameData: GameData, shipId: string,
        uuid: string, x: number, y: number, govt?: string) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        if (govt) {
            ship.components.set(GovtComponent, { id: govt });
            // A raider WARSHIP (AI 3) whose brain never runs: it, and the
            // fighters it launches (on_sight.ts reads a bay fighter's
            // carrier), are hostile on sight to the flagless shooter, so
            // the hostility rule paints them red. A raider TRADER would
            // read neutral (reference K9).
            ship.components.set(NpcComponent,
                { aiType: 3, nextDecision: Number.MAX_SAFE_INTEGER });
        }
        await completeEntity(world, ship);
        pin(ship, x, y);
        world.entities.set(uuid, ship);
        return ship;
    }

    function settle(world: World, ticks = 20) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    /** Staged in makeBattlefield, so the cache read is the contract. */
    function getWeapon(world: World, id: string) {
        const weapon = world.resources.get(WeaponEntries)!.getCached(id);
        expect(weapon).withContext(`weapon ${id} staged`).toBeDefined();
        return weapon!;
    }

    /** Launches one fighter out of `carrierUuid`'s bay and returns it. */
    function launch(world: World, bay: WeaponEntry, carrierUuid: string) {
        const before = new Set([...world.entities].map(([uuid]) => uuid));
        bay.fireFromEntity(carrierUuid, false);
        const launched = [...world.entities].find(([uuid, entity]) =>
            !before.has(uuid) && entity.components.has(BayFighterComponent));
        expect(launched)
            .withContext(`${carrierUuid} launched a fighter`).toBeDefined();
        return launched!;
    }

    /** An incoming guided shot, the prey point defense already had. */
    function addMissile(world: World, uuid: string, x: number, y: number,
        owner: string, target: string) {
        const missile = new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(x, y),
                velocity: new Vector(0, 0),
                rotation: new Angle(0),
                accelerating: 0,
                turning: 0,
                turnBack: false,
            })
            .addComponent(VulnerableToPD, undefined)
            .addComponent(OwnerComponent, { owner })
            .addComponent(TargetComponent, { target });
        world.entities.set(uuid, missile);
        return missile;
    }

    /** What the shot the PD turret just fired is aimed at. */
    function pdTargetOf(shot: Entity | null | undefined) {
        return shot?.components.get(TargetComponent)?.target;
    }

    /**
     * The shooter, a raider carrier out of point defense reach, and a
     * raider bay fighter parked 100 units off the shooter's +x side —
     * well inside the turret's 210. The shooter flies no flag, so the
     * xenophobic Verge Raiders' warship carrier makes its wing HOSTILE
     * by the one hostility rule (hostility.ts), with no target lock needed.
     */
    async function setUp() {
        const { gameData, world } = await makeBattlefield();
        const shooter = await addShip(world, gameData, SKIFF, 'shooter',
            1000, 1000);
        const enemyCarrier = await addShip(world, gameData, SKIFF,
            'enemyCarrier', 1000 + 4 * PD_RANGE, 1000, RAIDER_GOVT);
        settle(world);
        const skiffBay = getWeapon(world, SKIFF_BAY);
        const [hostileUuid, hostile] = launch(world, skiffBay, 'enemyCarrier');
        settle(world);
        pin(shooter, 1000, 1000);
        pin(enemyCarrier, 1000 + 4 * PD_RANGE, 1000);
        pin(hostile, 1100, 1000);
        return {
            gameData, world, shooter, enemyCarrier, skiffBay,
            hostileUuid, hostile,
        };
    }

    // --- the marker on a live fighter ----------------------------------

    describe('a launched fighter in the world', () => {
        it('carries the point defense marker and collision tag', async () => {
            const { hostile } = await setUp();
            expect(hostile.components.has(VulnerableToPD))
                .withContext('a Wren Skiff is something PD can aim at')
                .toBeTrue();
            expect(hostile.components.get(CollisionVulnerabilityComponent)
                ?.vulnerableTo.has('pointDefense'))
                .withContext('and something a PD shot can damage')
                .toBeTrue();
        }, 120_000);

        it('leaves a ship whose class lacks the flag unmarked', async () => {
            const { gameData, world } = await setUp();
            const ghost = await addShip(world, gameData, TOUGH_FIGHTER,
                'ghost', 1100, 1000);
            settle(world);
            expect(ghost.components.has(VulnerableToPD))
                .withContext('the Shrike Ghost class does not set Flags2 0x0008')
                .toBeFalse();
            expect(ghost.components.get(CollisionVulnerabilityComponent)
                ?.vulnerableTo.has('pointDefense')).toBeFalse();
        }, 120_000);
    });

    // --- who the turret picks ------------------------------------------

    describe('target choice', () => {
        it('engages a hostile bay fighter in range', async () => {
            const { world, hostileUuid } = await setUp();
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            const shot = pd.fireFromEntity('shooter', false);
            expect(shot).withContext('the turret fires').toBeDefined();
            expect(pdTargetOf(shot)).toBe(hostileUuid);
        }, 120_000);

        it('never engages our own bay fighter, however close', async () => {
            const { world, hostile } = await setUp();
            // Our own wing, sitting closer than the enemy's and (as a
            // formation escort can transiently be) pointed at us.
            const skiffBay = getWeapon(world, SKIFF_BAY);
            const [, ours] = launch(world, skiffBay, 'shooter');
            settle(world);
            pin(ours, 1010, 1000);
            pin(hostile, 1000 + 4 * PD_RANGE, 1000); // out of reach
            ours.components.set(TargetComponent, { target: 'shooter' });

            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('shooter', false))
                .withContext('nothing hostile in reach, so nothing fires')
                .toBeUndefined();
        }, 120_000);

        it('picks the hostile fighter over our own when both are in range',
            async () => {
                const { world, hostile, hostileUuid } = await setUp();
                const skiffBay = getWeapon(world, SKIFF_BAY);
                const [, ours] = launch(world, skiffBay, 'shooter');
                settle(world);
                pin(ours, 1010, 1000);        // ours is much closer
                pin(hostile, 1100, 1000);

                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                const shot = pd.fireFromEntity('shooter', false);
                expect(pdTargetOf(shot)).toBe(hostileUuid);
            }, 120_000);

        it('ignores a hostile ship whose class is not PD-vulnerable',
            async () => {
                const { gameData, world, hostile } = await setUp();
                pin(hostile, 1000 + 4 * PD_RANGE, 1000); // out of reach
                // A raider Heron Warden parked right on top of us, hostile
                // and locked on: Flags2 0x0008 is clear, so PD may not
                // shoot it (and a PD shot could not hurt it anyway).
                const capital = await addShip(world, gameData, CAPITAL_SHIP,
                    'capital', 1050, 1000, RAIDER_GOVT);
                settle(world);
                pin(capital, 1050, 1000);
                capital.components.set(TargetComponent, { target: 'shooter' });

                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                expect(pd.fireFromEntity('shooter', false))
                    .withContext('capital ships are not point defense prey')
                    .toBeUndefined();
            }, 120_000);

        it('prefers an incoming missile to a much closer hostile fighter',
            async () => {
                const { world, hostile } = await setUp();
                pin(hostile, 1010, 1000);   // right on top of us
                addMissile(world, 'missile', 1000 + PD_RANGE - 40, 1000,
                    'enemyCarrier', 'shooter'); // nearly at the edge of reach

                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                const shot = pd.fireFromEntity('shooter', false);
                expect(pdTargetOf(shot))
                    .withContext('a torpedo outranks a fighter')
                    .toBe('missile');
            }, 120_000);

        it('takes the fighter once the missile is out of reach', async () => {
            const { world, hostile, hostileUuid } = await setUp();
            pin(hostile, 1010, 1000);
            addMissile(world, 'missile', 1000 + 4 * PD_RANGE, 1000,
                'enemyCarrier', 'shooter');

            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            const shot = pd.fireFromEntity('shooter', false);
            expect(pdTargetOf(shot)).toBe(hostileUuid);
        }, 120_000);
    });

    // --- damage --------------------------------------------------------

    describe('damage', () => {
        function recordDamage(world: World) {
            const damaged: string[] = [];
            world.addSystem(new System({
                name: 'PointDefenseDamageRecorder',
                events: [DamagedEvent],
                args: [DamagedEvent, UUID] as const,
                step(_event, uuid) { damaged.push(uuid); },
            }));
            return damaged;
        }

        it('a point defense shot damages a PD-vulnerable fighter', async () => {
            const { world, hostile, hostileUuid } = await setUp();
            const damaged = recordDamage(world);
            pin(hostile, 1030, 1000);

            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('shooter', false)).toBeDefined();
            settle(world, 30);

            expect(damaged).withContext('the fighter takes the burst')
                .toContain(hostileUuid);
        }, 120_000);

        it('damages it just the same with every Weapon already cached '
            + '(#240)', async () => {
                // What bay_plugin_test's sound spec leaves in the shared
                // cache, done here on purpose: with every Weapon a cache
                // hit, nothing between launching the fighter and firing
                // the turret yields to the event loop, so anything the
                // fighter needs that staging did NOT cache (its hull
                // sprite sheet, before makeBattlefield staged the bay)
                // can never arrive during the synchronous settle. The
                // spec above passed only when a cold cache bought that
                // one turn; this one holds whatever ran before it.
                const gameData = await getSyntheticGameData();
                await Promise.all([...(await gameData.ids).Weapon].map(
                    id => gameData.data.Weapon.get(id)));
                const { world, hostile, hostileUuid } = await setUp();
                const damaged = recordDamage(world);
                pin(hostile, 1030, 1000);

                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                expect(pd.fireFromEntity('shooter', false)).toBeDefined();
                settle(world, 30);

                expect(damaged).toContain(hostileUuid);
            }, 120_000);

        it('and cannot damage a ship whose class lacks the flag', async () => {
            // The Bible's other half: point defense only harms missiles
            // and PD-vulnerable ships. A Shrike Ghost parked in the line
            // of fire is untouched even though the shot passes through it.
            const { gameData, world, hostile } = await setUp();
            const ghost = await addShip(world, gameData, TOUGH_FIGHTER,
                'ghost', 1030, 1000);
            settle(world);
            const damaged = recordDamage(world);
            pin(ghost, 1030, 1000);
            pin(hostile, 1100, 1000);

            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('shooter', false)).toBeDefined();
            settle(world, 30);

            expect(damaged).withContext('PD shots pass through it')
                .not.toContain('ghost');
        }, 120_000);
    });

    // --- covering the fleet ---------------------------------------------

    /**
     * WHOM a point defense covers besides its own ship: the room's
     * `pointDefense` rule (core/room_rules.ts, flock.ts
     * pointDefenseCovers). Measured on the original (docs/
     * reference_experiments.md, "Point defense covering the fleet
     * (pdcover)"): an escort covers its LEADER and nobody else ('original');
     * the default 'novajs' covers the whole flock (Matthew's ask).
     *
     * The player's flock: a player 'leader' (a Heron Warden, which PD may
     * not aim at) and two hired escorts, 'escortA' / 'escortB'. An NPC
     * fleet: 'npcLead' with 'npcEscort1' / 'npcEscort2' in formation on
     * it. The raider carrier 'enemyCarrier' (xenophobic Verge Raiders) is
     * the launcher; every missile below is parked beside the turret ship
     * and far from the ship it flies at, so only "covering" explains a
     * shot.
     */
    describe('covering the fleet (reference pdcover)', () => {
        async function fleetSetUp(rule?: 'original' | 'novajs') {
            const { gameData, world } = await makeBattlefield();
            if (rule) {
                applyRoomRules(world, { ...DEFAULT_ROOM_RULES,
                    pointDefense: rule });
            }
            const place: [string, number, number][] = [];
            const leader = await addShip(world, gameData, CAPITAL_SHIP,
                'leader', 1000, 1000);
            place.push(['leader', 1000, 1000]);
            leader.components.set(ControlledByComponent, { peerId: 'peer' });
            for (const [uuid, x] of [['escortA', 2000], ['escortB', 3000]] as const) {
                const escort = await addShip(world, gameData, CAPITAL_SHIP,
                    uuid, x, 1000);
                escort.components.set(PlayerEscortComponent, {
                    player: 'leader', parent: 'leader', provenance: 'hired',
                    deal: NO_DEAL,
                });
                place.push([uuid, x, 1000]);
            }
            await addShip(world, gameData, CAPITAL_SHIP, 'npcLead', 1000, 3000);
            place.push(['npcLead', 1000, 3000]);
            for (const [uuid, x, slot] of [['npcEscort1', 2000, 0],
                ['npcEscort2', 3000, 1]] as const) {
                const escort = await addShip(world, gameData, CAPITAL_SHIP,
                    uuid, x, 3000);
                escort.components.set(FormationComponent,
                    { leader: 'npcLead', slot });
                place.push([uuid, x, 3000]);
            }
            await addShip(world, gameData, SKIFF, 'enemyCarrier',
                1000, 5000, RAIDER_GOVT);
            place.push(['enemyCarrier', 1000, 5000]);
            // An independent (no govt) bystander, in nobody's flock.
            await addShip(world, gameData, CAPITAL_SHIP, 'bystander',
                4000, 1000);
            place.push(['bystander', 4000, 1000]);
            settle(world);
            for (const [uuid, x, y] of place) {
                pin(world.entities.get(uuid)!, x, y);
            }
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            /** What `turret` shoots with one enemy missile parked beside it,
             * flying at `target`. */
            const coverShot = (turret: string, target: string) => {
                const at = world.entities.get(turret)!
                    .components.get(MovementStateComponent)!.position;
                addMissile(world, 'incoming', at.x + 50, at.y,
                    'enemyCarrier', target);
                return pdTargetOf(pd.fireFromEntity(turret, false));
            };
            return { gameData, world, pd, coverShot };
        }

        it('runs the whole-flock rule by default', async () => {
            const { world } = await fleetSetUp();
            expect(roomRulesOf(world.entities).pointDefense).toBe('novajs');
        }, 120_000);

        describe("under 'novajs' (the default): the whole flock", () => {
            const cases: [string, string, string][] = [
                ['an escort covers its LEADER', 'escortA', 'leader'],
                ['an escort covers a FELLOW escort', 'escortB', 'escortA'],
                ['the leader covers its escort', 'leader', 'escortB'],
                ['an NPC escort covers its fleet lead', 'npcEscort1', 'npcLead'],
                ['an NPC escort covers a fleetmate', 'npcEscort2', 'npcEscort1'],
                ['an NPC fleet lead covers its escort', 'npcLead', 'npcEscort2'],
            ];
            for (const [name, turret, target] of cases) {
                it(name, async () => {
                    const { coverShot } = await fleetSetUp('novajs');
                    expect(coverShot(turret, target)).toBe('incoming');
                }, 120_000);
            }
        });

        describe("under 'original': an escort covers its leader only", () => {
            it('an escort covers its LEADER (the player)', async () => {
                const { coverShot } = await fleetSetUp('original');
                expect(coverShot('escortA', 'leader')).toBe('incoming');
            }, 120_000);

            it('an NPC escort covers its fleet LEAD', async () => {
                const { coverShot } = await fleetSetUp('original');
                expect(coverShot('npcEscort2', 'npcLead')).toBe('incoming');
            }, 120_000);

            const never: [string, string, string][] = [
                ['an escort never covers a fellow escort', 'escortB', 'escortA'],
                ['the leader never covers its escort', 'leader', 'escortB'],
                ['an NPC escort never covers a fleetmate', 'npcEscort2',
                    'npcEscort1'],
                ['an NPC fleet lead never covers its escort', 'npcLead',
                    'npcEscort2'],
            ];
            for (const [name, turret, target] of never) {
                it(name, async () => {
                    const { coverShot } = await fleetSetUp('original');
                    expect(coverShot(turret, target)).toBeUndefined();
                }, 120_000);
            }
        });

        for (const rule of ['original', 'novajs'] as const) {
            it(`never covers a stranger, nor another flock ('${rule}')`,
                async () => {
                    const { coverShot } = await fleetSetUp(rule);
                    expect(coverShot('bystander', 'leader')).toBeUndefined();
                }, 120_000);

            it(`never shoots its own side's missile ('${rule}')`, async () => {
                const { world, pd } = await fleetSetUp(rule);
                addMissile(world, 'ours', 2050, 1000, 'leader', 'escortB');
                addMissile(world, 'mates', 2060, 1000, 'escortB', 'leader');
                expect(pd.fireFromEntity('escortA', false)).toBeUndefined();
            }, 120_000);
        }

        it('a PD shot hurts an enemy missile flying at a covered ship',
            async () => {
                const { world, pd } = await fleetSetUp();
                const damaged: string[] = [];
                world.addSystem(new System({
                    name: 'PointDefenseCoverDamageRecorder',
                    events: [DamagedEvent],
                    args: [DamagedEvent, UUID] as const,
                    step(_event, uuid) { damaged.push(uuid); },
                }));
                // A REAL missile (the bare entities above have no hull to
                // collide with): the raider launches at the leader and the
                // round is parked beside escort A.
                await loadWeaponsGameData(world, [SYNTHETIC.weapons.missile]);
                const launcher = getWeapon(world, SYNTHETIC.weapons.missile);
                world.entities.get('enemyCarrier')!.components
                    .set(TargetComponent, { target: 'leader' });
                const missile = launcher.fireFromEntity('enemyCarrier', false);
                expect(missile).withContext('the raider launches').toBeDefined();
                const missileUuid = [...world.entities]
                    .find(([, e]) => e === missile)![0];
                settle(world, 2);
                pin(missile!, 2030, 1000);
                expect(pdTargetOf(pd.fireFromEntity('escortA', false)))
                    .toBe(missileUuid);
                settle(world, 10);
                expect(damaged).toContain(missileUuid);
            }, 120_000);
    });

    // --- an NPC's turret at the player ----------------------------------

    /**
     * AN NPC'S POINT DEFENSE AT THE PLAYER'S OWN HULL (reference
     * "Point defense at ships (pdships)"): on the original, an immobile
     * always-hostile AI 3 whose only weapon was a Guidance 9 turret shot
     * its bolts at the player, whose hull carried shïp Flags2 0x0008.
     *
     * The turret's owner here is an NPC, and the player has no brain and
     * (usually) no government: read from the NPC's seat alone, the
     * corner rule finds nothing hostile ABOUT the player. What makes them
     * enemies is the NPC's own disposition, which is the same rule read
     * from the player's seat (the NPC is red on the player's HUD), so a
     * brain-ful owner's turret reads both seats (hostility.ts
     * isPointDefenseEnemy).
     *
     * 'raider' is a xenophobic Verge Raiders warship (AI 3); 'player' is a
     * flagless, brainless ship parked 100 units off its +x side.
     */
    describe("an NPC's turret at the player (reference pdships)", () => {
        async function npcSetUp(playerClass: string, raiderAi = 3) {
            const { gameData, world } = await makeBattlefield();
            const raider = await addShip(world, gameData, SKIFF, 'raider',
                1000, 1000, RAIDER_GOVT);
            raider.components.set(NpcComponent,
                { aiType: raiderAi, nextDecision: Number.MAX_SAFE_INTEGER });
            const player = await addShip(world, gameData, playerClass,
                'player', 1100, 1000);
            settle(world);
            pin(raider, 1000, 1000);
            pin(player, 1100, 1000);
            return { gameData, world, raider, player };
        }

        it('fires at a hostile player whose hull is PD-vulnerable',
            async () => {
                const { world } = await npcSetUp(PD_FIGHTER);
                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                const shot = pd.fireFromEntity('raider', false);
                expect(shot).withContext('the turret fires').toBeDefined();
                expect(pdTargetOf(shot)).toBe('player');
            }, 120_000);

        it('holds fire at a hostile player whose hull lacks the flag',
            async () => {
                const { world } = await npcSetUp(TOUGH_FIGHTER);
                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                expect(pd.fireFromEntity('raider', false))
                    .withContext('Flags2 0x0008 clear: not PD prey')
                    .toBeUndefined();
            }, 120_000);

        it('holds fire at a PD-vulnerable player it is not at war with',
            async () => {
                // A raider TRADER (AI 1) hunts nobody on sight (reference
                // K9), so the player is no enemy of its turret.
                const { world } = await npcSetUp(PD_FIGHTER, 1);
                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                expect(pd.fireFromEntity('raider', false))
                    .withContext('a neutral owner starts no war')
                    .toBeUndefined();
            }, 120_000);

        it('holds fire at a player who bought it off', async () => {
            // A bribe (hail_plugin's pacifiedFrom) ends the war from the
            // NPC's seat, so the turret stands down with the brain.
            const { world, raider } = await npcSetUp(PD_FIGHTER);
            raider.components.set(NpcComponent, {
                aiType: 3, nextDecision: Number.MAX_SAFE_INTEGER,
                pacifiedFrom: 'player',
            });
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('raider', false))
                .withContext('a paid-off warship is no enemy')
                .toBeUndefined();
        }, 120_000);

        it('fires at that ship a little beyond its own reach, not far '
            + 'beyond (reference pdrange)', async () => {
                // On the original a PD turret fired at the PD-vulnerable
                // player 1.11 and 1.33 x its reach out (bolts dying short
                // of the hull) and never 1.67 or 2.67 x out.
                const { world, player } = await npcSetUp(PD_FIGHTER);
                const pd = getWeapon(world, FLAK_POINT_DEFENSE);
                pin(player, 1000 + 1.3 * PD_RANGE, 1000);
                expect(pdTargetOf(pd.fireFromEntity('raider', false)))
                    .withContext('1.3 x its reach')
                    .toBe('player');
                pin(player, 1000 + 1.7 * PD_RANGE, 1000);
                expect(pd.fireFromEntity('raider', false))
                    .withContext('1.7 x its reach')
                    .toBeUndefined();
            }, 120_000);

        it('still holds a missile to the turret\'s own reach', async () => {
            const { world, player } = await npcSetUp(PD_FIGHTER);
            pin(player, 1000 + 4 * PD_RANGE, 1000);
            addMissile(world, 'missile', 1000 - 1.3 * PD_RANGE, 1000,
                'player', 'raider');
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('raider', false))
                .withContext('a missile 1.3 x out (unmeasured: GUESS)')
                .toBeUndefined();
        }, 120_000);

        it('still shoots an incoming missile first', async () => {
            const { world } = await npcSetUp(PD_FIGHTER);
            addMissile(world, 'missile', 1000 - PD_RANGE + 40, 1000,
                'player', 'raider');
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pdTargetOf(pd.fireFromEntity('raider', false)))
                .withContext('missiles outrank ships for every owner')
                .toBe('missile');
        }, 120_000);

        it('and its round damages the player it aimed at', async () => {
            const { world, player } = await npcSetUp(PD_FIGHTER);
            pin(player, 1030, 1000);
            const damaged: string[] = [];
            world.addSystem(new System({
                name: 'PointDefensePlayerDamageRecorder',
                events: [DamagedEvent],
                args: [DamagedEvent, UUID] as const,
                step(_event, uuid) { damaged.push(uuid); },
            }));
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            expect(pd.fireFromEntity('raider', false)).toBeDefined();
            settle(world, 30);
            expect(damaged)
                .withContext('the collision gate agrees with the aim')
                .toContain('player');
        }, 120_000);
    });

    // --- determinism ----------------------------------------------------

    describe('determinism', () => {
        /**
         * Two worlds holding the same fighters, built in opposite order
         * so their entity maps iterate differently, must choose the same
         * victim. Exact-distance ties break on uuid, not on whoever the
         * query happened to yield first.
         */
        async function tieBreak(order: 'forward' | 'reverse') {
            const { gameData, world } = await makeBattlefield();
            await addShip(world, gameData, SKIFF, 'shooter', 1000, 1000);
            settle(world);
            const uuids = order === 'forward'
                ? ['aaa_fighter', 'zzz_fighter'] : ['zzz_fighter', 'aaa_fighter'];
            for (const uuid of uuids) {
                const fighter = await addShip(world, gameData, PD_FIGHTER, uuid,
                    1100, 1000, RAIDER_GOVT);
                settle(world, 5);
                pin(fighter, 1100, 1000); // identical position: an exact tie
            }
            const shooter = world.entities.get('shooter')!;
            pin(shooter, 1000, 1000);
            for (const uuid of uuids) {
                pin(world.entities.get(uuid)!, 1100, 1000);
            }
            const pd = getWeapon(world, FLAK_POINT_DEFENSE);
            return pdTargetOf(pd.fireFromEntity('shooter', false));
        }

        it('picks the same fighter whichever order the world was built in',
            async () => {
                const forward = await tieBreak('forward');
                const reverse = await tieBreak('reverse');
                expect(forward).withContext('a fighter was chosen')
                    .toBeDefined();
                expect(reverse).toBe(forward!);
                expect(forward).withContext('ties break toward the smaller uuid')
                    .toBe('aaa_fighter');
            }, 240_000);
    });
});
