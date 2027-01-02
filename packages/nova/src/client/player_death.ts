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
 *     saved (PlayerPersistence.holdSavesForDeath, then endGame once the
 *     death is certain): the pilot stays as its last save left it, so
 *     with "Open pilots at their last departure" on (the default)
 *     reopening it lands at its last departure, as the original's
 *     untouched pilot file does. The hit can be a PREDICTION a rollback
 *     takes back (issue #428): the display then hears no retraction, so
 *     the hold is read off the display's state at each save (see
 *     `holding` in watchPlayerDeath) and lifts once the ship is plainly
 *     alive.
 *  2. The explosion ends (DeathEvent): the ship leaves the world on every
 *     peer (ship/death_plugin.ts PlayerDeathSystem reads the synced
 *     NoRespawn marker, nova_plugin/player/respawn.ts). The view holds
 *     where it was for {@link PLAYER_KILLED_TITLE_DELAY_MS}.
 *     A DeathEvent can be a prediction too: if the ship is back in the
 *     world when the hold ends, the death was taken back and the game
 *     goes on (finishKill).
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
import type { Entity } from 'nova_ecs/entity';
import type { World } from 'nova_ecs/world';
import { Subject } from 'rxjs';
import { endsGameOnDeath } from '../nova_plugin/player/index.js';
import { SimulationTimeResource } from '../display/simulation_time.js';
import {
    ArmorComponent, armorFullyRestored, DeathEvent, ShipDataComponent,
    ZeroArmorEvent,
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

/**
 * A game-ending death on its way to the title: the hold's timer, then the
 * epilogue. A new object each time, so a cancelled one cannot finish.
 * `world` and `uuid` are where the ship died, and `saves` what to end once
 * the death is certain (see {@link finishKill}).
 */
let pending: {
    timer: ReturnType<typeof setTimeout>,
    world: World, uuid: string, saves: PlayerPersistence,
} | undefined;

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

/**
 * The hold is over. A DeathEvent the display heard may have been a
 * prediction that a rollback took back (issue #428): the display hears no
 * event saying so, only the corrected state, in which the ship is back in
 * the world (a real death with "Respawn after death" off removes it on
 * every peer). Such a ship goes on flying: no title, and saves resume.
 * Otherwise the death is certain: saves end for good, then the epilogue,
 * if any, then the title.
 */
function finishKill(): void {
    const mine = pending;
    if (mine === undefined) {
        return;
    }
    if (mine.world.entities.has(mine.uuid)) {
        console.warn('The player\'s death was taken back by a correction; '
            + 'the game goes on.');
        pending = undefined;
        epilogue = undefined;
        return;
    }
    mine.saves.endGame();
    if (!epilogue) {
        pending = undefined;
        playerKilled.next();
        return;
    }
    void showEpilogue().then(() => {
        if (pending === mine) {
            pending = undefined;
            playerKilled.next();
        }
    });
}

/**
 * How long past the end of its death sequence (the hit's sim time plus the
 * hull's DeathDelay) a ship still in the world is taken to have survived
 * the hit. A real death with "Respawn after death" off removes the ship at
 * that end, in the same frame of state; the margin only absorbs rounding
 * to ticks. Generous, because holding saves a little longer loses nothing.
 */
export const DEATH_SEQUENCE_MARGIN_MS = 1000;

/** A killing hit the local ship took: see {@link watchPlayerDeath}. */
interface KillingHit { uuid: string, armor: number, ends: number }

/** The last one seen in each display world. */
const killingHits = new WeakMap<World, KillingHit>();

/**
 * Whether `ship`, last drawn in `world` at sim time `lastSeen`, was being
 * destroyed for good then: "Ship destroyed." had shown, and neither its
 * armor nor the time it went on flying says that the hit was taken back.
 * For a ship that is gone with no DeathEvent (client/lost_transfer.ts).
 */
export function seenDestroyed(world: World, uuid: string, ship: Entity,
    lastSeen: number): boolean {
    const hit = killingHits.get(world);
    const armor = ship.components.get(ArmorComponent);
    return hit?.uuid === uuid && endsGameOnDeath(ship)
        // (Nor full: a hit that leaves the armor full is not taken for one.)
        && (armor === undefined || armor.current <= hit.armor)
        && lastSeen <= hit.ends + DEATH_SEQUENCE_MARGIN_MS;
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
    /**
     * The killing hit the local ship last took: its uuid, its armor just
     * after the hit as the display's state showed it, and the sim time its
     * death sequence ends.
     */
    let hit: KillingHit | undefined;
    /**
     * WHETHER SAVES STAY HELD, read off the display's STATE at each save
     * (issue #428). The ZeroArmorEvent that starts the hold can be a
     * prediction a rollback takes back, and no event says so; the corrected
     * state does. The ship is still taken to be dying while:
     *
     *   - a DeathEvent's hold is under way in this world (finishKill
     *     settles it), or
     *   - it is out of the world (the death's removal; with no ship there
     *     is nothing a save could write anyway), before the end of its
     *     death sequence plus DEATH_SEQUENCE_MARGIN_MS of sim time, or
     *   - it is in the world with its armor no higher than just after the
     *     hit and not full (a dying ship gets nothing back, and only a
     *     respawn refills it: armorFullyRestored), before the end of its
     *     death sequence plus DEATH_SEQUENCE_MARGIN_MS of sim time.
     *
     * So a ship whose armor came back, or that is still flying after its
     * death sequence would have ended, saves again.
     */
    const holding = (): boolean => {
        if (pending?.world === world) {
            return true;
        }
        if (hit === undefined) {
            return false;
        }
        const now = world.resources.get(SimulationTimeResource)?.time;
        const inSequence = now === undefined
            || now <= hit.ends + DEATH_SEQUENCE_MARGIN_MS;
        const ship = world.entities.get(hit.uuid);
        if (!ship) {
            // Out of the world: hold for the death sequence, not for good.
            // A real death keeps saves held through the DeathEvent's
            // `pending`, and with no player ship a save writes nothing;
            // a hit taken back whose ship came back under another uuid
            // must not stop saves until the next jump.
            return inSequence;
        }
        const armor = ship.components.get(ArmorComponent);
        if (armorFullyRestored(armor)
            || (armor !== undefined && armor.current > hit.armor)) {
            return false;
        }
        return inSequence;
    };
    const zeroArmor = world.events.get(ZeroArmorEvent).subscribe(
        ({ data, entities }) => {
            const ship = finalDeathOf(entities);
            const uuid = localPlayerShipUuid(world);
            const armor = ship?.components.get(ArmorComponent);
            if (ship && uuid !== undefined && !armorFullyRestored(armor)) {
                const deathDelayS = ship.components.get(ShipDataComponent)
                    ?.deathDelay ?? 0;
                hit = {
                    uuid, armor: armor?.current ?? 0,
                    ends: data.time + deathDelayS * 1000,
                };
                killingHits.set(world, hit);
                saves.holdSavesForDeath(world, holding);
            }
        });
    const death = world.events.get(DeathEvent).subscribe(({ entities }) => {
        const ship = finalDeathOf(entities);
        const uuid = localPlayerShipUuid(world);
        if (!ship || uuid === undefined) {
            if (localIn(entities)) {
                void showEpilogue();
            }
            return;
        }
        pending ??= {
            timer: setTimeout(finishKill, holdMs), world, uuid, saves,
        };
        saves.holdSavesForDeath(world, holding);
    });
    return () => {
        zeroArmor.unsubscribe();
        death.unsubscribe();
    };
}
