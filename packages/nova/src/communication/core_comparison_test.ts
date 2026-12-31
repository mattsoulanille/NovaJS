import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { makeSystem, SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import {
    FeedRecorder, firstDifference, HostFeed, HostTrace, playFeed, VirtualClock,
} from './core_comparison.js';
import { RollbackRelay } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { CoreOptions, SimulationCore, SimulationCoreFactory } from './simulation_core.js';
import { SimulationFrame } from './simulation_frame.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';

const SYSTEM = 'nova:128';
const DURATION_MS = 9000;

/** A core whose `member`s are those of `overrides`, else `core`'s. */
function withOverrides(core: SimulationCore,
    overrides: Partial<Record<keyof SimulationCore, unknown>>): SimulationCore {
    return new Proxy(core, {
        get(target, property) {
            if (property in overrides) {
                const own: unknown = overrides[property as keyof SimulationCore];
                return typeof own === 'object' && own !== null && 'get' in own
                    ? (own as { get(): unknown }).get() : own;
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === 'function'
                ? (...args: unknown[]): unknown => Reflect.apply(value, target, args) : value;
        },
    });
}

/**
 * Two players in a room with a server's relay and archive, over links slow
 * enough for rollbacks: they fly and shoot at each other and at ships that
 * come in. What player `a` is given is recorded: a join late in the room, its
 * own and the other's inputs, a change of speed, a forced resync, a lost
 * connection with a new identity after it. `makeCore`: another core for `a`.
 */
async function playRoom(makeCore?: SimulationCoreFactory) {
    const gameData = await getSyntheticGameData();
    const shipIds = [...(await gameData.ids).Ship].sort();
    const clock = new VirtualClock(1000, 4);
    const restore = await clock.install();
    const saved = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => { };
    const server = new MockCommunicator('server');
    const members = new Map<string, MockCommunicator>();
    let archive: RoomArchive | undefined;
    const desyncs: number[] = [];
    const frames: SimulationFrame[] = [];
    const relay = new RollbackRelay(server, {
        roomSeed: 7,
        baseline: () => archive!.latest,
        freshBaseline: () => archive!.captureState(),
        referenceHash: tick => archive!.hashAt(tick),
        onDesync: ({ tick }) => desyncs.push(tick),
    });
    try {
        archive = new RoomArchive(relay, () => makeSystem(SYSTEM, gameData, 'node'),
            { autoUpdate: false, intervalTicks: 300, name: 'comparison' });
        const publish = () => server.peers.current.next(
            new Set(['server', ...members.keys()]));
        server.sendMessage = (message, destination) => {
            const to = destination === undefined ? [...members.keys()]
                : typeof destination === 'string' ? [destination] : [...destination];
            for (const uuid of to) {
                const comm = members.get(uuid), copy = structuredClone(message);
                clock.at(clock.now + 55, () => {
                    if (members.get(uuid) === comm) {
                        comm?.messages.next({ source: 'server', message: copy });
                    }
                });
            }
        };
        const directs = new Map<string, Subject<{ source: string, bytes: Uint8Array }>>();
        const enter = async (uuid: string, x: number) => {
            const comm = new MockCommunicator(uuid);
            comm.sendMessage = message => {
                const source = comm.uuid!, copy = structuredClone(message);
                clock.at(clock.now + 45, () => {
                    if (members.get(source) === comm) {
                        server.messages.next({ source, message: copy });
                    }
                });
            };
            const direct = new Subject<{ source: string, bytes: Uint8Array }>();
            directs.set(uuid, direct);
            members.set(uuid, comm);
            publish();
            const world = await makeSystem(SYSTEM, gameData, 'worker');
            world.resources.set(CommunicatorResource, comm);
            const recorder = new FeedRecorder(comm, direct);
            const host = recorder.watch(new SimulationBridgeHost(world, gameData, {
                ...(uuid === 'a' && makeCore ? { makeCore } : {}),
                directLink: {
                    received: direct,
                    send: bytes => {
                        // (Every third is lost.)
                        for (const [other, to] of directs) {
                            if (other !== uuid && Math.floor(clock.now) % 3 !== 0) {
                                clock.at(clock.now + 20, () => to.next(
                                    { source: comm.uuid!, bytes: bytes.slice() }));
                            }
                        }
                    },
                },
            }));
            await host.joinRoom(60_000);
            const ship = makeShip(await gameData.data.Ship.get(shipIds[0]!));
            ship.components.set(ControlledByComponent, { peerId: uuid });
            ship.components.set(MultiplayerData, { owner: uuid });
            const movement = ship.components.get(MovementStateComponent)!;
            movement.position = new Position(x, 0);
            movement.rotation = new Angle(x > 0 ? -Math.PI / 2 : Math.PI / 2);
            movement.velocity = new Vector(0, 0);
            await completeEntity(world, ship);
            await host.addEntity(`ship ${uuid}`,
                world.resources.get(SerializerResource)!.encode(ship));
            await host.catchUpToRoomClock();
            let n = 0;
            const onFrame = () => {
                // Mostly a tick a frame, so that each has its frame; now and
                // then a slow one.
                const steps = ++n % 50 === 0 ? 4 : 1;
                const { frame } = host.stepAndSnapshot(steps);
                if (uuid === 'a') {
                    frames.push(structuredClone(frame));
                }
                clock.at(clock.now + steps * SIMULATION_STEP_MS, onFrame);
            };
            onFrame();
            return { host, comm, recorder };
        };
        const archiveTurn = () => {
            clock.at(clock.now + 1000, archiveTurn);
            void archive!.update();
        };
        clock.at(1500, archiveTurn);
        type Player = Awaited<ReturnType<typeof enter>>;
        const players: { a?: Player, b?: Player } = {};
        const script: [number, () => void][] = [
            [0, () => { void enter('b', 120).then(b => { players.b = b; }); }],
            [1500, () => { void enter('a', -120).then(a => { players.a = a; }); }],
            [2300, () => players.b!.host.controlEvents([{ action: 'firePrimary', state: 'start' }])],
            [2400, () => players.a!.host.controlEvents([{ action: 'firePrimary', state: 'start' }])],
            [2600, () => { void players.a!.host.spawnNpcsAcrossSystem(shipIds.slice(0, 3)); }],
            [2700, () => players.b!.host.controlEvents([{ action: 'accelerate', state: 'start' }])],
            [2900, () => players.a!.host.setTarget('ship b')],
            ...[0, 1, 2, 3, 4, 5].flatMap((i): [number, () => void][] => [
                [3000 + i * 300, () => players.b!.host.controlEvents(
                    [{ action: 'turnLeft', state: i % 2 ? false : 'start' }])],
                [3110 + i * 300, () => players.a!.host.controlEvents(
                    [{ action: 'turnRight', state: i % 2 ? false : 'start' }])]]),
            [4500, () => { void players.a!.host.resync(); }],
            [5200, () => {
                players.a!.host.setSpeedVote(true, true);
                players.b!.host.setSpeedVote(true, true);
            }],
            [6200, () => {
                players.a!.host.setSpeedVote(false, true);
            }],
            [6800, () => {
                players.a!.comm.connected.next(false);
                members.delete('a');
                publish();
            }],
            [7100, () => {
                const { comm } = players.a!;
                comm.uuid = 'a again';
                members.set('a again', comm);
                publish();
                comm.connected.next(true);
            }],
        ];
        for (const [at, act] of script) {
            clock.at(1000 + at, act);
        }
        await clock.run(1000 + DURATION_MS);
        const { host, recorder } = players.a!;
        const { feed } = recorder;
        // (A debugging aid: the room has no part in it.)
        feed.entries.push({ at: clock.now, uuid: 'a again', kind: 'call',
            method: 'rewind', args: [10] });
        return { feed, frames, desyncs, status: host.status(),
            refusal: host.coreRefusal, entities: host.entityHashes().entities
                .map(([uuid]) => uuid).sort() };
    } finally {
        archive?.close();
        relay.close();
        Object.assign(console, saved);
        restore();
    }
}

describe('Two simulation cores under one bridge host', () => {
    let room: Awaited<ReturnType<typeof playRoom>>;
    let feed: HostFeed;
    let standard: HostTrace;

    async function play(plant?: (core: SimulationCore) => SimulationCore,
        listener?: (options: CoreOptions) => CoreOptions['listener']) {
        const gameData = await getSyntheticGameData();
        const makeWorld = () => makeSystem(SYSTEM, gameData, 'worker');
        // (A core of its own keeps to its own world.)
        const other = await makeWorld();
        return await playFeed(feed, {
            makeWorld, gameData,
            ...(plant || listener ? {
                makeCore: (world: World, options: CoreOptions) => {
                    other.resources.set(CommunicatorResource,
                        world.resources.get(CommunicatorResource)!);
                    const core = new TypeScriptCore(other, gameData, {
                        ...options, listener: listener?.(options) ?? options.listener });
                    return plant?.(core) ?? core;
                },
            } : {}),
        });
    }

    beforeAll(async () => {
        room = await playRoom();
        feed = room.feed;
        standard = await play();
    }, 120_000);

    it('has a feed in which everything happens', () => {
        const { counts } = standard;
        for (const what of ['step', 'frame', 'event', 'emitted', 'checkpoint',
            'restored', 'rollbackTo', 'fastForward', 'rewindTo', 'sent', 'sentDirect',
            'host:rollback', 'host:join', 'host:resync', 'host:directApplied',
            'host:identityChanged', 'host:reinserted']) {
            expect(counts[what] ?? 0).withContext(what).toBeGreaterThan(0);
        }
        expect(counts['step']).toBeGreaterThan(400);
        expect(counts['CONTRACT']).withContext(standard.rows
            .find(row => row.what === 'CONTRACT')?.value ?? '').toBeUndefined();
        expect(counts['threw']).toBeUndefined();
    });

    it('finds the same core the same, whoever makes it', async () => {
        expect(firstDifference(standard, await play(core => core))).toBeUndefined();
    }, 60_000);

    // ---- Each planted fault is found.

    it('finds one event that is lost', async () => {
        let n = 0;
        const trace = await play(undefined, ({ listener }) => ({
            ...listener,
            wantsEvents: tick => listener.wantsEvents(tick),
            event: event => {
                if (++n !== 40) {
                    listener.event(event);
                }
            },
        }));
        expect(n).toBeGreaterThan(40);
        expect(firstDifference(standard, trace)).toBeDefined();
    }, 60_000);

    it('finds an event with another tick', async () => {
        let n = 0;
        const trace = await play(undefined, ({ listener }) => ({
            ...listener,
            event: event => listener.event(++n === 40
                ? { ...event, tick: event.tick! + 1 } : event),
        }));
        expect(firstDifference(standard, trace)).toBeDefined();
    }, 60_000);

    it('finds one frame that comes late', async () => {
        let n = 0;
        let held: ReturnType<SimulationCore['frame']> | undefined;
        const trace = await play(core => withOverrides(core, {
            frame: () => {
                const frame = core.frame();
                if (++n === 100) {
                    held = frame;
                    return { added: [], changed: [], removed: [] };
                }
                if (held) {
                    const late = held;
                    held = undefined;
                    return { ...frame, added: [...late.added, ...frame.added],
                        changed: [...late.changed, ...frame.changed],
                        removed: [...late.removed, ...frame.removed] };
                }
                return frame;
            },
        }));
        expect(n).toBeGreaterThan(100);
        expect(firstDifference(standard, trace)).toMatch(/^row \d+: frame/);
    }, 60_000);

    it('finds one checkpoint hash that is wrong', async () => {
        let n = 0;
        const trace = await play(undefined, ({ listener }) => ({
            ...listener,
            checkpoint: (tick, hash) => listener.checkpoint(tick,
                ++n === 3 ? `${hash}0` : hash),
        }));
        expect(firstDifference(standard, trace)).toMatch(/^row \d+: checkpoint/);
    }, 60_000);

    it('finds one tick whose state is wrong', async () => {
        const trace = await play(core => withOverrides(core, {
            hashes: () => {
                const hashes = core.hashes();
                return core.tick === 300 ? { ...hashes, hash: 'other' } : hashes;
            },
        }));
        expect(firstDifference(standard, trace)).toMatch(/at tick 300 /);
    }, 60_000);

    // ---- A core that cannot go on.

    for (const inJoin of [false, true]) {
        it('goes back into the room on the TypeScript core when another cannot go on, '
            + (inJoin ? 'in its join' : 'in mid-play'), async () => {
            // From this tick on it plays nothing any more.
            const LAST = 280;
            const reason = 'it does not know this weapon';
            const gameData = await getSyntheticGameData();
            const other = await makeSystem(SYSTEM, gameData, 'worker');
            other.resources.set(CommunicatorResource, new MockCommunicator('a'));
            let refused = false;
            let asked = 0;
            let ghost = 0;
            const back = await playRoom(options => {
                const core = new TypeScriptCore(other, gameData, options);
                const plays = <Args extends unknown[], Result>(
                    act: (...args: Args) => Result, no: Result) =>
                    (...args: Args) => {
                        if (refused || core.tick >= LAST) {
                            refused = true;
                            asked++;
                            return no;
                        }
                        return act(...args);
                    };
                return withOverrides(core, {
                    // One that no other core has: the display must lose it.
                    frame: () => {
                        const frame = core.frame();
                        return ghost++ ? frame : { ...frame,
                            added: [...frame.added, ['ghost', { components: [] }]] };
                    },
                    displayed: () => [...core.displayed(), ...ghost ? ['ghost'] : []],
                    refusal: { get: () => refused ? reason : undefined },
                    ...(inJoin ? { fastForward: () => {
                        refused = true;
                        asked++;
                        return Promise.resolve();
                    } } : {}),
                    step: plays(() => core.step(), undefined),
                    rollbackTo: plays((tick: number) => core.rollbackTo(tick), false),
                });
            });
            // Nothing more is asked of it.
            expect(asked).toBeLessThanOrEqual(inJoin ? 4 : 1);
            expect(back.refusal).toBe(reason);
            expect(back.status.rollbackEvents!['coreRefused']).toBe(1);
            // One resync more than without (a join goes on by itself), and the
            // room agrees with it.
            expect(back.status.rollbackEvents!['resync'])
                .toBe(room.status.rollbackEvents!['resync']! + (inJoin ? 0 : 1));
            expect(back.status.joined).toBeTrue();
            expect(back.status.desyncCount).toBe(0);
            expect(back.desyncs).toEqual([]);
            const ships = (uuids: string[]) => uuids.filter(uuid => uuid.startsWith('ship '));
            expect(ships(back.entities)).toEqual(['ship a', 'ship b']);
            expect(ships(room.entities)).toEqual(['ship a', 'ship b']);
            // The display has what the simulation has, and nothing that only
            // the first core had.
            const shown = new Set<string>();
            for (const frame of back.frames) {
                for (const [uuid] of frame.added) { shown.add(uuid); }
                for (const [uuid] of frame.changed) {
                    expect(shown.has(uuid)).withContext(uuid).toBeTrue();
                }
                for (const uuid of frame.removed) {
                    expect(shown.delete(uuid)).withContext(uuid).toBeTrue();
                }
            }
            expect(ghost > 0).toBe(!inJoin);
            expect([...shown].filter(uuid => !back.entities.includes(uuid)))
                .toEqual([]);
        }, 60_000);
    }
});
