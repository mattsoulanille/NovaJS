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
    decodeGameDataSeed, GameDataSeed, SimulationGameData,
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
import { makeSystem } from "../nova_plugin/make_system.js";
import { SimulationBridgeHost } from "./simulation_bridge_host.js";
import { StepResult } from "./simulation_bridge_api.js";
import { SimulationFrame } from "./simulation_frame.js";
import { PackedFrames } from "./packed_frames.js";
import { BrowserSimulationBridgeWorkerApi, BrowserWorkerRoomState } from "./simulation_bridge_browser_worker.js";
import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import { joinOrPlayAlone, WorkerRoomCommunicator } from "./worker_room_communicator.js";
import { Subject } from "rxjs";
import type { DataDeclaration } from "./rollback_protocol.js";

/** What of a frame goes to the page without a copy. */
function frameBuffers({ packedProjectiles, packedChanges }: SimulationFrame): ArrayBuffer[] {
    return [packedProjectiles?.data.buffer, packedChanges?.numbers.buffer]
        .filter((buffer): buffer is ArrayBuffer => buffer !== undefined && buffer.byteLength > 0);
}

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
    private frames?: PackedFrames;

    async init(args: {
        systemId: string;
        roomState: BrowserWorkerRoomState;
        initialSpeedVote?: { wantFast: boolean, inSpace: boolean };
        /** False: shots reach the display as entities (DEBUG_FLAGS
         * .projectileEntities), not on the packed lane. */
        packProjectiles?: boolean;
        packChanges?: boolean;
        initialLeadMs?: number;
        gameDataSeed?: GameDataSeed;
        gameDataSeedBytes?: ArrayBuffer;
        dataDeclaration?: DataDeclaration;
    },
        sendMessage: (message: unknown, destination?: string | Set<string>) => void | Promise<void>,
        sendDirect?: (bytes: Uint8Array) => void | Promise<void>,
    ) {
        // A fresh cache per system entry; the main thread may hand it the
        // destination's genesis data so makeSystem below finds it warm
        // (#370). Only the timing of the cache changes, never its values.
        const seed = args.gameDataSeedBytes
            ? decodeGameDataSeed(args.gameDataSeedBytes)
            : args.gameDataSeed;
        const simulationGameData = new SimulationGameData('', undefined,
            { seed });
        const world = await makeSystem(args.systemId, simulationGameData, 'worker');
        const communicator = new WorkerRoomCommunicator(sendMessage, args.roomState);
        // Pure input-driven multiplayer: no delta-sync plugin. The world
        // evolves only from the deterministic genesis plus the room's
        // tick-stamped input records.
        world.resources.set(CommunicatorResource, communicator);

        this.world = world;
        this.communicator = communicator;
        this.bridge = new SimulationBridgeHost(world, simulationGameData, {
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
        this.frames = new PackedFrames(this.bridge, args.packChanges ?? false);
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
        return joinOrPlayAlone(this.bridge, communicator);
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
        const result = this.requireFrames().stepAndSnapshot(count);
        return Comlink.transfer(result, frameBuffers(result.frame));
    }

    async catchUpToRoomClock() {
        return await this.requireBridge().catchUpToRoomClock();
    }

    async snapshot(): Promise<SimulationFrame> {
        const frame = this.requireFrames().snapshot();
        return Comlink.transfer(frame, frameBuffers(frame));
    }

    async completeSnapshot(): Promise<SimulationFrame> {
        const frame = this.requireFrames().completeSnapshot();
        return Comlink.transfer(frame, frameBuffers(frame));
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

    private requireBridge() {
        if (!this.bridge) {
            throw new Error("Simulation worker has not been initialized");
        }
        return this.bridge;
    }

    private requireFrames() {
        if (!this.frames) {
            throw new Error("Simulation worker has not been initialized");
        }
        return this.frames;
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

Comlink.expose(new BrowserSimulationBridgeHost());
