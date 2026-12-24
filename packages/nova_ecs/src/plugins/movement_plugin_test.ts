import 'jasmine';
import { v4 } from 'uuid';
import { Angle } from '../datatypes/angle.js';
import { Position } from '../datatypes/position.js';
import { Vector, VectorLike } from '../datatypes/vector.js';
import { Entity } from '../entity.js';
import { System } from '../system.js';
import { World } from '../world.js';
import { approachVec, MovementPhysicsComponent, MovementPlugin, MovementPredictor, MovementStateComponent, MovementSystem, MovementTimeLimitResource, MovementType, teleport } from './movement_plugin.js';
import { DeltaResource } from './delta_plugin.js';
import { TimePlugin } from './time_plugin.js';

/** Vector's arithmetic, step by step: MovementSystem takes a subclass through
 * the vector operations and a plain Vector through the same in numbers. */
class StepwiseVector extends Vector {
    protected override factory(x: number, y: number): this {
        return new StepwiseVector(x, y) as this;
    }
}

describe('Movement Plugin', () => {
    let world: World;
    let clock: jasmine.Clock;
    beforeEach(() => {
        clock = jasmine.clock();
        clock.install();
        clock.mockDate(new Date(100));

        world = new World();
        world.addPlugin(TimePlugin);
        world.addPlugin(MovementPlugin);
    });

    afterEach(() => {
        clock.uninstall();
    });

    it('moves INERTIALESS bodies as the vector operations do, to the bit', () => {
        let seed = 7;
        const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)]!;
        const add = (velocity: Vector, angle: number, speed: number | undefined,
            physics: object, turning: number, accelerating: number) => {
            const state = {
                position: new Position(0, 0), rotation: new Angle(angle),
                turnBack: false, turning, accelerating, velocity,
                targetSpeed: speed,
            };
            world.entities.set(v4(), new Entity()
                .addComponent(MovementStateComponent, state)
                .addComponent(MovementPhysicsComponent, {
                    acceleration: 0, maxVelocity: 0, turnRate: 0,
                    movementType: MovementType.INERTIALESS, ...physics,
                }));
            return state;
        };
        const pairs = [];
        for (let i = 0; i < 300; i++) {
            const angle = pick(0, Math.PI / 2, random() * 6);
            const speed = pick(0, random() * 900);
            const heading = new Angle(angle).getUnitVector().scale(speed);
            // Along its heading, pushed, nudged, or anywhere.
            const { x, y } = pick(heading, heading.scale(1 + random()),
                heading.add(new Vector(random() * 0.1, 0)), new Vector(0, 0),
                new Vector(random() * 900 - 450, random() * 900 - 450));
            const args = [angle, pick(undefined, speed), {
                acceleration: pick(0, 45, 600, 1e5),
                maxVelocity: pick(speed, 300, 2000), turnRate: random() * 3,
            }, pick(0, 0, 1, -1), pick(0, 1)] as const;
            pairs.push([add(new Vector(x, y), ...args),
                add(new StepwiseVector(x, y), ...args)]);
        }
        for (let tick = 0; tick < 40; tick++) {
            for (const [, stepwise] of pairs) {
                const { x, y } = stepwise!.velocity;
                stepwise!.velocity = new StepwiseVector(x, y);
            }
            clock.tick(tick % 3 ? 16 : 33);
            world.step();
            for (const [plain, stepwise] of pairs) {
                for (const key of ['position', 'velocity'] as const) {
                    if (!Object.is(plain![key].x, stepwise![key].x)
                        || !Object.is(plain![key].y, stepwise![key].y)) {
                        fail(`tick ${tick}: ${key} ${JSON.stringify(plain)} `
                            + `for ${JSON.stringify(stepwise)}`);
                        return;
                    }
                }
            }
        }
        expect(pairs.some(([plain]) => plain!.position.x !== 0)).toBeTrue();
    });

    it('updates position', () => {
        const velocity = new Vector(10, -7);

        world.entities.set(v4(), new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(0, 0),
                accelerating: 0,
                rotation: new Angle(0),
                turnBack: false,
                turning: 0,
                velocity,
            })
            .addComponent(MovementPhysicsComponent, {
                acceleration: 100,
                maxVelocity: 500,
                turnRate: 50,
                movementType: MovementType.INERTIAL,
            }));


        const positions: Position[] = [];
        const reportSystem = new System({
            name: 'ReportSystem',
            args: [MovementStateComponent],
            step: (state) => {
                // Copy the position since it's a draft. scale() is typed
                // as returning `this`, so the copy is already a Position.
                positions.push(state.position.scale(1));
            },
            after: [MovementSystem],
        });
        world.addSystem(reportSystem);

        world.step();
        clock.tick(1000);
        world.step();

        expect(positions).toEqual([
            Position.fromVectorLike(velocity.scale(0)),
            Position.fromVectorLike(velocity.scale(1)),
        ]);
    });

    it('updates velocity', () => {
        const rotation = new Angle(Math.PI / 4);
        world.entities.set(v4(), new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(0, 0),
                accelerating: 1,
                rotation: rotation,
                turnBack: false,
                turning: 0,
                velocity: new Vector(0, 0),
            })
            .addComponent(MovementPhysicsComponent, {
                acceleration: 100,
                maxVelocity: 500,
                turnRate: 50,
                movementType: MovementType.INERTIAL,
            }));


        const velocities: Vector[] = [];
        const reportSystem = new System({
            name: 'ReportSystem',
            args: [MovementStateComponent],
            step: (state) => {
                // Copy the position since it's a draft
                velocities.push(state.velocity.scale(1));
            },
            after: [MovementSystem],
        });
        world.addSystem(reportSystem);

        world.step();
        clock.tick(1000);
        world.step();

        // Inverted clock angles. See ../dataTypes/angle.ts.
        expect(velocities).toEqual([
            new Vector(0, 0),
            new Vector(100 * Math.sin(rotation.angle), -100 * Math.cos(rotation.angle))
        ]);
    });

    it('updates rotation', () => {
        world.entities.set(v4(), new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(0, 0),
                accelerating: 1,
                rotation: new Angle(0),
                turnBack: false,
                turning: 1,
                velocity: new Vector(0, 0),
            })
            .addComponent(MovementPhysicsComponent, {
                acceleration: 100,
                maxVelocity: 500,
                turnRate: 50,
                movementType: MovementType.INERTIAL,
            }));


        const rotations: number[] = [];
        const reportSystem = new System({
            name: 'ReportSystem',
            args: [MovementStateComponent],
            step: (state) => {
                // Copy the position since it's a draft
                rotations.push(state.rotation.angle);
            },
            after: [MovementSystem],
        });
        world.addSystem(reportSystem);

        world.step();
        clock.tick(1000);
        world.step();

        expect(rotations).toEqual([
            0,
            new Angle(50).angle,
        ]);
    });

    it('sends a movement delta when an entity teleports', () => {
        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected delta maker resource');
        }

        const entity = new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(0, 0),
                accelerating: 0,
                rotation: new Angle(0),
                turnBack: false,
                turning: 0,
                velocity: new Vector(10, 0),
            });

        // First delta establishes the baseline state.
        expect(deltaMaker.getDelta(entity)?.componentStates
            ?.has(MovementStateComponent.name)).toBe(true);

        // getDelta redrafts components, so re-get the state each time.
        const state = () => entity.components.get(MovementStateComponent)!;

        // Predictable drift does not produce a delta.
        state().position = new Position(10, 0);
        expect(deltaMaker.getDelta(entity)).toBeUndefined();

        // A teleport does.
        teleport(state(), new Position(-500, 300));
        const delta = deltaMaker.getDelta(entity);
        const sent = delta?.componentDeltas?.get(MovementStateComponent.name) as
            { position: { x: number, y: number } } | undefined;
        expect(sent?.position).toEqual(jasmine.objectContaining({ x: -500, y: 300 }));

        // And the next unchanged frame is quiet again.
        state().position = new Position(-490, 300);
        expect(deltaMaker.getDelta(entity)).toBeUndefined();
    });

    // MovementTimeLimitResource exists for wall-clock display worlds
    // (nova's MovementExtrapolationPlugin). Simulation worlds never set
    // it; every spec above runs without it, pinning that its absence
    // changes nothing.
    it('clamps a single step to MovementTimeLimitResource.maxDeltaMs', () => {
        world.resources.set(MovementTimeLimitResource, {
            enabled: true,
            maxDeltaMs: 100,
        });
        const velocity = new Vector(10, 0);
        const uuid = v4();
        world.entities.set(uuid, new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(0, 0),
                accelerating: 0,
                rotation: new Angle(0),
                turnBack: false,
                turning: 0,
                velocity,
            })
            .addComponent(MovementPhysicsComponent, {
                acceleration: 100,
                maxVelocity: 500,
                turnRate: 50,
                movementType: MovementType.INERTIAL,
            }));

        world.step();
        // A stalled clock (system suspend, debugger pause): only
        // maxDeltaMs of it may be integrated.
        clock.tick(10_000);
        world.step();

        const state = world.entities.get(uuid)!
            .components.get(MovementStateComponent)!;
        expect(state.position.x).toBeCloseTo(10 * 0.1, 5);
        expect(state.position.y).toBeCloseTo(0, 5);
    });

    it('skips movement while MovementTimeLimitResource is disabled', () => {
        world.resources.set(MovementTimeLimitResource, {
            enabled: false,
            maxDeltaMs: 100,
        });
        const uuid = v4();
        world.entities.set(uuid, new Entity()
            .addComponent(MovementStateComponent, {
                position: new Position(5, 6),
                accelerating: 1,
                rotation: new Angle(0),
                turnBack: false,
                turning: 1,
                velocity: new Vector(10, 0),
            })
            .addComponent(MovementPhysicsComponent, {
                acceleration: 100,
                maxVelocity: 500,
                turnRate: 50,
                movementType: MovementType.INERTIAL,
            }));

        world.step();
        clock.tick(1000);
        world.step();

        const state = world.entities.get(uuid)!
            .components.get(MovementStateComponent)!;
        expect(state.position.x).toBe(5);
        expect(state.position.y).toBe(6);
        expect(state.rotation.angle).toBe(0);
    });

    // A display world's freshly-synced entities (skipUuids) are drawn where
    // their snapshot put them — advanced only by the snapshot's staleness
    // (syncedLeadMs), never by the frame's own wall-clock delta.
    it('advances skipped entities by syncedLeadMs instead of the frame delta', () => {
        const limit: { enabled: boolean, maxDeltaMs: number,
            skipUuids?: Set<string>, syncedLeadMs?: number } = {
            enabled: true, maxDeltaMs: 100,
        };
        world.resources.set(MovementTimeLimitResource, limit);
        const synced = v4();
        const unsynced = v4();
        for (const uuid of [synced, unsynced]) {
            world.entities.set(uuid, new Entity()
                .addComponent(MovementStateComponent, {
                    position: new Position(0, 0),
                    accelerating: 0,
                    rotation: new Angle(0),
                    turnBack: false,
                    turning: 0,
                    velocity: new Vector(10, 0),
                })
                .addComponent(MovementPhysicsComponent, {
                    acceleration: 100,
                    maxVelocity: 500,
                    turnRate: 50,
                    movementType: MovementType.INERTIAL,
                }));
        }
        const x = (uuid: string) => world.entities.get(uuid)!
            .components.get(MovementStateComponent)!.position.x;

        world.step();
        limit.skipUuids = new Set([synced]);
        // On time: the plain skip.
        limit.syncedLeadMs = 0;
        clock.tick(40);
        world.step();
        expect(x(synced)).toBe(0);
        expect(x(unsynced)).toBeCloseTo(10 * 0.04, 5);

        // Stale by 25 ms: the synced entity catches up by exactly that,
        // whatever the frame's own delta was.
        limit.syncedLeadMs = 25;
        clock.tick(40);
        world.step();
        expect(x(synced)).toBeCloseTo(10 * 0.025, 5);
        expect(x(unsynced)).toBeCloseTo(10 * 0.08, 5);

        // ...and still within maxDeltaMs.
        limit.syncedLeadMs = 10_000;
        clock.tick(16);
        world.step();
        expect(x(synced)).toBeCloseTo(10 * (0.025 + 0.1), 5);
    });

    // The display's predictor hook (nova's local turn prediction): around
    // its ONE entity's integration on every step, the skipped synced steps
    // too; frozen while prediction is off; nobody else's step.
    it('calls MovementTimeLimitResource.predictor around its entity only', () => {
        const calls: string[] = [];
        const predicted = v4();
        const other = v4();
        const limit: { enabled: boolean, maxDeltaMs: number,
            skipUuids?: Set<string>, syncedLeadMs?: number,
            predictor?: MovementPredictor } = {
            enabled: true, maxDeltaMs: 100,
            predictor: {
                uuid: predicted,
                before(state, synced) {
                    calls.push(`before ${synced} ${state.rotation.angle.toFixed(3)}`);
                    // It may set the controlled state the step then uses.
                    state.turning = 1;
                },
                after(state, _physics, frameTime, synced) {
                    calls.push(`after ${synced} ${state.rotation.angle.toFixed(3)} ${frameTime.delta_ms}`);
                },
                freeze() {
                    calls.push('freeze');
                },
            },
        };
        world.resources.set(MovementTimeLimitResource, limit);
        for (const uuid of [predicted, other]) {
            world.entities.set(uuid, new Entity()
                .addComponent(MovementStateComponent, {
                    position: new Position(0, 0), accelerating: 0,
                    rotation: new Angle(0), turnBack: false, turning: 0,
                    velocity: new Vector(0, 0),
                })
                .addComponent(MovementPhysicsComponent, {
                    acceleration: 100, maxVelocity: 500, turnRate: 1,
                    movementType: MovementType.INERTIAL,
                }));
        }
        const rotation = (uuid: string) => world.entities.get(uuid)!
            .components.get(MovementStateComponent)!.rotation.angle;

        world.step();
        calls.length = 0;
        clock.tick(50);
        world.step();
        expect(calls).toEqual(['before false 0.000', 'after false 0.050 50']);
        expect(rotation(predicted)).toBeCloseTo(0.05, 6);
        expect(rotation(other)).toBe(0);

        // Synced (skipped, no lead): still called, with the frame's time.
        calls.length = 0;
        limit.skipUuids = new Set([predicted]);
        clock.tick(20);
        world.step();
        expect(calls).toEqual(['before true 0.050', 'after true 0.050 20']);

        // Prediction off.
        calls.length = 0;
        limit.enabled = false;
        clock.tick(20);
        world.step();
        expect(calls).toEqual(['freeze']);
    });

    it('approachVec approaches a target vector', () => {
        // 3,4,5 triangle for nice numbers
        const current = new Vector(1, 1);
        const target = current.add(new Vector(3, 4).scale(4));

        const res = approachVec(target, current, 5 * 2);
        const expected = current.add(new Vector(3, 4).scale(2));
        expect(res.x).toBeCloseTo(expected.x);
        expect(res.y).toBeCloseTo(expected.y);
    });
});
