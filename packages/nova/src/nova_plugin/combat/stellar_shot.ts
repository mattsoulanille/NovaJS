import { EntityMap } from 'nova_ecs/entity_map';
import { PlanetComponent } from '../travel/index.js';

/**
 * ============================================================================
 * What an armed stellar's shot may hit (#353 section 2, stellarff)
 * ============================================================================
 *
 * A stellar's shot (combat/stellar_weapon.ts) is owned by the stellar
 * entity, which has no fleet or government of its own on the shot, so the
 * firing-group pass-through (ship/firing_group.ts) never applied to it and
 * it hit every ship it touched: Matthew, 2026-11-30, "Rebel II's spöb-based
 * ion cannon, when firing at pirates, can accidentally hit me. I don't
 * think this is possible in original nova."
 *
 * MEASURED on the original (docs/reference_experiments.md, "Planet fire and
 * bystanders (stellarff)"): a stellar's Turreted Railgun (400mm), Enormous
 * Blaster Turret (BlastRadius 25, ProxRadius 5) and Enormous Ion Turret
 * (Rebel II's) fired at an enemy flew THROUGH a ship parked on the line of
 * fire, for 80 s each: the player (not its enemy), a ship of the stellar's
 * own government and an independent ship alike, untouched, no proximity
 * detonation either, while the enemy behind them took the fire.
 *
 * GUESS: a NON-TARGET ENEMY in the way is passed through too, so the shot
 * connects only with the ship it was fired at — the guided weapons' rule
 * (projectile_plugin.ts, ProjectileWeaponData.proxHitAll false), whatever
 * the weapon's own guidance. The rig could not tell this from "it hits
 * any enemy": with two enemies on the line the stellar always fired at
 * the nearer one, and never missed it. Also unmeasured: asteroids stay
 * fair game, as they are for a guided weapon (the Seeker 0x0001 "passes
 * over asteroids" flag decides); a stellar's POINT DEFENSE keeps its own
 * rule (projectile_plugin.ts: whatever the turret would have aimed at); a
 * blast the shot sets off on its target still splashes everything in its
 * radius (a blast is not a shot; nothing in the rig stood within 25 px of
 * the target).
 *
 * Determinism: reads only the shot's synced Owner and Target and whether
 * the owner entity is a stellar (PlanetComponent, genesis state).
 */

/** Whether the shot owned by `ownerUuid` was fired by an armed stellar. */
export function firedByStellar(ownerUuid: string | undefined,
    entities: EntityMap): boolean {
    return ownerUuid !== undefined
        && entities.get(ownerUuid)?.components.has(PlanetComponent) === true;
}
