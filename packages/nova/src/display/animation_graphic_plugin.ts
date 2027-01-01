import { Entities, GetEntity, UUID } from "nova_ecs/arg_types";
import { Component } from "nova_ecs/component";
import { AddEvent, DeleteEvent } from "nova_ecs/events";
import { Plugin } from "nova_ecs/plugin";
import {
    MovementPhysics, MovementPhysicsComponent, MovementStateComponent,
    MovementSystem,
} from "nova_ecs/plugins/movement_plugin";
import { Provide } from "nova_ecs/provide";
import { AsyncProviderResource, originalIfDraft, ProvideAsync } from "nova_ecs/provide_async";
import { Optional } from "nova_ecs/optional";
import { Entity } from "nova_ecs/entity";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import {
    DisplayAssetDataResource, AnimationComponent, ExplosionAnimationProvider,
    TumbleAnimationComponent, ProjectileComponent,
} from '../nova_plugin/core/index.js';
import { currentIfDraft } from "../util/deimmerify.js";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { AsteroidComponent, DebrisComponent } from "../nova_plugin/combat/index.js";
import { JumpComponent, PlanetComponent } from "../nova_plugin/travel/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import {
    DisabledComponent, IonizationComponent, ionSlowdown, ShipComponent, ShipPhysicsComponent,
} from "../nova_plugin/ship/index.js";
import { wrapNearestDelta } from "nova_ecs/datatypes/position";
import { AnimationGraphic } from "./animation_graphic.js";
import { AnimationGraphicPool, AnimationGraphicPoolResource } from "./animation_graphic_pool.js";
import { WorldScreenSize } from "./screen_size_plugin.js";
import {
    addLayerForZIndex, CameraFocus, layerForZIndex, Space, SpaceLayersResource,
} from "./space_resource.js";
import { sharedModelLibrary } from "./models/model_library.js";
import { shipGlowOrderFor } from "./ship_glow_order.js";
import { ZIndex } from "./z_index.js";
import {
    afterburnerEngaged, cruiseGlow, engineGlowAlpha, GlowDrive, glowDrive,
    stepShipMotionDisplay,
} from "./ship_motion_display.js";
import { FormationComponent } from "../nova_plugin/npc/index.js";

export const AnimationGraphicComponent = new Component<AnimationGraphic>('AnimationGraphic');
const AnimationGraphicLoadedComponent = new Component<AnimationGraphic>('AnimationGraphicLoaded');
const AnimationGraphicLoader = ProvideAsync({
    name: "AnimationGraphicLoader",
    provided: AnimationGraphicLoadedComponent,
    args: [AnimationComponent, DisplayAssetDataResource, GetEntity,
        AnimationGraphicPoolResource] as const,
    async factory(animation, displayAssets, entity, poolResource) {
        const pool = originalIfDraft(poolResource);
        const currentAnimation = currentIfDraft(animation)!;

        // Reuse a pooled graphic if one is available. Otherwise, build a
        // new one, which allocates PIXI display objects.
        let graphic = pool.acquire(currentAnimation);
        if (graphic) {
            graphic.reset();
        } else {
            graphic = new AnimationGraphic({
                displayAssets: currentIfDraft(displayAssets)!,
                animation: currentAnimation,
            });
            await graphic.buildPromise;
        }
        return prepareGraphic(graphic, entity);
    },
    // #156 pin (shared: entity): AnimationGraphicPlugin registers after the
    // core AnimationPlugin.
    after: [ExplosionAnimationProvider],
});

/**
 * Readies a graphic for the entity it was just handed to: at the entity's
 * position (so a reused graphic does not flash where its previous entity
 * died) and in the entity's draw layer.
 */
