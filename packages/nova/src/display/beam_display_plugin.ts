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
import { VIEWPORT_CULL_PADDING_PX } from "./animation_graphic_plugin.js";
import { WorldScreenSize } from "./screen_size_plugin.js";
import { defaultSimulationTime, SimulationTimeResource } from "./simulation_time.js";
import { CameraFocus, layerForZIndex, Space } from "./space_resource.js";
import { ZIndex } from "./z_index.js";
import { SecondaryExplosionSystem } from "./explosion_plugin.js";
import { DebrisDrawSystem } from "./asteroid_display_plugin.js";

/**
 * Per-instance vertex layout for beams and lightning segments (16 floats = 64 bytes):
 *   0  aP0P1         vec4  (x0, y0, x1, y1) world endpoints
 *  16  aWidths       vec4  (coreHalfW, outerHalfW, falloffMode, 0)
 *                          falloffMode: >0.5 linear corona, >=0 flat corona, <0 core only
 *  32  aCoreColor    vec4  (r, g, b, a) in [0, 1]
 *  48  aCoronaColor  vec4  (r, g, b, a) in [0, 1]
 */
export const BEAM_INSTANCE_FLOATS = 16;
export const BEAM_INSTANCE_BYTES = BEAM_INSTANCE_FLOATS * 4;
export const DEFAULT_BEAM_CAPACITY = 512;

const BEAM_VERTEX_SRC = `
precision highp float;

attribute vec2 aQuad;
attribute vec4 aP0P1;
attribute vec4 aWidths;
attribute vec4 aCoreColor;
attribute vec4 aCoronaColor;

uniform mat3 translationMatrix;
uniform mat3 projectionMatrix;

varying float vPerpDist;
varying vec4 vWidths;
varying vec4 vCoreColor;
varying vec4 vCoronaColor;

void main(void) {
    vec2 p0 = aP0P1.xy;
    vec2 p1 = aP0P1.zw;
    vec2 dir = p1 - p0;
    float len = length(dir);
    float valid = step(1e-4, len);
    vec2 axis = dir / max(len, 1e-4);
    vec2 perp = vec2(-axis.y, axis.x);
    float maxHalf = (max(aWidths.x, aWidths.y) + 1.0) * valid;
    float along = aQuad.x * 0.5 + 0.5;
    vec2 world = mix(p0, p1, along) + perp * (aQuad.y * maxHalf);
    gl_Position = vec4(
        (projectionMatrix * translationMatrix * vec3(world, 1.0)).xy, 0.0, 1.0);
    vPerpDist = aQuad.y * maxHalf;
    vWidths = aWidths;
    vCoreColor = aCoreColor;
    vCoronaColor = aCoronaColor;
}
`;

/**
 * Single-pass analytical beam core + corona fragment shader.
 * Replaces 8-16 stacked translucent PIXI.Graphics line strokes per beam with
 * one exact perpendicular-distance evaluation per pixel (8x less fragment
 * overdraw, zero CPU triangulation, 1 draw call for all beams & lightning).
 */
const BEAM_FRAGMENT_SRC = `
precision mediump float;

varying float vPerpDist;
varying vec4 vWidths;
varying vec4 vCoreColor;
varying vec4 vCoronaColor;

void main(void) {
    float d = abs(vPerpDist);
    float coreHalf = vWidths.x;
    float outerHalf = vWidths.y;
    float mode = vWidths.z;

    float coreCov = 1.0 - smoothstep(max(0.0, coreHalf - 0.5), coreHalf + 0.5, d);
    float coreA = vCoreColor.a * coreCov;

    float coronaA = 0.0;
    if (mode >= 0.0 && outerHalf > coreHalf) {
        float outerCov = 1.0 - smoothstep(max(0.0, outerHalf - 0.5), outerHalf + 0.5, d);
        if (mode > 0.5) {
            float t = clamp((outerHalf - d) / max(outerHalf - coreHalf, 1e-4), 0.0, 1.0);
            coronaA = (1.0 - exp(-vCoronaColor.a * t * 1.15)) * outerCov;
        } else {
            coronaA = vCoronaColor.a * outerCov;
        }
    }

    vec3 rgb = vCoreColor.rgb * coreA + vCoronaColor.rgb * coronaA * (1.0 - coreA);
    float a = coreA + coronaA * (1.0 - coreA);
    if (a <= 0.001) {
        discard;
    }
    gl_FragColor = vec4(rgb, a);
}
`;

