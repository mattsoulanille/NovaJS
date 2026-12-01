import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';

/**
 * Whether a PLAYER's destroyed ship respawns. NovaJS respawns it (at the
 * system's centre, shields and armor full: ship/death_plugin.ts
 * PlayerDeathSystem); the original ends the game instead (reference "The
 * player's death (death)": "Ship destroyed.", the explosion, about 5 s
 * of space, then the title with no pilot loaded).
 *
 * MAINTAINER RULING (Matthew, 2026-11-30): "Let's turn player
 * auto-respawn into an option in the settings. Otherwise, it kicks the
 * player back to the main menu with no pilot loaded." It is the
 * Enhancements toggle "Respawn after death" (enhancements.ts
 * `enhRespawn`, default ON = respawn).
 *
 * Like the turret aim (turret_aim.ts) it changes only the player's OWN
 * ship, so it is a per-player choice carried as SYNCED state on that
 * ship: the client stamps this marker on the ship it inserts when the
 * toggle is off (client/fleet_insertion.ts; every entry and re-entry
 * rides the addEntity record), and every peer then ends that ship's
 * death the same way: it leaves the world instead of respawning. The
 * toggle lives in the title's Preferences only, so no ship is ever in
 * flight while it changes and no input kind is needed; the next
 * insertion carries the new value. Absent (every older ship, NPCs,
 * specs' hand-built ships) means respawn, today's behaviour. Like
 * StrictPlayComponent it is the pilot's, carried across a change of hull
 * (missions/mission_ship_change.ts PLAYER_STATE_COMPONENTS).
 */
export const NoRespawnType = t.type({});
export type NoRespawn = t.TypeOf<typeof NoRespawnType>;
export const NoRespawnComponent = new Component<NoRespawn>('NoRespawn');

/** Whether `ship`'s death ends its pilot's game (no respawn). */
export function endsGameOnDeath(ship: Entity): boolean {
    return ship.components.has(NoRespawnComponent);
}
