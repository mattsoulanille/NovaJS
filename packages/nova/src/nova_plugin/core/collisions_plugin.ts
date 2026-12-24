import { Animation } from "novadatainterface/animation";
import { Emit, EmitNow, UUID } from "nova_ecs/arg_types";
import { Component } from "nova_ecs/component";
import { Angle } from "nova_ecs/datatypes/angle";
import { Vector } from "nova_ecs/datatypes/vector";
import { Optional } from "nova_ecs/optional";
import { Plugin } from "nova_ecs/plugin";
import { ReadOnly } from "nova_ecs/read_only";
import { MovementPhysics, MovementPhysicsComponent, MovementState, MovementStateComponent, MovementSystem, MovementType } from "nova_ecs/plugins/movement_plugin";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { ProvideFromCache } from './provide_from_cache.js';
import { Query } from "nova_ecs/query";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import type { BBox } from "rbush";
import SAT from "sat";
import { SimulationGameDataInterface } from "../../client/gamedata/simulation_game_data.js";
import { getFrameAndAngle } from "../../util/get_frame_and_angle.js";
import { AnimationComponent } from "./animation_plugin.js";
import { AsteroidComponent } from "./asteroid_components.js";
import { CollisionEvent, CollisionHitter, CollisionHitterComponent, CollisionVulnerability, CollisionVulnerabilityComponent } from "./collision_interaction.js";
import { EarlyRefusals, EarlyRefusalsResource, EarlyShot, EarlyVictim } from "./early_refusal.js";
import { registerConditionalDeriver } from "./entity_factory.js";
import { SimulationGameDataResource } from "./game_data_resource.js";
import { IndexList } from "./index_list.js";
import { BOX_GAP, boxDecides, polygonsTouch, recalcEdges, Shape, shapeBoxes, turnShapes } from "./hull_narrowphase.js";
import { ProjectileComponent } from "./projectile_data.js";

// @types/sat (0.0.35) predates SAT 0.9's getAABBAsBox, which every shape
// has at runtime (SAT.js: Circle.prototype.getAABBAsBox and
// Polygon.prototype.getAABBAsBox); getBoundingBox below reads it.
declare module "sat" {
    interface Polygon {
        getAABBAsBox(): SAT.Box;
    }
    interface Circle {
        getAABBAsBox(): SAT.Box;
        /** SAT 0.9: added to `pos` (Circle constructor sets 0, 0). */
        offset?: SAT.Vector;
    }
}

export abstract class Hull {
    abstract shapes: Shape[];
    abstract pos: SAT.Vector;
    abstract angle: number;
    abstract readonly bbox: BBox;
    /** Cached rotated (untranslated) bounding box; do not mutate. */
    abstract getRotatedBbox(): BBox;
    /** Current world X/Y without triggering lazy pose flush. */
    abstract readonly poseX: number;
    abstract readonly poseY: number;
    /** Internal pose-cache fields for UpdateHitboxHullSystem/UpdateHurtboxHullSystem. */
    _poseAnimation?: Animation;
    _poseRotAngle?: number;
    _poseTurnSign?: number;
    /** Deferred pose state stamped by poseHullFromMovement, flushed lazily on narrowphase/access. */
    _poseDirty = false;
    _pendingPosX = 0;
    _pendingPosY = 0;
    _pendingRotAngle = 0;
    _pendingTurnSign = 0;
    _pendingAnimation?: Animation;
    /** Cached bounding radius from origin (-1 = uncomputed). */
    _cachedRadius = -1;
    /** True when broadphase can use conservative radius AABB without posing. */
    readonly useRadiusBroadphase: boolean = false;

    stampPose(posX: number, posY: number, rotAngle: number, turnSign: number,
        animation: Animation | undefined): void {
        this._pendingPosX = posX;
        this._pendingPosY = posY;
        this._pendingRotAngle = rotAngle;
        this._pendingTurnSign = turnSign;
        this._pendingAnimation = animation;
        this._poseDirty = true;
    }

    abstract ensurePosed(): void;

    /** The posed hull whose shapes are up now: a MultiFrameHull's frame. */
    abstract active(): CompositeHull;

