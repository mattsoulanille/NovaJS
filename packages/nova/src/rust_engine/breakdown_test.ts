import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { type EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import type { WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import type { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { canonical } from '../communication/core_comparison.js';
import { RollbackRelay } from '../communication/rollback_relay.js';
import { RoomArchive } from '../communication/room_archive.js';
import { SimulationBridgeHost } from '../communication/simulation_bridge_host.js';
import type { CoreOptions, SimulationCore } from '../communication/simulation_core.js';
import type { InputRecord, SimulationInput } from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { DeathAIComponent, FormationComponent } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, CreditsComponent, MissionsComponent, NO_DEAL, PEER_LOCAL_COMPONENTS, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import { CargoComponent, makeShip } from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { callsOf, engineForSpec, trapped } from './built_engine_for_specs.js';
import type { EngineCalls } from './engine_calls.js';
import { EngineRefusal, RustCore, RustEngine, rustCoreFactory } from './rust_core.js';

/**
 * The wasm breaks down in each of its exports at each moment of a room. The
 * exports are those that a sound run of that moment calls, so a new one is in
 * the table by itself.
 */

const SYSTEM = SYNTHETIC.systems.thessaly;
const ME = 'a', OTHER = 'b';
const BROKE_DOWN = 'The Rust engine broke down';

async function emptyWorld(peerId: string, communicator = new MockCommunicator(peerId)) {
    const world = await makeSystem(SYSTEM, await getSyntheticGameData(), 'worker', { npcs: false });
    world.resources.set(CommunicatorResource, communicator);
    return world;
}

/** A pilot's ship with all that is dear to them; with `of`, an escort of it. */
async function shipOf(world: World, peerId: string, x: number, of?: string): Promise<EncodedEntity> {
    const ship = makeShip(await (await getSyntheticGameData()).data.Ship.get(SYNTHETIC.ships.skiff));
    ship.components.set(MovementStateComponent, {
        accelerating: 0, position: new Position(x, 50), rotation: new Angle(1),
        turnBack: false, turning: 0, velocity: new Vector(0, 0),
    });
    ship.components.set(MultiplayerData, { owner: peerId });
    ship.components.set(CargoComponent, new Map([['cargo:1', of === undefined ? 3 : 2]]));
    if (of === undefined) {
        ship.components.set(ControlledByComponent, { peerId });
        ship.components.set(CreditsComponent, { credits: 12_345 });
        ship.components.set(MissionsComponent, new Map([['nova:128', {
            id: 'nova:128', acceptedDay: 7, acceptedAt: 'nova:128', travelPlanet: null, returnPlanet: 'nova:128',
            cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null,
        }]]));
    } else {
        ship.components.set(PlayerEscortComponent, { player: of, parent: of, provenance: 'hired', deal: NO_DEAL });
        ship.components.set(FormationComponent, { leader: of, slot: 0 });
        ship.components.set(DeathAIComponent, undefined);
    }
    await completeEntity(world, ship);
    return structuredClone(world.resources.get(SerializerResource)!.encode(ship));
}
const DEAR = [CargoComponent, CreditsComponent, MissionsComponent, PlayerEscortComponent, ControlledByComponent];

/** Which call of a name in a sound run breaks: the first, one between, the last. */
const callsToBreak = (count: number) => [...new Set([1, Math.ceil(count / 2), count])];
function counted(names: readonly string[]): [string, number][] {
    const counts = new Map<string, number>();
    for (const name of names) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts];
}
/** A trap in the `nth` call of `name`. */
const nthOf = (name: string, nth: number) => {
    let calls = 0;
    return (called: string) => called === name && ++calls === nth;
};

describe('the Rust engine that breaks down in any call', () => {
    let engine: RustEngine, calls: EngineCalls, world: World, uuids: string[];
    let baseline: WireWorldSnapshot;
    /** Those of the room, as they are in the end. */
    let log: Map<number, InputRecord[]>;
    /** What the standard engine answers after each tick of them. */
    let truth: Map<number, string>;
    /** The same of the way on which LATE has not come yet. */
    let truthWithoutLate: Map<number, string>;
    const LATE = 37, LAST = 200;
    const options = (capacity = 60): CoreOptions => ({ capacity, packProjectiles: true,
        listener: { wantsEvents: () => true, event: () => { }, died: () => { }, checkpoint: () => { } } });

    /** All that a host asks of a state. */
    const answers = (core: SimulationCore) => canonical({
        time: core.time, count: core.entityCount, mine: core.stampedWith(new Set([ME])).sort(),
        ships: uuids.map(uuid => [uuid, core.stampsOf(uuid), wired(core.encodedEntity(uuid))]) });
    const wired = (entity: EncodedEntity | undefined) => entity && { ...entity,
        components: entity.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name)) };
    const steps = (core: SimulationCore, count: number) => {
        for (let i = 0; i < count; i++) { core.step(); }
    };
    /** `core` gets the records after `tick`. */
    const give = (core: SimulationCore, tick = 0) => {
        log.forEach((list, at) => { if (at > tick) { core.setInputs(at, list); } });
    };
    /** Plays on as a host does. */
    const play = (core: RustCore, ticks: number) => {
        for (let i = 0; i < ticks; i++) {
            core.step();
            core.frame();
            core.settled(core.tick - 25);
        }
    };

    beforeAll(async () => {
        const gameData = await getSyntheticGameData();
        engine = await engineForSpec(gameData);
        calls = callsOf(engine);
        world = await emptyWorld(ME);
        const inputs: [number, string, SimulationInput][] = [
            [1, ME, { kind: 'addEntity', uuid: 'ship', entity: await shipOf(world, ME, 100) }],
            [5, ME, { kind: 'addEntity', uuid: 'escort', entity: await shipOf(world, ME, 200, 'ship') }],
            [5, OTHER, { kind: 'addEntity', uuid: 'stranger', entity: await shipOf(world, OTHER, -300) }],
            [10, ME, { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] }],
            [LATE, OTHER, { kind: 'control', events: [{ action: 'firePrimary', state: 'start' }] }],
            // (Between the last answers that are kept and the ring's beginning, in the way back below.)
            [43, ME, { kind: 'addEntity', uuid: 'second escort', entity: await shipOf(world, ME, 260, 'ship') }],
            [64, ME, { kind: 'control', events: [{ action: 'turnLeft', state: 'start' }] }],
            [130, ME, { kind: 'setTarget', target: 'stranger' }],
            [190, ME, { kind: 'jettisonCargo' }],
        ];
        log = new Map();
        for (const [i, [tick, peerId, input]] of inputs.entries()) {
            log.set(tick, [...log.get(tick) ?? [], { tick, peerId, seq: i, inputs: [input] }]);
        }
        uuids = ['ship', 'escort', 'second escort', 'stranger', 'nobody'];
        const standard = new TypeScriptCore(await emptyWorld(ME), gameData, options());
        await standard.staging.records([...log.values()].flat());
        truth = new Map([[0, answers(standard)]]);
        log.forEach((list, tick) => standard.setInputs(tick, list));
        while (standard.tick < LAST) {
            standard.step();
            truth.set(standard.tick, answers(standard));
            if (standard.tick === 60) {
                baseline = JSON.parse(JSON.stringify(standard.checkpoints().at(-1)!.encode())) as WireWorldSnapshot;
                // (As the server's, to whom no ship is its own.)
                for (const entity of baseline.entities) {
                    entity.components = entity.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name));
                }
            }
        }
        standard.restoreGenesis();
        log.forEach((list, tick) => standard.setInputs(tick, tick === LATE ? [] : list));
        truthWithoutLate = new Map();
        while (standard.tick < 60) {
            standard.step();
            truthWithoutLate.set(standard.tick, answers(standard));
        }
    }, 120_000);
    beforeEach(() => { spyOn(console, 'error'); spyOn(console, 'warn'); });

    /** What is there before, and what happens then. */
    const MOMENTS: Record<string, [before: (core: RustCore) => unknown, during: (core: RustCore) => unknown, capacity?: number]> = {
        'making the core': [() => { }, () => { }],
        'the first ticks': [() => { }, core => play(core, 3)],
        'ticks': [core => play(core, 40), core => play(core, 25)],
        'ticks with a short ring': [core => play(core, 40), core => play(core, 25), 8],
        // (It settles, and the engine forgets.)
        'ticks long after': [core => core.fastForward(150), core => {
            core['forgotten'] = -1e6;
            play(core, 20);
        }],
        'a rollback': [core => { core.setInputs(LATE, []); play(core, 50); },
            core => { core.setInputs(LATE, log.get(LATE)!); core.rollbackTo(LATE - 1); }],
        'a rollback to before all answers': [core => play(core, 100),
            core => core.rollbackTo(core.earliestTick + 1)],
        'going back for good': [core => play(core, 70), core => { core.rewindTo(33); give(core, 33); play(core, 5); }],
        // (The last answers then are from before the ring: what came in between is in the records alone.)
        'going back for good to where the ring begins': [core => play(core, 100), core => {
            const to = core.earliestTick + 1;
            core.rewindTo(to);
            give(core, to);
            play(core, 5);
        }],
        'a fast forward': [core => play(core, 40), core => core.fastForward(195, 50)],
        'the room anew': [core => play(core, 40), core => { core.restoreGenesis(); give(core); play(core, 20); }],
        'a resync': [core => play(core, 40), async core => {
            core.restoreGenesis();
            await core.staging.baseline(baseline);
            core.restoreBaseline(baseline);
            give(core, core.tick);
            await core.fastForward(150, 40);
            play(core, 3);
        }],
        'a display that starts over': [core => play(core, 40), core => { core.resetFrames(); core.frame(); }],
        'a display with too many strings': [core => play(core, 40), core => {
            spyOnProperty(core['decoder'], 'stringsRunOut').and.returnValue(true);
            core.frame();
        }],
        'questions': [core => play(core, 40), core => { answers(core); core.hashes(); }],
        'closing': [core => play(core, 40), core => core.close()],
    };

    /** Whether the core says anything that is not so. */
    function expectTrue(core: RustCore, what: string, unseen?: number) {
        const said = answers(core), so = (unseen === undefined ? truth : truthWithoutLate).get(core.tick) ?? '';
        const from = [...said].findIndex((letter, i) => letter !== so[i]);
        if (said !== so) {
            fail(`${what}: at tick ${core.tick} it says ..${said.slice(from - 60, from + 60)}.., and not ..${so.slice(from - 60, from + 60)}..`);
        }
        expect(core.futureInputs().flat().map(({ tick }) => tick)).withContext(what)
            .toEqual([...log.values()].flat().map(({ tick }) => tick).filter(tick => tick > core.tick || tick === unseen));
    }

    for (const [moment, [before, during, capacity]] of Object.entries(MOMENTS)) {
        it(`refuses, throws nothing and answers what was so: ${moment}`, async () => {
            async function run(traps: (name: string) => boolean) {
                (engine as unknown as { running: EngineCalls }).running = calls;
                const make = await rustCoreFactory(engine, world);
                const making = moment === 'making the core' ? trapped(calls, traps) : undefined;
                const core = make(options(capacity));
                if (!making) {
                    await core.staging.records([...log.values()].flat());
                }
                give(core);
                await before(core);
                const trap = making ?? trapped(calls, traps);
                try {
                    await during(core);
                    return { ...trap, core, broken: trap.trapped() };
                } finally {
                    trap.sound();
                }
            }
            const sound = await run(() => false);
            expect(sound.core.refusal).withContext(String((console.error as jasmine.Spy).calls.allArgs())).toBeUndefined();
            expectTrue(sound.core, 'sound');
            sound.core.close();
            const table = counted(sound.asked);
            expect(table.length > 0).withContext('calls the engine').toBe(moment !== 'closing');
            for (const [name, count] of table) {
                for (const nth of callsToBreak(count)) {
                    const what = `${name}, call ${nth} of ${count}`;
                    try {
                        const { core, broken, after } = await run(nthOf(name, nth));
                        expect(broken).withContext(what).toBeTrue();
                        expect(core.refusal).withContext(what).toBe(BROKE_DOWN);
                        // (The way that a rollback leaves was played without the record that it is for.)
                        const unseen = moment === 'a rollback' ? LATE : undefined;
                        expectTrue(core, what, unseen);
                        // Nothing more comes of it, whatever is asked.
                        const { tick } = core;
                        play(core, 2);
                        core.restoreGenesis();
                        core.restoreBaseline(baseline);
                        expect(core.rollbackTo(tick)).toBeFalse();
                        expect(core.rewindTo(tick)).toBeFalse();
                        await core.fastForward(tick + 5);
                        core.resetFrames();
                        core.displayed();
                        core.hashes();
                        core.checkpoints();
                        core.close();
                        expectTrue(core, `${what}, closed`, unseen);
                        expect(core.tick).withContext(what).toBe(tick);
                        expect(after).withContext(`${what}: asked after it`).toEqual([]);
                    } catch (e) {
                        fail(`${what}: ${String((e as Error).stack ?? e).slice(0, 600)}`);
                        engine = await engineForSpec(await getSyntheticGameData());
                        calls = callsOf(engine);
                    }
                }
            }
        }, 120_000);
    }

    it('refuses the room when it breaks as that is loaded, and is a new instance for the next', async () => {
        (engine as unknown as { running: EngineCalls }).running = calls;
        const load = async (traps: (name: string) => boolean) => {
            const trap = trapped(calls, traps);
            try {
                await rustCoreFactory(engine, world);
            } finally {
                trap.sound();
            }
            return trap.asked;
        };
        for (const [name, count] of counted(await load(() => false))) {
            for (const nth of callsToBreak(count)) {
                (engine as unknown as { running: EngineCalls }).running = calls;
                await expectAsync(load(nthOf(name, nth))).withContext(name).toBeRejectedWithError(EngineRefusal, BROKE_DOWN);
                expect(callsOf(engine)).withContext(name).toBeUndefined();
            }
        }
        const core = (await rustCoreFactory(engine, world))(options());
        expect(callsOf(engine)).not.toBe(calls);
        core.step();
        expect(core.refusal).toBeUndefined();
        core.close();
    });

    it('answers from what it kept once it is closed, and never from the next room', async () => {
        (engine as unknown as { running: EngineCalls }).running = calls;
        const first = (await rustCoreFactory(engine, world))(options());
        give(first);
        play(first, 50);
        first.close();
        const next = (await rustCoreFactory(engine, world))(options());
        play(next, 3);
        expect(first.tick).toBeGreaterThan(50 - 15);
        expectTrue(first, 'closed');
        next.close();
    });
});

