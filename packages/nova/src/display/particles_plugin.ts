import { ParticleConfig } from "novadatainterface/weapon_data";
import { GetEntity } from "nova_ecs/arg_types";
import { Component } from "nova_ecs/component";
import { wrapNearestDelta } from "nova_ecs/datatypes/position";
import { Optional } from "nova_ecs/optional";
import { Plugin } from "nova_ecs/plugin";
import {
    MovementPhysicsComponent, MovementStateComponent,
} from "nova_ecs/plugins/movement_plugin";
import { TimeResource, TimeSystem } from "nova_ecs/plugins/time_plugin";
import { Provide } from "nova_ecs/provide";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import { AsteroidBreakEvent, ProjectileCollisionEvent } from '../nova_plugin/combat/index.js';
import { ProjectileDataComponent } from "../nova_plugin/core/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { VIEWPORT_CULL_PADDING_PX } from "./animation_graphic_plugin.js";
import { GpuParticleSystem, PARTICLE_CAPACITY } from "./gpu_particles.js";
import { PixiAppResource } from "./pixi_app_resource.js";
import {
    advanceEmissionInPlace, BurstConfig, dustBurst, meanParticleLife,
    spawnBurst, spawnTrailSegment, TRAIL_EMIT_HZ, trailEmitPad, weaponBurst,
} from "./particle_effects.js";
import { WorldScreenSize } from "./screen_size_plugin.js";
import { CameraFocus, layerForZIndex, Space } from "./space_resource.js";
import { ZIndex } from "./z_index.js";
import { SweepTargetCornersSystem } from "./target_corners_plugin.js";

/**
 * Weapon trails, hit sparks and asteroid breakup dust, all drawn by one
 * GPU-resident particle system (see gpu_particles.ts).
 *
 * This plugin owns only the bridge from simulation events to birth
 * records: nothing here allocates per particle, and nothing steps a
 * particle. A projectile's trail is one small number per ENTITY (the
 * emission accumulator); a hit or a breakup is a single call that writes
 * N slots into the ring buffer. Particles outlive the entity that
 * emitted them for free, because they are just records in the ring with
 * a birth time — there is nothing to orphan and nothing to destroy.
 */

export const ParticleSystemResource =
    new Resource<GpuParticleSystem>('ParticleSystemResource');

/**
 * The wall-clock instant the particle clock counts from, captured on the
 * first frame. Birth times and the shader's `uTime` are seconds since
 * this instant because epoch milliseconds (~1.7e12) lose all sub-second
 * precision once they are narrowed to the float32 a uniform carries.
 */
const ParticleTimeOriginResource =
    new Resource<{ epochMs?: number }>('ParticleTimeOrigin');

export const TrailParticlesComponent =
    new Component<ParticleConfig>('TrailParticlesComponent');

const TrailParticlesProvider = Provide({
    name: "TrailParticlesProvider",
    provided: TrailParticlesComponent,
    args: [ProjectileDataComponent] as const,
    factory(projectileData) {
        return projectileData.trailParticles;
    },
    // #156 pin (shared: SingletonComponent): ParticlesPlugin registers after
    // TargetCornersPlugin.
    after: [SweepTargetCornersSystem],
});

export const HitParticlesComponent =
    new Component<ParticleConfig>('HitParticlesComponent');

const HitParticlesProvider = Provide({
    name: "HitParticlesProvider",
    provided: HitParticlesComponent,
    args: [ProjectileDataComponent] as const,
    factory(projectileData) {
        return projectileData.hitParticles;
    },
    // #156 pin (shared: entity).
    after: [TrailParticlesProvider],
});

/**
 * A projectile's trail state: its translated burst config, the fraction
 * of a particle it owed at the end of the last step, and where it was
 * then (so this step's particles can be laid along the segment it
 * actually covered). Three numbers and one shared config object per
 * projectile — the whole per-entity cost of a trail.
 */
interface TrailEmission {
    config: BurstConfig;
    /** Particles per second this projectile emits. */
    rate: number;
    /** Its particles' mean lifespan, s (meanParticleLife). */
    meanLifeS: number;
    accumulator: number;
    lastX: number;
    lastY: number;
}