    collides(other: Hull) {
        const a = this.active();
        const b = other.active();
        const shapesA = a.turnedShapes;
        const shapesB = b.turnedShapes;
        for (let i = 0; i < shapesA.length; i++) {
            const shape = shapesA[i];
            for (let j = 0; j < shapesB.length; j++) {
                const otherShape = shapesB[j];
                if (shape instanceof SAT.Polygon) {
                    if (otherShape instanceof SAT.Polygon) {
                        if (!boxesApart(a, i, b, j, 0, 0)
                            && polygonsTouch(a.polygon(i), b.polygon(j))) {
                            return true;
                        }
                    } else if (SAT.testPolygonCircle(a.polygon(i), otherShape)) {
                        return true;
                    }
                } else {
                    if (otherShape instanceof SAT.Polygon) {
                        if (SAT.testCirclePolygon(shape, b.polygon(j))) {
                            return true;
                        }
                    } else if (SAT.testCircleCircle(shape, otherShape)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
}

/**
 * Whether shape `i` of `a`, which came to its place by moving `(dx, dy)`
 * relative to `b`, kept BOX_GAP clear of shape `j` of `b` all the way by their
 * boxes alone, so that the exact tests need not be asked (boxDecides).
 */
function boxesApart(a: CompositeHull, i: number, b: CompositeHull, j: number,
    dx: number, dy: number): boolean {
    const boxA = a.boxes();
    const boxB = b.boxes();
    const x = a.pos.x - b.pos.x;
    const y = a.pos.y - b.pos.y;
    return boxA[4 * i] + x - (dx > 0 ? dx : 0) > boxB[4 * j + 2] + BOX_GAP
        || boxA[4 * i + 2] + x - (dx < 0 ? dx : 0) < boxB[4 * j] - BOX_GAP
        || boxA[4 * i + 1] + y - (dy > 0 ? dy : 0) > boxB[4 * j + 3] + BOX_GAP
        || boxA[4 * i + 3] + y - (dy < 0 ? dy : 0) < boxB[4 * j + 1] - BOX_GAP;
}

export class CompositeHull extends Hull {
    private bboxShape: BBox;
    private wrappedAngle = 0;
    private wrappedPos = new SAT.Vector(0, 0);
    private readonly _shapes: Shape[];
    readonly isCenteredCircle: boolean;
    override readonly useRadiusBroadphase: boolean;
    /** The polygons' edges and normals are still those of an older angle. */
    private edgesStale = false;
    /** Each shape's box at the current angle; see boxes(). */
    private shapeBoxes: Float64Array | undefined;
    private shapeBoxesStale = true;
    private decides: readonly boolean[] | undefined;

    /** `decides`: boxDecides of each shape, when the caller has it already. */
    constructor(shapes: Shape[], precomputedBbox?: BBox,
        decides?: readonly boolean[]) {
        super();
        this._shapes = shapes;
        this.decides = decides;
        this.pos = new SAT.Vector(0, 0); // Set position on shapes
        this.bboxShape = precomputedBbox ?? getBoundingBox(shapes);
        if (shapes.length === 1 && shapes[0] instanceof SAT.Circle
            && (!shapes[0].offset || (shapes[0].offset.x === 0 && shapes[0].offset.y === 0))) {
            this._cachedRadius = shapes[0].r;
            this.isCenteredCircle = true;
            this.useRadiusBroadphase = true;
        } else {
            this.isCenteredCircle = false;
            this.useRadiusBroadphase = false;
        }
    }

    override get poseX(): number {
        return this._poseDirty ? this._pendingPosX : this.wrappedPos.x;
    }

    override get poseY(): number {
        return this._poseDirty ? this._pendingPosY : this.wrappedPos.y;
    }

    override ensurePosed(): void {
        if (!this._poseDirty) {
            return;
        }
        this._poseDirty = false;
        const rotAngle = this._pendingRotAngle;
        const turnSign = this._pendingTurnSign;
        const animation = this._pendingAnimation;
        if (this._poseAnimation !== animation
            || this._poseRotAngle !== rotAngle
            || this._poseTurnSign !== turnSign) {
            this.angle = rotAngle;
            this._poseAnimation = animation;
            this._poseRotAngle = rotAngle;
            this._poseTurnSign = turnSign;
        }
        this.wrappedPos.x = this._pendingPosX;
        this.wrappedPos.y = this._pendingPosY;
    }

    get shapes(): Shape[] {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        this.freshenEdges();
        return this._shapes;
    }

    private freshenEdges() {
        if (this.edgesStale) {
            this.edgesStale = false;
            recalcEdges(this._shapes);
        }
    }

    active(): CompositeHull {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this;
    }

    /**
     * The shapes at the hull's angle, for a reader of their vertices only: a
     * polygon's edges and normals may be out of date (`shapes` and polygon()
     * bring them up to date).
     */
    get turnedShapes(): readonly Shape[] {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this._shapes;
    }

    /** Polygon `i`, edges and normals included. */
    polygon(i: number): SAT.Polygon {
        this.freshenEdges();
        return this._shapes[i] as SAT.Polygon;
    }

    /** Each shape's box about the hull's position (hull_narrowphase.ts's
     * shapeBoxes), at the current angle. */
    boxes(): Float64Array {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (this.shapeBoxesStale || !this.shapeBoxes) {
            this.shapeBoxes ??= new Float64Array(4 * this._shapes.length);
            this.decides ??= this._shapes.map(boxDecides);
            shapeBoxes(this._shapes, this.decides, this.shapeBoxes);
            this.shapeBoxesStale = false;
        }
        return this.shapeBoxes;
    }

    set pos(position: SAT.Vector) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (this.wrappedPos === position) {
            return;
        }
        for (const shape of this._shapes) {
            shape.pos = position;
        }
        this.wrappedPos = position;
    }

    get pos() {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.wrappedPos;
    }

    set angle(angle: number) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (angle === this.wrappedAngle) {
            return;
        }
        turnShapes(this._shapes, angle);
        this.edgesStale = true;
        this.shapeBoxesStale = true;
        this.wrappedAngle = angle;
        this._poseRotAngle = NaN;
    }
    get angle() {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.wrappedAngle;
    }

    getRotatedBbox(): BBox {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (this.rotatedBboxAngle !== this.wrappedAngle) {
            this.rotatedBbox = rotateAabb(this.bboxShape, this.wrappedAngle);
            this.rotatedBboxAngle = this.wrappedAngle;
        }
        return this.rotatedBbox!;
    }

    get bbox() {
        // rotateAabb is a pure function of the (fixed) resting box and
        // the angle, so it is memoized on the angle: most hulls keep
        // theirs from tick to tick. A FRESH box is still returned every
        // call (hull_update_test checks this).
        return translateAabb(this.getRotatedBbox(), this.wrappedPos);
    }
    private rotatedBbox: BBox | undefined;
    private rotatedBboxAngle: number | undefined;
}

/**
 * Shared read-only resting hull geometry for a sprite sheet: built ONCE per
 * SpriteSheet object and shared across all ships/projectiles using it, so
 * spawning a projectile only instantiates the single active frame's polygons
 * on demand rather than all 36 frames up front.
 */
interface SpriteSheetHullTemplate {
    readonly framePolygons: readonly (readonly (readonly (readonly [number, number])[])[])[];
    readonly frameBboxes: readonly BBox[];
    /** boxDecides of each frame's polygons, filled in as frames are built. */
    readonly frameDecides: (readonly boolean[] | undefined)[];
    readonly radius: number;
}

const spriteSheetHullTemplates = new WeakMap<object, SpriteSheetHullTemplate>();

function getSpriteSheetHullTemplate(
    spriteSheet: { hulls: readonly (readonly (readonly (readonly [number, number])[])[])[] }
): SpriteSheetHullTemplate {
    let template = spriteSheetHullTemplates.get(spriteSheet);
    if (template) {
        return template;
    }
    const framePolygons: (readonly (readonly [number, number])[])[][] = [];
    const frameBboxes: BBox[] = [];
    let radiusSquared = 0;
    for (let f = 0; f < spriteSheet.hulls.length; f++) {
        const frame = spriteSheet.hulls[f];
        const polys: (readonly [number, number])[][] = [];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let p = 0; p < frame.length; p++) {
            const convex = frame[p];
            const pts: [number, number][] = new Array(convex.length);
            for (let i = 0; i < convex.length; i++) {
                const src = convex[convex.length - 1 - i];
                const x = src[0];
                const y = -src[1];
                pts[i] = [x, y];
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                const d2 = x * x + y * y;
                if (d2 > radiusSquared) radiusSquared = d2;
            }
            polys.push(pts);
        }
        framePolygons.push(polys);
        frameBboxes.push(frame.length > 0
            ? { minX, minY, maxX, maxY }
            : { minX: 0, minY: 0, maxX: 0, maxY: 0 });
    }
    template = {
        framePolygons,
        frameBboxes,
        frameDecides: new Array(framePolygons.length),
        radius: Math.sqrt(radiusSquared),
    };
    spriteSheetHullTemplates.set(spriteSheet, template);
    return template;
}

function buildFrameHullFromTemplate(
    template: SpriteSheetHullTemplate, frame: number): CompositeHull {
    const polys = template.framePolygons[frame];
    const satPolys: SAT.Polygon[] = new Array(polys.length);
    for (let p = 0; p < polys.length; p++) {
        const pts = polys[p];
        const vecs: SAT.Vector[] = new Array(pts.length);
        for (let i = 0; i < pts.length; i++) {
            vecs[i] = new SAT.Vector(pts[i][0], pts[i][1]);
        }
        satPolys[p] = new SAT.Polygon(new SAT.Vector(), vecs);
    }
    const decides = template.frameDecides[frame] ??= satPolys.map(boxDecides);
    return new CompositeHull(satPolys, template.frameBboxes[frame], decides);
}

export class MultiFrameHull extends Hull {
    override readonly useRadiusBroadphase = true;
    private activeHull: Hull;
    private activeFrameIndex = 0;
    private _pos = new SAT.Vector(0, 0);
    private wrappedAngle = 0;
    private readonly template?: SpriteSheetHullTemplate;
    private readonly frameCount: number;
    private readonly backingHulls: Array<Hull | undefined>;

    /** One hull per animation frame (readable for encodeHull). */
    constructor(hulls: readonly Hull[], template?: SpriteSheetHullTemplate) {
        super();
        if (template) {
            this.template = template;
            this._cachedRadius = template.radius;
            this.frameCount = template.framePolygons.length;
            this.backingHulls = new Array(this.frameCount);
            const first = buildFrameHullFromTemplate(template, 0);
            this.backingHulls[0] = first;
            this.activeHull = first;
            this.activeHull.pos = this._pos;
        } else {
            this.frameCount = hulls.length;
            this.backingHulls = hulls as Array<Hull | undefined>;
            this.activeHull = hulls[0];
            this.activeHull.pos = this._pos;
        }
    }

    static fromTemplate(template: SpriteSheetHullTemplate): MultiFrameHull {
        return new MultiFrameHull([], template);
    }

    /** Exact max radius across all frames when backed by a shared template. */
    get templateRadius(): number | undefined {
        return this.template?.radius;
    }

    override get poseX(): number {
        return this._poseDirty ? this._pendingPosX : this._pos.x;
    }

    override get poseY(): number {
        return this._poseDirty ? this._pendingPosY : this._pos.y;
    }

    override ensurePosed(): void {
        if (!this._poseDirty) {
            return;
        }
        this._poseDirty = false;
        const rotAngle = this._pendingRotAngle;
        const turnSign = this._pendingTurnSign;
        const animation = this._pendingAnimation;
        if (this._poseAnimation !== animation
            || this._poseRotAngle !== rotAngle
            || this._poseTurnSign !== turnSign) {
            let angle = rotAngle;
            let frame = 0;
            if (animation) {
                const frames = animation.images.baseImage.frames;
                let frameData = frames.normal;
                if (frames.left && turnSign < 0) {
                    frameData = frames.left;
                } else if (frames.right && turnSign > 0) {
                    frameData = frames.right;
                }
                const res = getFrameAndAngle(rotAngle, frameData.length);
                frame = res.frame + frameData.start;
                angle = res.angle;
            }
            this.setFrameAndAngle(frame, angle);
            this._poseAnimation = animation;
            this._poseRotAngle = rotAngle;
            this._poseTurnSign = turnSign;
        }
        this._pos.x = this._pendingPosX;
        this._pos.y = this._pendingPosY;
    }

    get pos(): SAT.Vector {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this._pos;
    }

    set pos(position: SAT.Vector) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        this._pos = position;
        this.activeHull.pos = position;
    }

    get hulls(): readonly Hull[] {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (this.template) {
            for (let i = 0; i < this.frameCount; i++) {
                if (this.backingHulls[i] === undefined) {
                    this.backingHulls[i] = buildFrameHullFromTemplate(this.template, i);
                }
            }
        }
        return this.backingHulls as readonly Hull[];
    }

    private getOrCreateFrame(frame: number): Hull | undefined {
        if (frame < 0 || frame >= this.frameCount) {
            return undefined;
        }
        let hull = this.backingHulls[frame];
        if (hull === undefined && this.template) {
            hull = buildFrameHullFromTemplate(this.template, frame);
            this.backingHulls[frame] = hull;
        }
        return hull;
    }

    get shapes() {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.activeHull.shapes;
    }
    get angle() {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.wrappedAngle;
    }
    set angle(angle: number) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        this.activeHull.angle = angle;
        this.wrappedAngle = angle;
        this._poseRotAngle = NaN;
    }
    set frame(frame: number) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (frame === this.activeFrameIndex) {
            return;
        }
        const newHull = this.getOrCreateFrame(frame);
        if (!newHull) {
            console.warn(`Tried to set hull to ${frame} but only ${this.frameCount} are available`);
            return;
        }
        newHull.angle = this.wrappedAngle;
        newHull.pos = this._pos;
        this.activeHull = newHull;
        this.activeFrameIndex = frame;
        this._poseRotAngle = NaN;
    }

    /**
     * `frame = frame` then `angle = angle`, without first turning a newly
     * active frame's hull to the OLD angle: each turn recomputes every
     * polygon (SAT's _recalc), and the end state is the same.
     */
    setFrameAndAngle(frame: number, angle: number) {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        if (frame !== this.activeFrameIndex) {
            const newHull = this.getOrCreateFrame(frame);
            if (newHull) {
                newHull.pos = this._pos;
                this.activeHull = newHull;
                this.activeFrameIndex = frame;
            } else {
                console.warn(`Tried to set hull to ${frame} but only ${this.frameCount} are available`);
            }
        }
        this.angle = angle;
    }

    active(): CompositeHull {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.activeHull.active();
    }

    getRotatedBbox(): BBox {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.activeHull.getRotatedBbox();
    }

    get bbox() {
        if (this._poseDirty) {
            this.ensurePosed();
        }
        return this.activeHull.bbox;
    }
}