/** The same at the host: it goes on on the standard engine with all that the player has. */
describe('a player whose Rust engine breaks down in any call', () => {
    const SHIPS = ['ship a', 'escort a', 'ship b'];

    async function play(engine: RustEngine, moment: string, traps: (name: string) => boolean,
        change: (host: SimulationBridgeHost, core: RustCore) => (() => void) | void = () => { }) {
        const gameData = await getSyntheticGameData();
        const comms = new Map(['server', ME, OTHER].map(id => [id, new MockCommunicator(id)]));
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        const desyncs: number[] = [], rejections: unknown[] = [];
        const reject = (e: unknown) => { rejections.push(e); };
        const relay = new RollbackRelay(comms.get('server')!, { autoClock: false, onDesync: ({ tick }) => desyncs.push(tick) });
        const archive = new RoomArchive(relay, async () =>
            await makeSystem(SYSTEM, gameData, 'node', { npcs: false }), { autoUpdate: false });
        process.on('unhandledRejection', reject);
        const calls = callsOf(engine), late = moment === 'a new connection while it is left';
        let trap: ReturnType<typeof trapped> | undefined, core: RustCore | undefined;
        try {
            const worldOfA = await emptyWorld(ME, comms.get(ME)), worldOfB = await emptyWorld(OTHER, comms.get(OTHER));
            const b = new SimulationBridgeHost(worldOfB, gameData);
            const makeCore = await rustCoreFactory(engine, worldOfA);
            const start = () => { trap ??= trapped(calls, traps); };
            if (moment === 'entering') { start(); }
            const a = new SimulationBridgeHost(worldOfA, gameData, { resyncCooldownMs: 0, resyncJoinTimeoutMs: late ? 20 : undefined, makeCore: options => core = makeCore(options) });
            const arm = change(a, core!);
            let threw: unknown;
            const step = async (ticks: number) => {
                for (let i = 0; i < ticks; i++) {
                    try {
                        a.step();
                        a.snapshot();
                    } catch (e) {
                        threw ??= e;
                    }
                    b.step();
                    relay.advanceTicks(1);
                    await new Promise(resolve => setImmediate(resolve));
                }
            };
            await b.addEntity('ship b', await shipOf(worldOfB, OTHER, -300));
            await a.addEntity('ship a', await shipOf(worldOfA, ME, 100));
            const escort = await shipOf(worldOfA, ME, 200, 'ship a');
            if (!late) { await a.addEntity('escort a', escort); }
            await step(20);
            if (late) {
                // (It throws in the tick that brings the escort, or as it is asked for the ships.)
                await a.addEntity('escort a', escort);
                start();
                arm?.();
                // (The next step leaves the core. The connection is dead before anyone is told: an answer of
                // the room's would have the ships in it, and nothing had to be kept.)
                comms.get(ME)!.sendMessage = () => { };
                a.step();
                a.step();
                void a.resync(true);
            }
            if (moment === 'a resync') {
                start();
                void a.resync(true);
            } else if (moment === 'a new connection' || late) {
                // Its ships left the room with the old one, and are put back.
                start();
                const comm = comms.get(ME)!;
                const present = () => {
                    for (const { peers } of comms.values()) { peers.current.next(new Set(comms.keys())); }
                };
                comm.connected.next(false);
                comms.delete(ME);
                present();
                await step(3);
                comm.uuid = 'a again';
                Reflect.deleteProperty(comm, 'sendMessage');
                comms.set(comm.uuid, comm);
                present();
                comm.connected.next(true);
            } else if (moment === 'playing') {
                start();
                a.controlEvents([{ action: 'turnLeft', state: 'start' }]);
            }
            // (The room's own state is some way behind the ships that come back.)
            await step(late ? 200 : 60);
            const tick = (world: World) => world.resources.get(TimeResource)!.frame;
            // (It may have broken in the last of them.)
            for (let i = 0; i < 200 && trap!.trapped() && a.status().coreRefusal === undefined; i++) {
                await step(1);
            }
            await step(trap!.trapped() ? 30 : 0);
            const refusal = a.status().coreRefusal, broken = trap!.trapped();
            for (let i = 0; i < 500 && refusal !== undefined && tick(worldOfA) !== tick(worldOfB); i++) {
                (tick(worldOfA) < tick(worldOfB) ? a : b).step();
            }
            await archive.update();
            const has = (world: World) => SHIPS.map(uuid => [uuid, DEAR.map(component =>
                [component.name, canonical(jsonOf(world.entities.get(uuid)?.components.get(component as typeof CargoComponent)))
                    // (An escort that was back a moment before its leader. It means the same as nothing there.)
                    ?.replace('"detached":false,', '')])]);
            return { asked: trap!.asked, after: trap!.after, broken, refusal, threw, rejections, desyncs,
                resyncs: a.status().desyncCount, joined: a.status().joined,
                a: has(worldOfA), b: has(worldOfB), room: has(archive.archiveWorld!),
                alike: hashSimulationState(worldOfA).hash === hashSimulationState(worldOfB).hash };
        } finally {
            trap?.sound();
            if (core) { RustCore.prototype.close.call(core); }
            process.off('unhandledRejection', reject);
            archive.close();
            relay.close();
        }
    }
    const jsonOf = (value: unknown): unknown => value instanceof Map ? [...value as Map<unknown, unknown>] : value;

    beforeEach(() => { spyOn(console, 'error'); spyOn(console, 'warn'); });

    for (const moment of ['entering', 'playing', 'a resync', 'a new connection']) {
        it(`has the same ship, cargo, credits, missions and escorts: ${moment}`, async () => {
            const engine = await engineForSpec(await getSyntheticGameData()), calls = callsOf(engine);
            const sound = await play(engine, moment, () => false);
            expect(sound).toEqual(jasmine.objectContaining({ refusal: undefined, threw: undefined, rejections: [], desyncs: [] }));
            const dear = sound.b;
            for (const uuid of ['12345', 'nova:128', 'cargo:1']) {
                expect(JSON.stringify(dear)).toContain(uuid);
            }
            for (const [name, count] of counted(sound.asked)) {
                for (const nth of [...new Set([1, count])]) {
                    (engine as unknown as { running: EngineCalls }).running = calls;
                    const what = `${name}, call ${nth} of ${count}`;
                    const got = await play(engine, moment, nthOf(name, nth));
                    // (A host that waits calls some a few times less.)
                    if (nth === count && !got.broken) { continue; }
                    expect(got).withContext(what).toEqual(jasmine.objectContaining({
                        after: [], broken: true, refusal: BROKE_DOWN, threw: undefined, rejections: [], desyncs: [],
                        joined: true, a: dear, b: dear, room: dear, alike: true }));
                }
            }
        }, 300_000);
    }

    it('also of a core that throws, if the connection goes while the host leaves it', async () => {
        const engine = await engineForSpec(await getSyntheticGameData()), calls = callsOf(engine);
        const moment = 'a new connection while it is left';
        const { b: dear } = await play(engine, moment, () => false);
        expect(JSON.stringify(dear).split('cargo:1').length - 1).withContext('every ship').toBe(3);
        for (const member of ['refusal', 'tick', 'step', 'futureInputs', 'stampedWith', 'encodedEntity', 'time']) {
            for (const always of [true, false]) {
                (engine as unknown as { running: EngineCalls }).running = calls;
                const what = `${member} ${always ? 'from then on' : 'once'}`;
                let thrown = 0;
                const got = await play(engine, moment, () => false, (_, core) => () => {
                    const { get, value } = Object.getOwnPropertyDescriptor(RustCore.prototype, member) ?? {};
                    let own: unknown = get ? undefined : core[member as 'tick'];
                    const sound = () => {
                        if (always || thrown === 0) { thrown++; throw new Error(`${member} throws`); }
                    };
                    Object.defineProperty(core, member, typeof value === 'function'
                        ? { value: (...args: unknown[]): unknown => { sound(); return Reflect.apply(value, core, args); } }
                        : { get: () => { sound(); return get ? Reflect.apply(get, core, []) as unknown : own; },
                            set: (value: unknown) => { own = value; } });
                });
                expect(thrown).withContext(what).toBeGreaterThan(0);
                expect(got).withContext(what).toEqual(jasmine.objectContaining({
                    refusal: BROKE_DOWN, threw: undefined, rejections: [], desyncs: [], joined: true, a: dear, b: dear, room: dear, alike: true }));
            }
        }
    }, 300_000);

    it('also of a core that throws, which none may', async () => {
        const engine = await engineForSpec(await getSyntheticGameData()), calls = callsOf(engine);
        const { b: dear } = await play(engine, 'a resync', () => false);
        const members = ['refusal', 'tick', ...Object.getOwnPropertyNames(RustCore.prototype).filter(name =>
            name !== 'constructor' && name in TypeScriptCore.prototype)];
        const left: string[] = [];
        for (const member of members) {
            (engine as unknown as { running: EngineCalls }).running = calls;
            const got = await play(engine, 'a resync', () => false, (_, core) => {
                // (Some ticks later, when the ships are in the room.)
                let since = 0;
                const { get, value } = Object.getOwnPropertyDescriptor(RustCore.prototype, member) ?? {};
                const sound = () => {
                    if (++since > 40) { throw new Error(`${member} throws`); }
                };
                let own: unknown = get ? undefined : core[member as 'tick'];
                Object.defineProperty(core, member, typeof value === 'function'
                    ? { value: (...args: unknown[]): unknown => { sound(); return Reflect.apply(value, core, args); } }
                    : { get: () => { sound(); return get ? Reflect.apply(get, core, []) as unknown : own; },
                        set: (value: unknown) => { own = value; } });
            });
            expect(got).withContext(member).toEqual(jasmine.objectContaining({
                threw: undefined, rejections: [], desyncs: [], b: dear, room: dear }));
            if (got.refusal !== undefined) {
                left.push(member);
                expect(got).withContext(member).toEqual(jasmine.objectContaining({ refusal: BROKE_DOWN, joined: true, a: dear, alike: true }));
            }
        }
        // (The others are not asked so often.)
        expect(left).toEqual(jasmine.arrayContaining(['refusal', 'tick', 'earliestTick', 'step', 'frame', 'time']));
    }, 300_000);
    it('also of one that throws in the resync itself', async () => {
        const engine = await engineForSpec(await getSyntheticGameData()), calls = callsOf(engine);
        const { b: dear } = await play(engine, 'a resync', () => false);
        for (const member of ['restoreGenesis', 'fastForward', 'futureInputs', 'stampedWith', 'encodedEntity', 'displayed', 'close'] as const) {
            (engine as unknown as { running: EngineCalls }).running = calls;
            const got = await play(engine, 'a resync', () => false, (_, core) => {
                Object.defineProperty(core, member, { value: () => { throw new Error(`${member} throws`); } });
            });
            expect(got).withContext(member).toEqual(jasmine.objectContaining({
                threw: undefined, rejections: [], desyncs: [], b: dear, room: dear }));
            if (!['displayed', 'close'].includes(member)) {
                expect(got).withContext(member).toEqual(jasmine.objectContaining({ refusal: BROKE_DOWN, joined: true, a: dear, alike: true }));
            }
        }
    }, 300_000);
});
