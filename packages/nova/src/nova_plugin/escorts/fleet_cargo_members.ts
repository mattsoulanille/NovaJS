import { ShipData } from 'novadatainterface/ship_data';
import { Entities, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { System } from 'nova_ecs/system';
import { DeathAISystem } from '../npc/index.js';
import { PlayerEscortComponent } from '../player/index.js';
import {
    CargoComponent, DeathEvent, escortLeavesFleetCargo, PlayerDeathSystem,
    shipCarriesFleetCargo,
} from '../ship/index.js';
import { ReturnWhenTargetRemovedComponent } from './bay_plugin.js';

/**
 * ============================================================================
 * The player's cargo fleet: membership, and an escort LOST in flight
 * ============================================================================
 *
 * The in-flight membership and pool operations are ship/fleet_holds.ts
 * (shared with npc's pirate plunder, which cannot see this domain); the
 * pool arithmetic is ship/fleet_pool.ts; the landed exchange is
 * spaceport/fleet_cargo.ts.
 */

/**
 * Whether one of the player's ships can carry the fleet's trade goods:
 * ship/fleet_holds.ts's shipCarriesFleetCargo, and never a ship marked as
 * a bay-launched fighter (ReturnWhenTargetRemovedComponent, which the
 * landed roster and the status bar see as well).
 *
 * Shared by the exchange's holds and the status bar's fleet readout, so
 * the tonnage the bar reports is exactly the tonnage the exchange trades.
 */
export function entityCarriesFleetCargo(entity: Entity,
    shipData: ShipData | undefined): boolean {
    return !entity.components.has(ReturnWhenTargetRemovedComponent)
        && shipCarriesFleetCargo(entity, shipData);
}

/**
 * A cargo-carrying escort of a player DIED: the fleet keeps its
 * proportional share of the pool, as for a release
 * (ship/fleet_holds.ts escortLeavesFleetCargo), but with the dead hold's
 * share rounded UP ('lost'). MEASURED (reference "Fleet cargo fill and
 * drain order, cargofirst", backlog follow-up, blc_kill): food 21 /
 * industrial 14 / medical 35 in a 200 + 50 + 30 t fleet, the 50 t escort
 * destroyed by the player's own blast -> 17 / 11 / 28 (a release leaves
 * 18 / 12 / 29). On the original that loss came when the blast DISABLED
 * it, which ShipDisableSystem does (ship/fleet_holds.ts
 * escortDisabledLeavesFleetCargo); a disabled escort is out of the fleet,
 * so this is a no-op for it and only catches an escort that dies without
 * having been disabled. Runs on the DeathEvent tick, before DeathAISystem
 * deletes the escort.
 */
export const FleetCargoEscortDeathSystem = new System({
    name: 'FleetCargoEscortDeathSystem',
    events: [DeathEvent],
    args: [DeathEvent, PlayerEscortComponent, CargoComponent, UUID,
        Entities] as const,
    step(_death, marker, _cargo, uuid, entities) {
        escortLeavesFleetCargo(entities, marker.player, uuid, 'lost');
    },
    // Among the DeathEvent handlers (shared: *): the last before
    // DeathAISystem deletes the escort, after the player respawn — which
    // already follows every other DeathEvent handler (the mission and
    // explosion handlers run before PlayerDeathSystem).
    before: [DeathAISystem],
    after: [PlayerDeathSystem],
});

export const FleetCargoPlugin: Plugin = {
    name: 'FleetCargoPlugin',
    build(world) {
        world.addSystem(FleetCargoEscortDeathSystem);
    },
    remove(world) {
        world.removeSystem(FleetCargoEscortDeathSystem);
    },
};
