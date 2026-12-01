import 'jasmine';
import { Entities, UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { NpcComponent } from '../npc/index.js';
import { ControlledByComponent, MissionsComponent } from '../player/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import {
    DamagedEvent, DisabledComponent, makeShip, OwnerComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity, makeHulk } from '../spawn/index.js';
import { isStellarEnemy } from './stellar_enemy.js';
import {
    DefenseFleetComponent, PlanetTargetComponent, StellarBribesComponent,
} from '../travel/index.js';

/**
 * spöb Weapon (combat/stellar_weapon.ts): an armed stellar fires its one
 * weapon at the ships combat/stellar_enemy.ts names.
 *
 * Synthetic data, sÿst Cinder Ring (no traffic, Meridian's law):
 *  - Cinder Battery (0, 0): Meridian, the Sentry Turret, always on;
 *  - Cinder Goal (3000, 0): no government, the Flak Point Defense;
 *  - Cinder Watch (-3000, 0): Meridian, the Sentry Turret, Flags2 0x0200
 *    (only when provoked).
 * Ships are parked 150 px from a stellar, asleep (an NPC brain that never
 * thinks), so the stellar's are the only shots in the air.
 */

const CORSAIR = SYNTHETIC.ships.corsair;
const SKIFF = SYNTHETIC.ships.skiff;
const RAIDERS = SYNTHETIC.govts.raiders;
const MERIDIAN = SYNTHETIC.govts.meridian;
const CINDER = SYNTHETIC.systems.cinder;
const BATTERY = SYNTHETIC.planets.cinderBattery;
const GOAL = SYNTHETIC.planets.cinderGoal;
const WATCH = SYNTHETIC.planets.cinderWatch;
const TURRET = SYNTHETIC.weapons.turret;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

