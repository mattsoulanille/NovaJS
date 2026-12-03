import 'jasmine';
import RBush from 'rbush';
import SAT from 'sat';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import {
    getDefaultProjectileWeaponData, ProjectileWeaponData,
} from 'novadatainterface/weapon_data';
import { RunQuery } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementStateComponent, MovementSystem, teleport,
} from 'nova_ecs/plugins/movement_plugin';
import { System } from 'nova_ecs/system';
import { SingletonComponent, World } from 'nova_ecs/world';
import { completeEntity } from '../spawn/index.js';
import { makeShip, ShieldComponent } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { WeaponConstructors } from './fire_weapon_plugin.js';
import { WeaponsSystem } from './weapon_plugin.js';
import { ProjectileCollisionEvent } from './projectile_plugin.js';
import {
    CompositeHull, findCollisions, HitboxCollider, Hull, HurtboxCollider,
    RBushEntry, sweptHullTime,
} from '../core/index.js';

/**
 * SWEPT PROJECTILE COLLISIONS (collisions_plugin.ts, SweptCollider): a
 * deliberate NovaJS departure (Matthew 2026-12-02), always on. The sim
 * is 60 Hz and the mock game data's hulls are 2 px boxes, so a shot at
 * 3600 px/s (60 px a tick, the Kinetic Hyperaccelerator's class) skips
 * a whole hull between two end-of-tick samples.
 */

/** A hull of one axis-aligned box of half-size `half` at (x, y). */
function box(x: number, y: number, half = 1): Hull {
    const hull = new CompositeHull([new SAT.Polygon(new SAT.Vector(), [
        new SAT.Vector(-half, -half), new SAT.Vector(half, -half),
        new SAT.Vector(half, half), new SAT.Vector(-half, half),
    ])]);
    hull.pos.x = x;
    hull.pos.y = y;
    return hull;
}

function circle(x: number, y: number, r: number): Hull {
    const hull = new CompositeHull([new SAT.Circle(new SAT.Vector(0, 0), r)]);
    hull.pos.x = x;
    hull.pos.y = y;
    return hull;
}

const NORMAL = { vulnerableTo: new Set(['normal']) };
const HITS = { hitTypes: new Set(['normal']) };

describe('sweptHullTime', () => {
    it('finds when a box moving through another first touches it', () => {
        // a ends at y = -120 having moved 60 up (from -60); b's box spans
        // -91..-89, a's leading edge (its top, y - 1) meets b's bottom
        // (-89) when a is at -88: 28 of the 60 px, s = 28 / 60.
        const time = sweptHullTime(box(0, -120), box(0, -90), 0, -60);
        expect(time).toBeCloseTo(28 / 60, 12);
    });

    it('misses a box beside the path', () => {
        expect(sweptHullTime(box(0, -120), box(10, -90), 0, -60))
            .toBeUndefined();
    });

    it('misses a box behind the start or past the end', () => {
        expect(sweptHullTime(box(0, -120), box(0, -50), 0, -60))
            .toBeUndefined();
        expect(sweptHullTime(box(0, -120), box(0, -130), 0, -60))
            .toBeUndefined();
    });

    it('reports 0 for a pair already touching at the start', () => {
        expect(sweptHullTime(box(0, 0), box(0, 0), 0, 0)).toBe(0);
    });

    it('sweeps diagonally and against circles (inscribed, never larger)', () => {
        // A 45-degree pass straight through a circle's centre.
        expect(sweptHullTime(box(50, 50), circle(0, 0, 10), 100, 100))
            .toBeDefined();
        // Grazing just outside the circle: no hit (the 16-gon is inside it).
        expect(sweptHullTime(box(-50, 11.01), circle(0, 0, 10), -100, 0))
            .toBeUndefined();
        // Grazing inside even the inscribed 16-gon (r cos 11.25deg = 9.8).
        expect(sweptHullTime(box(-50, 10.7), circle(0, 0, 10), -100, 0))
            .toBeDefined();
    });
});

