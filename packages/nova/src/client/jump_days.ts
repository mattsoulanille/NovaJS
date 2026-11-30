import type { Entity } from 'nova_ecs/entity';
import type { ShipPhysics } from 'novadatainterface/ship_data';
import type { SimulationGameDataInterface } from './gamedata/simulation_game_data.js';
import { daysPerJump } from '../nova_plugin/player/index.js';
import {
    deriveShipPhysics, OutfitsStateComponent, ShipComponent, ShipDataComponent,
    ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';

/**
 * The physics of a ship that has just LEFT its system by hyperspace: its
 * hull's numbers with its current outfits summed on, re-derived here.
 *
 * WHY NOT `entity.components.get(ShipPhysicsComponent)`. The jumper the
 * client sees is the one FinishJumpEvent carried, and that event crosses
 * the simulation bridge: the entity is ENCODED by the sim serializer and
 * decoded on the main thread (jump_plugin.ts FinishJumpEventType). Only
 * serializer-registered components survive that, and
 * ShipPhysicsComponent is deliberately not one (it is derived; see
 * display/ship_physics_display_plugin.ts). So the component was always
 * absent and the date advance always took its fallback, the HULL's
 * physics from game data — the right mass, but a hyperspaceSpeedMod of 0
 * whatever the ship carried. Every "hyperspace speed mod" outfit (oütf
 * ModType 22) was ignored: Matthew's 650-ton IDA Frigate with the Sigma
 * Jump Maximizer (-1) and the good Operations Officer (-2) still took the
 * 200+ ton hull's 3 days a jump (2026-11-30).
 *
 * The ship id and OutfitsStateComponent DO cross the bridge, so this
 * derives through ship_plugin's deriveShipPhysics — the same function
 * the simulation's provider uses — after awaiting every owned outfit's
 * data (the display world has them cached already; a cold cache costs a
 * fetch, not a wrong answer). An attached ShipPhysicsComponent (an entity
 * that never crossed the bridge) and then the bare hull are the fallbacks
 * for an outfit whose data failed to load at all.
 */
export async function departedShipPhysics(ship: Entity,
    gameData: SimulationGameDataInterface): Promise<ShipPhysics | undefined> {
    const shipId = ship.components.get(ShipComponent)?.id;
    const shipData = ship.components.get(ShipDataComponent)
        ?? (shipId ? await gameData.data.Ship.get(shipId) : undefined);
    const outfits = ship.components.get(OutfitsStateComponent);
    if (shipData && outfits) {
        await Promise.allSettled([...outfits.keys()]
            .map(id => gameData.data.Outfit.get(id)));
        const derived = deriveShipPhysics(shipData, gameData, outfits);
        if (derived) {
            return derived;
        }
    }
    return ship.components.get(ShipPhysicsComponent) ?? shipData?.physics;
}

/**
 * Days one hyperspace jump (a whole multi-jump included: Matthew,
 * 2026-11-27) takes the departed ship: its hull's Mass band (1 / 2 / 3
 * days) plus its outfits' summed hyperspace speed mods, floored at 1
 * (calendar.ts daysPerJump). A ship with no ship data at all counts as
 * 100 tons, as before.
 */
export async function departedShipJumpDays(ship: Entity,
    gameData: SimulationGameDataInterface): Promise<number> {
    const physics = await departedShipPhysics(ship, gameData);
    return daysPerJump(physics?.mass ?? 100, physics?.hyperspaceSpeedMod ?? 0);
}