export function hullRadius(hull: Hull): number {
    if (hull._cachedRadius >= 0) {
        return hull._cachedRadius;
    }
    const frames: readonly Hull[] = hull instanceof MultiFrameHull
        ? hull.hulls : [hull];
    let radiusSquared = 0;
    let circleRadius = 0;
    for (const frame of frames) {
        for (const shape of frame.shapes) {
            if (shape instanceof SAT.Circle) {
                const ox = shape.offset?.x ?? 0;
                const oy = shape.offset?.y ?? 0;
                const reach = shape.r + (ox !== 0 || oy !== 0 ? Math.hypot(ox, oy) : 0);
                circleRadius = Math.max(circleRadius, reach);
                continue;
            }
            for (const point of shape.points) {
                radiusSquared = Math.max(radiusSquared,
                    point.x * point.x + point.y * point.y);
            }
        }
    }
    const radius = Math.max(Math.sqrt(radiusSquared), circleRadius);
    hull._cachedRadius = radius;
    return radius;
}

export const HitboxHullComponent = new Component<Hull>('HitboxHullComponent');
export const HurtboxHullComponent = new Component<Hull>('HurtboxHullComponent');

/**
 * Wire form of a hull: its resting geometry only. Position, angle, and
 * the active animation frame are per-step scratch, recomputed from
 * movement and animation state before every collision check.
 *
 * Hulls need a wire codec (rather than rebuilding on restore) because
 * they are created along four different paths — sprite-sheet hulls via
 * providers, proximity/blast circles at fire time, beam polygons,
 * escort hurtbox aliasing — and the wire snapshot must not care which.
 */
type WireShape =
    | { circle: { r: number } }
    | { polygon: { points: [number, number][] } };
export type WireHull = { frames: WireShape[][] } | { shapes: WireShape[] };

function encodeShape(shape: Shape): WireShape {
    if (shape instanceof SAT.Circle) {
        return { circle: { r: shape.r } };
    }
    // Base points: SAT rotates calcPoints, leaving these unmodified.
    return { polygon: { points: shape.points.map(p => [p.x, p.y]) } };
}

function decodeShape(wire: WireShape): Shape {
    if ('circle' in wire) {
        return new SAT.Circle(new SAT.Vector(0, 0), wire.circle.r);
    }
    return new SAT.Polygon(new SAT.Vector(),
        wire.polygon.points.map(([x, y]) => new SAT.Vector(x, y)));
}

export function encodeHull(hull: Hull): WireHull {
    if (hull instanceof MultiFrameHull) {
        return { frames: hull.hulls.map(frame => frame.shapes.map(encodeShape)) };
    }
    return { shapes: hull.shapes.map(encodeShape) };
}

export function decodeHull(wire: WireHull): Hull {
    if ('frames' in wire) {
        return new MultiFrameHull(wire.frames.map(
            frame => new CompositeHull(frame.map(decodeShape))));
    }
    return new CompositeHull(wire.shapes.map(decodeShape));
}

export function hullFromAnimation(animation: Animation, gameData: SimulationGameDataInterface) {
    // Reads the pre-warmed cache (see entity_data_loader.ts). Returns
    // undefined when the sprite sheet has not loaded yet, in which case
    // getCached kicks off a background load and the provider retries.
    const spriteSheet = gameData.data.SpriteSheet
        .getCached(animation.images.baseImage.id);
    if (!spriteSheet) {
        return undefined;
    }

    return MultiFrameHull.fromTemplate(getSpriteSheetHullTemplate(spriteSheet));
}

/**
 * Only for an entity with a position: a hull stands at the origin until
 * MovementState poses it, so a mission ship still in hyperspace
 * (PendingMissionJump: no MovementState yet) was hit at the centre of the
 * system (#484). HitboxHullSpriteDeriver has the same rule.
 */
export const HitboxHullProvider = ProvideFromCache({
    name: "HitboxProvider",
    provided: HitboxHullComponent,
    args: [AnimationComponent, SimulationGameDataResource, CollisionVulnerabilityComponent,
        ReadOnly(MovementStateComponent)] as const,
    factory: hullFromAnimation,
});


export function getBoundingBox(shapes: Shape[]): BBox {
    return shapes.map(p => p.getAABBAsBox())
        .map(box => ({
            minX: box.pos.x,
            minY: box.pos.y,
            maxX: box.pos.x + box.w,
            maxY: box.pos.y + box.h,
        }))
        .reduce((a, b) => ({
            minX: Math.min(a.minX, b.minX),
            minY: Math.min(a.minY, b.minY),
            maxX: Math.max(a.maxX, b.maxX),
            maxY: Math.max(a.maxY, b.maxY),
        }));
}

function aHitsB(a: CollisionHitter, b: CollisionVulnerability) {
    for (const hitType of a.hitTypes) {
        if (b.vulnerableTo.has(hitType)) {
            return true;
        }
    }
    return false;
}

function translateAabb(bbox: BBox, { x, y }: { x: number, y: number }): BBox {
    return {
        minX: bbox.minX + x,
        minY: bbox.minY + y,
        maxX: bbox.maxX + x,
        maxY: bbox.maxY + y,
    };
}

function rotateAabb(bbox: BBox, angle: number | Angle): BBox {
    const radians = angle instanceof Angle ? angle.angle : angle;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const { minX, minY, maxX, maxY } = bbox;
    const x0 = cos * minX - sin * minY;
    const y0 = sin * minX + cos * minY;
    const x1 = cos * minX - sin * maxY;
    const y1 = sin * minX + cos * maxY;
    const x2 = cos * maxX - sin * minY;
    const y2 = sin * maxX + cos * minY;
    const x3 = cos * maxX - sin * maxY;
    const y3 = sin * maxX + cos * maxY;

    return {
        maxX: Math.max(x0, x1, x2, x3),
        maxY: Math.max(y0, y1, y2, y3),
        minX: Math.min(x0, x1, x2, x3),
        minY: Math.min(y0, y1, y2, y3),
    };
}

export function poseHullFromMovement(
    hull: Hull, movement: MovementState, animation?: Animation) {
    const turning = movement.turning;
    hull.stampPose(
        movement.position.x,
        movement.position.y,
        movement.rotation.angle,
        turning < 0 ? -1 : turning > 0 ? 1 : 0,
        animation,
    );
}

export const UpdateHitboxHullSystem = new System({
    name: "UpdateHitboxHullSystem",
    // MovementStateComponent and AnimationComponent are read-only here:
    // the step writes only the hull it owns (HitboxHullComponent). The
    // annotation lets the ambiguity report ignore a pair that shares
    // only those reads (see UpdateHurtboxHullSystem).
    args: [ReadOnly(MovementStateComponent), HitboxHullComponent, ReadOnly(Optional(AnimationComponent))] as const,
    step(movement, hull, animation) {
        poseHullFromMovement(hull, movement, animation);
    },
    after: [MovementSystem],
});