function prepareGraphic(graphic: AnimationGraphic, entity: Entity) {
    // A ship's headings follow Smooth ship rotation (smooth_rotation.ts);
    // shots, rocks and the rest keep the residual rotation.
    graphic.shipRotation = entity.components.has(ShipComponent);
    const models = sharedModelLibrary();
    const animation = graphic.builtAnimation;
    if (models && animation) {
        graphic.setModel(models,
            models.forSheet(animation.images.baseImage?.id),
            !entity.components.has(ShipComponent));
    }
    const movement = entity.components.get(MovementStateComponent);
    if (movement) {
        graphic.container.position.x = movement.position.x;
        graphic.container.position.y = movement.position.y;
        if (graphic.addContainer) {
            graphic.addContainer.position.x = movement.position.x;
            graphic.addContainer.position.y = movement.position.y;
        }
        graphic.rotation = movement.rotation.angle;
    }

    // Order sprites. Projectiles are checked FIRST: a shot draws
    // above every ship, the firer's own included, so it is not
    // swallowed by the hull it leaves from (see ZIndex).
    if (entity.components.has(ProjectileComponent)) {
        graphic.container.zIndex = ZIndex.PROJECTILE;
    } else if (entity.components.has(PlayerShipSelector)) {
        graphic.container.zIndex = ZIndex.PLAYER_SHIP;
    } else if (entity.components.has(ShipComponent)) {
        graphic.container.zIndex = ZIndex.SHIP;
    } else if (entity.components.has(AsteroidComponent)) {
        graphic.container.zIndex = ZIndex.ASTEROID;
    } else if (entity.components.has(DebrisComponent)) {
        graphic.container.zIndex = ZIndex.DEBRIS;
    } else if (entity.components.has(PlanetComponent)) {
        graphic.container.zIndex = ZIndex.PLANET;
    } else {
        graphic.container.zIndex = ZIndex.BACKDROP;
    }
    return graphic;
}

/**
 * Hands an entity its graphic on the display step it arrives, whenever
 * that needs no waiting: a pooled graphic of its animation, or a new one
 * whose sprite sheets are already loaded (AnimationGraphic.isReady).
 *
 * AnimationGraphicLoader is a ProvideAsync, and a ProvideAsync applies its
 * result a microtask AFTER the step that ran it, so on its own every new
 * entity was invisible for its first display frame and first drawn on the
 * next: a projectile one frame of flight clear of the muzzle (measured in
 * the browser: every shot; maintainer's ruling: a shot appears AT the
 * muzzle). What this cannot provide (a sheet never loaded yet) falls
 * through to the loader, as before.
 */
export const AnimationGraphicSyncLoader = new System({
    name: 'AnimationGraphicSyncLoader',
    args: [AnimationComponent, Optional(AnimationGraphicLoadedComponent),
        DisplayAssetDataResource, AnimationGraphicPoolResource,
        AsyncProviderResource, GetEntity, UUID] as const,
    step(animation, loaded, displayAssets, pool, asyncProviders, entity,
        uuid) {
        if (loaded || asyncProviders.get(AnimationGraphicLoader.name)
            ?.get(uuid)) {
            // Already provided, or a build is in flight for it.
            return;
        }
        let graphic = pool.acquire(animation);
        if (graphic) {
            graphic.reset();
        } else if (AnimationGraphic.isReady(displayAssets, animation)) {
            graphic = new AnimationGraphic({ displayAssets, animation });
            if (!graphic.built) {
                // isReady promised otherwise; the loader takes it.
                return;
            }
        } else {
            return;
        }
        entity.components.set(AnimationGraphicLoadedComponent,
            prepareGraphic(graphic, entity));
    },
    after: [ExplosionAnimationProvider],
    before: [AnimationGraphicLoader],
});

// Attaches a graphic to its fixed layer in the space container and makes it
// visible. Pooled graphics stay attached (hidden) to their layer when their
// entity dies, so skip addChild for them when already in the target layer to
// avoid removeChild/addChild splicing.
function attachGraphic(graphic: AnimationGraphic, space: PIXI.Container) {
    const targetLayer = layerForZIndex(space, graphic.container.zIndex);
    if (graphic.container.parent !== targetLayer) {
        targetLayer.addChild(graphic.container);
    }
    graphic.container.visible = true;
    if (graphic.addContainer) {
        const addLayer = addLayerForZIndex(space, graphic.container.zIndex);
        if (graphic.addContainer.parent !== addLayer) {
            addLayer.addChild(graphic.addContainer);
        }
        graphic.addContainer.visible = true;
    }
}

function detachGraphic(graphic: AnimationGraphic) {
    graphic.model?.hide();
    graphic.container.parent?.removeChild(graphic.container);
    graphic.addContainer?.parent?.removeChild(graphic.addContainer);
}

function hideGraphic(graphic: AnimationGraphic) {
    graphic.model?.hide();
    graphic.container.visible = false;
    if (graphic.addContainer) {
        graphic.addContainer.visible = false;
    }
}