function pixiBuffer(data: Float32Array | Uint16Array,
    isStatic: boolean, index: boolean): PIXI.Buffer {
    return new PIXI.Buffer(data as unknown as PIXI.IArrayBuffer, isStatic, index);
}

/**
 * Pre-allocated instanced WebGL mesh rendering all active straight beams,
 * coronas, and lightning segments in a single draw call with zero per-frame
 * allocations or CPU line triangulation.
 */
export class BeamBatchMesh extends PIXI.Container {
    capacity: number;
    data: Float32Array;
    bytes: Uint8Array;
    count = 0;

    private quadBuffer?: PIXI.Buffer;
    private indexBuffer?: PIXI.Buffer;
    private instanceBuffer?: PIXI.Buffer;
    private geometry?: PIXI.Geometry;
    private shader?: PIXI.Shader;
    private state?: PIXI.State;
    private needsFullUpload = true;

    constructor(initialCapacity = DEFAULT_BEAM_CAPACITY) {
        super();
        this.name = 'BeamBatchMesh';
        this.visible = false;
        this.capacity = initialCapacity;
        const buf = new ArrayBuffer(initialCapacity * BEAM_INSTANCE_BYTES);
        this.data = new Float32Array(buf);
        this.bytes = new Uint8Array(buf);
    }

    reset(): void {
        this.count = 0;
        this.visible = false;
    }

    addSegment(
        x0: number, y0: number, x1: number, y1: number,
        coreHalfW: number, outerHalfW: number, falloffMode: number,
        coreColor: number, coronaColor: number,
    ): void {
        if (this.count >= this.capacity) {
            this.grow();
        }
        const o = this.count * BEAM_INSTANCE_FLOATS;
        const d = this.data;
        d[o] = x0;
        d[o + 1] = y0;
        d[o + 2] = x1;
        d[o + 3] = y1;
        d[o + 4] = coreHalfW;
        d[o + 5] = outerHalfW;
        d[o + 6] = falloffMode;
        d[o + 7] = 0;

        let coreAlpha = 1;
        let coreRgb = coreColor;
        if (coreRgb > 0xFFFFFF) {
            coreAlpha = ((coreRgb >>> 24) & 0xFF) / 255;
            coreRgb = coreRgb & 0xFFFFFF;
        }
        d[o + 8] = ((coreRgb >> 16) & 0xFF) / 255;
        d[o + 9] = ((coreRgb >> 8) & 0xFF) / 255;
        d[o + 10] = (coreRgb & 0xFF) / 255;
        d[o + 11] = coreAlpha;

        let coronaAlpha = 1;
        let coronaRgb = coronaColor;
        if (coronaRgb > 0xFFFFFF) {
            coronaAlpha = ((coronaRgb >>> 24) & 0xFF) / 255;
            coronaRgb = coronaRgb & 0xFFFFFF;
        }
        d[o + 12] = ((coronaRgb >> 16) & 0xFF) / 255;
        d[o + 13] = ((coronaRgb >> 8) & 0xFF) / 255;
        d[o + 14] = (coronaRgb & 0xFF) / 255;
        d[o + 15] = coronaAlpha;

        this.count++;
        this.visible = true;
    }

    private grow(): void {
        const nextCap = this.capacity * 2;
        const buf = new ArrayBuffer(nextCap * BEAM_INSTANCE_BYTES);
        const nextData = new Float32Array(buf);
        nextData.set(this.data);
        this.capacity = nextCap;
        this.data = nextData;
        this.bytes = new Uint8Array(buf);
        if (this.instanceBuffer) {
            this.instanceBuffer.update(nextData as unknown as PIXI.IArrayBuffer);
        }
        this.needsFullUpload = true;
    }

