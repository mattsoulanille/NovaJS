import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { BOUNDARY, Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { MovementState, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { applyRoomRules, DEFAULT_ROOM_RULES, GovtComponent,
    spatialBroadphase } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { FormationComponent } from '../npc/index.js';
import { makeShip, OwnerComponent, TargetComponent, VulnerableToPD }
    from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import { invalidatePointDefenseIndex, WeaponEntries } from './fire_weapon_plugin.js';

/** A fixed LCG, so every run sees the same scenes. */
function lcg(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

function movementAt(x: number, y: number): MovementState {
    return {
        position: new Position(x, y),
        velocity: new Vector(0, 0),
        rotation: new Angle(0),
        accelerating: 0,
        turning: 0,
        turnBack: false,
    };
}

/** Runs its data inside a system, as WeaponsSystem runs a turret's choice. */
const InASystem = new EcsEvent<() => void>('InASystem');
const RunInASystem = new System({
    name: 'RunInASystem',
    events: [InASystem],
    args: [InASystem, SingletonComponent] as const,
    step: run => run(),
});

/**
 * A turret asks first whom each missile is flying at, out of an index kept for
 * the tick. What it shoots must stay what the plain look at every row finds
 * (spatialBroadphase off), and a missile given another target since the index
 * was built must not be passed over for its old one.
 */
describe('the point defense choice', () => {
    afterEach(() => {
        spatialBroadphase.enabled = true;
    });

    for (const rule of ['novajs', 'original'] as const) {
        it(`is the one a look at everything makes (${rule} rule)`, async () => {
            const gameData = await getSyntheticGameData();
            const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
                undefined, { npcs: false });
            applyRoomRules(world, { ...DEFAULT_ROOM_RULES, pointDefense: rule });
            await loadWeaponsGameData(world, [SYNTHETIC.weapons.pointDefense]);
            const turret = world.resources.get(WeaponEntries)!
                .getCached(SYNTHETIC.weapons.pointDefense)! as unknown as {
                    choosePointDefenseTarget(exitPoint: Position, source: string,
                        owner: string, firer: Entity): { uuid: string } | undefined,
                };
            const random = lcg(rule.length);
            const pick = <T>(list: readonly T[]) =>
                list[Math.floor(random() * list.length)];
            // At the edge of the system, so that reach wraps around it.
            const place = () => movementAt(BOUNDARY + (random() - 0.5) * 500,
                (random() - 0.5) * 500);

            // Three flocks of three, and a loner.
            const ships = Array.from({ length: 10 }, (_, i) => `ship-${i}`);
            for (const [i, uuid] of ships.entries()) {
                const ship = makeShip(await gameData.data.Ship.get(
                    i % 2 ? SYNTHETIC.ships.skiff : SYNTHETIC.ships.warden));
                ship.components.set(MultiplayerData, { owner: 'server' });
                if (i % 3 === 0) {
                    ship.components.set(GovtComponent,
                        { id: SYNTHETIC.govts.raiders });
                } else {
                    ship.components.set(FormationComponent,
                        { leader: `ship-${i - i % 3}`, slot: i % 3 - 1 });
                }
                await completeEntity(world, ship);
                ship.components.set(MovementStateComponent, place());
                world.entities.set(uuid, ship);
            }
            world.step();

            const choices = () => ships.map(uuid => {
                const ship = world.entities.get(uuid)!;
                return turret.choosePointDefenseTarget(ship.components
                    .get(MovementStateComponent)!.position, uuid, uuid, ship)?.uuid;
            });
            const addMissile = (uuid: string, movement: MovementState,
                owner: string, target?: { target: string | undefined }) => {
                const missile = new Entity(uuid)
                    .addComponent(MovementStateComponent, movement)
                    .addComponent(VulnerableToPD, undefined)
                    .addComponent(OwnerComponent, { owner });
                if (target) {
                    missile.components.set(TargetComponent, target);
                }
                world.entities.set(uuid, missile);
            };

            world.addSystem(RunInASystem);
            const inASystem = (run: () => void) =>
                world.emitNow(InASystem, run, ['singleton']);
            /** The quick choices, checked against a look at everything. */
            const check = (context: string) => {
                spatialBroadphase.enabled = true;
                const quick = choices();
                spatialBroadphase.enabled = false;
                expect(quick).withContext(context).toEqual(choices());
                spatialBroadphase.enabled = true;
                return quick;
            };

            const chosen: (string | undefined)[] = [];
            for (let n = 0; n < 200; n++) {
                for (let i = 0; i < 12; i++) {
                    addMissile(`m${i}`, place(), pick(ships), random() < 0.9
                        ? { target: random() < 0.9 ? pick(ships) : undefined }
                        : undefined);
                }
                invalidatePointDefenseIndex(world);
                chosen.push(...check(`scene ${n}`));
                // In a system's run the rows are kept by target: with what is
                // fired, taken away and led elsewhere meanwhile, and with what
                // another system does to a target in its turn.
                inASystem(() => {
                    chosen.push(...check(`scene ${n}, in a system`));
                    for (let i = 12; i < 16; i++) {
                        addMissile(`m${i}`, place(), pick(ships),
                            { target: pick(ships) });
                    }
                    world.entities.delete(`m${n % 12}`);
                    check(`scene ${n}, more missiles`);
                    const led = world.entities.get(pick(ships))!;
                    const formation = led.components.get(FormationComponent);
                    led.components.set(FormationComponent,
                        { leader: pick(ships), slot: 0 });
                    check(`scene ${n}, another leader`);
                    if (formation) {
                        led.components.set(FormationComponent, formation);
                    } else {
                        led.components.delete(FormationComponent);
                    }
                    check(`scene ${n}, the old leader`);
                    inASystem(() => {
                        for (let i = 0; i < 16; i += 3) {
                            const lock = world.entities.get(`m${i}`)
                                ?.components.get(TargetComponent);
                            if (lock) {
                                lock.target = pick(ships);
                            }
                        }
                    });
                    check(`scene ${n}, other targets`);
                });
                for (let i = 0; i < 16; i++) {
                    world.entities.delete(`m${i}`);
                }
            }
            expect(chosen.filter(c => c?.startsWith('m')).length)
                .toBeGreaterThan(200);
            expect(chosen).toContain(undefined);

            // Later in the tick the same missile turns on the flock's leader,
            // whom ship-1 covers under either rule.
            spatialBroadphase.enabled = true;
            const { x, y } = world.entities.get('ship-1')!.components
                .get(MovementStateComponent)!.position;
            for (const lock of ['ship-9', undefined]) {
                addMissile('late', movementAt(x, y + 5), 'ship-9',
                    lock ? { target: lock } : undefined);
                invalidatePointDefenseIndex(world);
                expect(choices()[1]).not.toBe('late');
                world.entities.get('late')!.components
                    .set(TargetComponent, { target: 'ship-0' });
                expect(choices()[1]).toBe('late');
                world.entities.delete('late');
            }
        }, 60000);
    }
});
