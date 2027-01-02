/**
 * The context the client modules share: the page-lifetime services
 * browser.ts constructs once (the PIXI app, the game data, the socket
 * and its rooms), the client state machine, and the per-session objects
 * the game session installs (the autopilot). Handed to every module as
 * `runtime` rather than reached through module-level variables, so a
 * module's dependencies are visible in its signature and a spec can hand
 * it a fake.
 *
 * Client-local: nothing here touches simulation state.
 */
import type { World } from 'nova_ecs/world';
import type * as PIXI from 'pixi.js';
import type { Subject } from 'rxjs';
import type { AutopilotClient } from '../autopilot.js';
import type { CommunicatorClient } from '../communication/communicator_client.js';
import type { MultiRoom } from '../communication/multi_room_communicator.js';
import {
    SimulationBridgeClosedError,
} from '../communication/async_simulation_bridge_client.js';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import type {
    GateDestinationResolver,
} from '../nova_plugin/travel/index.js';
import type { DisplayAssetData } from './gamedata/display_asset_data.js';
import type { SimulationGameData } from './gamedata/simulation_game_data.js';
import type { CapsLockTracker } from './caps_lock.js';
import type { ClientStateSlot } from './client_state.js';
import type { EngineSwitch } from './engine_switch.js';
import type { FleetLedger } from './fleet_ledger.js';
import type { LostTransferWatch } from './lost_transfer.js';
import type { NextHopPrefetch } from './next_hop_prefetch.js';
import type { PlayerPersistence } from './player_save.js';
import type { SessionTransitions } from './session_transitions.js';
import type { RoomKeys } from './room_keys.js';

export interface ClientRuntime {
    readonly app: PIXI.Application;
    readonly gameData: SimulationGameData;
    readonly displayAssetData: DisplayAssetData;
    readonly communicator: CommunicatorClient;
    readonly multiRoom: MultiRoom;
    readonly gateDestinations: GateDestinationResolver;
    /** The control-event stream the display worlds subscribe to. */
    readonly controlsSubject: Subject<ControlEvent>;
    /** The session generations every transition runs under (issue #30). */
    readonly transitions: SessionTransitions;
    /** Where the player is. */
    readonly state: ClientStateSlot;
    /** The escort rosters and the rest of the fleet bookkeeping. */
    readonly fleet: FleetLedger;
    /** Saves and pilot-history checkpoints. */
    readonly saves: PlayerPersistence;
    /** Page-lifetime Caps Lock state tracker for the room 2x speed vote (#371). */
    readonly capsLock: CapsLockTracker;
    /**
     * Whether this page collects performance stats at all: the server's
     * `ClientConfig.perfStats` (false on a production server, which has
     * no route for them). False: no sampler, no per-frame hooks, no
     * sends, and no "Send performance stats" preference.
     */
    readonly perfStats: boolean;
    /**
     * Pushes the current display scale into a freshly built display
     * world (or the live one when called with nothing): the UI layer's
     * transform, the DisplayScale resource, one ResizeEvent.
     */
    applyDisplayScale(world?: World): void;
    /** The session's handle on the simulation's landing autopilot, while
     * a game session is open. */
    autopilot?: AutopilotClient;
    /** The session's watch for the player's ship leaving the world with no
     * event to say why (client/lost_transfer.ts). */
    lostTransfers?: LostTransferWatch;
    /**
     * The session's one-jump-ahead warm-up (client/next_hop_prefetch.ts):
     * the frame pump reports the player's next hop to it, and a system
     * entry asks it for the sim worker's seed.
     */
    nextHopPrefetch?: NextHopPrefetch;
    /**
     * The send-ahead lead the live system's simulation last ran at
     * (communication/send_lead.ts): what this peer's connection needs,
     * which the next system's worker starts from.
     */
    sendLeadMs?: number;
    /** Which room a system entry joins (bring-your-own data, room_keys.ts). */
    roomKeys?: RoomKeys;
    /** The page asked for another engine (engine_switch.ts). Undefined: it
     * plays on the standard one, and nothing here has to do with another. */
    readonly engine?: EngineSwitch;
}

/**
 * How long a transition waits for the destination room's server peer
 * before giving up and recovering the ship (issue #72). A room join
 * normally completes well inside a second; the bound only matters when
 * the socket drops mid-transition, where waiting forever left the white
 * screen up for good with the escort batch held in a local.
 */
export const SERVER_PEER_TIMEOUT_MS = 20_000;

/**
 * A bridge call whose result nobody waits for (a keypress, a touch
 * release, an autopilot cancel). Rejecting because the bridge closed
 * under it is the ordinary consequence of a transition taking the
 * bridge away mid-call, and is silent; anything else is logged rather
 * than surfacing as an unhandled rejection (issue #71).
 */
export function sendToBridge(call: Promise<unknown> | undefined,
    what: string): void {
    call?.catch(e => {
        if (!(e instanceof SimulationBridgeClosedError)) {
            console.warn(`${what} failed:`, e);
        }
    });
}
