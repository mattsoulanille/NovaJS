import 'jasmine';
import {
    ArmorComponent, CloakActiveComponent, DisabledComponent, ShieldComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import {
    MovementStateComponent, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import {
    restoreWireWorldSnapshot, restoreWorld, snapshotWorld, wireSnapshotWorld,
    WireWorldSnapshot,
} from 'nova_ecs/plugins/snapshot_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { DeltaFrameEncoder, EntityFrame } from '../../communication/simulation_frame.js';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import { applySetTarget, styleForTarget } from '../combat/index.js';
import {
    CollisionEvent, deriveEntityComponents, HitboxHullComponent,
    ProjectileComponent, SystemIdResource,
} from '../core/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import { NpcComponent } from '../npc/index.js';
import {
    ActiveMission, ControlledByComponent, GOAL_DESTROY,
    MissionsComponent,
    MissionShipComponent, PendingMissionJumpComponent, ShipObjective,
    swornFoeOf,
} from '../player/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    ArrivalBrakeComponent, HYPERSPACE_ARRIVAL_BRAKE_MS,
    HYPERSPACE_ARRIVAL_SPEED,
} from '../travel/index.js';
import {
    getShipMovementPhysics, makeShip, ShipDataComponent, ShipPhysicsComponent,
    TargetComponent,
} from '../ship/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { buildMissionShipSpawns } from './mission_ship_spawn.js';

/**
 * ============================================================================
 * A ShipBehav 0 special ship keeps attacking the player
 * ============================================================================
 *
 * Matthew's playtest report (2026-11-29, his pilot Cade Connelly): "The
 * Free Traders (pirates) on Pirate Hunt III on arpia have become passive
 * to me and are no longer attacking." That is ARPIA mïsn 935, "Pirate Raid
 * III": ten düde 203 "Pirates" (AI 3, gövt 169, the Free Traders) in
 * Altair, ShipGoal 0 (destroy), ShipBehav 0 ("Special ships will always
 * attack the player", Bible). His record with the Free Traders is good, so
 * their government gives them no reason to attack him: only the ShipBehav
 * does.
 *
 * The spawn put the owner in each ship's NpcComponent.aggressor, and that
 * was all of "always". The field is "who hit me last": in Altair the Fed
 * warships fight the pirates, a Fed hit on one pirate made the Fed ship
 * the aggressor of all ten at once (allied_defenders.ts: a govt's warships
 * defend its own ships), and once that warship was gone the field was
 * cleared and nothing pointed them back at the player. They patrolled
 * beside him with neutral brackets. Reproduced headless from his pilot:
 * the ten went from "attack the player" to a Fed warship's aggressor
 * within 3 s, then to patrol.
 *
 * The same scenario on the checked-in synthetic data: a Concord of Meridian
 * patrol cruiser (düde "Meridian Patrol", AI 3) as a ShipBehav 0 destroy
 * target for a player with a CLEAN Meridian record, and an inert hull
 * standing in for the ship that pulled it into another fight.
 */

const PLAYER = 'player-uuid';
const RIVAL = 'rival-uuid';
const SPECIAL = 'special-uuid';
/** Several think intervals (NPC_DECISION_INTERVAL_MS 1 s). */
const STEPS = 300;

function objective(behavior: number): ShipObjective {
    return {
        goal: GOAL_DESTROY,
        systemId: null,
        shipStart: 0,
        behavior,
        dudeId: SYNTHETIC.dudes.patrol,
        total: 1,
        satisfied: 0,
        complete: false,
        failed: false,
        shipDonePending: false,
        live: new Map(),
    };
}

function activeMission(shipObjective: ShipObjective): ActiveMission {
    return {
        id: 'test:raid',
        acceptedDay: 0,
        acceptedAt: SYNTHETIC.planets.port,
        travelPlanet: null,
        returnPlanet: null,
        cargoType: -1,
        cargoQty: 0,
        cargoLoaded: false,
        travelDone: false,
        deadlineDay: null,
        shipObjective,
    };
}

function at(x: number, y: number) {
    return {
        accelerating: 0,
        position: new Position(x, y),
        rotation: new Angle(0),
        turnBack: false,
        turning: 0,
        velocity: new Vector(0, 0),
    };
}

/**
 * Thessaly Reach with no ambient traffic: the player (a clean record with
 * Meridian: no enemy of its warships), the mission's special ship built by
 * the real spawn path at `specialAt`, and — when `rivalAt` is given — an
 * inert, govt-less hull, the ship the special ship is made to fight.
 */
async function scenario(options: {
    behavior: number,
    specialAt: [number, number] | 'jump',
    rivalAt?: [number, number],
    /** Overrides of the special ship's hull physics (Speed, Accel, ...). */
    hull?: { speed?: number, acceleration?: number, inertialess?: boolean },
}): Promise<World> {
    const gameData = await getSyntheticGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
        undefined, { npcs: false });

    const player = makeShip(await gameData.data.Ship.get(
        SYNTHETIC.ships.skiff));
    player.components.set(ControlledByComponent, { peerId: 'peer' });
    player.components.set(ControlBitsComponent, new Set());
    player.components.set(LegalRecordsComponent,
        new Map([[SYNTHETIC.govts.meridian, 0]]));
    const raid = objective(options.behavior);
    if (options.specialAt === 'jump') {
        raid.shipStart = 1;
    }
    player.components.set(MissionsComponent, new Map([
        ['test:raid', activeMission(raid)]]));
    player.components.set(MovementStateComponent, at(0, 0));

    const ships = await buildMissionShipSpawns(player, PLAYER,
        SYNTHETIC.systems.thessaly, gameData, universe, 0, () => 0.5);
    expect(ships.length).toBe(1);
    await completeEntity(world, player);
    world.entities.set(PLAYER, player);
    const ship = ships[0];
    if (options.specialAt !== 'jump') {
        ship.components.set(MovementStateComponent, at(...options.specialAt));
    }
    await completeEntity(world, ship);
    if (options.hull) {
        const data = ship.components.get(ShipDataComponent)!;
        ship.components.set(ShipDataComponent, {
            ...data, physics: { ...data.physics, ...options.hull },
        });
        ship.components.delete(ShipPhysicsComponent);
    }
    world.entities.set(SPECIAL, ship);

    if (options.rivalAt) {
        const rival = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.corsair));
        rival.components.set(MovementStateComponent, at(...options.rivalAt));
        await completeEntity(world, rival);
        world.entities.set(RIVAL, rival);
    }
    return world;
}

