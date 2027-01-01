import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { BehaviorSubject, Subject } from 'rxjs';
import type {
    AsyncSimulationBridgeClient,
} from '../communication/async_simulation_bridge_client.js';
import type { SimulationFrame } from '../communication/simulation_frame.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { DisplayRoot } from '../display/stage_resource.js';
import {
    NO_DEAL, PendingAutoAbortShipsComponent, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import {
    OwnerComponent, ShipComponent, SourceComponent,
} from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { CarriedEscort } from '../spaceport/landed_escorts.js';
import {
    PendingEscortsComponent, pendingHires, setPendingHireCargo,
} from '../spaceport/pending_escorts.js';
import { ClientStateSlot, liveSystem } from './client_state.js';
import { DirectConnections } from './direct_connections.js';
import { FleetLedger } from './fleet_ledger.js';
import type { ClientRuntime } from './runtime.js';
import { SessionTransitions } from './session_transitions.js';
import { jumpTo, SystemEntryDeps } from './system_entry.js';

/**
 * ============================================================================
 * A SYSTEM ENTRY THAT FAILS LATE HANDS THE FLEET BACK WHOLE (issue #340)
 * ============================================================================
 *
 * enterSystem inserts the player and its fleet, and can still fail after
 * that: the first frame's game data is fetched, the frame applied, the
 * world stepped to the room's clock. Until this spec nothing drove a whole
 * entry (jumpTo -> enterSystem -> the hand-back), so two losses on that
 * path went unseen:
 *
 *  - The carried escorts came back on the rosters under the uuids they
 *    were TAKEN under. But the insertion (prepareCarriedEscorts) had
 *    already rewritten each escort's references to the others to the
 *    uuids it minted: a fighter named its carrier by a uuid no roster row
 *    answered to, and the retry put the fighter on the player, with a bay
 *    it could never return to.
 *  - The bar's hires of a spaceport the player was moved out of (a landed
 *    `Mxxx`) were put back on the hull only if the player's own insertion
 *    threw. A later failure closed the world they had gone into and they
 *    were gone, paid for.
 *
 * The entry runs here for real, over the synthetic scenario, with stand-ins
 * only for what it BUILDS (SystemEntryDeps): a recording bridge in place
 * of the worker, a bare world in place of the Display plugin's.
 */
describe('a system entry that fails after its insertions (issue #340)', () => {
    const PLAYER = 'player-uuid';
    const SYSTEM = SYNTHETIC.systems.thessaly;
    const HULL = SYNTHETIC.ships.skiff;

    let originalWindow: PropertyDescriptor | undefined;
    beforeAll(() => {
        installHeadlessPixi();
        // enterSystem leaves debug handles on `window`.
        originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        if (!originalWindow) {
            Object.defineProperty(globalThis, 'window',
                { value: {}, configurable: true, writable: true });
        }
    });
    afterAll(() => {
        if (!originalWindow) {
            delete (globalThis as { window?: unknown }).window;
        }
    });

    function movement() {
        return {
            accelerating: 0, position: new Position(100, 100),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        };
    }

    function escortEntity(name: string, parent: string): Entity {
        return new Entity(name)
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(MovementStateComponent, movement())
            .addComponent(PlayerEscortComponent, {
                player: PLAYER, parent, provenance: 'captured',
                deal: NO_DEAL,
            });
    }

    /** One addEntity record, as the bridge was handed it. */
    interface Inserted {
        uuid: string;
        entity: Entity;
    }

    /**
     * A client about to enter Thessaly Reach with: a carrier and the
     * fighter it launched riding the jump roster, a third escort that had
     * landed, and one pilot hired at the bar with 5 tons in its hold.
     * `failCatchUp` makes the LAST fallible step of the entry reject: the
     * step to the room's clock, after every insertion.
     */
    async function bench({ kept = false } = {}) {
        const gameData = await getSyntheticGameData();
        const worlds: {
            inserted: Inserted[], closed: boolean,
            /** What the worker says to the room, and to the players. */
            say?: (message: unknown) => Promise<void>,
            sayDirect?: (bytes: Uint8Array) => Promise<void>,
        }[] = [];
        const stage = new PIXI.Container();
        const failing = { catchUp: 0, join: false };
        const discarded: World[] = [];
        const NoDisplay: Plugin = {
            name: 'NoDisplay',
            build() { /* the spec's worlds are bare */ },
            remove(world) { discarded.push(world); },
        };
        const emptyFrame = (): SimulationFrame =>
            ({ added: [], changed: [], removed: [], events: [] });
        const deps: SystemEntryDeps = {
            makeSerializer: async () => ({}) as Serializer,
            makeSimulation() {
                const record: typeof worlds[number] = { inserted: [], closed: false };
                worlds.push(record);
                const client = {
                    addEntity: async (uuid: string, entity: Entity) => {
                        record.inserted.push({ uuid, entity });
                    },
                    snapshot: async () => failing.join
                        ? { ...emptyFrame(), resyncFailed: true } : emptyFrame(),
                    catchUpToRoomClock: async () => {
                        if (failing.catchUp > 0) {
                            failing.catchUp--;
                            throw new Error('the catch-up step failed');
                        }
                        return 0;
                    },
                    get isClosed() { return record.closed; },
                    close: async () => { record.closed = true; },
                } as unknown as AsyncSimulationBridgeClient;
                const host = {
                    init: async (_: unknown, say: typeof record.say, sayDirect: typeof record.sayDirect) => {
                        Object.assign(record, { say, sayDirect });
                        return {};
                    },
                    receiveRoomMessage: async () => undefined,
                    updateRoomState: async () => undefined,
                } as unknown as ReturnType<
                    SystemEntryDeps['makeSimulation']>['host'];
                return { worker: {} as Worker, host, client };
            },
            async makeDisplayWorld(_runtime, systemId) {
                const world = new World(`${systemId} display`);
                world.resources.set(DisplayRoot, new PIXI.Container());
                return world;
            },
            display: NoDisplay,
        };
        const room = {
            uuid: 'peer-1',
            messages: new Subject(),
            peers: { current: new BehaviorSubject(new Set(['server'])) },
            connected: new BehaviorSubject(true),
            servers: new BehaviorSubject(new Set(['server'])),
            sendMessage(message: unknown) { said.push(message); },
        };
        const left: string[] = [], said: unknown[] = [], ended: (Worker | undefined)[] = [];
        // The page is on the Rust engine.
        const engine = kept ? {
            forEntry: () => ({ kind: 'rust' }), entered() { /* it did */ },
            worker: {
                open: async () => {
                    const simulation = deps.makeSimulation({} as Serializer);
                    return { ...simulation, worker: `worker ${worlds.length}` };
                },
                end: (worker?: Worker) => { ended.push(worker); },
            },
        } : undefined;
        const state = new ClientStateSlot({ kind: 'entering' });
        const fleet = new FleetLedger();
        const transitions = new SessionTransitions();
        transitions.begin();
        const runtime = {
            app: { stage }, gameData, state, fleet, transitions,
            communicator: { uuid: 'peer-1' },
            multiRoom: {
                join: () => room,
                leave: (id: string) => { left.push(id); },
            },
            capsLock: { active: false }, engine,
            applyDisplayScale() { /* no scale to push */ },
            saves: { saveNow: () => false },
        } as unknown as ClientRuntime;

        const player = new Entity('player')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(MovementStateComponent, movement());
        player.components.set(PendingEscortsComponent, [HULL]);
        setPendingHireCargo(player, 0, new Map([['cargo:0', 5]]));

        // A carrier escort and the fighter it launched: the fighter names
        // the carrier three ways, as a launched bay fighter does.
        const carrier = escortEntity('carrier', PLAYER);
        const fighter = escortEntity('fighter', 'carrier-old')
            .addComponent(OwnerComponent, { owner: 'carrier-old' })
            .addComponent(SourceComponent, 'carrier-old');
        const wingman = escortEntity('wingman', PLAYER);
        const rows: CarriedEscort[] = [
            { player: PLAYER, uuid: 'carrier-old', entity: carrier },
            { player: PLAYER, uuid: 'fighter-old', entity: fighter },
        ];
        fleet.jumping.push(...rows);
        fleet.landed.push(
            { player: PLAYER, uuid: 'wingman-old', entity: wingman });

        const enter = () => jumpTo(runtime, {
            kind: 'move', from: undefined, to: SYSTEM, uuid: PLAYER,
            entity: player,
        }, () => { /* no handlers to wire */ }, deps);
        return {
            enter, failing, worlds, state, fleet, player, carrier, fighter,
            wingman, stage, discarded, left, said, ended,
        };
    }

    /** The uuid `entity` was inserted under in `world`, if it was. */
    function uuidOf(world: { inserted: Inserted[] }, entity: Entity) {
        return world.inserted.find(record => record.entity === entity)?.uuid;
    }

    it('drives a whole entry: the player, its escorts and the hire go in '
        + 'and the system is published', async () => {
            const { enter, worlds, state, fleet, player, carrier, fighter,
                wingman } = await bench();
            await enter();
            expect(state.state.kind).toBe('inSpace');
            expect(liveSystem(state.state)?.systemId).toBe(SYSTEM);
            expect(worlds.length).toBe(1);
            const [world] = worlds;
            expect(world.closed).toBeFalse();
            // The player, three escorts and the hire.
            expect(world.inserted.length).toBe(5);
            expect(world.inserted[0]).toEqual({ uuid: PLAYER, entity: player });
            const carrierUuid = uuidOf(world, carrier)!;
            expect(carrierUuid).not.toBe('carrier-old');
            expect(fighter.components.get(PlayerEscortComponent)?.parent)
                .toBe(carrierUuid);
            expect(fighter.components.get(SourceComponent)).toBe(carrierUuid);
            expect(uuidOf(world, wingman)).toBeDefined();
            expect(fleet.jumping).toEqual([]);
            expect(fleet.landed).toEqual([]);
            expect(pendingHires(player)).toEqual([]);
        });

    it('fails late: the queued ships of auto-aborted missions are back on '
        + 'the hull for the retry (issue #341, review R5)', async () => {
            const { enter, failing, player } = await bench();
            player.components.set(PendingAutoAbortShipsComponent, [{
                missionId: 'nova:614', shipObjective: { live: new Map() },
            }] as never);
            failing.catchUp = 1;
            await expectAsync(enter())
                .toBeRejectedWithError('the catch-up step failed');
            expect(player.components.get(PendingAutoAbortShipsComponent)
                ?.map(batch => batch.missionId)).toEqual(['nova:614']);
            // The retry takes it, once.
            await enter();
            expect(player.components.has(PendingAutoAbortShipsComponent))
                .toBeFalse();
        });

    it('fails late: every escort is back on exactly one roster, keyed so '
        + 'that the retry gives each fighter its carrier again, and the '
        + 'hire is pending again', async () => {
            const { enter, failing, worlds, state, fleet, player, carrier,
                fighter, wingman, stage, discarded, left } = await bench();
            failing.catchUp = 1;
            await expectAsync(enter())
                .toBeRejectedWithError('the catch-up step failed');

            // The entry got as far as its insertions, then lost the world.
            const [first] = worlds;
            expect(first.inserted.length).toBe(5);
            expect(first.closed).toBeTrue();
            expect(state.state.kind).toBe('transit');
            expect(left).toEqual([SYSTEM]);
            expect(stage.children.length).toBe(0);
            expect(discarded.length).toBe(1);

            // NEVER DROPPED, NEVER CLONED: each escort on one roster, once,
            // on the roster it came from...
            const held = [...fleet.jumping, ...fleet.landed];
            expect(held.map(row => row.entity).sort(byName))
                .toEqual([carrier, fighter, wingman].sort(byName));
            expect(fleet.jumping.map(row => row.entity))
                .toEqual([carrier, fighter]);
            expect(fleet.landed.map(row => row.entity)).toEqual([wingman]);
            // ...under the uuid it went into the lost world under, which
            // is what the fighter's references now name.
            const lostCarrierUuid = uuidOf(first, carrier)!;
            expect(fleet.jumping[0].uuid).toBe(lostCarrierUuid);
            expect(fleet.jumping[1].uuid).toBe(uuidOf(first, fighter)!);
            expect(fleet.landed[0].uuid).toBe(uuidOf(first, wingman)!);
            expect(fighter.components.get(PlayerEscortComponent)?.parent)
                .toBe(lostCarrierUuid);
            // The hire went into that world too: pending again, hold and
            // all.
            expect(pendingHires(player)).toEqual(
                [{ shipId: HULL, cargo: new Map([['cargo:0', 5]]) }]);

            // THE RETRY (transit.ts's re-entry is this same jumpTo).
            await enter();
            expect(state.state.kind).toBe('inSpace');
            const second = worlds[1];
            expect(second.closed).toBeFalse();
            // Everything once: the player, three escorts, one hire.
            expect(second.inserted.length).toBe(5);
            expect(second.inserted.filter(r => r.entity === carrier).length)
                .toBe(1);
            expect(second.inserted.filter(r => r.entity === fighter).length)
                .toBe(1);
            // EVERY ESCORT STILL HAS ITS CARRIER: the fighter is attached
            // to the carrier's uuid in the world they are now in, and its
            // bay identity (owner, source) names it too.
            const carrierUuid = uuidOf(second, carrier)!;
            expect(carrierUuid).not.toBe(lostCarrierUuid);
            expect(fighter.components.get(PlayerEscortComponent)?.parent)
                .toBe(carrierUuid);
            expect(fighter.components.get(OwnerComponent)?.owner)
                .toBe(carrierUuid);
            expect(fighter.components.get(SourceComponent)).toBe(carrierUuid);
            expect(carrier.components.get(PlayerEscortComponent)?.parent)
                .toBe(PLAYER);
            expect(wingman.components.get(PlayerEscortComponent)?.parent)
                .toBe(PLAYER);
            expect(fleet.jumping).toEqual([]);
            expect(fleet.landed).toEqual([]);
            expect(pendingHires(player)).toEqual([]);
        });

    it('whose room join the server never answered ends in the lost-sync '
        + 'state, with nothing put into the frozen world (#440)', async () => {
            const { enter, failing, worlds, state, stage } = await bench();
            const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
            // (A bare world has no UI layer for the dialog: the page is
            // reloaded at once instead.)
            const reload = jasmine.createSpy('reload');
            Object.defineProperty(globalThis, 'location',
                { value: { reload }, configurable: true, writable: true });
            spyOn(console, 'error');
            try {
                failing.join = true;
                await enter();
            } finally {
                if (original) {
                    Object.defineProperty(globalThis, 'location', original);
                } else {
                    delete (globalThis as { location?: unknown }).location;
                }
            }
            expect(state.state.kind).toBe('desynced');
            expect(reload).toHaveBeenCalledTimes(1);
            expect(worlds.length).toBe(1);
            expect(worlds[0]!.inserted).toEqual([]);
            expect(stage.children.length).toBe(1);
        });

    it('on the Rust engine fails late: its worker goes, and no other', async () => {
        const { enter, failing, worlds, state, ended } = await bench({ kept: true });
        failing.catchUp = 1;
        await expectAsync(enter()).toBeRejectedWithError('the catch-up step failed');
        expect(worlds[0]!.closed).toBeTrue();
        expect(ended as unknown[]).toEqual(['worker 1']);
        await enter();
        expect(state.state.kind).toBe('inSpace');
        expect(worlds.length).toBe(2);
        expect(ended.length).toBe(1);
    });

    it('on the Rust engine: the room and its players hear nothing from a system that was left', async () => {
        const direct = spyOn(DirectConnections.prototype, 'send');
        for (const kept of [true, false]) {
            direct.calls.reset();
            const { enter, worlds, said } = await bench({ kept });
            await enter();
            const [world] = worlds;
            await world!.say!('before');
            await world!.sayDirect!(new Uint8Array(1));
            world!.closed = true;
            await world!.say!('late');
            await world!.sayDirect!(new Uint8Array(1));
            // (The standard engine's worker is gone by then.)
            expect(said).toEqual(kept ? ['before'] : ['before', 'late']);
            expect(direct).toHaveBeenCalledTimes(kept ? 1 : 2);
        }
    });

    function byName(a: Entity, b: Entity) {
        return a.name! < b.name! ? -1 : a.name! > b.name! ? 1 : 0;
    }
});
