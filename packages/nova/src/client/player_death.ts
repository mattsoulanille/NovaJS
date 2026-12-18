/**
 * ============================================================================
 * The local player's death with "Respawn after death" off
 * ============================================================================
 *
 * NovaJS respawns a destroyed player ship; the Enhancements toggle
 * "Respawn after death" (enhancements.ts `enhRespawn`, default ON) turns
 * that off, and the death then ends the pilot's game the way the
 * original's does (reference "The player's death (death)"):
 *
 *  1. The killing hit: "Ship destroyed." on the status line (display/
 *     status_message_plugin.ts ShowShipDestroyedMessage, shown with
 *     respawn on too) and the explosion. From this moment NOTHING is
 *     saved (PlayerPersistence.endGame): the pilot stays as its last save
 *     left it, so with "Open pilots at their last departure" on (the
 *     default) reopening it lands at its last departure, as the
 *     original's untouched pilot file does.
 *  2. The explosion ends (DeathEvent): the ship leaves the world on every
 *     peer (ship/death_plugin.ts PlayerDeathSystem reads the synced
 *     NoRespawn marker, nova_plugin/player/respawn.ts). The view holds
 *     where it was for {@link PLAYER_KILLED_TITLE_DELAY_MS}.
 *  3. Then {@link playerKilled} fires and the title flow (title/
 *     title_flow.ts) tears the session down WITHOUT saving (leaving the
 *     room, which takes the dead player's escorts with it for every
 *     other peer: communication/peer_departure.ts), unloads the pilot,
 *     and shows the title with no pilot loaded and "<pilot> has been
 *     killed". Escape during the hold goes there at once.
 *
 * A death may leave something to READ (setDeathEpilogue: a bomb's dësc,
 * display/bomb_display_plugin.ts). It comes at the end of the hold, before
 * the title, which waits for it to be closed ("its dësc in a box with Okay
 * about 5 s later ... after Okay the title", reference "Paint, bombs, ...",
 * wave 55). A ship that respawns shows it as it does: there is no title to
 * hold back.
 *
 * Whether a death ends the game is read off the ship (the marker the
 * insertion stamped from the toggle), not off the live toggle, so the
 * client follows exactly what the simulation did.
 */
import type { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { endsGameOnDeath } from '../nova_plugin/player/index.js';
import {
    ArmorComponent, armorFullyRestored, DeathEvent, ZeroArmorEvent,
} from '../nova_plugin/ship/index.js';
import { localPlayerShipUuid } from './fleet_ledger.js';
import type { PlayerPersistence } from './player_save.js';

/**
 * How long the view holds after the death sequence ends before the title
 * comes: the original's title came 5.8 s after "Ship destroyed." with
 * the Shuttle's DeathDelay of 25 frames (0.83 s), so about 5 s after the
 * explosion's end (reference "The player's death (death)"; one sample,
 * wave 37's 5.3 s from the hit on another hull agrees).
 */
export const PLAYER_KILLED_TITLE_DELAY_MS = 5000;

/**
 * The title's no-pilot line after a death: the pilot's name and stock
 * STR# 2002 0-based 276 "has been killed", verbatim (reference "The
 * player's death (death)": "novaref-death has been killed").
 */
export function killedLine(pilotName: string): string {
    return `${pilotName} has been killed`;
}

/** Fires when the hold after a game-ending death is over. */
export const playerKilled = new Subject<void>();

/** A game-ending death on its way to the title: the hold's timer, then the
 * epilogue. A new object each time, so a cancelled one cannot finish. */
let pending: { timer: ReturnType<typeof setTimeout> } | undefined;

/** What the death under way leaves to read; see the module comment. */
let epilogue: (() => Promise<void>) | undefined;

/**
 * Sets what the local player's death, already under way, leaves to read:
 * `show` is run once, when the death is over, and resolves when the player
 * has closed it.
 */
export function setDeathEpilogue(show: () => Promise<void>): void {
    epilogue = show;
}

/** Shows the epilogue, if there is one, and forgets it. Never rejects. */
async function showEpilogue(): Promise<void> {
    const show = epilogue;
    epilogue = undefined;
    try {
        await show?.();
    } catch (e) {
        console.warn('The text after a death failed:', e);
    }
}

/** Whether a game-ending death is holding the view before the title. */
export function playerKillPending(): boolean {
    return pending !== undefined;
}

/** Drops a pending hold (the session is ending some other way). */
export function cancelPlayerKill(): void {
    clearTimeout(pending?.timer);
    pending = undefined;
    epilogue = undefined;
}

/** The hold is over: the epilogue, if any, then the title. */
function finishKill(): void {
    if (!epilogue) {
        pending = undefined;
        playerKilled.next();
        return;
    }
    const mine = pending;
    void showEpilogue().then(() => {
        if (pending === mine) {
            pending = undefined;
            playerKilled.next();
        }
    });
}

/**
 * Watches one display world for the local player's game-ending death
 * (see the module comment). Returns the unsubscribe.
 */
export function watchPlayerDeath(world: World, saves: PlayerPersistence,
    holdMs = PLAYER_KILLED_TITLE_DELAY_MS): () => void {
    /** The local ship, if `entities` names it. */
    const localIn = (entities: readonly (string | { uuid: string })[]
        | undefined) => {
        const local = localPlayerShipUuid(world);
        if (local === undefined) {
            return undefined;
        }
        const named = (entities ?? []).some(target =>
            (typeof target === 'string' ? target : target.uuid) === local);
        return named ? world.entities.get(local) : undefined;
    };
    const finalDeathOf = (entities: Parameters<typeof localIn>[0]) => {
        const ship = localIn(entities);
        return ship && endsGameOnDeath(ship) ? ship : undefined;
    };
    const zeroArmor = world.events.get(ZeroArmorEvent).subscribe(
        ({ entities }) => {
            const ship = finalDeathOf(entities);
            if (ship && !armorFullyRestored(
                ship.components.get(ArmorComponent))) {
                saves.endGame();
            }
        });
    const death = world.events.get(DeathEvent).subscribe(({ entities }) => {
        if (!finalDeathOf(entities)) {
            if (localIn(entities)) {
                void showEpilogue();
            }
            return;
        }
        saves.endGame();
        pending ??= { timer: setTimeout(finishKill, holdMs) };
    });
    return () => {
        zeroArmor.unsubscribe();
        death.unsubscribe();
    };
}