/** What another ship's attack (or allied_defenders.ts) does to it: the
 * rival becomes its aggressor. */
function pullOntoRival(world: World) {
    const npc = world.entities.get(SPECIAL)!.components.get(NpcComponent)!;
    npc.aggressor = RIVAL;
    npc.aggressorSince = 0;
}

function run(world: World, steps = STEPS) {
    for (let i = 0; i < steps; i++) {
        world.step();
    }
}

function attacking(world: World): string | undefined {
    const ship = world.entities.get(SPECIAL)!;
    return ship.components.get(NpcComponent)!.mode === 'attack'
        ? ship.components.get(TargetComponent)?.target : undefined;
}

/**
 * Runs `steps` and reports whether the special ship attacked `whom` at any
 * point. (Not just at the end: the synthetic player's skiff does not last
 * long under a patrol cruiser's guns, and a disabled ship is dropped as a
 * target.)
 */
function attacksDuring(world: World, whom: string, steps = STEPS): boolean {
    let attacked = false;
    for (let i = 0; i < steps; i++) {
        world.step();
        attacked ||= attacking(world) === whom;
    }
    return attacked;
}

/** The tick the special ship, still in hyperspace, arrives on, counted
 * from now: MissionShipTrackSystem's own countdown of its drawn delay. */
function jumpInTicks(world: World): number {
    let left = world.entities.get(SPECIAL)!.components
        .get(PendingMissionJumpComponent)!.remainingMs;
    let ticks = 0;
    while (left > 0) {
        left -= SIMULATION_STEP_MS;
        ticks++;
    }
    return ticks;
}

async function brackets(world: World) {
    const gameData = await getSyntheticGameData();
    return styleForTarget(SPECIAL, world.entities.get(SPECIAL)!, PLAYER,
        world.entities.get(PLAYER)!, gameData,
        uuid => world.entities.get(uuid), 0,
        world.resources.get(SystemIdResource));
}

