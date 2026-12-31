import { Entity } from 'nova_ecs/entity';
import { ShipPhysicsComponent, WeaponsStateComponent } from '../ship/index.js';
import { JammingComponent } from './jamming_plugin.js';

/**
 * To be called after changing the outfits (or the class) of a ship that is
 * OUT OF THE WORLD: docked, or an escort landed with its player. Drops what
 * the ship carries to its next world that is derived from them (its weapons,
 * physics and jamming), so that the insertion derives it anew
 * (deriveEntityComponents fills in only what is missing).
 *
 * Nothing else would. The providers that keep these up to date run on a
 * change event, and an entity outside a world has none: a jammer bought at
 * the outfitter did nothing, and one sold kept working, until the outfits
 * next changed in flight.
 *
 * The cloak, cloak scanner, IFF and repair system are derived from the
 * outfits as well, but are never sent, so every insertion derives them.
 */
export function forgetOutfitDerived(ship: Entity): void {
    ship.components.delete(WeaponsStateComponent);
    ship.components.delete(ShipPhysicsComponent);
    ship.components.delete(JammingComponent);
}
