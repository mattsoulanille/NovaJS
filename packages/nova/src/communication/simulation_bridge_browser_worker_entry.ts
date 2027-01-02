import * as Comlink from "comlink";

// The worker's console is invisible to most tooling; keep a ring of
// recent lines and serve it through status() for diagnostics.
const workerLogs: string[] = [];
for (const level of ['log', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
        original(...args);
        workerLogs.push(`[${level}] ` + args.map(arg =>
            typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' '));
        if (workerLogs.length > 100) {
            workerLogs.shift();
        }
    };
}
import { CommunicatorResource } from "nova_ecs/plugins/multiplayer_plugin";
import {
    clearSimulationGameDataCache, decodeGameDataSeed, GameDataSeed, SimulationGameData,
} from "../client/gamedata/simulation_game_data.js";
import { ControlEvent } from "../nova_plugin/core/index.js";
import { AnalogControlState } from "../nova_plugin/player/index.js";
import {
    CapturedShip, HailAction, StellarSetString,
} from "../nova_plugin/encounters/index.js";
import { EscortAction, FighterRefund } from "../nova_plugin/escorts/index.js";
import {
    AbortedMission, AcceptedMission, MissionSetString, NebulaExplored,
    RefusedMission,
} from "../nova_plugin/missions/index.js";
import { resetMostRecentlyActivatedRank } from "../nova_plugin/ncb/index.js";
import { makeSystem } from "../nova_plugin/make_system.js";
import { resetWarnThrottle } from "../common/log_throttle.js";
import { SimulationBridgeHost } from "./simulation_bridge_host.js";
import { StepResult } from "./simulation_bridge_api.js";
import { SimulationFrame } from "./simulation_frame.js";
import { BrowserSimulationBridgeWorkerApi, BrowserWorkerRoomState, KeptSimulationWorkerApi } from "./simulation_bridge_browser_worker.js";
import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import { WorkerRoomCommunicator } from "./worker_room_communicator.js";
import { Subject } from "rxjs";
import type { CoreDifference } from "../rust_engine/comparing_core.js";
import { engineCore, ENGINE_START_LIMIT_MS, EngineRequest, WorkerEngine } from "./engine_cores.js";
import type { SimulationCoreFactory } from "./simulation_core.js";
import type { DataDeclaration } from "./rollback_protocol.js";

class BrowserSimulationBridgeHost implements BrowserSimulationBridgeWorkerApi {
    private bridge?: SimulationBridgeHost;
    private world?: Awaited<ReturnType<typeof makeSystem>>;
    private communicator?: WorkerRoomCommunicator;
    // Room traffic forwarded before init finishes (the main thread
    // subscribes before calling init, so joinRoom's catch-up reply is
    // not dropped). Replayed once the communicator and bridge exist.
    private pendingRoomState: BrowserWorkerRoomState[] = [];
    private pendingRoomMessages: [string, unknown][] = [];
    /** What the other players sent directly (client/direct_connections.ts). */
    private readonly direct = new Subject<{ source: string, bytes: Uint8Array }>();
    private directOpen = false;
    /** It plays the system on the engine that was asked for. */
    private onEngine = false;
    /** Of what the page gave it to call (Comlink.proxy). */
    private calls: unknown[] = [];

    constructor(private readonly engine?: WorkerEngine) { }