const TrailEmissionComponent =
    new Component<TrailEmission>('TrailEmissionComponent');

const TrailEmissionCheckedComponent =
    new Component<boolean>('TrailEmissionCheckedComponent');

/**
 * Only attaches `TrailEmissionComponent` to projectiles whose weapon data
 * actually emits trail particles (`count > 0`), so non-trailing shots never
 * enter `TrailEmissionSystem`'s archetype.
 */
const TrailEmissionProvider = new System({
    name: "TrailEmissionProvider",
    args: [TrailParticlesComponent, MovementStateComponent,
        Optional(TrailEmissionCheckedComponent), GetEntity] as const,
    step(particleConfig, movementState, checked, entity) {
        if (checked) {
            return;
        }
        entity.components.set(TrailEmissionCheckedComponent, true);
        if (!(particleConfig.count > 0)) {
            return;
        }
        const config = weaponBurst(particleConfig);
        entity.components.set(TrailEmissionComponent, {
            config,
            rate: particleConfig.count * TRAIL_EMIT_HZ,
            meanLifeS: meanParticleLife(config),
            accumulator: 0,
            lastX: movementState.position.x,
            lastY: movementState.position.y,
        });
    },
    // #156 pin (shared: entity).
    after: [HitParticlesProvider],
});

/**
 * Advances the one uniform the whole system runs on. Time is the display
 * world's wall clock (the same clock every other display plugin renders
 * against, so a paused or hidden tab freezes particles exactly like it
 * freezes animations), rebased to seconds since the first frame: epoch
 * milliseconds do not survive the float32 trip to the GPU.
 */
export const ParticleTimeSystem = new System({
    name: "ParticleTimeSystem",
    args: [ParticleSystemResource, ParticleTimeOriginResource, TimeResource,
        CameraFocus, SingletonComponent] as const,
    // So the clock this system reads is this frame's, not the last
    // frame's, no matter what order the plugins were added in.
    // TrailEmissionProvider is a #156 pin (shared: SingletonComponent).
    after: [TimeSystem, TrailEmissionProvider],
    step(particles, origin, time, cameraFocus) {
        if (origin.epochMs === undefined) {
            origin.epochMs = time.time;
        }
        particles.update((time.time - origin.epochMs) / 1000,
            cameraFocus.x, cameraFocus.y);
    },
});

/**
 * The local player's ship's top speed (px/s): the "once per ship" half of
 * the trail emitters' view padding (trailEmitPad). PlayerTopSpeedSystem
 * keeps it current (a new ship, or an outfit that changes the top speed);
 * 0 until the player's ship is in the world.
 */
export const PlayerTopSpeedResource =
    new Resource<{ speed: number }>('PlayerTopSpeed');

export const PlayerTopSpeedSystem = new System({
    name: "PlayerTopSpeedSystem",
    args: [MovementPhysicsComponent, PlayerTopSpeedResource,
        PlayerShipSelector] as const,
    step(physics, topSpeed) {
        const speed = Number.isFinite(physics.maxVelocity)
            ? physics.maxVelocity : 0;
        if (topSpeed.speed !== speed) {
            topSpeed.speed = speed;
        }
    },
});

export const TrailEmissionSystem = new System({
    name: "TrailEmissionSystem",
    args: [MovementStateComponent, TrailEmissionComponent,
        ParticleSystemResource, TimeResource, Optional(CameraFocus),
        Optional(WorldScreenSize), Optional(PlayerTopSpeedResource)] as const,
    // So this frame's particles are stamped with this frame's clock.
    after: [ParticleTimeSystem, PlayerTopSpeedSystem],
    step({ position }, trail, particles, time, cameraFocus, worldScreenSize,
        topSpeed) {
        if (worldScreenSize && cameraFocus) {
            const dx = wrapNearestDelta(position.x - cameraFocus.x);
            const dy = wrapNearestDelta(position.y - cameraFocus.y);
            // Padded so a shot flying into view brings its trail along.
            const pad = VIEWPORT_CULL_PADDING_PX
                + trailEmitPad(topSpeed?.speed ?? 0, trail.meanLifeS);
            if (Math.abs(dx) > worldScreenSize.x * 0.5 + pad
                || Math.abs(dy) > worldScreenSize.y * 0.5 + pad) {
                // Offscreen: keep last position fresh so re-entry doesn't
                // streak across the screen, and don't burn ring-buffer slots.
                trail.accumulator = 0;
                trail.lastX = position.x;
                trail.lastY = position.y;
                return;
            }
        }
        const count = advanceEmissionInPlace(trail, trail.rate, time.delta_s);
        if (count > 0) {
            spawnTrailSegment(particles, trail.config, count,
                trail.lastX, trail.lastY, position.x, position.y);
        }
        trail.lastX = position.x;
        trail.lastY = position.y;
    }
});

