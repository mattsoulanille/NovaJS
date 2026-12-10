import { isLeft, right } from 'fp-ts/lib/Either.js';
import { immerable } from 'immer';
import * as t from 'io-ts';

const TWO_PI = 2 * Math.PI;

export const AngleLike = t.type({
    angle: t.number,
});

export const VectorLike = t.type({
    x: t.number,
    y: t.number,
});

export type VectorLike = t.TypeOf<typeof VectorLike>;

export const VectorType = new t.Type<Vector, VectorLike>(
    'Vector',
    (u): u is Vector => u instanceof Vector,
    (i, context) => {
        const maybeVector = VectorLike.validate(i, context);
        if (isLeft(maybeVector)) {
            return maybeVector;
        }
        return right(Vector.fromVectorLike(maybeVector.right));
    },
    VectorLike.encode
);

export class Vector implements VectorLike {
    declare readonly [immerable]: boolean;
    readonly x: number;
    readonly y: number;

    constructor(x: number, y: number) {
        this.x = x;
        this.y = y;
    }

    static fromVectorLike(v: VectorLike) {
        return new Vector(v.x, v.y);
    }

    /**
     * Builds the result of an operation. Subclasses (Position) override
     * it to stay closed under add/scale/etc; the `this` return type on
     * the operations below is what lets a Position.add() be typed as a
     * Position without a cast at every call site.
     */
    protected factory(x: number, y: number): this {
        return new Vector(x, y) as this;
    }

    add(other: VectorLike) {
        return this.factory(this.x + other.x, this.y + other.y);
    }

    subtract(other: VectorLike) {
        return this.factory(this.x - other.x, this.y - other.y);
    }

    times(other: VectorLike) {
        return this.factory(this.x * other.x, this.y * other.y);
    }

    div(other: VectorLike) {
        return this.factory(this.x / other.x, this.y / other.y);
    }

    dot(other: VectorLike) {
        return this.x * other.x + this.y * other.y;
    }

    rotate(radians: number | Angle) {
        if (radians instanceof Angle) {
            radians = radians.angle;
        }
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const x = cos * this.x - sin * this.y;
        const y = sin * this.x + cos * this.y;
        return this.factory(x, y);
    }

    scale(scale: number) {
        return this.factory(this.x * scale, this.y * scale);
    }

    normalize(targetLength = 1) {
        const length = this.length;
        if (length === 0) {
            throw new Error("Divide by zero");
        }
        const ratio = targetLength / length;
        return this.scale(ratio);
    }

    get lengthSquared(): number {
        return this.x ** 2 + this.y ** 2;
    }

    get length(): number {
        return Math.sqrt(this.lengthSquared);
    }

    get unitVector() {
        const l = this.length;
        return new Vector(this.x / l, this.y / l);
    }

    lengthenBy(c: number) {
        const u = this.unitVector
        u.scale(c);
        return this.add(u);
    }

    shortenToLength(c: number) {
        const length = this.length;
        if (length > c) {
            return this.normalize(c);
        }
        return this;
    }

    // Remember that we use clock angles
    // with y inverted, which means
    // we are using the unit circle rotated 
    // clockwise pi/4. In these new coordinates,
    // x <- -y and y <- x
    get angle(): Angle {
        return new Angle(Math.atan2(this.x, -this.y));
    }
}
(Vector.prototype as { [immerable]: boolean })[immerable] = true;

export const AngleType = new t.Type<Angle, AngleLike>(
    'Angle',
    (u): u is Angle => u instanceof Angle,
    (i, context) => {
        const maybeAngle = AngleLike.validate(i, context);
        if (isLeft(maybeAngle)) {
            return maybeAngle;
        }
        return right(Angle.fromAngleLike(maybeAngle.right));
    },
    AngleLike.encode
);

export type AngleLike = t.TypeOf<typeof AngleLike>;

export class Angle implements AngleLike {
    declare readonly [immerable]: boolean;
    readonly angle: number;

    constructor(angle: number) {
        this.angle = Angle.mod(angle);
    }

    static fromAngleLike(angleLike: AngleLike) {
        return new Angle(angleLike.angle);
    }

    // Returns a number in [-pi, pi)
    private static mod(val: number) {
        // Fast path, load-bearing for determinism: values already in
        // range pass through bit-exactly. Without it, re-normalizing
        // (e.g. when a snapshot codec roundtrip reconstructs an Angle)
        // can perturb the value by an ulp, so a peer that rolled back
        // and resimulated drifts from one that ran straight through.
        if (val >= -Math.PI && val < Math.PI) {
            return val;
        }
        val = ((val % TWO_PI) + TWO_PI) % TWO_PI;
        if (val >= Math.PI) {
            val -= TWO_PI;
        }
        return val;
    }

    add(other: Angle | number) {
        if (other instanceof Angle) {
            return new Angle(this.angle + other.angle);
        }
        else {
            return new Angle(this.angle + other);
        }
    }

    subtract(other: Angle | number) {
        if (other instanceof Angle) {
            return new Angle(this.angle - other.angle);
        }
        else {
            return new Angle(this.angle - other);
        }
    }

    static minus(a: AngleLike, b: AngleLike): Angle {
        return new Angle(a.angle - b.angle);
    }

    // What you would need to add to this angle
    // to turn it into the other angle
    distanceTo(other: Angle) {
        return other.subtract(this);
    }

    // Remember that we use clock angles
    // with y inverted, which means
    // we are using the unit circle rotated 
    // clockwise pi/4. An angle x in this circle corresponds
    // to the coordinate cos(x - pi/4), sin(x - pi/4)
    // which is the same as cos, sin shifted pi/4
    // to the left, which becomes sin, -cos
    getUnitVector(): Vector {
        return new Vector(
            Math.sin(this.angle),
            -Math.cos(this.angle)
        );
    }
}
(Angle.prototype as { [immerable]: boolean })[immerable] = true;
