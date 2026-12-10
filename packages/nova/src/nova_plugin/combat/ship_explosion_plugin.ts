import { Entities, UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { System } from 'nova_ecs/system';
import SAT from 'sat';
import { BlastDamageComponent, BlastIgnoreComponent } from '../ship/index.js';
import { CollisionHitterComponent } from '../core/index.js';
import { CompositeHull, HurtboxHullComponent, poseHullFromMovement, registerConditionalDeriver } from '../core/index.js';
import { DeathEvent, PlayerDeathSystem } from '../ship/index.js';
import { IdFactoryResource } from '../core/index.js';
import { DeathAISystem } from '../npc/index.js';
import {
    shipExplosionDamage, ShipExplosionComponent, shipExplosionReach,
} from '../ship/index.js';
import { ShipDataComponent } from '../ship/index.js';

/**
 * ============================================================================
 * A ship's final explosion damages everything around it
 * ============================================================================
 *
 * The Bible's rule and the tunables are in ship_explosion.ts; this is the
 * simulation half that applies it. On the tick a ship's death sequence
 * finishes — the DeathEvent, which is also the tick the display shows the
 * Explode2 fireball — the dying hull drops a BLAST at its own position,
 * reusing the machinery a wëap BlastRadius already uses
 * (blast_plugin.ts): the blast lives for exactly one collision pass,
 * CollisionSystem discovers everything its hurtbox overlaps and emits the
 * collisions in canonical uuid-sorted order, BlastCollisionSystem turns
 * each into a DamagedEvent, and KnockbackSystem shoves each victim
 * radially outward from the blast's center. Nothing here iterates
 * entities itself, so there is no new ordering to get wrong.
 *
 * THE REACH IS A SQUARE, measured CENTRE TO CENTRE (reference "Ship
 * explosion blast, wave 28" and "Ship explosion reach, wave 29"): a ship
 * is hit when max(|dx|, |dy|) from the wreck is within
 * {@link shipExplosionReach} (twice the damage, no cap to 10,000 t). The
 * hurtbox is that axis-aligned square (never rotated: the blast's
 * rotation is 0), which finds every hull it overlaps; BlastCollisionSystem
 * then keeps only the victims whose CENTRE is inside it, so a big hull
 * whose edge pokes into the square is not hit, and the square is centred
 * on the wreck's position whatever the wreck's own size (MEASURED, wave
 * 29 finding 4: a Fed Carrier-sized victim and a Fed Carrier-sized wreck
 * both missed where their hulls reached inside).
 *
 * WHAT IT HITS. `hitTypes` carries BOTH 'normal' (every ship, and the
 * asteroids that share the tag, which a big enough blast shatters) and
 * 'pointDefense' (guided missiles in flight, plus the ship classes that
 * set shïp Flags2 0x0008): a hull coming apart takes the ordnance in the
 * neighbourhood with it. Missiles die outright — the non-lethal clamp is
 * a ship rule (DamageSystem gates it on ShipDataComponent) — which is
 * the reading Matthew left open ("probably yes for PD-vulnerable
 * things"). Damage does not fall off with distance (MEASURED, wave 28
 * finding 3: 1,000 t landed 63.5 at 10, 92, 130 and 140 px alike): inside
 * the square is inside.
 *
 * NO FRIENDLY FIRE EXEMPTION. The blast deliberately carries no
 * FiringGroupComponent, so firing-group immunity (which is a property of
 * *aimed fire* passing through fleetmates, see firing_group.ts) does not
 * apply: an exploding carrier scorches its own escorts. The Bible says
 * nothing either way; a shock wave that politely avoids one fleet is the
 * less defensible reading, and Matthew's ruling was "not exempt unless
 * the Bible says so".
 *
 * NOT AN ATTACK. Carrying no firing group ALSO means the blast carries no
 * damager identity at all (no OwnerComponent, no SourceComponent), which
 * is what keeps an explosion from being treated as an act of war:
 * DamageAttributionSystem (kill credit / legal records),
 * AggressionDamageSystem (player hostility) and NpcAggressionSystem
 * (NPC grudges) all resolve responsibility by querying the damager
 * entity for exactly those components and bail out when none resolve.
 * So the damage lands with no kill credit, no combat rating, no legal
 * penalty and nobody turning hostile.
 *
 * The exploding ship itself is in the blast's ignore set: it is already
 * dead, and a player's is about to respawn.
 *
 * DETERMINISM. Position and mass come from synced state and static shïp
 * data, the id from the deterministic IdFactory, and no random draw is
 * made — every peer spawns an identical blast on the same tick.
 */

function makeShipExplosionHull(mass: number): CompositeHull {
    const reach = shipExplosionReach(mass);
    return new CompositeHull([new SAT.Polygon(new SAT.Vector(0, 0), [
        new SAT.Vector(-reach, -reach),
        new SAT.Vector(reach, -reach),
        new SAT.Vector(reach, reach),
        new SAT.Vector(-reach, reach),
    ])]);
}

export const ShipExplosionBlastSystem = new System({
    name: 'ShipExplosionBlastSystem',
    events: [DeathEvent],
    // Before the two systems that end a death: DeathAISystem deletes the
    // NPC entity, and PlayerDeathSystem teleports a player's ship to the
    // origin — either way the position the blast belongs at is gone.
    // (ShipFinalExplosionSystem, the display's Explode2 fireball, orders
    // itself against the same pair for the same reason.)
    before: [PlayerDeathSystem, DeathAISystem],
    args: [ShipDataComponent, MovementStateComponent, Entities,
        IdFactoryResource, UUID] as const,
    step(shipData, movement, entities, ids, uuid) {
        const mass = shipData.physics.mass;
        const blast = new Entity(`${shipData.name} Explosion`)
            .addComponent(BlastDamageComponent, shipExplosionDamage(mass))
            .addComponent(ShipExplosionComponent, { mass })
            // The wreck does not damage itself.
            .addComponent(BlastIgnoreComponent, new Set([uuid]))
            // The axis-aligned square of half-side `reach`, in the order
            // SAT.Box.toPolygon lists a box's corners.
            .addComponent(HurtboxHullComponent, makeShipExplosionHull(mass))
            .addComponent(CollisionHitterComponent, {
                hitTypes: new Set(['normal', 'pointDefense']),
            })
            .addComponent(MovementStateComponent, {
                position: movement.position,
                accelerating: 0,
                rotation: new Angle(0),
                turning: 0,
                turnBack: false,
                velocity: new Vector(0, 0),
            });
        entities.set(ids.next('shipExplosion'), blast);
    },
});

export const ShipExplosionPlugin: Plugin = {
    name: 'ShipExplosionPlugin',
    build(world) {
        registerConditionalDeriver(world, {
            name: 'ShipExplosionHurtboxDeriver',
            apply(entity) {
                if (entity.components.has(HurtboxHullComponent)) {
                    return false;
                }
                const explosion = entity.components.get(ShipExplosionComponent);
                if (!explosion) {
                    return false;
                }
                const hull = makeShipExplosionHull(explosion.mass);
                const movement = entity.components.get(MovementStateComponent);
                if (movement) {
                    poseHullFromMovement(hull, movement);
                }
                entity.components.set(HurtboxHullComponent, hull);
                return true;
            },
        });
        world.addSystem(ShipExplosionBlastSystem);
    },
    remove(world) {
        world.removeSystem(ShipExplosionBlastSystem);
    },
};