describe('a ShipBehav 0 ("always attack the player") special ship', () => {
    it('can only be targeted after jumping in, including on replay', async () => {
        const world = await scenario({ behavior: 0, specialAt: 'jump' });
        const ticks = jumpInTicks(world);
        const half = Math.floor(ticks / 2);
        run(world, half);
        const halfway = snapshotWorld(world);
        const arrive = () => {
            const target = () => world.entities.get(PLAYER)!.components
                .get(TargetComponent)?.target;
            run(world, ticks - half - 1);
            applySetTarget(world, 'peer', SPECIAL);
            expect(target()).not.toBe(SPECIAL);
            expect(attacking(world)).toBeUndefined();
            run(world, 1);
            applySetTarget(world, 'peer', SPECIAL);
            expect(target()).toBe(SPECIAL);
            run(world, 10);
            expect(attacking(world)).toBe(PLAYER);
            return hashWorld(world).hash;
        };
        const first = arrive();
        restoreWorld(world, halfway, deriveEntityComponents);
        expect(arrive()).toBe(first);
    });

    it('is sworn to its owner and attacks a player its government has no '
        + 'quarrel with', async () => {
            const world = await scenario(
                { behavior: 0, specialAt: [0, 400] });
            const tag = world.entities.get(SPECIAL)!.components
                .get(MissionShipComponent);
            expect(tag?.attacksOwner).toBeTrue();
            expect(swornFoeOf(tag)).toBe(PLAYER);
            expect(attacksDuring(world, PLAYER)).toBeTrue();
        });

    it('keeps the player over a nearer ship that pulled it into another '
        + 'fight, and fights that ship while the player is cloaked',
        async () => {
            // Reference npctarget: a ShipBehav 0 ship under fire from
            // another ship kept on the visible player at any distance,
            // and fought its attacker only while the player was cloaked.
            const world = await scenario({
                behavior: 0, specialAt: [0, 1200], rivalAt: [0, 1500],
            });
            pullOntoRival(world);
            const player = world.entities.get(PLAYER)!;
            player.components.set(CloakActiveComponent, { active: true });
            run(world, 90);
            expect(attacking(world)).withContext('cloaked: fights the rival')
                .toBe(RIVAL);
            player.components.delete(CloakActiveComponent);
            expect(attacksDuring(world, PLAYER, 90))
                .withContext('decloaked: back on the player').toBeTrue();
        });

    it('takes on the player when the player is nearer than the ship it '
        + 'was pulled onto', async () => {
            const world = await scenario({
                behavior: 0, specialAt: [0, 400], rivalAt: [0, 4000],
            });
            pullOntoRival(world);
            // Never the far rival while the player is there to fight.
            // Checked until the player first goes down (disabled), not at
            // the run's last tick: once each gun fires only inside its own
            // reach (npc_fire_control.ts) the special closes in and kills
            // the synthetic skiff within the run, and keeps its last
            // target until it next thinks after the respawn.
            let attacked = false;
            let rivalWhilePlayerUp = 0;
            for (let i = 0; i < STEPS; i++) {
                world.step();
                if (world.entities.get(PLAYER)?.components
                    .has(DisabledComponent)) {
                    break;
                }
                attacked ||= attacking(world) === PLAYER;
                if (attacking(world) === RIVAL) {
                    rivalWhilePlayerUp++;
                }
            }
            expect(attacked).toBeTrue();
            expect(rivalWhilePlayerUp).toBe(0);
        });

    it('reads hostile to its owner while it fights another ship',
        async () => {
            const world = await scenario({
                behavior: 0, specialAt: [0, 1200], rivalAt: [0, 1500],
            });
            pullOntoRival(world);
            // Cloaked, the player is not a choice, so it fights the rival.
            world.entities.get(PLAYER)!.components.set(CloakActiveComponent,
                { active: true });
            run(world, 90);
            expect(attacking(world)).toBe(RIVAL);
            expect(await brackets(world)).toBe('hostile');
        });

    it('control: the same ship with ShipBehav -1 leaves the clean player '
        + 'alone and reads neutral', async () => {
            const world = await scenario(
                { behavior: -1, specialAt: [0, 400] });
            expect(swornFoeOf(world.entities.get(SPECIAL)!.components
                .get(MissionShipComponent))).toBeUndefined();
            expect(attacksDuring(world, PLAYER)).toBeFalse();
            expect(await brackets(world)).toBe('neutral');
        });
});