export const UpdateHurtboxHullSystem = new System({
    name: "UpdateHurtboxHullSystem",
    // Same read-only args as UpdateHitboxHullSystem; the step writes
    // only HurtboxHullComponent.
    args: [ReadOnly(MovementStateComponent), HurtboxHullComponent, ReadOnly(Optional(AnimationComponent))] as const,
    step: UpdateHitboxHullSystem.step,
    // The two hull updaters share only read-only state (MovementState,
    // AnimationComponent) and write disjoint hulls, so their relative
    // order is unobservable: no pin needed (see #263). They still run
    // after MovementSystem, which writes the movement they read.
    after: [MovementSystem],
});

/**
 * How far a collider moved during this tick, in px: its end position
 * minus where it was when the tick began.
 */
export interface Displacement {
    readonly x: number;
    readonly y: number;
}

/**
 * SWEPT PROJECTILE COLLISIONS: a deliberate departure from the original,
 * ALWAYS ON (no room rule, no setting; Matthew 2026-12-02: "The original
 * does not do this, and it's actually quite annoying").
 *
 * The original, like NovaJS before this, tested a shot only where it
 * ended each frame, so a fast shot (a Kinetic Hyperaccelerator's 60 px a
 * tick at 60 Hz) skipped clean over a small ship that fell between two
 * of its samples. A projectile now hits anything its hurtbox touched
 * on the way from where it began the tick to where it ended it.
 *
 * Where a collider began the tick is DERIVED, not stored: MovementSystem
 * is the only thing that moves a collider between the start of its tick
 * and CollisionSystem (BayDockRange, StellarAutoClearanceSystem,
 * BeamSystem and the hull updaters, the only systems between the two,
 * move nothing), and it moves it by exactly `velocity * delta_s` using
 * the velocity it leaves in MovementState, so that product IS the
 * tick's displacement (to the last bit of floating-point rounding,
 * identically on every peer). It needs no new synced state, and it
 * never sweeps across a discontinuous move: a teleport, a jump arrival,
 * a respawn or a position wrap all happen BEFORE MovementSystem, so the
 * sweep only ever reaches back to where the entity was put. A shot fired
 * this tick (WeaponsSystem and the fire controls run before
 * MovementSystem) sweeps from its spawn point; a submunition fired
 * after MovementSystem has not moved and has no hurtbox until next tick.
 * Only colliders MovementSystem integrates (INERTIAL and INERTIALESS
 * physics) move; anything else has no displacement.
 *
 * Who sweeps: the hurtboxes of PROJECTILES (ProjectileComponent: gun
 * shots, missiles, submunitions; a bay fighter is a ship, a blast does
 * not move, a beam is positioned by BeamSystem and keeps its own
 * rules). Who is swept against: every hitbox, in its own frame of
 * reference (RELATIVE motion), so point defense meeting a fast missile
 * head-on hits it even though neither one's path crosses the other's
 * end position. Proximity fuses (ProjectileProximityFuseSystem) and
 * blasts keep their end-position rules.
 */
export interface SweptCollider {
    hull: Hull;
    displacement: Displacement;
}

// The unit circle's 16 points (k * 22.5 degrees) from square roots
// alone (correctly rounded on every platform), not Math.cos/sin.
const CIRCLE_POINTS: readonly (readonly [number, number])[] = (() => {
    const c45 = Math.SQRT1_2;
    const c22 = Math.sqrt((1 + c45) / 2);
    const s22 = Math.sqrt((1 - c45) / 2);
    const quadrant: [number, number][] = [
        [1, 0], [c22, s22], [c45, c45], [s22, c22]];
    const points: [number, number][] = [];
    for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
        for (const [x, y] of quadrant) {
            // Rotate the first quadrant by multiples of 90 degrees.
            points.push(sx === sy ? [sx * x, sy * y] : [sx * y, sy * x]);
        }
    }
    return points;
})();

/**
 * A convex shape's vertices in world coordinates, flat (x0, y0, x1, ...),
 * into `out`. A polygon's are its rotated `calcPoints` plus its position;
 * a circle is approximated by the regular 16-gon INSCRIBED in it, so a
 * swept test against it can only miss a graze (by under 2% of the
 * radius), never invent a hit the circle would not have made.
 */
function worldVertices(shape: Shape, out: number[]): number {
    let n = 0;
    if (shape instanceof SAT.Circle) {
        const cx = shape.pos.x + (shape.offset?.x ?? 0);
        const cy = shape.pos.y + (shape.offset?.y ?? 0);
        for (const [x, y] of CIRCLE_POINTS) {
            out[n++] = cx + shape.r * x;
            out[n++] = cy + shape.r * y;
        }
        return n >> 1;
    }
    const { pos, calcPoints } = shape;
    for (let i = 0; i < calcPoints.length; i++) {
        out[n++] = pos.x + calcPoints[i].x;
        out[n++] = pos.y + calcPoints[i].y;
    }
    return n >> 1;
}

const sweptA: number[] = [];
const sweptB: number[] = [];

function sweptVerticesTime(
    countA: number, countB: number, dx: number, dy: number
): number | undefined {
    let enter = 0;
    let exit = 1;
    for (let pass = 0; pass < 2; pass++) {
        const vertices = pass === 0 ? sweptA : sweptB;
        const count = pass === 0 ? countA : countB;
        for (let i = 0; i < count; i++) {
            const j = i + 1 === count ? 0 : i + 1;
            // The edge's normal; its length does not matter.
            const nx = vertices[2 * j + 1] - vertices[2 * i + 1];
            const ny = vertices[2 * i] - vertices[2 * j];
            if (nx === 0 && ny === 0) {
                continue;
            }
            let minA = Infinity;
            let maxA = -Infinity;
            for (let k = 0; k < countA; k++) {
                const p = sweptA[2 * k] * nx + sweptA[2 * k + 1] * ny;
                if (p < minA) minA = p;
                if (p > maxA) maxA = p;
            }
            let minB = Infinity;
            let maxB = -Infinity;
            for (let k = 0; k < countB; k++) {
                const p = sweptB[2 * k] * nx + sweptB[2 * k + 1] * ny;
                if (p < minB) minB = p;
                if (p > maxB) maxB = p;
            }
            const v = dx * nx + dy * ny;
            // a's projection at the start of the tick.
            const lo = minA - v;
            const hi = maxA - v;
            if (v === 0) {
                if (lo > maxB || hi < minB) {
                    return undefined;
                }
                continue;
            }
            // Overlap while lo + s v <= bMax and hi + s v >= bMin.
            let t0 = (minB - hi) / v;
            let t1 = (maxB - lo) / v;
            if (v < 0) {
                const swap = t0;
                t0 = t1;
                t1 = swap;
            }
            if (t0 > enter) {
                enter = t0;
            }
            if (t1 < exit) {
                exit = t1;
            }
            if (enter > exit) {
                return undefined;
            }
        }
    }
    return enter;
}

/**
 * When, as a fraction of the tick, hull `a` moving by `(dx, dy)` relative
 * to hull `b` (both at their end-of-tick positions and angles) first
 * touches it; undefined when it does not. See sweptVerticesTime.
 */
export function sweptHullTime(a: Hull, b: Hull, dx: number, dy: number):
    number | undefined {
    const hullA = a.active();
    const hullB = b.active();
    const shapesA = hullA.turnedShapes;
    const shapesB = hullB.turnedShapes;
    let earliest: number | undefined;
    for (let i = 0; i < shapesA.length; i++) {
        let countA = 0;
        for (let j = 0; j < shapesB.length; j++) {
            if (boxesApart(hullA, i, hullB, j, dx, dy)) {
                continue;
            }
            if (countA === 0) {
                countA = worldVertices(shapesA[i], sweptA);
            }
            const countB = worldVertices(shapesB[j], sweptB);
            const time = sweptVerticesTime(countA, countB, dx, dy);
            if (time === 0) {
                return 0; // Touching as the tick began: nothing is earlier.
            }
            if (time !== undefined
                && (earliest === undefined || time < earliest)) {
                earliest = time;
            }
        }
    }
    return earliest;
}

/** One of findCollisions' answers. */
export interface CollisionPair {
    initiator: string;
    receiver: string;
    /**
     * Set when only the SWEEP found the hit (the end positions do not
     * overlap): where the initiator touched the receiver, as the
     * initiator's position moved back along its motion RELATIVE to the
     * receiver, so it touches the receiver where the receiver is now.
     */
    impact?: { x: number, y: number };
}

interface ChosenPair extends CollisionPair {
    /**
     * When in the tick they first touched (see sweptHullTime): 1, the
     * end of the tick, for an initiator that does not sweep.
     */
    time: number;
}

export type HitboxCollider =
    readonly [Hull, string, CollisionVulnerability, Displacement?];