    async init(args: {
        systemId: string;
        roomState: BrowserWorkerRoomState;
        initialSpeedVote?: { wantFast: boolean, inSpace: boolean };
        /** False: shots reach the display as entities (DEBUG_FLAGS
         * .projectileEntities), not on the packed lane. */
        packProjectiles?: boolean;
        initialLeadMs?: number;
        gameDataSeed?: GameDataSeed;
        gameDataSeedBytes?: ArrayBuffer;
        dataDeclaration?: DataDeclaration;
        engine?: EngineRequest;
    },
        sendMessage: (message: unknown, destination?: string | Set<string>) => void | Promise<void>,
        sendDirect?: (bytes: Uint8Array) => void | Promise<void>,
        engineDifference?: (difference: CoreDifference) => void | Promise<void>,
    ) {
        this.calls = [sendMessage, sendDirect, engineDifference];
        // A fresh cache per system entry; the main thread may hand it the
        // destination's genesis data so makeSystem below finds it warm
        // (#370). Only the timing of the cache changes, never its values.
        const seed = args.gameDataSeedBytes
            ? decodeGameDataSeed(args.gameDataSeedBytes)
            : args.gameDataSeed;
        const simulationGameData = new SimulationGameData('', undefined,
            { seed });
        const makeWorld = () => makeSystem(args.systemId, simulationGameData, 'worker');
        let world = await makeWorld();
        const communicator = new WorkerRoomCommunicator(sendMessage, args.roomState);
        // Pure input-driven multiplayer: no delta-sync plugin. The world
        // evolves only from the deterministic genesis plus the room's
        // tick-stamped input records.
        world.resources.set(CommunicatorResource, communicator);

        const makeBridge = (makeCore?: SimulationCoreFactory) =>
            new SimulationBridgeHost(world, simulationGameData, {
                ...(makeCore ? {
                    makeCore, convictions: this.engine?.convictions,
                    onLeftConvicted: report => { void engineDifference?.(report); },
                } : {}),
                initialSpeedVote: args.initialSpeedVote,
                packProjectiles: args.packProjectiles ?? true,
                initialLeadMs: args.initialLeadMs,
                dataDeclaration: args.dataDeclaration,
                ...(sendDirect ? {
                    directLink: {
                        open: () => this.directOpen,
                        send: bytes => { void sendDirect(bytes); },
                        received: this.direct,
                    },
                } : {}),
            });
        let engineRefusal: string | undefined;
        if (args.engine) {
            const engine = await engineCore(args.engine, world, makeWorld,
                difference => { void engineDifference?.(difference); },
                ENGINE_START_LIMIT_MS, this.engine);
            if (engine.makeCore) {
                try {
                    this.bridge = makeBridge(engine.makeCore);
                } catch (e) {
                    console.error('The Rust engine was not taken:', e);
                    engineRefusal = 'The Rust engine failed to start';
                    // Whatever was done to this one.
                    world = await makeWorld();
                    world.resources.set(CommunicatorResource, communicator);
                }
            } else {
                engineRefusal = engine.refusal;
            }
        }
        this.bridge ??= makeBridge();
        this.world = world;
        this.communicator = communicator;
        // Replay buffered traffic now that the bridge is subscribed —
        // the catch-up reply joinRoom waits for may already be here.
        for (const state of this.pendingRoomState) {
            communicator.updateRoomState(state);
        }
        this.pendingRoomState = [];
        for (const [source, message] of this.pendingRoomMessages) {
            communicator.receiveMessage(source, message);
        }
        this.pendingRoomMessages = [];
        // Join the room's shared timeline by replaying its input log.
        // joinRequest carries initialSpeedVote atomically so a joiner with
        // Caps Lock already on never momentarily drops a 2x room to 1x (#371).
        await this.bridge.joinRoom();
        const joinRefusal = this.bridge.joinRefusal;
        if (joinRefusal !== undefined) {
            // The relay will not have this peer (its game data differs
            // from the room's, docs/byo_data.md): stop listening to the
            // room and play on alone rather than apply the inputs of a
            // room whose data this world does not have.
            communicator.detach();
        }
        engineRefusal ??= this.bridge.coreRefusal;
        this.onEngine = args.engine !== undefined && engineRefusal === undefined;
        return {
            ...(joinRefusal !== undefined ? { joinRefusal } : {}),
            ...(engineRefusal !== undefined ? { engineRefusal } : {}),
        };
    }

    async updateRoomState(state: BrowserWorkerRoomState) {
        if (!this.communicator) {
            this.pendingRoomState.push(state);
            return;
        }
        this.communicator.updateRoomState(state);
    }

    async receiveRoomMessage(source: string, message: unknown) {
        if (!this.communicator) {
            this.pendingRoomMessages.push([source, message]);
            return;
        }
        this.communicator.receiveMessage(source, message);
    }

    async receiveDirect(source: string, bytes: Uint8Array) {
        this.direct.next({ source, bytes });
    }

    async setDirectOpen(open: boolean) {
        this.directOpen = open;
    }

    async controlEvents(events: ControlEvent[]) {
        this.requireBridge().controlEvents(events);
    }

    async analogControl(control: AnalogControlState) {
        this.requireBridge().analogControl(control);
    }

    async setTarget(target: string | null) {
        this.requireBridge().setTarget(target);
    }

    async setPlanetTarget(target: string | null) {
        this.requireBridge().setPlanetTarget(target);
    }

    async autopilot(target: string | null) {
        this.requireBridge().autopilot(target);
    }

    async setTurretAim(accurate: boolean) {
        this.requireBridge().setTurretAim(accurate);
    }

    async jettisonCargo() {
        this.requireBridge().jettisonCargo();
    }

    async hail(action: HailAction) {
        this.requireBridge().hail(action);
    }

    async escortAction(action: EscortAction) {
        await this.requireBridge().escortAction(action);
    }

    async refundFighter(refund: FighterRefund) {
        await this.requireBridge().refundFighter(refund);
    }

    async acceptMission(accepted: AcceptedMission) {
        await this.requireBridge().acceptMission(accepted);
    }

    async refuseMission(refused: RefusedMission) {
        await this.requireBridge().refuseMission(refused);
    }

    async abortMission(aborted: AbortedMission) {
        await this.requireBridge().abortMission(aborted);
    }

