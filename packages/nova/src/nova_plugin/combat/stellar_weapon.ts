import { Entities, GetEntity, RunQuery, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { GovtsResource } from '../reputation/index.js';
import {
    CloakActiveComponent, DisabledComponent, ExplodingComponent,
    isTargetable, ShipComponent, ShipDataComponent, weaponReach,
    WeaponsStateComponent,
} from '../ship/index.js';
import { PlanetComponent, PlanetDataComponent } from '../travel/index.js';
import { isStellarEnemy } from './stellar_enemy.js';
import { WeaponEntries } from './fire_weapon_plugin.js';
import { WeaponsSystem } from './weapon_plugin.js';
import { FoldAdvanceSystem } from './fold_plugin.js';

/**
 * ============================================================================
 * Stellar weapons (spöb Weapon, Flags2 0x0200; #353 section 2)
 * ============================================================================
 *
 * The EVN Bible (spöb Weapon, ~:2905): "Stellars can have a single
 * projectile or missile type weapon, with unlimited ammunition ...
 * Stellars' weapons can be made to fire either only when provoked or any
 * time an enemy ship is present." Flags2 0x0200: "If the stellar has a
 * weapon, it will only fire when provoked (i.e. only when the player is
 * trying to dominate it)". 95 stock stellars are armed (four of them
 * provoked-only); ARPIA's Spaceball goal (spöb 572) is one, its "Ball
 * destroyer" a disable-only point defense turret that the ball, a
 * PD-vulnerable hull, cannot escape.
 *
 * THE STELLAR'S GUNS are an ordinary weapon mount: travel/make_planet.ts
 * gives an armed stellar a WeaponsStateComponent holding its one weapon,
 * spawn/entity_data_loader.ts stages the weapon's closure at genesis, and
 * the shared WeaponsSystem fires it (unlimited ammunition: a stellar has
 * no outfits to draw on). Its shots are owned by the stellar entity and
 * connect only with the ship they were fired at, flying through every
 * other (combat/stellar_shot.ts; measured for non-enemies).
 *
 * WHOM IT FIRES AT is {@link isStellarEnemy}, and StellarFireControlSystem
 * below points every non-PD weapon at the nearest such ship within the
 * weapon's reach (weaponReach), aiming like a turret whatever its guidance
 * (combat/fire_weapon_plugin.ts's fireFromEntity: a stellar has no nose).
 * A point defense weapon picks its own prey in WeaponsSystem; its
 * "hostile fighter" half reads the same rule (hostility.ts's
 * isHostileTarget hands a stellar viewer to isStellarEnemy).
 *
 * Determinism: every input is synced state or genesis-staged data (the
 * weapon's entry, the govts in GovtsResource); the choice is the nearest
 * by exact squared distance, ties to the smaller uuid, so peers whose
 * entity maps iterate differently agree. No PRNG, and nothing but the
 * stellar's own WeaponsState is written.
 */

const StellarTargetsQuery = new Query([UUID, MovementStateComponent,
    ShipComponent, GetEntity] as const, 'StellarTargets');

/**
 * Points each armed stellar's non-PD weapon at the nearest enemy ship
 * (isStellarEnemy) within the weapon's reach, or stands it down. Writes
 * only the stellar's own WeaponsState (`firing`, `target`), which
 * WeaponsSystem then fires on the same tick.
 */
export const StellarFireControlSystem = new System({
    name: 'StellarFireControlSystem',
    args: [PlanetComponent, PlanetDataComponent, WeaponsStateComponent,
        MovementStateComponent, GetEntity, Entities, RunQuery, WeaponEntries,
        SimulationGameDataResource, Optional(GovtsResource),
        Optional(SystemIdResource), TimeResource] as const,
    step(_planet, planetData, weaponsState, movement, planet, entities,
        runQuery,
        weaponEntries, gameData, govts, systemId, time) {
        let ships: Array<readonly [string, Entity, number]> | undefined;
        for (const [id, state] of weaponsState) {
            const data = weaponEntries.getCached(id)?.data;
            if (!data || ('guidance' in data
                && (data.guidance === 'pointDefense'
                    || data.guidance === 'pointDefenseBeam'))) {
                // A point defense weapon chooses its own prey
                // (WeaponsSystem); a missing entry (never: it is staged at
                // genesis on every peer) holds fire.
                state.firing = false;
                delete state.target;
                continue;
            }
            const reach = weaponReach(data);
            ships ??= runQuery(StellarTargetsQuery).map(
                ([uuid, shipMovement, , ship]) => [uuid, ship,
                    shipMovement.position.subtract(movement.position)
                        .lengthSquared] as const);
            let best: readonly [string, number] | undefined;
            for (const [uuid, ship, d2] of ships) {
                if (d2 > reach * reach) {
                    continue;
                }
                if (best && (d2 > best[1] || (d2 === best[1] && uuid > best[0]))) {
                    continue;
                }
                if (ship.components.has(DisabledComponent)
                    || ship.components.has(ExplodingComponent)
                    || !isTargetable(ship.components.get(CloakActiveComponent),
                        undefined)
                    || ship.components.get(ShipDataComponent)?.untargetable) {
                    continue;
                }
                if (!isStellarEnemy(uuid, ship, planet, planetData, {
                    gameData, govts, now: time.time, systemId,
                    getEntity: other => entities.get(other),
                })) {
                    continue;
                }
                best = [uuid, d2];
            }
            state.firing = best !== undefined;
            if (best) {
                state.target = best[0];
            } else {
                delete state.target;
            }
        }
    },
    // Reads the sim clock (a bribe's expiry); fires on the same tick.
    // FoldAdvanceSystem is a #237 pin (through Entities, it shares every
    // component): the last system before WeaponsSystem, itself after
    // every provider this reads (the ships' data and hulls, the stellars'
    // own data).
    after: [TimeSystem, FoldAdvanceSystem],
    before: [WeaponsSystem],
});

export const StellarWeaponPlugin: Plugin = {
    name: 'StellarWeaponPlugin',
    build(world) {
        world.addSystem(StellarFireControlSystem);
    },
};