export type HurtboxCollider =
    readonly [Hull, string, CollisionHitter, Displacement?];

/**
 * The tick's collisions, one per unordered pair, in canonical order:
 * by when in the tick the pair first touched (earliest first; a pair
 * whose initiator does not sweep touches at the end, 1), then by
 * initiator uuid, then by receiver uuid. Without sweeping hurtboxes this
 * is the old (initiator, receiver) order exactly.
 *
 * A hurtbox with a Displacement SWEEPS (see SweptCollider): when its end
 * position misses a hitbox, it still hits it if it touched it on its way
 * there, moving relative to the hitbox (whose own Displacement, when it
 * has one, is subtracted). Time order makes its CollisionEvents arrive
 * FIRST ALONG ITS PATH first: a projectile's handler detonates on the
 * first one it may strike, and the events after that find it gone. It
 * also settles a race between two sweepers: a point defense round that
 * met a missile earlier in the tick than the missile reached its ship
 * destroys it first, whatever their uuids.
 *
 * Only hitboxes go into the spatial hash grids and only hurtboxes query
 * them: a hurtbox can only hit a hitbox, so this is the same candidate
 * set the old both-kinds-in-one-tree sweep found (it discovered every
 * hurtbox->hitbox overlap from both ends), with half the inserts and half
 * the searches.
 * Each box is grown to cover where it was at the start of the tick.
 *
 * Pairs are COLLECTED first and returned in canonical (uuid-sorted)
 * order: discovery order follows query-cache/grid iteration order, which
 * differs between a live world and a wire-restored one (rebuilt caches
 * iterate in entity-map order). Without canonicalization, two missiles
 * striking the same ship on the same tick have their collision events —
 * and thus their blasts' allocated ids — ordered differently on the two
 * worlds, a lockstep divergence the wire-snapshot test caught.
 *
 * With `refusals`, a pair the weapon's own hit rules turn down (`now`, the
 * tick's time) is left out before its shapes are compared: see EarlyRefusals.
 *
 * An entity never collides with itself. The old sweep could pair an
 * entity's own hurtbox with its own hitbox (a returning nested-bay
 * fighter: its hurtbox aliases its hitbox, and its 'return_escorts'
 * hitter meets the 'return_escorts' vulnerability its own docking
 * fighters give it), but every CollisionEvent handler ignored such an
 * event (the collector docks only with its home, the scoop only with
 * debris), so dropping it changes nothing observable.
 */
// Bitmask flags for the fixed collision types, with MASK_OTHER fallback
// for any custom string/symbol type.
const MASK_NORMAL = 1 << 0;
const MASK_PD = 1 << 1;
const MASK_PLANET_TYPE = 1 << 2;
const MASK_DEBRIS = 1 << 3;
const MASK_RETURN_ESCORTS = 1 << 4;
const MASK_OTHER = 1 << 5;
const KNOWN_MASK = MASK_NORMAL | MASK_PD | MASK_PLANET_TYPE | MASK_DEBRIS | MASK_RETURN_ESCORTS;

function collisionTypeMask(types: ReadonlySet<unknown>): number {
    const sz = types.size;
    if (sz === 0) {
        return 0;
    }
    if (sz === 1) {
        if (types.has('normal')) return MASK_NORMAL;
        if (types.has('pointDefense')) return MASK_PD;
        if (types.has('planetType')) return MASK_PLANET_TYPE;
        if (types.has('debris')) return MASK_DEBRIS;
        if (types.has('return_escorts')) return MASK_RETURN_ESCORTS;
        return MASK_OTHER;
    }
    let mask = 0;
    let matched = 0;
    if (types.has('normal')) { mask |= MASK_NORMAL; matched++; }
    if (types.has('pointDefense')) { mask |= MASK_PD; matched++; }
    if (types.has('planetType')) { mask |= MASK_PLANET_TYPE; matched++; }
    if (types.has('debris')) { mask |= MASK_DEBRIS; matched++; }
    if (types.has('return_escorts')) { mask |= MASK_RETURN_ESCORTS; matched++; }
    if (matched < sz) {
        mask |= MASK_OTHER;
    }
    return mask;
}

/**
 * Zero-allocation flat TypedArray spatial hash grid for 2D AABB broadphase.
 * Pure per-call scratch — never holds simulation state between ticks.
 */
const COLLISION_CELL_SIZE = 128;
const INV_COLLISION_CELL_SIZE = 1 / COLLISION_CELL_SIZE;
const COLLISION_TABLE_SIZE = 8192;
const COLLISION_TABLE_MASK = COLLISION_TABLE_SIZE - 1;
const MAX_CELLS_PER_INSERT = 25;

class CollisionSpatialGrid {
    private readonly head = new Int32Array(COLLISION_TABLE_SIZE).fill(-1);
    private readonly touched = new Int32Array(COLLISION_TABLE_SIZE);
    private touchedCount = 0;
    private nodeItem = new Int32Array(1024);
    private nodeNext = new Int32Array(1024);
    private nodeCount = 0;
    readonly oversized = new IndexList();
    count = 0;

    clear() {
        const head = this.head;
        const touched = this.touched;
        for (let i = 0; i < this.touchedCount; i++) {
            head[touched[i]] = -1;
        }
        this.touchedCount = 0;
        this.nodeCount = 0;
        this.oversized.clear();
        this.count = 0;
    }

    insert(index: number, minX: number, minY: number, maxX: number, maxY: number) {
        this.count++;
        if (!Number.isFinite(minX) || !Number.isFinite(minY)
            || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
            this.oversized.push(index);
            return;
        }
        const loX = Math.floor(minX * INV_COLLISION_CELL_SIZE);
        const hiX = Math.floor(maxX * INV_COLLISION_CELL_SIZE);
        const loY = Math.floor(minY * INV_COLLISION_CELL_SIZE);
        const hiY = Math.floor(maxY * INV_COLLISION_CELL_SIZE);
        const spanX = hiX - loX + 1;
        const spanY = hiY - loY + 1;
        if (spanX * spanY > MAX_CELLS_PER_INSERT) {
            this.oversized.push(index);
            return;
        }
        const head = this.head;
        for (let cx = loX; cx <= hiX; cx++) {
            const hx = Math.imul(cx, 73856093);
            for (let cy = loY; cy <= hiY; cy++) {
                const bucket = (hx ^ Math.imul(cy, 19349663)) & COLLISION_TABLE_MASK;
                const node = this.nodeCount++;
                if (node >= this.nodeItem.length) {
                    const nextCap = this.nodeItem.length * 2;
                    const newItems = new Int32Array(nextCap);
                    newItems.set(this.nodeItem);
                    this.nodeItem = newItems;
                    const newNext = new Int32Array(nextCap);
                    newNext.set(this.nodeNext);
                    this.nodeNext = newNext;
                }
                const prev = head[bucket];
                if (prev === -1) {
                    this.touched[this.touchedCount++] = bucket;
                }
                this.nodeItem[node] = index;
                this.nodeNext[node] = prev;
                head[bucket] = node;
            }
        }
    }

    forEachCell(bucket: number, stamp: Int32Array, queryStamp: number,
        out: IndexList) {
        let node = this.head[bucket];
        const items = this.nodeItem;
        const next = this.nodeNext;
        while (node !== -1) {
            const idx = items[node];
            if (stamp[idx] !== queryStamp) {
                stamp[idx] = queryStamp;
                out.push(idx);
            }
            node = next[node];
        }
    }

