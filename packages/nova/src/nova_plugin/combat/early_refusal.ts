import { ProjectileWeaponData } from 'novadatainterface/weapon_data';
import { EntityMap } from 'nova_ecs/entity_map';
import { AsteroidComponent, CollisionHitterComponent,
    CollisionVulnerabilityComponent, CreateTime, EarlyRefusals, EarlyShot,
    EarlyVictim, GovtComponent, ProjectileComponent, ProjectileDataComponent }
    from '../core/index.js';
import { DisabledComponent, disabledCancelsImmunity, FiringGroupComponent,
    firingImmune, OwnerComponent, SourceComponent, TargetComponent,
    victimFiringGroup } from '../ship/index.js';
import { BeamDataComponent } from './beam_plugin.js';
import { firedByStellar } from './stellar_shot.js';

/** Whether a shot's wëap ProxSafety is still running: until it runs out the
 * shot passes through everything. */
export function proxSafetyActive(data: ProjectileWeaponData,
    createTime: number, now: number): boolean {
    return data.proxSafety * 1000 + createTime > now;
}

/**
 * Whether a shot connects only with its target (and maybe asteroids): a
 * guided weapon without wëap Flags2 0x0008, or an armed stellar's shot. See
 * projectileMayStrike.
 */
export function strikesTargetOnly(data: ProjectileWeaponData,
    owner: string | undefined, entities: EntityMap): boolean {
    return !data.proxHitAll || (data.guidance !== 'pointDefense'
        && firedByStellar(owner, entities));
}

/**
 * The hit rules CollisionSystem may apply before the shapes
 * (core/early_refusal.ts): the leading, cheap refusals of projectileMayStrike
 * and BeamCollisionSystem, which still judge every pair this lets through.
 *
 * WHY A REFUSED PAIR CAN BE DROPPED. Every rule here reads components (firing
 * group, owner, source, government, disabled, target, create time) that no
 * handler of a hit writes on an entity that is still there: disabling, death,
 * capture and lost locks all come from step systems or from queued events,
 * after CollisionSystem. So what is refused before the tick's first hit would
 * still be refused when its turn came. The refusing handler returns before it
 * changes anything, and the other handlers of the two events do not concern a
 * shot and a victim that is not one (a scoop wants debris, a returning fighter
 * its carrier, a blast is no shot).
 *
 * Left to the handlers for that reason: a victim that is itself a shot (point
 * defense against a missile: the missile's own handler acts too), and a pair
 * that could hit the other way round as well (findCollisions reports one of
 * the two, and must choose between the same two as ever).
 */
export function makeEarlyRefusals(entities: EntityMap): EarlyRefusals {
    return {
        shot(uuid, now): EarlyShot | undefined {
            const components = entities.get(uuid)?.components;
            if (!components) {
                return undefined;
            }
            const data = components.get(ProjectileDataComponent);
            if (!data && !components.has(BeamDataComponent)) {
                return undefined;
            }
            const owner = components.get(OwnerComponent)?.owner;
            const firingGroup = components.get(FiringGroupComponent);
            return {
                kind: data ? 'projectile' : 'beam',
                group: firingGroup?.group ?? owner,
                govt: firingGroup?.govt,
                source: components.get(SourceComponent),
                inert: data !== undefined && proxSafetyActive(data,
                    components.get(CreateTime) ?? now, now),
                targetOnly: data !== undefined
                    && strikesTargetOnly(data, owner, entities),
                target: components.get(TargetComponent)?.target,
                asteroids: data?.seeker.passOverAsteroids !== true,
                vulnerableTo: components.get(CollisionVulnerabilityComponent)
                    ?.vulnerableTo,
            };
        },
        victim(uuid): EarlyVictim | undefined {
            const components = entities.get(uuid)?.components;
            if (!components || components.has(ProjectileDataComponent)
                || components.has(ProjectileComponent)) {
                return undefined;
            }
            return {
                uuid,
                group: victimFiringGroup(components.get(FiringGroupComponent),
                    components.get(OwnerComponent)?.owner, uuid),
                govt: components.get(GovtComponent)?.id,
                disabled: components.has(DisabledComponent),
                asteroid: components.has(AsteroidComponent),
                hitTypes: components.get(CollisionHitterComponent)?.hitTypes,
            };
        },
        refuses(shot, victim) {
            const refused = shot.inert
                || (shot.targetOnly && victim.uuid !== shot.target
                    && !(victim.asteroid && shot.asteroids))
                || firingImmune(shot.group, victim.group, shot.govt,
                    victim.govt, disabledCancelsImmunity(victim.uuid,
                        victim.disabled, shot.source), shot.kind);
            return refused && !(victim.hitTypes && shot.vulnerableTo
                && intersects(victim.hitTypes, shot.vulnerableTo));
        },
    };
}

function intersects(a: ReadonlySet<unknown>, b: ReadonlySet<unknown>) {
    for (const item of a) {
        if (b.has(item)) {
            return true;
        }
    }
    return false;
}
