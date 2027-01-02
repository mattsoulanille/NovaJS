import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import type { Entity } from 'nova_ecs/entity';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { type EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import type { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { canonical } from '../communication/core_comparison.js';
import { wrapRollbackMessage } from '../communication/rollback_protocol.js';
import { RollbackRelay } from '../communication/rollback_relay.js';
import { RoomArchive } from '../communication/room_archive.js';
import { SimulationBridgeHost } from '../communication/simulation_bridge_host.js';
import type { CoreOptions, SimulationCore } from '../communication/simulation_core.js';
import type { EntityFrame } from '../communication/simulation_frame.js';
import type { InputRecord, SimulationInput } from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { GuardedCore } from '../communication/guarded_core.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { Stat } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { DeathAIComponent, FormationComponent } from '../nova_plugin/npc/index.js';
import { ControlledByComponent, NO_DEAL, PEER_LOCAL_COMPONENTS, PlayerEscortComponent } from '../nova_plugin/player/index.js';
import { ArmorComponent, makeShip, ShieldComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { FinishJumpEvent, JUMP_DISTANCE } from '../nova_plugin/travel/index.js';
import { breaksDown, callsOf, engineForSpec, trapped } from './built_engine_for_specs.js';
import { EngineSaysNo } from './engine_calls.js';
import { EngineRefusal, RustCore, RustEngine, rustCoreFactory } from './rust_core.js';

/** Without asteroids or traffic: what a spec puts in is all there is. */
const SYSTEM = SYNTHETIC.systems.thessaly;
const ME = 'me', OTHER = 'other';
const NOT_PLAYED = 'Something about a ship that came into this system is new to the Rust engine';
const BROKE_DOWN = 'The Rust engine broke down';

type Told = ['died', ...string[]] | ['checkpoint', number, string];

async function emptyWorld(peerId = ME) {
    const world = await makeSystem(SYSTEM, await getSyntheticGameData(), 'worker', { npcs: false });
    world.resources.set(CommunicatorResource, new MockCommunicator(peerId));
    return world;
}

function coreOptions(told: Told[], capacity = 60, heard: string[] = [], events: unknown[] = []): CoreOptions {
    return {
        capacity, packProjectiles: true,
        listener: {
            wantsEvents: () => true,
            event: event => { heard.push(event.name); events.push(structuredClone(event)); },
            died: uuids => told.push(['died', ...uuids]),
            checkpoint: (tick, hash) => told.push(['checkpoint', tick, hash]),
        },
    };
}

/** A pilot's ship, whole, as its client sends it; an escort of it with `of`. */
async function shipOf(world: World, peerId: string, x: number, of?: string,
    change: (ship: Entity) => void = () => { }): Promise<Entity> {
    const gameData = await getSyntheticGameData();
    const ship = makeShip(await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
    ship.components.set(MovementStateComponent, {
        accelerating: 0, position: new Position(x, 50), rotation: new Angle(1),
        turnBack: false, turning: 0, velocity: new Vector(0, 0),
    });
    ship.components.set(MultiplayerData, { owner: peerId });
    if (of === undefined) {
        ship.components.set(ControlledByComponent, { peerId });
    } else {
        ship.components.set(PlayerEscortComponent, {
            player: of, parent: of, provenance: 'hired', deal: NO_DEAL });
        ship.components.set(FormationComponent, { leader: of, slot: 0 });
        ship.components.set(DeathAIComponent, undefined);
    }
    await completeEntity(world, ship);
    change(ship);
    return ship;
}

const encode = (world: World, ship: Entity) =>
    structuredClone(world.resources.get(SerializerResource)!.encode(ship));

/** The next shot is its last, once its hull's delay is over. */
const dying = (ship: Entity) => {
    ship.components.set(ShieldComponent, new Stat({ current: 0, max: 1, min: 0, recharge: 0 }));
    ship.components.set(ArmorComponent, new Stat({ current: 0.1, max: 1, min: 0, recharge: 0 }));
};

let seq = 0;
const record = (tick: number, peerId: string, ...inputs: SimulationInput[]): InputRecord =>
    ({ tick, peerId, seq: seq++, inputs });

/** What a host asks of a state. */
function answers(core: SimulationCore, uuids: string[]) {
    return {
        tick: core.tick, time: core.time, entityCount: core.entityCount,
        mine: core.stampedWith(new Set([ME])).sort(),
        ships: uuids.map(uuid => [uuid, core.stampsOf(uuid), sorted(core.encodedEntity(uuid))]),
    };
}

/** (The order of components says nothing, and the host leaves out what is the peer's own.) */
const sorted = (entity: EncodedEntity | undefined) => entity && canonical({ ...entity,
    components: entity.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name)) });

describe('the Rust engine behind the host\'s interface', () => {
    let engine: RustEngine;
    let world: World;
    let rust: RustCore;
    let standard: TypeScriptCore;
    let told: { rust: Told[], standard: Told[] };
    let heard: { rust: string[], standard: string[] };
    let events: { rust: unknown[], standard: unknown[] };

    beforeAll(async () => {
        engine = await engineForSpec(await getSyntheticGameData());
    }, 120_000);

    beforeEach(async () => {
        world = await emptyWorld();
        told = { rust: [], standard: [] };
        heard = { rust: [], standard: [] };
        events = { rust: [], standard: [] };
        rust = (await rustCoreFactory(engine, world))(coreOptions(told.rust, 60, heard.rust, events.rust));
        const beside = await emptyWorld();
        standard = new TypeScriptCore(beside, await getSyntheticGameData(), coreOptions(told.standard, 60, heard.standard, events.standard));
        spyOn(console, 'error');
    });
    afterEach(() => rust?.close());

    const both = (act: (core: SimulationCore) => unknown) => [rust, standard].map(act);
    const comingTicks = () => [...rust.futureInputs()].flat().map(({ tick }) => tick);
    const steps = (core: SimulationCore, count: number) => {
        for (let i = 0; i < count; i++) { core.step(); }
    };
    const logged = () => (console.error as jasmine.Spy).calls.allArgs().map(args => args.join(' ')).join('\n');

    /** The pilot's ship at tick 3, an escort at 5, one of another pilot at 5. */
    async function fleet() {
        const records = new Map([
            [3, [record(3, ME, { kind: 'addEntity', uuid: 'ship', entity: encode(world, await shipOf(world, ME, 100)) })]],
            [5, [record(5, ME, { kind: 'addEntity', uuid: 'escort', entity: encode(world, await shipOf(world, ME, 200, 'ship')) }),
                record(5, OTHER, { kind: 'addEntity', uuid: 'stranger', entity: encode(world, await shipOf(world, OTHER, -300)) })]],
            [10, [record(10, ME, { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] })]],
        ]);
        for (const list of records.values()) {
            for (const core of [rust, standard]) {
                await core.staging.records(list);
            }
        }
        both(core => { records.forEach((list, tick) => core.setInputs(tick, list)); });
    }
    const UUIDS = ['ship', 'escort', 'stranger', 'nobody'];

    /** An input that TypeScript plays and Rust does not: a ship of nobody
     * without what makes it die like the others. */
    async function notOfRust(tick: number) {
        const ship = await shipOf(world, OTHER, 400, 'stranger', ({ components }) => {
            components.delete(DeathAIComponent);
            components.delete(PlayerEscortComponent);
        });
        return record(tick, OTHER, { kind: 'addEntity', uuid: 'odd', entity: encode(world, ship) });
    }
    /** `rust` refused before it played `tick`, and is as `standard` was then. */
    function expectRefusedBefore(tick: number, why: string) {
        expect(rust.refusal).toBe(why);
        if (standard.tick !== tick - 1) {
            expect(standard.rewindTo(tick - 1)).toBeTrue();
        }
        expect(answers(rust, UUIDS)).toEqual(answers(standard, UUIDS));
        // It stays where it is, and says nothing more.
        const { tick: at } = rust, { length } = told.rust;
        rust.step();
        expect(rust.rollbackTo(at - 1)).toBeFalse();
        expect(rust.rewindTo(at - 1)).toBeFalse();
        expect(rust.frame()).toEqual({ added: [], changed: [], removed: [] });
        expect(rust.tick).toBe(at);
        expect(told.rust.length).toBe(length);
    }

    it('gives the ship along with its jump, and says whose it is', async () => {
        for (const [i, peerId] of [ME, OTHER].entries()) {
            const ship = await shipOf(world, peerId, 0, undefined, ({ components }) => {
                components.get(MovementStateComponent)!.position = new Position(300 * i, -2 * JUMP_DISTANCE);
            });
            const enters = record(3, peerId, { kind: 'addEntity', uuid: `ship of ${peerId}`, entity: encode(world, ship) });
            for (const core of [rust, standard]) {
                await core.staging.records([enters]);
                core.setInputs(3, [...core.getInputs(3) ?? [], enters]);
                core.setInputs(5 + i, [record(5 + i, peerId, { kind: 'setJumpRoute', route: [SYNTHETIC.systems.kestrel] },
                    { kind: 'control', events: [{ action: 'hyperjump', state: 'start' }] })]);
            }
        }
        const left = (of: unknown[]) => (of as { name: string, data: unknown }[])
            .filter(({ name }) => name === FinishJumpEvent.name);
        for (let i = 0; i < 1500 && left(events.standard).length < 2; i++) {
            both(core => { core.step(); core.frame(); });
        }
        const jumps = left(events.standard).map(event => canonical(event));
        expect(jumps.length).toBe(2);
        // (The mark is this peer's own: on its ship, not on the other's.)
        expect(jumps.map(jump => [...PEER_LOCAL_COMPONENTS].some(name => jump.includes(`"${name}"`)))).toEqual([true, false]);
        expect(events.rust.map(event => canonical(event))).toEqual(events.standard.map(event => canonical(event)));
    });

    it('refuses, at the tick that needs it, an input that it alone does not play', async () => {
        await fleet();
        const odd = await notOfRust(31), later = record(33, ME, { kind: 'setTarget', target: 'stranger' });
        both(core => { core.setInputs(31, [odd]); core.setInputs(33, [later]); });
        both(core => steps(core, 30));
        expect(rust.refusal).toBeUndefined();
        both(core => steps(core, 5));
        expectRefusedBefore(31, NOT_PLAYED);
        // (What is wrong with it is not for the player.)
        expect(logged()).toMatch(/refuses at tick 30: addEntity: .*DeathAIComponent/);
        expect([...rust.futureInputs()]).toEqual([[odd], [later]]);
        expect(told.rust).toEqual(told.standard.filter(([what, tick]) => what === 'died' || tick === 30));
    });

    it('refuses in a rollback, and keeps the records of the ticks it did not play again', async () => {
        await fleet();
        const late = record(25, ME, { kind: 'setTarget', target: 'stranger' }), odd = await notOfRust(21);
        both(core => { core.setInputs(25, [late]); steps(core, 40); });
        both(core => core.setInputs(21, [odd]));
        expect(rust.rollbackTo(20)).toBeFalse();
        // (Of the way it left, on which `late` was played. That way is the standard's still.)
        expect(rust.refusal).toBe(NOT_PLAYED);
        expect(rust.tick).toBe(40);
        expect(answers(rust, UUIDS)).toEqual(answers(standard, UUIDS));
        expect([...rust.futureInputs()]).toEqual([[odd]]);
    });

    it('refuses in a fast forward', async () => {
        await fleet();
        const odd = await notOfRust(90), later = record(140, ME, { kind: 'setTarget', target: 'stranger' });
        both(core => { core.setInputs(90, [odd]); core.setInputs(140, [later]); });
        await rust.fastForward(150, 7);
        await standard.fastForward(89);
        expectRefusedBefore(90, NOT_PLAYED);
        expect([...rust.futureInputs()]).toEqual([[odd], [later]]);
    });

    // (The second is not even read as an input, so nobody knows its kind.)
    for (const [what, throttle, why] of [
        ['an infinite number', Infinity, 'Something about the steering of a ship is new to the Rust engine'],
        ['what is no number', NaN, 'Something that happened in this system is new to the Rust engine'],
    ] as const) {
        it(`refuses ${what}`, async () => {
            await fleet();
            both(core => core.setInputs(30, [record(30, ME, { kind: 'analogControl', heading: 1, throttle })]));
            both(core => steps(core, 35));
            expectRefusedBefore(30, why);
        });
    }

    it('drops what TypeScript drops, and says so in the log', async () => {
        await fleet();
        const warn = spyOn(console, 'warn'), ofAnother = encode(world, await shipOf(world, OTHER, 0));
        both(core => core.setInputs(20, [
            record(20, OTHER, { kind: 'addEntity', uuid: 'ship', entity: ofAnother })]));
        both(core => steps(core, 30));
        expect(rust.hashes()).toEqual(standard.hashes());
        expect(rust.stampsOf('ship')).toEqual([ME, ME]);
        expect(warn.calls.allArgs().map(String).join()).toContain('Inputs of tick 20 are dropped');
    });

    it('goes back to the room\'s beginning, also while it is on its way to a tick', async () => {
        await fleet();
        const begin = answers(standard, UUIDS), began = standard.hashes();
        both(core => steps(core, 20));
        both(core => core.restoreGenesis());
        expect(answers(rust, UUIDS)).toEqual(begin);
        expect(rust.hashes()).toEqual(began);
        expect(comingTicks()).toEqual([]);
        await fleet();
        // (The host never does this; TypeScript's would go on in the old room.)
        const forward = rust.fastForward(50, 10);
        rust.restoreGenesis();
        await forward;
        expect(rust.tick).toBe(0);
        expect(rust.hashes()).toEqual(began);
        await fleet();
        both(core => steps(core, 70));
        expect(rust.hashes()).toEqual(standard.hashes());
    });

    /** An escort that a stranger shoots; returns the tick in which it dies. */
    async function escortDies(): Promise<number> {
        await fleet();
        // (In front of the stranger.)
        const entity = encode(world, await shipOf(world, ME, -240, 'ship', ship => {
            dying(ship);
            ship.components.get(MovementStateComponent)!.position = new Position(-240, 10);
        }));
        both(core => {
            core.setInputs(6, [record(6, ME, { kind: 'removeEntity', uuid: 'escort' })]);
            core.setInputs(7, [record(7, ME, { kind: 'addEntity', uuid: 'escort', entity }),
                record(7, OTHER, { kind: 'control', events: [{ action: 'firePrimary', state: 'start' }] })]);
        });
        for (let tick = 1; tick <= 600; tick++) {
            standard.step();
            if (told.standard.some(([what, uuid]) => what === 'died' && uuid === 'escort')) {
                return tick;
            }
        }
        throw new Error('the escort lives');
    }

    it('has the records and the ring that the standard one has', async () => {
        const ring = (core: SimulationCore) => ({ from: core.earliestTick, tick: core.tick, coming: core.futureInputs(),
            had: Array.from({ length: 80 }, (_, tick) => core.getInputs(core.earliestTick + tick)) });
        const alike = (what: string) => {
            expect(ring(rust)).withContext(what).toEqual(ring(standard));
            expect(rust.hashes()).withContext(what).toEqual(standard.hashes());
        };
        const early = record(4, ME, { kind: 'jettisonCargo' });
        // A room that nobody has played on yet, and its records.
        both(core => { core.setInputs(4, [early]); core.restoreGenesis(); });
        expect(rust.futureInputs()).toEqual([]);
        alike('an untouched room anew');
        await fleet();
        const turns = record(31, ME, { kind: 'control', events: [{ action: 'turnLeft', state: 'start' }] });
        const later = record(45, ME, { kind: 'jettisonCargo' });
        both(core => { core.setInputs(31, [turns]); steps(core, 40); core.setInputs(45, [later]); });
        alike('steps');
        // The record is taken off its tick, and the engine is to have it no more.
        both(core => { core.setInputs(31, []); core.rollbackTo(30); });
        alike('a record taken away');
        both(core => core.rewindTo(35));
        expect(rust.futureInputs()).toEqual([]);
        alike('going back for good');
        await Promise.all(both(core => core.fastForward(200)));
        alike('a fast forward');
        for (const tick of [140, 141]) {
            expect(rust.rollbackTo(tick)).withContext(`${tick}`).toBe(standard.rollbackTo(tick));
        }
        alike('back to the oldest state');
        both(core => steps(core, 3));
        alike('and on');
    });

    it('has the engine forget what is settled, of the oldest state there is, and not before', async () => {
        await fleet();
        const { asked, sound } = trapped(rust['calls'], () => false), forgotten = () => asked.filter(name => name === 'forget_unused').length;
        await Promise.all(both(core => core.fastForward(720)));
        rust.settled(600);
        expect(forgotten()).withContext('the ring goes back to before it').toBe(0);
        rust.settled(700);
        expect(forgotten()).toBe(1);
        rust.settled(710);
        expect(forgotten()).withContext('once in a while').toBe(1);
        sound();
        expect(rust.rollbackTo(rust.earliestTick)).toBeTrue();
        both(core => steps(core, 5));
        expect(rust.hashes()).toEqual(standard.hashes());
    });

    it('has the engine start over when its strings run out, and the display does not notice', async () => {
        await fleet();
        both(core => { steps(core, 20); core.frame(); });
        const { asked, sound } = trapped(rust['calls'], () => false);
        const out = spyOnProperty(rust['decoder'], 'stringsRunOut').and.returnValue(true);
        both(core => steps(core, 1));
        const [first, wanted] = both(core => core.frame()) as EntityFrame[];
        expect(asked).toContain('bridge_reset');
        out.and.returnValue(false);
        for (const frame of [first!, wanted!]) {
            expect(frame.added).toEqual([]);
            expect(frame.removed).toEqual([]);
        }
        const names = ({ changed }: EntityFrame) => changed.map(([uuid]) => uuid).sort();
        expect(names(first!)).toEqual(names(wanted!));
        sound();
    });

    it('tells events with the next frame, and none of before a fast forward or of its way', async () => {
        // (simulation_core.ts, frame: the host drops them.)
        const died = await escortDies();
        steps(rust, died);
        expect(heard.rust).toEqual([]);
        rust.frame();
        expect(heard.rust.length).toBeGreaterThan(0);
        expect(heard.rust).toEqual(heard.standard);
        heard.rust.length = 0;
        rust.rewindTo(died - 30);
        steps(rust, 30);
        await rust.fastForward(died + 100);
        rust.frame();
        steps(rust, 1);
        rust.frame();
        expect(heard.rust).toEqual([]);
    });

    it('is not to blame for what the page\'s listener throws, and plays on', async () => {
        const boom = new Error('of the page'), world = await emptyWorld(), told: Told[] = [], heard: string[] = [];
        rust.close();
        const options = coreOptions(told, 60, heard), { listener } = options, sound = { ...listener };
        const makeCore = await rustCoreFactory(engine, world), calls = callsOf(engine);
        const guard = new GuardedCore(options => rust = makeCore(options), options, () => new Set([ME]));
        const died = await escortDies();
        const threw: number[] = [];
        for (const member of ['died', 'checkpoint', 'event'] as const) {
            listener[member] = (...args: unknown[]) => { Reflect.apply(sound[member], listener, args); throw boom; };
        }
        while (guard.tick < died + 65) {
            try {
                guard.step();
            } catch (e) {
                expect(e).toBe(boom);
                threw.push(guard.tick);
            }
            guard.frame();
        }
        while (standard.tick < guard.tick) { standard.step(); }
        expect(threw).toContain(died);
        expect(threw).toContain(died + 1);
        expect(threw).toContain(Math.floor(guard.tick / 60) * 60);
        expect(guard.refusal).toBeUndefined();
        expect(callsOf(engine)).toBe(calls);
        expect(logged()).toBe('');
        expect(heard.length).toBeGreaterThan(0);
        expect(guard.hashes().hash).toBe(standard.hashes().hash);
    });

    it('is told as broken when this side calls it wrongly, not as something that the room did', async () => {
        await fleet();
        both(core => steps(core, 40));
        rust['ring'].at(-3)!.slot = 400;
        expect(rust.rollbackTo(38)).toBeFalse();
        expect(rust.refusal).toBe(BROKE_DOWN);
        expect(logged()).toContain('empty snapshot slot');
        expect(callsOf(engine)).withContext('the instance, which is not where this side thinks').toBeUndefined();
        // The ships are there all the same.
        expect(rust.stampedWith(new Set([ME])).sort()).toEqual(['escort', 'ship']);
        rust.close();
        rust = (await rustCoreFactory(engine, await emptyWorld()))(coreOptions([]));
        rust.setInputs(1, [record(1, ME, { kind: 'jettisonCargo' })]);
        rust['giveRecords'](1);
        rust['calls'].check(rust['calls'].exports.apply_as_ts());
        rust.setInputs(1, [record(1, ME, { kind: 'jettisonCargo' })]);
        rust.step();
        expect(rust.refusal).toBe(BROKE_DOWN);
        expect(logged()).toContain('records between a tick\'s inputs and its step');
    });

    it('has a name whole that begins with a byte order mark', async () => {
        const uuid = '\uFEFFship';
        const enters = record(3, ME, { kind: 'addEntity', uuid, entity: encode(world, await shipOf(world, ME, 100)) });
        for (const core of [rust, standard]) {
            await core.staging.records([enters]);
            core.setInputs(3, [enters]);
        }
        const frames = both(core => { steps(core, 20); return (core.frame() as EntityFrame).added.map(([uuid]) => uuid).sort(); });
        expect(frames[1]).toContain(uuid);
        expect(frames[0]).toEqual(frames[1]);
        expect(rust.stampedWith(new Set([ME]))).toEqual([uuid]);
        expect(answers(rust, [uuid])).toEqual(answers(standard, [uuid]));
        expect(rust.hashes()).toEqual(standard.hashes());
    });

    describe('that breaks down', () => {
        /** The answers are of `tick`, a few before the present, less who died since. */
        function expectBroken(asked: string[], before: number, dead: string[] = []) {
            expect(asked).withContext('asked of the broken wasm').toEqual([]);
            expect(rust.refusal).toBe(BROKE_DOWN);
            expect(logged()).toContain('unreachable');
            expect(rust.tick).toBeLessThanOrEqual(before);
            expect(rust.tick).toBeGreaterThan(before - 15);
            if (standard.tick !== rust.tick) {
                expect(standard.rewindTo(rust.tick)).toBeTrue();
            }
            const got = answers(rust, UUIDS), want = answers(standard, UUIDS);
            expect(got).toEqual({ ...want, entityCount: want.entityCount - dead.length,
                mine: want.mine.filter(uuid => !dead.includes(uuid)),
                ships: want.ships.map(row => dead.includes(row[0] as string) ? [row[0], undefined, undefined] : row) });
            expect(rust.hashes().hash).toBe('');
            expect(asked).toEqual([]);
        }

        it('between two answers: those of a few ticks before', async () => {
            await fleet();
            both(core => core.setInputs(44, [record(44, ME, { kind: 'setTarget', target: 'stranger' })]));
            const asked = breaksDown(rust, () => rust.tick === 42);
            both(core => steps(core, 42));
            rust.step();
            // (The last answers are of a tick before.)
            expect(rust.tick).toBeLessThan(42);
            expectBroken(asked, 42);
            expect(comingTicks()).toEqual([44]);
        });

        it('in a rollback: with the records that made it go back, and all after them', async () => {
            await fleet();
            both(core => { core.setInputs(38, [record(38, ME, { kind: 'jettisonCargo' })]); steps(core, 40); });
            both(core => core.setInputs(36, [record(36, ME, { kind: 'setTarget', target: 'stranger' })]));
            const asked = breaksDown(rust, () => rust.tick === 37);
            expect(rust.rollbackTo(35)).toBeFalse();
            expectBroken(asked, 40);
            expect(comingTicks()).toEqual([36]);
        });

        it('in a rollback: where it stood before, whatever it goes back to', async () => {
            await fleet();
            // (As many ticks as that were lost, by where the engine gave up.)
            const ages: Record<'playing' | 'before', number[]> = { playing: [], before: [] };
            let seed = 1;
            const draw = (least: number, most: number) => {
                seed = (seed * 48271) % 2147483647;
                return least + seed % (most - least + 1);
            };
            for (let i = 0; i < 300; i++) {
                if (i > 0) {
                    rust.close();
                    rust = (await rustCoreFactory(engine, world))(coreOptions([]));
                    standard.restoreGenesis();
                    await fleet();
                }
                const at = draw(3, 160), gone = draw(1, Math.min(at - 1, 58)), breaks = draw(0, gone - 1);
                const what = `at ${at}, back ${gone}, ${breaks} ticks played`;
                // (Some have gone back before, and some have joined at a later tick.)
                if (draw(0, 2) === 0) {
                    await rust.fastForward(at);
                    await standard.fastForward(at);
                } else {
                    both(core => steps(core, at));
                }
                if (draw(0, 2) === 0) {
                    const first = at - draw(1, gone);
                    both(core => expect(core.rollbackTo(first)).withContext(what).toBeTrue());
                }
                const how = draw(0, 2);
                if (how === 0) {
                    // (In the very first call: there the answers are taken.)
                    breaksDown(rust, () => rust['wayLeft'] !== undefined, ['answers', 'restore']);
                } else if (how === 1) {
                    breaksDown(rust, () => rust.tick === at - gone + breaks && rust['wayLeft'] !== undefined);
                } else {
                    const calls = rust['calls'], { step } = calls.exports, no = { step: () => {
                        if (rust.tick === at - gone + breaks) { throw new EngineSaysNo('made up'); }
                        return step();
                    } };
                    Object.defineProperty(calls, 'exports', { configurable: true,
                        value: new Proxy(calls.exports, { get: (all, name) => Reflect.get(name === 'step' ? no : all, name) }) });
                }
                expect(rust.rollbackTo(at - gone)).withContext(what).toBeFalse();
                expect(rust.refusal).withContext(what).toBeDefined();
                expect(rust['wayLeft']).withContext(what).toBeUndefined();
                ages[how === 0 ? 'before' : 'playing'].push(at - rust.tick);
                if (standard.tick !== rust.tick) {
                    expect(standard.rewindTo(rust.tick)).withContext(what).toBeTrue();
                }
                expect(answers(rust, UUIDS)).withContext(what).toEqual(answers(standard, UUIDS));
            }
            expect(new Set(ages.playing)).toEqual(new Set([0]));
            expect(Math.min(...ages.before)).toBe(0);
            expect(Math.max(...ages.before)).toBe(14);
        }, 120_000);

        it('in a rollback: a record of its own that it never played is still to come, one that was moved is not', async () => {
            await fleet();
            const moved = record(33, ME, { kind: 'setTarget', target: 'stranger' });
            const later = record(50, ME, { kind: 'setTarget', target: 'escort' });
            const unheard = record(36, ME, { kind: 'addEntity', uuid: 'late', entity: encode(world, await shipOf(world, ME, 500, 'ship')) });
            await rust.staging.records([unheard]);
            both(core => { core.setInputs(33, [moved]); core.setInputs(50, [later]); steps(core, 58); });
            both(core => {
                core.setInputs(33, []);
                core.setInputs(38, [{ ...moved, tick: 38 }]);
                core.setInputs(36, [unheard]);
            });
            breaksDown(rust, () => rust.tick === 34);
            expect(rust.rollbackTo(32)).toBeFalse();
            expect(rust.tick).toBe(58);
            expect([...rust.futureInputs()]).toEqual([[unheard]]);
        });

        it('after a rollback: of the way it is on, and nothing of the other is kept', async () => {
            await fleet();
            both(core => steps(core, 50));
            both(core => core.setInputs(21, [record(21, ME, { kind: 'jettisonCargo' })]));
            both(core => expect(core.rollbackTo(20)).toBeTrue());
            expect(rust['wayLeft']).toBeUndefined();
            expect(rust['answers'].length).toBeLessThanOrEqual(5);
            const asked = breaksDown(rust, () => rust.tick === 53);
            steps(rust, 10);
            both(core => steps(core, 3));
            expectBroken(asked, 53);
            expect(comingTicks()).toEqual([]);
        });

        it('after a deal: none from before it, also when it was played again', async () => {
            await fleet();
            const hired = record(33, ME, { kind: 'addEntity', uuid: 'hired', entity: encode(world, await shipOf(world, ME, 500, 'ship')) });
            for (const core of [standard, rust]) { await core.staging.records([hired]); }
            both(core => {
                core.setInputs(33, [hired]);
                steps(core, 29);
                core.frame();
                steps(core, 4);
            });
            expect(rust['answers'].at(-1)!.tick).toBe(29);
            both(core => core.frame());
            expect(rust['answers'].at(-1)!.tick).withContext('the tick whose frame had it').toBe(33);
            steps(rust, 5);
            expect(rust.rollbackTo(31)).toBeTrue();
            expect(rust['answers'].at(-1)!.tick).withContext('after the rollback').toBe(38);
            const asked = breaksDown(rust, () => rust.tick === 41);
            steps(rust, 10);
            both(core => steps(core, 5));
            expectBroken(asked, 38);
        });

        it('after a deal whose answers it breaks down in: those before are still there', async () => {
            await fleet();
            both(core => { steps(core, 31); core.frame(); });
            rust['booked'] = 31;
            rust['keepBooked']();
            steps(rust, 2);
            rust['booked'] = 33;
            breaksDown(rust, () => true, ['answers']);
            rust['keepBooked']();
            expect(rust.refusal).toBe(BROKE_DOWN);
            expect(rust.tick).toBe(31);
        });

        it('at the end of a rollback, as it is asked for the deal in it: where it stood before', async () => {
            await fleet();
            const moved = record(33, ME, { kind: 'jettisonCargo' });
            both(core => steps(core, 40));
            rust.setInputs(33, [moved]);
            rust['booked'] = 40;
            // (Once it is back, and not before it goes.)
            breaksDown(rust, () => rust.tick === 40 && rust['given'].get(33)?.[0] === moved, ['answers']);
            expect(rust.rollbackTo(32)).toBeFalse();
            expect(rust.refusal).toBe(BROKE_DOWN);
            expect(rust.tick).toBe(40);
            expect(rust['wayLeft']).toBeUndefined();
            expect(answers(rust, UUIDS)).toEqual(answers(standard, UUIDS));
            expect([...rust.futureInputs()]).toEqual([[moved]]);
        });

        it('after a deed of this peer\'s pilot or its escort, and not after another\'s', async () => {
            await fleet();
            both(core => { steps(core, 20); core.frame(); });
            const frame = (uuid: string, name: string, gone = false) => ({ added: [], removed: [],
                changed: [[uuid, { changed: gone ? [] : [[name, null]], removed: gone ? [name] : [] }]] }) as unknown as EntityFrame;
            const books = (uuid: string, name: string, gone = false) => rust['books'](frame(uuid, name, gone));
            for (const name of ['Missions', 'ControlBitsComponent', 'ActiveRanksComponent', 'SystemLegalRecords', 'CombatRating', 'StoredShips',
                'CronStates', 'GameDate', 'DominatedStellars', 'PlayerNames', 'ShipPaint', 'PendingAutoAbortShips', 'PendingMissionNotices',
                'PendingStellarSetStrings', 'ReinforcementCalls']) {
                expect(rust['room'].componentNames).toContain(name);
                expect([books('ship', name), books('ship', name, true), books('escort', name), books('stranger', name)])
                    .withContext(name).toEqual([true, true, false, false]);
            }
            expect(['ship', 'escort', 'stranger'].map(uuid => books(uuid, 'OutfitsStateComponent'))).toEqual([true, true, false]);
            for (const name of ['Credits', 'Cargo', 'Ship', 'PlayerEscort', 'Boarding']) {
                expect(rust['room'].componentNames).toContain(name);
                expect([books('stranger', name), books('stranger', name, true)]).withContext(name).toEqual([true, true]);
            }
            for (const name of ['MovementState', 'Shield', 'Fuel', 'WeaponsStateComponent']) {
                expect(books('ship', name)).withContext(name).toBeFalse();
            }
        });

        it('after many deals: some for every tick it may go back to, and never more than two in 15 ticks', async () => {
            await fleet();
            for (let i = 0; i < 300; i++) {
                rust.step();
                rust['booked'] = rust.tick;
                rust['keepBooked']();
                const ticks = rust['answers'].map(({ tick }) => tick);
                expect(ticks.length).toBeLessThanOrEqual(2 * Math.ceil(60 / 15) + 2);
                for (let back = rust.earliestTick; back <= rust.tick; back++) {
                    expect(back - ticks.findLast(tick => tick <= back)!).toBeLessThan(15);
                }
            }
        });

        it('after it went back: those of the way it is on', async () => {
            await fleet();
            both(core => { steps(core, 50); core.rewindTo(20); });
            both(core => core.setInputs(21, [record(21, ME, { kind: 'jettisonCargo' })]));
            const asked = breaksDown(rust, () => rust.tick === 24);
            steps(rust, 10);
            both(core => steps(core, 4));
            expectBroken(asked, 24);
        });

        it('in a fast forward', async () => {
            await fleet();
            both(core => core.setInputs(190, [record(190, ME, { kind: 'jettisonCargo' })]));
            const asked = breaksDown(rust, () => rust.tick === 170);
            await rust.fastForward(200, 10);
            await standard.fastForward(170);
            expectBroken(asked, 170);
            expect(comingTicks()).toEqual([190]);
        });

        it('leaves out who died since', async () => {
            const died = await escortDies();
            // (After its death, and before the next answers.)
            const asked = breaksDown(rust, () => rust.tick === died);
            steps(rust, died + 1);
            expect(told.rust.filter(([what]) => what === 'died')).toEqual([['died', 'escort']]);
            expect(rust.tick).withContext('else this shows nothing').toBeLessThan(died);
            expectBroken(asked, died, ['escort']);
        });

        it('has who died on a way that was left, or in the room before', async () => {
            const entered = new Map<number, InputRecord[]>(), { setInputs } = rust;
            rust.setInputs = (tick, records) => { entered.set(tick, records); setInputs.call(rust, tick, records); };
            const died = await escortDies();
            rust.setInputs = setInputs;
            // The other way it is taken out before, and comes back whole and far off.
            const other: InputRecord[] = [record(died - 20, ME, { kind: 'removeEntity', uuid: 'escort' }),
                record(died - 18, ME, { kind: 'addEntity', uuid: 'escort', entity: encode(world, await shipOf(world, ME, 900, 'ship')) })];
            const otherwise = (core: SimulationCore) => other.forEach(entry => core.setInputs(entry.tick, [entry]));
            steps(rust, died);
            expect(told.rust.filter(([what]) => what === 'died')).toEqual([['died', 'escort']]);
            both(otherwise);
            expect(rust.rollbackTo(died - 21)).toBeTrue();
            expect(standard.rollbackTo(died - 21)).toBeTrue();
            breaksDown(rust, () => rust.tick === died);
            steps(rust, 1);
            expect(rust.tick).withContext('else this shows nothing').toBeLessThan(died);
            expect(rust.stampedWith(new Set([ME])).sort()).toEqual(['escort', 'ship']);
            expectBroken([], died);

            // The same in a room that is played anew.
            rust.close();
            rust = (await rustCoreFactory(engine, world))(coreOptions([]));
            const played = [...entered];
            const again = () => played.forEach(([tick, records]) => rust.setInputs(tick, records));
            again();
            steps(rust, died);
            expect(rust.stampsOf('escort')).toBeUndefined();
            rust.restoreGenesis();
            again();
            otherwise(rust);
            breaksDown(rust, () => rust.tick === died);
            steps(rust, died + 1);
            expect(rust.tick).withContext('else this shows nothing').toBeLessThan(died);
            expect(rust.stampedWith(new Set([ME])).sort()).toEqual(['escort', 'ship']);
        });

        it('is another instance for the next session', async () => {
            await fleet();
            breaksDown(rust, () => rust.tick === 20);
            steps(rust, 30);
            const broken = rust['calls'];
            expect(rust.refusal).toBe(BROKE_DOWN);
            rust.close();
            rust = (await rustCoreFactory(engine, world))(coreOptions([]));
            expect(rust['calls']).not.toBe(broken);
            await fleet();
            both(core => steps(core, 60));
            expect(rust.refusal).toBeUndefined();
            expect(rust.hashes()).toEqual(standard.hashes());
        });
    });

    it('is kept from session to session, and plays one at a time', async () => {
        await fleet();
        both(core => steps(core, 40));
        const first = rust, refused = [EngineRefusal, 'The Rust engine is playing another system'] as const;
        await expectAsync(rustCoreFactory(engine, world)).toBeRejectedWithError(...refused);
        // (Nothing of that one was put into it.)
        both(core => steps(core, 1));
        expect(first.hashes()).toEqual(standard.hashes());
        first.close();
        // Of two that were asked for before either was made the latter is in there.
        const early = await rustCoreFactory(engine, world), late = await rustCoreFactory(engine, world);
        expect(() => early(coreOptions([]))).toThrowError(...refused);
        const second = late(coreOptions([]));
        expect(() => early(coreOptions([]))).toThrowError(...refused);
        expect(second['calls']).toBe(first['calls']);
        first.step();
        expect(first.tick).toBeLessThanOrEqual(41);
        rust = second;
        const again = new TypeScriptCore(await emptyWorld(), await getSyntheticGameData(), coreOptions([]));
        standard = again;
        await fleet();
        both(core => steps(core, 60));
        expect(second.hashes()).toEqual(again.hashes());
        first.close();
        second.step();
        expect(second.refusal).toBeUndefined();
    });

    it('is not to be had with more states than it has slots, or with shots as entities', async () => {
        rust.close();
        const make = await rustCoreFactory(engine, world);
        expect(() => make(coreOptions([], 512))).toThrowError(EngineRefusal);
        const other = await rustCoreFactory(engine, world);
        // (That one got no core, and stands in nobody's way.)
        expect(() => other({ ...coreOptions([]), packProjectiles: false })).toThrowError(EngineRefusal);
        expect(() => other(coreOptions([]))).toThrowError(/one session alone/);
    });
});

/** Its session goes on on the standard engine: with whoever was there, once each. */
describe('a player whose Rust engine breaks down in a room', () => {
    const PEERS = ['a', 'b'];
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;
    let archive: RoomArchive;
    let desyncs: number[];

    beforeEach(() => {
        comms = new Map(['server', ...PEERS].map(id => [id, new MockCommunicator(id)]));
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        desyncs = [];
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, onDesync: ({ tick }) => desyncs.push(tick) });
        archive = new RoomArchive(relay, async () =>
            await makeSystem(SYSTEM, await getSyntheticGameData(), 'node', { npcs: false }),
        { autoUpdate: false });
        spyOn(console, 'error');
    });
    afterEach(() => {
        archive.close();
        relay.close();
    });

    async function play(breaks: (host: SimulationBridgeHost, core: RustCore) => () => boolean,
        during?: (host: SimulationBridgeHost) => void) {
        const gameData = await getSyntheticGameData(), engine = await engineForSpec(gameData);
        const worldOfA = await emptyWorld('a'), worldOfB = await emptyWorld('b');
        worldOfA.resources.set(CommunicatorResource, comms.get('a')!);
        worldOfB.resources.set(CommunicatorResource, comms.get('b')!);
        const makeCore = await rustCoreFactory(engine, worldOfA);
        let core: RustCore;
        const a = new SimulationBridgeHost(worldOfA, gameData, { resyncCooldownMs: 0,
            makeCore: options => core = makeCore(options) });
        const b = new SimulationBridgeHost(worldOfB, gameData);
        const step = async (ticks: number) => {
            for (let i = 0; i < ticks; i++) {
                a.step();
                b.step();
                relay.advanceTicks(1);
                await new Promise(resolve => setImmediate(resolve));
            }
        };
        const add = async (host: SimulationBridgeHost, uuid: string, ship: Entity) =>
            host.addEntity(uuid, encode(worldOfA, ship));
        await add(b, 'ship b', await shipOf(worldOfB, 'b', -300));
        await add(a, 'ship a', await shipOf(worldOfA, 'a', 100));
        await add(a, 'stays', await shipOf(worldOfA, 'a', 200, 'ship a'));
        await add(a, 'leaves', await shipOf(worldOfA, 'a', 250, 'ship a'));
        await add(a, 'dies', await shipOf(worldOfA, 'a', -240, 'ship a', ship => {
            dying(ship);
            ship.components.get(MovementStateComponent)!.position = new Position(-240, 10);
        }));
        await step(5);
        b.controlEvents([{ action: 'firePrimary', state: 'start' }]);
        const died: string[] = [];
        const noted = core!['options'].listener, note = noted.died.bind(noted);
        noted.died = uuids => { died.push(...uuids); note(uuids); };
        for (let i = 0; i < 600 && !died.includes('dies'); i++) {
            await step(1);
        }
        expect(died).toEqual(['dies']);
        a.removeEntity('leaves');
        const asked = breaksDown(core!, breaks(a, core!));
        await step(1);
        during?.(a);
        // (Until it has noticed, and has come back to the room.)
        for (let i = 0; i < 200 && (a.status().coreRefusal === undefined || i < 60); i++) {
            await step(1);
        }
        expect(a.status().coreRefusal).toBe(BROKE_DOWN);
        await step(200);
        const tick = (world: World) => world.resources.get(TimeResource)!.frame;
        while (tick(worldOfA) !== tick(worldOfB)) {
            (tick(worldOfA) < tick(worldOfB) ? a : b).step();
        }
        await archive.update();
        expect(asked).toEqual([]);
        expect(desyncs).toEqual([]);
        for (const [who, world] of [['a', worldOfA], ['b', worldOfB], ['the room', archive.archiveWorld!]] as const) {
            const there = (id: string) => world.entities.has(id);
            expect(['ship a', 'ship b', 'stays', 'leaves', 'dies'].filter(there))
                .withContext(who).toEqual(['ship a', 'ship b', 'stays']);
            expect([...world.entities.values()].filter(({ components }) =>
                components.has(ShipComponent)).length)
                .withContext(`ships of ${who}`).toBe(3);
        }
        expect(hashSimulationState(worldOfA).hash).toBe(hashSimulationState(worldOfB).hash);
        return a;
    }

    it('between two answers', async () => {
        await play((_, core) => {
            const { tick } = core;
            return () => core.tick >= tick + 2;
        });
    });

    it('in a rollback', async () => {
        let back = false;
        await play((host, core) => {
            const rollbackTo = core.rollbackTo.bind(core);
            core.rollbackTo = tick => {
                back = core.tick > tick;
                try {
                    return rollbackTo(tick);
                } finally {
                    back = false;
                }
            };
            // (Another player's key, some ticks late.)
            const { tick } = core;
            setTimeout(() => comms.get('a')!.messages.next({ source: 'server', message: wrapRollbackMessage({
                kind: 'inputs', record: { peerId: 'b', tick, inputs: [] } }) }));
            return () => back;
        });
    });

    it('in the fast forward of a resync', async () => {
        let resynced: Promise<boolean> | undefined, forward = 0;
        await play((_, core) => {
            const fastForward = core.fastForward.bind(core);
            core.fastForward = async (...args) => {
                forward++;
                await fastForward(...args);
                forward--;
            };
            // (After some ticks of it.)
            return () => forward > 0 && core.tick > 40;
        }, host => { resynced ??= host.resync(true); });
        expect(await resynced).toBeTrue();
    });
});
