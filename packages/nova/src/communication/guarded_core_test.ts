import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { type EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import type { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { canonical } from './core_comparison.js';
import { GuardedCore } from './guarded_core.js';
import type { CoreOptions, SimulationCore } from './simulation_core.js';
import type { InputRecord, SimulationInput } from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';

const ME = 'me', OTHER = 'other';

describe('the guard of a core', () => {
    let core: SimulationCore, guard: GuardedCore, options: CoreOptions;
    let world: World, given: CoreOptions;
    let ship: EncodedEntity, others: EncodedEntity;
    let error: jasmine.Spy;
    /** What the core answers after each tick. */
    let truth: Map<number, string>;

    const record = (tick: number, peerId: string, ...inputs: SimulationInput[]): InputRecord => ({ tick, peerId, seq: tick, inputs });
    const answers = (core: SimulationCore) => canonical({ time: core.time, mine: core.stampedWith(new Set([ME])).sort(),
        ships: ['ship', 'second'].map(uuid => [uuid, core.stampsOf(uuid), core.encodedEntity(uuid)]) });
    const steps = (count: number) => {
        for (let i = 0; i < count; i++) {
            guard.step();
            truth.set(core.tick, answers(core));
        }
    };
    const enter = async (tick: number, uuid: string, entity = ship, peerId = ME) => {
        const list = [record(tick, peerId, { kind: 'addEntity', uuid, entity })];
        await guard.staging.records(list);
        guard.setInputs(tick, list);
    };
    /** From now on, or as long as `when` says. */
    const throws = (member: keyof SimulationCore, when = () => true) => {
        const { get, value } = Object.getOwnPropertyDescriptor(TypeScriptCore.prototype, member) ?? {};
        const sound = () => { if (when()) { throw new Error(`${member} throws`); } };
        Object.defineProperty(core, member, value
            ? { configurable: true, value: (...args: unknown[]): unknown => { sound(); return Reflect.apply(value as () => void, core, args); } }
            : { configurable: true, get: () => { sound(); return get && (Reflect.apply(get, core, []) as unknown); } });
    };
    /** It is where it was at some tick not long ago. */
    function expectKept(present: number, mine: string[], what = '') {
        expect(guard.refusal).withContext(what).toBe('The Rust engine broke down');
        const { tick } = guard;
        expect(tick).withContext(what).toBeGreaterThan(present - 16);
        expect(tick).withContext(what).toBeLessThanOrEqual(present);
        expect(guard.earliestTick).withContext(what).toBe(tick);
        expect(guard.stampedWith(new Set([ME])).sort()).withContext(what).toEqual(mine);
        expect(answers(guard)).withContext(what).toBe(truth.get(tick)!);
    }

    beforeEach(async () => {
        const gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData, 'worker', { npcs: false });
        world.resources.set(CommunicatorResource, new MockCommunicator(ME));
        options = { capacity: 60, packProjectiles: true,
            listener: { wantsEvents: () => true, event: () => { }, died: () => { }, checkpoint: () => { } } };
        guard = new GuardedCore(options => core = new TypeScriptCore(world, gameData, given = options), options, () => new Set([ME]));
        const made = async (peerId: string, x: number) => {
            const ship = makeShip(await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
            ship.components.set(ControlledByComponent, { peerId });
            ship.components.set(MultiplayerData, { owner: peerId });
            ship.components.set(MovementStateComponent, { accelerating: 0, position: new Position(x, 50), rotation: new Angle(1),
                turnBack: false, turning: 0, velocity: new Vector(0, 0) });
            await completeEntity(world, ship);
            return structuredClone(world.resources.get(SerializerResource)!.encode(ship));
        };
        ship = await made(ME, 100);
        others = await made(OTHER, -400);
        error = spyOn(console, 'error');
        truth = new Map();
        await enter(3, 'ship');
        await enter(4, 'stranger', others, OTHER);
    });

    it('answers of this peer\'s ships what it kept, whichever question throws', async () => {
        steps(50);
        const coming = record(70, ME, { kind: 'jettisonCargo' });
        guard.setInputs(70, [coming]);
        for (const member of ['tick', 'time', 'stampsOf', 'stampedWith', 'encodedEntity', 'futureInputs', 'getInputs', 'earliestTick'] as const) {
            guard['threw'] = false;
            throws(member);
            // (The very question gets the kept answer.)
            const asked = { tick: () => guard.tick > 34, time: () => canonical(guard.time) === canonical({ ...guard['kept']!.time }),
                stampsOf: () => guard.stampsOf('ship')?.includes(ME), stampedWith: () => guard.stampedWith(new Set([ME])).includes('ship'),
                encodedEntity: () => guard.encodedEntity('ship') !== undefined, futureInputs: () => guard.futureInputs()[0]?.[0] === coming,
                getInputs: () => guard.getInputs(70)?.[0] === coming, earliestTick: () => guard.earliestTick > 34 }[member]();
            expect(asked).withContext(member).toBeTrue();
            expectKept(50, ['ship'], member);
            expect(guard.futureInputs()).withContext(member).toEqual([[coming]]);
            delete (core as unknown as Record<string, unknown>)[member];
        }
    });

    it('has the ship of the tick that throws among the records to come', async () => {
        steps(50);
        await enter(51, 'second');
        throws('step');
        guard.step();
        expectKept(50, ['ship']);
        expect(guard.futureInputs().flat().flatMap(({ inputs }) => inputs)).toEqual([jasmine.objectContaining({ uuid: 'second' })]);
    });

    it('has a ship as soon as it is in, and none that was taken out', async () => {
        steps(50);
        await enter(51, 'second');
        steps(1);
        guard.setInputs(52, [record(52, ME, { kind: 'removeEntity', uuid: 'ship' })]);
        steps(1);
        throws('stampedWith');
        guard.stampedWith(new Set([ME]));
        expectKept(52, ['second']);
    });

    it('has none that died since', async () => {
        await enter(20, 'second');
        steps(50);
        const { step } = core;
        core.step = () => {
            step.call(core);
            if (core.tick === 54) {
                // (Told within the tick, as a death is.)
                world.entities.delete('second');
                given.listener.died(['second']);
            }
        };
        steps(6);
        throws('stampedWith');
        guard.stampedWith(new Set([ME]));
        expectKept(56, ['ship']);
    });

    it('has nothing of a way that was left', async () => {
        await enter(20, 'second');
        steps(50);
        // It was gone all the while.
        guard.setInputs(40, [record(40, ME, { kind: 'removeEntity', uuid: 'second' })]);
        expect(guard.rollbackTo(39)).toBeTrue();
        expect(core.tick).toBe(50);
        truth.set(50, answers(core));
        throws('stampedWith');
        guard.stampedWith(new Set([ME]));
        expectKept(50, ['ship']);
    });

    it('has no records of a way that was gone back over for good', async () => {
        steps(50);
        guard.setInputs(55, [record(55, ME, { kind: 'jettisonCargo' })]);
        expect(guard.rewindTo(45)).toBeTrue();
        throws('step');
        guard.step();
        expectKept(45, ['ship']);
        expect(guard.futureInputs()).toEqual([]);
    });

    it('keeps the ships through a room that does not load', () => {
        steps(50);
        throws('restoreBaseline');
        guard.restoreBaseline({ entities: [], resources: [], singleton: [] } as never);
        expectKept(50, ['ship']);
    });

    it('lets no throw out, plays no more after one, and logs each', async () => {
        steps(20);
        throws('fastForward');
        await expectAsync(guard.fastForward(40, 5)).toBeResolved();
        expectKept(20, ['ship']);
        const step = spyOn(core, 'step').and.callThrough(), rollbackTo = spyOn(core, 'rollbackTo').and.callThrough();
        guard.step();
        guard.restoreGenesis();
        expect(guard.rollbackTo(15)).toBeFalse();
        expect(guard.rewindTo(15)).toBeFalse();
        await guard.fastForward(50);
        expect(step).not.toHaveBeenCalled();
        expect(rollbackTo).not.toHaveBeenCalled();
        throws('hashes');
        guard.hashes();
        guard.hashes();
        throws('close');
        guard.close();
        expect(error.calls.allArgs().map(([, e]) => (e as Error).message)).toEqual(['fastForward throws', 'hashes throws', 'close throws']);
    });

    it('knows what the display has', () => {
        steps(10);
        guard.frame();
        const shown = guard.displayed().sort();
        expect(shown).toContain('ship');
        guard.setInputs(11, [record(11, OTHER, { kind: 'removeEntity', uuid: 'stranger' })]);
        steps(1);
        guard.frame();
        throws('displayed');
        expect(guard.displayed().sort()).toEqual(shown.filter(uuid => uuid !== 'stranger'));
    });

    it('stands between the host and what stages, too', async () => {
        const { staging } = core;
        const decodes = spyOn(staging, 'decodes').and.throwError('decodes throws');
        expect(guard.staging.decodes(ship)).toBeTrue();
        expect(decodes).toHaveBeenCalled();
        expect(guard.refusal).toBe('The Rust engine broke down');
        spyOn(staging, 'offOldClock').and.throwError('offOldClock throws');
        expect(guard.staging.offOldClock(ship, 5)).toBe(ship);
        spyOn(staging, 'weapons').and.throwError('weapons throws');
        await expectAsync(guard.staging.weapons([])).toBeRejectedWithError('weapons throws');
    });

    it('lets out what the host\'s listener throws, once the ticks are played, and the core plays on', async () => {
        const { listener } = options, checkpoint = spyOn(listener, 'checkpoint');
        steps(50);
        const boom = new Error('of the page');
        checkpoint.and.throwError(boom);
        steps(9);
        expect(() => guard.step()).toThrow(boom);
        expect(core.tick).toBe(60);
        // (Once, and all of the ticks are played again.)
        expect(() => guard.rollbackTo(55)).toThrow(boom);
        expect(core.tick).toBe(60);
        steps(10);
        spyOn(listener, 'wantsEvents').and.throwError(boom);
        spyOn(listener, 'died').and.throwError(boom);
        const { fastForward } = core;
        core.fastForward = async (tick, yieldEvery) => {
            given.listener.wantsEvents(tick);
            given.listener.died(['ship']);
            await fastForward.call(core, tick, yieldEvery);
        };
        await expectAsync(guard.fastForward(80)).toBeRejectedWith(boom);
        expect(core.tick).toBe(80);
        expect(guard.refusal).toBeUndefined();
        expect(error).not.toHaveBeenCalled();
    });

    it('loses no frame by an event that the listener does not take', () => {
        steps(10);
        const boom = new Error('of the page'), { frame } = core;
        spyOn(options.listener, 'event').and.throwError(boom);
        // (As the Rust engine, which has them with the frame.)
        core.frame = () => { given.listener.event({ name: 'x', data: undefined }); return frame.call(core); };
        expect(guard.frame().added.map(([uuid]) => uuid)).toContain('ship');
        expect(guard.refusal).toBeUndefined();
        expect(() => guard.step()).toThrow(boom);
        expect(core.tick).toBe(11);
        guard.frame();
        guard.close();
        expect(error).toHaveBeenCalledOnceWith(jasmine.any(String), boom);
    });

    it('takes a core that cannot say of which system it is', async () => {
        const gameData = await getSyntheticGameData();
        const other = new GuardedCore(options => Object.defineProperty(new TypeScriptCore(world, gameData, options), 'systemOrder',
            { get: () => { throw new Error('systemOrder throws'); } }), options, () => new Set());
        expect(other.systemOrder).toBe('');
        expect(other.refusal).toBe('The Rust engine broke down');
    });
});
