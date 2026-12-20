import * as t from 'io-ts';
import { MovementState } from 'nova_ecs/plugins/movement_plugin';
import { Component } from 'nova_ecs/component';

/**
 * How long an independent mïsn ShipStart 1 batch ("Jump in from hyperspace
 * after a short delay", Bible) stays in hyperspace before it appears: a
 * uniform draw from this range (min === max makes it fixed), ONE draw for
 * all of a mission's ships, which arrive together.
 * MEASURED (docs/reference_experiments.md "ShipStart 1 arrival delay
 * (wave 54)"): 37 jump-ins arrived 2.15-3.91 s after the player's first
 * frame in the system (every Tab window inside 2.03-4.03 s, mean 3.1 s),
 * with no dependence on lift-off vs jump arrival, ShipCount, hull speed or
 * govt / AI; both ShipCount 4 runs showed all four ships in the same radar
 * refresh. Uniform 2.0-4.0 s. The one place the delay is set: specs derive
 * their tick counts from the drawn value.
 */
export const MISSION_JUMP_IN_DELAY_MS = { min: 2000, max: 4000 } as const;

/**
 * Draws a ShipStart 1 batch's delay (MISSION_JUMP_IN_DELAY_MS). `random` is
 * the spawn's own source (mission_ship_spawn's ctx.random, like the ships'
 * bearing): the ships are built outside the simulation and the drawn value
 * rides their insertion records, so every peer counts down the same delay.
 * Whole milliseconds.
 */
export function missionJumpInDelayMs(random: () => number): number {
    const { min, max } = MISSION_JUMP_IN_DELAY_MS;
    return Math.round(min + random() * (max - min));
}

/** Reserve the ship's identity and roster slot while it is in hyperspace.
 * Until arrival it has no position for radar, targeting, AI or collisions,
 * and it is not sent to the display (simulation_frame.ts). `remainingMs`
 * counts down by each tick's delta_ms (MissionShipTrackSystem); relative,
 * so a transition retime has nothing to shift. */
export const PendingMissionJumpType = t.type({
    remainingMs: t.number,
    movement: MovementState,
});
export const PendingMissionJumpComponent =
    new Component<t.TypeOf<typeof PendingMissionJumpType>>('PendingMissionJump');

/**
 * The tag a mission's special ship wears in the shared simulation.
 *
 * Split out of mission_ship_plugin.ts (which owns the systems that
 * evaluate goals against it) because the tag is read far below the
 * mission machinery: the NPC AI's hulk selection, boarding, the
 * player-escort cap and the display's target pane all ask "is this a
 * mission ship?" without needing anything else from missions. Keeping
 * the component here lets those readers depend on player state alone
 * rather than on the whole mission module graph.
 */
export const MissionShipType = t.intersection([t.type({
    /** The owning player's active mission id (e.g. 'nova:258'). */
    mission: t.string,
    /** Entity uuid of the owning player's ship. */
    owner: t.string,
}), t.partial({
    /** An AuxShip: mission atmosphere, not part of the goal. */
    aux: t.boolean,
    /**
     * Spawned by a mission that auto-aborted at accept (the Derelict
     * Decoy's ambush, mïsn 133), or released by an in-flight abort of its
     * mission (ShipBehav 0 and 1; missions/mission_ship_release.ts): the
     * mission is not (or no longer) in the owner's MissionsComponent, so
     * the ship is tethered to the OWNER's presence only — never to the
     * mission being active — and no goal system counts it. Without this
     * the cleanup in mission_ship_plugin deleted the ambush a few ticks
     * after it jumped in.
     */
    untethered: t.boolean,
    /**
     * The name this special ship wears, copied from the owner's
     * ActiveMission.shipName at spawn (mïsn ShipNameID; see
     * mission_ship_spawn.ts). Carried on the COMPONENT rather than on
     * Entity.name — Entity.name is a debugging label that never crosses
     * the serializer into the display world, so the target pane and the
     * hail dialog could not see it. Read by status_bar's target pane and
     * hail_dialog_plugin, exactly as PersComponent.name is: a named
     * special ship shows its name in place of its ship class.
     *
     * Absent for aux ships (the Bible gives them no names) and for
     * missions whose ShipNameID is -1.
     */
    name: t.string,
    /** The ShipSubtitle sibling of `name`, shown in place of the ship
     * class's own subtitle. Absent when the mission sets none. */
    subtitle: t.string,
    /**
     * The owning player's PEER left the room (its `removePeer`,
     * communication/peer_departure.ts) while this ship was in it: the
     * ship STAYS — an unowned world ship, as the maintainer ruled for
     * every ship of a departed peer but its player and escorts (#354) —
     * instead of being swept by MissionShipCleanupSystem's owner-absence
     * despawn. Cleared by that system the moment the owner's ship is back
     * in the world (a reconnecting client re-inserts it under the same
     * entity uuid), after which the ordinary tether applies again.
     */
    ownerDisconnected: t.boolean,
    /**
     * mïsn ShipBehav 0, "Special ships will always attack the player"
     * (Bible): the OWNER is this ship's standing enemy for as long as both
     * are in the system, whatever its government thinks of the owner's
     * record and whoever else it fights meanwhile (see swornFoeOf). Set at
     * spawn (mission_ship_spawn.ts) and kept through an in-flight abort,
     * whose ShipBehav-0 raiders kept attacking (mission_ship_release.ts).
     */
    attacksOwner: t.boolean,
})]);
export type MissionShip = t.TypeOf<typeof MissionShipType>;
export const MissionShipComponent =
    new Component<MissionShip>('MissionShipComponent');

/**
 * The player a mïsn ShipBehav 0 special ship is sworn to attack (its
 * owner), or undefined for any other ship.
 *
 * WHY A STANDING FOE, NOT JUST A FIRST AGGRESSOR. The spawn used to put the
 * owner in the ship's NpcComponent.aggressor and leave it there. But that
 * field is "who hit me last": any NPC that hits the ship, or attacks one
 * of its government's ships (allied_defenders.ts takes every warship of
 * the victim's own govt off to that fight at once), overwrites it, and
 * once that attacker is gone the field is cleared. A special ship of a
 * government that does not count the player as an enemy (Pirate Raid III,
 * ARPIA mïsn 935: ten "Pirates", düde 203, of the Free Traders, nova:169,
 * which a pilot with a good record is no enemy of) then had no reason left
 * to attack the player and patrolled beside him: Matthew's playtest
 * report, "the Free Traders (pirates) on Pirate Hunt III on arpia have
 * become passive to me and are no longer attacking". Read by the NPC
 * brain (NpcDecisionSystem: the owner is always among its targets) and by
 * the hostility rule (hostility.ts tier 3: red to the owner throughout).
 */
export function swornFoeOf(missionShip: MissionShip | undefined):
    string | undefined {
    return missionShip?.attacksOwner && !missionShip.aux
        ? missionShip.owner : undefined;
}