// Add the graphic to the PIXI container in a synchronous system. Othewise,
// the check that makes sure the entity is still in the world may be
// invalid.
export const AnimationGraphicProvider = Provide({
    name: "AnimationGraphicProvider",
    provided: AnimationGraphicComponent,
    args: [AnimationGraphicLoadedComponent, Space, Entities, UUID] as const,
    factory(graphic, space, entities, uuid) {
        // Only add the graphic to the container if the entity still exists
        if (entities.has(uuid)) {
            attachGraphic(graphic, space);
        } else {
            console.log(`Not adding graphic for ${uuid} since it is no longer in the system`);
            // The graphic may be a pooled one that is still attached to a
            // space layer container. Detach it since nothing will clean it up.
            detachGraphic(graphic);
        }
        return graphic;
    },
    // #156 pin (shared: *).
    after: [AnimationGraphicLoader],
});

/**
 * Extra world-pixel padding around the visible viewport before an offscreen
 * AnimationGraphic container is hidden from PIXI rendering/transform updates.
 * Covers status-bar camera offset (~100px) and rotated sprite diagonals.
 */
export const VIEWPORT_CULL_PADDING_PX = 256;

/** Whether a ship's afterburner reads as engaged on the display: its
 * synced effective acceleration against its hull's own (ship_motion_display
 * afterburnerEngaged). */
function burningOf(movementPhysics: MovementPhysics | undefined,
    shipPhysics: { acceleration: number, turnRate: number } | undefined,
    ionization: { current: number, max: number } | undefined,
    jump: unknown): boolean {
    return movementPhysics !== undefined && shipPhysics !== undefined
        && afterburnerEngaged(movementPhysics.acceleration,
            shipPhysics.acceleration * ionSlowdown(ionization,
                shipPhysics.turnRate).acceleration,
            jump !== undefined);
}

/** A formation leader's glow drive, read off its display entity. */
function leaderDrive(leader: Entity['components']): GlowDrive | undefined {
    const movement = leader.get(MovementStateComponent);
    if (!movement) {
        return undefined;
    }
    return {
        accelerating: movement.accelerating,
        afterburning: burningOf(leader.get(MovementPhysicsComponent),
            leader.get(ShipPhysicsComponent), leader.get(IonizationComponent),
            leader.get(JumpComponent)),
    };
}

export const ObjectDrawSystem = new System({
    name: "ObjectDrawSystem",
    args: [MovementStateComponent, AnimationGraphicComponent, CameraFocus,
        TimeResource, UUID, Optional(WorldScreenSize),
        Optional(MovementPhysicsComponent), Optional(ShipPhysicsComponent),
        Optional(IonizationComponent), Optional(JumpComponent),
        Optional(FormationComponent), Entities,
        Optional(DisabledComponent)] as const,
    step: (movementState, graphic, cameraFocus, time, uuid, worldScreenSize,
        movementPhysics, shipPhysics, ionization, jump, formation,
        entities, disabled) => {
        // Draw at the toroidal copy of the position nearest the camera, so an
        // object just across the loop boundary (e.g. the Sol wormhole) is
        // drawn on the near side of the seam rather than a world away. The
        // player's own ship (the focus) resolves to its literal position.
        const dx = wrapNearestDelta(movementState.position.x - cameraFocus.x);
        const dy = wrapNearestDelta(movementState.position.y - cameraFocus.y);
        const drawX = cameraFocus.x + dx;
        const drawY = cameraFocus.y + dy;
        graphic.container.position.x = drawX;
        graphic.container.position.y = drawY;

        if (worldScreenSize) {
            const scale = Math.max(
                Math.abs(graphic.container.scale.x),
                Math.abs(graphic.container.scale.y),
            );
            const size = graphic.size;
            const radius = (size ? Math.max(size.x, size.y) : 0) * scale * 0.75
                + VIEWPORT_CULL_PADDING_PX;
            graphic.container.visible =
                Math.abs(dx) <= worldScreenSize.x * 0.5 + radius
                && Math.abs(dy) <= worldScreenSize.y * 0.5 + radius;
        }

        if (graphic.addContainer) {
            graphic.addContainer.position.x = drawX;
            graphic.addContainer.position.y = drawY;
            graphic.addContainer.visible = graphic.container.visible;
            graphic.addContainer.scale.x = graphic.container.scale.x;
            graphic.addContainer.scale.y = graphic.container.scale.y;
        }

        // Early-return for culled offscreen entities: skip rotation, glow,
        // banking, and afterburner display math completely.
        if (!graphic.container.visible) {
            return;
        }

        // Skip ship bank/glow smoothing allocations for non-turning,
        // non-thrusting single-layer entities (explosions, projectiles,
        // asteroids, planets) that have neither a glow layer nor banking state.
        if (graphic.sprites.has('glowImage')
            || graphic.motionDisplay !== undefined
            || movementState.turning !== 0
            || movementState.accelerating > 0) {
            // The bank set and the engine glow are smoothed on the display
            // clock (#357): a ship banks only after turning the same way for
            // BANK_DELAY_MS, and its glow ramps over GLOW_FADE_MS, so single-
            // tick steering flickers no longer flip its sprite set or blink
            // its glow. Every layer of the graphic (hull, glow, lights, weapon
            // overlay) takes the same set, and the target-pane thumbnail
            // renders this same graphic, so they all agree. An engaged
            // afterburner drives the glow brighter (reference abglow): read
            // off the effective acceleration the simulation synced.
            // A follower CARRIED on its formation station has no thrust of
            // its own (the simulation sets its velocity to its leader's):
            // it shows its leader's glow drive (glowDrive, reference
            // fighterjoin).
            const leader = formation?.carried
                ? entities.get(formation.leader)?.components : undefined;
            const drive = glowDrive({
                accelerating: movementState.accelerating,
                afterburning: burningOf(movementPhysics, shipPhysics,
                    ionization, jump),
            }, formation?.carried === true, leader && leaderDrive(leader));
            const motion = stepShipMotionDisplay(graphic.motionDisplay, uuid,
                movementState.turning,
                Math.max(drive.accelerating, cruiseGlow(movementPhysics,
                    movementState.velocity.length, disabled !== undefined)),
                time.time,
                drive.afterburning);
            graphic.motionDisplay = motion.state;
            graphic.setFramesToUse(motion.frames);

            // A fresh flicker every drawn frame on top of the smoothed
            // level (display-only randomness).
            graphic.glowAlpha = engineGlowAlpha(motion.glow, Math.random());
        }

        graphic.rotation = movementState.rotation.angle;
    },
    // AnimationGraphicProvider is a #156 pin (shared: *).
    after: [MovementSystem, AnimationGraphicProvider],
});