describe('findCollisions sweeping', () => {
    function run(hitboxes: HitboxCollider[], hurtboxes: HurtboxCollider[]) {
        return findCollisions(new RBush<RBushEntry>(), hitboxes, hurtboxes);
    }

    it('hits what a moving hurtbox passed through between ticks', () => {
        const pairs = run([[box(0, -90), 'ship', NORMAL]],
            [[box(0, -120), 'shot', HITS, { x: 0, y: -60 }]]);
        expect(pairs.length).toBe(1);
        expect(pairs[0].initiator).toBe('shot');
        expect(pairs[0].receiver).toBe('ship');
        // Put back where its leading edge met the ship's hull.
        expect(pairs[0].impact!.x).toBeCloseTo(0, 12);
        expect(pairs[0].impact!.y).toBeCloseTo(-88, 12);
    });

    it('does not sweep a hurtbox without a displacement', () => {
        expect(run([[box(0, -90), 'ship', NORMAL]],
            [[box(0, -120), 'beam', HITS]])).toEqual([]);
    });

    it('orders a sweeping hurtbox\'s pairs first along its path', () => {
        // 'zz-near' is crossed first though 'aa-far' sorts first by uuid.
        const pairs = run([
            [box(0, -100), 'aa-far', NORMAL],
            [box(0, -80), 'zz-near', NORMAL],
        ], [[box(0, -120), 'shot', HITS, { x: 0, y: -60 }]]);
        expect(pairs.map(p => p.receiver)).toEqual(['zz-near', 'aa-far']);
    });

    it('orders an end-position hit by its sweep time too', () => {
        // The shot ends overlapping 'aa-end' but crossed 'zz-mid' first.
        const pairs = run([
            [box(0, -120), 'aa-end', NORMAL],
            [box(0, -90), 'zz-mid', NORMAL],
        ], [[box(0, -120), 'shot', HITS, { x: 0, y: -60 }]]);
        expect(pairs.map(p => p.receiver)).toEqual(['zz-mid', 'aa-end']);
        // The end-position hit carries no impact: the shot is there.
        expect(pairs[1].impact).toBeUndefined();
    });

    it('sweeps in the target\'s frame (relative motion)', () => {
        // Head on: the shot moved 30 up to -60, the missile 90 down to
        // +40. Neither ended inside the other's path from where the other
        // ENDED, but they passed through each other.
        const missileEnd = box(0, 40);
        const shotEnd = box(0, -60);
        expect(sweptHullTime(shotEnd, missileEnd, 0, -30)).toBeUndefined();
        const pairs = run([[missileEnd, 'missile', NORMAL, { x: 0, y: 90 }]],
            [[shotEnd, 'pd', HITS, { x: 0, y: -30 }]]);
        expect(pairs.map(p => [p.initiator, p.receiver]))
            .toEqual([['pd', 'missile']]);
        // A target moving the SAME way as the shot is not overtaken.
        expect(run([[box(0, -90), 'pacer', NORMAL, { x: 0, y: -60 }]],
            [[box(0, -120), 'shot', HITS, { x: 0, y: -60 }]])).toEqual([]);
    });

    it('puts the earlier touch first across initiators', () => {
        // 'a-missile' reached its ship late in the tick; 'z-pd' met the
        // missile early. Time first, so the round's event comes first
        // though 'a-missile' sorts first by uuid.
        const missile = box(0, 40);
        const pairs = run([
            [missile, 'a-missile', NORMAL, { x: 0, y: 90 }],
            [box(0, 30), 'ship', NORMAL],
        ], [
            [missile, 'a-missile', HITS, { x: 0, y: 90 }],
            [box(0, -60), 'z-pd', HITS, { x: 0, y: -30 }],
        ]);
        expect(pairs.map(p => [p.initiator, p.receiver])).toEqual([
            ['z-pd', 'a-missile'], ['a-missile', 'ship']]);
    });

    it('lets a ship fly through a stationary shot', () => {
        expect(run([[box(40, 0), 'ship', NORMAL, { x: 80, y: 0 }]],
            [[box(0, 0, 0.5), 'mine', HITS, { x: 0, y: 0 }]])
            .map(p => p.receiver)).toEqual(['ship']);
    });

    it('still respects hit types', () => {
        expect(run([[box(0, -90), 'ship', NORMAL]],
            [[box(0, -120), 'pd', { hitTypes: new Set(['pointDefense']) },
                { x: 0, y: -60 }]])).toEqual([]);
    });
});

