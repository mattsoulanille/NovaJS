import 'jasmine';
import { getDefaultShipData, getDefaultShipPhysics, ShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementPhysicsComponent, MovementPlugin, MovementStateComponent,
    MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { TimePlugin, TimeResource, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { getDefaultCloakData } from 'novadatainterface/cloak_data';
import { SIMULATION_STEP_MS } from '../make_system.js';
import {
    BayFighterComponent, CloakActiveComponent, CloakComponent,
    DisabledComponent, ShipDataComponent, ShipPhysicsComponent,
} from '../ship/index.js';
import {
    clearLostLeader, LOST_LEADER_HALT_DELAY_MS, LOST_LEADER_REJOIN_DELAY_MS,
    LOST_LEADER_SIGHT_RANGE, lostLeaderGoal,
} from './lost_leader.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';
import { FormationSystem } from './npc_formation_system.js';

/**
 * Reference "A deviceless escort following a cloaked leader (cloakfollow)":
 * a follower with no cloaking device loses its cloaked leader 1.85 s after
 * the cloak, brakes where it is, sits while the leader stays within 365 px
 * and, whenever the leader is farther, flies to where it sees it and stops
 * there; the leader decloaking brings it back to formation 1.25 s later.
 */

const at = (x: number, y: number) => ({ x, y });
const body = (x: number, y: number, vx = 0, vy = 0) =>
    ({ position: at(x, y), velocity: at(vx, vy) });

describe('lostLeaderGoal', () => {
    const npc = (): NpcState => ({ aiType: 3 });

    it('keeps formation until the halt delay, then brakes where it is',
        () => {
            const state = npc();
            const follower = body(0, 0, 0, 100);
            const leader = body(0, 60, 0, 100);
            expect(lostLeaderGoal(state, 1000, true, true, follower, leader,
                200)).toBeUndefined();
            expect(state.leaderCloakedAt).toBe(1000);
            expect(lostLeaderGoal(state, 1000 + LOST_LEADER_HALT_DELAY_MS - 1,
                true, true, follower, leader, 200)).toBeUndefined();
            // 100 px/s braked at 200 px/s²: 25 px on.
            expect(lostLeaderGoal(state, 1000 + LOST_LEADER_HALT_DELAY_MS,
                true, true, follower, leader, 200)).toEqual(at(0, 25));
        });

    it('holds its point while the leader is within sight range, and chases '
        + 'it once it is farther, until the halt delay after it came back '
        + 'within range (reference fastlead)', () => {
            const state = npc();
            const follower = body(0, 0);
            lostLeaderGoal(state, 0, true, true, follower, body(0, 50), 100);
            lostLeaderGoal(state, LOST_LEADER_HALT_DELAY_MS, true, true,
                follower, body(0, 50), 100);
            expect(state.leaderCloakedAt).toBeUndefined();
            // 14 s with the leader 300 px off: never moves.
            expect(lostLeaderGoal(state, 15_000, true, true, follower,
                body(0, LOST_LEADER_SIGHT_RANGE - 65), 100)).toEqual(at(0, 0));
            // Seen: the point is the leader, its velocity fed forward.
            expect(lostLeaderGoal(state, 16_000, true, true, follower,
                body(0, LOST_LEADER_SIGHT_RANGE + 1, 0, 132), 100))
                .toEqual({ x: 0, y: LOST_LEADER_SIGHT_RANGE + 1, vx: 0,
                    vy: 132 });
            expect(state.leaderCloakedAt).toBe(16_000);
            // Back within range, it still chases (the leader, wherever it
            // is now) until the halt delay after it last saw it...
            expect(lostLeaderGoal(state,
                16_000 + LOST_LEADER_HALT_DELAY_MS - 1, true, true,
                body(0, 300, 0, 262), body(0, 450, 0, 132), 100))
                .toEqual({ x: 0, y: 450, vx: 0, vy: 132 });
            // ...then brakes to a halt where it is: 262 px/s at 100 px/s²,
            // 343.22 px on.
            const halt = lostLeaderGoal(state,
                16_000 + LOST_LEADER_HALT_DELAY_MS, true, true,
                body(0, 300, 0, 262), body(0, 460, 0, 132), 100)!;
            expect(halt.x).toBe(0);
            expect(halt.y).toBeCloseTo(300 + 262 * 262 / 200, 6);
            expect(halt.vx).toBeUndefined();
            expect(state.leaderCloakedAt).toBeUndefined();
            // And holds it while the leader stays in range.
            expect(lostLeaderGoal(state, 30_000, true, true,
                body(0, 600), body(0, 700), 100)).toEqual(halt);
        });

    it('holds the point the rejoin delay after the leader decloaks, then '
        + 'forgets it', () => {
            const state = npc();
            lostLeaderGoal(state, 0, true, true, body(0, 0), body(0, 50), 100);
            const goal = lostLeaderGoal(state, LOST_LEADER_HALT_DELAY_MS, true,
                true, body(0, 0), body(0, 50), 100);
            expect(lostLeaderGoal(state, 5000, true, false, body(0, 0),
                body(0, 50), 100)).toEqual(goal);
            expect(lostLeaderGoal(state, 5000 + LOST_LEADER_REJOIN_DELAY_MS - 1,
                true, false, body(0, 0), body(0, 50), 100)).toEqual(goal);
            expect(lostLeaderGoal(state, 5000 + LOST_LEADER_REJOIN_DELAY_MS,
                true, false, body(0, 0), body(0, 50), 100)).toBeUndefined();
            expect(state).toEqual({ aiType: 3 });
        });

    it('a leader that decloaks before the halt never loses the follower',
        () => {
            const state = npc();
            lostLeaderGoal(state, 0, true, true, body(0, 0), body(0, 50), 100);
            expect(lostLeaderGoal(state, 1000, true, false, body(0, 0),
                body(0, 50), 100)).toBeUndefined();
            expect(state).toEqual({ aiType: 3 });
        });

    it('does nothing for a follower the rule does not cover', () => {
        const state: NpcState = { aiType: 3, leaderCloakedAt: 0,
            lostGoalX: 1, lostGoalY: 2 };
        expect(lostLeaderGoal(state, 9000, false, true, body(0, 0),
            body(0, 900), 100)).toBeUndefined();
        expect(state).toEqual({ aiType: 3 });
        clearLostLeader(state);
        expect(state).toEqual({ aiType: 3 });
    });
});

// --- FormationSystem: the whole flock -------------------------------------

const LEADER = 'leader';

function hull(): ShipData {
    return {
        ...getDefaultShipData(),
        spriteFrameWidth: 24,
        physics: {
            ...getDefaultShipPhysics(), speed: 260, acceleration: 250,
            turnRate: 2 * Math.PI,
        },
    };
}

function ship(position: Position, velocity = new Vector(0, 0)): Entity {
    const data = hull();
    const entity = new Entity();
    entity.components.set(ShipDataComponent, data);
    entity.components.set(ShipPhysicsComponent, data.physics);
    entity.components.set(MovementPhysicsComponent, {
        acceleration: data.physics.acceleration,
        maxVelocity: data.physics.speed,
        movementType: MovementType.INERTIAL,
        turnRate: data.physics.turnRate,
    });
    entity.components.set(MovementStateComponent, {
        accelerating: 0, position, rotation: new Angle(Math.PI / 2),
        turnBack: false, turning: 0, velocity,
    });
    return entity;
}

/** A leader coasting along +y at `speed` (no engine: it keeps its
 * velocity) with two escorts, `device` saying whether they carry a
 * cloaking device. */
async function flock(speed: number, device = false) {
    const world = new World('lost leader test');
    await world.addPlugin(TimePlugin);
    useFixedTimestep(world, SIMULATION_STEP_MS);
    await world.addPlugin(MovementPlugin);
    for (const component of [FormationComponent, ShipDataComponent,
        ShipPhysicsComponent, BayFighterComponent, DisabledComponent,
        NpcComponent, CloakComponent, CloakActiveComponent]) {
        world.addComponent(component);
    }
    world.addSystem(FormationSystem);
    const leader = ship(new Position(0, 0), new Vector(0, speed));
    // A huge top speed so the coast is never clamped.
    leader.components.get(MovementPhysicsComponent)!.maxVelocity = 1e6;
    world.entities.set(LEADER, leader);
    for (const slot of [0, 1]) {
        const escort = ship(new Position(40 * slot - 20, -60),
            new Vector(0, speed));
        escort.components.set(FormationComponent, { leader: LEADER, slot });
        escort.components.set(NpcComponent, { aiType: 3 });
        if (device) {
            escort.components.set(CloakComponent,
                { ...getDefaultCloakData(), canCloak: true, isCloak: true });
        }
        world.entities.set(`escort-${slot}`, escort);
    }
    return world;
}

function stepSeconds(world: World, seconds: number,
    each?: (time: number) => void) {
    for (let i = 0; i < seconds * 1000 / SIMULATION_STEP_MS; i++) {
        world.step();
        each?.(world.resources.get(TimeResource)!.time);
    }
}

function state(world: World, uuid: string) {
    const { position, velocity } = world.entities.get(uuid)!
        .components.get(MovementStateComponent)!;
    return { x: position.x, y: position.y, speed: velocity.length };
}

function setCloak(world: World, active: boolean) {
    world.entities.get(LEADER)!.components.set(CloakActiveComponent,
        { active });
}

describe('FormationSystem with a cloaked leader (reference cloakfollow)',
    () => {
        it('a deviceless escort halts 1.85 s after the cloak and then hops '
            + 'after a slow leader, resting on the leader\'s own track',
            async () => {
                const world = await flock(44);
                stepSeconds(world, 5);
                setCloak(world, true);
                stepSeconds(world, 1.5);
                // Still in formation 1.5 s in: moving with the leader.
                expect(state(world, 'escort-0').speed).toBeCloseTo(44, 0);
                stepSeconds(world, 3);
                // Lost: braked to a stop.
                expect(state(world, 'escort-0').speed).toBeLessThan(2);
                // Over 40 s: it rests again and again, each rest on the
                // leader's track (x = 0), never farther behind than the sight
                // range plus the lead and a stop.
                const rests: number[] = [];
                let resting = true;
                stepSeconds(world, 40, (time) => {
                    const escort = state(world, 'escort-0');
                    const leader = state(world, LEADER);
                    expect(leader.y - escort.y).toBeLessThan(
                        LOST_LEADER_SIGHT_RANGE + 100);
                    if (escort.speed < 1 && !resting) {
                        rests.push(time);
                        expect(Math.abs(escort.x)).toBeLessThan(13);
                    }
                    resting = escort.speed < 1;
                });
                expect(rests.length).toBeGreaterThanOrEqual(3);
            });

        it('an escort WITH a cloaking device keeps its slot', async () => {
            const world = await flock(132, true);
            stepSeconds(world, 5);
            setCloak(world, true);
            stepSeconds(world, 10);
            const escort = state(world, 'escort-0');
            const leader = state(world, LEADER);
            expect(Math.hypot(escort.x - leader.x, escort.y - leader.y))
                .toBeLessThan(80);
            expect(escort.speed).toBeCloseTo(132, 0);
        });

        it('sits out a leader that stops within sight range, and comes for '
            + 'one that stops beyond it', async () => {
                const world = await flock(0);
                stepSeconds(world, 5);
                setCloak(world, true);
                stepSeconds(world, 3);
                const before = state(world, 'escort-0');
                // The leader moves 250 px and stops.
                world.entities.get(LEADER)!.components.get(
                    MovementStateComponent)!.position = new Position(0, 250);
                stepSeconds(world, 14);
                const after = state(world, 'escort-0');
                expect(after.x).toBeCloseTo(before.x, 6);
                expect(after.y).toBeCloseTo(before.y, 6);
                // Now 700 px on: the escort chases it, loses it again the
                // halt delay after it came within range, and halts by it.
                world.entities.get(LEADER)!.components.get(
                    MovementStateComponent)!.position = new Position(0, 950);
                stepSeconds(world, 20);
                const there = state(world, 'escort-0');
                expect(there.speed).toBeLessThan(1);
                expect(Math.hypot(there.x, there.y - 950)).toBeLessThan(60);
            });

        it('chases a FAST leader up close every 8-10 s and rests behind it '
            + '(reference fastlead: 55-65 px at its closest, every 9.1 s)',
            async () => {
                const world = await flock(132);
                // The kit discs: Speed 600 (262 px/s), Accel 600.
                for (const slot of [0, 1]) {
                    const components = world.entities.get(`escort-${slot}`)!
                        .components;
                    const physics = components.get(ShipPhysicsComponent)!;
                    components.set(ShipPhysicsComponent,
                        { ...physics, speed: 262, acceleration: 102 });
                    const movement = components.get(MovementPhysicsComponent)!;
                    movement.maxVelocity = 262;
                    movement.acceleration = 102;
                }
                stepSeconds(world, 5);
                setCloak(world, true);
                stepSeconds(world, 4);
                const chases: number[] = [];
                const closests: number[] = [];
                let chasing = false;
                let closest = Infinity;
                stepSeconds(world, 45, (time) => {
                    const npc = world.entities.get('escort-0')!.components
                        .get(NpcComponent)!;
                    const escort = state(world, 'escort-0');
                    const leader = state(world, LEADER);
                    const gap = Math.hypot(leader.x - escort.x,
                        leader.y - escort.y);
                    const now = npc.lostGoalX !== undefined
                        && npc.leaderCloakedAt !== undefined;
                    if (now && !chasing) {
                        chases.push(time);
                    }
                    if (now) {
                        closest = Math.min(closest, gap);
                    } else if (chasing) {
                        closests.push(closest);
                        closest = Infinity;
                    }
                    chasing = now;
                    // Never left more than the sight range plus its
                    // run-up behind.
                    expect(gap).toBeLessThan(LOST_LEADER_SIGHT_RANGE + 200);
                });
                expect(chases.length).toBeGreaterThanOrEqual(4);
                for (let i = 1; i < chases.length; i++) {
                    expect(chases[i] - chases[i - 1]).toBeGreaterThan(7500);
                    expect(chases[i] - chases[i - 1]).toBeLessThan(10_500);
                }
                expect(closests.length).toBeGreaterThanOrEqual(3);
                for (const gap of closests) {
                    expect(gap).toBeLessThan(150);
                }
            });

        it('takes up formation again after the leader decloaks', async () => {
            const world = await flock(44);
            stepSeconds(world, 5);
            setCloak(world, true);
            stepSeconds(world, 15);
            setCloak(world, false);
            stepSeconds(world, 1);
            expect(world.entities.get('escort-0')!.components
                .get(NpcComponent)!.lostGoalX).toBeDefined();
            stepSeconds(world, 30);
            const npc = world.entities.get('escort-0')!.components
                .get(NpcComponent)!;
            expect(npc.lostGoalX).toBeUndefined();
            expect(npc.leaderCloakedAt).toBeUndefined();
            const escort = state(world, 'escort-0');
            const leader = state(world, LEADER);
            expect(Math.hypot(escort.x - leader.x, escort.y - leader.y))
                .toBeLessThan(80);
            expect(escort.speed).toBeCloseTo(44, 0);
        });
    });
