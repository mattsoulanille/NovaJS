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
import type { SimulationCore } from '../communication/simulation_core.js';
import type { InputRecord, SimulationInput } from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { engineForSpec } from './built_engine_for_specs.js';
import { comparingCoreFactory, CoreDifference, DifferenceReport, HistoryEntry, PART_TICKS } from './comparing_core.js';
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

    it('keep the last parts of a long history, from a state that both came to', async () => {
        const rows = () => core['parts' as never] as unknown as { from: number, baseline?: WireWorldSnapshot, history: HistoryEntry[] }[];
        let most = 0;
        for (let i = 0; i < 3 * PART_TICKS + 700; i++) {
            const tick = core.tick + 1;
            if (i % 7 === 0) {
                // (Now and then late, and one that is not here yet.)
                const at = i % 70 === 0 && i > 0 ? tick - 40 : tick + (i % 21 === 0 ? 3 : 0);
                core.setInputs(at, [record(at, { kind: 'control', events: [{ action: 'turnLeft', state: i % 2 ? 'start' : false }] })]);
                if (at < tick) {
                    expect(core.rollbackTo(at - 1)).toBeTrue();
                }
            }
            core.step();
            core.settled(core.tick - 60);
            most = Math.max(most, rows()[0]!.history.length);
        }
        expect(core.refusal).toBeUndefined();
        const parts = rows();
        expect(parts.length).toBe(2);
        expect(parts[0]!.from).toBeGreaterThan(core.tick - 2 * PART_TICKS - 200);
        expect(most).withContext('entries').toBeLessThan(2 * PART_TICKS);
        // Each is played again from its baseline alone, and comes to the same.
        const end = core.hashes(), { tick } = core;
        const replays = parts.map(({ baseline, history }) => ({ baseline: baseline!, history: [...history] }));
        core.close();
        for (const { baseline, history } of replays) {
            const other = await emptyWorld();
            core = (await comparingCoreFactory(engine, await emptyWorld(), () => Promise.resolve(other),
                difference => differences.push(difference)))(options());
            await core.staging.baseline(baseline);
            core.restoreBaseline(baseline);
            for (const [what, n, list] of history) {
                if (what === 'records') { core.setInputs(n, list); }
                else if (what === 'step') { steps(n); }
                else { await core[what](n); }
            }
            expect(core.refusal).toBeUndefined();
            expect(core.tick).toBe(tick);
            expect(core.hashes()).toEqual(end);
            core.close();
        }
        expect(differences).toEqual([]);
    }, 120_000);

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