describe('swept projectile collisions in a world', () => {
    async function setup() {
        const gameData = new MockGameData();
        const world = await makeSystem('test:system', gameData, undefined,
            { npcs: false });
        // Fires queued shots INSIDE the step, where WeaponsSystem fires:
        // after it, before MovementSystem.
        const queued: (() => void)[] = [];
        world.addSystem(new System({
            name: 'TestFireInStep',
            args: [SingletonComponent] as const,
            step() {
                for (const fire of queued.splice(0)) {
                    fire();
                }
            },
            after: [WeaponsSystem],
            before: [MovementSystem],
        }));
        const hits: { other: string, position: Position }[] = [];
        world.addSystem(new System({
            name: 'TestRecordHits',
            events: [ProjectileCollisionEvent],
            args: [ProjectileCollisionEvent] as const,
            step({ otherUuid, position }) {
                hits.push({ other: otherUuid, position });
            },
        }));
        return { gameData, world, queued, hits };
    }

    async function addShip(world: World, uuid: string, x: number, y: number,
        velocity = new Vector(0, 0), speed = 300) {
        const ship = makeShip({
            ...getDefaultShipData(), id: `test:${uuid}`,
            physics: { ...getDefaultShipData().physics, speed },
        });
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(x, y),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity,
        });
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        return ship;
    }

    function gun(world: World, speed: number,
        over: Partial<ProjectileWeaponData> = {}) {
        const data: ProjectileWeaponData = {
            ...getDefaultProjectileWeaponData(),
            id: `test:gun${speed}`,
            shotDuration: 2000,
            // The body only: no proximity fuse, no blast.
            proxRadius: 0,
            blastRadius: 0,
            damage: {
                ...getDefaultProjectileWeaponData().damage,
                shield: 30, armor: 30,
            },
            ...over,
            physics: {
                ...getDefaultProjectileWeaponData().physics, speed,
                ...over.physics,
            },
        };
        const construct = world.resources.get(WeaponConstructors)!
            .get('ProjectileWeaponData')!;
        return new construct(data, world.resources.get(RunQuery)!);
    }

    function shieldLost(ship: Entity) {
        const shield = ship.components.get(ShieldComponent)!;
        return shield.max - shield.current;
    }

    it('a 3600 px/s shot hits a 2 px ship it would have skipped over', async () => {
        const { world, hits } = await setup();
        world.step();
        // End-of-tick samples at -60 and -120: the ship at -90 is between.
        const ship = await addShip(world, 'target', 0, -90);
        world.step();
        // Angle 0 points along -y.
        gun(world, 3600).fire(new Position(0, 0), new Angle(0), 'shooter',
            undefined, 'shooter');
        for (let i = 0; i < 10; i++) {
            world.step();
        }
        expect(shieldLost(ship)).toBeGreaterThan(25);
        expect(hits.map(h => h.other)).toEqual(['target']);
        // It detonated where it touched the hull, not a tick past it.
        expect(hits[0].position.y).toBeCloseTo(-88, 9);
    });

    it('a shot passing beside the ship does not hit it', async () => {
        const { world, hits } = await setup();
        world.step();
        const ship = await addShip(world, 'target', 10, -90);
        world.step();
        gun(world, 3600).fire(new Position(0, 0), new Angle(0), 'shooter',
            undefined, 'shooter');
        for (let i = 0; i < 10; i++) {
            world.step();
        }
        expect(shieldLost(ship)).toBe(0);
        expect(hits).toEqual([]);
    });

    it('hits the first of two ships along its path', async () => {
        const { world, hits } = await setup();
        world.step();
        // Both crossed on the second tick (-60 to -120); uuid order
        // would pick 'aa-far'.
        const far = await addShip(world, 'aa-far', 0, -100);
        const near = await addShip(world, 'zz-near', 0, -80);
        world.step();
        gun(world, 3600).fire(new Position(0, 0), new Angle(0), 'shooter',
            undefined, 'shooter');
        for (let i = 0; i < 10; i++) {
            world.step();
        }
        expect(shieldLost(near)).toBeGreaterThan(25);
        expect(shieldLost(far)).toBe(0);
        expect(hits.map(h => h.other)).toEqual(['zz-near']);
    });

    it('point defense meets a fast missile head on', async () => {
        const { world, hits } = await setup();
        world.step();
        await addShip(world, 'pdship', 0, 0);
        world.step();
        const missileGun = gun(world, 5400, {
            id: 'test:missile',
            vulnerableTo: ['pointDefense'],
            physics: {
                ...getDefaultProjectileWeaponData().physics, speed: 5400,
                armor: 1, shield: 0,
            },
        });
        const pdGun = gun(world, 1800, {
            id: 'test:pd', guidance: 'pointDefense', vulnerableTo: [],
            damage: {
                ...getDefaultProjectileWeaponData().damage,
                shield: 10, armor: 10,
            },
        });
        // The missile from 140 px out (angle pi: along +y), at the PD
        // ship; the PD round from 0 px toward it. Tick 1: PD at -30,
        // missile at -50 (20 apart); tick 2: PD at -60, missile at +40:
        // they passed through each other, the missile 90 px a tick, the
        // round 30, so neither ended in the other's path.
        const missile = missileGun.fire(new Position(0, -140),
            new Angle(Math.PI), 'enemy', 'pdship', 'enemy')!;
        const pd = pdGun.fire(new Position(0, -0.5), new Angle(0), 'pdship',
            'pdship', 'pdship')!;
        const missileUuid = [...world.entities.entries()]
            .find(([, e]) => e === missile)![0];
        world.step();
        expect(world.entities.has(missileUuid)).toBe(true);
        world.step();
        // The round struck the missile (1 armor) and both are gone.
        expect(world.entities.has(missileUuid)).toBe(false);
        expect([...world.entities.values()].includes(pd)).toBe(false);
        expect(hits.map(h => h.other)).toContain(missileUuid);
    });

    it('a shot fired in the step sweeps from its spawn point, not behind it',
        async () => {
            const { world, queued, hits } = await setup();
            world.step();
            // One just behind the muzzle (a sweep reaching back past the
            // spawn point would hit it), one inside the first tick's
            // 60 px of flight (hit on the spawn tick).
            const behind = await addShip(world, 'behind', 0, 3);
            const ahead = await addShip(world, 'ahead', 0, -30);
            world.step();
            queued.push(() => gun(world, 3600).fire(new Position(0, 0),
                new Angle(0), 'shooter', undefined, 'shooter'));
            world.step();
            expect(shieldLost(ahead)).toBeGreaterThan(25);
            expect(shieldLost(behind)).toBe(0);
            expect(hits.map(h => h.other)).toEqual(['ahead']);
        });

    it('never sweeps a shot across its own teleport', async () => {
        const { world, hits } = await setup();
        world.step();
        const ship = await addShip(world, 'target', 0, -200);
        world.step();
        const shot = gun(world, 600).fire(new Position(0, 0), new Angle(0),
            'shooter', undefined, 'shooter')!;
        world.step();
        // Jump it from -10 to -300, clean past the ship at -200.
        teleport(shot.components.get(MovementStateComponent)!,
            new Position(0, -300));
        for (let i = 0; i < 5; i++) {
            world.step();
        }
        expect(shieldLost(ship)).toBe(0);
        expect(hits).toEqual([]);
    });

    it('never sweeps a target across its teleport, but does along its flight',
        async () => {
            const { world, hits } = await setup();
            world.step();
            // A slow shot (1 px a tick) sitting at y = -50.
            const jumper = await addShip(world, 'jumper', -100, -50);
            world.step();
            gun(world, 60).fire(new Position(0, -48), new Angle(0),
                'shooter', undefined, 'shooter');
            world.step();
            // The ship jumps from x = -100 to +100, across the shot.
            teleport(jumper.components.get(MovementStateComponent)!,
                new Position(100, -50), new Vector(0, 0));
            for (let i = 0; i < 3; i++) {
                world.step();
            }
            expect(shieldLost(jumper)).toBe(0);
            expect(hits).toEqual([]);

            // Control: a fast ship FLYING through the same kind of shot
            // in one tick is hit (relative motion). Its 2400 px/s carries
            // it 40 px a tick, from x = -20 to +20 across the shot at 0.
            const flier = await addShip(world, 'flier', -60, 50,
                new Vector(2400, 0), 2400);
            world.step();
            gun(world, 60).fire(new Position(0, 52), new Angle(0),
                'shooter', undefined, 'shooter');
            const before = flier.components.get(MovementStateComponent)!
                .position.x;
            for (let i = 0; i < 3; i++) {
                world.step();
            }
            // It really did skip over the shot between end samples.
            expect(before).toBeCloseTo(-20, 0);
            expect(shieldLost(flier)).toBeGreaterThan(25);
            expect(hits.map(h => h.other)).toEqual(['flier']);
        });
});
