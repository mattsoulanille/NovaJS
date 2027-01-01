import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { requestCatchUp } from './rollback_messages.js';
import { unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import type { SimulationCore } from './simulation_core.js';
import type { InputRecord } from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { TypeScriptCore } from './typescript_core.js';
import { WorkerRoomCommunicator } from './worker_room_communicator.js';

const SYSTEM = SYNTHETIC.systems.thessaly;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The system before, in a worker that goes on to the next one
 * (simulation_bridge_browser_worker_entry.ts). */
describe('a system that was left', () => {
    let host: SimulationBridgeHost, room: WorkerRoomCommunicator;
    let sent: string[], closes: number, called: string[], refusal: string | undefined;
    let record: InputRecord, staging: Promise<void> | undefined;

    beforeEach(async () => {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYSTEM, gameData, 'worker', { npcs: false });
        // (The host has one to fall back on.)
        const played = await makeSystem(SYSTEM, gameData, 'worker', { npcs: false });
        [sent, closes, called, refusal, staging] = [[], 0, [], undefined, undefined];
        room = new WorkerRoomCommunicator(message => {
            sent.push(unwrapRollbackMessage(message)?.kind ?? 'another');
        }, { uuid: 'me', peers: new Set(['me', 'server']), connected: true, servers: new Set(['server']) });
        world.resources.set(CommunicatorResource, room);
        played.resources.set(CommunicatorResource, room);
        host = new SimulationBridgeHost(world, gameData, {
            resyncRetryMs: 20, resyncJoinTimeoutMs: 10_000,
            makeCore: options => {
                const core: SimulationCore = new TypeScriptCore(played, gameData, options);
                // All that is done to it once it is closed.
                return new Proxy(core, { get: (_, name) => {
                    if (name === 'refusal') { return refusal; }
                    const value: unknown = Reflect.get(core, name, core);
                    if (name === 'staging') {
                        return new Proxy(core.staging, { get: (of, what) => what !== 'records' ? Reflect.get(of, what, of) as unknown
                            : async (...args: Parameters<typeof of.records>) => { await staging; return of.records(...args); } });
                    }
                    return typeof value !== 'function' ? value : (...args: unknown[]) => {
                        if (closes > 0) { called.push(String(name)); }
                        if (name === 'close') { closes++; }
                        return Reflect.apply(value, core, args) as unknown;
                    };
                } });
            },
        });
        const made = makeShip(await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
        made.components.set(ControlledByComponent, { peerId: 'other' });
        made.components.set(MultiplayerData, { owner: 'other' });
        made.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(100, 50), rotation: new Angle(1),
            turnBack: false, turning: 0, velocity: new Vector(0, 0),
        });
        await completeEntity(world, made);
        record = { tick: 5, peerId: 'other', seq: 0, inputs: [{ kind: 'addEntity', uuid: 'ship',
            entity: world.resources.get(SerializerResource)!.encode(made) }] };
        spyOn(console, 'error');
        spyOn(console, 'warn');
    });

    const asked = (kind: string) => sent.filter(what => what === kind).length;
    const answer = (tick = 50) => room.receiveMessage('server', wrapRollbackMessage({
        kind: 'catchUp', tick, settled: 0, timeline: 'made up', records: [record] }));
    /** As BrowserSimulationBridgeHost.close. */
    const leave = () => {
        const sound = host.close();
        room.close();
        return sound;
    };
    /** What is under way ends, soon; nothing of it reaches the core or the room. */
    async function expectQuiet(under?: Promise<unknown>) {
        const before = sent.length, from = performance.now();
        await under;
        expect(performance.now() - from).toBeLessThan(2000);
        await wait(60);
        answer(90);
        room.updateRoomState({ uuid: 'another', connected: false });
        room.updateRoomState({ connected: true });
        host.controlEvents([{ action: 'accelerate', state: 'start' }]);
        void host.resync(true);
        host.step(10);
        await wait(20);
        expect(closes).toBe(1);
        expect(called).toEqual([]);
        expect(sent.length).toBe(before);
    }

    it('is heard of no more', async () => {
        const joined = host.joinRoom();
        answer();
        expect(await joined).toBeTrue();
        host.step(3);
        expect(leave()).toBeTrue();
        expect(leave()).withContext('once more').toBeTrue();
        await expectQuiet();
    });

    it('waits for no answer of its room, to a join or a resync', async () => {
        const join = host.joinRoom();
        await wait(1);
        expect(asked('joinRequest')).toBe(1);
        leave();
        await expectQuiet(join);
    });

    it('waits for no answer to a resync', async () => {
        const joined = host.joinRoom();
        answer();
        await joined;
        const resync = host.resync(true);
        await wait(1);
        expect(asked('joinRequest')).toBe(2);
        leave();
        await expectQuiet(resync);
    });

    it('is not waited for when it was left before it asked', async () => {
        room.close();
        const from = performance.now();
        expect(await requestCatchUp(room, { timeoutMs: 10_000, fresh: false }, () => { })).toBeUndefined();
        expect(performance.now() - from).toBeLessThan(2000);
    });

    it('takes nothing that was staged as it was left', async () => {
        let staged = () => { };
        staging = new Promise(resolve => { staged = resolve; });
        const join = host.joinRoom();
        answer();
        await wait(1);
        leave();
        staged();
        await expectQuiet(join);
    });

    it('does not try again', async () => {
        staging = Promise.reject(new Error('made up'));
        staging.catch(() => { });
        const join = host.joinRoom();
        answer();
        await wait(5);
        const before = asked('joinRequest');
        leave();
        staging = undefined;
        await expectQuiet(join);
        expect(asked('joinRequest')).toBe(before);
    });

    it('has an engine to hand on only if that never refused', () => {
        refusal = 'made up';
        expect(leave()).toBeFalse();
    });
});