    private ensureGlResources(): boolean {
        if (this.geometry && this.shader && this.state && this.instanceBuffer) {
            return true;
        }
        try {
            this.quadBuffer = pixiBuffer(
                new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), true, false);
            this.indexBuffer = pixiBuffer(
                new Uint16Array([0, 1, 2, 0, 2, 3]), true, true);
            this.instanceBuffer = pixiBuffer(this.data, false, false);
            const stride = BEAM_INSTANCE_BYTES;
            this.geometry = new PIXI.Geometry()
                .addAttribute('aQuad', this.quadBuffer, 2, false, PIXI.TYPES.FLOAT)
                .addAttribute('aP0P1', this.instanceBuffer, 4, false,
                    PIXI.TYPES.FLOAT, stride, 0, true)
                .addAttribute('aWidths', this.instanceBuffer, 4, false,
                    PIXI.TYPES.FLOAT, stride, 16, true)
                .addAttribute('aCoreColor', this.instanceBuffer, 4, false,
                    PIXI.TYPES.FLOAT, stride, 32, true)
                .addAttribute('aCoronaColor', this.instanceBuffer, 4, false,
                    PIXI.TYPES.FLOAT, stride, 48, true)
                .addIndex(this.indexBuffer);
            this.shader = PIXI.Shader.from(BEAM_VERTEX_SRC, BEAM_FRAGMENT_SRC, {});
            this.state = PIXI.State.for2d();
            this.state.blendMode = PIXI.BLEND_MODES.NORMAL;
            this.state.depthTest = false;
            this.needsFullUpload = true;
            return true;
        } catch {
            return false;
        }
    }

    protected override _render(renderer: PIXI.Renderer): void {
        if (this.count <= 0 || !renderer.gl) {
            return;
        }
        if (!this.ensureGlResources()) {
            return;
        }
        const buffer = this.instanceBuffer!;
        const glBuffer = buffer._glBuffers[renderer.CONTEXT_UID];
        if (this.needsFullUpload || !glBuffer
            || glBuffer.byteLength < buffer.data.byteLength) {
            buffer.update(this.data as unknown as PIXI.IArrayBuffer);
            this.needsFullUpload = false;
        } else {
            const gl = renderer.gl;
            renderer.buffer.bind(buffer);
            gl.bufferSubData(
                buffer.type, 0,
                this.bytes.subarray(0, this.count * BEAM_INSTANCE_BYTES),
            );
            glBuffer.updateID = buffer._updateID;
        }
        renderer.batch.flush();
        const shader = this.shader!;
        shader.uniforms.translationMatrix =
            this.transform.worldTransform.toArray(true);
        renderer.shader.bind(shader);
        renderer.state.set(this.state!);
        renderer.geometry.bind(this.geometry!, shader);
        renderer.geometry.draw(PIXI.DRAW_MODES.TRIANGLES, 6, 0, this.count);
    }

    protected override _calculateBounds(): void { }

    override destroy(options?: boolean | PIXI.IDestroyOptions): void {
        this.geometry?.destroy();
        this.instanceBuffer?.destroy();
        this.quadBuffer?.destroy();
        this.indexBuffer?.destroy();
        this.shader?.destroy();
        super.destroy(options);
    }
}

/**
 * The beam renderer resource. Production builds install a {@link BeamBatchMesh}
 * (1 instanced WebGL draw call, analytical corona shader); unit tests may still
 * substitute a mock `PIXI.Graphics` recorder.
 */
export const BeamGraphicsResource =
    new Resource<BeamBatchMesh | PIXI.Graphics>('BeamGraphics');

/**
 * How much of a beam's CORONA to draw at `elapsedMs` into its life, per
 * the wëap Decay rule for beams (EVN Bible ~:3437): "If Decay is greater
 * than zero, the beam will 'shrink' before it disappears from the
 * screen. The actual time the beam spends on screen will be Count + 16 -
 * CoronaFalloff".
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
        if (beamGraphics instanceof BeamBatchMesh) {
            if (beamGraphics.count > 0 || beamGraphics.visible) {
                beamGraphics.reset();
            }
        } else if (beamGraphics.visible) {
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
 * the camera, exactly as ObjectDrawSystem places every sprite. Exported for
 * the spec.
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
 */
