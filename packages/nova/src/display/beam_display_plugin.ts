import { Entities } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { Position, wrapNearestDelta } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { EntityMap } from 'nova_ecs/entity_map';
import { MovementState, MovementStateComponent, MovementSystem } from "nova_ecs/plugins/movement_plugin";
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import {
    aimBeam, anchorBeam, BeamDataComponent, beamOnScreenDuration,
    beamShotDuration, BeamState, BeamStateComponent, BeamSystem,
} from "../nova_plugin/combat/index.js";
import { SourceComponent, TargetComponent } from '../nova_plugin/ship/index.js';
import { CollisionSystem, CreateTime } from '../nova_plugin/core/index.js';
import { defaultSimulationTime, SimulationTimeResource } from "./simulation_time.js";
import { CameraFocus, layerForZIndex, Space } from "./space_resource.js";
import {
    ProjectileRenderStore, ProjectileRenderStoreResource,
} from "../communication/packed_render_frame.js";
import { ZIndex } from "./z_index.js";
import { SecondaryExplosionSystem } from "./explosion_plugin.js";
import { DebrisDrawSystem } from "./asteroid_display_plugin.js";


/**
 * The one Graphics every beam is drawn into. Exported for the spec,
 * which substitutes a recorder (PIXI.Graphics needs a DOM canvas).
 */
export const BeamGraphicsResource = new Resource<PIXI.Graphics>('BeamGraphics');

/**
 * How much of a beam's CORONA to draw at `elapsedMs` into its life, per
 * the wëap Decay rule for beams (EVN Bible ~:3437): "If Decay is greater
 * than zero, the beam will 'shrink' before it disappears from the
 * screen. The actual time the beam spends on screen will be Count + 16 -
 * CoronaFalloff".
 *
 * MEASURED (reference "Beam decay and projectile fade (E10), wave 40"):
 * the "shrink" is not of the LENGTH: a Count-30 Decay beam stayed 300 px
 * long to its last frame while its corona thinned (pixel count -20%)
 * over the tail. So the beam is drawn full length and full core width for
 * its whole life, and its corona's width over the core goes LINEARLY from
 * full at the Count (`shotDurationMs`, the damage window) to nothing at
 * `onScreenDurationMs` (GUESS for the curve). Without a positive decay,
 * or with no tail (onScreen <= Count), the corona is full throughout.
 * DISPLAY-ONLY: the sim's damage window already closes at Count. Pure
 * arithmetic on sim flight time (see ProjectileFadeSystem for why the
 * display's mirrored sim clock, not its wall clock, is the time source),
 * so every peer draws the same.
 *
 * Not changed here: the Count's unit. NovaJS counts beam Count (and the
 * tail) in 1/30 s; the same section saw a Count-30 beam for 0.53 s (about
 * 1/56 s a unit, perhaps the original's drawing rate), flagged there for
 * one more check before any change.
 */
export function beamCoronaFraction(decay: number, shotDurationMs: number,
    onScreenDurationMs: number, elapsedMs: number): number {
    const tailMs = onScreenDurationMs - shotDurationMs;
    if (!(decay > 0) || !(tailMs > 0)) {
        return 1;
    }
    const fraction = 1 - (elapsedMs - shotDurationMs) / tailMs;
    return Math.max(0, Math.min(1, fraction));
}

export const ClearBeams = new System({
    name: 'ClearBeams',
    args: [BeamGraphicsResource, SingletonComponent] as const,
    step(beamGraphics) {
        if (beamGraphics.visible) {
            beamGraphics.clear();
            beamGraphics.visible = false;
        }
    },
    // #156 pin (shared: *): BeamDisplayPlugin registers after ExplosionPlugin.
    after: [SecondaryExplosionSystem],
});

function setLineStyle(graphics: PIXI.Graphics, width: number, color: number, alpha: number = 1) {
    if (color > 0xFFFFFF) {
        const alphaComponent = ((color >> 24) & 0xFF) / 255;
        color = color & 0xFFFFFF;
        alpha = alpha * alphaComponent;
    }
    graphics.lineStyle(width, color, alpha);
}

/**
 * Where a beam is drawn from: the toroidal copy of its origin nearest
 * the camera, exactly as ObjectDrawSystem places every sprite. The
 * world wraps at ±BOUNDARY, and a ship just across the seam is drawn on
 * the near side — its beam has to start there too, or it is rendered a
 * whole WORLD_SIZE away (invisible) while the ship, its shots and its
 * target corners sit right next to the player. Exported for the spec.
 *
 * A plain Vector, not a Position: the nearest copy lies OUTSIDE
 * [-BOUNDARY, BOUNDARY) by construction, and Position's constructor
 * would wrap it straight back to the far side. (Building the far end
 * with Position.add had the same problem for a beam crossing the seam.)
 */