    /**
     * Collects deduplicated candidate hitbox indices whose cells overlap
     * `[minX, maxX] x [minY, maxY]` (or, for a long diagonal 4-vertex beam
     * polygon, only the exact cells clipped to each column of the polygon).
     */
    query(minX: number, minY: number, maxX: number, maxY: number,
        hull: Hull, isSwept: boolean,
        stamp: Int32Array, queryStamp: number, out: IndexList) {
        if (this.count === 0) {
            return;
        }
        for (let i = 0; i < this.oversized.length; i++) {
            const idx = this.oversized.items[i];
            if (stamp[idx] !== queryStamp) {
                stamp[idx] = queryStamp;
                out.push(idx);
            }
        }
        if (!Number.isFinite(minX) || !Number.isFinite(minY)
            || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
            const touched = this.touched;
            for (let i = 0; i < this.touchedCount; i++) {
                this.forEachCell(touched[i], stamp, queryStamp, out);
            }
            return;
        }
        const loX = Math.floor(minX * INV_COLLISION_CELL_SIZE);
        const hiX = Math.floor(maxX * INV_COLLISION_CELL_SIZE);
        const loY = Math.floor(minY * INV_COLLISION_CELL_SIZE);
        const hiY = Math.floor(maxY * INV_COLLISION_CELL_SIZE);
        if (loX === hiX && loY === hiY) {
            const bucket = (Math.imul(loX, 73856093) ^ Math.imul(loY, 19349663))
                & COLLISION_TABLE_MASK;
            let node = this.head[bucket];
            if (node !== -1) {
                const items = this.nodeItem;
                const next = this.nodeNext;
                do {
                    const idx = items[node];
                    if (stamp[idx] !== queryStamp) {
                        stamp[idx] = queryStamp;
                        out.push(idx);
                    }
                    node = next[node];
                } while (node !== -1);
            }
            return;
        }
        const spanX = hiX - loX + 1;
        const spanY = hiY - loY + 1;

        // Long diagonal beam optimization: when a non-swept 4-vertex polygon
        // spans many cells, clip each column strip to the polygon's exact Y
        // range so a 1000px diagonal beam visits ~5 cells instead of ~25.
        if (!isSwept && spanX * spanY > 12 && spanX > 1 && spanY > 1
            && hull instanceof CompositeHull && !hull.isCenteredCircle) {
            const shapes = hull.turnedShapes;
            if (shapes.length === 1 && shapes[0] instanceof SAT.Polygon
                && shapes[0].calcPoints.length === 4) {
                const poly = shapes[0];
                const calc = poly.calcPoints;
                const ox = poly.pos.x;
                const oy = poly.pos.y;
                const x0 = calc[0].x + ox, y0 = calc[0].y + oy;
                const x1 = calc[1].x + ox, y1 = calc[1].y + oy;
                const x2 = calc[2].x + ox, y2 = calc[2].y + oy;
                const x3 = calc[3].x + ox, y3 = calc[3].y + oy;
                for (let cx = loX; cx <= hiX; cx++) {
                    const stripLo = cx * COLLISION_CELL_SIZE;
                    const stripHi = stripLo + COLLISION_CELL_SIZE;
                    let colMinY = Infinity;
                    let colMaxY = -Infinity;
                    // Check vertices inside strip
                    if (x0 >= stripLo && x0 <= stripHi) {
                        if (y0 < colMinY) colMinY = y0;
                        if (y0 > colMaxY) colMaxY = y0;
                    }
                    if (x1 >= stripLo && x1 <= stripHi) {
                        if (y1 < colMinY) colMinY = y1;
                        if (y1 > colMaxY) colMaxY = y1;
                    }
                    if (x2 >= stripLo && x2 <= stripHi) {
                        if (y2 < colMinY) colMinY = y2;
                        if (y2 > colMaxY) colMaxY = y2;
                    }
                    if (x3 >= stripLo && x3 <= stripHi) {
                        if (y3 < colMinY) colMinY = y3;
                        if (y3 > colMaxY) colMaxY = y3;
                    }
                    // Check edge intersections with x = stripLo and x = stripHi
                    const clipEdge = (ax: number, ay: number, bx: number, by: number) => {
                        const dx = bx - ax;
                        if (dx === 0) return;
                        const minEx = ax < bx ? ax : bx;
                        const maxEx = ax < bx ? bx : ax;
                        if (stripLo >= minEx && stripLo <= maxEx) {
                            const y = ay + (by - ay) * ((stripLo - ax) / dx);
                            if (y < colMinY) colMinY = y;
                            if (y > colMaxY) colMaxY = y;
                        }
                        if (stripHi >= minEx && stripHi <= maxEx) {
                            const y = ay + (by - ay) * ((stripHi - ax) / dx);
                            if (y < colMinY) colMinY = y;
                            if (y > colMaxY) colMaxY = y;
                        }
                    };
                    clipEdge(x0, y0, x1, y1);
                    clipEdge(x1, y1, x2, y2);
                    clipEdge(x2, y2, x3, y3);
                    clipEdge(x3, y3, x0, y0);
                    if (colMinY > colMaxY) {
                        continue;
                    }
                    const cyLo = Math.max(loY, Math.floor(colMinY * INV_COLLISION_CELL_SIZE));
                    const cyHi = Math.min(hiY, Math.floor(colMaxY * INV_COLLISION_CELL_SIZE));
                    const hx = Math.imul(cx, 73856093);
                    for (let cy = cyLo; cy <= cyHi; cy++) {
                        this.forEachCell((hx ^ Math.imul(cy, 19349663)) & COLLISION_TABLE_MASK,
                            stamp, queryStamp, out);
                    }
                }
                return;
            }
        }

        if (spanX * spanY > COLLISION_TABLE_SIZE) {
            const touched = this.touched;
            for (let i = 0; i < this.touchedCount; i++) {
                this.forEachCell(touched[i], stamp, queryStamp, out);
            }
            return;
        }
        for (let cx = loX; cx <= hiX; cx++) {
            const hx = Math.imul(cx, 73856093);
            for (let cy = loY; cy <= hiY; cy++) {
                this.forEachCell((hx ^ Math.imul(cy, 19349663)) & COLLISION_TABLE_MASK,
                    stamp, queryStamp, out);
            }
        }
    }
}

// Reusable per-call scratch buffers for findCollisions (cleared every call;
// the lists of objects keep their length, so as not to grow anew each time).
const solidGrid = new CollisionSpatialGrid();
const pdOnlyGrid = new CollisionSpatialGrid();
const pdShipIndices = new IndexList();
const candidateScratch = new IndexList();
let hbCapacity = 256;
const hbHull: (Hull | undefined)[] = [];
const hbUuid: string[] = [];
const hbVuln: (CollisionVulnerability | undefined)[] = [];
/** Per hitbox, once a shot asked: what the early refusals say of it. */
const hbVictim: (EarlyVictim | undefined | null)[] = [];
let hbMinX = new Float64Array(hbCapacity);
let hbMinY = new Float64Array(hbCapacity);
let hbMaxX = new Float64Array(hbCapacity);
let hbMaxY = new Float64Array(hbCapacity);
let hbPosX = new Float64Array(hbCapacity);
let hbPosY = new Float64Array(hbCapacity);
let hbDx = new Float64Array(hbCapacity);
let hbDy = new Float64Array(hbCapacity);
let hbRadius = new Float64Array(hbCapacity);
let hbMask = new Int32Array(hbCapacity);
let hbStamp = new Int32Array(hbCapacity);
let hbQueryStamp = 0;

function ensureHitboxCapacity(n: number) {
    if (n <= hbCapacity) {
        return;
    }
    while (hbCapacity < n) {
        hbCapacity *= 2;
    }
    hbMinX = new Float64Array(hbCapacity);
    hbMinY = new Float64Array(hbCapacity);
    hbMaxX = new Float64Array(hbCapacity);
    hbMaxY = new Float64Array(hbCapacity);
    hbPosX = new Float64Array(hbCapacity);
    hbPosY = new Float64Array(hbCapacity);
    hbDx = new Float64Array(hbCapacity);
    hbDy = new Float64Array(hbCapacity);
    hbRadius = new Float64Array(hbCapacity);
    hbMask = new Int32Array(hbCapacity);
    hbStamp = new Int32Array(hbCapacity);
    hbQueryStamp = 0;
}

/** Lets go of the first `count` hitboxes' objects. */
function releaseHitboxes(count: number) {
    hbHull.fill(undefined, 0, count);
    hbUuid.fill('', 0, count);
    hbVuln.fill(undefined, 0, count);
    hbVictim.fill(undefined, 0, count);
}

function insertHitboxIntoScratch(
    i: number,
    hull: Hull,
    uuid: string,
    vulnerability: CollisionVulnerability,
    dx: number,
    dy: number,
    needPdGrid: boolean,
) {
    hbHull[i] = hull;
    hbUuid[i] = uuid;
    hbVuln[i] = vulnerability;
    hbVictim[i] = undefined;
    const mask = collisionTypeMask(vulnerability.vulnerableTo);
    hbMask[i] = mask;
    if (mask === 0) {
        return;
    }
    const r = hull._cachedRadius >= 0 ? hull._cachedRadius : hullRadius(hull);
    hbRadius[i] = r;
    let px: number;
    let py: number;
    let minX: number;
    let minY: number;
    let maxX: number;
    let maxY: number;
    if (hull.useRadiusBroadphase) {
        px = hull.poseX;
        py = hull.poseY;
        const rPad = r * (1 + 1e-9) + 1e-6;
        minX = px - rPad;
        minY = py - rPad;
        maxX = px + rPad;
        maxY = py + rPad;
    } else {
        const rb = hull.getRotatedBbox();
        px = hull.pos.x;
        py = hull.pos.y;
        minX = rb.minX + px;
        minY = rb.minY + py;
        maxX = rb.maxX + px;
        maxY = rb.maxY + py;
    }
    if (dx !== 0 || dy !== 0) {
        if (dx > 0) minX -= dx; else maxX -= dx;
        if (dy > 0) minY -= dy; else maxY -= dy;
    }
    hbMinX[i] = minX;
    hbMinY[i] = minY;
    hbMaxX[i] = maxX;
    hbMaxY[i] = maxY;
    hbPosX[i] = px;
    hbPosY[i] = py;
    hbDx[i] = dx;
    hbDy[i] = dy;
    if (mask === MASK_PD) {
        if (needPdGrid) {
            pdOnlyGrid.insert(i, minX, minY, maxX, maxY);
        }
    } else {
        solidGrid.insert(i, minX, minY, maxX, maxY);
        if ((mask & MASK_PD) !== 0) {
            pdShipIndices.push(i);
        }
    }
}

