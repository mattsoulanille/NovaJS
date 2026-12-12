import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { BOUNDARY, Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    SCATTER_SPAWN_MARGIN, scatterShip, systemScatterExtent,
} from './scatter_spawn.js';

/** A small seeded PRNG (mulberry32), so the spread checks never flake. */
function seeded(seed: number) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function ship() {
    const entity = new Entity('test ship');
    entity.components.set(MovementStateComponent, {
        accelerating: 0, position: new Position(0, 0),
        rotation: new Angle(0), turnBack: false, turning: 0,
        velocity: new Vector(0, 0),
    });
    return entity;
}

describe('debug scatter spawn (Add 25 Enemies)', () => {
    it('covers the system center plus the margin with no stellars', () => {
        expect(systemScatterExtent([])).toEqual({
            minX: -SCATTER_SPAWN_MARGIN, maxX: SCATTER_SPAWN_MARGIN,
            minY: -SCATTER_SPAWN_MARGIN, maxY: SCATTER_SPAWN_MARGIN,
        });
    });

    it('is the stellars\' box, with the center, padded by the margin', () => {
        const extent = systemScatterExtent([
            { x: 2000, y: 500 }, { x: 800, y: 3000 }, { x: -400, y: 1200 },
            { x: NaN, y: 0 },
        ], 1000);
        expect(extent).toEqual({
            minX: -1400, maxX: 3000, minY: -1000, maxY: 4000,
        });
    });

    it('stops at the wrap boundary', () => {
        const extent = systemScatterExtent(
            [{ x: -9500, y: 9800 }, { x: 9000, y: -9900 }]);
        expect(extent).toEqual({
            minX: -BOUNDARY, maxX: BOUNDARY, minY: -BOUNDARY, maxY: BOUNDARY,
        });
    });

    it('scatters ships uniformly inside the extent with random headings',
        () => {
            const extent = { minX: -3000, maxX: 5000, minY: -2000, maxY: 2000 };
            const random = seeded(7);
            const xs: number[] = [];
            const ys: number[] = [];
            const headings: number[] = [];
            for (let i = 0; i < 400; i++) {
                const entity = ship();
                scatterShip(entity, extent, random);
                const movement = entity.components.get(MovementStateComponent)!;
                xs.push(movement.position.x);
                ys.push(movement.position.y);
                headings.push(movement.rotation.angle);
                expect(movement.velocity.x).toBe(0);
                expect(movement.velocity.y).toBe(0);
            }
            for (let i = 0; i < xs.length; i++) {
                expect(xs[i]).toBeGreaterThanOrEqual(extent.minX);
                expect(xs[i]).toBeLessThan(extent.maxX);
                expect(ys[i]).toBeGreaterThanOrEqual(extent.minY);
                expect(ys[i]).toBeLessThan(extent.maxY);
            }
            const mean = (v: number[]) => v.reduce((a, b) => a + b) / v.length;
            // Uniform: the mean sits near the box's middle, and each
            // quarter of each axis gets about a quarter of the ships.
            expect(Math.abs(mean(xs) - 1000)).toBeLessThan(400);
            expect(Math.abs(mean(ys) - 0)).toBeLessThan(200);
            for (let q = 0; q < 4; q++) {
                const inX = xs.filter(x => Math.floor((x + 3000) / 2000) === q);
                const inY = ys.filter(y => Math.floor((y + 2000) / 1000) === q);
                expect(inX.length).withContext(`x quarter ${q}`)
                    .toBeGreaterThan(60);
                expect(inY.length).withContext(`y quarter ${q}`)
                    .toBeGreaterThan(60);
            }
            const sectors = new Set(headings.map(
                h => Math.floor(h / (Math.PI / 2))));
            expect(sectors.size).toBe(4);
        });

    it('refuses a ship with no movement state', () => {
        expect(() => scatterShip(new Entity('ghost'),
            systemScatterExtent([]), Math.random)).toThrowError(/movement/);
    });
});