export function beamOrigin(position: { x: number, y: number },
    cameraFocus: { x: number, y: number }): Vector {
    return new Vector(
        cameraFocus.x + wrapNearestDelta(position.x - cameraFocus.x),
        cameraFocus.y + wrapNearestDelta(position.y - cameraFocus.y));
}

/**
 * Where a beam is drawn this frame, in world coordinates: re-anchored to
 * the DRAWN movement of the entity that fired it (and, for a turret beam,
 * re-aimed at its target's drawn position) by the simulation's own rule
 * (anchorBeam / aimBeam). Exported for the spec.
 *
 * Why: the display extrapolates every ship between simulation snapshots
 * (MovementExtrapolationPlugin), and a beam is not extrapolated (it has
 * no MovementPhysics). So on every display frame that got no fresh
 * snapshot, and by the snapshot's lead on one that landed late, the ship
 * was drawn a frame of flight ahead of the beam it was firing, and the
 * beam trailed behind its gun: an Ion Cannon on a Pirate Valkyrie at full
 * speed sat 2-4 px off the hull on about half the frames (Matthew's
 * novajs.net playtest, 2026-11-24). The simulation already anchors a beam
 * to its ship every tick; this applies the same anchor to what is drawn.
 *
 * A beam whose source is not in this world (its firer already gone, or a
 * submunition beam whose parent shot expired) draws where the simulation
 * last put it, as before.
 */
export function drawnBeamPose(movement: MovementState, beamState: BeamState,
    source: string | undefined, target: string | undefined,
    entities: EntityMap, packedProjectiles?: ProjectileRenderStore):
    { position: Position, rotation: Angle } {
    const sourceMovement = source === undefined ? undefined
        : entities.get(source)?.components.get(MovementStateComponent);
    if (!sourceMovement) {
        return { position: movement.position, rotation: movement.rotation };
    }
    const { position, rotation } =
        anchorBeam(sourceMovement, beamState.exitPointData);
    const targetPosition = target === undefined ? undefined
        : entities.get(target)?.components.get(MovementStateComponent)
            ?.position ?? packedTargetPosition(target, packedProjectiles);
    if (beamState.pointToTarget && !targetPosition) {
        // The simulation ends a turret beam whose target is gone; until
        // that reaches this world, keep the aim it last had.
        return {
            position,
            rotation: movement.rotation,
        };
    }
    return {
        position,
        rotation: aimBeam(position, rotation, beamState, targetPosition),
    };
}

/**
 * Where a beam's target is drawn when it is a shot on the packed
 * projectile lane (a missile under point-defense fire): such shots have no
 * display entity, only a slot in ProjectileRenderStore, drawn extrapolated
 * past its snapshot exactly as far as the projectile renderer drew it this
 * frame. Without this a PD beam kept the aim of its last snapshot while
 * the missile it hit was drawn a frame of flight further on.
 */
function packedTargetPosition(target: string,
    packedProjectiles: ProjectileRenderStore | undefined): Position | undefined {
    const drawn = packedProjectiles?.drawnPosition(target);
    return drawn && new Position(drawn.x, drawn.y);
}

/**
 * Exported for the spec; the plugin adds it. Reads only the synced beam
 * state, the synced (and extrapolated) movement of its firer and target,
 * and this client's camera, so peers see the same beam.
 */
