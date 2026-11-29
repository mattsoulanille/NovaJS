import { Entity } from 'nova_ecs/entity';
import { ShipPhysics } from 'novadatainterface/ship_data';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { Stat } from '../nova_plugin/core/index.js';
import {
    ArmorComponent, deriveShipPhysics, IonizationComponent,
    OutfitsStateComponent, ShieldComponent, ShipDataComponent,
    ShipPhysicsComponent, shipArmorBounds, shipShieldBounds, StatBounds,
} from '../nova_plugin/ship/index.js';

/**
 * The landing pad's repair, applied to the hull that lifts off: shield and
 * armor full, ionization gone.
 *
 * FULL AGAINST THE HULL'S NEW CAPACITY. While docked nothing re-derives a
 * ship's stats (the entity is out of the world; the outfitter even deletes
 * ShipPhysicsComponent so the relaunch rebuilds it), so the Shield and
 * Armor stats still carry the capacity the ship LANDED with. Filling them
 * to that stale max and letting ShipShieldProvider / ShipArmorProvider
 * raise the max after insertion (they never raise `current`) lifted a ship
 * that had bought armor off at old / new: Matthew's playtest (2026-11-28,
 * "I bought a bunch of matrix steel, pushing my current armor percentage
 * less than 33%. Then, I left the spaceport, but my armor wasn't repaired,
 * so I was immediately disabled."). The bounds are therefore re-derived
 * here from the hull's CURRENT outfits, by the same functions the
 * providers use, so the providers find nothing to change after insertion.
 *
 * MEASURED (reference "Armor and shield outfits around a landing, and a
 * disabled ship's `l` / `j`", 2026-11-28): the original does NOT repair on
 * landing (Player Info while docked: shield 0 %, armor 69 %, as in flight),
 * a purchase does not fill (seven +1000 armor outfits: armor 69 % -> 20 %;
 * from full, 100 % -> 30 %), and the ship lifts off at 100 % shield and
 * armor against the new capacity, never disabled. Selling to below the
 * current value clamps (100 % docked after selling all seven). So the
 * repair belongs here, at the lift-off, and nowhere earlier.
 *
 * Selling armor or shield outfits lowers the max the same way, and the
 * fill is to that lower max, so a sale can never leave `current` above it.
 *
 * Runs on the client at the lift-off commit (Spaceport.done) and lands in
 * the insertion record every peer applies, like the repair always did:
 * nothing here reads a clock or a PRNG.
 *
 * If the physics cannot be derived (no ship data, an outfit's data not
 * cached), the two stats are DROPPED instead: the providers then create
 * them on insertion at their full derived capacity (shipStatSystem's
 * initialCurrent), which is the same repair a tick later.
 */
export function repairForLiftOff(ship: Entity,
    gameData: SimulationGameDataInterface): void {
    const physics = liftOffPhysics(ship, gameData);
    fill(ship, ShieldComponent, physics && shipShieldBounds(physics));
    fill(ship, ArmorComponent, physics && shipArmorBounds(physics));
    const ionization = ship.components.get(IonizationComponent);
    if (ionization) {
        ionization.current = 0;
    }
}

function liftOffPhysics(ship: Entity,
    gameData: SimulationGameDataInterface): ShipPhysics | undefined {
    const shipData = ship.components.get(ShipDataComponent);
    const outfits = ship.components.get(OutfitsStateComponent);
    if (shipData && outfits) {
        const derived = deriveShipPhysics(shipData, gameData, outfits);
        if (derived) {
            return derived;
        }
    }
    // A hull with outfits whose physics cannot be derived falls back to
    // the drop (the attached component may predate an outfit edit); one
    // without an outfit list at all has nothing to go stale.
    return outfits ? undefined : ship.components.get(ShipPhysicsComponent);
}

function fill(ship: Entity, component: typeof ShieldComponent,
    bounds: StatBounds | undefined) {
    const stat: Stat | undefined = ship.components.get(component);
    if (!stat) {
        return;
    }
    if (!bounds) {
        ship.components.delete(component);
        return;
    }
    // Through the setters, which flag each change for the stat delta
    // channel (as reconcileStat does).
    if (stat.max !== bounds.max) {
        stat.max = bounds.max;
    }
    if (stat.min !== bounds.min) {
        stat.min = bounds.min;
    }
    if (stat.recharge !== bounds.recharge) {
        stat.recharge = bounds.recharge;
    }
    if (stat.current !== bounds.max) {
        stat.current = bounds.max;
    }
}