/**
 * Draws entities whose sprite frames are a pre-rendered animation (3D
 * asteroid tumbles, spinning weapon graphics) rather than view
 * rotations. Frames advance at TumbleAnimation.frameRate on logical
 * time; the entity's sim rotation is deliberately ignored — mapping it
 * to a frame or applying it as a screen-space sprite rotation (what
 * ObjectDrawSystem does, correct for ships) would compose two
 * unrelated rotations. Runs after ObjectDrawSystem to override it.
 * See TumbleAnimationComponent for the wëap/shän flags of future
 * consumers.
 */
export const TumbleDrawSystem = new System({
    name: 'TumbleDrawSystem',
    args: [TumbleAnimationComponent, AnimationGraphicComponent,
        TimeResource] as const,
    step(tumble, graphic, time) {
        if (!graphic.container.visible) {
            return;
        }
        const seconds = time.time / 1000;
        for (const [name, sprite] of graphic.sprites) {
            if (sprite.frames <= 0) {
                continue; // Textures still loading.
            }
            const cycles = tumble.phase
                + seconds * tumble.frameRate / sprite.frames;
            const phase = ((cycles % 1) + 1) % 1;
            if (name === 'baseImage') {
                graphic.clipPosition = { clip: 'loop', phase };
            }
            sprite.frame = Math.min(sprite.frames - 1,
                Math.floor(phase * sprite.frames));
            sprite.pixiSprite.rotation = 0;
        }
    },
    after: [ObjectDrawSystem],
});

export const AnimationGraphicCleanup = new System({
    name: 'AnimationGraphicCleanup',
    events: [DeleteEvent],
    args: [AnimationGraphicComponent, AnimationGraphicPoolResource,
        Space] as const,
    step: (graphic, pool, _space) => {
        // The pool keys the graphic by what it was BUILT from, not by the
        // entity's current AnimationComponent — those can differ (see
        // AnimationGraphicPool.release).
        if (pool.release(graphic)) {
            // Keep the graphic attached to its layer container but hidden so
            // that reusing it does not pay for removeChild / addChild, which
            // splice the container's children array.
            hideGraphic(graphic);
        } else {
            detachGraphic(graphic);
        }
    }
});

