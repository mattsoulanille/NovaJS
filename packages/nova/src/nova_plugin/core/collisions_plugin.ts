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
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import RBush, { BBox } from "rbush";
import SAT from "sat";
import { SimulationGameDataInterface } from "../../client/gamedata/simulation_game_data.js";
import { getFrameFromMovement } from "../../util/get_frame_and_angle.js";
import { AnimationComponent } from "./animation_plugin.js";
import { CollisionEvent, CollisionHitter, CollisionHitterComponent, CollisionVulnerability, CollisionVulnerabilityComponent } from "./collision_interaction.js";
import { SimulationGameDataResource } from "./game_data_resource.js";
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

type Shape = SAT.Polygon | SAT.Circle;
export abstract class Hull {
    abstract shapes: Shape[];
    abstract pos: SAT.Vector;
    abstract angle: number;
    abstract readonly bbox: BBox;

    collides(other: Hull) {
        for (const shape of this.shapes) {
            for (const otherShape of other.shapes) {
                if (shape instanceof SAT.Polygon) {
                    if (otherShape instanceof SAT.Polygon &&
                        SAT.testPolygonPolygon(shape, otherShape)) {
                        return true;
                    } else if (otherShape instanceof SAT.Circle &&
                        SAT.testPolygonCircle(shape, otherShape)) {
                        return true;
                    }
                } else {
                    if (otherShape instanceof SAT.Polygon &&
                        SAT.testCirclePolygon(shape, otherShape)) {
                        return true;
                    } else if (otherShape instanceof SAT.Circle &&
                        SAT.testCircleCircle(shape, otherShape)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
}

export class CompositeHull extends Hull {
    private bboxShape: BBox;
    private wrappedAngle = 0;
    private wrappedPos = new SAT.Vector(0, 0);
    constructor(readonly shapes: Shape[]) {
        super();
        this.pos = new SAT.Vector(0, 0); // Set position on shapes
        this.bboxShape = getBoundingBox(shapes);
    }

    set pos(position: SAT.Vector) {
        if (this.pos === position) {
            return;
        }
        for (const shape of this.shapes) {
            shape.pos = position;
        }
        this.wrappedPos = position;
    }

    get pos() {
        return this.wrappedPos;
    }

    set angle(angle: number) {
        if (angle === this.wrappedAngle) {
            return;
        }
        for (const shape of this.shapes) {
            if ('setAngle' in shape) {
                shape.setAngle(angle);
            }
        }
        this.wrappedAngle = angle;
    }
    get angle() {
        return this.wrappedAngle
    }

    get bbox() {
        // rotateAabb is a pure function of the (fixed) resting box and
        // the angle, so it is memoized on the angle: most hulls keep
        // theirs from tick to tick. A FRESH box is still returned every
        // call (CollisionSystem turns it into its rbush entry).
        if (this.rotatedBboxAngle !== this.angle) {
            this.rotatedBbox = rotateAabb(this.bboxShape, this.angle);
            this.rotatedBboxAngle = this.angle;
        }
        return translateAabb(this.rotatedBbox!, this.pos);
    }
    private rotatedBbox: BBox | undefined;
    private rotatedBboxAngle: number | undefined;
}

export class MultiFrameHull extends Hull {
    private activeHull: Hull;
    public pos = new SAT.Vector(0, 0);
    private wrappedAngle = 0;
    /** One hull per animation frame (readable for encodeHull). */
    constructor(readonly hulls: readonly Hull[]) {
        super();
        this.activeHull = hulls[0];
        this.activeHull.pos = this.pos;
    }
    get shapes() {
        return this.activeHull.shapes;
    }
    get angle() {
        return this.wrappedAngle;
    }
    set angle(angle: number) {
        this.activeHull.angle = angle;
        this.wrappedAngle = angle;
    }
    set frame(frame: number) {
        const newHull = this.hulls[frame];
        if (newHull === this.activeHull) {
            return;
        }
        if (!newHull) {
            console.warn(`Tried to set hull to ${frame} but only ${this.hulls.length} are available`);
            return;
        }
        newHull.angle = this.wrappedAngle;
        newHull.pos = this.pos;
        this.activeHull = newHull;
    }

    /**
     * `frame = frame` then `angle = angle`, without first turning a newly
     * active frame's hull to the OLD angle: each turn recomputes every
     * polygon (SAT's _recalc), and the end state is the same.
     */
    setFrameAndAngle(frame: number, angle: number) {
        const newHull = this.hulls[frame];
        if (newHull !== this.activeHull) {
            if (newHull) {
                newHull.pos = this.pos;
                this.activeHull = newHull;
            } else {
                console.warn(`Tried to set hull to ${frame} but only ${this.hulls.length} are available`);
            }
        }
        this.angle = angle;
    }

    get bbox() {
        return this.activeHull.bbox;
    }
}

const hullRadii = new WeakMap<Hull, number>();

/**
 * The hull's reach from its centre: the farthest any of its shapes
 * extends from the hull's origin, over EVERY animation frame of a
 * MultiFrameHull, so it does not change as a ship turns. A sprite-mask
 * disc of radius 12 reads 12; an elongated ship reads half its length.
 * The target-size term of a proximity fuse (projectile_plugin.ts).
 *
 * Pure geometry (base polygon points are unrotated and relative to the
 * hull's origin; a hull's circles are centred on it), so every peer
 * computes the same value; memoized per hull object, which no snapshot
 * sees.
 */
export function hullRadius(hull: Hull): number {
    const cached = hullRadii.get(hull);
    if (cached !== undefined) {
        return cached;
    }
    const frames: readonly Hull[] = hull instanceof MultiFrameHull
        ? hull.hulls : [hull];
    let radiusSquared = 0;
    let circleRadius = 0;
    for (const frame of frames) {
        for (const shape of frame.shapes) {
            if (shape instanceof SAT.Circle) {
                circleRadius = Math.max(circleRadius, shape.r);
                continue;
            }
            for (const point of shape.points) {
                radiusSquared = Math.max(radiusSquared,
                    point.x * point.x + point.y * point.y);
            }
        }
    }
    const radius = Math.max(Math.sqrt(radiusSquared), circleRadius);
    hullRadii.set(hull, radius);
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

    const hulls = spriteSheet.hulls.map(hull =>
        hull.map(convexHull => new SAT.Polygon(new SAT.Vector(),
            convexHull.slice().reverse().map(([x, y]) => new SAT.Vector(x, -y)))))
        .map(convexPolys => new CompositeHull(convexPolys));

    return new MultiFrameHull(hulls);
}

export const HitboxHullProvider = ProvideFromCache({
    name: "HitboxProvider",
    provided: HitboxHullComponent,
    args: [AnimationComponent, SimulationGameDataResource, CollisionVulnerabilityComponent] as const,
    factory: hullFromAnimation,
});

export type RBushEntry = BBox & {
    uuid: string,
    hull: Hull,
    vulnerability: CollisionVulnerability,
    /** This tick's motion; the box covers where it began (see findCollisions). */
    displacement?: Displacement,
};

export const RBushResource = new Resource<RBush<RBushEntry>>("RBushResource");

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

export const UpdateHitboxHullSystem = new System({
    name: "UpdateHitboxHullSystem",
    // MovementStateComponent and AnimationComponent are read-only here:
    // the step writes only the hull it owns (HitboxHullComponent). The
    // annotation lets the ambiguity report ignore a pair that shares
    // only those reads (see UpdateHurtboxHullSystem).
    args: [ReadOnly(MovementStateComponent), HitboxHullComponent, ReadOnly(Optional(AnimationComponent))] as const,
    step(movement, hull, animation) {
        let angle = movement.rotation.angle;
        if (hull instanceof MultiFrameHull) {
            let frame = 0;
            if (animation) {
                ({ frame, angle } = getFrameFromMovement(animation, movement));
            }
            hull.setFrameAndAngle(frame, angle);
        } else {
            hull.angle = angle;
        }

        hull.pos.x = movement.position.x;
        hull.pos.y = movement.position.y;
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

/**
 * Projects `count` flat vertices onto (nx, ny); returns min in `range[0]`
 * and max in `range[1]`.
 */
function project(vertices: number[], count: number, nx: number, ny: number,
    range: [number, number]) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < count; i++) {
        const p = vertices[2 * i] * nx + vertices[2 * i + 1] * ny;
        if (p < min) {
            min = p;
        }
        if (p > max) {
            max = p;
        }
    }
    range[0] = min;
    range[1] = max;
}

const rangeA: [number, number] = [0, 0];
const rangeB: [number, number] = [0, 0];

/**
 * The earliest fraction s of the tick (0 = its start, 1 = its end) at
 * which convex shape `a`, translated by `-(1 - s) * (dx, dy)` from where
 * it is now, touches convex shape `b` where it is now; undefined when it
 * never does during the tick.
 *
 * The separating-axis theorem for a translating pair: the Minkowski
 * difference of two convex polygons has only their own edge normals as
 * edge normals, so clipping the motion against each of those axes'
 * overlap slabs is exact (Cyrus-Beck), not a sampling.
 */
function sweptShapeTime(a: Shape, b: Shape, dx: number, dy: number):
    number | undefined {
    const countA = worldVertices(a, sweptA);
    const countB = worldVertices(b, sweptB);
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
            project(sweptA, countA, nx, ny, rangeA);
            project(sweptB, countB, nx, ny, rangeB);
            const v = dx * nx + dy * ny;
            // a's projection at the start of the tick.
            const lo = rangeA[0] - v;
            const hi = rangeA[1] - v;
            if (v === 0) {
                if (lo > rangeB[1] || hi < rangeB[0]) {
                    return undefined;
                }
                continue;
            }
            // Overlap while lo + s v <= bMax and hi + s v >= bMin.
            let t0 = (rangeB[0] - hi) / v;
            let t1 = (rangeB[1] - lo) / v;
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
 * touches it; undefined when it does not. See sweptShapeTime.
 */
export function sweptHullTime(a: Hull, b: Hull, dx: number, dy: number):
    number | undefined {
    let earliest: number | undefined;
    for (const shapeA of a.shapes) {
        for (const shapeB of b.shapes) {
            const time = sweptShapeTime(shapeA, shapeB, dx, dy);
            if (time !== undefined
                && (earliest === undefined || time < earliest)) {
                earliest = time;
            }
        }
    }
    return earliest;
}

/** `bbox` grown to cover itself moved back by `displacement`. */
function sweptAabb(bbox: BBox, displacement: Displacement | undefined): BBox {
    if (!displacement) {
        return bbox;
    }
    const { x, y } = displacement;
    return {
        minX: x > 0 ? bbox.minX - x : bbox.minX,
        minY: y > 0 ? bbox.minY - y : bbox.minY,
        maxX: x < 0 ? bbox.maxX - x : bbox.maxX,
        maxY: y < 0 ? bbox.maxY - y : bbox.maxY,
    };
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
 * Only hitboxes go into the R-tree and only hurtboxes query it: a hurtbox
 * can only hit a hitbox, so this is the same candidate set the old
 * both-kinds-in-one-tree sweep found (it discovered every hurtbox->hitbox
 * overlap from both ends), with half the tree and half the searches.
 * Each box is grown to cover where it was at the start of the tick.
 *
 * Pairs are COLLECTED first and returned in canonical (uuid-sorted)
 * order: discovery order follows query-cache/rbush iteration order, which
 * differs between a live world and a wire-restored one (rebuilt caches
 * iterate in entity-map order). Without canonicalization, two missiles
 * striking the same ship on the same tick have their collision events —
 * and thus their blasts' allocated ids — ordered differently on the two
 * worlds, a lockstep divergence the wire-snapshot test caught.
 *
 * An entity never collides with itself. The old sweep could pair an
 * entity's own hurtbox with its own hitbox (a returning nested-bay
 * fighter: its hurtbox aliases its hitbox, and its 'return_escorts'
 * hitter meets the 'return_escorts' vulnerability its own docking
 * fighters give it), but every CollisionEvent handler ignored such an
 * event (the collector docks only with its home, the scoop only with
 * debris), so dropping it changes nothing observable.
 */
export function findCollisions(rbush: RBush<RBushEntry>,
    hitboxColliders: readonly HitboxCollider[],
    hurtboxColliders: readonly HurtboxCollider[]): CollisionPair[] {
    rbush.clear();
    if (hitboxColliders.length === 0 || hurtboxColliders.length === 0) {
        return [];
    }
    const hitboxEntries = new Array<RBushEntry>(hitboxColliders.length);
    for (let i = 0; i < hitboxColliders.length; i++) {
        const [hull, uuid, vulnerability, displacement] = hitboxColliders[i];
        const bbox = sweptAabb(hull.bbox, displacement);
        hitboxEntries[i] = {
            minX: bbox.minX,
            minY: bbox.minY,
            maxX: bbox.maxX,
            maxY: bbox.maxY,
            uuid,
            hull,
            vulnerability,
            displacement,
        };
    }
    rbush.load(hitboxEntries);

    const chosen = new Map<string, ChosenPair>();
    for (let i = 0; i < hurtboxColliders.length; i++) {
        const [hurtHull, initiator, hitter, sweep] = hurtboxColliders[i];
        const maybeCollisions = rbush.search(
            sweptAabb(hurtHull.bbox, sweep));
        for (let j = 0; j < maybeCollisions.length; j++) {
            const other = maybeCollisions[j];
            const receiver = other.uuid;
            if (receiver === initiator) {
                continue;
            }
            const collisionPair = initiator < receiver
                ? `${initiator},${receiver}` : `${receiver},${initiator}`;
            const existing = chosen.get(collisionPair);
            // One collision per unordered pair per tick. When both
            // orientations overlap (mutual hurtbox/hitbox pairs), prefer
            // the lexicographically smaller initiator — a canonical
            // stand-in for the old first-discovered-wins rule.
            //
            // The initiator of a collision must have its hurtbox overlap
            // the other collider's hitbox. If the inverse were allowed, a
            // missile's prox radius overlapping a point defense weapon
            // could be a collision initiated by the point defense weapon,
            // meaning point defense could hit the missile by hitting its
            // prox radius (bad).
            if (existing && existing.initiator <= initiator) {
                continue;
            }
            if (!aHitsB(hitter, other.vulnerability)) {
                continue;
            }
            // The end positions first; the sweep only when they miss.
            if (hurtHull.collides(other.hull)) {
                // Timed by the sweep too, for path order: it may have
                // touched long before the end.
                chosen.set(collisionPair, {
                    initiator, receiver,
                    time: sweep ? sweptHullTime(hurtHull, other.hull,
                        sweep.x - (other.displacement?.x ?? 0),
                        sweep.y - (other.displacement?.y ?? 0)) ?? 1 : 1,
                });
                continue;
            }
            if (!sweep) {
                continue;
            }
            const dx = sweep.x - (other.displacement?.x ?? 0);
            const dy = sweep.y - (other.displacement?.y ?? 0);
            if (dx === 0 && dy === 0) {
                continue;
            }
            const time = sweptHullTime(hurtHull, other.hull, dx, dy);
            if (time === undefined) {
                continue;
            }
            const back = 1 - time;
            chosen.set(collisionPair, {
                initiator, receiver, time,
                impact: {
                    x: hurtHull.pos.x - back * dx,
                    y: hurtHull.pos.y - back * dy,
                },
            });
        }
    }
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

/**
 * What MovementSystem moved a collider by this tick (see SweptCollider),
 * or undefined when it does not move.
 */
function tickDisplacement(movement: MovementState | undefined,
    physics: MovementPhysics | undefined, deltaS: number):
    Displacement | undefined {
    if (!movement || !physics
        || (physics.movementType !== MovementType.INERTIAL
            && physics.movementType !== MovementType.INERTIALESS)) {
        return undefined;
    }
    const { x, y } = movement.velocity;
    if (x === 0 && y === 0) {
        return undefined;
    }
    return { x: x * deltaS, y: y * deltaS };
}

const ZERO_DISPLACEMENT: Displacement = { x: 0, y: 0 };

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
    args: [RBushResource, HitboxColliders, HurtboxColliders,
        ReadOnly(TimeResource), EmitNow, SingletonComponent] as const,
    step(rbush, hitboxRows, hurtboxRows, time, emit) {
        const deltaS = time.delta_s;
        const hitboxColliders = new Array<HitboxCollider>(hitboxRows.length);
        for (let i = 0; i < hitboxRows.length; i++) {
            const [hull, uuid, vulnerability, movement, physics] =
                hitboxRows[i];
            hitboxColliders[i] = [hull, uuid, vulnerability,
                tickDisplacement(movement, physics, deltaS)];
        }
        const hurtboxColliders = new Array<HurtboxCollider>(hurtboxRows.length);
        for (let i = 0; i < hurtboxRows.length; i++) {
            const [hull, uuid, hitter, projectile, movement, physics] =
                hurtboxRows[i];
            // Only projectiles sweep; one that is not moving still sweeps
            // (with no motion of its own) against a target that is.
            hurtboxColliders[i] = [hull, uuid, hitter, projectile
                ? tickDisplacement(movement, physics, deltaS)
                ?? ZERO_DISPLACEMENT
                : undefined];
        }
        const collisions = findCollisions(rbush, hitboxColliders,
            hurtboxColliders);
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
        world.resources.set(RBushResource, new RBush());

        world.addSystem(HitboxHullProvider);

        world.addSystem(UpdateHitboxHullSystem);
        world.addSystem(UpdateHurtboxHullSystem);
        world.addSystem(CollisionSystem);
        //world.addSystem(LogCollisionSystem);
    }
};
