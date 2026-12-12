import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { BOUNDARY, Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import {
    MovementPhysicsComponent, MovementStateComponent, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { restoreWorld, snapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import {
    applySimulationInputs, SimulationInput,
} from '../../communication/simulation_input.js';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { ControlAction } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { prepareCarriedEntitiesForFreshWorld } from '../pilot/index.js';
import {
    AUTOPILOT_CANCEL_ACTIONS, AutopilotComponent, ControlledByComponent,
    PEER_LOCAL_COMPONENTS, PlayerShipSelector,
} from '../player/index.js';
import {
    DisabledComponent, ExplodingComponent, makeShip, ShipPhysicsComponent,
    unchargedTurnRate,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { AUTOPILOT_LAND_PRESS_TICKS, stoppableSpeed } from './autopilot_plugin.js';
import {
    LandEvent, LandingBlockedEvent, LandingClearedEvent, landingDistance,
    PlanetDataComponent, PlanetTargetComponent, STELLAR_CLEARANCE_RANGE,
    stellarApproachRange, stellarLandingRange,
} from './planet_plugin.js';

/**
 * The landing autopilot in the simulation (autopilot_plugin.ts), flown in
 * a real simulation world by ONE `autopilot` input record and nothing
 * else: the real ControlShipSystem steers, the real AttemptLandingSystem
 * decides the landing on the SQUARE zone. Port Amberline stands in for
 * every stellar, its sprite frame swapped for the size under test. (The
 * flight cases are the client autopilot's, which this replaces.)
 */
const PEER = 'autopilot peer';
const SHIP_UUID = 'autopilot ship';
const PORT = `planet ${SYNTHETIC.planets.port}`;

async function harness(frame: [number, number], shipId = SYNTHETIC.ships.skiff) {
    const gameData = await getSyntheticGameData();
    const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
        undefined, { npcs: false });
    const ship = makeShip(await gameData.data.Ship.get(shipId));
    ship.components.set(PlayerShipSelector, undefined);
    ship.components.set(ControlledByComponent, { peerId: PEER });
    await completeEntity(world, ship);
    world.entities.set(SHIP_UUID, ship);
    world.step();

    const planet = world.entities.get(PORT)!;
    planet.components.set(PlanetDataComponent, {
        ...planet.components.get(PlanetDataComponent)!,
        spriteFrameSize: frame,
    });
    return { world, ship, planet };
}

function input(world: World, ...inputs: SimulationInput[]) {
    applySimulationInputs(world, inputs, PEER);
}

function events(world: World) {
    const lands: string[] = [];
    const blocked: string[] = [];
    const cleared: string[] = [];
    world.events.get(LandEvent).subscribe(({ data }) => lands.push(data.uuid));
    world.events.get(LandingBlockedEvent).subscribe(({ data }) =>
        blocked.push(data.reason));
    world.events.get(LandingClearedEvent).subscribe(({ data }) =>
        cleared.push(data.kind));
    return { lands, blocked, cleared };
}

/** Steps with no input at all until a landing (or `maxTicks`). */
function fly(world: World, maxTicks: number) {
    const seen = events(world);
    let ticks = 0;
    for (; ticks < maxTicks && seen.lands.length === 0; ticks++) {
        world.step();
    }
    return { ...seen, ticks };
}

function placeShip(ship: ReturnType<typeof makeShip>, at: Position,
    velocity = new Vector(0, 0)) {
    const movement = ship.components.get(MovementStateComponent)!;
    movement.position = at;
    movement.velocity = velocity;
}

describe('the landing autopilot (simulation)', () => {
    /**
     * Matthew's Auroran Thunderforge as flown into Auroran LP V for
     * "Auroran 19: Observe Auroran Border" (nova:676), read off the live
     * player entity: Accel 101.9 px/s², top speed 165.6 px/s, and a turn
     * of 1.18 rad/s, so turning round to brake takes about 2.7 s.
     */
    const SLOW_TURNING_HULL = {
        acceleration: 101.88, maxVelocity: 165.6, turnRate: 1.178,
    };
    /** Stock inertialess hulls (base data): the nimble Vell-os Dart
     * (nova:173), the slow-turning Wraith Adult (nova:185) and the Raven
     * (nova:164). An inertialess hull keeps its speed until it brakes. */
    const DART = { acceleration: 225, maxVelocity: 270, turnRate: 5.236 };
    const WRAITH_ADULT = {
        acceleration: 79.2, maxVelocity: 153, turnRate: 1.5708,
    };
    const RAVEN = { acceleration: 63, maxVelocity: 101.25, turnRate: 2.0944 };
    const cases: Array<{
        name: string, frame: [number, number], offset: [number, number],
        inertialess?: boolean,
        physics?: typeof SLOW_TURNING_HULL,
        /** Engaged while flying ACROSS the line to the stellar at top
         * speed, rather than from rest. */
        flyingPast?: boolean,
        /** The client autopilot's ticks from the same start, flown the
         * same way (base b07585d2, one pump frame a tick, nose at 0): the
         * simulation's flight must be no slower. It flies the same path
         * and lands 5 ticks sooner (a press every 30 ticks, where the
         * client's 5-frame hold and 30-frame gap made it 36). */
        clientTicks: number,
    }> = [
        { name: 'a 17x31 station in a slow-turning heavy hull (Auroran LP V '
            + 'in a Thunderforge)', frame: [17, 31], offset: [-300, 150],
            physics: SLOW_TURNING_HULL, clientTicks: 697 },
        { name: 'a 17x31 station in a slow-turning heavy hull, from afar',
            frame: [17, 31], offset: [1400, -900],
            physics: SLOW_TURNING_HULL, clientTicks: 1260 },
        { name: 'a tiny 15x21 station, straight on',
            frame: [15, 21], offset: [0, 900], clientTicks: 668 },
        { name: 'a tiny 15x21 station, on the diagonal',
            frame: [15, 21], offset: [-700, -700], clientTicks: 711 },
        { name: 'a 17x31 station, inertialess',
            frame: [17, 31], offset: [600, -300], inertialess: true,
            clientTicks: 458 },
        { name: 'a big 325 px planet, on the diagonal',
            frame: [325, 325], offset: [1200, 1200], clientTicks: 984 },
        { name: 'a big 325 px planet, inertialess',
            frame: [325, 325], offset: [-1500, 200], inertialess: true,
            clientTicks: 812 },
        { name: 'a 250 px planet (window 435, clearance zone 249)',
            frame: [250, 250], offset: [1000, 0], clientTicks: 680 },
        { name: 'a 17x31 station in a Vell-os Dart flying past at top speed',
            frame: [17, 31], offset: [600, -300], inertialess: true,
            physics: DART, flyingPast: true, clientTicks: 319 },
        { name: 'a 17x31 station in a Wraith Adult flying past at top speed',
            frame: [17, 31], offset: [-200, 150], inertialess: true,
            physics: WRAITH_ADULT, flyingPast: true, clientTicks: 272 },
        { name: 'a 17x31 station in a Raven, from rest',
            frame: [17, 31], offset: [900, 400], inertialess: true,
            physics: RAVEN, clientTicks: 719 },
        { name: 'a 72 px planet from 4,700 px away',
            frame: [72, 72], offset: [4000, -2500], clientTicks: 2388 },
        { name: 'a 72 px planet from 4,200 px away, inertialess',
            frame: [72, 72], offset: [-3000, 3000], inertialess: true,
            clientTicks: 2024 },
        { name: 'a 72 px planet, flying past at top speed',
            frame: [72, 72], offset: [400, 300], flyingPast: true,
            clientTicks: 559 },
        { name: 'a 40 px planet in a Thunderforge flying past at top speed',
            frame: [40, 40], offset: [-500, 200], physics: SLOW_TURNING_HULL,
            flyingPast: true, clientTicks: 960 },
    ];
    for (const { name, frame, offset, inertialess, physics, flyingPast,
        clientTicks } of cases) {
        it(`lands on ${name}, from one input`, async () => {
            const { world, ship, planet } = await harness(frame);
            // Through ShipPhysicsComponent, the per-tick source: the
            // EffectiveMovementPhysicsSystem rewrites MovementPhysics from
            // it every tick.
            ship.components.set(ShipPhysicsComponent, {
                ...ship.components.get(ShipPhysicsComponent)!,
                ...(physics ? {
                    acceleration: physics.acceleration,
                    speed: physics.maxVelocity,
                    turnRate: physics.turnRate,
                } : {}),
                ...(inertialess ? { inertialess: true } : {}),
            });
            world.step();
            const flown = ship.components.get(MovementPhysicsComponent)!;
            if (physics) {
                expect(flown.turnRate)
                    .toBeCloseTo(unchargedTurnRate(physics.turnRate), 9);
            }
            expect(flown.movementType).toBe(inertialess
                ? MovementType.INERTIALESS : MovementType.INERTIAL);
            const centre = planet.components.get(MovementStateComponent)!
                .position;
            const movement = ship.components.get(MovementStateComponent)!;
            placeShip(ship, new Position(centre.x + offset[0],
                centre.y + offset[1]));
            // Pinned: a fresh ship's spawn heading is not (it comes out
            // of the world's genesis rolls).
            movement.rotation = new Angle(0);
            if (flyingPast) {
                // Nose (and velocity) square to the line to the stellar.
                const across = new Position(centre.x, centre.y)
                    .subtract(movement.position).angle.add(Math.PI / 2);
                movement.rotation = across;
                movement.velocity = across.getUnitVector()
                    .scale(flown.maxVelocity);
                movement.targetSpeed = flown.maxVelocity;
            }

            input(world, { kind: 'autopilot', target: PORT });
            expect(ship.components.get(PlanetTargetComponent)!.target)
                .withContext('the input selects the stellar').toBe(PORT);
            const { lands, ticks } = fly(world, 60 * 60);

            expect(lands).withContext(`after ${ticks} ticks`).toEqual([PORT]);
            expect(ticks).withContext('no slower than the client autopilot')
                .toBeLessThanOrEqual(clientTicks);
            const at = ship.components.get(MovementStateComponent)!;
            const range = stellarLandingRange(
                planet.components.get(PlanetDataComponent));
            expect(landingDistance(at.position.x - centre.x,
                at.position.y - centre.y)).toBeLessThanOrEqual(range);
            // The landing ended it (AutopilotLandedSystem).
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);
    }

    /**
     * The system is a torus (positions wrap over ±BOUNDARY): the
     * autopilot flies the short hop over the seam, as 'pointTo'
     * (Position.subtract) does (Matthew's playtest of the client one).
     */
    const seamCases: Array<{
        name: string, planetAt: [number, number], shipAt: [number, number],
        inertialess?: boolean,
    }> = [
        { name: 'across the x seam (ship past +x, planet inside -x)',
            planetAt: [-BOUNDARY + 150, 300],
            shipAt: [BOUNDARY - 350, 300] },
        { name: 'across the x seam the other way, inertialess',
            planetAt: [BOUNDARY - 120, -200],
            shipAt: [-BOUNDARY + 380, -200], inertialess: true },
        { name: 'across the y seam on the diagonal',
            planetAt: [400, BOUNDARY - 100],
            shipAt: [100, -BOUNDARY + 250] },
        { name: 'across both seams at the corner, inertialess',
            planetAt: [-BOUNDARY + 80, -BOUNDARY + 60],
            shipAt: [BOUNDARY - 300, BOUNDARY - 240], inertialess: true },
    ];
    for (const { name, planetAt, shipAt, inertialess } of seamCases) {
        it(`lands the short way ${name}`, async () => {
            const { world, ship, planet } = await harness([72, 72]);
            if (inertialess) {
                ship.components.set(ShipPhysicsComponent, {
                    ...ship.components.get(ShipPhysicsComponent)!,
                    inertialess: true,
                });
                world.step();
            }
            const planetMovement =
                planet.components.get(MovementStateComponent)!;
            planetMovement.position = new Position(...planetAt);
            placeShip(ship, new Position(...shipAt));
            const start = planetMovement.position.subtract(
                ship.components.get(MovementStateComponent)!.position).length;
            expect(start).toBeLessThan(600);

            input(world, { kind: 'autopilot', target: PORT });
            const { lands } = events(world);
            let farthest = start;
            let ticks = 0;
            for (; ticks < 30 * 60 && lands.length === 0; ticks++) {
                world.step();
                farthest = Math.max(farthest, planetMovement.position.subtract(
                    ship.components.get(MovementStateComponent)!.position)
                    .length);
            }
            expect(lands).withContext(`after ${ticks} ticks`).toEqual([PORT]);
            expect(farthest).toBeLessThan(start + 100);
            expect(ticks).toBeLessThan(30 * 30);
        }, 60_000);
    }

    it('approaches no faster than it can turn round and stop from', () => {
        expect(stoppableSpeed(100, 0, 200)).toBeCloseTo(200, 9);
        const turn = Math.PI / SLOW_TURNING_HULL.turnRate;
        const v = stoppableSpeed(SLOW_TURNING_HULL.acceleration, turn, 300);
        expect(v * turn + v * v / (2 * SLOW_TURNING_HULL.acceleration))
            .toBeCloseTo(300, 6);
        expect(v).toBeLessThan(Math.sqrt(2 * 101.88 * 300) / 2);
        expect(stoppableSpeed(100, 2, 0)).toBe(0);
        expect(stoppableSpeed(0, 2, 100)).toBe(0);
    });

    it('presses land at once from a corner of the square: the first press '
        + 'clears, the next lands', async () => {
        const { world, ship, planet } = await harness([40, 40]);
        const range = stellarLandingRange(
            planet.components.get(PlanetDataComponent));
        const centre = planet.components.get(MovementStateComponent)!.position;
        const corner = 0.85 * range;
        placeShip(ship, new Position(centre.x + corner, centre.y - corner));
        input(world, { kind: 'autopilot', target: PORT });
        const { lands, cleared, ticks } = fly(world, 120);
        expect(cleared).toEqual(['planet']);
        expect(lands).toEqual([PORT]);
        // Press, then the next one AUTOPILOT_LAND_PRESS_TICKS later.
        expect(ticks).toBe(AUTOPILOT_LAND_PRESS_TICKS + 2);
    }, 60_000);

    it('aims inside the 249 px clearance zone at a big planet whose window '
        + 'is wider', () => {
        const big = { ...getDefaultPlanetData(),
            spriteFrameSize: [250, 250] as [number, number] };
        expect(stellarLandingRange(big)).toBe(437);
        expect(stellarApproachRange(big)).toBe(STELLAR_CLEARANCE_RANGE);
        const small = { ...getDefaultPlanetData(),
            spriteFrameSize: [72, 72] as [number, number] };
        expect(stellarApproachRange(small)).toBe(126);
    });

    describe('ends', () => {
        async function flying() {
            const { world, ship, planet } = await harness([72, 72]);
            const centre = planet.components.get(MovementStateComponent)!
                .position;
            placeShip(ship, new Position(centre.x + 1500, centre.y + 800));
            input(world, { kind: 'autopilot', target: PORT });
            for (let i = 0; i < 60; i++) {
                world.step();
            }
            expect(ship.components.get(AutopilotComponent)?.target)
                .toBe(PORT);
            // Under way: it is steering.
            expect(ship.components.get(MovementStateComponent)!.turnTo)
                .toBeTruthy();
            return { world, ship, planet };
        }

        for (const action of [...AUTOPILOT_CANCEL_ACTIONS].sort()) {
            for (const state of ['start', false] as const) {
                it(`on the player's own '${action}' (${state})`, async () => {
                    const { world, ship } = await flying();
                    input(world, { kind: 'control', events: [{ action, state }] });
                    expect(ship.components.has(AutopilotComponent)).toBeFalse();
                    world.step();
                    expect(ship.components.has(AutopilotComponent)).toBeFalse();
                }, 60_000);
            }
        }

        for (const action of ['firePrimary', 'fireSecondary', 'nextTarget',
            'nextSecondary'] as ControlAction[]) {
            it(`not on '${action}': the player may fight on the way`,
                async () => {
                    const { world, ship } = await flying();
                    input(world, {
                        kind: 'control', events: [{ action, state: 'start' }],
                    });
                    world.step();
                    input(world, {
                        kind: 'control', events: [{ action, state: false }],
                    });
                    world.step();
                    expect(ship.components.get(AutopilotComponent)?.target)
                        .toBe(PORT);
                }, 60_000);
        }

        it('on the virtual joystick', async () => {
            const { world, ship } = await flying();
            input(world, { kind: 'analogControl', heading: 1, throttle: 0.5 });
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('on an `autopilot` null', async () => {
            const { world, ship } = await flying();
            input(world, { kind: 'autopilot', target: null });
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
            world.step();
            // The steering went with it: the keys (none) have the ship.
            const movement = ship.components.get(MovementStateComponent)!;
            expect(movement.turnTo).toBeNull();
            expect(movement.accelerating).toBe(0);
        }, 60_000);

        it('on an `autopilot` to something that is not a stellar here',
            async () => {
                const { world, ship } = await flying();
                input(world, { kind: 'autopilot', target: 'planet nova:9999' });
                expect(ship.components.has(AutopilotComponent)).toBeFalse();
                input(world, { kind: 'autopilot', target: SHIP_UUID });
                expect(ship.components.has(AutopilotComponent)).toBeFalse();
            }, 60_000);

        it('when the stellar leaves the world', async () => {
            const { world, ship } = await flying();
            world.entities.delete(PORT);
            world.step();
            world.step();
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('when the stellar is not a port: one press says so', async () => {
            const { world, ship, planet } = await harness([72, 72]);
            const data = planet.components.get(PlanetDataComponent)!;
            planet.components.set(PlanetDataComponent, {
                ...data, flags: { ...data.flags, canLand: false },
            });
            const centre = planet.components.get(MovementStateComponent)!
                .position;
            placeShip(ship, new Position(centre.x + 400, centre.y));
            input(world, { kind: 'autopilot', target: PORT });
            const { blocked, lands } = fly(world, 30 * 60);
            expect(lands).toEqual([]);
            expect(blocked).toEqual(['unlandable']);
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('when the ship is disabled', async () => {
            const { world, ship } = await flying();
            ship.components.set(DisabledComponent,
                { repairAt: null, hulk: true });
            world.step();
            world.step();
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('when the ship is exploding', async () => {
            const { world, ship } = await flying();
            // Dying: its death lands five seconds from now.
            ship.components.set(ExplodingComponent,
                world.resources.get(TimeResource)!.time + 5000);
            world.step();
            expect(world.entities.get(SHIP_UUID)!.components
                .has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('when the ship crosses into another system', async () => {
            const { ship } = await flying();
            prepareCarriedEntitiesForFreshWorld(ship, SHIP_UUID, [], 0);
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
        }, 60_000);

        it('only for the sender\'s own ship', async () => {
            const { world, ship } = await flying();
            applySimulationInputs(world,
                [{ kind: 'autopilot', target: null }], 'someone else');
            applySimulationInputs(world, [{
                kind: 'control',
                events: [{ action: 'accelerate', state: 'start' }],
            }], 'someone else');
            expect(ship.components.get(AutopilotComponent)?.target).toBe(PORT);
        }, 60_000);
    });

    it('is restored mid-flight by a rollback, and flies on identically',
        async () => {
            const { world, ship, planet } = await harness([72, 72]);
            const centre = planet.components.get(MovementStateComponent)!
                .position;
            placeShip(ship, new Position(centre.x - 2000, centre.y + 900));
            input(world, { kind: 'autopilot', target: PORT });
            for (let i = 0; i < 200; i++) {
                world.step();
            }
            const saved = snapshotWorld(world);
            const mid = ship.components.get(AutopilotComponent);
            expect(mid?.target).toBe(PORT);
            const run = () => {
                const hashes: string[] = [];
                for (let i = 0; i < 300; i++) {
                    world.step();
                    hashes.push(hashWorld(world, PEER_LOCAL_COMPONENTS).hash);
                }
                return hashes;
            };
            const first = run();
            // A player key mid-way, then the rollback undoes it.
            input(world, {
                kind: 'control',
                events: [{ action: 'turnLeft', state: 'start' }],
            });
            expect(ship.components.has(AutopilotComponent)).toBeFalse();
            restoreWorld(world, saved);
            const restoredShip = world.entities.get(SHIP_UUID)!;
            expect(restoredShip.components.get(AutopilotComponent))
                .toEqual(mid);
            expect(run()).toEqual(first);
        }, 60_000);
});