const HitParticlesSystem = new System({
    name: "HitParticlesSystem",
    events: [ProjectileCollisionEvent],
    args: [ProjectileCollisionEvent, ParticleSystemResource,
        SingletonComponent] as const,
    step(collision, particles) {
        const particleConfig = collision.projectileData.hitParticles;
        const position = collision.position;
        if (!particleConfig?.count || !position) {
            return;
        }
        spawnBurst(particles, weaponBurst(particleConfig),
            position.x, position.y);
    }
});

export const AsteroidBreakParticlesSystem = new System({
    name: "AsteroidBreakParticlesSystem",
    events: [AsteroidBreakEvent],
    args: [AsteroidBreakEvent, ParticleSystemResource,
        SingletonComponent] as const,
    step(breakEvent, particles) {
        if (!breakEvent.particleCount) {
            return;
        }
        spawnBurst(particles, dustBurst(breakEvent),
            breakEvent.position.x, breakEvent.position.y);
    }
});

export const ParticlesPlugin: Plugin = {
    name: "ParticlesPlugin",
    build(world) {
        const space = world.resources.get(Space);
        if (!space) {
            throw new Error('Expected world to have Space resource');
        }

        const particles = new GpuParticleSystem(PARTICLE_CAPACITY);
        particles.warmUp(world.resources.get(PixiAppResource)?.renderer);
        // One shared mesh for every particle effect, so it gets ONE
        // layer. Deliberately the backdrop layer (below ships, where it
        // has always been): engine trails belong under the hull that
        // emits them, and raising the whole mesh to put hit sparks over
        // ships would drag the trails up with them.
        particles.zIndex = ZIndex.BACKDROP;
        layerForZIndex(space, ZIndex.BACKDROP).addChild(particles);
        world.resources.set(ParticleSystemResource, particles);
        world.resources.set(ParticleTimeOriginResource, {});
        world.resources.set(PlayerTopSpeedResource, { speed: 0 });

        // Test lever, matching the other window handles the game exposes
        // (novaSim, novaAutopilot, ...): live budget counters.
        if (typeof window !== 'undefined') {
            window.novaParticleStats = () => particles.stats();
        }

        world.addSystem(TrailParticlesProvider);
        world.addSystem(HitParticlesProvider);
        world.addSystem(TrailEmissionProvider);
        world.addSystem(ParticleTimeSystem);
        world.addSystem(PlayerTopSpeedSystem);
        world.addSystem(TrailEmissionSystem);
        world.addSystem(HitParticlesSystem);
        world.addSystem(AsteroidBreakParticlesSystem);
    },
    remove(world) {
        world.removeSystem(TrailParticlesProvider);
        world.removeSystem(HitParticlesProvider);
        world.removeSystem(TrailEmissionProvider);
        world.removeSystem(ParticleTimeSystem);
        world.removeSystem(PlayerTopSpeedSystem);
        world.removeSystem(TrailEmissionSystem);
        world.removeSystem(HitParticlesSystem);
        world.removeSystem(AsteroidBreakParticlesSystem);

        const particles = world.resources.get(ParticleSystemResource);
        if (particles) {
            particles.parent?.removeChild(particles);
            particles.destroy();
        }
        world.resources.delete(ParticleSystemResource);
        world.resources.delete(ParticleTimeOriginResource);
    }
};
