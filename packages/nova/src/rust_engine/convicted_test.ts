import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import type { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { CONVICTION_LASTS_MS, Convictions, DID_NOT_AGREE } from '../communication/convictions.js';
import { canonical } from '../communication/core_comparison.js';
import { RollbackProtocolMessage, unwrapRollbackMessage, wrapRollbackMessage } from '../communication/rollback_protocol.js';
import { RollbackRelay } from '../communication/rollback_relay.js';
import { RoomArchive } from '../communication/room_archive.js';
import { SimulationBridgeHost } from '../communication/simulation_bridge_host.js';
import type { SimulationFrame } from '../communication/simulation_frame.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { DeathAIComponent, FormationComponent } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, CreditsComponent, MissionsComponent, NO_DEAL, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import { CargoComponent, makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { engineForSpec } from './built_engine_for_specs.js';
import { comparingCoreFactory, CoreDifference } from './comparing_core.js';
import { RustCore, rustCoreFactory } from './rust_core.js';

/**
 * A page that its room finds to have something else, again and again: `a`, on the
 * engine that the spec says, and `b` on TypeScript, in a room that the server keeps
 * a state of. What `a` tells of its checkpoints is planted; the relay, the archive
 * and the hosts are real.
 */

const SYSTEM = SYNTHETIC.systems.thessaly, OTHER_SYSTEM = SYNTHETIC.systems.kestrel;
const DEAR = [CargoComponent, CreditsComponent, MissionsComponent, PlayerEscortComponent, ControlledByComponent];

type Engine = 'typescript' | 'rust' | 'both';
type Fault = (hash: string) => string;
const lasting: Fault = () => 'otherwise', none: Fault = hash => hash;

describe('a page that is convicted again', () => {
    let ends: (() => void)[];

    beforeEach(() => {
        ends = [];
        spyOn(console, 'error');
        spyOn(console, 'warn');
        spyOn(console, 'log');
    });
    afterEach(() => { ends.reverse().forEach(end => end()); });

    async function room(engineOfA: Engine, { convictions = new Convictions(), cooldownMs = 0, system = SYSTEM }:
        { convictions?: Convictions, cooldownMs?: number, system?: string } = {}) {
        const gameData = await getSyntheticGameData();
        const comms = new Map(['server', 'a', 'b'].map(id => [id, new MockCommunicator(id)]));
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        const verdicts: { tick: number, convicted: string[] }[] = [];
        const relay: RollbackRelay = new RollbackRelay(comms.get('server')!, { autoClock: false, roomSeed: 7,
            baseline: () => archive.latest, freshBaseline: () => archive.captureState(), referenceHash: tick => archive.hashAt(tick),
            onDesync: ({ tick, convicted }) => verdicts.push({ tick, convicted: [...convicted] }) });
        const archive: RoomArchive = new RoomArchive(relay, () => makeSystem(system, gameData, 'node', { npcs: false }), { autoUpdate: false });
        ends.push(() => { archive.close(); relay.close(); });
        const sent: Record<string, RollbackProtocolMessage[]> = { a: [], b: [] };
        const reports: CoreDifference[] = [], frames: SimulationFrame[] = [];
        const worldFor = () => makeSystem(system, gameData, 'worker', { npcs: false });
        const it = {
            verdicts, sent, reports, frames, relay, fault: none,
            a: undefined as unknown as SimulationBridgeHost, b: undefined as unknown as SimulationBridgeHost,
            async step(ticks: number): Promise<void> {
                for (let i = 0; i < ticks; i++) {
                    it.a.step();
                    frames.push(it.a.snapshot());
                    it.b.step();
                    relay.advanceTicks(1);
                    relay['sendTickSync']();
                    await archive.update();
                    await new Promise(resolve => setImmediate(resolve));
                }
            },
            /** (A resync lets other work in, by the computer's own clock.) */
            async until(done: () => boolean, what: string): Promise<void> {
                for (let i = 0; i < 2000 && !done(); i++) { await it.step(1); }
                expect(done()).withContext(`${what}; ${JSON.stringify(it.a.status().rollbackEvents)}, ${JSON.stringify(verdicts.slice(-4))}`).toBeTrue();
            },
            count: (event: string, id: 'a' | 'b' = 'a'): number => it[id].status().rollbackEvents![event] ?? 0,
            convicted: (id: string): number => verdicts.filter(({ convicted }) => convicted.includes(id)).length,
            /** What is dear to `a`, on its own engine and in the room. */
            dear: async (): Promise<{ ofRoom: string, own?: string }> => {
                await archive.update();
                const has = (encoded: (uuid: string) => unknown) => ['ship a', 'escort a'].map(encoded);
                const world = archive.archiveWorld!;
                const ofRoom = has(uuid => DEAR.map(component => [component.name,
                    canonical(jsonOf(world.entities.get(uuid)?.components.get(component as typeof CargoComponent)))]));
                const own = it.a['core'] as unknown as { world?: World };
                return { ofRoom: JSON.stringify(ofRoom), own: own.world && JSON.stringify(has(uuid => DEAR.map(component => [component.name,
                    canonical(jsonOf(own.world!.entities.get(uuid)?.components.get(component as typeof CargoComponent)))]))) };
            },
        };
        for (const id of ['b', 'a'] as const) {
            const comm = comms.get(id)!, world = await worldFor(), engine = id === 'a' ? engineOfA : 'typescript';
            world.resources.set(CommunicatorResource, comm);
            const makeCore = engine === 'typescript' ? undefined : engine === 'both'
                ? await comparingCoreFactory(await engineForSpec(gameData), world, worldFor, () => { })
                : await rustCoreFactory(await engineForSpec(gameData), world);
            const send = comm.sendMessage.bind(comm);
            comm.sendMessage = (message, to) => {
                let inner = unwrapRollbackMessage(message)!;
                if (inner.kind === 'stateHash' && id === 'a') {
                    inner = { ...inner, hash: it.fault(inner.hash) };
                    message = wrapRollbackMessage(inner);
                }
                sent[id]!.push(inner);
                send(message, to);
            };
            const host = it[id] = new SimulationBridgeHost(world, gameData, { resyncCooldownMs: id === 'a' ? cooldownMs : 0,
                ...makeCore ? { makeCore, convictions, onLeftConvicted: report => { reports.push(report); } } : {} });
            ends.push(() => { host.close(); });
            await host.joinRoom();
            await host.addEntity(`ship ${id}`, await shipOf(world, id, id === 'a' ? 100 : -300));
            if (id === 'a') { await host.addEntity('escort a', await shipOf(world, id, 200, 'ship a')); }
        }
        await it.step(130);
        expect(it.verdicts).toEqual([]);
        return it;
    }
    const jsonOf = (value: unknown): unknown => value instanceof Map ? [...value as Map<unknown, unknown>] : value;

    async function shipOf(world: World, peerId: string, x: number, of?: string) {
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

    it('leaves Rust by the resync of the second time, with all that is the player\'s, and the others hear nothing', async () => {
        const it = await room('rust'), before = (await it.dear()).ofRoom;
        for (const dear of ['cargo:1', '12345', 'nova:128']) { expect(before).toContain(dear); }
        it.fault = lasting;
        await it.until(() => it.count('resync') === 1 && !it.a['resyncing'], 'rebuilt');
        // The first may be chance: it is rebuilt, and on Rust as before.
        await it.step(60);
        expect(it.a.status().coreRefusal).toBeUndefined();
        expect(it.reports).toEqual([]);
        await it.until(() => it.a.status().coreRefusal !== undefined, 'left');
        it.fault = none;
        expect(it.a.status().coreRefusal).toBe(DID_NOT_AGREE);
        expect(it.convicted('a')).toBe(2);
        await it.until(() => it.frames.some(({ engineLeft }) => engineLeft?.back), 'back');
        await it.step(400);
        // One resync each time, and none after.
        expect(it.count('resync')).toBe(2);
        expect(it.sent['a']!.filter(({ kind }) => kind === 'joinRequest').length).toBe(3);
        expect(it.count('coreRefused')).toBe(1);
        expect(it.convicted('a')).toBe(2);
        expect(it.frames.flatMap(({ engineLeft }) => engineLeft ?? []).map(({ reason }) => reason).every(reason => reason === DID_NOT_AGREE)).toBeTrue();
        const after = await it.dear();
        expect(after.ofRoom).toBe(before);
        expect(after.own).toBe(before);
        // The other one played on.
        expect(it.count('resync', 'b')).toBe(0);
        expect(it.convicted('b')).toBe(0);
        // And the report: where and when.
        expect(it.reports.length).toBe(1);
        const report = JSON.parse(it.reports[0]!.report) as { format: string, convictions: { systemId: string, tick: number, hash: unknown }[], now: { entities: unknown[] } };
        expect(report.format).toBe('convicted');
        const ticks = it.verdicts.filter(({ convicted }) => convicted.includes('a')).map(({ tick }) => tick);
        expect(report.convictions.map(({ systemId, tick }) => [systemId, tick])).toEqual(ticks.map(tick => [SYSTEM, tick]));
        expect(report.convictions[0]!.hash).toEqual({ mine: 'otherwise', room: jasmine.stringMatching(/^[0-9a-f]{8}$/) });
        expect(JSON.stringify(report.now.entities)).toContain('ship a');
        expect(it.reports[0]!.fileName).toBe(`rust_convicted_${SYSTEM.replace(/\W/g, '_')}_${ticks[1]}.json`);
    }, 60_000);

    it('stays on Rust if what was wrong is gone with the rebuilding', async () => {
        const it = await room('rust');
        it.fault = lasting;
        await it.until(() => it.count('resync') === 1, 'rebuilt');
        it.fault = none;
        await it.step(600);
        expect(it.a.status().coreRefusal).toBeUndefined();
        expect(it.a.status().recovery).toBeUndefined();
        expect(it.count('resync')).toBe(1);
        expect(it.convicted('a')).toBe(1);
        expect(it.reports).toEqual([]);
        expect(it.frames.some(({ engineLeft }) => engineLeft)).toBeFalse();
    }, 60_000);

    it('takes what comes before the cooldown is over, or while it is rebuilt, or of before it was, for no second time', async () => {
        const it = await room('rust', { cooldownMs: 60_000 }), { a } = it;
        it.fault = lasting;
        const told = (tick: number) => { a['handleDesync'](tick, [['a', 'otherwise'], ['b', 'the room\'s']], 'the room\'s'); };
        const { resync } = a;
        let meanwhile = 0;
        a.resync = (...args) => {
            const over = resync.apply(a, args);
            if (a['resyncing'] && meanwhile++ === 0) { told(it.relay.tick + 60); }
            return over;
        };
        await it.until(() => meanwhile > 0 && !a['resyncing'], 'rebuilt');
        // The relay goes on convicting it, and it waits for the cooldown.
        await it.step(400);
        expect(it.convicted('a')).toBeGreaterThan(1);
        expect(a.status().coreRefusal).toBeUndefined();
        expect(it.count('resync')).toBe(1);
        // That is over, and word comes of a tick of the timeline that was left.
        a['lastResyncTime'] = -Infinity;
        told(a['rebuiltTick']);
        expect(it.count('resync')).toBe(2);
        await it.until(() => !a['resyncing'], 'rebuilt once more');
        expect(a.status().coreRefusal).toBeUndefined();
        a['lastResyncTime'] = -Infinity;
        await it.until(() => a.status().coreRefusal !== undefined, 'left');
        expect(it.count('resync')).toBe(3);
    }, 60_000);

    it('has the reason that came first, if the engine has refused before', async () => {
        const it = await room('rust'), { core } = it.a as unknown as { core: RustCore };
        core.giveUp('It broke down');
        core.giveUp(DID_NOT_AGREE);
        expect(core.refusal).toBe('It broke down');
        await it.until(() => it.frames.some(({ engineLeft }) => engineLeft?.back), 'back');
        expect(it.a.status().coreRefusal).toBe('It broke down');
        expect(it.reports).toEqual([]);
    }, 60_000);

    it('remembers the first in the next system, for as long as it lasts', async () => {
        const now = Date.now();
        for (const [after, leaves] of [[CONVICTION_LASTS_MS - 60_000, true], [CONVICTION_LASTS_MS + 1000, false]] as const) {
            const convictions = new Convictions();
            convictions.note({ at: now - after, systemId: OTHER_SYSTEM, tick: 4260, hash: { mine: 'x', room: 'y' } });
            const it = await room('rust', { convictions });
            it.fault = lasting;
            await it.until(() => it.count('resync') === 1, 'rebuilt');
            it.fault = none;
            await it.until(() => !it.a['resyncing'], 'over');
            await it.step(30);
            expect(it.a.status().coreRefusal).toBe(leaves ? DID_NOT_AGREE : undefined);
            expect(it.reports.map(({ report }) => (JSON.parse(report) as { convictions: { systemId: string }[] }).convictions.map(({ systemId }) => systemId)))
                .toEqual(leaves ? [[OTHER_SYSTEM, SYSTEM]] : []);
        }
    }, 60_000);

    for (const engine of ['typescript', 'both'] as const) {
        it(`is rebuilt each time as ever on ${engine}`, async () => {
            const it = await room(engine);
            it.fault = lasting;
            await it.until(() => it.count('resync') === 3 && !it.a['resyncing'], 'rebuilt');
            expect(it.a.status().coreRefusal).toBeUndefined();
            expect(it.reports).toEqual([]);
            expect(it.convicted('a')).toBe(3);
            expect(it.count('resync', 'b')).toBe(0);
            if (engine === 'both') {
                expect((it.a['core'] as unknown as { core: { rust: RustCore } }).core.rust.refusal).toBeUndefined();
            }
        }, 60_000);
    }
});
