import { ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { MissionShipComponent, PlayerEscortComponent } from '../player/index.js';
import { BayFighterComponent } from './bay_fighter_component.js';
import { CargoComponent } from './cargo_plugin.js';
import { DisabledComponent } from './disabled_component.js';
import {
    addToPool, isMissionCargoKey, leavePool, poolGoods, poolHoldFree,
    PoolHold, removeFromPool,
} from './fleet_pool.js';
import { ShipDataComponent, ShipPhysicsComponent } from './ship_plugin.js';
import { SourceComponent } from './weapon_components.js';

/**
 * ============================================================================
 * The player's cargo fleet IN FLIGHT
 * ============================================================================
 *
 * Which of a player's ships carry the fleet's trade goods in the
 * simulation, and the pool operations (nova_plugin/ship/fleet_pool.ts) on
 * their live holds: an escort leaving the fleet, a pirate's take. The
 * landed side (the exchange's working copies of the same holds) is
 * spaceport/fleet_cargo.ts.
 *
 * Goods COLLECTED in flight join the pool at once, escorts first, exactly
 * like an exchange buy ({@link addToFlightFleet}): booty from a boarding
 * (boarding_plugin's plunder) and scooped debris (asteroid_plugin's
 * ScoopSystem). Matthew (2026-11-29): "Stuff you collect, like cargo from
 * piracy and from asteroid mining, is allowed to magically teleport to the
 * rest of your fleet." Mission cargo still goes to the player's own hold.
 *
 * WHO CARRIES: the Bible's shïp InherentAI note — "only ships with inherent
 * AI of 1 or 2 can be used to carry cargo when they are the player's
 * escorts" — minus bay-launched fighters (a deployed fighter is not a
 * freighter whatever its hull's AI; it carries its carrier link,
 * SourceComponent / BayFighterComponent) and mission ships (never the
 * player's property).
 *
 * DETERMINISM: everything here reads synced components (PlayerEscort,
 * ShipData, ShipPhysics, Cargo), walks escorts in uuid order and keys in
 * sorted order, and draws nothing, so every peer moves the same tons on
 * the same tick.
 */

/**
 * The inherent AI types whose ships can carry cargo as player escorts
 * (shïp InherentAI 1 = wimpy trader, 2 = brave trader). 3 and 4 are
 * warship/interceptor brains and carry nothing.
 */
export const CARGO_ESCORT_AI_TYPES: readonly number[] = [1, 2];

/** Whether a ship class may carry cargo while escorting the player. */
export function carriesCargo(shipData: ShipData): boolean {
    return CARGO_ESCORT_AI_TYPES.includes(shipData.inherentAI);
}

/**
 * Whether an escort ENTITY can carry the fleet's trade goods in flight: a
 * trader hull ({@link isFreighterHull}) that is not DISABLED.
 *
 * A disabled escort's hold is out of the fleet: MEASURED (reference "Fleet
 * cargo fill and drain order, cargofirst", backlog follow-up, blc_kill:
 * the HUD's fleet Free fell from 210 to 174, the 50 t escort's room and
 * its share of the goods gone, on the frame the blast DISABLED it, 2 s
 * before it blew up). Its share leaves with it at that moment
 * ({@link escortDisabledLeavesFleetCargo}).
 */
export function shipCarriesFleetCargo(entity: Entity,
    shipData: ShipData | undefined): boolean {
    return !entity.components.has(DisabledComponent)
        && isFreighterHull(entity, shipData);
}

/**
 * A trader hull ({@link carriesCargo}) that is neither a bay-launched
 * fighter nor a mission ship, disabled or not.
 */
function isFreighterHull(entity: Entity,
    shipData: ShipData | undefined): boolean {
    const components = entity.components;
    if (components.has(SourceComponent)
        || components.has(BayFighterComponent)
        || components.has(MissionShipComponent)) {
        return false;
    }
    return shipData !== undefined && carriesCargo(shipData);
}

/** A ship's hold size in flight: its derived physics, else its class's. */
export function flightCargoCapacity(entity: Entity): number {
    const physics = entity.components.get(ShipPhysicsComponent)
        ?? entity.components.get(ShipDataComponent)?.physics;
    return Math.max(0, physics?.freeCargo ?? 0);
}

/** The pool's view of a ship in flight (its live CargoComponent). */
function flightHold(entity: Entity): PoolHold | undefined {
    const cargo = entity.components.get(CargoComponent);
    return cargo ? { capacity: flightCargoCapacity(entity), cargo } : undefined;
}

/**
 * `player`'s cargo-carrying escorts present in this world, in uuid order:
 * ships marked as its escorts (PlayerEscortComponent) that
 * {@link shipCarriesFleetCargo} and have a hold.
 */
export function flightCargoEscorts(
    entities: Iterable<[string, Entity]>, player: string,
    except?: string): [string, Entity][] {
    const found: [string, Entity][] = [];
    for (const [uuid, entity] of entities) {
        if (uuid === except || uuid === player) {
            continue;
        }
        if (entity.components.get(PlayerEscortComponent)?.player !== player) {
            continue;
        }
        if (!entity.components.has(CargoComponent)
            || !shipCarriesFleetCargo(entity,
                entity.components.get(ShipDataComponent))) {
            continue;
        }
        found.push([uuid, entity]);
    }
    return found.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** A player's fleet holds in flight: its own, then its cargo escorts'. */
export interface FlightFleet {
    ship: PoolHold;
    escorts: PoolHold[];
}

/**
 * `player`'s fleet holds in this world, or undefined when its ship is not
 * here or has no hold. With no cargo escorts it is the ship alone, and
 * every pool operation reduces to the ship's own hold.
 */
export function flightFleet(entities: Iterable<[string, Entity]>,
    getEntity: (uuid: string) => Entity | undefined,
    player: string, except?: string): FlightFleet | undefined {
    const shipEntity = getEntity(player);
    const ship = shipEntity ? flightHold(shipEntity) : undefined;
    if (!ship) {
        return undefined;
    }
    return {
        ship,
        escorts: flightCargoEscorts(entities, player, except)
            .map(([, entity]) => flightHold(entity)!),
    };
}

type EntityMapLike = {
    [Symbol.iterator](): Iterator<[string, Entity]>,
    get(uuid: string): Entity | undefined,
};

/**
 * The escort `escortUuid` LEAVES `player`'s fleet in flight (released; or
 * destroyed, see escorts/fleet_cargo_members.ts): the fleet keeps each
 * trade good in proportion to the hold space that stays (fleet_pool.ts
 * keptAfterLeaving), repacked escorts-first into the holds that stay, and
 * the leaver's hold is left carrying the share it took.
 *
 * MEASURED for a release (reference "Fleet cargo fill and drain order,
 * cargofirst": 70 t of food in a 200 + 50 + 30 t fleet, the 50 t escort
 * released, 58 t left — not 20 t, which "its own 50 t gone" would give).
 * MEASURED for a LOSS too (`how` 'lost', the backlog's blc_kill: the same
 * proportion with the lost hold's share rounded UP, 21 / 14 / 35 -> 17 /
 * 11 / 28 where a release leaves 18 / 12 / 29). The loss happens when the
 * escort is DISABLED ({@link escortDisabledLeavesFleetCargo}); a disabled
 * escort is already out of the fleet, so releasing it or its death later
 * moves nothing more.
 *
 * No-op unless the leaver is a cargo-carrying escort of `player` (and not
 * disabled) and the player's ship is in this world with a hold.
 */
export function escortLeavesFleetCargo(entities: EntityMapLike,
    player: string, escortUuid: string,
    how: 'released' | 'lost' = 'released'): void {
    const escort = entities.get(escortUuid);
    if (!escort
        || !shipCarriesFleetCargo(escort,
            escort.components.get(ShipDataComponent))) {
        return;
    }
    leaveFleet(entities, player, escortUuid, escort, how);
}

/**
 * `player`'s cargo escort `escortUuid` has JUST BEEN DISABLED (called once,
 * on the tick DisabledComponent goes on): it leaves the fleet as a lost
 * hold, its share of each good rounded up going with it. MEASURED
 * (backlog follow-up to cargofirst, blc_kill): the HUD went from Food 21 /
 * Ind 14 / Med 35, Free 210 to 17 / 11 / 28, Free 174 on the frame the
 * player's own blast disabled the 50 t escort, not at its explosion 2 s
 * later. GUESS (not run): a disabled escort that repairs itself rejoins
 * the fleet with what its hold took.
 */
export function escortDisabledLeavesFleetCargo(entities: EntityMapLike,
    player: string, escortUuid: string): void {
    const escort = entities.get(escortUuid);
    if (!escort
        || !isFreighterHull(escort, escort.components.get(ShipDataComponent))) {
        return;
    }
    leaveFleet(entities, player, escortUuid, escort, 'lost');
}

function leaveFleet(entities: EntityMapLike, player: string,
    escortUuid: string, escort: Entity, how: 'released' | 'lost'): void {
    if (escort.components.get(PlayerEscortComponent)?.player !== player) {
        return;
    }
    const leaving = flightHold(escort);
    const fleet = flightFleet(entities, uuid => entities.get(uuid), player,
        escortUuid);
    if (!leaving || !fleet) {
        return;
    }
    leavePool(fleet.ship, fleet.escorts, leaving, how);
}

/**
 * Everything `fleet` carries, as one manifest: the pool's trade goods plus
 * the player's mission cargo. What a pirate boarding the disabled player
 * chooses from (the original keeps one pool, so it can take goods the
 * player's own hold does not carry).
 */
export function flightFleetManifest(fleet: FlightFleet) {
    const manifest = poolGoods(fleet.ship, fleet.escorts);
    for (const [key, tons] of fleet.ship.cargo) {
        if (isMissionCargoKey(key) && tons > 0) {
            manifest.set(key, tons);
        }
    }
    return manifest;
}

/**
 * Takes `tons` of `key` out of `fleet` in flight: mission cargo from the
 * player's hold, trade goods by the pool's drain order (fleet_pool.ts
 * removeFromPool: the player's hold first, then the escorts, re-stowed).
 * Returns the tons taken.
 */
export function removeFromFlightFleet(fleet: FlightFleet, key: string,
    tons: number): number {
    if (isMissionCargoKey(key)) {
        const held = fleet.ship.cargo.get(key) ?? 0;
        const taken = Math.max(0, Math.min(Math.floor(tons), held));
        if (taken >= held) {
            fleet.ship.cargo.delete(key);
        } else if (taken > 0) {
            fleet.ship.cargo.set(key, held - taken);
        }
        return taken;
    }
    return removeFromPool(fleet.ship, fleet.escorts, key, tons);
}

/** Free tons across a fleet in flight (the player's own hold included). */
export function flightFleetFree(fleet: FlightFleet): number {
    return [fleet.ship, ...fleet.escorts]
        .reduce((free, hold) => free + poolHoldFree(hold), 0);
}

/**
 * Goods COLLECTED in flight (booty, scooped debris) coming aboard `fleet`:
 * trade goods join the pool escorts first, the player's own hold last
 * (fleet_pool.ts addToPool, as an exchange buy); mission cargo goes to the
 * player's own hold. Returns the tons that fit.
 */
export function addToFlightFleet(fleet: FlightFleet, key: string,
    tons: number): number {
    if (isMissionCargoKey(key)) {
        const into = Math.min(Math.max(0, Math.floor(tons)),
            poolHoldFree(fleet.ship));
        if (into > 0) {
            fleet.ship.cargo.set(key, (fleet.ship.cargo.get(key) ?? 0) + into);
        }
        return into;
    }
    return addToPool(fleet.ship, fleet.escorts, key, tons);
}