describe('stellar weapons (spöb Weapon)', () => {
    let gameData: GameData;
    let world: World;
    let damaged: Array<{ uuid: string, owner: string | undefined }>;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(CINDER, gameData, undefined, { npcs: false });
        damaged = [];
        world.addSystem(new System({
            name: 'DamageRecorder',
            events: [DamagedEvent],
            args: [DamagedEvent, UUID, Entities] as const,
            step({ damager }, uuid, entities) {
                // The shot is deleted once it lands: read its owner now.
                damaged.push({ uuid, owner: entities.get(damager)
                    ?.components.get(OwnerComponent)?.owner });
            },
        }));
    });

    async function addShip(uuid: string, shipId: string, at: [number, number],
        setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(MovementStateComponent, {
            position: new Position(at[0], at[1]),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
        return ship;
    }

    /** An NPC of `govt` whose brain never thinks (it neither moves nor
     * fires), flying AI `aiType`. */
    function npc(govt: string, aiType: number) {
        return (ship: Entity) => {
            ship.components.set(NpcComponent,
                { aiType, nextDecision: Number.MAX_SAFE_INTEGER });
            ship.components.set(GovtComponent, { id: govt });
        };
    }

    function player(setup: (ship: Entity) => void = () => { }) {
        return (ship: Entity) => {
            ship.components.set(ControlledByComponent, { peerId: 'peer' });
            ship.components.set(LegalRecordsComponent, new Map());
            setup(ship);
        };
    }

    function step(ticks: number) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    /** Hits on `uuid` by shots the stellar entity `planetId` owns. */
    function stellarHitsOn(uuid: string, planetId: string) {
        return damaged.filter(hit => hit.uuid === uuid
            && hit.owner === `planet ${planetId}`);
    }

    function planet(id: string) {
        return world.entities.get(`planet ${id}`)!;
    }

    it('arms a stellar with its weapon (genesis state)', () => {
        expect([...planet(BATTERY).components.get(WeaponsStateComponent)!
            .keys()]).toEqual([TURRET]);
    });

    it('fires its turret at an enemy of its government in reach',
        async () => {
            await addShip('raider', CORSAIR, [150, 0], npc(RAIDERS, 3));
            step(180);
            expect(stellarHitsOn('raider', BATTERY).length).toBeGreaterThan(0);
        });

    it('holds fire at an enemy out of the weapon\'s reach', async () => {
        await addShip('raider', CORSAIR, [900, 0], npc(RAIDERS, 3));
        step(180);
        expect(stellarHitsOn('raider', BATTERY).length).toBe(0);
        expect(planet(BATTERY).components.get(WeaponsStateComponent)!
            .get(TURRET)!.firing).toBeFalse();
    });

    it('holds fire at its own government\'s ships and a clean player',
        async () => {
            await addShip('patrol', CORSAIR, [150, 0], npc(MERIDIAN, 3));
            await addShip('player', SKIFF, [-150, 0], player());
            step(180);
            expect(stellarHitsOn('patrol', BATTERY).length).toBe(0);
            expect(stellarHitsOn('player', BATTERY).length).toBe(0);
        });

    it('fires at a player whose record here is criminal (Matthew: "Hostile '
        + 'planets fire their weapons at the player if they\'re in range")',
        async () => {
            await addShip('player', SKIFF, [-150, 0], player(ship =>
                ship.components.set(LegalRecordsComponent,
                    new Map([[CINDER, -500]]))));
            step(180);
            expect(stellarHitsOn('player', BATTERY).length).toBeGreaterThan(0);
        });

    it('holds fire at a criminal player who bribed it to land', async () => {
        await addShip('player', SKIFF, [-150, 0], player(ship => {
            ship.components.set(LegalRecordsComponent,
                new Map([[CINDER, -500]]));
            ship.components.set(StellarBribesComponent,
                new Map([[BATTERY, 1e12]]));
        }));
        step(180);
        expect(stellarHitsOn('player', BATTERY).length).toBe(0);
    });

    it('fires again once the bribe has run out', async () => {
        await addShip('player', SKIFF, [-150, 0], player(ship => {
            ship.components.set(LegalRecordsComponent,
                new Map([[CINDER, -500]]));
            ship.components.set(StellarBribesComponent,
                new Map([[BATTERY, 1]]));
        }));
        step(180);
        expect(stellarHitsOn('player', BATTERY).length).toBeGreaterThan(0);
    });

    it('holds fire at a criminal player landing there on a mission '
        + '(selected, and a mission destination)', async () => {
            await addShip('player', SKIFF, [-150, 0], player(ship => {
                ship.components.set(LegalRecordsComponent,
                    new Map([[CINDER, -500]]));
                ship.components.set(PlanetTargetComponent,
                    { target: `planet ${BATTERY}` });
                ship.components.set(MissionsComponent, new Map([['m', {
                    id: 'm', acceptedDay: 0, acceptedAt: BATTERY,
                    travelPlanet: null, returnPlanet: BATTERY,
                    cargoType: -1, cargoQty: 0, cargoLoaded: false,
                    travelDone: false, deadlineDay: null,
                }]]));
            }));
            step(180);
            expect(stellarHitsOn('player', BATTERY).length).toBe(0);
        });

    it('an ownerless point defense fires on a xenophobic hunter\'s '
        + 'PD-vulnerable hull, not on a lawful one or a player', async () => {
            await addShip('raider', CORSAIR, [3150, 0], npc(RAIDERS, 3));
            await addShip('patrol', CORSAIR, [3000, 150], npc(MERIDIAN, 3));
            await addShip('player', SKIFF, [2850, 0], player());
            step(180);
            expect(stellarHitsOn('raider', GOAL).length).toBeGreaterThan(0);
            expect(stellarHitsOn('patrol', GOAL).length).toBe(0);
            expect(stellarHitsOn('player', GOAL).length).toBe(0);
        });

    it('leaves a raider TRADER alone (it hunts nobody on sight) but '
        + 'not a raider hunter', async () => {
            await addShip('trader', CORSAIR, [3150, 0], npc(RAIDERS, 1));
            step(120);
            expect(stellarHitsOn('trader', GOAL).length).toBe(0);
        });

    describe('its shots and the ships in their way (reference "Planet fire '
        + 'and bystanders (stellarff)")', () => {
        const bystanders: Array<[string, string, (ship: Entity) => void]> = [
            ['a clean player', SKIFF, player()],
            ['a ship of its own government', CORSAIR, npc(MERIDIAN, 3)],
            ['an independent ship', CORSAIR, ship =>
                ship.components.set(NpcComponent,
                    { aiType: 1, nextDecision: Number.MAX_SAFE_INTEGER })],
        ];
        for (const [label, shipId, setup] of bystanders) {
            it(`fly through ${label} on the line of fire to its target`,
                async () => {
                    await addShip('raider', CORSAIR, [300, 0], npc(RAIDERS, 3));
                    await addShip('bystander', shipId, [150, 0], setup);
                    step(180);
                    expect(stellarHitsOn('raider', BATTERY).length)
                        .toBeGreaterThan(0);
                    expect(stellarHitsOn('bystander', BATTERY).length).toBe(0);
                });
        }

        // GUESS (stellar_shot.ts): unmeasured, the original always fired
        // at the nearer of two enemies and never missed it.
        it('fly through an enemy it is not firing at (a disabled raider '
            + 'in front of a live one)', async () => {
                const hulk = await addShip('hulk', CORSAIR, [150, 0],
                    npc(RAIDERS, 3));
                makeHulk(hulk, { armor: 100, armorRecharge: 0, shield: 0,
                    shieldRecharge: 0 });
                await addShip('raider', CORSAIR, [300, 0], npc(RAIDERS, 3));
                step(180);
                expect(stellarHitsOn('raider', BATTERY).length)
                    .toBeGreaterThan(0);
                expect(stellarHitsOn('hulk', BATTERY).length).toBe(0);
            });
    });

    it('never fires on a disabled ship', async () => {
        const raider = await addShip('raider', CORSAIR, [150, 0],
            npc(RAIDERS, 3));
        // A hulk stays disabled whatever its armor (npc_spawn_plugin.ts).
        makeHulk(raider, { armor: 100, armorRecharge: 0, shield: 0,
            shieldRecharge: 0 });
        step(180);
        expect(raider.components.has(DisabledComponent)).toBeTrue();
        expect(stellarHitsOn('raider', BATTERY).length).toBe(0);
    });

    describe('only when provoked (Flags2 0x0200)', () => {
        it('holds fire at a criminal player and at raiders', async () => {
            await addShip('player', SKIFF, [-3150, 0], player(ship =>
                ship.components.set(LegalRecordsComponent,
                    new Map([[CINDER, -500]]))));
            await addShip('raider', CORSAIR, [-3000, 150], npc(RAIDERS, 3));
            step(180);
            expect(stellarHitsOn('player', WATCH).length).toBe(0);
            expect(stellarHitsOn('raider', WATCH).length).toBe(0);
        });

        it('counts a player demanding tribute of it an enemy, and only '
            + 'while the demand stands', async () => {
                // The rule itself: a stellar with no defence fleet gives in
                // at the demand (DefenseFleetSystem), so the fight is read
                // off the DefenseFleet record directly.
                const demander = await addShip('player', SKIFF, [-3150, 0],
                    player());
                const watch = planet(WATCH);
                const watchData = await gameData.data.Planet.get(WATCH);
                const ctx = {
                    gameData, now: 0, systemId: CINDER,
                    getEntity: (uuid: string) => world.entities.get(uuid),
                };
                expect(isStellarEnemy('player', demander, watch, watchData,
                    ctx)).toBeFalse();
                watch.components.set(DefenseFleetComponent,
                    { demanders: ['player'], launched: 0, nextLaunch: 0 });
                expect(isStellarEnemy('player', demander, watch, watchData,
                    ctx)).toBeTrue();
            });
    });
});
