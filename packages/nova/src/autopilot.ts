import { World } from 'nova_ecs/world';
import {
    AutopilotComponent, ControlledByComponent, PlayerShipSelector,
} from './nova_plugin/player/index.js';

/**
 * The client's handle on the landing autopilot, which lives in the
 * SIMULATION (nova_plugin/travel/autopilot_plugin.ts): a tap on a planet
 * sends ONE `autopilot` input, and every peer's simulation flies the ship
 * there and lands it, with nothing sent per tick. The player's own
 * movement input ends it inside the simulation too (applyControlEvents /
 * applyAnalogControl), so the client has nothing to cancel on a key or a
 * stick; an explicit cancel() sends `autopilot` null.
 *
 * `active` / `destination` read the local player's ship in the DISPLAY
 * world (the sim's AutopilotComponent, mirrored by the frame stream). A
 * navigateTo counts as active at once, before the round trip shows it,
 * so a caller polling `active` right after it does not send it again.
 * Exposed as window.novaAutopilot for headless scripts.
 */
export class AutopilotClient {
    /** A navigateTo the display has not shown yet, and when it was sent. */
    private pending?: { target: string, at: number };

    constructor(
        private readonly send: (target: string | null) => void,
        private readonly view: () => {
            world: World | undefined, peerId: string | undefined,
        },
        private readonly now: () => number = () => performance.now(),
    ) { }

    /** How long (ms) a navigateTo counts as active before the display
     * shows it; past that the input was refused or already finished. */
    static readonly PENDING_MS = 2000;

    /** The autopilot's stellar on the local player's ship, as the display
     * world last saw it. */
    private shown(): string | undefined {
        const { world, peerId } = this.view();
        if (!world) {
            return undefined;
        }
        for (const entity of world.entities.values()) {
            const mine = peerId !== undefined
                ? entity.components.get(ControlledByComponent)?.peerId === peerId
                : entity.components.has(PlayerShipSelector);
            if (mine) {
                return entity.components.get(AutopilotComponent)?.target;
            }
        }
        return undefined;
    }

    /** Which stellar the autopilot is flying to, if any. */
    get destination(): string | undefined {
        const shown = this.shown();
        if (this.pending) {
            if (shown === this.pending.target
                || this.now() - this.pending.at > AutopilotClient.PENDING_MS) {
                this.pending = undefined;
            } else {
                return this.pending.target;
            }
        }
        return shown;
    }

    get active(): boolean {
        return this.destination !== undefined;
    }

    /** Fly to this stellar and land (the simulation selects it too). */
    navigateTo(stellarUuid: string) {
        this.pending = { target: stellarUuid, at: this.now() };
        this.send(stellarUuid);
    }

    /**
     * Forgets a navigateTo the display has not shown, sending nothing: a
     * new system's world (the crossing ended any autopilot in the
     * simulation, pilot/transition_prep.ts) or the session's end.
     */
    reset() {
        this.pending = undefined;
    }

    /** Stops the autopilot, if it is flying. */
    cancel() {
        const active = this.active;
        this.pending = undefined;
        if (active) {
            this.send(null);
        }
    }
}