export function drawnBeamPose(movement: MovementState, beamState: BeamState,
    source: string | undefined, target: string | undefined,
    entities: EntityMap): { position: Position, rotation: Angle } {
    const sourceMovement = source === undefined ? undefined
        : entities.get(source)?.components.get(MovementStateComponent);
    if (!sourceMovement) {
        return { position: movement.position, rotation: movement.rotation };
    }
    const { position, rotation } =
        anchorBeam(sourceMovement, beamState.exitPointData);
    const targetPosition = target === undefined ? undefined
        : entities.get(target)?.components.get(MovementStateComponent)
            ?.position;
    if (beamState.pointToTarget && !targetPosition) {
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

/** Reused scalar scratch struct so BeamDisplaySystem allocates zero Vectors/Positions. */
const poseScratch = { ox: 0, oy: 0, angle: 0 };

/**
 * Allocation-free scalar equivalent of `drawnBeamPose` + `beamOrigin`: writes
 * the camera-wrapped origin `(ox, oy)` and heading `angle` into `poseScratch`.
 */
function computeDrawnBeamScalar(
    movement: MovementState,
    beamState: BeamState,
    source: string | undefined,
    target: string | undefined,
    entities: EntityMap,
    cameraFocus: { x: number, y: number },
): void {
    const sourceMovement = source === undefined ? undefined
        : entities.get(source)?.components.get(MovementStateComponent);
    let px: number;
    let py: number;
    let angle: number;
    if (!sourceMovement) {
        px = movement.position.x;
        py = movement.position.y;
        angle = movement.rotation.angle;
    } else {
        const srcAngle = sourceMovement.rotation.angle;
        px = sourceMovement.position.x;
        py = sourceMovement.position.y;
        const exit = beamState.exitPointData;
        if (exit) {
            const ep = exit.position;
            const ex = ep[0];
            const ey = -ep[1];
            const c = Math.cos(srcAngle);
            const s = Math.sin(srcAngle);
            const rx = c * ex - s * ey;
            const ry = s * ex + c * ey;
            const compress = Math.abs(srcAngle) < Math.PI / 2
                ? exit.upCompress : exit.downCompress;
            px = wrapNearestDelta(px + (rx * compress[0]) / 100);
            py = wrapNearestDelta(py + (ry * compress[1]) / 100 - ep[2]);
        }
        const targetPos = target === undefined ? undefined
            : entities.get(target)?.components.get(MovementStateComponent)?.position;
        if (beamState.pointToTarget) {
            if (!targetPos) {
                angle = movement.rotation.angle;
            } else {
                const tdx = wrapNearestDelta(targetPos.x - px);
                const tdy = wrapNearestDelta(targetPos.y - py);
                angle = Math.atan2(tdx, -tdy);
                if (beamState.aimOffset) {
                    angle += beamState.aimOffset;
                }
            }
        } else {
            angle = srcAngle;
            if (beamState.aimOffset) {
                angle += beamState.aimOffset;
            }
        }
    }
    poseScratch.ox = cameraFocus.x + wrapNearestDelta(px - cameraFocus.x);
    poseScratch.oy = cameraFocus.y + wrapNearestDelta(py - cameraFocus.y);
    poseScratch.angle = angle;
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
        Optional(WorldScreenSize)] as const,
    step(beamData, beamState, movement, beamGraphics, cameraFocus, createTime,
        simTime, source, target, entities, worldScreenSize) {
        const {
            width, beamColor, coronaColor, coronaFalloff,
            length: dataLength, lightningAmplitude, lightningDensity,
        } = beamData.beamAnimation;
        const corona = createTime === undefined ? 1 : beamCoronaFraction(
            beamData.decay, beamShotDuration(beamData, beamState),
            beamOnScreenDuration(beamData, beamState),
            simTime.time - createTime);
        const length = Math.min(dataLength, beamState.hitDist ?? Infinity);
        computeDrawnBeamScalar(
            movement, beamState, source, target?.target, entities, cameraFocus);
        const ox = poseScratch.ox;
        const oy = poseScratch.oy;
        const dx = Math.sin(poseScratch.angle) * length;
        const dy = -Math.cos(poseScratch.angle) * length;
        const x1 = ox + dx;
        const y1 = oy + dy;

        if (beamGraphics instanceof BeamBatchMesh) {
            // Compute corona outer half-width & falloff mode.
            const coreHalfW = width * 0.5;
            let outerHalfW = coreHalfW;
            let falloffMode = -1;
            if (!(lightningDensity > 0) && corona > 0) {
                if (coronaFalloff >= 2) {
                    const coronaWidth = (2 * 16) / coronaFalloff;
                    outerHalfW = (width + (2 + coronaWidth) * corona) * 0.5;
                    falloffMode = 1;
                } else {
                    outerHalfW = (width + 2 * corona) * 0.5;
                    falloffMode = 0;
                }
            }

            // Frustum cull beam AABB before writing into GPU instance buffer.
            if (worldScreenSize) {
                const pad = (lightningDensity > 0
                    ? Math.max(coreHalfW, lightningAmplitude * 2)
                    : outerHalfW) + VIEWPORT_CULL_PADDING_PX;
                const minX = ox < x1 ? ox : x1;
                const maxX = ox > x1 ? ox : x1;
                const minY = oy < y1 ? oy : y1;
                const maxY = oy > y1 ? oy : y1;
                const halfW = worldScreenSize.x * 0.5 + pad;
                const halfH = worldScreenSize.y * 0.5 + pad;
                if (maxX < cameraFocus.x - halfW || minX > cameraFocus.x + halfW
                    || maxY < cameraFocus.y - halfH || minY > cameraFocus.y + halfH) {
                    return;
                }
            }

            if (lightningDensity > 0) {
                const amp = lightningAmplitude * 2;
                const denom = lightningDensity + 2;
                let prevX = ox;
                let prevY = oy;
                for (let i = 1; i <= lightningDensity; i++) {
                    const t = i / denom;
                    const px = ox + dx * t + (Math.random() * 2 - 1) * amp;
                    const py = oy + dy * t + (Math.random() * 2 - 1) * amp;
                    beamGraphics.addSegment(
                        prevX, prevY, px, py,
                        coreHalfW, coreHalfW, -1, beamColor, beamColor,
                    );
                    prevX = px;
                    prevY = py;
                }
                beamGraphics.addSegment(
                    prevX, prevY, x1, y1,
                    coreHalfW, coreHalfW, -1, beamColor, beamColor,
                );
            } else {
                beamGraphics.addSegment(
                    ox, oy, x1, y1,
                    coreHalfW, outerHalfW, falloffMode, beamColor, coronaColor,
                );
            }
            return;
        }

        // Legacy PIXI.Graphics / unit-test recorder path (allocation-free scalar math).
        beamGraphics.visible = true;
        if (lightningDensity > 0) {
            const amp = lightningAmplitude * 2;
            const denom = lightningDensity + 2;
            beamGraphics.moveTo(ox, oy);
            setLineStyle(beamGraphics, width, beamColor);
            for (let i = 1; i <= lightningDensity; i++) {
                const t = i / denom;
                beamGraphics.lineTo(
                    ox + dx * t + (Math.random() * 2 - 1) * amp,
                    oy + dy * t + (Math.random() * 2 - 1) * amp,
                );
            }
            beamGraphics.lineTo(x1, y1);
        } else {
            const coronaScale = 2 * 16;
            const coronaWidth = coronaScale / coronaFalloff;
            const coronaSteps = coronaWidth / 2;
            if (corona <= 0) {
                // Fully thinned: only the core is left.
            } else if (coronaFalloff >= 2) {
                for (let i = 0; i < coronaSteps; i++) {
                    setLineStyle(beamGraphics,
                        width + (2 + i * coronaWidth / coronaSteps) * corona,
                        coronaColor, 1 / coronaSteps);
                    beamGraphics.moveTo(ox, oy);
                    beamGraphics.lineTo(x1, y1);
                }
            } else {
                setLineStyle(beamGraphics, width + 2 * corona, coronaColor);
                beamGraphics.moveTo(ox, oy);
                beamGraphics.lineTo(x1, y1);
            }
            beamGraphics.moveTo(ox, oy);
            setLineStyle(beamGraphics, width, beamColor);
            beamGraphics.lineTo(x1, y1);
        }
    },
    // DebrisDrawSystem is a #156 pin (shared: SimulationTime).
    // MovementSystem: the display's extrapolation (MovementExtrapolationPlugin)
    // moves the firing ship THIS step, and drawnBeamPose must read the
    // position the ship's sprite is drawn at, not the one before it.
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
        const beamMesh = new BeamBatchMesh(DEFAULT_BEAM_CAPACITY);
        beamMesh.zIndex = ZIndex.BEAM;
        world.resources.set(BeamGraphicsResource, beamMesh);
        layerForZIndex(space, ZIndex.BEAM).addChild(beamMesh);
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(ClearBeams);
        world.addSystem(BeamDisplaySystem);
    },
    remove(world) {
        const beamGraphics = world.resources.get(BeamGraphicsResource);
        if (beamGraphics) {
            beamGraphics.parent?.removeChild(beamGraphics);
            beamGraphics.destroy();
        }
        world.removeSystem(BeamDisplaySystem);
        world.removeSystem(ClearBeams);
        world.resources.delete(BeamGraphicsResource);
    }
};
