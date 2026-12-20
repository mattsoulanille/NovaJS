import { isLeft } from 'fp-ts/lib/Either.js';
import 'jasmine';
import { BOUNDARY, Position, PositionType, WORLD_SIZE, wrapNearestDelta } from './position.js';

describe('Position', () => {
    it('adds positions', () => {
        const v1 = new Position(3, 4);
        const v2 = new Position(7, 9);

        const sum = v1.add(v2);

        expect(sum).toEqual(new Position(10, 13));
        expect(v1).toEqual(new Position(3, 4));
        expect(v2).toEqual(new Position(7, 9));
    });

    it('PositionType decodes into Position', () => {
        const vec = { x: 123, y: 456 };
        const decoded = PositionType.decode(vec);

        if (isLeft(decoded)) {
            fail('Failed to decode position');
            return;
        }

        const position = decoded.right;
        expect(position).toBeInstanceOf(Position);
        expect(position.x).toEqual(vec.x);
        expect(position.y).toEqual(vec.y);
    });

    it('returns positions from its methods', () => {
        const pos = new Position(1, 2);
        expect(pos.scale(1)).toBeInstanceOf(Position);
    })

    it('rounds in-range coordinates through the wrap arithmetic '
        + '(bit-exact simulation state, review #391)', () => {
        // ((0.1 + B) % W + W) % W - B, not 0.1: a fast path that returns
        // in-range values unchanged moves the low bits of every position.
        const pos = new Position(0.1, -1234.5678);
        expect(pos.x).toBe(0.09999999999854481);
        expect(pos.y).toBe(
            ((((-1234.5678 + BOUNDARY) % WORLD_SIZE) + WORLD_SIZE) % WORLD_SIZE)
            - BOUNDARY);
        expect(Object.is(new Position(-0, 0).x, 0)).toBeTrue();
    });

    it('is what a copy of it is, on every side of the seam (#362)', () => {
        // A restored world builds its positions anew from x and y. The
        // first is a bay fighter's of a recorded desync: it crossed the
        // left edge, and the copy came out 4e-12 px off.
        const crossings = [-10001.0475373745];
        for (let i = 0; i < 2000; i++) {
            const off = (i * 0.61803398875) % 1 * 40;
            crossings.push(-BOUNDARY - off, BOUNDARY + off, off * 250,
                -off * 250);
        }
        for (const x of crossings) {
            const position = new Position(x, -x);
            const copy = new Position(position.x, position.y);
            expect(copy.x).toBe(position.x);
            expect(copy.y).toBe(position.y);
        }
    });
});

describe('wrapNearestDelta', () => {
    it('leaves small deltas unchanged', () => {
        expect(wrapNearestDelta(0)).toBe(0);
        expect(wrapNearestDelta(500)).toBe(500);
        expect(wrapNearestDelta(-500)).toBe(-500);
    });

    it('wraps a delta larger than the boundary to the near side', () => {
        // Two wrapped positions near opposite seams: the raw delta is almost a
        // whole world, but the toroidal-nearest delta is small.
        const a = BOUNDARY - 100;   // 9900: just inside the +x edge
        const b = -(BOUNDARY - 100); // -9900: just inside the -x edge
        // Raw delta 19800, but they are only 200 apart across the seam.
        expect(wrapNearestDelta(a - b)).toBe(-200);
        expect(wrapNearestDelta(b - a)).toBe(200);
    });

    it('is antisymmetric across the seam', () => {
        expect(wrapNearestDelta(BOUNDARY + 1)).toBe(BOUNDARY + 1 - WORLD_SIZE);
        expect(wrapNearestDelta(-BOUNDARY - 1)).toBe(-BOUNDARY - 1 + WORLD_SIZE);
    });
});