    async captureShip(capture: CapturedShip) {
        await this.requireBridge().captureShip(capture);
    }

    async stellarSetString(record: StellarSetString) {
        await this.requireBridge().stellarSetString(record);
    }

    async missionSetString(record: MissionSetString) {
        await this.requireBridge().missionSetString(record);
    }

    async nebulaExplored(record: NebulaExplored) {
        await this.requireBridge().nebulaExplored(record);
    }

    async step(count?: number) {
        const bridge = this.requireBridge();
        const start = performance.now();
        bridge.step(count);
        return performance.now() - start;
    }

    async stepAndSnapshot(count?: number): Promise<StepResult> {
        const result = this.requireBridge().stepAndSnapshot(count);
        const packed = result.frame.packedProjectiles;
        if (packed && packed.data.byteLength > 0) {
            return Comlink.transfer(result, [packed.data.buffer]);
        }
        return result;
    }

    async catchUpToRoomClock() {
        return await this.requireBridge().catchUpToRoomClock();
    }

    async snapshot(): Promise<SimulationFrame> {
        const frame = this.requireBridge().snapshot();
        const packed = frame.packedProjectiles;
        if (packed && packed.data.byteLength > 0) {
            return Comlink.transfer(frame, [packed.data.buffer]);
        }
        return frame;
    }

    async addEntity(uuid: string, entity: EncodedEntity) {
        await this.requireBridge().addEntity(uuid, entity);
    }

    async removeEntity(uuid: string) {
        this.requireBridge().removeEntity(uuid);
    }

    async setPlayerJumpRoute(route: string[]) {
        this.requireBridge().setPlayerJumpRoute(route);
    }

    async setSpeedVote(wantFast: boolean, inSpace: boolean) {
        this.requireBridge().setSpeedVote(wantFast, inSpace);
    }

    async spawnNpc(shipId: string) {
        await this.requireBridge().spawnNpc(shipId);
    }

    async spawnNpcsAcrossSystem(shipIds: readonly string[]) {
        await this.requireBridge().spawnNpcsAcrossSystem(shipIds);
    }

    async rewind(ticks: number) {
        return this.requireBridge().rewind(ticks);
    }

    async resync() {
        return this.requireBridge().resync();
    }

    async status() {
        return {
            ...this.requireBridge().status(),
            logs: [...workerLogs],
        };
    }

    async entityHashes() {
        return this.requireBridge().entityHashes();
    }

    async perfCounters() {
        return this.requireBridge().perfCounters();
    }

    /**
     * The page has left the system. Nothing is played, heard or sent any more,
     * whatever is still under way here. True if the engine can have another.
     */
    close(): boolean {
        const sound = this.bridge?.close() === true && this.onEngine;
        this.communicator?.close();
        for (const call of this.calls) {
            (call as Partial<Comlink.ProxyMethods> | undefined)?.[Comlink.releaseProxy]?.();
        }
        this.calls = [];
        return sound;
    }

    private requireBridge() {
        if (!this.bridge) {
            throw new Error("Simulation worker has not been initialized");
        }
        return this.bridge;
    }

    private requireWorld() {
        if (!this.world) {
            throw new Error("Simulation worker has not been initialized");
        }
        return this.world;
    }

    private requireCommunicator() {
        if (!this.communicator) {
            throw new Error("Simulation worker has not been initialized");
        }
        return this.communicator;
    }
}

/**
 * What the worker itself answers: a page on the standard engine has it play its
 * one system (init). A page on the Rust engine keeps the worker, and each system
 * is played by a host of its own behind a channel of its own
 * (client/kept_worker.ts).
 *
 * What outlives a system in a kept worker is what its modules hold, all listed
 * in worker_module_state_test.ts, and the engine (rust_engine/rust_core.ts).
 */
class SimulationWorker extends BrowserSimulationBridgeHost implements KeptSimulationWorkerApi {
    private readonly kept = new WorkerEngine();
    private system?: { readonly host: BrowserSimulationBridgeHost, readonly channel: MessagePort };

    async prepare(engine: Pick<EngineRequest, 'module' | 'tables'>) {
        await this.kept.start(engine);
    }

    async openSystem(channel: MessagePort) {
        if (this.system) {
            await this.leaveSystem();
        }
        const host = new BrowserSimulationBridgeHost(this.kept);
        this.system = { host, channel };
        Comlink.expose(host, channel);
    }

    async leaveSystem(): Promise<boolean> {
        const { system } = this;
        this.system = undefined;
        system?.channel.close();
        const sound = system === undefined || system.host.close();
        // As a new worker has them.
        workerLogs.length = 0;
        resetWarnThrottle();
        resetMostRecentlyActivatedRank();
        clearSimulationGameDataCache();
        return sound;
    }
}

Comlink.expose(new SimulationWorker());
