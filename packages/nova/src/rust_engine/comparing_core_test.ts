import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { fromJsonSafe, type WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import type { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { canonical } from '../communication/core_comparison.js';
import type { CoreOptions, SimulationCore } from '../communication/simulation_core.js';
import type { InputRecord, SimulationInput } from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { FinishJumpEvent, JUMP_DISTANCE } from '../nova_plugin/travel/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { engineForSpec } from './built_engine_for_specs.js';
import { comparingCoreFactory, CoreDifference, DifferenceReport, HistoryEntry, PART_ENTRIES, PART_TICKS } from './comparing_core.js';
import { RustCore, type RustEngine } from './rust_core.js';

const SYSTEM = SYNTHETIC.systems.thessaly;

describe('both engines at once', () => {
    let engine: RustEngine;
    /** TypeScript's, beside the player's own. */
    let beside: World;
    let core: SimulationCore;
    let differences: CoreDifference[];
    let checkpoints: [number, string][];
    let ship: Awaited<ReturnType<typeof makeOne>>;

    beforeAll(async () => {
        engine = await engineForSpec(await getSyntheticGameData());
    }, 120_000);

    async function emptyWorld(peerId = 'me') {
        const world = await makeSystem(SYSTEM, await getSyntheticGameData(), 'worker', { npcs: false });
        world.resources.set(CommunicatorResource, new MockCommunicator(peerId));
        return world;
    }

    async function makeOne(world: World, hull: string) {
        const made = makeShip(await (await getSyntheticGameData()).data.Ship.get(hull));
        made.components.set(ControlledByComponent, { peerId: 'me' });
        made.components.set(MultiplayerData, { owner: 'me' });
        made.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(100, 50), rotation: new Angle(1),
            turnBack: false, turning: 0, velocity: new Vector(0, 0),
        });
        await completeEntity(world, made);
        return structuredClone(world.resources.get(SerializerResource)!.encode(made));
    }

    const record = (tick: number, ...inputs: SimulationInput[]): InputRecord =>
        ({ tick, peerId: 'me', seq: tick, inputs });
    const control = (tick: number, action: 'accelerate' | 'firePrimary' | 'turnLeft') =>
        record(tick, { kind: 'control', events: [{ action, state: 'start' }] });
    const steps = (count: number) => { for (let i = 0; i < count; i++) { core.step(); } };
    const options = () => ({
        capacity: 100, packProjectiles: true,
        listener: {
            wantsEvents: () => true, event: () => { }, died: () => { },
            checkpoint: (tick: number, hash: string) => { checkpoints.push([tick, hash]); },
        },
    });
    /** A rule that one of the engines has and the other has not. */
    const turnABit = () => {
        const movement = beside.entities.get('ship')!.components.get(MovementStateComponent)!;
        movement.position = movement.position.add(new Vector(1e-9, 0)) as Position;
    };

    beforeEach(async () => {
        differences = [];
        checkpoints = [];
        const world = await emptyWorld();
        beside = await emptyWorld();
        core = (await comparingCoreFactory(engine, world, () => Promise.resolve(beside),
            difference => differences.push(difference)))(options());
        ship = await makeOne(world, SYNTHETIC.ships.skiff);
        const arrival = record(3, { kind: 'addEntity', uuid: 'ship', entity: ship });
        await core.staging.records([arrival]);
        core.setInputs(3, [arrival]);
        core.setInputs(10, [control(10, 'accelerate')]);
        spyOn(console, 'error');
    });
    afterEach(() => core.close());

    const report = () => JSON.parse(differences[0]!.report) as DifferenceReport;
    const history = () => fromJsonSafe(report().history) as HistoryEntry[];
    function expectStopped(tick: number, at = tick) {
        expect(core.refusal).toBe('The Rust engine did not play this as the standard engine does');
        expect(differences.length).toBe(1);
        const { hash, now, ...told } = report();
        expect(told).toEqual(jasmine.objectContaining({ format: 1, systemId: SYSTEM, dataId: engine.dataId, capacity: 100, tick }));
        expect(hash.rust).toMatch(/^[0-9a-f]{8}$/);
        expect(hash.typescript).toMatch(/^[0-9a-f]{8}$/);
        expect(hash.rust).not.toBe(hash.typescript);
        expect(now.rust.tick).toBe(at);
        expect(now.typescript.tick).toBe(at);
        expect(now.differs).toContain('ship');
        // It plays no further, and the room's own engine answers.
        steps(5);
        expect(core.tick).toBe(at);
        expect(differences.length).toBe(1);
        expect(core.hashes()).toEqual(now.typescript);
    }

    it('go on together, back and forth, and tell what Rust tells', async () => {
        steps(70);
        const late = control(30, 'firePrimary');
        core.setInputs(30, [late]);
        expect(core.rollbackTo(29)).toBeTrue();
        steps(20);
        await core.fastForward(150, 9);
        expect(core.rewindTo(140)).toBeTrue();
        steps(45);
        expect(core.refusal).toBeUndefined();
        const alone = new TypeScriptCore(await emptyWorld(), await getSyntheticGameData(), options());
        for (const [tick, ...list] of [[3, record(3, { kind: 'addEntity', uuid: 'ship', entity: ship })],
            [10, control(10, 'accelerate')], [30, late]] as [number, InputRecord][]) {
            await alone.staging.records(list);
            alone.setInputs(tick, list);
        }
        checkpoints = [];
        for (let i = 0; i < 185; i++) { alone.step(); }
        expect(core.hashes()).toEqual(alone.hashes());
        expect(core.displayed()).toEqual([]);
        expect(core.frame().added.map(([uuid]) => uuid)).toContain('ship');
        expect(differences).toEqual([]);
    });

    it('stop at the checkpoint after a difference, with all that is needed to play it again', () => {
        steps(40);
        turnABit();
        const late = control(35, 'turnLeft');
        steps(19);
        expect(core.refusal).toBeUndefined();
        core.setInputs(62, [late]);
        steps(1);
        expectStopped(60);
        expect(differences[0]!.fileName).toMatch(/^rust_differs_nova_128_60\.json$/);
        expect(history()).toEqual([
            ['records', 3, [record(3, { kind: 'addEntity', uuid: 'ship', entity: jasmine.anything() as never })]],
            ['records', 10, [control(10, 'accelerate')]], ['step', 59], ['records', 62, [late]], ['step', 1]]);
        expect(checkpoints.map(([tick]) => tick)).toEqual([60]);
    });

    it('stop at a checkpoint that a rollback plays again', () => {
        steps(65);
        core.setInputs(50, [control(50, 'turnLeft')]);
        const rollbackTo = TypeScriptCore.prototype.rollbackTo;
        spyOn(TypeScriptCore.prototype, 'rollbackTo').and.callFake(function (this: TypeScriptCore, tick) {
            // (It forgets the late record.)
            this.setInputs(50, []);
            return rollbackTo.call(this, tick);
        });
        expect(core.rollbackTo(49)).toBeFalse();
        expectStopped(60, 65);
        expect(history().slice(-2)).toEqual([['records', 50, [control(50, 'turnLeft')]], ['rollbackTo', 49]]);
    });

    it('stop where a fast forward ends', async () => {
        steps(20);
        turnABit();
        await core.fastForward(47);
        expectStopped(47);
        expect(history().at(-1)).toEqual(['fastForward', 47]);
    });

    it('are left in the middle of a fast forward: it ends, and nothing more is compared', async () => {
        steps(20);
        turnABit();
        const forward = core.fastForward(5000, 9);
        core.close();
        await forward;
        expect(core.tick).toBeLessThan(40);
        steps(50);
        expect(core.refusal).toBeUndefined();
        expect(differences).toEqual([]);
    });

    it('begin anew with the room, whose baseline goes into the report', async () => {
        // (The server's: it is nobody's own ship there.)
        const other = new TypeScriptCore(await emptyWorld('server'), await getSyntheticGameData(), options());
        const arrival = record(3, { kind: 'addEntity', uuid: 'ship', entity: ship });
        await other.staging.records([arrival]);
        other.setInputs(3, [arrival]);
        for (let i = 0; i < 60; i++) { other.step(); }
        const baseline = structuredClone(other.checkpoints().at(-1)!.encode());
        steps(5);
        await core.staging.baseline(baseline);
        core.restoreBaseline(baseline);
        expect(core.tick).toBe(60);
        steps(3);
        turnABit();
        steps(60);
        expectStopped(120);
        expect(canonical(report().baseline)).toBe(canonical(baseline));
        expect(history()).toEqual([['step', 60]]);
    });

    describe('stop at once', () => {
        const stopped = () => {
            expect(core.refusal).toBe('The Rust engine did not play this as the standard engine does');
            expect(differences.length).toBe(1);
        };

        it('where a room begins otherwise', async () => {
            steps(5);
            const { restoreGenesis } = TypeScriptCore.prototype;
            spyOn(TypeScriptCore.prototype, 'restoreGenesis').and.callFake(function (this: TypeScriptCore) {
                restoreGenesis.call(this);
                beside.resources.get(TimeResource)!.time += 1;
            });
            core.restoreGenesis();
            stopped();
            expect(report().tick).toBe(0);
        });

        for (const which of ['rollbackTo', 'rewindTo'] as const) {
            it(`where one alone goes back: ${which}`, () => {
                steps(20);
                const go = RustCore.prototype[which];
                spyOn(RustCore.prototype, which).and.callFake(function (this: RustCore, tick) {
                    go.call(this, tick);
                    return false;
                });
                expect(core[which](15)).toBeFalse();
                stopped();
                expect(history().at(-1)).toEqual([which, 15]);
            });
        }

        it('where the standard engine throws, and say that it was that one', async () => {
            for (const member of ['step', 'setInputs', 'settled', 'rollbackTo', 'fastForward', 'restoreGenesis'] as const) {
                const world = await emptyWorld(), other = await emptyWorld();
                core.close();
                core = (await comparingCoreFactory(engine, world, () => Promise.resolve(other),
                    difference => differences.push(difference)))(options());
                steps(20);
                const broken = spyOn(TypeScriptCore.prototype, member).and.throwError(`${member} throws`);
                const act = { step: () => core.step(), setInputs: () => core.setInputs(30, []), settled: () => core.settled(10),
                    rollbackTo: () => core.rollbackTo(15), fastForward: () => core.fastForward(40), restoreGenesis: () => core.restoreGenesis() };
                await act[member]();
                expect(broken).withContext(member).toHaveBeenCalled();
                broken.and.callThrough();
                expect(core.refusal).withContext(member).toBe('The standard engine, which plays beside the Rust engine here, broke down');
                // Rust's answers go on, and it plays no more.
                const { tick } = core;
                steps(3);
                expect(core.tick).withContext(member).toBe(tick);
                expect(core.hashes().tick).withContext(member).toBe(tick);
            }
            expect(differences).toEqual([]);
        });

        it('where one goes back further than the other', () => {
            steps(20);
            spyOnProperty(RustCore.prototype, 'earliestTick').and.returnValue(1);
            steps(1);
            stopped();
        });

        it('where they are at different ticks, though their states are alike', () => {
            steps(20);
            spyOnProperty(TypeScriptCore.prototype, 'tick').and.returnValue(22);
            steps(1);
            stopped();
        });
    });

    interface Row { from: number, baseline?: WireWorldSnapshot, history: HistoryEntry[] }
    const rows = () => core['parts' as never] as unknown as Row[];
    /** Each is played again from its beginning alone, and comes to the same. */
    async function expectReplayed(parts: Row[]) {
        const end = core.hashes(), { tick } = core;
        const replays = parts.map(({ baseline, history }) => ({ baseline, history: [...history] }));
        core.close();
        for (const [i, { baseline, history }] of replays.entries()) {
            const other = await emptyWorld();
            core = (await comparingCoreFactory(engine, await emptyWorld(), () => Promise.resolve(other),
                difference => differences.push(difference)))(options());
            if (baseline) {
                await core.staging.baseline(baseline);
                core.restoreBaseline(baseline);
            }
            await core.staging.records(history.flatMap(([what, , list]) => what === 'records' ? list : []));
            for (const [what, n, list] of history) {
                if (what === 'records') { core.setInputs(n, list); }
                else if (what === 'step') { steps(n); }
                else if (what === 'rollbackTo' || what === 'rewindTo') {
                    expect(core[what](n)).withContext(`part ${i}: ${what} ${n}`).toBeTrue();
                }
                else { await core[what](n); }
            }
            expect(core.refusal).withContext(`part ${i}`).toBeUndefined();
            expect(core.tick).withContext(`part ${i}`).toBe(tick);
            expect(core.hashes()).withContext(`part ${i}`).toEqual(end);
            core.close();
        }
        expect(differences).toEqual([]);
    }
    const turn = (at: number, state: 'start' | false) =>
        record(at, { kind: 'control', events: [{ action: 'turnLeft', state }] });

    it('keep the last parts of a long history, from a state that both came to', async () => {
        let most = 0, begun = rows()[0]!, rewound = false;
        for (let i = 0; i < 3 * PART_TICKS + 700; i++) {
            const tick = core.tick + 1;
            if (i % 7 === 0) {
                // (Now and then late, and one that is not here yet.)
                const at = i % 70 === 0 && i > 0 ? tick - 40 : tick + (i % 21 === 0 ? 3 : 0);
                core.setInputs(at, [turn(at, i % 2 ? 'start' : false)]);
                if (at < tick) {
                    expect(core.rollbackTo(at - 1)).toBeTrue();
                }
            }
            core.step();
            core.settled(core.tick - 60);
            const last = rows().at(-1)!;
            if (last !== begun) {
                // As far back as anything can go, just when a part has begun.
                begun = last;
                rewound = false;
                core.setInputs(core.earliestTick + 1, [turn(core.earliestTick + 1, 'start')]);
                expect(core.rollbackTo(core.earliestTick)).toBeTrue();
            } else if (!rewound && core.tick === last.from + PART_TICKS - 5) {
                // Just before one begins, a record is taken away by going back for good, and nothing comes in its place.
                rewound = true;
                const gone = core.tick - 10;
                core.setInputs(gone, [turn(gone, 'start'), record(gone, { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] })]);
                expect(core.rollbackTo(gone - 1)).toBeTrue();
                expect(core.rewindTo(gone - 5)).toBeTrue();
            }
            most = Math.max(most, rows()[0]!.history.length);
        }
        expect(core.refusal).toBeUndefined();
        const parts = rows();
        expect(parts.length).toBe(2);
        expect(parts[0]!.from).toBeGreaterThan(core.tick - 2 * PART_TICKS - 200);
        expect(most).withContext('entries').toBeLessThan(2 * PART_TICKS);
        // (What Rust forgot may be what makes it differ.)
        expect(parts[0]!.history.filter(([what]) => what === 'settled').length).toBeGreaterThan(0);
        await expectReplayed(parts);
    }, 120_000);

    it('report from the older of two parts, which has the way that was played', () => {
        steps(PART_TICKS + 300);
        const [first, second] = rows();
        expect(first!.from).toBe(0);
        expect(second!.from).toBeGreaterThan(0);
        core.setInputs(core.tick - 5, [turn(core.tick - 5, 'start')]);
        core.rollbackTo(core.tick - 6);
        turnABit();
        steps(60);
        expect(differences.length).toBe(1);
        expect(report().baseline).toBeUndefined();
        expect(report().shortened).toBeUndefined();
        expect(history()).toEqual(first!.history);
    }, 60_000);

    for (const [where, before] of [['before any checkpoint', 20], ['later', 200]] as const) {
        it(`do not grow while a room goes back again and again: ${where}`, async () => {
            steps(before);
            let most = 0;
            for (let i = 0; i < 2.5 * PART_ENTRIES / 2; i++) {
                // (As rewinds do, without the time that they take.)
                core.setInputs(before + 1, [turn(before + 1, i % 2 ? 'start' : false)]);
                core.setInputs(before + 2, []);
                if (i % 2000 === 0) {
                    steps(3);
                    expect(core.rewindTo(before)).toBeTrue();
                }
                most = Math.max(most, rows().reduce((sum, { history }) => sum + history.length, 0));
            }
            steps(10);
            expect(rows().length).toBe(2);
            expect(most).toBeLessThan(3 * PART_ENTRIES + 10_000);
            expect(rows()[0]!.history.length).toBeLessThan(2 * PART_ENTRIES + 5_000);
            const parts = rows();
            // (A difference, and then the same without it.)
            (core as unknown as { foundOtherwise(how: string): void }).foundOtherwise('a spec says so');
            expect(report().shortened).toMatch(/^So much was played without getting on that the way to tick \d+ is left out/);
            differences = [];
            await expectReplayed(parts);
        }, 120_000);
    }

    describe('play on from a baseline of a tick', () => {
        /** Alone, from the beginning. */
        async function alone(records: InputRecord[], died: (uuids: string[]) => void,
            event: CoreOptions['listener']['event']) {
            const other = new TypeScriptCore(await emptyWorld('server'), await getSyntheticGameData(), { ...options(),
                listener: { ...options().listener, died, event } });
            await other.staging.records(records);
            for (const entry of records) {
                other.setInputs(entry.tick, [...other.getInputs(entry.tick) ?? [], entry]);
            }
            return other;
        }
        /** The ship with these in place of its own, there. */
        const changed = (values: Record<string, unknown>, [x, y]: [number, number]) => ({ ...ship,
            components: ship.components.map(([name, value]) => [name, name === 'MovementState'
                ? { ...value as object, position: { x, y } } : values[name] ?? value] as typeof ship.components[number]) });
        const moved = (records: InputRecord[], by: number) => records.map(entry => ({ ...entry, tick: entry.tick + by }));
        /** Both go on from its checkpoint at `at`, and come to where it comes to. */
        async function expectPlayedOn(records: InputRecord[], at: number) {
            const other = await alone(records, () => { }, () => { });
            while (other.tick < at) { other.step(); }
            const pinned = other.checkpoints().at(-1)!;
            expect(pinned.tick).toBe(at);
            const baseline = pinned.encode();
            await core.staging.baseline(baseline);
            core.restoreBaseline(baseline);
            expect(records.every(({ tick }) => tick <= at)).toBeTrue();
            expect(core.refusal).toBeUndefined();
            expect(core.hashes()).toEqual(other.hashes());
            for (let i = 0; i < 130; i++) {
                other.step();
                core.step();
            }
            expect(core.refusal).toBeUndefined();
            expect(core.hashes()).toEqual(other.hashes());
            return baseline;
        }

        /** `records` put off so that the first tick at which it happens is a checkpoint, and that tick. */
        async function atCheckpoint(records: InputRecord[], happens: { dies?: string, event?: string }) {
            const tickOf = async (records: InputRecord[]) => {
                let now = false;
                const other = await alone(records, uuids => { now ||= uuids.includes(happens.dies ?? ''); },
                    event => { now ||= event.name === happens.event; });
                for (let i = 0; i < 2000 && !now; i++) { other.step(); }
                expect(now).withContext('it happens').toBeTrue();
                return other.tick;
            };
            let put = records, at = await tickOf(put);
            // (Which way a shot strays goes by the tick, so it does not all just come later.)
            for (let i = 0; i < 40 && at % 60 !== 0; i++) {
                put = moved(put, 60 - at % 60);
                at = await tickOf(put);
            }
            expect(at % 60).toBe(0);
            return { at, records: put };
        }

        it('on which a ship dies', async () => {
            // (Nobody flies it: it is gone as it dies.)
            const drone = changed({ Armor: { current: 0.1, max: 1, min: 0, recharge: 0 }, Shield: { current: 0, max: 1, min: 0, recharge: 0 },
                MultiplayerData: { owner: 'other' } }, [160, 10]);
            drone.components = [...drone.components.filter(([name]) => name !== 'ControlledBy'), ['DeathAIComponent', null]];
            const { at, records } = await atCheckpoint([
                record(3, { kind: 'addEntity', uuid: 'ship', entity: ship }),
                { ...record(3), peerId: 'other', inputs: [{ kind: 'addEntity', uuid: 'fragile', entity: drone }] },
                record(4, { kind: 'setTarget', target: 'fragile' }),
                record(5, { kind: 'control', events: [{ action: 'firePrimary', state: 'start' }] }),
            ], { dies: 'fragile' });
            const baseline = await expectPlayedOn(records, at);
            expect(baseline.entities.some(({ uuid }) => uuid === 'ship')).toBeTrue();
        });

        it('on which a ship jumps', async () => {
            const { at, records } = await atCheckpoint([
                record(3, { kind: 'addEntity', uuid: 'ship', entity: ship }, { kind: 'addEntity', uuid: 'leaver', entity: changed({}, [0, -2 * JUMP_DISTANCE]) }),
                record(8, { kind: 'removeEntity', uuid: 'ship' }),
                record(10, { kind: 'setJumpRoute', route: [SYNTHETIC.systems.kestrel] },
                    { kind: 'control', events: [{ action: 'hyperjump', state: 'start' }] }),
            ], { event: FinishJumpEvent.name });
            const baseline = await expectPlayedOn(records, at);
            expect(baseline.entities.some(({ uuid }) => uuid === 'leaver')).toBeFalse();
        });
    });

    it('stage in both worlds: neither makes an entry of a weapon that nobody staged', async () => {
        const warn = spyOn(console, 'warn');
        const world = await emptyWorld(), carrier = await makeOne(world, SYNTHETIC.ships.warden);
        const arrival = record(20, { kind: 'addEntity', uuid: 'carrier', entity: carrier });
        await core.staging.records([arrival]);
        core.setInputs(20, [arrival]);
        warn.calls.reset();
        steps(30);
        expect(warn.calls.allArgs().map(String).filter(text => text.includes('never staged'))).toEqual([]);
        const npcs = await core.staging.npcs([SYNTHETIC.ships.corsair], false, () => 'me');
        core.setInputs(35, [record(35, { kind: 'addEntity', uuid: 'npc', entity: npcs[0]! })]);
        core.rollbackTo(34);
        steps(90);
        expect(warn.calls.allArgs().map(String).filter(text => text.includes('never staged'))).toEqual([]);
        expect(core.refusal).toBeUndefined();
    });
});