describe('a ShipStart 1 special ship in hyperspace', () => {
    it('reaches the display only on its arrival tick, and then in full',
        async () => {
            // The display draws a graphic at the origin until a position
            // moves it, so a pending ship it held stood at (0, 0) — on
            // the player at a session start — for the whole delay.
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            const serializer = world.resources.get(SerializerResource)!;
            const encoder = new DeltaFrameEncoder();
            const sent = (frame: EntityFrame) => [
                ...frame.added.map(([uuid]) => uuid),
                ...frame.changed.map(([uuid]) => uuid)];
            const first = encoder.encode(world, serializer);
            expect(sent(first)).toContain(PLAYER);
            expect(sent(first)).not.toContain(SPECIAL);
            const ticks = jumpInTicks(world);
            for (let i = 0; i < ticks - 1; i++) {
                world.step();
                expect(sent(encoder.encode(world, serializer)))
                    .withContext(`tick ${i + 1}`).not.toContain(SPECIAL);
            }
            world.step();
            const arrival = encoder.encode(world, serializer);
            const added = new Map(arrival.added);
            const names = added.get(SPECIAL)?.components
                .map(([name]) => name);
            expect(names).toContain(MovementStateComponent.name);
            expect(names).toContain(MissionShipComponent.name);
            expect(names).not.toContain(PendingMissionJumpComponent.name);
        });

    it('arrives on the same tick for a late joiner restored mid-delay',
        async () => {
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            const half = Math.floor(jumpInTicks(world) / 2);
            run(world, half);
            const onTheWire = JSON.parse(JSON.stringify(
                wireSnapshotWorld(world))) as WireWorldSnapshot;
            const joiner = await scenario({ behavior: 0, specialAt: 'jump' });
            restoreWireWorldSnapshot(joiner, onTheWire, deriveEntityComponents);
            expect(joiner.entities.get(SPECIAL)!.components
                .get(PendingMissionJumpComponent)?.remainingMs)
                .toBe(world.entities.get(SPECIAL)!.components
                    .get(PendingMissionJumpComponent)?.remainingMs);
            const rest = jumpInTicks(world);
            run(world, rest - 1);
            run(joiner, rest - 1);
            expect(joiner.entities.get(SPECIAL)!.components
                .has(MovementStateComponent)).toBeFalse();
            run(world, 1);
            run(joiner, 1);
            expect(joiner.entities.get(SPECIAL)!.components
                .has(MovementStateComponent)).toBeTrue();
            run(world, 10);
            run(joiner, 10);
            expect(hashWorld(joiner).hash).toBe(hashWorld(world).hash);
        });

    /** Whole ticks the arrival brake lasts. */
    const BRAKE_TICKS = Math.ceil(HYPERSPACE_ARRIVAL_BRAKE_MS / SIMULATION_STEP_MS);
    const special = (world: World) => world.entities.get(SPECIAL)!.components;
    const speed = (world: World) =>
        special(world).get(MovementStateComponent)!.velocity.length;
    const arrived = (world: World) => world.entities.get(PLAYER)!.components
        .get(MissionsComponent)!.get('test:raid')!.shipObjective!.arrived;

    it('marks its objective arrived on the arrival tick (#413)', async () => {
        const world = await scenario({ behavior: 0, specialAt: 'jump' });
        run(world, jumpInTicks(world) - 1);
        expect(arrived(world)).toBeUndefined();
        run(world, 1);
        expect(arrived(world)).toBeTrue();
    });

    it('is swept, its objective still not arrived, when its owner lands '
        + 'during the delay', async () => {
            // So the next take-off jumps it in afresh (GUESS: landing
            // inside the delay was never tried on the original).
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            run(world, Math.floor(jumpInTicks(world) / 2));
            const player = world.entities.get(PLAYER)!;
            world.entities.delete(PLAYER);
            run(world, 2);
            expect(world.entities.has(SPECIAL)).toBeFalse();
            expect(player.components.get(MissionsComponent)!.get('test:raid')!
                .shipObjective!.arrived).toBeUndefined();
        });

    // px/s and px/s²: Speed 50 / Accel 50 and Speed 1000 / Accel 1000 hulls
    // (reference wave 54's slow and fast runs), and an inertialess one,
    // whose movement never clamps to the speed cap.
    for (const [name, hull] of Object.entries({
        'a slow hull (Speed 50, Accel 50)': { speed: 22.5, acceleration: 9 },
        'a fast hull (Speed 1000)': { speed: 450, acceleration: 180 },
        'a slow inertialess hull':
            { speed: 22.5, acceleration: 9, inertialess: true },
    })) {
        it(`comes in at HYPERSPACE_ARRIVAL_SPEED and brakes to its cruise in `
            + `about 0.8 s: ${name}`, async () => {
                const world = await scenario(
                    { behavior: -1, specialAt: 'jump', hull });
                run(world, jumpInTicks(world));
                const physics = getShipMovementPhysics(
                    special(world).get(ShipPhysicsComponent)!);
                expect(physics.maxVelocity).toBe(hull.speed);
                expect(physics.movementType === MovementType.INERTIALESS)
                    .toBe('inertialess' in hull);
                expect(speed(world)).toBeGreaterThan(
                    HYPERSPACE_ARRIVAL_SPEED * 0.97);
                // Straight down: half the excess gone half way through.
                run(world, BRAKE_TICKS / 2);
                const middle = (HYPERSPACE_ARRIVAL_SPEED + hull.speed) / 2;
                expect(Math.abs(speed(world) - middle)).toBeLessThan(60);
                expect(special(world).has(ArrivalBrakeComponent))
                    .toBeTrue();
                run(world, BRAKE_TICKS / 2 + 1);
                expect(special(world).has(ArrivalBrakeComponent))
                    .toBeFalse();
                // At its cruise, with no overspeed left to bleed.
                expect(speed(world)).toBeLessThan(hull.speed + 1e-6);
                run(world, 30);
                expect(speed(world)).toBeLessThan(hull.speed + 1e-6);
            });
    }

    it('arrives and brakes the same after a rollback, from before the '
        + 'arrival or from the middle of the brake', async () => {
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            const ticks = jumpInTicks(world);
            run(world, ticks - 5);
            const before = snapshotWorld(world);
            run(world, 5 + BRAKE_TICKS / 2);
            const braking = snapshotWorld(world);
            const middle = hashWorld(world).hash;
            run(world, BRAKE_TICKS);
            const end = hashWorld(world).hash;
            expect(special(world).has(ArrivalBrakeComponent))
                .toBeFalse();

            restoreWorld(world, braking, deriveEntityComponents);
            expect(special(world).has(ArrivalBrakeComponent))
                .toBeTrue();
            run(world, BRAKE_TICKS);
            expect(hashWorld(world).hash).toBe(end);

            restoreWorld(world, before, deriveEntityComponents);
            expect(special(world).has(PendingMissionJumpComponent))
                .toBeTrue();
            expect(arrived(world)).toBeUndefined();
            run(world, 5 + BRAKE_TICKS / 2);
            expect(hashWorld(world).hash).toBe(middle);
            run(world, BRAKE_TICKS);
            expect(hashWorld(world).hash).toBe(end);
        });

    it('brakes the same for a late joiner restored mid-brake', async () => {
        const world = await scenario({ behavior: 0, specialAt: 'jump' });
        run(world, jumpInTicks(world) + BRAKE_TICKS / 2);
        const onTheWire = JSON.parse(JSON.stringify(
            wireSnapshotWorld(world))) as WireWorldSnapshot;
        const joiner = await scenario({ behavior: 0, specialAt: 'jump' });
        restoreWireWorldSnapshot(joiner, onTheWire, deriveEntityComponents);
        const left = special(world).get(ArrivalBrakeComponent);
        expect(left).toBeDefined();
        expect(special(joiner).get(ArrivalBrakeComponent))
            .toEqual(left);
        expect(arrived(joiner)).toBeTrue();
        for (let i = 0; i < BRAKE_TICKS; i++) {
            run(world, 1);
            run(joiner, 1);
            expect(speed(joiner)).withContext(`tick ${i}`)
                .toBe(speed(world));
        }
        expect(special(joiner).has(ArrivalBrakeComponent)).toBeFalse();
        expect(hashWorld(joiner).hash).toBe(hashWorld(world).hash);
    });

    /**
     * #484: the special still in hyperspace, and the rival's guns firing
     * from beside the middle of the system through it. (The player is moved
     * out of the way.)
     */
    async function crossfire(): Promise<World> {
        const world = await scenario(
            { behavior: 0, specialAt: 'jump', rivalAt: [-150, 0] });
        world.entities.get(PLAYER)!.components.set(MovementStateComponent,
            at(0, 3000));
        run(world, 1); // The weapons, shield and armor derive.
        aim(world, new Position(-150, 0), new Vector(1, 0));
        return world;
    }
    function aim(world: World, position: Position, facing: Vector) {
        const rival = world.entities.get(RIVAL)!.components;
        rival.set(MovementStateComponent, {
            ...at(position.x, position.y), rotation: facing.angle,
        });
        for (const [, weapon] of rival.get(WeaponsStateComponent)!) {
            weapon.firing = weapon.fireGroup === 'primary';
        }
    }
    const shieldAndArmor = (world: World) => [ShieldComponent, ArmorComponent]
        .map(component => special(world).get(component)!.current);
    /** Steps, and says whether a shot crossed the middle of the system. */
    function crossed(world: World, steps: number): boolean {
        let past = false;
        for (let i = 0; i < steps; i++) {
            world.step();
            for (const [, { components }] of world.entities) {
                past ||= components.has(ProjectileComponent)
                    && components.get(MovementStateComponent)!.position.x > 50;
            }
        }
        return past;
    }

    it('is not hit by shots through the middle of the system (#484)',
        async () => {
            const world = await crossfire();
            const hits: string[] = [];
            world.events.get(CollisionEvent).subscribe(
                ({ data, entities }) => {
                    hits.push(data.other, ...(entities ?? []).map(entity =>
                        typeof entity === 'string' ? entity : entity.uuid));
                });
            const whole = shieldAndArmor(world);
            expect(special(world).has(HitboxHullComponent)).toBeFalse();
            expect(crossed(world, jumpInTicks(world) - 1)).toBeTrue();
            expect(hits).not.toContain(SPECIAL);
            expect(shieldAndArmor(world)).toEqual(whole);
            expect(special(world).get(NpcComponent)!.aggressor)
                .not.toBe(RIVAL);
            expect(special(world).has(HitboxHullComponent)).toBeFalse();

            // There to be hit from the tick it arrives on.
            run(world, 1);
            expect(special(world).has(HitboxHullComponent)).toBeTrue();
            run(world, BRAKE_TICKS);
            for (let i = 0; i < 60 && !hits.includes(SPECIAL); i++) {
                const { position } = special(world)
                    .get(MovementStateComponent)!;
                aim(world, position.add(new Vector(-60, 0)) as Position,
                    new Vector(1, 0));
                run(world, 1);
            }
            expect(hits).toContain(SPECIAL);
        });

    it('is not hit after a rollback or for a late joiner either (#484)',
        async () => {
            const world = await crossfire();
            const ticks = jumpInTicks(world);
            const half = Math.floor(ticks / 2);
            const whole = shieldAndArmor(world);
            run(world, half);
            const halfway = snapshotWorld(world);
            const onTheWire = JSON.parse(JSON.stringify(
                wireSnapshotWorld(world))) as WireWorldSnapshot;
            /** On to just before the arrival, then well past it. */
            const finish = (from: World) => {
                expect(crossed(from, ticks - half - 1)).toBeTrue();
                expect(special(from).has(HitboxHullComponent)).toBeFalse();
                expect(shieldAndArmor(from)).toEqual(whole);
                const hashes = [hashWorld(from).hash];
                for (let i = 0; i < 2 * BRAKE_TICKS; i++) {
                    run(from, 1);
                    expect(special(from).has(HitboxHullComponent))
                        .toBeTrue();
                    hashes.push(hashWorld(from).hash);
                }
                return hashes;
            };
            const first = finish(world);

            restoreWorld(world, halfway, deriveEntityComponents);
            expect(special(world).has(HitboxHullComponent)).toBeFalse();
            expect(finish(world)).toEqual(first);

            const joiner = await crossfire();
            restoreWireWorldSnapshot(joiner, onTheWire,
                deriveEntityComponents);
            expect(special(joiner).has(HitboxHullComponent)).toBeFalse();
            expect(finish(joiner)).toEqual(first);
        });
});
