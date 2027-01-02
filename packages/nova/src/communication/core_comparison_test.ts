import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { makeSystem, SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { DeathAIComponent, FormationComponent } from '../nova_plugin/npc/index.js';
import { ControlledByComponent, NO_DEAL, PlayerEscortComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { breaksDown, engineForSpec } from '../rust_engine/built_engine_for_specs.js';
import { rustCoreFactory } from '../rust_engine/rust_core.js';
import {
    FeedRecorder, firstDifference, HostFeed, HostTrace, playFeed, strayed, VirtualClock,
} from './core_comparison.js';
import { unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { RollbackRelay } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { SimulationStatus } from './simulation_bridge_api.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { CoreOptions, SimulationCore, SimulationCoreFactory } from './simulation_core.js';
import { SimulationFrame } from './simulation_frame.js';
import { InputRecord } from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';

const SYSTEM = 'nova:128';
const DURATION_MS = 12_000;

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

interface RoomOptions {
    /** How long a's connection is lost, in ms. */
    outage?: number;
    /** How long after `connected` a player hears of its new id, as from the
     * real client (communicator_client.ts); 'before' it, if so. */
    idLate?: number | 'before';
    /** From when until when a's client asks for nothing (a hidden page). */
    paused?: [number, number];
    /** When a's client has it resync, once more. */
    resyncAt?: number;
}

/**
 * Two players in a room with a server's relay and archive, over links slow
 * enough for rollbacks: they fly and shoot at each other and at ships that
 * come in. What player `a` is given is recorded: a join late in the room, its
 * own and the other's inputs, a change of speed, a forced resync, a request for
 * a desync dump, a lost connection with a new identity after it, and at last a
 * server that starts over with a new room. `makeCore`: another core for `a`.
 */
async function playRoom(makeCore?: SimulationCoreFactory,
    { outage = 300, idLate = 5, paused, resyncAt }: RoomOptions = {}) {
    const gameData = await getSyntheticGameData();
    const shipIds = [...(await gameData.ids).Ship].sort();
    const clock = new VirtualClock(1000, 4);
    const restore = await clock.install();
    const saved = { log: console.log, warn: console.warn, error: console.error };
    const errors: string[] = [];
    console.log = console.warn = () => { };
    console.error = (...args) => { errors.push(args.map(String).join(' ')); };
    const server = new MockCommunicator('server');
    const members = new Map<string, MockCommunicator>();
    let archive: RoomArchive | undefined;
    const desyncs: number[] = [];
    const frames: SimulationFrame[] = [];
    /** What a's page is told of the way back from another core, frame by frame. */
    const recoveries: (SimulationStatus['recovery'] & { at: number } | undefined)[] = [];
    let relay: RollbackRelay | undefined;
    const openRoom = () => {
        relay = new RollbackRelay(server, {
            roomSeed: 7,
            baseline: () => archive!.latest,
            freshBaseline: () => archive!.captureState(),
            referenceHash: tick => archive!.hashAt(tick),
            onDesync: ({ tick }) => desyncs.push(tick),
        });
        archive = new RoomArchive(relay, () => makeSystem(SYSTEM, gameData, 'node'),
            { autoUpdate: false, intervalTicks: 300, name: 'comparison' });
    };
    const closeRoom = () => {
        archive?.close();
        relay?.close();
    };
    try {
        openRoom();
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
                // (The server knows the connection, whatever id the peer knows.)
                const source = [...members].find(([, member]) => member === comm)?.[0];
                const copy = structuredClone(message);
                if (source === undefined) { return; }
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
            // (The core plays on `world`; the host has another to go on with.)
            const own = await makeSystem(SYSTEM, gameData, 'worker');
            own.resources.set(CommunicatorResource, comm);
            const recorder = new FeedRecorder(comm, direct);
            const host = recorder.watch(new SimulationBridgeHost(own, gameData, {
                ...(outage > 3000 ? { resyncJoinTimeoutMs: 500, resyncRetryMs: 100,
                    resyncMaxAttempts: 3 } : {}),
                makeCore: options => recorder.core(uuid === 'a' && makeCore
                    ? makeCore(options) : new TypeScriptCore(world, gameData, options)),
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
            if (uuid === 'a') {
                const escort = makeShip(await gameData.data.Ship.get(shipIds[0]!));
                escort.components.set(MultiplayerData, { owner: uuid });
                escort.components.set(PlayerEscortComponent, {
                    player: `ship ${uuid}`, parent: `ship ${uuid}`,
                    provenance: 'hired', deal: NO_DEAL });
                escort.components.set(FormationComponent, {
                    leader: `ship ${uuid}`, slot: 0 });
                escort.components.set(DeathAIComponent, undefined);
                escort.components.get(MovementStateComponent)!.position = new Position(x, 80);
                await completeEntity(world, escort);
                await host.addEntity(`escort ${uuid}`,
                    world.resources.get(SerializerResource)!.encode(escort));
            }
            await host.catchUpToRoomClock();
            let n = 0;
            const onFrame = () => {
                if (uuid === 'a' && paused && clock.now >= paused[0]
                    && clock.now < paused[1]) {
                    clock.at(paused[1], onFrame);
                    return;
                }
                // Mostly a tick a frame, so that each has its frame; now and
                // then a slow one.
                const steps = ++n % 50 === 0 ? 4 : 1;
                const { frame } = host.stepAndSnapshot(steps);
                if (uuid === 'a') {
                    frames.push(structuredClone(frame));
                    if (makeCore) {
                        const { recovery } = host.status();
                        recoveries.push(recovery && { ...recovery, at: clock.now });
                    }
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
        const drop = (player: Player) => {
            members.delete(player.comm.uuid!);
            player.comm.connected.next(false);
            publish();
        };
        const comeBack = (player: Player, uuid: string) => {
            const learn = () => { player.comm.uuid = uuid; };
            if (idLate === 'before') { learn(); }
            members.set(uuid, player.comm);
            publish();
            player.comm.connected.next(true);
            if (idLate !== 'before') { clock.at(clock.now + idLate, learn); }
        };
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
            // (Not with a long outage: here b would play alone at 1x in a room
            // at 2x until the end, too far behind to be compared with.)
            ...outage > 3000 ? [] : [
                [5200, () => {
                    players.a!.host.setSpeedVote(true, true);
                    players.b!.host.setSpeedVote(true, true);
                }],
                [6200, () => {
                    players.a!.host.setSpeedVote(false, true);
                }],
            ] satisfies [number, () => void][],
            ...resyncAt === undefined ? [] : [
                [resyncAt - 1000, () => { void players.a!.host.resync(true); }],
            ] satisfies [number, () => void][],
            // Late enough that a shot of a tick already shown is played again.
            ...[...Array(24).keys()].map((i): [number, () => void] =>
                [5300 + i * 90, () => players.b!.host.controlEvents(
                    [{ action: 'turnLeft', state: i % 2 ? false : 'start' }])]),
            [4400, () => server.sendMessage(
                wrapRollbackMessage({ kind: 'desyncDumpRequest' }), 'a')],
            [6000, () => players.a!.host.resetSync()],
            [6800, () => drop(players.a!)],
            [6800 + outage, () => comeBack(players.a!, 'a again')],
            ...outage > 3000 ? [] : [
                [9300, () => {
                    drop(players.a!);
                    drop(players.b!);
                    closeRoom();
                }],
                [9500, () => {
                    openRoom();
                    comeBack(players.a!, 'a at last');
                    comeBack(players.b!, 'b at last');
                }],
            ] satisfies [number, () => void][],
        ];
        for (const [at, act] of script) {
            clock.at(1000 + at, act);
        }
        await clock.run(1000 + DURATION_MS + (outage > 3000 ? outage : 0));
        const { host, recorder, comm } = players.a!;
        const { feed } = recorder;
        // The two at the same tick: the one behind steps on.
        const other = players.b!.host;
        for (let i = 0; i < 60; i++) {
            const ahead = host.status().tick - other.status().tick;
            if (ahead === 0) { break; }
            (ahead > 0 ? other : host).step();
        }
        const { tick, hash, entities } = host.entityHashes();
        const theirs = other.entityHashes();
        /** What is a's, in a world. */
        const owned = (of: SimulationBridgeHost) =>
            of['core'].stampedWith(new Set([comm.uuid!])).sort();
        // (A debugging aid: the room has no part in it.)
        feed.entries.push({ at: clock.now, uuid: comm.uuid, kind: 'call',
            method: 'rewind', args: [10] });
        return { feed, frames, recoveries, desyncs, errors, status: host.status(),
            entities: entities.map(([uuid]) => uuid).sort(),
            owned: { a: owned(host), b: owned(other) },
            state: { a: { tick, hash }, b: { tick: theirs.tick, hash: theirs.hash } } };
    } finally {
        closeRoom();
        Object.assign(console, saved);
        restore();
    }
}

describe('Two simulation cores under one bridge host', () => {
    let room: Awaited<ReturnType<typeof playRoom>>;
    let feed: HostFeed;
    let standard: HostTrace;

    const counted = (what: string) => standard.counts[what] ?? 0;

    /** Both players have the same world, in it all the players' ships, and
     * nothing else of a's (the NPCs it once called in are the room's). */
    function expectWhole({ status, desyncs, entities, owned, state }: typeof room) {
        expect(status.joined).toBeTrue();
        expect(status.desyncCount).toBe(0);
        expect(desyncs).toEqual([]);
        expect(entities.filter(uuid => /^(ship|escort) /.test(uuid)))
            .toEqual(['escort a', 'ship a', 'ship b']);
        expect(owned).toEqual({ a: ['escort a', 'ship a'], b: ['escort a', 'ship a'] });
        expect(state.a).toEqual(state.b);
    }

    async function play(plant?: (core: SimulationCore, options: CoreOptions) => SimulationCore,
        listener?: (options: CoreOptions) => CoreOptions['listener']) {
        const gameData = await getSyntheticGameData();
        const makeWorld = () => makeSystem(SYSTEM, gameData, 'worker');
        return await playFeed(feed, {
            makeWorld, gameData,
            ...(plant || listener ? {
                makeCore: (world: World, options: CoreOptions) => {
                    const core = new TypeScriptCore(world, gameData, {
                        ...options, listener: listener?.(options) ?? options.listener });
                    return plant?.(core, options) ?? core;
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
            'host:identityChanged', 'host:reinserted',
            // An event on a tick that is played again; a restarted room, with
            // what the fleet takes off its old clock; a desync dump.
            'unwanted', 'offOldClock', 'checkpoints', 'entityCount', 'stampsOf',
            'stampedWith', 'encodedEntity', 'futureInputs', 'getInputs', 'died', 'staged', 'displayed']) {
            expect(counts[what] ?? 0).withContext(what).toBeGreaterThan(0);
        }
        expect(counts['step']).toBeGreaterThan(400);
        expect(counts['CONTRACT']).withContext(standard.rows
            .find(row => row.what === 'CONTRACT')?.value ?? '').toBeUndefined();
        expect(counts['threw']).toBeUndefined();
        expectWhole(room);
    });

    it('plays a feed as it was recorded', () => {
        expect(counted('strayed')).toBe(0);
        expect(strayed(feed, standard)).toBeUndefined();
        // (And would say so.)
        expect(strayed({ ...feed, sent: feed.sent.slice(0, 10)
            .concat(feed.sent.slice(11)) }, standard)).toBeDefined();
    });

    it('finds the same core the same, whoever makes it', async () => {
        expect(firstDifference(standard, await play(core => core))).toBeUndefined();
    }, 60_000);

    it('finds the Rust engine the same', async () => {
        const gameData = await getSyntheticGameData();
        const engine = await engineForSpec(gameData);
        const makeWorld = () => makeSystem(SYSTEM, gameData, 'worker');
        // (It has no states of checkpoints to give.)
        const options = { makeWorld, gameData, states: false };
        const typescript = await playFeed(feed, options);
        const rust = await playFeed(feed, { ...options,
            prepareCore: world => rustCoreFactory(engine, world) });
        expect(firstDifference(typescript, rust)).toBeUndefined();
        expect(rust.counts['wire forms']).toBeGreaterThan(20);
    }, 60_000);

    for (const [planted, what] of [
        [undefined, 'has nothing against what a core says that refuses in a rollback'],
        ['made up', 'finds a record that a core which refused makes up'],
        ['played', 'finds a record that a core which refused has played already'],
        ['host', 'finds a core that plays on the world of the host and refuses then'],
    ] as const) {
        it(what, async () => {
            const gameData = await getSyntheticGameData();
            const engine = await engineForSpec(gameData);
            let handed = 0, of: World;
            const trace = await playFeed(feed, {
                makeWorld: async () => {
                    const world = await makeSystem(SYSTEM, gameData, 'worker');
                    // (The host's is the first.)
                    of ??= world;
                    return world;
                }, gameData, states: false,
                prepareCore: async world => {
                    const make = await rustCoreFactory(engine, world);
                    return options => {
                        const core = make(options), played: InputRecord[] = [];
                        // (In a rollback that brings a record: the way that was left had not seen it.)
                        breaksDown(core, () => {
                            const now = (core['wayLeft']?.changed.length ?? 0) > 0;
                            if (now && planted === 'host') { of.resources.get(TimeResource)!.frame = 1; }
                            return now;
                        });
                        const step = core.step.bind(core), future = core.futureInputs.bind(core);
                        core.step = () => {
                            step();
                            if (core.refusal === undefined) { played.push(...core.getInputs(core.tick) ?? []); }
                        };
                        core.futureInputs = () => {
                            // (Or the standard core would not take that world over.)
                            if (planted === 'host' && core.refusal !== undefined) { of.resources.get(TimeResource)!.frame = 0; }
                            const lists = future(), { unplayed } = core as unknown as { unplayed: InputRecord[][] };
                            handed = Math.max(handed, unplayed.length);
                            return unplayed.length === 0 || planted !== 'made up' && planted !== 'played' ? lists
                                : [[planted === 'played' ? played.find(({ inputs }) => inputs.some(({ kind }) => kind === 'addEntity'))!
                                    : structuredClone(unplayed[0]![0]!)], ...lists];
                        };
                        return core;
                    };
                } });
            const found = [...new Set(trace.rows.filter(({ what }) => what === 'CONTRACT').map(({ value }) => value))];
            expect(trace.counts['host:coreRefused']).toBe(1);
            expect(handed).toBeGreaterThan(0);
            expect(found).toEqual(planted === undefined ? [] : [planted === 'host' ? 'the core has played on the world of the host'
                : 'futureInputs() are not the arrays that were set']);
        }, 60_000);
    }

    it('takes the events of a core that holds them until its frame', async () => {
        type Event = Parameters<CoreOptions['listener']['event']>[0];
        let held: Event[] = [];
        let given = 0;
        const trace = await play((core, options) => {
            const back = (tick: number) => {
                held = held.filter(event => event.tick === undefined || event.tick <= tick);
            };
            return withOverrides(core, {
                rollbackTo: (tick: number) => { back(tick); return core.rollbackTo(tick); },
                rewindTo: (tick: number) => { back(tick); return core.rewindTo(tick); },
                restoreGenesis: () => { held = []; core.restoreGenesis(); },
                fastForward: async (tick: number, yieldEvery?: number) => {
                    await core.fastForward(tick, yieldEvery);
                    held = [];
                },
                frame: () => {
                    for (const event of held.splice(0)) {
                        given++;
                        options.listener.event(event);
                    }
                    return core.frame();
                },
            });
        }, ({ listener }) => ({ ...listener,
            wantsEvents: tick => listener.wantsEvents(tick),
            event: event => { held.push(event); } }));
        expect(given).toBeGreaterThan(10);
        expect(trace.counts['event']).toBe(standard.counts['event']);
        expect(firstDifference(standard, trace)).toBeUndefined();
    }, 60_000);

    // ---- Each planted fault is found.

    /** Faults of a core's answers: what is wrong with it, and in which row it
     * must show. `hit` is to be called when the fault happens. */
    const FAULTS: Record<string, [RegExp, (core: SimulationCore, hit: () => void) =>
        Partial<Record<keyof SimulationCore, unknown>>]> = {
        'the parts of a digest': [/^row \d+: \w+ at tick 300 /, (core, hit) => ({
            hashes: () => {
                const hashes = core.hashes();
                if (core.tick !== 300) { return hashes; }
                hit();
                return { ...hashes, entities: hashes.entities.slice(1) };
            } })],
        'the time outside frames': [/: time /, (core, hit) => {
            let framed = false;
            return {
                frame: () => { framed = true; return core.frame(); },
                time: { get: () => {
                    const { time } = core;
                    if (framed) { framed = false; return time; }
                    hit();
                    return time && { ...time, time: time.time + 5000 };
                } } };
        }],
        'whose an entity is': [/: stampedWith /, (core, hit) => ({
            stampedWith: (ids: ReadonlySet<string>) => {
                hit();
                return core.stampedWith(ids).slice(1);
            } })],
        'an entity as it is': [/: (encodedEntity|wire forms) /, (core, hit) => ({
            encodedEntity: (uuid: string) => {
                const entity = core.encodedEntity(uuid);
                hit();
                return entity && { ...entity, components: entity.components.slice(1) };
            } })],
        'what is still to come': [/: futureInputs /, (core, hit) => ({
            futureInputs: () => { hit(); return [...core.futureInputs(), []]; } })],
        'the stamps of an entity': [/: stampsOf /, (core, hit) => ({
            stampsOf: (uuid: string) => {
                if (core.stampsOf(uuid)) { hit(); }
                return undefined;
            } })],
        'a copy of the records': [/CONTRACT .*getInputs/, (core, hit) => ({
            getInputs: (tick: number) => {
                const records = core.getInputs(tick);
                if (records) { hit(); }
                return records && [...records];
            } })],
        'full frames that are none': [/: (frame|displayed) /, (_core, hit) => ({
            resetFrames: hit })],
        'an old state for a checkpoint': [/: checkpoints /, (core, hit) => ({
            checkpoints: () => {
                const all = core.checkpoints();
                if (all.length > 1) { hit(); }
                return all.map(pinned => ({ ...pinned, encode: all[0]!.encode }));
            } })],
        'a checkpoint state that is missing': [/: checkpoints /, (core, hit) => ({
            checkpoints: () => { hit(); return core.checkpoints().slice(1); } })],
        'the number of entities': [/: (entityCount|restored) /, (core, hit) => ({
            entityCount: { get: () => { hit(); return core.entityCount + 1; } } })],
        'the id of the system': [/^row 0: core /, (_core, hit) => ({
            systemId: { get: () => { hit(); return 'nova:999'; } } })],
        'the order of the systems': [/^row 0: core /, (_core, hit) => ({
            systemOrder: { get: () => { hit(); return 'other'; } } })],
        'what the display has': [/: displayed /, (core, hit) => ({
            displayed: () => { hit(); return core.displayed().slice(1); } })],
        'the reach of the ring': [/: (restored|step|rollbackTo|fastForward) /, (core, hit) => ({
            earliestTick: { get: () => { hit(); return core.earliestTick + 1; } } })],
        'an entity off its old clock': [/: offOldClock /, (core, hit) => {
            const { staging } = core;
            return { staging: { baseline: staging.baseline.bind(staging),
                records: staging.records.bind(staging),
                entities: staging.entities.bind(staging),
                npcs: staging.npcs.bind(staging),
                offOldClock: (entity: unknown) => { hit(); return entity; } } };
        }],
    };
    for (const [what, [where, fault]] of Object.entries(FAULTS)) {
        it(`finds a fault in ${what}`, async () => {
            let hits = 0;
            const trace = await play(core =>
                withOverrides(core, fault(core, () => { hits++; })));
            expect(hits).toBeGreaterThan(0);
            expect(firstDifference(standard, trace)).toMatch(where);
        }, 60_000);
    }

    it('finds the events of a tick that is played again', async () => {
        let hits = 0;
        const trace = await play(undefined, ({ listener }) => ({ ...listener,
            wantsEvents: tick => {
                if (!listener.wantsEvents(tick)) { hits++; }
                return true;
            } }));
        expect(hits).toBeGreaterThan(0);
        expect(firstDifference(standard, trace)).toBeDefined();
    }, 60_000);

    /** The tick of an event that the display is shown in mid-play. */
    function shownEventTick() {
        const events = standard.rows.filter(row => row.what === 'event');
        return (JSON.parse(events[events.length >> 1]!.value) as { tick: number }).tick;
    }

    it('finds one event that is lost', async () => {
        const at = shownEventTick();
        const trace = await play(undefined, ({ listener }) => ({ ...listener,
            event: event => {
                if (event.tick !== at) {
                    listener.event(event);
                }
            } }));
        expect(firstDifference(standard, trace)).toBeDefined();
    }, 60_000);

    it('finds an event with another tick', async () => {
        const at = shownEventTick();
        const trace = await play(undefined, ({ listener }) => ({ ...listener,
            event: event => listener.event(event.tick === at
                ? { ...event, tick: event.tick - 1 } : event) }));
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

    const REASON = 'it does not know this weapon';
    const REFUSALS: Record<string, {
        /** The call that refuses, and from when on (the room's clock, ms). */
        call: 'step' | 'rollbackTo' | 'fastForward' | 'restoreBaseline', at: number,
        inJoin?: boolean, room?: RoomOptions,
    }> = {
        'in mid-play': { call: 'step', at: 6300 },
        'in the middle of a rollback': { call: 'rollbackTo', at: 6300 },
        'in its join': { call: 'fastForward', at: 0, inJoin: true },
        'as it takes the state of its join': { call: 'restoreBaseline', at: 0, inJoin: true },
        'in a resync': { call: 'fastForward', at: 5400 },
        // (The host tries three times, half a second each.)
        'while its connection is down for longer than all attempts take':
            { call: 'step', at: 8300, room: { outage: 6000 } },
        'just before its connection goes down':
            { call: 'step', at: 7780, room: { outage: 6000 } },
        // (The answer to its request to join is lost with the connection.)
        'just before its connection is down for a moment': { call: 'step', at: 7780 },
        'and it knows its new id before its new connection':
            { call: 'step', at: 8300, room: { outage: 6000, idLate: 'before' } },
        'and hears of its new id between two steps': { call: 'step', at: 8300,
            room: { outage: 6000, idLate: 30, paused: [13790, 13900] } },
        'and hears of its new id later than of the room':
            { call: 'step', at: 12000, room: { outage: 6000, idLate: 400 } },
        'after its connection is back and before its id is':
            { call: 'step', at: 13850, room: { outage: 6000, idLate: 400 } },
    };
    for (const [when, { call, at, inJoin, room: options }] of Object.entries(REFUSALS)) {
        // (The Rust engine does not refuse here, it breaks down, in that call.)
        for (const rust of [false, true]) {
        it(`goes back into the room on the TypeScript core when ${rust ? 'the Rust engine' : 'another'} cannot go on, ${when}`,
            async () => {
            const gameData = await getSyntheticGameData();
            const other = await makeSystem(SYSTEM, gameData, 'worker');
            other.resources.set(CommunicatorResource, new MockCommunicator('a'));
            const makeRust = rust ? await rustCoreFactory(await engineForSpec(gameData), other) : undefined;
            let refused = false, closed = 0, asked = 0, ghost = 0;
            const back = await playRoom(options => {
                if (makeRust) {
                    const core = makeRust(options);
                    let within = 0;
                    breaksDown(core, () => within > 0 && performance.now() >= at, ['step', 'load_room']);
                    const during = (...args: unknown[]): unknown => {
                        if (closed) { asked++; }
                        within++;
                        const result = (core[call] as (...args: unknown[]) => unknown).apply(core, args);
                        if (!(result instanceof Promise)) {
                            within--;
                            return result;
                        }
                        return result.finally(() => { within--; });
                    };
                    return withOverrides(core, { [call]: during,
                        frame: () => {
                            const frame = core.frame();
                            return ghost++ ? frame : { ...frame,
                                added: [...frame.added, ['ghost', { components: [] }]] };
                        },
                        displayed: () => [...core.displayed(), ...ghost ? ['ghost'] : []],
                        close: () => { closed++; core.close(); },
                    });
                }
                const core = new TypeScriptCore(other, gameData, options);
                const play = (name: keyof SimulationCore, refuse: (tick: number) => unknown) =>
                    (...args: unknown[]): unknown => {
                        if (closed) { asked++; }
                        if (refused || (name === call && performance.now() >= at)) {
                            return refuse(args[0] as number);
                        }
                        return ((core as SimulationCore)[name] as (...args: unknown[]) => unknown)
                            .apply(core, args);
                    };
                const refuse = () => { refused = true; };
                return withOverrides(core, {
                    // One that no other core has: the display must lose it.
                    frame: () => {
                        const frame = core.frame();
                        return ghost++ ? frame : { ...frame,
                            added: [...frame.added, ['ghost', { components: [] }]] };
                    },
                    displayed: () => [...core.displayed(), ...ghost ? ['ghost'] : []],
                    refusal: { get: () => refused ? REASON : undefined },
                    close: () => { closed++; core.close(); },
                    fastForward: play('fastForward', () => { refuse(); return Promise.resolve(); }),
                    restoreBaseline: play('restoreBaseline', refuse),
                    restoreGenesis: play('restoreGenesis', refuse),
                    step: play('step', () => {
                        if (!refused) {
                            // An event of the tick that it cannot finish.
                            options.listener.event({ name: 'void', data: {},
                                tick: core.tick + 1 });
                        }
                        refuse();
                    }),
                    // (It stays at the tick it got to.)
                    rollbackTo: play('rollbackTo', tick => {
                        if (!refused) {
                            // (rewindTo drops the records that a refusal keeps.)
                            const kept: [number, InputRecord[]][] = [];
                            for (let at = tick + 1; at <= core.tick + 1000; at++) {
                                const records = core.getInputs(at);
                                if (records) { kept.push([at, records]); }
                            }
                            core.rewindTo(tick);
                            kept.forEach(([at, records]) => core.setInputs(at, records));
                        }
                        refuse();
                        return false;
                    }),
                });
            }, options);
            const { rollbackEvents, coreRefusal, resyncFailed } = back.status;
            const events = rollbackEvents!;
            expect(resyncFailed).toBeUndefined();
            expect(coreRefusal).toMatch(rust ? /^The Rust engine broke down/ : REASON);
            expect(events['coreRefused']).toBe(1);
            expect([closed, asked]).toEqual([1, 0]);
            // The page is told while it lasts, and what it waits for.
            const recoveries = back.recoveries.filter(recovery => recovery);
            expect(back.status.recovery).toBeUndefined();
            expect(recoveries.length > 0).toBe(!inJoin);
            expect(new Set(recoveries.map(recovery => recovery!.since)).size)
                .toBe(inJoin ? 0 : 1);
            expect(recoveries.some(recovery => recovery!.waitingFor === 'connection'))
                .toBe(at >= 7780 && at < 13800);
            // No failure of the room's, and not one too old to roll back to.
            expect(events['joinRetry']).toBeUndefined();
            // (But for who played on alone in the outage, as on any core.)
            expect(events['rollbackTooOld'] ?? 0).toBe(at === 13850 ? 1 : 0);
            if (at < 7780) {
                expect(events['resyncRetry']).toBeUndefined();
                // One resync more than without (a join or resync that was
                // under way goes on by itself).
                expect(events['resync']).toBe(room.status.rollbackEvents!['resync']!
                    + (call === 'fastForward' || inJoin ? 0 : 1));
            }
            expect(back.errors.filter(error => /Join reconstruction|Resync reconstruction/
                .test(error))).toEqual([]);
            expectWhole(back);
            // The display has what the simulation has, and nothing that only
            // the first core had: neither an entity nor an event.
            const shown = new Set<string>();
            for (const frame of back.frames) {
                for (const [uuid] of frame.added) { shown.add(uuid); }
                for (const [uuid] of frame.changed) {
                    expect(shown.has(uuid)).withContext(uuid).toBeTrue();
                }
                for (const uuid of frame.removed) {
                    expect(shown.delete(uuid)).withContext(uuid).toBeTrue();
                }
                expect(frame.events.filter(({ name }) => name === 'void')).toEqual([]);
            }
            expect(ghost > 0).toBe(!inJoin);
            // Told of it: from then on to the first frame of the other core.
            const told = back.frames.flatMap(({ engineLeft }) => engineLeft ?? []);
            expect(new Set(told.map(({ reason }) => reason))).toEqual(new Set([coreRefusal!]));
            expect(told.map(({ back }) => back).indexOf(true)).toBe(told.length - 1);
            if (call === 'step') {
                expect(told.length).toBeGreaterThan(1);
            }
            // And what it waits for, on each of them.
            expect(told.some(({ waitingFor }) => waitingFor === 'connection'))
                .toBe(at >= 7780 && at < 13800);
            expect(told.every(({ back, waitingFor }) => back === (waitingFor === undefined)))
                .toBeTrue();
            expect([...shown].filter(uuid => !back.entities.includes(uuid)))
                .toEqual([]);
        }, 60_000);
        }
    }

    it('ends, and says why, soon after its connection is back if its new id never comes', async () => {
        const gameData = await getSyntheticGameData();
        const other = await makeSystem(SYSTEM, gameData, 'worker');
        other.resources.set(CommunicatorResource, new MockCommunicator('a'));
        const connectedAt = 13800;
        const { status, frames, recoveries } = await playRoom(options => {
            const core = new TypeScriptCore(other, gameData, options);
            let refused = false;
            return withOverrides(core, {
                refusal: { get: () => refused ? REASON : undefined },
                step: () => {
                    refused ||= performance.now() >= 8300;
                    if (!refused) { core.step(); }
                },
                restoreGenesis: () => { },
            });
        }, { outage: 6000, idLate: 60_000 });
        expect(status.resyncFailed).toBeTrue();
        expect(status.identityRecoveryFailed).toBeTrue();
        expect(status.recovery).toBeUndefined();
        expect(status.rollbackEvents!['resyncRetry']).toBeUndefined();
        expect(frames.filter(({ resyncFailed }) => resyncFailed).length).toBe(1);
        const last = recoveries.filter(recovery => recovery).at(-1)!;
        expect(last.waitingFor).toBe('room');
        // (The grace is five seconds.)
        expect(last.at).toBeLessThan(connectedAt + 5500);
    }, 60_000);

    const RESYNCS: Record<string, RoomOptions> = {
        'its new id comes in a resync and nothing steps': { outage: 6000, idLate: 30,
            resyncAt: 13810, paused: [13790, 14100] },
        'a resync that it asked for ends before its new id comes':
            { outage: 6000, idLate: 400, resyncAt: 13810 },
        // (The answer is lost; the server starts over later.)
        'its connection goes down in a resync': { resyncAt: 7783 },
    };
    for (const [when, options] of Object.entries(RESYNCS)) {
        it(`keeps its ships, and only those, on the TypeScript core when ${when}`,
            async () => {
            const back = await playRoom(undefined, options);
            expect(back.status.rollbackEvents!['identityChanged'])
                .toBe(options.outage ? 1 : 2);
            expectWhole(back);
        }, 60_000);
    }

    it('plays messages that came at once at once', async () => {
        const gameData = await getSyntheticGameData();
        const comm = new MockCommunicator('a');
        const world = await makeSystem(SYSTEM, gameData, 'worker');
        world.resources.set(CommunicatorResource, comm);
        const recorder = new FeedRecorder(comm);
        recorder.watch(new SimulationBridgeHost(world, gameData));
        const give = (tick: number) => comm.messages.next({ source: 'server',
            message: wrapRollbackMessage({ kind: 'desyncDumpRequest' }), tick } as never);
        give(1);
        give(2);
        await Promise.resolve();
        give(3);
        expect(recorder.feed.entries.map(({ together }) => together))
            .toEqual([undefined, true, undefined]);
    });

    // ---- Which core a host may have.

    async function hostWorlds() {
        const gameData = await getSyntheticGameData();
        const make = () => makeSystem(SYSTEM, gameData, 'worker');
        return { gameData, world: await make(), other: await make() };
    }

    it('takes no other core than the standard one without a room', async () => {
        const { gameData, world, other } = await hostWorlds();
        expect(() => new SimulationBridgeHost(world, gameData, {
            makeCore: options => new TypeScriptCore(other, gameData, options),
        })).toThrowError(/Without a room/);
    });

    it('plays on the standard core when there turns out to be no room to join', async () => {
        const { gameData, world, other } = await hostWorlds();
        const alone = new MockCommunicator('a');
        alone.servers.next(new Set());
        world.resources.set(CommunicatorResource, alone);
        let closed = 0;
        const host = new SimulationBridgeHost(world, gameData, {
            makeCore: options => withOverrides(
                new TypeScriptCore(other, gameData, options),
                { close: () => { closed++; } }),
        });
        expect(await host.joinRoom(20)).toBeFalse();
        expect(closed).toBe(1);
        host.step(3);
        expect(world.resources.get(TimeResource)!.frame).toBe(3);
        expect(other.resources.get(TimeResource)!.frame).toBe(0);
        // Which the player hears of, once.
        const reason = 'There was no room to join';
        expect(host.status().coreRefusal).toBe(reason);
        expect(host.snapshot().engineLeft).toEqual({ reason, back: true });
        expect(host.snapshot().engineLeft).toBeUndefined();
    });

    it('shows nothing of a refused join when the room is gone after it', async () => {
        const { gameData, world, other } = await hostWorlds();
        const comm = new MockCommunicator('a');
        world.resources.set(CommunicatorResource, comm);
        other.resources.set(CommunicatorResource, comm);
        comm.sendMessage = message => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'joinRequest') {
                comm.messages.next({ source: 'server', message: wrapRollbackMessage({
                    kind: 'catchUp', request: rollback.request, tick: 2, settled: 0,
                    timeline: 'a room', records: [] }) });
            }
        };
        let refused = false;
        const host = new SimulationBridgeHost(world, gameData, {
            makeCore: options => withOverrides(new TypeScriptCore(other, gameData, options), {
                refusal: { get: () => refused ? REASON : undefined },
                fastForward: () => {
                    options.listener.event({ name: 'void', data: {}, tick: 1 });
                    refused = true;
                    comm.servers.next(new Set());
                    return Promise.resolve();
                },
            }),
        });
        expect(await host.joinRoom(20)).toBeFalse();
        expect(refused).toBeTrue();
        expect(host.status().coreRefusal).toBe(REASON);
        const { frame } = host.stepAndSnapshot(1);
        expect(frame.events.filter(({ name }) => name === 'void')).toEqual([]);
        expect(world.resources.get(TimeResource)!.frame).toBe(1);
    });

    it('lets no other core play on the world that the standard one would take over', async () => {
        const { gameData, world, other } = await hostWorlds();
        const comm = new MockCommunicator('a');
        world.resources.set(CommunicatorResource, comm);
        other.resources.set(CommunicatorResource, comm);
        expect(() => new SimulationBridgeHost(world, gameData, {
            makeCore: options => new TypeScriptCore(world, gameData, options),
        })).toThrowError(/another core has it/);
        other.step();
        expect(() => new SimulationBridgeHost(other, gameData, {
            makeCore: options => new TypeScriptCore(world, gameData, options),
        })).toThrowError(/at tick 1/);
    });
});
