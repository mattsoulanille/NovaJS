import * as Comlink from "comlink";
import { Serializer } from "nova_ecs/plugins/serializer_plugin";
import { AsyncSimulationBridgeClient } from "./async_simulation_bridge_client.js";
import { AsyncSimulationBridgeHostApi, StepResult } from "./simulation_bridge_api.js";
import type { WorkerRoomState } from "./worker_room_communicator.js";
import type { GameDataSeed } from "../client/gamedata/simulation_game_data.js";
import type { CoreDifference } from "../rust_engine/comparing_core.js";
import type { EngineRequest } from "./engine_cores.js";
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
            /** Another engine is to play the system (engine_cores.ts). */
            engine?: EngineRequest,
        },
        sendMessage: (message: unknown, destination?: string | Set<string>) => void | Promise<void>,
        /** Sends an input record to the players connected directly (#420,
         * client/direct_connections.ts). Called only while
         * `setDirectOpen(true)` stands. */
        sendDirect?: (bytes: Uint8Array) => void | Promise<void>,
        /** `engine` is 'both', and the two differed (comparing_core.ts), or the
         * room convicted this page twice (convictions.ts). */
        engineDifference?: (difference: CoreDifference) => void | Promise<void>,
    ): Promise<{
        joinRefusal?: string,
        /** Why the standard engine plays, though `engine` was asked for. */
        engineRefusal?: string,
    }>;
    updateRoomState(state: BrowserWorkerRoomState): Promise<void>;
    receiveRoomMessage(source: string, message: unknown): Promise<void>;
    /** An input record another player sent directly, as it arrived. A path
     * of its own: it is not a room message, which only the server sends. */
    receiveDirect(source: string, bytes: Uint8Array): Promise<void>;
    /** Whether any direct connection is open. */
    setDirectOpen(open: boolean): Promise<void>;
    stepAndSnapshot(count?: number): Promise<StepResult>;
}

/** What a worker answers that is kept from system to system
 * (client/kept_worker.ts). */
export interface KeptSimulationWorkerApi {
    /** Starts the engine before there is a system for it. */
    prepare(engine: Pick<EngineRequest, 'module' | 'tables'>): Promise<void>;
    /** The next system's BrowserSimulationBridgeWorkerApi is at the other end
     * of `channel`. Whatever was played before is left first. */
    openSystem(channel: MessagePort): Promise<void>;
    /** Closes what is played. False: the worker is not to be used again. */
    leaveSystem(): Promise<boolean>;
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