/** A beam-like hurtbox's axes: x, y, and its least and greatest extent along
 * each, in world coordinates. See setBeamAxes. */
const beamAxes = new Float64Array(8);

/**
 * Whether `hull` is one four-cornered polygon (a beam, a ship explosion's
 * square), and then its two sides' normals and extents, in beamAxes.
 *
 * A long beam's upright box is mostly empty: across a fleet it holds many
 * ships the beam goes nowhere near. Those are clear of it along one of these
 * two axes by their bounding circles alone, and SAT, which tries the polygon's
 * edge normals too, would find the same gap: the circle holds every shape of
 * the hull. The caller pads the circle far past the rounding of either.
 */
function setBeamAxes(hull: CompositeHull): boolean {
    const shape = hull.turnedShapes[0];
    if (hull.turnedShapes.length !== 1 || !(shape instanceof SAT.Polygon)
        || shape.calcPoints.length !== 4) {
        return false;
    }
    const { normals, calcPoints } = hull.polygon(0);
    const { x, y } = hull.pos;
    for (let axis = 0; axis < 2; axis++) {
        const nx = normals[axis].x;
        const ny = normals[axis].y;
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < 4; i++) {
            const p = (calcPoints[i].x + x) * nx + (calcPoints[i].y + y) * ny;
            if (p < min) min = p;
            if (p > max) max = p;
        }
        beamAxes[4 * axis] = nx;
        beamAxes[4 * axis + 1] = ny;
        beamAxes[4 * axis + 2] = min;
        beamAxes[4 * axis + 3] = max;
    }
    return true;
}

/** Whether a circle about (x, y) is clear of beamAxes' extents. */
function clearOfBeam(x: number, y: number, radius: number): boolean {
    const a = beamAxes;
    const p = x * a[0] + y * a[1];
    if (p - radius > a[3] || p + radius < a[2]) {
        return true;
    }
    const q = x * a[4] + y * a[5];
    return q - radius > a[7] || q + radius < a[6];
}

function queryHurtboxAgainstHitboxes(
    hurtHull: Hull,
    initiator: string,
    hitter: CollisionHitter,
    hitterMask: number,
    isSwept: boolean,
    sweepX: number,
    sweepY: number,
    chosen: Map<string, ChosenPair>,
    refusals: EarlyRefusals | undefined,
    now: number,
) {
    const hitsNonPd = (hitterMask & ~MASK_PD) !== 0;
    const hitsPd = (hitterMask & MASK_PD) !== 0;
    if (!hitsPd && solidGrid.count === 0) {
        return;
    }
    if (!hitsNonPd && pdOnlyGrid.count === 0 && pdShipIndices.length === 0) {
        return;
    }

    const hurtR = hurtHull._cachedRadius >= 0 ? hurtHull._cachedRadius : hullRadius(hurtHull);
    let hx: number;
    let hy: number;
    let qMinX: number;
    let qMinY: number;
    let qMaxX: number;
    let qMaxY: number;
    if (hurtHull.useRadiusBroadphase) {
        hx = hurtHull.poseX;
        hy = hurtHull.poseY;
        const rPad = hurtR * (1 + 1e-9) + 1e-6;
        qMinX = hx - rPad;
        qMinY = hy - rPad;
        qMaxX = hx + rPad;
        qMaxY = hy + rPad;
    } else {
        const rb = hurtHull.getRotatedBbox();
        hx = hurtHull.pos.x;
        hy = hurtHull.pos.y;
        qMinX = rb.minX + hx;
        qMinY = rb.minY + hy;
        qMaxX = rb.maxX + hx;
        qMaxY = rb.maxY + hy;
    }
    if (isSwept && (sweepX !== 0 || sweepY !== 0)) {
        if (sweepX > 0) qMinX -= sweepX; else qMaxX -= sweepX;
        if (sweepY > 0) qMinY -= sweepY; else qMaxY -= sweepY;
    }

    hbQueryStamp++;
    if (hbQueryStamp >= 0x7fffffff) {
        hbStamp.fill(0);
        hbQueryStamp = 1;
    }
    const stamp = hbQueryStamp;
    candidateScratch.clear();

    if (hitsNonPd) {
        solidGrid.query(qMinX, qMinY, qMaxX, qMaxY, hurtHull, isSwept,
            hbStamp, stamp, candidateScratch);
    }
    if (hitsPd) {
        pdOnlyGrid.query(qMinX, qMinY, qMaxX, qMaxY, hurtHull, isSwept,
            hbStamp, stamp, candidateScratch);
        if (!hitsNonPd) {
            for (let k = 0; k < pdShipIndices.length; k++) {
                const idx = pdShipIndices.items[k];
                if (hbStamp[idx] !== stamp) {
                    hbStamp[idx] = stamp;
                    candidateScratch.push(idx);
                }
            }
        }
    }

    const { items: candidates, length: candCount } = candidateScratch;
    if (candCount === 0) {
        return;
    }
    const isBeam = !isSwept && !hurtHull.useRadiusBroadphase
        && setBeamAxes(hurtHull.active());
    let shot: EarlyShot | undefined;
    for (let j = 0; j < candCount; j++) {
        const idx = candidates[j];
        // 1. Cheap bitmask compatibility filter BEFORE AABB/pair-key/SAT.
        const otherMask = hbMask[idx];
        const common = hitterMask & otherMask;
        if (common === 0) {
            continue;
        }
        // 2. Swept-AABB test using flat arrays.
        if (qMinX > hbMaxX[idx] || qMaxX < hbMinX[idx]
            || qMinY > hbMaxY[idx] || qMaxY < hbMinY[idx]) {
            continue;
        }
        if (isBeam && clearOfBeam(hbPosX[idx], hbPosY[idx],
            hbRadius[idx] * (1 + 1e-9) + 1e-6)) {
            continue;
        }
        const receiver = hbUuid[idx];
        if (receiver === initiator) {
            continue;
        }
        if ((common & MASK_OTHER) !== 0 && (common & KNOWN_MASK) === 0
            && !aHitsB(hitter, hbVuln[idx]!)) {
            continue;
        }

        // The weapon's own rules, before any exact shape test.
        if (refusals) {
            shot ??= refusals.shot(initiator, now);
            if (shot) {
                const victim = hbVictim[idx]
                    ??= refusals.victim(receiver) ?? null;
                if (victim && refusals.refuses(shot, victim)) {
                    continue;
                }
            } else {
                refusals = undefined; // Not a shot: ask no more.
            }
        }

        // 3. Bounding-circle pre-check BEFORE lazy posing / SAT / Cyrus-Beck.
        const rSum = hurtR + hbRadius[idx];
        const rPad = rSum * (1 + 1e-9) + 1e-6;
        const rPadSq = rPad * rPad;
        const cx = hx - hbPosX[idx];
        const cy = hy - hbPosY[idx];

        const otherHull = hbHull[idx]!;
        // End positions first; the sweep only when they miss.
        const endCouldTouch = !(cx * cx + cy * cy > rPadSq);
        if (endCouldTouch && hurtHull.collides(otherHull)) {
            const collisionPair = initiator < receiver
                ? `${initiator},${receiver}` : `${receiver},${initiator}`;
            const existing = chosen.get(collisionPair);
            if (existing && existing.initiator <= initiator) {
                continue;
            }
            chosen.set(collisionPair, {
                initiator, receiver,
                time: isSwept ? sweptHullTime(hurtHull, otherHull,
                    sweepX - hbDx[idx],
                    sweepY - hbDy[idx]) ?? 1 : 1,
            });
            continue;
        }
        if (!isSwept) {
            continue;
        }
        const dx = sweepX - hbDx[idx];
        const dy = sweepY - hbDy[idx];
        if (dx === 0 && dy === 0) {
            continue;
        }
        // Fast swept-circle pre-check: reject pairs whose bounding
        // circles never intersect along the relative motion segment.
        const rx0 = cx - dx;
        const ry0 = cy - dy;
        const dLenSq = dx * dx + dy * dy;
        let tClose = -(rx0 * dx + ry0 * dy) / dLenSq;
        if (tClose < 0) tClose = 0;
        else if (tClose > 1) tClose = 1;
        const mx = rx0 + tClose * dx;
        const my = ry0 + tClose * dy;
        if (mx * mx + my * my > rPadSq) {
            continue;
        }
        const time = sweptHullTime(hurtHull, otherHull, dx, dy);
        if (time === undefined) {
            continue;
        }
        const collisionPair = initiator < receiver
            ? `${initiator},${receiver}` : `${receiver},${initiator}`;
        const existing = chosen.get(collisionPair);
        if (existing && existing.initiator <= initiator) {
            continue;
        }
        const back = 1 - time;
        chosen.set(collisionPair, {
            initiator, receiver, time,
            impact: {
                x: hx - back * dx,
                y: hy - back * dy,
            },
        });
    }
}