/**
 * An entity whose animation changed under its graphic gets a new graphic.
 *
 * AnimationGraphicLoader builds a graphic once per entity (it has no
 * `update:` list) and the graphic captures its sprites at construction, so
 * an entity that keeps its uuid but changes what it draws would go on
 * drawing the old one:
 *
 * - a SHIP that changes hull: an in-flight `Cxxx` / `Exxx` / `Hxxx`
 *   (nova_plugin/missions/mission_ship_change.ts) replaces the player's
 *   ship at the same uuid, and the display entity is updated in place;
 * - a PROJECTILE whose uuid a rollback re-mints for another weapon.
 *   Projectile uuids come from the system's IdFactory
 *   (`nova:184:projectile:143`), whose counter is simulation state that a
 *   rollback restores, so the resimulation can hand the same uuid to a
 *   different shot (an NPC's missile where the prediction had the
 *   player's blaster). The display diffs by uuid: it sees the old entity
 *   with a new AnimationComponent, and the shot flew with the other
 *   weapon's sprite for its whole life.
 *
 * This hands the old graphic back exactly as AnimationGraphicCleanup does
 * when an entity is deleted (filed under what it was BUILT from, so the
 * pool stays clean), and drops the graphic components so the entity gets
 * one for the animation it carries now, on this same step when
 * AnimationGraphicSyncLoader can provide it.
 *
 * Compared by animation id: two hulls sharing a shän draw the same
 * sprites, and the decoded component of an unchanged entity is a fresh
 * object every frame.
 */
export const AnimationGraphicAnimationChangeSystem = new System({
    name: 'AnimationGraphicAnimationChange',
    args: [AnimationComponent, AnimationGraphicComponent,
        AnimationGraphicPoolResource, Space, GetEntity] as const,
    step(animation, graphic, poolResource, space, entity) {
        const current = currentIfDraft(animation);
        const graphicNow = originalIfDraft(graphic);
        const built = graphicNow.builtAnimation;
        if (!built || !current || built.id === current.id) {
            return;
        }
        const pool = originalIfDraft(poolResource);
        if (pool.release(graphicNow)) {
            hideGraphic(graphicNow);
        } else {
            detachGraphic(graphicNow);
        }
        entity.components.delete(AnimationGraphicComponent);
        entity.components.delete(AnimationGraphicLoadedComponent);
    },
    before: [AnimationGraphicSyncLoader, AnimationGraphicLoader],
});

export const AnimationGraphicInsert = new System({
    name: 'AnimationGraphicInsert',
    events: [AddEvent],
    args: [AnimationGraphicComponent, Space] as const,
    step(graphic, space) {
        attachGraphic(graphic, space);
    }
});

/**
 * Draws ships that overlap another ship whole (hull, then its glow) in
 * ship order, as main did, and leaves every other ship's additive layer
 * batched in `shipAdd` (ship_glow_order.ts). After ObjectDrawSystem and
 * TumbleDrawSystem, which place and cull the containers this compares.
 */
export const ShipGlowOrderSystem = new System({
    name: 'ShipGlowOrderSystem',
    // Optional: a world built without Display.build (some specs) has a
    // bare Space and no layers to order.
    args: [Optional(SpaceLayersResource), SingletonComponent] as const,
    step(layers) {
        if (layers) {
            shipGlowOrderFor(layers).update(layers);
        }
    },
    after: [ObjectDrawSystem, TumbleDrawSystem],
});

export const AnimationGraphicPlugin: Plugin = {
    name: 'AnimationGraphicPlugin',
    build(world) {
        world.resources.set(AnimationGraphicPoolResource,
            new AnimationGraphicPool());
        world.addSystem(AnimationGraphicLoader);
        world.addSystem(AnimationGraphicSyncLoader);
        world.addSystem(AnimationGraphicProvider);
        world.addSystem(ObjectDrawSystem);
        world.addSystem(TumbleDrawSystem);
        world.addSystem(ShipGlowOrderSystem);
        world.addSystem(AnimationGraphicCleanup);
        world.addSystem(AnimationGraphicInsert);
        world.addSystem(AnimationGraphicAnimationChangeSystem);
    },
    remove(world) {
        world.removeSystem(AnimationGraphicLoader);
        world.removeSystem(AnimationGraphicSyncLoader);
        world.removeSystem(AnimationGraphicProvider);
        world.removeSystem(ObjectDrawSystem);
        world.removeSystem(TumbleDrawSystem);
        world.removeSystem(ShipGlowOrderSystem);
        world.removeSystem(AnimationGraphicCleanup);
        world.removeSystem(AnimationGraphicInsert);
        world.removeSystem(AnimationGraphicAnimationChangeSystem);
        world.resources.delete(AnimationGraphicPoolResource);
    }
}
