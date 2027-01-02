import * as Comlink from "comlink";
import { Serializer } from "nova_ecs/plugins/serializer_plugin";
import { AsyncSimulationBridgeClient } from "./async_simulation_bridge_client.js";
import { AsyncSimulationBridgeHostApi, StepResult } from "./simulation_bridge_api.js";
import { SimulationFrame } from "./simulation_frame.js";
import type { WorkerRoomState } from "./worker_room_communicator.js";
import type { GameDataSeed } from "../client/gamedata/simulation_game_data.js";
import type { DataDeclaration } from "./rollback_protocol.js";


/** What the main thread forwards (worker_room_communicator.ts). */
export type BrowserWorkerRoomState = WorkerRoomState;

export interface BrowserSimulationBridgeWorkerApi extends AsyncSimulationBridgeHostApi {
    init(
        args: {
            systemId: string,
            roomState: BrowserWorkerRoomState,
            initialSpeedVote?: { wantFast: boolean, inSpace: boolean },
            packProjectiles?: boolean,
            /** The page can read SimulationFrame.packedChanges. One of an older
             * build does not say so (packed_frames.ts). */
            packChanges?: boolean,
            /** The send-ahead lead of this peer's last system
             * (send_lead.ts): where the new one starts. */
            initialLeadMs?: number,
            /**
             * Game data the worker's fresh SimulationGameData starts
             * with: the destination's genesis data from the main
             * thread's caches, so the worker's makeSystem need not
             * fetch it again (#370; see GameDataSeed).
             */
            gameDataSeed?: GameDataSeed,
            /**
             * Pre-encoded UTF-8 JSON bytes of {@link GameDataSeed}, transferred
             * zero-copy so the main thread avoids structured-cloning the seed
             * object graph. Takes precedence over `gameDataSeed` when present.
             */
            gameDataSeedBytes?: ArrayBuffer,
            /** This peer's game data, declared on its joinRequest
             * (bring-your-own data, docs/byo_data.md). */
            dataDeclaration?: DataDeclaration,
        },
        sendMessage: (message: unknown, destination?: string | Set<string>) => void | Promise<void>,
        /** Sends an input record to the players connected directly (#420,
         * client/direct_connections.ts). Called only while
         * `setDirectOpen(true)` stands. */
        sendDirect?: (bytes: Uint8Array) => void | Promise<void>,
    ): Promise<{ joinRefusal?: string }>;
    updateRoomState(state: BrowserWorkerRoomState): Promise<void>;
    receiveRoomMessage(source: string, message: unknown): Promise<void>;
    /** An input record another player sent directly, as it arrived. A path
     * of its own: it is not a room message, which only the server sends. */
    receiveDirect(source: string, bytes: Uint8Array): Promise<void>;
    /** Whether any direct connection is open. */
    setDirectOpen(open: boolean): Promise<void>;
    stepAndSnapshot(count?: number): Promise<StepResult>;
    /** A snapshot with every entity in full (SimulationFrame.complete), for a
     * page that lacks a frame. */
    completeSnapshot(): Promise<SimulationFrame>;
}

export function makeBrowserSimulationBridgeClient(worker: Worker, serializer: Serializer) {
    const host = Comlink.wrap<BrowserSimulationBridgeWorkerApi>(worker);
    return {
        host,
        client: new AsyncSimulationBridgeClient(
            host,
            serializer,
            async () => {
                worker.terminate();
            },
        ),
    };
}