function finalizeChosenPairs(chosen: Map<string, ChosenPair>): CollisionPair[] {
    if (chosen.size === 0) {
        return [];
    }
    const pairs = [...chosen.values()].sort((p, q) =>
        p.time !== q.time ? p.time - q.time :
            p.initiator < q.initiator ? -1 : p.initiator > q.initiator ? 1 :
                p.receiver < q.receiver ? -1 : p.receiver > q.receiver ? 1 : 0);
    return pairs.map(({ initiator, receiver, impact }) =>
        impact ? { initiator, receiver, impact } : { initiator, receiver });
}

export function findCollisions(
    hitboxColliders: readonly HitboxCollider[],
    hurtboxColliders: readonly HurtboxCollider[],
    refusals?: EarlyRefusals, now = 0): CollisionPair[] {
    if (hitboxColliders.length === 0 || hurtboxColliders.length === 0) {
        return [];
    }
    const numHitboxes = hitboxColliders.length;
    ensureHitboxCapacity(numHitboxes);
    solidGrid.clear();
    pdOnlyGrid.clear();
    pdShipIndices.clear();

    let needPdGrid = false;
    for (let i = 0; i < hurtboxColliders.length; i++) {
        if (hurtboxColliders[i][2].hitTypes.has('pointDefense')) {
            needPdGrid = true;
            break;
        }
    }

    for (let i = 0; i < numHitboxes; i++) {
        const [hull, uuid, vulnerability, displacement] = hitboxColliders[i];
        insertHitboxIntoScratch(
            i, hull, uuid, vulnerability,
            displacement ? displacement.x : 0,
            displacement ? displacement.y : 0,
            needPdGrid,
        );
    }

    const chosen = new Map<string, ChosenPair>();
    for (let i = 0; i < hurtboxColliders.length; i++) {
        const [hurtHull, initiator, hitter, sweep] = hurtboxColliders[i];
        const hitterMask = collisionTypeMask(hitter.hitTypes);
        if (hitterMask === 0) {
            continue;
        }
        queryHurtboxAgainstHitboxes(
            hurtHull, initiator, hitter, hitterMask,
            sweep !== undefined,
            sweep ? sweep.x : 0,
            sweep ? sweep.y : 0,
            chosen, refusals, now,
        );
    }
    releaseHitboxes(numHitboxes);
    return finalizeChosenPairs(chosen);
}

const HitboxColliders = new Query([HitboxHullComponent, UUID,
    CollisionVulnerabilityComponent,
    ReadOnly(Optional(MovementStateComponent)),
    ReadOnly(Optional(MovementPhysicsComponent))] as const,
    'HitboxColliders');
const HurtboxColliders = new Query([HurtboxHullComponent, UUID,
    CollisionHitterComponent,
    ReadOnly(Optional(ProjectileComponent)),
    ReadOnly(Optional(MovementStateComponent)),
    ReadOnly(Optional(MovementPhysicsComponent))] as const,
    'HurtboxColliders');

export const CollisionSystem = new System({
    name: "CollisionSystem",
    // After BOTH hull updaters (#113): the hurtbox edge used to hold
    // only by addSystem insertion order. Sorted before
    // UpdateHurtboxHullSystem, projectiles would collide with one-tick-
    // stale hurtboxes (deterministic, but wrong).
    after: [UpdateHitboxHullSystem, UpdateHurtboxHullSystem],
    args: [HitboxColliders, HurtboxColliders,
        ReadOnly(TimeResource), EmitNow, SingletonComponent,
        ReadOnly(Optional(EarlyRefusalsResource))] as const,
    step(hitboxRows, hurtboxRows, time, emit, _singleton, refusals) {
        const numHitboxes = hitboxRows.length;
        const numHurtboxes = hurtboxRows.length;
        if (numHitboxes === 0 || numHurtboxes === 0) {
            return;
        }
        const deltaS = time.delta_s;
        ensureHitboxCapacity(numHitboxes);
        solidGrid.clear();
        pdOnlyGrid.clear();
        pdShipIndices.clear();

        let needPdGrid = false;
        for (let i = 0; i < numHurtboxes; i++) {
            if (hurtboxRows[i][2].hitTypes.has('pointDefense')) {
                needPdGrid = true;
                break;
            }
        }

        for (let i = 0; i < numHitboxes; i++) {
            const [hull, uuid, vulnerability, movement, physics] = hitboxRows[i];
            let dx = 0;
            let dy = 0;
            if (movement !== undefined && physics !== undefined
                && (physics.movementType === MovementType.INERTIAL
                    || physics.movementType === MovementType.INERTIALESS)) {
                const vx = movement.velocity.x;
                const vy = movement.velocity.y;
                if (vx !== 0 || vy !== 0) {
                    dx = vx * deltaS;
                    dy = vy * deltaS;
                }
            }
            insertHitboxIntoScratch(i, hull, uuid, vulnerability, dx, dy, needPdGrid);
        }

        const chosen = new Map<string, ChosenPair>();
        for (let i = 0; i < numHurtboxes; i++) {
            const [hurtHull, initiator, hitter, projectile, movement, physics] =
                hurtboxRows[i];
            const hitterMask = collisionTypeMask(hitter.hitTypes);
            if (hitterMask === 0) {
                continue;
            }
            const isSwept = projectile !== undefined;
            let sweepX = 0;
            let sweepY = 0;
            if (isSwept && movement !== undefined && physics !== undefined
                && (physics.movementType === MovementType.INERTIAL
                    || physics.movementType === MovementType.INERTIALESS)) {
                const vx = movement.velocity.x;
                const vy = movement.velocity.y;
                if (vx !== 0 || vy !== 0) {
                    sweepX = vx * deltaS;
                    sweepY = vy * deltaS;
                }
            }
            queryHurtboxAgainstHitboxes(
                hurtHull, initiator, hitter, hitterMask,
                isSwept, sweepX, sweepY, chosen, refusals, time.time,
            );
        }
        releaseHitboxes(numHitboxes);

        const collisions = finalizeChosenPairs(chosen);
        for (const { initiator, receiver, impact } of collisions) {
            emit(CollisionEvent, impact ? {
                other: receiver,
                initiator: true,
                impact,
            } : {
                other: receiver,
                initiator: true,
            }, [initiator]);
            emit(CollisionEvent, {
                other: initiator,
                initiator: false,
            }, [receiver]);
        }
    }
});

const LogCollisionSystem = new System({
    name: "LogCollisionSystem",
    events: [CollisionEvent],
    args: [CollisionEvent, UUID] as const,
    step({ other }, uuid) {
        console.log(`${uuid} hit by ${other}`);
    }
});

export const CollisionsPlugin: Plugin = {
    name: 'CollisionsPlugin',
    build(world) {
        //world.addComponent(HullComponent);

        registerConditionalDeriver(world, {
            name: 'HitboxHullSpriteDeriver',
            apply(entity, gameData) {
                if (entity.components.has(HitboxHullComponent)
                    || entity.components.has(AsteroidComponent)) {
                    return false;
                }
                const animation = entity.components.get(AnimationComponent);
                const movement = entity.components.get(MovementStateComponent);
                if (!animation || !movement
                    || !entity.components.has(CollisionVulnerabilityComponent)) {
                    return false;
                }
                const hull = hullFromAnimation(animation, gameData);
                if (!hull) {
                    return false;
                }
                poseHullFromMovement(hull, movement, animation);
                entity.components.set(HitboxHullComponent, hull);
                return true;
            },
        });

        world.addSystem(HitboxHullProvider);

        world.addSystem(UpdateHitboxHullSystem);
        world.addSystem(UpdateHurtboxHullSystem);
        world.addSystem(CollisionSystem);
        //world.addSystem(LogCollisionSystem);
    }
};
