import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { ControlledByComponent } from '../player/index.js';
import { OwnerComponent, SourceComponent } from './weapon_components.js';
import { FiringGroupComponent, victimFiringGroup } from './firing_group.js';

/**
 * ============================================================================
 * düde Flags 0x0100: ships the player can't hit, and whose shots can't hit
 * the player
 * ============================================================================
 *
 * The EVN Bible (düde Flags, ~:848): "Ships of this dude type can't be hit
 * by the player and their shots can't hit the player (useful for things
 * like AuxShip mission escorts, etc.)". ARPIA's Spaceball arena fills its
 * system with them (düdes 316 / 317, the "Spaceball interference ships"):
 * warships that chase the ball while the player's own kicks fly through
 * them. Matthew (2026-11-29): "a bunch of other ships that you can't hit
 * (except via accidental blast damage)".
 *
 * A ship spawned from such a düde wears this marker (spawn/ stamps it from
 * DudeData.immuneToPlayer at every düde spawn path: system traffic, mission
 * special ships, stellar defence fleets). It is genesis or insertion-record
 * state like the ship's government, never changed afterwards, and it is
 * serializer-registered (combat/fire_weapon_plugin.ts) so a snapshot or a
 * late joiner carries it.
 *
 * WHAT PASSES THROUGH. A DIRECT HIT only — a projectile's body or fuse
 * (combat/projectile_plugin.ts's projectileMayStrike) and a beam
 * (combat/beam_plugin.ts's BeamCollisionSystem). A BLAST still lands both
 * ways: the quote's "except via accidental blast damage". GUESS, both
 * halves of it unmeasured: the blast row is the quote's; that a guided
 * missile or a fuse also passes is the Bible's "can't be hit".
 *
 * WHO "THE PLAYER" IS. A multiplayer room has several: any ship a peer
 * steers (ControlledByComponent), and with it the player's whole side —
 * the shots of hired escorts and bay fighters, which carry their player's
 * firing group (ship/firing_group.ts), and those ships as victims. GUESS:
 * the Bible names "the player" only; the escorts are read as part of him
 * the way their firing group already is.
 */
export const ImmuneToPlayerComponent =
    new Component<undefined>('ImmuneToPlayer');

/** Marks `ship` as a düde Flags 0x0100 ship when its düde says so. */
export function markImmuneToPlayer(ship: Entity,
    dude: { immuneToPlayer?: boolean }): void {
    if (dude.immuneToPlayer) {
        ship.components.set(ImmuneToPlayerComponent, undefined);
    }
}

/**
 * Whether the group id (a firing group: a ship's uuid, a fleet leader's,
 * a player's for his escorts and fighters) names a player's ship.
 */
function isPlayerGroup(group: string | undefined,
    getEntity: (uuid: string) => Entity | undefined): boolean {
    return group !== undefined
        && getEntity(group)?.components.has(ControlledByComponent) === true;
}

/**
 * Whether a DIRECT HIT (a projectile or a beam; never a blast) of the
 * weapon entity `weapon` on `victim` is cancelled by düde Flags 0x0100:
 * a player-side shot on an immune ship, or an immune ship's shot on a
 * player-side ship. Pure over synced components (the marker, the weapon's
 * FiringGroup / Owner / Source, ControlledBy), so every peer agrees.
 */
export function immuneToPlayerPassesThrough(weapon: Entity,
    victimUuid: string, victim: Entity,
    getEntity: (uuid: string) => Entity | undefined): boolean {
    const weaponGroup = weapon.components.get(FiringGroupComponent)?.group
        ?? weapon.components.get(OwnerComponent)?.owner;
    const firer = weapon.components.get(SourceComponent);
    const firerImmune = (firer !== undefined
        && getEntity(firer)?.components.has(ImmuneToPlayerComponent) === true)
        || (weaponGroup !== undefined && getEntity(weaponGroup)
            ?.components.has(ImmuneToPlayerComponent) === true);
    if (victim.components.has(ImmuneToPlayerComponent)) {
        return isPlayerGroup(weaponGroup, getEntity);
    }
    if (firerImmune) {
        return isPlayerGroup(victimFiringGroup(
            victim.components.get(FiringGroupComponent),
            victim.components.get(OwnerComponent)?.owner, victimUuid),
            getEntity);
    }
    return false;
}