export const BeamDisplaySystem: System = new System({
    name: 'BeamDisplay',
    args: [BeamDataComponent, BeamStateComponent, MovementStateComponent,
        BeamGraphicsResource, CameraFocus, Optional(CreateTime),
        SimulationTimeResource, Optional(SourceComponent),
        Optional(TargetComponent), Entities,
        Optional(ProjectileRenderStoreResource)] as const,
    step(beamData, beamState, movement, beamGraphics, cameraFocus, createTime,
        simTime, source, target, entities, packedProjectiles) {
        beamGraphics.visible = true;
        const { width, beamColor, coronaColor, coronaFalloff, length: dataLength, lightningAmplitude, lightningDensity }
            = beamData.beamAnimation;
        // A decaying beam keeps its length and thins its corona over the
        // tail (beamCoronaFraction); a beam with no CreateTime (never
        // expected) draws its full corona.
        const corona = createTime === undefined ? 1 : beamCoronaFraction(
            beamData.decay, beamShotDuration(beamData, beamState),
            beamOnScreenDuration(beamData, beamState),
            simTime.time - createTime);
        const length = Math.min(dataLength, beamState.hitDist ?? Infinity);
        const pose = drawnBeamPose(movement, beamState, source,
            target?.target, entities, packedProjectiles);
        const origin = beamOrigin(pose.position, cameraFocus);
        const destination = pose.rotation.getUnitVector()
            .scale(length).add(origin);
        //const rng = seedrandom.alea(uuid);  //for if not randomized every frame
        const rng = Math.random;
        const lightningAmplitudeScale = 2;
        if (lightningDensity > 0) {
            beamGraphics.moveTo(origin.x, origin.y);
            setLineStyle(beamGraphics, width, beamColor);
            const direction = destination.subtract(origin);
            for (let i = 1; i <= lightningDensity; i++) {
                const center = origin.add(direction.scale(i / (lightningDensity + 2)));
                const offset = {
                    x: (rng() * 2 - 1) * lightningAmplitude * lightningAmplitudeScale,
                    y: (rng() * 2 - 1) * lightningAmplitude * lightningAmplitudeScale
                };
                const point = center.add(offset);
                beamGraphics.lineTo(point.x, point.y);
            }
            beamGraphics.lineTo(destination.x, destination.y);
        } else {

            // Corona width is 1 with no falloff
            // higher falloff is faster
            const coronaScale = 2 * 16;
            const coronaWidth = coronaScale / coronaFalloff;
            const coronaSteps = coronaWidth / 2;
            // The corona's width over the core, thinned by Decay's tail.
            if (corona <= 0) {
                // Fully thinned: only the core is left.
            } else if (coronaFalloff >= 2) {
                for (let i = 0; i < coronaSteps; i++) {
                    setLineStyle(beamGraphics,
                        width + (2 + i * coronaWidth / coronaSteps) * corona,
                        coronaColor, 1 / coronaSteps);
                    beamGraphics.moveTo(origin.x, origin.y);
                    beamGraphics.lineTo(destination.x, destination.y);
                }
            } else {
                setLineStyle(beamGraphics, width + 2 * corona, coronaColor);
                beamGraphics.moveTo(origin.x, origin.y);
                beamGraphics.lineTo(destination.x, destination.y);
            }
            beamGraphics.moveTo(origin.x, origin.y);
            setLineStyle(beamGraphics, width, beamColor);
            beamGraphics.lineTo(destination.x, destination.y);
        }
    },
    // DebrisDrawSystem is a #156 pin (shared: SimulationTime).
    // MovementSystem: the display's extrapolation (MovementExtrapolationPlugin)
    // moves the firing ship THIS step, and drawnBeamPose must read the
    // position the ship's sprite is drawn at, not the one before it.
    // (PackedProjectileRenderSystem runs before this one: see its
    // `before`.)
    after: [ClearBeams, BeamSystem, CollisionSystem, DebrisDrawSystem,
        MovementSystem],
    before: []
});


export const BeamDisplayPlugin: Plugin = {
    name: 'BeamDisplayPlugin',
    build(world) {
        const space = world.resources.get(Space);
        if (!space) {
            throw new Error('Expected space resource');
        }
        const beamGraphics = new PIXI.Graphics();
        beamGraphics.name = 'BeamGraphics';
        beamGraphics.visible = false;
        // Above every ship: a beam's origin is an exit point ON the
        // firing hull, so at the default zIndex of 0 the whole first
        // stretch of the beam was hidden under the ship that fired it
        // (very visible on the Fed Carrier's ion cannons).
        beamGraphics.zIndex = ZIndex.BEAM;
        world.resources.set(BeamGraphicsResource, beamGraphics);
        layerForZIndex(space, ZIndex.BEAM).addChild(beamGraphics);
        // The mirrored sim clock the corona's decay reads; applySimulationFrame
        // overwrites it every frame (same arrangement as ProjectileFadePlugin).
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(ClearBeams);
        world.addSystem(BeamDisplaySystem);
    },
    remove(world) {
        const beamGraphics = world.resources.get(BeamGraphicsResource);
        beamGraphics?.parent?.removeChild(beamGraphics);
        // Per world: removed but not destroyed, every system's beam layer
        // (and its geometry) outlived the world.
        beamGraphics?.destroy();
        world.removeSystem(BeamDisplaySystem);
        world.removeSystem(ClearBeams);
        world.resources.delete(BeamGraphicsResource);
    }
}
