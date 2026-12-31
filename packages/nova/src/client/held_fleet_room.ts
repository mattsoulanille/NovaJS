/**
 * The client's held fleet follows the ROOM (#501), as it follows the
 * connection (identity.ts).
 *
 * A landing is not a crossing (pilot/transition_prep.ts): the ship lifts off
 * back into the world it left, and nothing on it is touched. Unless that
 * world is gone: a server restarted while the pilot was docked runs a new
 * room of the system, whose clock starts at zero and whose ships have the
 * old one's names. The host says which room its frames come from
 * (SimulationFrame `timeline`); when that changes, what the client holds out
 * of the world is taken off the old room's clock and names, before anything
 * can lift off into the new one. (A lift-off already under way is the
 * host's: simulation_bridge_host.ts enterNewRoom.)
 */
import type { World } from 'nova_ecs/world';
import { SimulationTimeResource } from '../display/simulation_time.js';
import {
    clearStaleReferences, leaveRestartedRoom,
} from '../nova_plugin/pilot/index.js';
import { ClientState, dockedShip } from './client_state.js';
import type { FleetLedger } from './fleet_ledger.js';
import { heldFleetEntities } from './identity.js';

export class HeldFleetRoom {
    /** The room each display world was last fed from. */
    private readonly rooms = new WeakMap<World, string>();
    /** The simulation's time as the last frame left it. */
    private leftAt?: number;

    /** Before a frame is applied: it brings the new room's time. */
    beforeFrame(display: World): void {
        this.leftAt = display.resources.get(SimulationTimeResource)?.time;
    }

    /** After it: the ledger has booked what the frame removed. */
    afterFrame(display: World, timeline: string | undefined,
        state: ClientState, fleet: FleetLedger): void {
        if (timeline === undefined) {
            return;
        }
        const before = this.rooms.get(display);
        this.rooms.set(display, timeline);
        if (before === undefined || before === timeline) {
            return;
        }
        const docked = dockedShip(state)?.uuid;
        const held = new Set([
            ...docked !== undefined ? [docked] : [],
            ...fleet.rosters.flatMap(roster => roster.map(({ uuid }) => uuid)),
        ]);
        for (const entity of heldFleetEntities(state, fleet)) {
            clearStaleReferences(entity, held);
            leaveRestartedRoom(entity, this.leftAt);
        }
    }
}
