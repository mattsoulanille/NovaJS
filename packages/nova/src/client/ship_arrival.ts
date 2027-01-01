/**
 * ============================================================================
 * An exit in the moment of an arrival waits for the ship (#523)
 * ============================================================================
 *
 * A system is published (`inSpace`) before its picture holds the player's
 * ship: the frames that bring the ship in are applied on the next ticker
 * frame (client/frame_pump.ts beginLiveSystem), or come later still from the
 * simulation. Between systems there is no world at all. A save has nothing
 * to read in those moments, and writes nothing; an exit to the title used to
 * take that for an answer, so the save before the journey stood and the
 * whole of it was undone: date, system, credits, cargo, missions.
 *
 * So the exit waits for the ship. It waits for the SHIP IN THE DISPLAY
 * WORLD, which every save in flight is read from, rather than writing a save
 * from the entity the journey carried: that entity knows nothing of what the
 * simulation did with it since (the rounds refunded to a bay, the escorts
 * that went in beside it), and a second way to build a save is a second way
 * to get it wrong. The game runs on meanwhile, so the wait is a frame or two
 * after a jump, and what is left of the way through a gate or wormhole.
 *
 * It always ends: when there is no ship to wait for (docked, stranded, sync
 * lost, a game-ending death), and after EXIT_SHIP_WAIT_MS whatever happens
 * (a server that has gone silent). The exit then goes on as it always did,
 * with the last save standing, and says so in the console.
 *
 * Client-local: nothing here touches simulation state.
 */
import { ClientState, liveSystem } from './client_state.js';
import { getPlayerShipEntity } from './fleet_ledger.js';
import type { ClientRuntime } from './runtime.js';

/**
 * How long an exit waits for the ship, at most. An arrival's first picture
 * takes up to about a second on a slow machine, a wormhole's whole journey
 * a second or two; a player who pressed Escape on a dead connection should
 * not sit in front of it for the 20 s a transit may take to give up
 * (SERVER_PEER_TIMEOUT_MS).
 */
export const EXIT_SHIP_WAIT_MS = 5000;
const POLL_MS = 5;

/**
 * Whether the player's ship is on its way into the display world: the
 * system is up without it, or the player is between systems. Not while
 * docked (the client holds the ship then, and saves read it there).
 */
export function shipOnItsWay(state: ClientState): boolean {
    switch (state.kind) {
        case 'transit':
            return true;
        case 'inSpace':
            return getPlayerShipEntity(state.system.world) === undefined;
        default:
            return false;
    }
}

/**
 * Resolves once the ship is there to be saved, or there is none to wait for,
 * or `limitMs` has passed. Never rejects.
 */
export async function waitForPlayerShip(
    { state, saves }: Pick<ClientRuntime, 'state' | 'saves'>,
    limitMs = EXIT_SHIP_WAIT_MS): Promise<void> {
    const deadline = performance.now() + limitMs;
    for (;;) {
        // What has arrived and only waits for the next ticker frame.
        saves.takeUpArrival();
        if (saves.gameEnded || !shipOnItsWay(state.state)) {
            return;
        }
        if (performance.now() >= deadline) {
            const where = liveSystem(state.state)?.systemId
                ?? 'the next system';
            console.warn('Leaving the game: the player\'s ship never came '
                + `into ${where}; the last save stands.`);
            return;
        }
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
}
