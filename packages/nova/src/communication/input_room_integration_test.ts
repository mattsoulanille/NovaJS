import 'jasmine';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { makeShip, ShipDataComponent, TargetComponent } from '../nova_plugin/ship/index.js';
import { makeNpc } from '../nova_plugin/npc/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { ControlledByComponent, PEER_LOCAL_COMPONENTS } from '../nova_plugin/player/index.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';
import { DesyncInfo, RollbackRelay } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { DesyncDump, InputRecord, unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { MAX_UNCONFIRMED_TICKS, SimulationBridgeHost } from './simulation_bridge_host.js';
import { newHost } from './host_for_specs.js';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from './simulation_test_fixture.js';

/**
 * The pure input-driven room, end to end with real bridge hosts and a
 * real relay (mock sockets): peers exchange only input records, and
 * their worlds converge to identical state.
 */
describe('Input-driven rooms', () => {
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;

    // The relays here have no settle window: every tick is final at once, so
    // the archive stands at the relay's clock, and a record behind it is
    // retimed, which is what most of these are about. (The window has its own
    // specs: late_inputs_test.ts, and the late traffic below.)
    beforeEach(() => {
        comms = new Map([
            ['server', new MockCommunicator('server')],
            ['a', new MockCommunicator('a')],
            ['b', new MockCommunicator('b')],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        relay = new RollbackRelay(comms.get('server')!, 
            { autoClock: false, settleWindowMs: 0 });
    });

    afterEach(() => {
        relay.close();
    });

    // Most specs here are choreography-sensitive (pinned systems,
    // marginal dogfights), so peers default to npcs: false — the same
    // adaptation as pinning the bay-escort spec to an asteroid-free
    // system. Every world in a room (peers AND the archive) must agree
    // on the flag: it is genesis state. The NPC-traffic spec opts in.
    async function makePeer(peerId: string, systemId?: string,
        options?: ConstructorParameters<typeof SimulationBridgeHost>[2],
        HostClass: typeof SimulationBridgeHost = SimulationBridgeHost,
        npcs = false) {
        const gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        systemId ??= [...ids.System].sort()[0]!;
        const world = await makeSystem(systemId, gameData, 'worker', { npcs });
        world.resources.set(CommunicatorResource, comms.get(peerId)!);
        const host = await newHost(world, gameData, options, HostClass);
        const serializer = world.resources.get(
            (await import('nova_ecs/plugins/serializer_plugin')).SerializerResource)!;
        const client = new SimulationBridgeClient(host, serializer);
        return { world, host, client };
    }

    async function makePeerShip(peerId: string, world: World) {
        const gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        const shipData = await gameData.data.Ship.get([...ids.Ship].sort()[0]!);
        const ship = makeShip(shipData);
        ship.components.set(ControlledByComponent, { peerId });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(peerId === 'a' ? 100 : -100, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        return ship;
    }

    it('converges two peers exchanging only input records', async () => {
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');

        // Each peer inserts its own ship (an input record, relayed).
        // Ship a carries a STALE saved secondary selection (a weapon
        // its loadout does not own): looking it up must never create
        // a phantom WeaponsState entry — WeaponsState used to be a
        // DefaultMap on a live world (it is derived as a plain Map now,
        // outfit_plugin.ts), and a created-on-lookup entry is hashed
        // state that survives only on worlds that never wire-restore
        // (the archive), the archive-vs-everyone desync class.
        const shipA = await makePeerShip('a', peerA.world);
        const { ActiveSecondaryWeapon } =
            await import('../nova_plugin/combat/index.js');
        shipA.components.set(ActiveSecondaryWeapon,
            { secondary: 'bogus:999' });
        await peerA.client.addEntity('ship a', shipA);
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));

        for (let tick = 1; tick <= 120; tick++) {
            if (tick === 10) {
                peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
            }
            if (tick === 20) {
                peerB.host.controlEvents([{ action: 'turnLeft', state: 'start' }]);
                peerB.host.controlEvents([{ action: 'firePrimary', state: 'start' }]);
            }
            peerA.host.step();
            peerB.host.step();
            // Insertion records integrate after async staging; real
            // clients await every step, so yield like they do.
            await new Promise(resolve => setImmediate(resolve));
        }
        // A few quiet ticks so the final records cross over.
        for (let i = 0; i < 5; i++) {
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashA.hash).toEqual(hashB.hash);
        // The stale secondary created no phantom weapon entry.
        const { WeaponsStateComponent } =
            await import('../nova_plugin/ship/index.js');
        for (const peer of [peerA, peerB]) {
            const weapons = peer.world.entities.get('ship a')!
                .components.get(WeaponsStateComponent)!;
            expect(weapons.has('bogus:999')).toBeFalse();
        }
        // Both worlds contain both ships.
        expect(peerA.world.entities.has('ship a')).toBeTrue();
        expect(peerA.world.entities.has('ship b')).toBeTrue();
        expect(peerB.world.entities.has('ship a')).toBeTrue();
        expect(peerB.world.entities.has('ship b')).toBeTrue();
    }, 120_000);

    it('analog steering and explicit targets stay in lockstep across peers', async () => {
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));

        for (let tick = 1; tick <= 120; tick++) {
            if (tick === 10) {
                // Pure analog steering: no digital control ever
                // touches this ship (the virtual-joystick case).
                peerA.host.analogControl({ heading: 0.75, throttle: 1 });
            }
            if (tick >= 20 && tick < 60 && tick % 2 === 0) {
                // Wiggle the stick with per-frame updates.
                peerA.host.analogControl({
                    heading: 0.75 + tick / 100,
                    throttle: (60 - tick) / 40,
                });
            }
            if (tick === 30) {
                // Tap-to-target plus firing on it.
                peerB.host.setTarget('ship a');
                peerB.host.controlEvents([
                    { action: 'firePrimary', state: 'start' }]);
            }
            if (tick === 70) {
                // Stick released: both axes back to digital control.
                peerA.host.analogControl({ heading: null, throttle: null });
            }
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        for (let i = 0; i < 5; i++) {
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashA.hash).toEqual(hashB.hash);
        // The analog input actually flew A's ship somewhere.
        const movement = peerA.world.entities.get('ship a')!
            .components.get(MovementStateComponent)!;
        expect(movement.velocity.length).toBeGreaterThan(0);
        // The explicit target stuck, on both peers.
        expect(peerB.world.entities.get('ship b')!
            .components.get(TargetComponent)!.target).toEqual('ship a');
        expect(peerA.world.entities.get('ship b')!
            .components.get(TargetComponent)!.target).toEqual('ship a');
    }, 120_000);

    it('a mission escort\'s orders reach both peers: Hold, then back to '
        + 'protecting on Formation (reference "Mission escort orders, '
        + 'missionescort")', async () => {
            const peerA = await makePeer('a');
            const peerB = await makePeer('b');
            const { MissionsComponent, MissionShipComponent, EscortCommandComponent } =
                await import('../nova_plugin/player/index.js');
            const { FormationComponent } = await import('../nova_plugin/npc/index.js');
            const { FiringGroupComponent } = await import('../nova_plugin/ship/index.js');
            const MISSION = 'nova:930';
            const shipA = await makePeerShip('a', peerA.world);
            // A holds the mission (the owner-tether cleanup needs it).
            shipA.components.set(MissionsComponent, new Map([[MISSION, {
                id: MISSION, acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null,
            }]]));
            await peerA.client.addEntity('ship a', shipA);
            await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));
            const step = async (ticks: number) => {
                for (let i = 0; i < ticks; i++) {
                    peerA.host.step();
                    peerB.host.step();
                    await new Promise(resolve => setImmediate(resolve));
                }
            };
            await step(10);
            // Its protect-the-player escort, as mission_ship_spawn builds
            // one: an NPC in A's formation and firing group.
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            const escortData = await gameData.data.Ship.get([...ids.Ship].sort()[0]!);
            const escort = makeNpc(escortData!);
            const escortMovement = escort.components.get(MovementStateComponent)!;
            escortMovement.position = new Position(100, 250);
            escortMovement.rotation = new Angle(1);
            escortMovement.velocity = new Vector(0, 0);
            escort.components.set(FormationComponent, { leader: 'ship a', slot: 0 });
            escort.components.set(FiringGroupComponent, { group: 'ship a' });
            escort.components.set(MissionShipComponent, { mission: MISSION, owner: 'ship a' });
            await completeEntity(peerA.world, escort);
            await peerA.client.addEntity('protector', escort);
            await step(20);
            const orderOn = (world: World) => world.entities.get('protector')
                ?.components.get(EscortCommandComponent);
            for (const peer of [peerA, peerB]) {
                expect(peer.world.entities.has('protector')).toBeTrue();
                expect(orderOn(peer.world)).toBeUndefined();
            }
            // A presses `v` (Hold Position): both peers see the order.
            peerA.host.controlEvents([{ action: 'holdPosition', state: 'start' }]);
            await step(2);
            peerA.host.controlEvents([{ action: 'holdPosition', state: false }]);
            await step(60); // Braked to rest.
            const where = (world: World, uuid: string) => Position.fromVectorLike(
                world.entities.get(uuid)!.components.get(MovementStateComponent)!.position);
            const heldAt = where(peerA.world, 'protector');
            const shipFrom = where(peerA.world, 'ship a');
            // ...and A flies off: the escort stays where it was told.
            peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
            await step(180);
            for (const peer of [peerA, peerB]) {
                expect(orderOn(peer.world)).toEqual({ command: 'holdPosition' });
                expect(where(peer.world, 'ship a').subtract(shipFrom).length)
                    .toBeGreaterThan(150);
                expect(where(peer.world, 'protector').subtract(heldAt).length)
                    .toBeLessThan(15);
            }
            peerA.host.controlEvents([{ action: 'accelerate', state: false }]);
            // `c` (Formation): back to protecting on both peers.
            peerA.host.controlEvents([{ action: 'formation', state: 'start' }]);
            await step(2);
            peerA.host.controlEvents([{ action: 'formation', state: false }]);
            await step(10);
            for (const peer of [peerA, peerB]) {
                expect(orderOn(peer.world)).toBeUndefined();
            }
            const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
            const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
            expect(hashA.hash).toEqual(hashB.hash);
        }, 120_000);

    it('a late joiner reconstructs the world from the input log', async () => {
        const peerA = await makePeer('a');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 60; tick++) {
            if (tick === 5) {
                peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
            }
            peerA.host.step();
            relay.advanceTicks(1);
        }

        // B joins late: genesis + the relay's log reconstructs A's world.
        const peerB = await makePeer('b');
        const joined = await peerB.host.joinRoom();
        expect(joined).toBeTrue();

        // Align the worlds: the joiner extrapolates the relay clock
        // from wall time, so with the test's manual clock either side
        // may be ahead.
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
    }, 120_000);

    it('a late joiner reconstructs from an archived baseline plus the log tail', async () => {
        // Replace the plain relay with one wired to a trailing archive
        // (short interval so the test stays quick).
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            return makeSystem([...ids.System].sort()[0]!, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 30, autoUpdate: false });

        const peerA = await makePeer('a');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 90; tick++) {
            if (tick === 5) {
                peerA.host.controlEvents(
                    [{ action: 'accelerate', state: 'start' }]);
            }
            peerA.host.step();
            relay.advanceTicks(1);
            if (tick % 10 === 0) {
                await archive.update();
            }
        }
        await archive.update();
        expect(archive.latest).toBeDefined();
        expect(archive.latest!.tick).toBeGreaterThanOrEqual(60);
        // The log before the *previous* baseline is gone (one interval
        // of extra log stays behind `latest` for desync incident
        // records): reconstruction can no longer start from genesis.
        expect(archive.previous).toBeDefined();
        expect(archive.previous!.tick).toBeLessThan(archive.latest!.tick);
        expect(relay.inputLog.every(
            record => record.tick > archive!.previous!.tick)).toBeTrue();

        const peerB = await makePeer('b');
        let baselineTick: number | undefined;
        comms.get('b')!.messages.subscribe(({ message }) => {
            const rollbackMessage = unwrapRollbackMessage(message);
            if (rollbackMessage?.kind === 'catchUp') {
                baselineTick = rollbackMessage.baseline?.tick;
            }
        });
        const joined = await peerB.host.joinRoom();
        expect(joined).toBeTrue();
        expect(baselineTick).toBe(archive.latest!.tick);

        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
    }, 240_000);

    it('the archive tracks a land, ship purchase, and relaunch', async () => {
        // The spaceport flow as the room sees it: removeEntity at
        // landing, then addEntity of a *different* ship on the same
        // uuid at departure. The archive must simulate it identically
        // to the peers (live, the archive diverged around this
        // sequence).
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            return makeSystem([...ids.System].sort()[0]!, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 30, autoUpdate: false });

        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));

        const step = async (ticks: number) => {
            for (let i = 0; i < ticks; i++) {
                peerA.host.step();
                peerB.host.step();
                relay.advanceTicks(1);
                await new Promise(resolve => setImmediate(resolve));
            }
            await archive!.update();
        };

        await step(35);
        // Land: the ship leaves the simulation.
        peerA.client.removeEntity('ship a');
        await step(35);
        // Depart with a purchased ship: a fresh entity, same uuid.
        const gameData = await getSyntheticGameData();
        // A DIFFERENT hull from the one that landed (a Heron Warden
        // where a Wren Skiff took off), which is the whole point.
        const carrierData = await gameData.data.Ship.get(SYNTHETIC.ships.warden);
        const carrier = makeShip(carrierData!);
        carrier.components.set(ControlledByComponent, { peerId: 'a' });
        await peerA.client.addEntity('ship a', carrier);
        await step(90);

        const hashArchive = hashWorld(archive.archiveWorld!, PEER_LOCAL_COMPONENTS);
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        if (hashArchive.hash !== hashA.hash) {
            const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
            fail('Archive diverged: '
                + diffWorldHashes(hashArchive, hashA).slice(0, 10).join('; '));
        }
    }, 240_000);

    it('combat and a player death stay in lockstep across peers and the archive', async () => {
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            return makeSystem([...ids.System].sort()[0]!, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 60, autoUpdate: false });

        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        // A's controlled skiff between two warships: it will die
        // (exercising the respawn path) amid full combat (missiles,
        // turret bolts, beams, blasts) that every world — worker peers
        // and the node archive — must simulate identically.
        const ship = await makePeerShip('a', peerA.world);
        await peerA.client.addEntity('ship a', ship);
        const gameData = await getSyntheticGameData();
        // A Gannet Corsair (blasters and guided missiles; a Verge
        // raider, so xenophobic and alwaysAttacksPlayer — it opens on
        // the skiff) and a Heron Warden (a beam, a turret, point
        // defense and a fighter bay; Meridian, so it opens on the
        // corsair), both in weapons range of everything.
        for (const [i, [shipId, x]] of ([
            [SYNTHETIC.ships.corsair, -120], [SYNTHETIC.ships.warden, 320],
        ] as const).entries()) {
            const npcData = await gameData.data.Ship.get(shipId);
            const npc = makeNpc(npcData!);
            const movement = npc.components.get(MovementStateComponent)!;
            movement.position = new Position(x, 50);
            movement.rotation = new Angle(i === 0 ? Math.PI / 2 : -Math.PI / 2);
            movement.velocity = new Vector(0, 0);
            await completeEntity(peerA.world, npc);
            await peerA.client.addEntity(`npc ${i}`, npc);
        }

        for (let tick = 1; tick <= 900; tick++) {
            peerA.host.step();
            peerB.host.step();
            relay.advanceTicks(1);
            if (tick % 30 === 0) {
                await archive.update();
            }
            await new Promise(resolve => setImmediate(resolve));
        }
        await archive.update();

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        const hashArchive = hashWorld(archive.archiveWorld!, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        if (hashArchive.hash !== hashA.hash) {
            const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
            fail('Archive diverged: '
                + diffWorldHashes(hashArchive, hashA).slice(0, 10).join('; '));
        }
        // The player ship died and respawned (teleport bumps the
        // counter) — on every world, not just its owner's.
        const shipA = peerA.world.entities.get('ship a');
        expect(shipA).toBeDefined();
        expect(shipA!.components.get(MovementStateComponent)!.teleportCount ?? 0)
            .toBeGreaterThan(0);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
        expect(archive.archiveWorld!.entities.has('ship a')).toBeTrue();
    }, 240_000);

    it('bay escorts stay in lockstep across peers and the archive', async () => {
        // The live trigger for a persistent peers-vs-archive
        // divergence: a player cycling to their bay weapon and
        // launching escorts. Reproduce it through the real control
        // path with the archive stepping in its batched cadence.
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            return makeSystem(SYNTHETIC.systems.thessaly, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 60, autoUpdate: false });

        // An asteroid-free system (Thessaly Reach): this spec depends
        // on a marginal dogfight where at least one launched fighter
        // survives to fly home, and an asteroid field absorbing shots
        // tips that fight the other way.
        const peerA = await makePeer('a', SYNTHETIC.systems.thessaly);
        const peerB = await makePeer('b', SYNTHETIC.systems.thessaly);
        const gameData = await getSyntheticGameData();
        // A pilots a Heron Warden (it has a fighter bay, two skiffs in
        // it).
        const carrierData = await gameData.data.Ship.get(SYNTHETIC.ships.warden);
        // The prey mauls the carrier hard enough to push it below its
        // disable threshold mid-launch, and a DISABLED ship can't fire
        // its bay (ship disabling landed after this spec was written).
        // This spec is about escort lockstep, not attrition, so give
        // the carrier effectively indestructible armor THROUGH the ship
        // data (the armor Stat and disable threshold derive from it).
        // The custom ShipDataComponent is set before insertion, so it
        // rides the insertion record and every peer — and every
        // snapshot re-derivation — agrees.
        //
        // The stock Warden loadout carries no GUIDED weapon, and the
        // last act of this spec needs missiles homing in on another
        // player's ship, so a Harrier launcher and its ammo are bolted
        // on through the same ship data (outfits are what the weapon
        // and physics providers derive from, so this rides the
        // insertion record too).
        const toughCarrierData = {
            ...carrierData!,
            physics: { ...carrierData!.physics, armor: 1_000_000 },
            outfits: {
                ...carrierData!.outfits,
                [SYNTHETIC.outfits.launcher]: 1,
                [SYNTHETIC.outfits.missileAmmo]: 20,
            },
        };
        const carrier = makeShip(toughCarrierData);
        carrier.components.set(ShipDataComponent, toughCarrierData);
        carrier.components.set(ControlledByComponent, { peerId: 'a' });
        const carrierMovement = carrier.components.get(MovementStateComponent)!;
        carrierMovement.position = new Position(0, 300);
        carrierMovement.rotation = new Angle(0);
        carrierMovement.velocity = new Vector(0, 0);
        await completeEntity(peerA.world, carrier);
        await peerA.client.addEntity('ship a', carrier);
        // The dogfight victim: a second Heron Warden. (On stock data
        // this spec once used a Raven, but the tighter halved formation
        // spacing parks freshly launched fighters in the line of fire
        // and a Raven one-shots each fighter before the next launches —
        // no survivor ever flies home. Carrier-vs-carrier keeps a real
        // dogfight while letting a fighter live to return: the same
        // adaptation-not-weakening rule as pinning this spec to an
        // asteroid-free system.)
        const preyData = await gameData.data.Ship.get(SYNTHETIC.ships.warden);
        const prey = makeNpc(preyData!);
        const preyMovement = prey.components.get(MovementStateComponent)!;
        preyMovement.position = new Position(0, 800);
        preyMovement.rotation = new Angle(Math.PI);
        preyMovement.velocity = new Vector(0, 0);
        await completeEntity(peerA.world, prey);
        await peerA.client.addEntity('prey', prey);

        const step = async (ticks: number) => {
            for (let i = 0; i < ticks; i++) {
                peerA.host.step();
                peerB.host.step();
                relay.advanceTicks(1);
                if ((relay.tick % 30) === 0) {
                    await archive!.update();
                }
                await new Promise(resolve => setImmediate(resolve));
            }
        };

        // Populate the weapons map, acquire a target, cycle to the bay.
        // The target is set explicitly (the click/tap input record)
        // rather than with the 'r' key: 'r' takes the nearest HOSTILE
        // ship, and this spec's choreography needs the prey locked
        // whatever it thinks of the player.
        peerA.host.controlEvents([{ action: 'firePrimary', state: 'start' }]);
        await step(10);
        peerA.host.controlEvents([{ action: 'firePrimary', state: false }]);
        peerA.host.setTarget('prey');
        await step(5);
        const shipA = () => peerA.world.entities.get('ship a')!;
        const { ActiveSecondaryWeapon } =
            await import('../nova_plugin/combat/index.js');
        let foundBay = false;
        for (let cycle = 0; cycle < 8 && !foundBay; cycle++) {
            peerA.host.controlEvents([{ action: 'nextSecondary', state: 'start' }]);
            await step(3);
            const active = shipA().components.get(ActiveSecondaryWeapon);
            if (active?.secondary) {
                const weapon = await gameData.data.Weapon.get(active.secondary);
                foundBay = weapon?.type === 'BayWeaponData';
            }
        }
        expect(foundBay).toBeTrue();
        // Launch escorts. Fighters launch into FORMATION under the
        // escort-command framework (no auto-attack), so keep pressing
        // the attack command while the bay cycles: each press sends
        // every fighter launched so far at the player's target (the
        // prey), which fights back — the dogfight this spec's
        // choreography depends on.
        peerA.host.controlEvents([{ action: 'fireSecondary', state: 'start' }]);
        for (let volley = 0; volley < 6; volley++) {
            peerA.host.controlEvents([{ action: 'attack', state: 'start' }]);
            await step(2);
            peerA.host.controlEvents([{ action: 'attack', state: false }]);
            await step(64);
        }
        peerA.host.controlEvents([{ action: 'fireSecondary', state: false }]);
        await step(200);
        await archive.update();

        const bays = (world: World) =>
            [...world.entities.keys()].filter(key => key.includes(':bay:')).length;
        const launched = bays(peerA.world);
        expect(launched).toBeGreaterThan(0);
        expect(bays(peerB.world)).toBe(launched);
        expect(bays(archive.archiveWorld!)).toBe(launched);

        const compareAll = async (label: string) => {
            const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
            const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
            const hashArchive = hashWorld(
                archive!.archiveWorld!, PEER_LOCAL_COMPONENTS);
            expect(hashB.hash).toEqual(hashA.hash);
            if (hashArchive.hash !== hashA.hash) {
                const { diffWorldHashes } =
                    await import('nova_ecs/plugins/world_hash');
                fail(`Archive diverged (${label}): `
                    + diffWorldHashes(hashArchive, hashA).slice(0, 10).join('; '));
            }
        };
        await compareAll('after launch');

        // Remove the escorts' victim (their attack command completes,
        // dropping them back to formation), then order them home with
        // the returnToBay command — the return path whose (formerly
        // unregistered) escort-state components were lost in rollbacks
        // and resync baselines live.
        const returning = (world: World) => [...world.entities]
            .filter(([uuid]) => uuid.includes(':bay:'))
            .filter(([, entity]) => [...entity.components.keys()]
                .some(component => component.name === 'ReturnComponent'))
            .length;
        peerA.client.removeEntity('prey');
        await step(30);
        peerA.host.controlEvents([{ action: 'returnToBay', state: 'start' }]);
        await step(2);
        peerA.host.controlEvents([{ action: 'returnToBay', state: false }]);
        // Catch the escorts *mid-return*: how quickly they turn home and
        // how soon the carrier collects them depends on hull sizes and
        // where the dogfight ended, so step in small chunks and stop
        // while at least one escort is still flying home instead of
        // using a fixed step count (long enough for them to have
        // already been collected).
        for (let waited = 0;
            returning(peerA.world) === 0 && waited < 600; waited += 10) {
            await step(10);
        }
        await archive.update();
        expect(bays(peerB.world)).toBe(bays(peerA.world));
        expect(bays(archive.archiveWorld!)).toBe(bays(peerA.world));
        expect(returning(peerA.world)).toBeGreaterThan(0);
        await compareAll('during the return flight');

        // A fresh peer reconstructing from a baseline captured
        // mid-return must see escorts that can still return home:
        // exactly the state resyncs lost live.
        const commC = new MockCommunicator('c');
        commC.mockPeers = comms;
        comms.set('c', commC);
        for (const comm of comms.values()) {
            comm.peers.current.next(new Set(comms.keys()));
        }
        // The late joiner builds the ROOM's system: a room is one system,
        // and every sim-minted uuid now carries its system id (IdFactory),
        // so a peer that built a different system's world would mint a
        // different id for the same projectile and diverge on contact.
        // (It used to pass by accident: bare `projectile:N` ids were
        // system-agnostic.)
        const peerC = await makePeer('c', SYNTHETIC.systems.thessaly);
        expect(await peerC.host.joinRoom()).toBeTrue();
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            // C steps alone to catch up; if C landed ahead (its clock
            // estimate extrapolates wall time against the test's
            // manual relay clock), A and B advance together so their
            // lockstep survives.
            while (frame(peerC.world) < frame(peerA.world)) {
                peerC.host.step();
            }
            while (frame(peerA.world) < frame(peerC.world)) {
                await step(1);
            }
        }
        expect(returning(peerC.world)).toBe(returning(peerA.world));
        const hashC = hashWorld(peerC.world, PEER_LOCAL_COMPONENTS);
        expect(hashC.hash)
            .toEqual(hashWorld(peerA.world, PEER_LOCAL_COMPONENTS).hash);

        // Now the other live desync recipe: with escorts still in
        // flight, another player's ship arrives and takes weapon hits
        // (guided missiles home in, detonate, and blast it).
        const victim = await makePeerShip('b', peerB.world);
        await peerB.client.addEntity('ship b', victim);
        await step(10);
        // Lock the other player's ship explicitly: it has done nothing
        // to us yet, so it is not hostile and 'r' would skip it (that
        // is the point of the aggression layer — hostility toward
        // another player has to be earned).
        peerA.host.setTarget('ship b');
        await step(3);
        // Cycle from the bay back to the guided missile, then hold
        // fire. (Reset to "no secondary" first, then step forward until
        // the Harrier is the live selection — the carrier has two
        // secondaries and the spec needs the guided one, not whichever
        // the weapons map happens to list first.)
        peerA.host.controlEvents([{ action: 'resetSecondary', state: 'start' }]);
        await step(3);
        for (let cycle = 0; cycle < 8; cycle++) {
            peerA.host.controlEvents(
                [{ action: 'nextSecondary', state: 'start' }]);
            await step(3);
            if (shipA().components.get(ActiveSecondaryWeapon)?.secondary
                === SYNTHETIC.weapons.missile) {
                break;
            }
        }
        expect(shipA().components.get(ActiveSecondaryWeapon)?.secondary)
            .withContext('the carrier must be holding its guided missile')
            .toEqual(SYNTHETIC.weapons.missile);
        peerA.host.controlEvents([{ action: 'fireSecondary', state: 'start' }]);
        // The victim must actually have been hit for this to prove
        // anything. Watch the shield during the volley: it recharges,
        // so a check after the quiet tail can miss real hits.
        const { ShieldComponent } =
            await import('../nova_plugin/ship/index.js');
        let minVictimShield = Infinity;
        const watchVictim = () => {
            const shield = peerA.world.entities.get('ship b')
                ?.components.get(ShieldComponent);
            if (shield) {
                minVictimShield = Math.min(minVictimShield, shield.current);
            }
        };
        for (let i = 0; i < 400; i++) {
            await step(1);
            watchVictim();
        }
        peerA.host.controlEvents([{ action: 'fireSecondary', state: false }]);
        for (let i = 0; i < 120; i++) {
            await step(1);
            watchVictim();
        }
        await archive.update();

        const victimShield = peerA.world.entities.get('ship b')
            ?.components.get(ShieldComponent);
        expect(victimShield).toBeDefined();
        expect(minVictimShield).toBeLessThan(victimShield!.max);
        await compareAll('after missile hits on a player ship');
        for (const world of [peerA.world, peerB.world]) {
            const policies = world.resources.get(
                (await import('nova_ecs/plugins/snapshot_plugin'))
                    .SnapshotPoliciesResource)!;
            expect([...policies.unhandled]).toEqual([]);
            expect([...policies.unhandledWire]).toEqual([]);
        }

        // Every piece of simulation state must have an explicit
        // snapshot and wire strategy: a silently skipped component is
        // exactly how the escort desync got out of CI.
        const { SnapshotPoliciesResource } =
            await import('nova_ecs/plugins/snapshot_plugin');
        for (const world of [peerA.world, peerB.world, archive.archiveWorld!]) {
            const policies = world.resources.get(SnapshotPoliciesResource)!;
            expect([...policies.unhandled]).toEqual([]);
            expect([...policies.unhandledWire]).toEqual([]);
        }
    }, 240_000);

    it('NPC traffic stays in lockstep across peers and the archive', async () => {
        // The new deterministic NPC population (npc_spawn_plugin /
        // npc_ai_plugin): every world in the room — both peers and the
        // node archive — must genesis the same ships and simulate
        // their AI identically, including decisions, steering,
        // departures, and respawns.
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            return makeSystem(SYNTHETIC.systems.thessaly, gameData, 'node', { npcs: true });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 60, autoUpdate: false });

        // Thessaly Reach: no asteroids, AvgShips 6, a düde table of
        // Meridian traders and patrols and a Person list of its own.
        const peerA = await makePeer('a', SYNTHETIC.systems.thessaly, undefined,
            SimulationBridgeHost, true);
        const peerB = await makePeer('b', SYNTHETIC.systems.thessaly, undefined,
            SimulationBridgeHost, true);
        await peerA.client.addEntity('ship a',
            await makePeerShip('a', peerA.world));

        const countNpcs = (world: World) => [...world.entities.values()]
            .filter(entity => [...entity.components.keys()]
                .some(component => component.name === 'NpcComponent'))
            .length;
        expect(countNpcs(peerA.world)).toBeGreaterThan(0);
        expect(countNpcs(peerB.world)).toBe(countNpcs(peerA.world));

        // Long enough for several NPC decision intervals and some
        // planet traffic.
        for (let tick = 1; tick <= 600; tick++) {
            peerA.host.step();
            peerB.host.step();
            relay.advanceTicks(1);
            if (tick % 30 === 0) {
                await archive.update();
            }
            await new Promise(resolve => setImmediate(resolve));
        }
        await archive.update();

        expect(countNpcs(peerB.world)).toBe(countNpcs(peerA.world));
        expect(countNpcs(archive.archiveWorld!)).toBe(countNpcs(peerA.world));

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        const hashArchive = hashWorld(
            archive.archiveWorld!, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        if (hashArchive.hash !== hashA.hash) {
            const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
            fail('Archive diverged: '
                + diffWorldHashes(hashArchive, hashA).slice(0, 10).join('; '));
        }

        // NPC state must have full snapshot/wire coverage (the same
        // guarantee the bay-escort spec enforces).
        const { SnapshotPoliciesResource } =
            await import('nova_ecs/plugins/snapshot_plugin');
        for (const world of [peerA.world, peerB.world, archive.archiveWorld!]) {
            const policies = world.resources.get(SnapshotPoliciesResource)!;
            expect([...policies.unhandled]).toEqual([]);
            expect([...policies.unhandledWire]).toEqual([]);
        }
    }, 240_000);

    it('an insertion record survives staging failures via retries', async () => {
        // The Android incident's first half: one flaky fetch while
        // staging a relayed addEntity silently dropped the record, so
        // the peer was missing a whole ship — permanently diverged.
        // Staging now retries.
        class FlakyStagingHost extends SimulationBridgeHost {
            failuresLeft = 2;
            protected override stageRecords(records: InputRecord[]) {
                if (this.failuresLeft > 0) {
                    this.failuresLeft--;
                    return Promise.reject(
                        new Error('synthetic staging failure'));
                }
                return super.stageRecords(records);
            }
        }
        const peerA = await makePeer('a');
        const peerB = await makePeer('b', undefined,
            { stagingRetryMs: 5 }, FlakyStagingHost);
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 25; tick++) {
            peerA.host.step();
            peerB.host.step();
            // Real time, not just a microtask: the staging retries
            // back off through timers.
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect((peerB.host as FlakyStagingHost).failuresLeft).toBe(0);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
    }, 240_000);

    it('resync retries while the relay is away, and recovers when it '
        + 'returns within the cap', async () => {
        // The Android incident's second half: a resync whose join
        // timed out left the peer on a genesis fork, convicted every
        // third checkpoint forever. Resync now keeps retrying (the
        // sim pauses meanwhile) — and lands once the relay is back.
        const peerA = await makePeer('a', undefined, {
            resyncCooldownMs: 0,
            resyncJoinTimeoutMs: 150,
            resyncRetryMs: 10,
            resyncMaxAttempts: 5,
        });
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 5; tick++) {
            peerA.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // The relay vanishes; the first attempts time out. It returns
        // before the cap, and the same resync reconstructs and joins.
        relay.close();
        const resync = peerA.host.resync();
        await new Promise(resolve => setTimeout(resolve, 200));
        relay = new RollbackRelay(comms.get('server')!, 
            { autoClock: false, settleWindowMs: 0 });
        relay.advanceTicks(10);
        expect(await resync).toBeTrue();
        expect(peerA.host.status().joined).toBeTrue();
        expect(peerA.host.status().resyncFailed).toBeUndefined();
    }, 240_000);

    it('a resync that runs out of attempts freezes the host for good '
        + '(#333)', async () => {
        // Ruling admin1: when a resync finally gives up the universe
        // freezes and the client offers a reload. The host used to step
        // on over the bare genesis world — no player ship, the clock at
        // zero — and a later resync could still rebuild underneath a
        // client that had already been told nothing.
        const peerA = await makePeer('a', undefined, {
            resyncCooldownMs: 0,
            resyncJoinTimeoutMs: 150,
            resyncRetryMs: 10,
            resyncMaxAttempts: 2,
        });
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 5; tick++) {
            peerA.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // The relay vanishes: every join attempt times out, and the
        // capped retries report failure.
        relay.close();
        expect(await peerA.host.resync()).toBeFalse();
        expect(peerA.host.status().joined).toBeFalse();
        expect(peerA.host.status().resyncFailed).toBeTrue();

        // The failure reaches the display once, on a frame that carries
        // no state: the genesis world the failed attempts left behind
        // (no 'ship a') is never sent.
        const failed = peerA.host.snapshot();
        expect(failed.resyncFailed).toBeTrue();
        expect(failed.added).toEqual([]);
        expect(failed.removed).toEqual([]);
        expect(peerA.host.snapshot().resyncFailed).toBeUndefined();

        // Frozen: stepping does nothing, and even with the relay back no
        // resync runs again — the page reload is the way out.
        const tick = peerA.host.status().tick;
        peerA.host.step(30);
        expect(peerA.host.status().tick).toBe(tick);
        relay = new RollbackRelay(comms.get('server')!, 
            { autoClock: false, settleWindowMs: 0 });
        relay.advanceTicks(10);
        expect(await peerA.host.resync()).toBeFalse();
        expect(peerA.host.status().tick).toBe(tick);
    }, 240_000);

    it('a staging failure during the initial join waits for the join '
        + 'instead of reconstructing over it (#333)', async () => {
        // The worker's init awaits joinRoom outside the `resyncing`
        // guard. A relayed insertion whose staging fails while that join
        // is still replaying forces a resync — which restored genesis
        // and swapped the rollback driver under the join's fast-forward:
        // two reconstructions interleaved on one world.
        class JoinRaceHost extends SimulationBridgeHost {
            active = 0;
            maxActive = 0;
            /** Each reconstruction's [start, end] order, for the log. */
            log: string[] = [];
            /** Called once, on the first reconstruction's entry. */
            onFirstReconstruction?: () => void;
            protected override stageRecords(): Promise<void> {
                return Promise.reject(new Error('staging always fails'));
            }
            protected override async reconstructFromRoom(
                timeoutMs: number, options: { fresh: boolean }) {
                const first = this.log.length === 0;
                this.active++;
                this.maxActive = Math.max(this.maxActive, this.active);
                this.log.push('start');
                if (first) {
                    this.onFirstReconstruction?.();
                }
                try {
                    return await super.reconstructFromRoom(timeoutMs, options);
                } finally {
                    this.active--;
                    this.log.push('end');
                }
            }
        }
        const peerA = await makePeer('a');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        for (let tick = 1; tick <= 5; tick++) {
            peerA.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // A long log, so the join's fast-forward spans several yields.
        relay.advanceTicks(600);

        const peerB = await makePeer('b', undefined, {
            stagingMaxAttempts: 1, stagingRetryMs: 0,
            resyncCooldownMs: 0, resyncJoinTimeoutMs: 5_000,
        }, JoinRaceHost);
        const hostB = peerB.host as JoinRaceHost;
        const serializer = peerA.world.resources.get(
            (await import('nova_ecs/plugins/serializer_plugin')).SerializerResource)!;
        const ship = await makePeerShip('a', peerA.world);
        let resync: Promise<boolean> | undefined;
        const resyncSpy = spyOn(hostB, 'resync').and.callFake(
            (force?: boolean) => {
                resync = SimulationBridgeHost.prototype.resync.call(hostB, force);
                return resync;
            });
        hostB.onFirstReconstruction = () => {
            // Mid-join (the join is now staging or replaying): the server
            // relays an insertion whose staging will fail.
            setTimeout(() => comms.get('server')!.sendMessage(
                wrapRollbackMessage({
                    kind: 'inputs', record: {
                        peerId: 'a', tick: 700, inputs: [{
                            kind: 'addEntity', uuid: 'late insertion',
                            entity: serializer.encode(ship),
                        }],
                    },
                }) as never, 'b'));
        };

        const joined = await hostB.joinRoom();
        expect(joined).toBeTrue();
        // The join's replay completed against the relay's clock.
        expect(hostB.status().tick).toBeGreaterThanOrEqual(600);
        expect(resyncSpy).toHaveBeenCalledWith(true);
        expect(await resync!).toBeTrue();
        // One reconstruction at a time: the forced resync waited for
        // the join to end before restoring genesis.
        expect(hostB.maxActive).toBe(1);
        expect(hostB.log).toEqual(['start', 'end', 'start', 'end']);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
    }, 240_000);

    it('a record retimed by the relay converges via the clamp echo', async () => {
        // The first real recorded desync: a control record arrived
        // behind the relay's clock, was retimed for the room but not
        // its sender, and the sender's timeline silently forked. The
        // relay now echoes retimed records to the sender, who rolls
        // back and reapplies at the room's tick.
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));
        for (let tick = 1; tick <= 20; tick++) {
            peerA.host.step();
            peerB.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // The relay's clock runs ahead of peer A (a stalled sender):
        // A's next input, stamped at its local tick (it has no
        // tickSync to extrapolate), arrives behind the clock and gets
        // retimed.
        relay.advanceTicks(30);
        peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
        peerA.host.step();
        await new Promise(resolve => setImmediate(resolve));
        // The echo comes back and A moves its application; B and A
        // then step to the same tick and agree bit for bit.
        for (let tick = 0; tick < 60; tick++) {
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashA.hash).toEqual(hashB.hash);
        // The ship actually moved (the input was not lost in the move).
        const shipA = peerA.world.entities.get('ship a')!;
        const movement = shipA.components.get(MovementStateComponent)!;
        expect(movement.velocity.length).toBeGreaterThan(0);
    }, 240_000);

    it('a retime echo moves only the sender\'s own record, not another peer\'s with the same seq', async () => {
        // The e2e desync at checkpoint 420 (binary_wire_e2e.mjs, two
        // node clients joining a live room): every peer numbers its
        // records from 0, so when two peers' first records — their
        // ship insertions — are stamped for the same tick and the
        // relay retimes one of them, the sender's echo handling used
        // to drop EVERY record at the stale tick with that seq, the
        // other peer's included. The other ship was never inserted
        // and nothing logged it: no rollback, no late record, no
        // drop — a silent fork until the checkpoint streak convicted
        // the peer four seconds later. Records are identified by
        // (peer, seq); the echo may move only the sender's own.
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));
        // A's insertion (seq 0) lands at tick 1, on the relay's clock,
        // and reaches B; B stages it before its own first step.
        peerA.host.step();
        for (let i = 0; i < 20; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        // The relay's clock passes tick 1 before B's first step, so
        // B's insertion (also seq 0, also stamped tick 1) is retimed
        // to tick 2 and echoed back. B applied it at tick 1 alongside
        // A's record.
        relay.advanceTicks(1);
        peerB.host.step();
        await new Promise(resolve => setImmediate(resolve));
        // The echo integrates: B moves its own record to tick 2 and
        // rolls back across tick 1 — where A's insertion must survive.
        for (let tick = 0; tick < 10; tick++) {
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }
        expect(peerB.world.entities.has('ship a'))
            .withContext('A\'s insertion, sharing seq 0 with B\'s retimed record')
            .toBeTrue();
        expect(peerB.world.entities.has('ship b')).toBeTrue();
        expect(peerA.world.entities.has('ship a')).toBeTrue();
        expect(peerA.world.entities.has('ship b')).toBeTrue();
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashA.hash).toEqual(hashB.hash);
    }, 240_000);

    it('one peer\'s records sharing a tick apply in seq order on every world, a retimed one included (#359)', async () => {
        // The intermittent binary_wire_e2e divergence: a peer running
        // behind the relay's clock over a slow link. Its record N is
        // retimed to the relay's next tick and echoed back; before the
        // echo arrives, the peer's NEXT record N+1 is stamped for that
        // very tick (no retime: the relay's clock had not moved). The
        // sender had applied N+1 there and appended the echoed N after
        // it — [N+1, N] — while every other world got them in the
        // relay's order, [N, N+1]. Records of one peer on one tick
        // must apply in seq order everywhere: here a control 'start'
        // and its release, which leave the ship accelerating in one
        // order and coasting in the other.
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            return makeSystem([...ids.System].sort()[0]!, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 60, autoUpdate: false });
        const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
        const frame = (world: World) => world.resources.get(TimeResource)!.frame;

        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));
        for (let tick = 1; tick <= 20; tick++) {
            peerA.host.step();
            peerB.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // A stalls five ticks behind the relay's clock, and the relay's
        // messages to A are delayed in flight.
        const tick0 = frame(peerA.world);
        relay.advanceTicks(tick0 + 5 - relay.tick);
        const server = comms.get('server')!;
        const inFlight: { source: string, message: unknown }[] = [];
        server.mockPeers = new Map(comms);
        server.mockPeers.set('a', {
            messages: { next: (message: { source: string, message: unknown }) =>
                inFlight.push(message) },
        } as unknown as MockCommunicator);
        // Record N, stamped tick0 + 1: retimed to tick0 + 6, its echo
        // delayed.
        peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
        peerA.host.step();
        for (let i = 0; i < 4; i++) {
            peerA.host.step();
        }
        // Record N+1, stamped tick0 + 6 — the relay's next tick, so
        // not retimed — and applied there by A.
        peerA.host.controlEvents([{ action: 'accelerate', state: false }]);
        peerA.host.step();
        expect(frame(peerA.world)).toBe(tick0 + 6);
        expect(relay.inputLog.filter(record => record.peerId === 'a'
            && record.tick === tick0 + 6).map(record => record.seq))
            .withContext('both records on the relay\'s tick0 + 6, N before N+1')
            .toEqual([jasmine.any(Number), jasmine.any(Number)]);
        // The link recovers: the echo of N arrives.
        server.mockPeers = comms;
        for (const message of inFlight) {
            comms.get('a')!.messages.next(message);
        }
        for (let tick = 0; tick < 60; tick++) {
            peerA.host.step();
            peerB.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        while (frame(peerA.world) !== frame(peerB.world)) {
            (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                .host.step();
        }
        relay.advanceTicks(frame(peerA.world) - relay.tick);
        await archive.update();
        expect(frame(archive.archiveWorld!)).toBe(frame(peerA.world));

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        const hashArchive = hashWorld(archive.archiveWorld!, PEER_LOCAL_COMPONENTS);
        const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
        expect(diffWorldHashes(hashA, hashB))
            .withContext('the sender against the other peer').toEqual([]);
        expect(diffWorldHashes(hashArchive, hashB))
            .withContext('the archive against the other peer').toEqual([]);
        // The release came last everywhere: A's ship coasts, it is not
        // still accelerating, on its own world too.
        const { ShipControlStateComponent } = await import('../nova_plugin/player/index.js');
        for (const [name, world] of [['A', peerA.world], ['B', peerB.world]] as const) {
            const controls = world.entities.get('ship a')!
                .components.get(ShipControlStateComponent);
            expect(controls?.get('accelerate'))
                .withContext(`ship a's accelerate on ${name}`).toBe(false);
        }
    }, 240_000);

    it('a retimed insertion re-applied by a rollback inserts the ship it was sent '
        + 'as: the sender, the archive and the log agree (the nova:282 desync)', async () => {
        // Matthew's playtest, twice: arriving in Tekel mid multi-jump
        // (JumpSequence 'arriving', one auto-jump left; multi-jumps have
        // since become one jump, so the spec holds the jump key) while his client
        // was still catching up to the room, both of his first records
        // were retimed. The insertion's echo came back at once and he
        // applied the ECHOED record at the room's tick; his world took
        // the record's own component objects (an io-ts decode hands back
        // its input), and the auto-continued jump's `route.shift()` edited
        // the record. Then the second record's echo arrived late, he
        // rolled back past the insertion and applied the same record
        // again — now a ship whose route had lost its next hop, so it
        // stayed. The archive applied the logged record once, intact,
        // and jumped the ship out (and its world rewrote the log the same
        // way). Two voters, server canonical: the honest client was
        // convicted and resynced onto a world without its ship.
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        const systemId = [...ids.System].sort()[0]!;
        const destination = [...(await gameData.data.System.get(systemId))
            .links].sort()[0]!;
        archive = new RoomArchive(relay,
            () => makeSystem(systemId, gameData, 'node', { npcs: false }),
            { intervalTicks: 600, autoUpdate: false });
        const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
        const frame = (world: World) => world.resources.get(TimeResource)!.frame;
        const { JumpComponent, JumpRouteComponent, JUMP_DISTANCE } =
            await import('../nova_plugin/travel/index.js');

        // What reaches A comes over a WIRE: a fresh copy of the relay's
        // object, never the object itself (in process the mock would hand
        // A the relay's logged record). Echoes can be held in flight.
        const server = comms.get('server')!;
        const held: { source: string, message: unknown }[] = [];
        let holding = false;
        server.mockPeers = new Map(comms);
        server.mockPeers.set('a', {
            messages: { next: (message: { source: string, message: unknown }) => {
                const copy = structuredClone(message);
                if (holding) {
                    held.push(copy);
                } else {
                    comms.get('a')!.messages.next(copy);
                }
            } },
        } as unknown as MockCommunicator);

        const peerA = await makePeer('a');
        for (let i = 0; i < 10; i++) {
            peerA.host.step();
            relay.advanceTicks(1);
            await new Promise(resolve => setImmediate(resolve));
        }
        // A falls behind the room (a busy client on system entry).
        relay.advanceTicks(20);

        // The ship arrives with the jump key held (the incident's
        // auto-continued multi-jump hop, which a multi-jump no longer
        // makes: it is one jump now): right after its insertion it begins
        // the jump to the route's head, in the same retimed batch.
        const ship = await makePeerShip('a', peerA.world);
        ship.components.set(JumpRouteComponent, { route: [destination] });
        ship.components.get(MovementStateComponent)!.position =
            new Position(0, -(JUMP_DISTANCE * 2));
        await peerA.client.addEntity('ship a', ship);
        peerA.host.controlEvents([{ action: 'hyperjump', state: 'start' }]);
        // The insertion goes out stamped behind the clock; its echo comes
        // straight back, before A reaches the room's tick.
        peerA.host.step();
        await new Promise(resolve => setImmediate(resolve));
        const insertedAt = relay.inputLog.at(-1)!.tick;
        expect(insertedAt).withContext('the insertion was retimed')
            .toBe(relay.tick + 1);
        // A second record, also stamped behind the clock: ITS echo is late.
        holding = true;
        peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
        peerA.host.step();
        await new Promise(resolve => setImmediate(resolve));
        expect(held.length).withContext('the second record was retimed')
            .toBe(1);
        // A catches up past the insertion: the ship is inserted from the
        // echoed record and begins its jump.
        while (frame(peerA.world) < insertedAt + 10) {
            peerA.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        expect(peerA.world.entities.get('ship a')?.components.has(JumpComponent))
            .withContext('A inserted the ship and it began the jump').toBeTrue();
        // The late echo: A rolls back past the insertion and applies the
        // echoed insertion record a second time.
        holding = false;
        for (const message of held) {
            comms.get('a')!.messages.next(message);
        }
        for (let i = 0; i < 120; i++) {
            peerA.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        while (relay.tick < frame(peerA.world)) {
            relay.advanceTicks(1);
        }
        while (frame(peerA.world) < relay.tick) {
            peerA.host.step();
        }
        await archive.update();
        expect(frame(archive.archiveWorld!)).toBe(frame(peerA.world));

        // Both flew the record as it was sent: the ship is on its way out.
        for (const [name, world] of [['A', peerA.world],
            ['the archive', archive.archiveWorld!]] as const) {
            const jumping = world.entities.get('ship a');
            expect(jumping === undefined
                || jumping.components.has(JumpComponent))
                .withContext(`the ship is jumping out on ${name}`).toBeTrue();
        }
        const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
        expect(diffWorldHashes(
            hashWorld(peerA.world, PEER_LOCAL_COMPONENTS),
            hashWorld(archive.archiveWorld!, PEER_LOCAL_COMPONENTS)))
            .withContext('the sender against the archive').toEqual([]);
        // The log still says what A sent: the archive's world did not
        // rewrite the record it applied.
        const logged = relay.inputLog.flatMap(record => record.inputs)
            .find(input => input.kind === 'addEntity');
        const loggedRoute = logged?.kind === 'addEntity'
            ? logged.entity.components.find(
                ([name]) => name === 'JumpRouteComponent')?.[1] : undefined;
        expect(loggedRoute).toEqual({ route: [destination] });
    }, 240_000);

    it('per-tick steering survives a one-tick retime: the sender matches the archive (#359)', async () => {
        // The browser form of the same bug (the hub's mouse-steer
        // incident): mouse or touch steering sends an analogControl
        // record EVERY tick, so every retime lands a record on a tick
        // that already holds the sender's next one. The relay's clock
        // runs one tick early for a moment: record n, stamped t, is
        // retimed to t + 1, where n + 1 is stamped (not retimed — the
        // clock then pauses a tick and is back in step). The sender
        // held [n+1, n] there and steered by n's heading for that tick;
        // the archive applied [n, n+1]. Last write wins, so order is
        // state: a sub-millimetre position fork that never heals.
        relay.close();
        let archive: RoomArchive | undefined;
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            baseline: () => archive?.latest,
            referenceHash: tick => archive?.hashAt(tick),
        });
        const makeArchiveWorld = async () => {
            const gameData = await getSyntheticGameData();
            const ids = await gameData.ids;
            return makeSystem([...ids.System].sort()[0]!, gameData, 'node', { npcs: false });
        };
        archive = new RoomArchive(relay, makeArchiveWorld,
            { intervalTicks: 60, autoUpdate: false });
        const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
        const frame = (world: World) => world.resources.get(TimeResource)!.frame;

        const peerA = await makePeer('a');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        const server = comms.get('server')!;
        const inFlight: { source: string, message: unknown }[] = [];
        let retimedAt: number | undefined;
        for (let i = 1; i <= 90; i++) {
            // A slowly swinging stick: the ship tracks the heading
            // exactly, so which of two adjacent headings a tick used
            // shows up in its position.
            peerA.host.analogControl({ heading: 1 + i * 0.002, throttle: 1 });
            if (i === 40) {
                // The clock runs a tick early: this record is retimed,
                // and its echo is still in flight when A steps again.
                relay.advanceTicks(1);
                retimedAt = frame(peerA.world) + 2;
                server.mockPeers = new Map(comms);
                server.mockPeers.set('a', {
                    messages: { next: (message: { source: string, message: unknown }) =>
                        inFlight.push(message) },
                } as unknown as MockCommunicator);
            }
            peerA.host.step();
            if (i === 41) {
                // n + 1 went out stamped for the retime's tick, not
                // retimed; now the echo of n lands.
                server.mockPeers = comms;
                for (const message of inFlight) {
                    comms.get('a')!.messages.next(message);
                }
            }
            if (i !== 40) {
                // (The clock pauses for tick 40's step: back in step.)
                relay.advanceTicks(1);
            }
            await new Promise(resolve => setImmediate(resolve));
        }
        const onRetimedTick = relay.inputLog.filter(
            record => record.peerId === 'a' && record.tick === retimedAt);
        expect(onRetimedTick.length)
            .withContext('two of A\'s records share the retime\'s tick').toBe(2);
        expect(relay.tick).toBe(frame(peerA.world));
        await archive.update();
        expect(frame(archive.archiveWorld!)).toBe(frame(peerA.world));
        const { diffWorldHashes } = await import('nova_ecs/plugins/world_hash');
        expect(diffWorldHashes(
            hashWorld(peerA.world, PEER_LOCAL_COMPONENTS),
            hashWorld(archive.archiveWorld!, PEER_LOCAL_COMPONENTS)))
            .withContext('the sender against the archive').toEqual([]);
    }, 240_000);

    it('detects a desync and the diverged peer resyncs from the log', async () => {
        // Replace the plain relay with one capturing incident hooks:
        // the conviction report and the diverged peer's uploaded
        // state history (the black-box desync recorder's inputs).
        relay.close();
        const desyncInfos: DesyncInfo[] = [];
        const dumps: [string, DesyncDump][] = [];
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, settleWindowMs: 0,
            onDesync: info => desyncInfos.push(info),
            onDesyncDump: (peerId, dump) => dumps.push([peerId, dump]),
        });

        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
        await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));

        const desyncTicks: number[] = [];
        comms.get('a')!.messages.subscribe(({ message }) => {
            const rollbackMessage = unwrapRollbackMessage(message);
            if (rollbackMessage?.kind === 'desync') {
                desyncTicks.push(rollbackMessage.tick);
            }
        });

        for (let tick = 1; tick <= 50; tick++) {
            if (tick === 10) {
                peerA.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
            }
            peerA.host.step();
            peerB.host.step();
            // Yield so async-staged insertion records integrate.
            await new Promise(resolve => setImmediate(resolve));
        }
        // Corrupt peer B outside the input timeline: from here its
        // simulation diverges from the log's true simulation.
        const shipB = peerB.world.entities.get('ship b')!;
        shipB.components.get(MovementStateComponent)!.position =
            new Position(500, 500);

        // Checkpoints 60, 120, 180 all mismatch; the third consecutive
        // mismatch convicts (desyncThreshold), and the tick-180 hashes
        // settle and reach the relay at tick 210.
        for (let tick = 51; tick <= 300 && desyncTicks.length === 0; tick++) {
            peerA.host.step();
            peerB.host.step();
            await new Promise(resolve => setImmediate(resolve));
        }
        expect(desyncTicks).toEqual([180]);
        expect(peerB.host.desyncCount).toBe(1);

        // The conviction report names the diverged peer ('a' wins the
        // canonical tie-break with no archive witness in this test).
        expect(desyncInfos.length).toBe(1);
        expect(desyncInfos[0]!.tick).toBe(180);
        expect(desyncInfos[0]!.convicted).toEqual(['b']);
        expect(desyncInfos[0]!.archiveOutvoted).toBeFalse();

        // The convicted peer uploaded its state history before
        // resyncing: full wire snapshots at its recent checkpoints,
        // spanning the whole divergence window (the corruption landed
        // at tick 50, so checkpoint 60 onward describe the diverged
        // timeline while genesis..49 matched).
        expect(dumps.length).toBe(1);
        const [dumpPeer, dump] = dumps[0]!;
        expect(dumpPeer).toBe('b');
        expect(dump.desyncTick).toBe(180);
        const checkpointTicks = dump.checkpoints.map(c => c.tick);
        expect(checkpointTicks).toContain(120);
        expect(checkpointTicks).toContain(180);
        for (const checkpoint of dump.checkpoints) {
            const uuids = checkpoint.snapshot.entities.map(e => e.uuid);
            expect(uuids).toContain('ship a');
            expect(uuids).toContain('ship b');
        }
        // The evidence shows the corruption itself: ship b's dumped
        // movement at checkpoint 60 reflects the forged position.
        const evidence = dump.checkpoints.find(c => c.tick === 60)!
            .snapshot.entities.find(e => e.uuid === 'ship b')!
            .components.find(([name]) => name === 'MovementState');
        expect(JSON.stringify(evidence)).toContain('500');

        // 'a' wins the canonical tie-break, so B is the one resyncing:
        // genesis plus the relay's log. Let the async join finish, then
        // step B back up to A's tick.
        await new Promise(resolve => setTimeout(resolve));
        {
            const { TimeResource } =
                await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) =>
                world.resources.get(TimeResource)!.frame;
            while (frame(peerA.world) !== frame(peerB.world)) {
                (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                    .host.step();
            }
        }

        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        expect(hashB.hash).toEqual(hashA.hash);
        expect(peerB.world.entities.has('ship a')).toBeTrue();
        expect(peerB.world.entities.has('ship b')).toBeTrue();

        // Dump fidelity on real game state: wire-encoding a stored
        // structural snapshot must produce exactly what wire-encoding
        // the live world produces — the property the whole incident
        // record rests on. Exact up to the key order inside a
        // component's data, as analyze_desync.mjs compares (its
        // canonicalJson): since #392 a snapshot packs MovementState
        // (its policy has restoreInPlace), and the record rebuilt from
        // the packed form has the codec's field order, while a live
        // record keeps the order it was made in (a planet decoded off
        // the wire has the Avro schema's). Values, entity order and
        // component order are still compared byte for byte.
        const { snapshotWorld, wireSnapshotWorld, wireSnapshotOfSnapshot } =
            await import('nova_ecs/plugins/snapshot_plugin');
        const sortedKeysJson = (value: unknown) => JSON.stringify(value,
            (_key, inner: unknown) => inner === null
                || typeof inner !== 'object' || Array.isArray(inner)
                ? inner
                : Object.fromEntries(Object.entries(inner)
                    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
        expect(sortedKeysJson(
            wireSnapshotOfSnapshot(peerA.world, snapshotWorld(peerA.world))))
            .toEqual(sortedKeysJson(wireSnapshotWorld(peerA.world)));
    }, 240_000);

    describe('a peer whose room traffic arrives late (the 2026-11-27 nova:129 desyncs)', () => {
        // The landed peer of that session received another peer's records
        // seconds after their ticks, while its own clock (the wall-clock
        // extrapolation of the relay's) kept it stepping. It published
        // checkpoint hashes on the 0.5 s settle window alone — hashes of a
        // timeline missing the records — and was convicted; records older
        // than its 240-tick ring it applied late (lateRecord), a real fork
        // it kept until the cooldown-gated resync. The flying peer's own
        // convictions had the uplink form: its records reached the relay
        // late, were retimed (a burst all logged at one tick), and the
        // hashes it had published with them at their old ticks convicted
        // it. Here one direction of peer A's traffic is held while a peer
        // plays an input, then released in order. The relay clock is
        // driven by hand, with the tickSyncs a running relay broadcasts.
        async function run(holdTicks: number,
            direction: 'inbound' | 'uplink' = 'inbound') {
            relay.close();
            relay = new RollbackRelay(comms.get('server')!, { autoClock: false });
            const peerA = await makePeer('a');
            const peerB = await makePeer('b');
            const server = comms.get('server')!;
            const realA = comms.get('a')!;
            let holding = false;
            const held: (() => void)[] = [];
            if (direction === 'inbound') {
                const gate = {
                    uuid: 'a',
                    messages: {
                        next: (message: { source: string, message: unknown }) => {
                            if (holding) {
                                held.push(() => realA.messages.next(message));
                            } else {
                                realA.messages.next(message);
                            }
                        },
                    },
                };
                server.mockPeers = new Map(comms);
                server.mockPeers.set('a', gate as never);
            } else {
                const send = realA.sendMessage.bind(realA);
                realA.sendMessage = (message, destination) => {
                    if (holding) {
                        held.push(() => send(message, destination));
                    } else {
                        send(message, destination);
                    }
                };
            }
            // The FIRST hash each peer reports to the relay per checkpoint:
            // the one the relay compares. (A rollback across a published
            // checkpoint re-reports it corrected, too late to matter.)
            const reports = new Map<string, Map<number, string>>(
                [['a', new Map()], ['b', new Map()]]);
            server.messages.subscribe(({ source, message }) => {
                const rollbackMessage = unwrapRollbackMessage(message);
                const peerReports = reports.get(source);
                if (rollbackMessage?.kind === 'stateHash' && peerReports
                    && !peerReports.has(rollbackMessage.tick)) {
                    peerReports.set(rollbackMessage.tick, rollbackMessage.hash);
                }
            });
            const tickSync = () => server.sendMessage(wrapRollbackMessage({
                kind: 'tickSync', tick: relay.tick, settled: relay.settledTick,
            }));

            await peerA.client.addEntity('ship a', await makePeerShip('a', peerA.world));
            await peerB.client.addEntity('ship b', await makePeerShip('b', peerB.world));
            const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
            const frame = (world: World) => world.resources.get(TimeResource)!.frame;
            const tick = async (stepA = true, stepB = true) => {
                relay.advanceTicks(1);
                if (relay.tick % 15 === 0) {
                    tickSync();
                }
                if (stepA) {
                    peerA.host.step();
                }
                if (stepB) {
                    peerB.host.step();
                }
                await new Promise(resolve => setImmediate(resolve));
            };
            for (let i = 0; i < 40; i++) {
                await tick();
            }
            holding = true;
            let maxLead = 0;
            for (let i = 0; i < holdTicks; i++) {
                if (i === 5) {
                    (direction === 'inbound' ? peerB : peerA).host.controlEvents(
                        [{ action: 'accelerate', state: 'start' }]);
                }
                await tick();
                maxLead = Math.max(maxLead, frame(peerA.world) - relay.tick);
            }
            holding = false;
            for (const deliver of held.splice(0)) {
                deliver();
            }
            for (let i = 0; i < 200; i++) {
                await tick();
            }
            // Bring both to one tick (A may have held back).
            while (frame(peerA.world) !== frame(peerB.world)) {
                await tick(frame(peerA.world) < frame(peerB.world),
                    frame(peerB.world) < frame(peerA.world));
            }
            const log = (peerA.host as unknown as {
                rollbackLog: { event: string }[],
            }).rollbackLog.map(entry => entry.event);
            return { peerA, peerB, reports, log, maxLead };
        }

        function expectAgreement(reports: Map<string, Map<number, string>>) {
            const a = reports.get('a')!;
            const b = reports.get('b')!;
            const common = [...a.keys()].filter(t => b.has(t));
            // The checkpoints through the hold and after it were compared.
            expect(common.length).toBeGreaterThanOrEqual(4);
            for (const t of common) {
                expect(`${t}: ${a.get(t)}`).toEqual(`${t}: ${b.get(t)}`);
            }
        }

        it('publishes no checkpoint hash before the records for it arrived', async () => {
            // 100 ticks: within the rollback ring, so A corrects by
            // rollback; what it must not do is REPORT the uncorrected
            // checkpoints in the meantime.
            const { peerA, peerB, reports, log } = await run(100);
            expectAgreement(reports);
            expect(log).not.toContain('lateRecord');
            expect(hashWorld(peerA.world, PEER_LOCAL_COMPONENTS).hash)
                .toEqual(hashWorld(peerB.world, PEER_LOCAL_COMPONENTS).hash);
        }, 240_000);

        it('holds its stepping rather than run past its rollback window', async () => {
            // 420 ticks: past the ring. A used to step on and apply B's
            // record late (lateRecord, a fork until a resync).
            const { peerA, peerB, reports, log, maxLead } = await run(420);
            expect(log).not.toContain('lateRecord');
            expect(log).not.toContain('resync');
            expect(log).toContain('holdForRelay');
            // It held within the window of the last confirmed tick.
            expect(maxLead).toBeLessThanOrEqual(15 + MAX_UNCONFIRMED_TICKS);
            expectAgreement(reports);
            expect(hashWorld(peerA.world, PEER_LOCAL_COMPONENTS).hash)
                .toEqual(hashWorld(peerB.world, PEER_LOCAL_COMPONENTS).hash);
        }, 240_000);

        it('reports no checkpoint holding its own record before the relay '
            + 'has placed it', async () => {
            // A's uplink stalls for 100 ticks right after it accelerates:
            // its record reaches the relay behind the clock and is retimed.
            // A's hashes for the checkpoints in between, queued behind it,
            // used to arrive holding the input at its old tick.
            const { peerA, peerB, reports, log } = await run(100, 'uplink');
            expect(log).toContain('retimed');
            expectAgreement(reports);
            expect(hashWorld(peerA.world, PEER_LOCAL_COMPONENTS).hash)
                .toEqual(hashWorld(peerB.world, PEER_LOCAL_COMPONENTS).hash);
        }, 240_000);

        it('keeps its own record inside the rollback window until the relay '
            + 'has placed it, however long its uplink stalls', async () => {
            // 420 ticks of stalled uplink: past the ring. Before
            // the relay confirmed records, A stepped on, its record's local
            // tick left the ring and its `sentRecords` entry with it, and
            // the retimed echo was taken for a pre-resync one and ignored:
            // A kept its input at the old tick, a silent fork (Gemini
            // Neon's review of the 2026-11-27 incident). Now A holds
            // MAX_UNCONFIRMED_TICKS past its unechoed record, so the echo still moves it.
            const { peerA, peerB, reports, log } = await run(420, 'uplink');
            expect(log).toContain('holdForRelay');
            expect(log).toContain('retimed');
            expect(log).not.toContain('retimeTooOld');
            expect(log).not.toContain('resync');
            expectAgreement(reports);
            expect(hashWorld(peerA.world, PEER_LOCAL_COMPONENTS).hash)
                .toEqual(hashWorld(peerB.world, PEER_LOCAL_COMPONENTS).hash);
        }, 240_000);
    });
});
