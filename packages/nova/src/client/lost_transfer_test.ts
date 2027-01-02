import 'jasmine';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { Serializer, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    applySimulationFrame, syncedComponents,
} from '../communication/apply_simulation_frame.js';
import { RollbackRelay } from '../communication/rollback_relay.js';
import { RoomArchive } from '../communication/room_archive.js';
import { SimulationBridgeClient } from '../communication/simulation_bridge_client.js';
import { newHost } from '../communication/host_for_specs.js';
import { SimulationBridgeHost } from '../communication/simulation_bridge_host.js';
import type { SimulationFrame } from '../communication/simulation_frame.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import {
    applyRefuseMission, MissionSystemMove, MissionSystemMoveEvent,
    RefusedMission,
} from '../nova_plugin/missions/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    ControlledByComponent, CreditsComponent, MissionsComponent,
    NoRespawnComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import {
    DeathEvent, ExplodingComponent, FUEL_PER_JUMP, FuelComponent, makeShip,
    TargetComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import {
    FinishJump, FinishJumpEvent, GateArrivalComponent, GateDestinationResolver,
    GateTransit, GateTransitEvent, JUMP_DISTANCE, JumpComponent,
    PlanetComponent, PlanetTargetComponent,
} from '../nova_plugin/travel/index.js';
import {
    cancelPlayerKill, PLAYER_KILLED_TITLE_DELAY_MS, playerKilled, seenDestroyed,
    watchPlayerDeath,
} from './player_death.js';
import type { PlayerPersistence } from './player_save.js';
import {
    CONNECTION_HOLD_MS, LOST_TRANSFER_GRACE_MS, LostTransferHost,
    LostTransferWatch, PENDING_MOVE_MS, SHIP_GIVEN_UP_MS, shipGivenUp,
    wormholeEntered,
} from './lost_transfer.js';

/**
 * #342: the local player's ship leaves the world and the transfer's
 * event never reaches the display.
 *
 * Driven on the real thing: a bridge host in a room with a relay and an
 * archive, a display world fed by the host's frames the way the frame
 * pump feeds it (applySimulationFrame, events before removals), and the
 * display-side subscribers the session wires. The event is lost the way
 * the issue describes, by a resync, whose replay's events the bridge
 * drops along with whatever was queued for the next frame:
 *
 *  - the jump: the peer stalls mid-jump, the room's clock runs on, and
 *    the resync rebuilds a history in which the jump has completed;
 *  - the wormhole and the mission move, which happen on the tick their
 *    input applies: the resync starts after the step that applied it and
 *    before that step's frame is taken (a resync can start inside step()).
 *
 * Either way the next frame removes the ship and says nothing.
 */
describe('a transfer whose event never reaches the client (#342)', () => {
    const PEER = 'a';
    const SHIP = 'ship a';
    const DRAW = 0.25;

    interface Followed {
        hyper: (FinishJump)[];
        gate: (GateTransit)[];
        move: (MissionSystemMove)[];
    }
    interface Room {
        systemId: string;
        world: World;
        host: SimulationBridgeHost;
        client: SimulationBridgeClient;
        relay: RollbackRelay;
        archive: RoomArchive;
        serializer: Serializer;
        /** The display world the frames are applied to. */
        display: World;
        watch: LostTransferWatch;
        /** Takes any ship for one that was seen destroyed. */
        seenDestroyed: boolean;
        /** The player's ship is still to be put back, the frames say. */
        reentering: boolean;
        /** What the client followed, by the event or by the watch. */
        followed: Followed;
        /** The transfer events the display received, by name. */
        delivered: string[];
        /** The transfer events a simulation of the room emitted (this
         * peer's, or the archive's), forwarded to the display or not. */
        emitted: {
            hyper: FinishJump[], gate: GateTransit[], move: MissionSystemMove[],
        };
        /** The client state the watch is told: in space in `display`. */
        inSpace: boolean;
        connected: boolean;
        /** The pump's clock, ms. */
        now: number;
        /** One pump frame: a snapshot applied, then the watch's check. */
        pump(): SimulationFrame;
        /** Simulation ticks, a pump frame (16 ms) each. */
        step(ticks?: number): Promise<void>;
        /** Simulation ticks whose frame is not taken (no pump). */
        stepUnseen(ticks?: number): Promise<void>;
        /** The peer stalls: the room's clock runs `ticks` on without it. */
        stall(ticks: number): Promise<void>;
        /** Pump frames over `ms` of the pump's clock, no simulation. */
        wait(ms: number): Promise<void>;
    }
    const rooms: Room[] = [];

    beforeEach(() => {
        syncedComponents.clear();
    });
    afterEach(() => {
        for (const room of rooms.splice(0)) {
            room.relay.close();
        }
    });

    async function settle() {
        for (let i = 0; i < 5; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    }

    async function makeRoom(systemId: string): Promise<Room> {
        const gameData = await getSyntheticGameData();
        const comms = new Map([
            ['server', new MockCommunicator('server')],
            [PEER, new MockCommunicator(PEER)],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        let archive: RoomArchive | undefined;
        const relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
        });
        archive = new RoomArchive(relay, () => makeSystem(systemId, gameData,
            'node', { npcs: false }), { intervalTicks: 30, autoUpdate: false });
        const world = await makeSystem(systemId, gameData, 'worker',
            { npcs: false });
        world.resources.set(CommunicatorResource, comms.get(PEER)!);
        const host = await newHost(world, gameData);
        const serializer = world.resources.get(SerializerResource)!;
        const client = new SimulationBridgeClient(host, serializer);
        const display = new World();
        const followed: Followed = { hyper: [], gate: [], move: [] };
        const emitted: Room['emitted'] = { hyper: [], gate: [], move: [] };
        const delivered: string[] = [];
        const watchHost: LostTransferHost = {
            inSpaceIn: w => room.inSpace && w === display,
            connected: () => room.connected,
            gameData,
            legalGeography: () => undefined,
            follow: {
                hyper: data => followed.hyper.push(data),
                gate: data => followed.gate.push(data),
                move: data => followed.move.push(data),
            },
            seenDestroyed: (...ship) =>
                room.seenDestroyed || seenDestroyed(...ship),
            draw: () => DRAW,
        };
        const watch = new LostTransferWatch(watchHost);
        // The session's wiring (client/game_session.ts wireWorld): the
        // local player's transfer events are followed, and they and a
        // death explain the removal that comes with them.
        display.events.get(FinishJumpEvent).subscribe(({ data }) => {
            delivered.push('FinishJumpEvent');
            watch.explain(data.uuid);
            followed.hyper.push(data);
        });
        display.events.get(GateTransitEvent).subscribe(({ data }) => {
            delivered.push('GateTransitEvent');
            watch.explain(data.uuid);
            followed.gate.push(data);
        });
        display.events.get(MissionSystemMoveEvent).subscribe(({ data }) => {
            delivered.push('MissionSystemMoveEvent');
            watch.explain(data.uuid);
            followed.move.push(data);
        });
        display.events.get(DeathEvent).subscribe(({ entities }) => {
            for (const target of entities ?? []) {
                delivered.push('DeathEvent');
                watch.explain(typeof target === 'string' ? target : target.uuid);
            }
        });
        // What a simulation itself emitted, forwarded or not.
        const record = (sim: World) => {
            sim.events.get(FinishJumpEvent).subscribe(
                ({ data }) => emitted.hyper.push(data));
            sim.events.get(GateTransitEvent).subscribe(
                ({ data }) => emitted.gate.push(data));
            sim.events.get(MissionSystemMoveEvent).subscribe(
                ({ data }) => emitted.move.push(data));
        };
        record(world);
        let archiveRecorded: World | undefined;
        const advanceRoom = async () => {
            relay.advanceTicks(1);
            await archive!.update();
            const archiveWorld = archive!.archiveWorld;
            if (archiveWorld && archiveWorld !== archiveRecorded) {
                archiveRecorded = archiveWorld;
                record(archiveWorld);
            }
            await new Promise(resolve => setImmediate(resolve));
        };
        const room: Room = {
            systemId, world, host, client, relay, archive, serializer, display,
            watch, followed, delivered, emitted,
            inSpace: true, connected: true, now: 100_000,
            seenDestroyed: false, reentering: false,
            pump() {
                // Cloned, as the worker boundary clones it: in one
                // process a decoded component can be the simulation's
                // own object, and the display would then see every
                // in-place write the simulation makes without a frame.
                const frame = structuredClone(host.snapshot());
                applySimulationFrame(frame, serializer, display, {
                    emitEvents: true,
                    onRemove: (uuid, entity) => watch.noteRemoved(display,
                        uuid, entity, serializer, room.now),
                });
                watch.endFrame(room.reentering || frame.reentering);
                watch.check(display, room.now);
                return frame;
            },
            async step(ticks = 1) {
                for (let i = 0; i < ticks; i++) {
                    host.step();
                    await advanceRoom();
                    room.now += 16;
                    room.pump();
                }
            },
            async stepUnseen(ticks = 1) {
                for (let i = 0; i < ticks; i++) {
                    host.step();
                    await advanceRoom();
                }
            },
            async stall(ticks: number) {
                for (let i = 0; i < ticks; i++) {
                    await advanceRoom();
                }
            },
            async wait(ms: number) {
                for (let elapsed = 0; elapsed < ms; elapsed += 100) {
                    room.now += 100;
                    room.pump();
                    await settle();
                }
            },
        };
        rooms.push(room);
        return room;
    }

    /** A player's skiff at `position`, at rest, in `room`. */
    async function addPlayer(room: Room, position: Position,
        dress?: (ship: Entity) => void) {
        const gameData = await getSyntheticGameData();
        const ship = makeShip(await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
        ship.components.set(ControlledByComponent, { peerId: PEER });
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position, rotation: new Angle(0),
            turnBack: false, turning: 0, velocity: new Vector(0, 0),
        });
        dress?.(ship);
        await completeEntity(room.world, ship);
        await room.client.addEntity(SHIP, ship);
        await room.step(5);
        expect(room.display.entities.get(SHIP)?.components
            .has(PlayerShipSelector)).withContext('the display marks the '
                + 'local player\'s ship').toBeTrue();
    }

    const press = (action: string, state: ControlEvent['state']): ControlEvent[] =>
        [{ action: action as ControlAction, state }];

    /** The resync that replays the room's history over a stalled peer. */
    async function resync(room: Room) {
        expect(await room.host.resync(true)).withContext('the resync lands')
            .toBeTrue();
    }

    /** Puts `entity` into a fresh room of `systemId`, as a system entry's
     * insertion does (encoded: only synced components ride). */
    async function arriveIn(systemId: string, from: Room, entity: Entity) {
        syncedComponents.clear();
        const destination = await makeRoom(systemId);
        const decoded = destination.serializer.decode(
            from.serializer.encode(entity));
        if (isLeft(decoded)) {
            throw new Error('the carried ship did not decode');
        }
        await destination.client.addEntity(SHIP, decoded.right);
        await destination.step(5);
        return destination;
    }

    function planetUuid(world: World, planetId: string): string {
        for (const [uuid, entity] of world.entities) {
            if (entity.components.get(PlanetComponent)?.id === planetId) {
                return uuid;
            }
        }
        throw new Error(`no planet ${planetId}`);
    }

    // ── Hyperspace ──────────────────────────────────────────────────────

    /** A player in Thessaly, mid-jump to Kestrel, the jump seen by the
     * display. */
    async function jumping() {
        const room = await makeRoom(SYNTHETIC.systems.thessaly);
        await addPlayer(room, new Position(0, -2 * JUMP_DISTANCE));
        room.host.setPlayerJumpRoute([SYNTHETIC.systems.kestrel]);
        await room.step(5);
        room.host.controlEvents(press('hyperjump', 'start'));
        await room.step(10);
        room.host.controlEvents(press('hyperjump', false));
        await room.step(10);
        expect(room.display.entities.get(SHIP)?.components.get(JumpComponent)?.to)
            .withContext('the display saw the jump start')
            .toBe(SYNTHETIC.systems.kestrel);
        return room;
    }

    it('(control) a jump whose event arrives is followed by the event, '
        + 'and the watch stays out of it', async () => {
        const room = await jumping();
        for (let i = 0; i < 1500 && room.followed.hyper.length === 0; i++) {
            await room.step();
        }
        expect(room.delivered).toEqual(['FinishJumpEvent']);
        expect(room.display.entities.has(SHIP)).toBeFalse();
        await room.wait(3 * LOST_TRANSFER_GRACE_MS);
        expect(room.followed.hyper.length).toBe(1);
        expect(room.watch.missingShip).toBeUndefined();
    }, 120_000);

    it('a hyperspace jump a resync swallowed: the client still arrives',
        async () => {
            const room = await jumping();
            const fuelBefore = room.display.entities.get(SHIP)!
                .components.get(FuelComponent)!.current;
            await room.stall(900);
            await resync(room);
            const frame = room.pump();
            // The bug, as the bridge leaves it: the ship is removed, the
            // simulation did emit its FinishJumpEvent, and the display
            // was told nothing.
            expect(frame.removed).toContain(SHIP);
            expect(room.emitted.hyper.length).toBeGreaterThan(0);
            expect(room.delivered).toEqual([]);
            expect(room.display.entities.has(SHIP)).toBeFalse();
            expect(room.watch.missingShip?.verdict.kind).toBe('hyper');
            // Held for the grace period: a correction may put it back.
            await room.wait(LOST_TRANSFER_GRACE_MS - 200);
            expect(room.followed.hyper).toEqual([]);
            await room.wait(400);
            expect(room.followed.hyper.length)
                .withContext('followed from state').toBe(1);
            const [followed] = room.followed.hyper;
            expect(followed.uuid).toBe(SHIP);
            expect(followed.to).toBe(SYNTHETIC.systems.kestrel);
            // The copy is the ship the lost event carried.
            const truth = room.emitted.hyper[room.emitted.hyper.length - 1].entity;
            const movement = followed.entity.components.get(MovementStateComponent)!;
            const truthMovement = truth.components.get(MovementStateComponent)!;
            expect(movement.position.x).toBeCloseTo(truthMovement.position.x, 6);
            expect(movement.position.y).toBeCloseTo(truthMovement.position.y, 6);
            expect(movement.velocity.x).toBeCloseTo(truthMovement.velocity.x, 6);
            expect(movement.velocity.y).toBeCloseTo(truthMovement.velocity.y, 6);
            expect(movement.rotation.angle)
                .toBeCloseTo(truthMovement.rotation.angle, 6);
            expect(movement.targetSpeed).toBeCloseTo(truthMovement.targetSpeed!, 6);
            expect(followed.entity.components.get(JumpComponent)?.stage)
                .toBe('arriving');
            expect(followed.entity.components.get(FuelComponent)!.current)
                .toBe(truth.components.get(FuelComponent)!.current);
            expect(followed.entity.components.get(FuelComponent)!.current)
                .toBe(fuelBefore - FUEL_PER_JUMP);
            // Exactly once.
            await room.wait(3 * LOST_TRANSFER_GRACE_MS);
            expect(room.followed.hyper.length).toBe(1);

            const kestrel = await arriveIn(SYNTHETIC.systems.kestrel, room,
                followed.entity);
            for (const world of [kestrel.world, kestrel.display]) {
                const ship = world.entities.get(SHIP);
                expect(ship).withContext('the ship is in Kestrel').toBeDefined();
                expect(ship!.components.has(JumpComponent))
                    .withContext('out of hyperspace').toBeFalse();
            }
            expect(kestrel.world.entities.get(SHIP)!.components
                .get(MovementStateComponent)!.position.length)
                .toBeGreaterThan(JUMP_DISTANCE * 0.9);
        }, 120_000);

    // ── A wormhole ──────────────────────────────────────────────────────

    /** A player sitting on the Ossory Rift with it selected, as the
     * display sees it; `presses` land-key taps already made. */
    async function atTheRift(presses: number) {
        const gameData = await getSyntheticGameData();
        const rift = await gameData.data.Planet.get(SYNTHETIC.planets.ossoryRift);
        const room = await makeRoom(SYNTHETIC.systems.ossory);
        await addPlayer(room, new Position(rift.position[0], rift.position[1]));
        room.host.setPlanetTarget(
            planetUuid(room.world, SYNTHETIC.planets.ossoryRift));
        await room.step(5);
        for (let i = 0; i < presses; i++) {
            await tapLand(room);
        }
        return room;
    }
    async function tapLand(room: Room) {
        room.host.controlEvents(press('land', 'start'));
        await room.step(3);
        room.host.controlEvents(press('land', false));
        await room.step(3);
    }
    /** How many land-key taps take a ship on the rift through it (the
     * first may only be the request), measured once on a room of its own. */
    let riftPresses: Promise<number> | undefined;
    function pressesThroughTheRift(): Promise<number> {
        riftPresses ??= (async () => {
            const room = await atTheRift(0);
            let presses = 0;
            while (room.followed.gate.length === 0 && presses < 4) {
                await tapLand(room);
                presses++;
            }
            expect(room.followed.gate.length)
                .withContext('the land key takes the ship through').toBe(1);
            syncedComponents.clear();
            return presses;
        })();
        return riftPresses;
    }

    it('(control) a wormhole entry whose event arrives is followed by '
        + 'the event', async () => {
        const room = await atTheRift(await pressesThroughTheRift() - 1);
        expect(room.followed.gate).toEqual([]);
        await tapLand(room);
        expect(room.delivered).toEqual(['GateTransitEvent']);
        expect(room.followed.gate[0].fromSpob)
            .toBe(SYNTHETIC.planets.ossoryRift);
        await room.wait(3 * LOST_TRANSFER_GRACE_MS);
        expect(room.followed.gate.length).toBe(1);
        expect(room.watch.missingShip).toBeUndefined();
    }, 120_000);

    it('a wormhole entry a resync swallowed: the client still arrives',
        async () => {
            const room = await atTheRift(await pressesThroughTheRift() - 1);
            expect(room.display.entities.has(SHIP)).toBeTrue();
            // The press that takes the ship through: applied, and the
            // resync starts before that step's frame is taken.
            room.host.controlEvents(press('land', 'start'));
            for (let i = 0; i < 30 && room.world.entities.has(SHIP); i++) {
                await room.stepUnseen();
            }
            expect(room.world.entities.has(SHIP)).toBeFalse();
            await room.stall(60);
            await resync(room);
            const frame = room.pump();
            expect(frame.removed).toContain(SHIP);
            expect(room.emitted.gate.length).toBeGreaterThan(0);
            expect(room.delivered).toEqual([]);
            expect(room.watch.missingShip?.verdict.kind).toBe('wormhole');
            await room.wait(LOST_TRANSFER_GRACE_MS + 200);
            expect(room.followed.gate.length)
                .withContext('followed from state').toBe(1);
            const [followed] = room.followed.gate;
            const truth = room.emitted.gate[room.emitted.gate.length - 1];
            expect(followed.uuid).toBe(SHIP);
            expect(followed.fromSpob).toBe(truth.fromSpob);
            expect(followed.destinationSpob).toBe(truth.destinationSpob);
            const arrival = followed.entity.components.get(GateArrivalComponent)!;
            const truthArrival = truth.entity.components.get(GateArrivalComponent)!;
            expect(arrival.destinationSpob).toBe(truthArrival.destinationSpob);
            expect(arrival.emergenceAngle).toBe(truthArrival.emergenceAngle);
            // The exit the wormhole is holding (room rule `wormholes:
            // 'novajs'`): the entry's own draw, read off the wormhole.
            expect(arrival.randomDraw).toBe(truthArrival.randomDraw);
            expect(followed.entity.components.get(TargetComponent)?.target)
                .toBeUndefined();

            // The rest of the client's gate transit (client/transit.ts
            // gateTransit): the exit resolved from the draw, patched on.
            const gameData = await getSyntheticGameData();
            const resolver = new GateDestinationResolver(gameData);
            const exit = await resolver.wormholeExit(followed.fromSpob,
                followed.destinationSpob, arrival.randomDraw, new Set());
            expect(exit).toBe(SYNTHETIC.planets.vaelRift);
            followed.entity.components.set(GateArrivalComponent,
                { ...arrival, destinationSpob: exit! });
            const to = await resolver.systemOf(exit!, new Set());
            expect(to).toBe(SYNTHETIC.systems.vael);
            const vael = await arriveIn(to!, room, followed.entity);
            const ship = vael.world.entities.get(SHIP);
            expect(ship).withContext('the ship is in Vael').toBeDefined();
            const exitRift = await gameData.data.Planet.get(exit!);
            const at = ship!.components.get(MovementStateComponent)!.position;
            expect(Math.hypot(at.x - exitRift.position[0],
                at.y - exitRift.position[1]))
                .withContext('it came out of the Vael Rift').toBeLessThan(100);
            expect(vael.display.entities.has(SHIP)).toBeTrue();
        }, 120_000);

    it('with no exit held (room rule `wormholes: \'original\'`, or the '
        + 'window lapsed) the draw is the client\'s own', async () => {
        const room = await atTheRift(0);
        const ship = room.display.entities.get(SHIP)!;
        const entry = wormholeEntered(ship, room.display.entities,
            Infinity, () => DRAW);
        expect(entry).toEqual({
            kind: 'wormhole', fromSpob: SYNTHETIC.planets.ossoryRift,
            destinationSpob: null, randomDraw: DRAW,
            emergenceAngle: entry!.emergenceAngle,
        });
        // Away from the rift, or mid-jump, the ship entered nothing.
        const away = new Entity();
        for (const [component, value] of ship.components) {
            away.components.set(component, value);
        }
        const at = ship.components.get(MovementStateComponent)!;
        away.components.set(MovementStateComponent, {
            ...at, position: new Position(at.position.x + 600, at.position.y),
        });
        expect(wormholeEntered(away, room.display.entities, Infinity,
            () => DRAW)).toBeUndefined();
    }, 120_000);

    // ── A mission's move (Mxxx / Nxxx) ──────────────────────────────────

    const BIT = 4242;
    const refusal: RefusedMission = {
        missionId: SYNTHETIC.missions.musterCall,
        creditsDelta: 750,
        bitsSet: [BIT],
        moveToSystem: {
            systemId: SYNTHETIC.systems.kestrel, keepCoordinates: true,
        },
    };

    async function aboutToRefuse() {
        const room = await makeRoom(SYNTHETIC.systems.thessaly);
        await addPlayer(room, new Position(300, 120), ship => {
            ship.components.set(CreditsComponent, { credits: 9_000 });
            ship.components.set(MissionsComponent, new Map());
            ship.components.set(ControlBitsComponent, new Set<number>());
        });
        return room;
    }
    /** The session's side of sending the record (wireWorld). */
    function send(room: Room) {
        room.watch.noteRecordSent(room.display, refusal, room.now,
            (scratch, peerId) => applyRefuseMission(scratch, peerId, refusal));
        return room.client.refuseMission(refusal);
    }

    it('(control) a mission move whose event arrives is followed by the '
        + 'event', async () => {
        const room = await aboutToRefuse();
        await send(room);
        await room.step(30);
        expect(room.delivered).toEqual(['MissionSystemMoveEvent']);
        expect(room.followed.move[0].entity.components
            .get(CreditsComponent)?.credits).toBe(9_750);
        await room.wait(3 * LOST_TRANSFER_GRACE_MS);
        expect(room.followed.move.length).toBe(1);
        expect(room.watch.missingShip).toBeUndefined();
    }, 120_000);

    it('a mission move a resync swallowed: the client still arrives, with '
        + 'everything the record did', async () => {
        const room = await aboutToRefuse();
        await send(room);
        // Applied, and the resync starts before that step's frame is taken.
        for (let i = 0; i < 30 && room.world.entities.has(SHIP); i++) {
            await room.stepUnseen();
        }
        expect(room.world.entities.has(SHIP)).toBeFalse();
        await room.stall(60);
        await resync(room);
        const frame = room.pump();
        expect(frame.removed).toContain(SHIP);
        expect(room.emitted.move.length).toBeGreaterThan(0);
        expect(room.delivered).toEqual([]);
        expect(room.watch.missingShip?.verdict.kind).toBe('move');
        await room.wait(LOST_TRANSFER_GRACE_MS + 200);
        expect(room.followed.move.length)
            .withContext('followed from state').toBe(1);
        const [followed] = room.followed.move;
        const truth = room.emitted.move[room.emitted.move.length - 1];
        expect(followed.uuid).toBe(SHIP);
        expect(followed.systemId).toBe(SYNTHETIC.systems.kestrel);
        expect(followed.keepCoordinates).toBeTrue();
        // The record's own effects, which the display never saw: the
        // simulation applied them on the tick it took the ship.
        expect(followed.entity.components.get(CreditsComponent)?.credits)
            .toBe(9_750);
        expect(followed.entity.components.get(CreditsComponent)?.credits)
            .toBe(truth.entity.components.get(CreditsComponent)?.credits);
        expect([...followed.entity.components.get(ControlBitsComponent) ?? []])
            .toEqual([...truth.entity.components.get(ControlBitsComponent) ?? []]);
        expect(followed.entity.components.get(ControlBitsComponent)?.has(BIT))
            .toBeTrue();
        expect(followed.entity.components.has(PlanetTargetComponent)).toBeFalse();

        const kestrel = await arriveIn(SYNTHETIC.systems.kestrel, room,
            followed.entity);
        const ship = kestrel.world.entities.get(SHIP);
        expect(ship).withContext('the ship is in Kestrel').toBeDefined();
        expect(ship!.components.get(CreditsComponent)?.credits).toBe(9_750);
        const at = ship!.components.get(MovementStateComponent)!.position;
        expect(at.x).toBeCloseTo(300, 0);
        expect(at.y).toBeCloseTo(120, 0);
    }, 120_000);

    it('a record sent long before is no explanation for a later loss',
        async () => {
            const room = await aboutToRefuse();
            room.watch.noteRecordSent(room.display, refusal, room.now);
            room.now += PENDING_MOVE_MS + 1;
            await room.host.removeEntity(SHIP);
            await room.step(3);
            expect(room.watch.missingShip?.verdict.kind).toBe('unknown');
        }, 120_000);

    // ── What is not a lost transfer ─────────────────────────────────────

    it('an ordinary resync removes nothing and the watch sees nothing',
        async () => {
            const room = await makeRoom(SYNTHETIC.systems.thessaly);
            await addPlayer(room, new Position(300, 120));
            await room.stall(120);
            await resync(room);
            const frame = room.pump();
            expect(frame.removed).not.toContain(SHIP);
            expect(room.display.entities.has(SHIP)).toBeTrue();
            await room.wait(3 * LOST_TRANSFER_GRACE_MS);
            expect(room.watch.missingShip).toBeUndefined();
            expect(room.followed).toEqual({ hyper: [], gate: [], move: [] });
        }, 120_000);

    it('a landing is not a lost jump: the pump took the ship out itself',
        async () => {
            const room = await jumping();
            // LandEvent seen: the state is `landing` / `landed`, and the
            // docking frame removes the ship from the simulation.
            room.inSpace = false;
            await room.host.removeEntity(SHIP);
            await room.step(3);
            expect(room.display.entities.has(SHIP)).toBeFalse();
            await room.wait(3 * LOST_TRANSFER_GRACE_MS);
            expect(room.watch.missingShip).toBeUndefined();
            expect(room.followed.hyper).toEqual([]);
        }, 120_000);

    it('a death is not a lost jump, with its event or without', async () => {
        // With the DeathEvent in the removal's frame.
        const room = await jumping();
        room.display.emit(DeathEvent, {
            time: 0, delta_s: 0, delta_ms: 0, frame: 0,
        }, [SHIP]);
        const removal: SimulationFrame = {
            added: [], changed: [], removed: [SHIP], events: [],
        };
        const apply = (r: Room) => {
            applySimulationFrame(removal, r.serializer, r.display, {
                emitEvents: true,
                onRemove: (uuid, entity) => r.watch.noteRemoved(r.display,
                    uuid, entity, r.serializer, r.now),
            });
            r.watch.endFrame();
        };
        apply(room);
        expect(room.watch.missingShip).toBeUndefined();

        // Without it (a resync swallowed the DeathEvent too): the ship
        // was last seen exploding, mid-jump or not.
        syncedComponents.clear();
        const other = await jumping();
        other.display.entities.get(SHIP)!.components
            .set(ExplodingComponent, 123);
        apply(other);
        expect(other.watch.missingShip?.verdict.kind).toBe('death');
        other.now += 3 * LOST_TRANSFER_GRACE_MS;
        other.watch.check(other.display, other.now);
        await settle();
        expect(other.followed.hyper).toEqual([]);
    }, 120_000);

    describe('a destroyed ship that nobody can say died', () => {
        /** A ship of `hull` in the room, as the player's client puts it in. */
        async function put(room: Room, uuid: string, hull: string,
            position: Position, dress: (ship: Entity) => void) {
            const gameData = await getSyntheticGameData();
            const ship = makeShip(await gameData.data.Ship.get(hull));
            ship.components.set(MovementStateComponent, {
                accelerating: 0, position, rotation: new Angle(0),
                turnBack: false, turning: 0, velocity: new Vector(0, 0),
            });
            await completeEntity(room.world, ship);
            dress(ship);
            await room.client.addEntity(uuid, ship);
            await room.step(5);
        }
        /** The player in a hull that takes 140 ticks to explode, and the
         * session's watch for the end of the game. */
        async function inWarden({ respawn = false } = {}) {
            const room = await makeRoom(SYNTHETIC.systems.thessaly);
            await put(room, SHIP, SYNTHETIC.ships.warden, new Position(-2000, 0), ship => {
                ship.components.set(ControlledByComponent, { peerId: PEER });
                if (!respawn) { ship.components.set(NoRespawnComponent, {}); }
            });
            const game = { ended: 0, title: 0 };
            watches.push(watchPlayerDeath(room.display, {
                endGame: () => { game.ended++; },
                holdSavesForDeath: () => undefined,
            } as unknown as PlayerPersistence, 20));
            const title = playerKilled.subscribe(() => { game.title++; });
            watches.push(() => title.unsubscribe());
            return { room, game };
        }
        const watches: (() => void)[] = [];
        afterEach(() => {
            watches.splice(0).forEach(stop => stop());
            cancelPlayerKill();
        });
        const selfDestruct = (room: Room) =>
            room.host.controlEvents(press('selfDestruct', 'start'));
        let given: number;
        beforeEach(() => {
            given = 0;
            const sub = shipGivenUp.subscribe(() => { given++; });
            watches.push(() => sub.unsubscribe());
        });
        /** Steps (of 16 ms) in which a death holds the view. */
        const HOLD = Math.ceil(PLAYER_KILLED_TITLE_DELAY_MS / 16);
        /** The hit is seen, and the explosion ends in the silence. */
        const lose = async (room: Room) => {
            selfDestruct(room);
            await room.step(60);
            await room.stall(150);
            await resync(room);
            await room.step(1);
        };
        const putBack = (room: Room) => {
            const ship = new Entity();
            ship.components.set(PlayerShipSelector, undefined);
            room.display.entities.set('back', ship);
        };

        it('gives the ship up once a death would have', async () => {
            const { room, game } = await inWarden();
            await lose(room);
            expect(room.watch.destroyedShipMissing).toBeTrue();
            await room.step(HOLD - 5);
            expect(given).toBe(0);
            await room.step(10);
            expect(given).toBeGreaterThan(0);
            expect(room.delivered).toEqual([]);
            expect(game).toEqual({ ended: 0, title: 0 });
        }, 120_000);

        it('not while the simulation stands still: the ship may come '
            + 'with its next frame', async () => {
            const { room } = await inWarden();
            await lose(room);
            await room.wait(4 * PLAYER_KILLED_TITLE_DELAY_MS);
            expect(given).toBe(0);
            // A resync that lasts, and lands.
            await resync(room);
            await room.step(20);
            expect(given).toBe(0);
        }, 120_000);

        it('not while the connection is down, or just back', async () => {
            const { room } = await inWarden();
            await lose(room);
            room.connected = false;
            await room.step(2 * HOLD);
            expect(given).toBe(0);
            room.connected = true;
            room.watch.noteConnectionChange(room.now);
            await room.step(Math.floor(CONNECTION_HOLD_MS / 16) - 5);
            expect(given).toBe(0);
            await room.step(10);
            expect(given).toBeGreaterThan(0);
        }, 120_000);

        it('not while the ship may be on its way back, however long ago the '
            + 'connection came', async () => {
            const { room } = await inWarden();
            await lose(room);
            room.watch.noteConnectionChange(room.now);
            room.reentering = true;
            await room.step(Math.ceil(CONNECTION_HOLD_MS / 16) + 2 * HOLD);
            expect(given).toBe(0);
            // It is put back, or was not to be: some frames say which.
            room.reentering = false;
            await room.step(HOLD - 5);
            expect(given).toBe(0);
            await room.step(10);
            expect(given).toBeGreaterThan(0);
        }, 120_000);

        for (const [what, happens] of [
            ['a re-entry', room => { room.reentering = true; }],
            ['a connection', room => { room.connected = false; }],
            ['a simulation that stands still', () => undefined],
        ] as [string, (room: Room) => void][]) {
            it(`but nobody waits for ever for ${what}`, async () => {
                const { room } = await inWarden();
                await lose(room);
                happens(room);
                // (The page was in the background: nobody waited.)
                room.now += 2 * SHIP_GIVEN_UP_MS;
                await room.wait(SHIP_GIVEN_UP_MS - 1000);
                expect(given).toBe(0);
                await room.wait(1500);
                expect(given).toBeGreaterThan(0);
            }, 120_000);
        }

        for (const [verdict, goes] of [
            ['hyper', jumping],
            ['wormhole', () => atTheRift(0)],
            ['move', async () => {
                const room = await aboutToRefuse();
                room.watch.noteRecordSent(room.display, refusal, room.now);
                return room;
            }],
        ] as ['hyper' | 'wormhole' | 'move', () => Promise<Room>][]) {
            it(`not a ship that went elsewhere (${verdict}), whatever was `
                + 'seen before', async () => {
                const room = await goes();
                room.seenDestroyed = true;
                applySimulationFrame({
                    added: [], changed: [], removed: [SHIP], events: [],
                }, room.serializer, room.display, {
                    emitEvents: true,
                    onRemove: (uuid, entity) => room.watch.noteRemoved(
                        room.display, uuid, entity, room.serializer, room.now),
                });
                expect(room.watch.missingShip?.verdict.kind).toBe(verdict);
                expect(room.watch.destroyedShipMissing).toBeFalse();
            }, 120_000);
        }

        it('not when the ship turns up after all', async () => {
            const { room } = await inWarden();
            await lose(room);
            await room.step(HOLD - 20);
            putBack(room);
            expect(room.watch.destroyedShipMissing).toBeFalse();
            await room.step(2 * HOLD);
            expect(given).toBe(0);
        }, 120_000);

        it('not once the player is docked or on the way elsewhere', async () => {
            const { room } = await inWarden();
            await lose(room);
            room.inSpace = false;
            expect(room.watch.destroyedShipMissing).toBeFalse();
            await room.step(2 * HOLD);
            expect(given).toBe(0);
        }, 120_000);

        it('not a ship that nobody saw destroyed', async () => {
            const { room } = await inWarden();
            await room.step(60);
            await room.host.removeEntity(SHIP);
            await room.step(2 * HOLD);
            expect(room.watch.missingShip?.verdict.kind).toBe('unknown');
            expect(given).toBe(0);
        }, 120_000);

        it('not with "Respawn after death" on: the ship is back',
            async () => {
                const { room } = await inWarden({ respawn: true });
                await lose(room);
                expect(room.display.entities.has(SHIP)).toBeTrue();
                expect(room.watch.missingShip).toBeUndefined();
                await room.step(2 * HOLD);
                expect(given).toBe(0);
            }, 120_000);

        it('not for another player\'s ship', async () => {
            const { room } = await inWarden();
            await put(room, 'other', SYNTHETIC.ships.skiff,
                new Position(2000, 0), ship => {
                    ship.components.set(ControlledByComponent, { peerId: 'b' });
                });
            await room.host.removeEntity('other');
            await room.step(2 * HOLD);
            expect(given).toBe(0);
        }, 120_000);
    });

    it('a ship a correction puts straight back was never lost', async () => {
        const room = await jumping();
        const kept = room.display.entities.get(SHIP)!;
        applySimulationFrame({
            added: [], changed: [], removed: [SHIP], events: [],
        }, room.serializer, room.display, {
            emitEvents: true,
            onRemove: (uuid, entity) => room.watch.noteRemoved(room.display,
                uuid, entity, room.serializer, room.now),
        });
        room.watch.endFrame();
        expect(room.watch.missingShip?.verdict.kind).toBe('hyper');
        room.now += LOST_TRANSFER_GRACE_MS / 2;
        room.watch.check(room.display, room.now);
        // Back within the grace period.
        room.display.entities.set(SHIP, kept);
        room.now += LOST_TRANSFER_GRACE_MS;
        room.watch.check(room.display, room.now);
        await settle();
        expect(room.watch.missingShip).toBeUndefined();
        expect(room.followed.hyper).toEqual([]);
    }, 120_000);

    it('holds off around a reconnect, whose re-entry puts the fleet back',
        async () => {
            const room = await jumping();
            const removed = () => {
                applySimulationFrame({
                    added: [], changed: [], removed: [SHIP], events: [],
                }, room.serializer, room.display, {
                    emitEvents: true,
                    onRemove: (uuid, entity) => room.watch.noteRemoved(
                        room.display, uuid, entity, room.serializer, room.now),
                });
                room.watch.endFrame();
            };
            room.connected = false;
            room.watch.noteConnectionChange(room.now);
            removed();
            room.now += 5 * LOST_TRANSFER_GRACE_MS + CONNECTION_HOLD_MS;
            room.watch.check(room.display, room.now);
            await settle();
            expect(room.followed.hyper).withContext('while disconnected')
                .toEqual([]);
            // Reconnected under a new identity: held for the hold time.
            room.connected = true;
            room.watch.noteConnectionChange(room.now);
            room.now += CONNECTION_HOLD_MS - 100;
            room.watch.check(room.display, room.now);
            await settle();
            expect(room.followed.hyper).withContext('just reconnected')
                .toEqual([]);
            // The fleet never came back: the jump is followed after all.
            room.now += 200;
            room.watch.check(room.display, room.now);
            await settle();
            expect(room.followed.hyper.length).toBe(1);
        }, 120_000);

    it('a ship gone with no sign of a transfer is reported, not sent '
        + 'anywhere', async () => {
        const room = await makeRoom(SYNTHETIC.systems.thessaly);
        await addPlayer(room, new Position(300, 120));
        const errors = spyOn(console, 'error');
        await room.host.removeEntity(SHIP);
        await room.step(3);
        expect(room.watch.missingShip?.verdict.kind).toBe('unknown');
        await room.wait(3 * LOST_TRANSFER_GRACE_MS);
        expect(room.followed).toEqual({ hyper: [], gate: [], move: [] });
        expect(errors).toHaveBeenCalledTimes(1);
    }, 120_000);
});
