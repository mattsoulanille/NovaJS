import 'jasmine';
import { BOUNDARY, Position } from 'nova_ecs/datatypes/position';
import SAT from 'sat';
import { CollisionHitter, CollisionVulnerability } from './collision_interaction.js';
import { CollisionPair, CompositeHull, Displacement, findCollisions,
    HitboxCollider, Hull, HurtboxCollider, sweptHullTime }
    from './collisions_plugin.js';
import { EarlyRefusals, EarlyShot, EarlyVictim } from './early_refusal.js';

/**
 * CollisionSystem's search (grid, boxes, beam axes, bounding circles, early
 * refusals) must report exactly the collisions the exact tests alone would, in
 * the same order: the order decides damage, random draws and ids. These specs
 * compare it with every hurtbox tested against every hitbox, on random seeded
 * scenes of what a fight holds.
 */

/** A fixed LCG, so every run draws the same scenes. */
function lcg(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

const NONE: Displacement = { x: 0, y: 0 };

/** The search without a broad phase: the exact tests on every pair. */
function referenceCollisions(hitboxes: readonly HitboxCollider[],
    hurtboxes: readonly HurtboxCollider[],
    refused: (initiator: string, receiver: string) => boolean = () => false) {
    const chosen = new Map<string, CollisionPair & { time: number }>();
    for (const [hurt, initiator, hitter, sweep] of hurtboxes) {
        for (const [hit, receiver, vulnerability, moved = NONE] of hitboxes) {
            if (initiator === receiver || refused(initiator, receiver)
                || ![...hitter.hitTypes].some(
                    type => vulnerability.vulnerableTo.has(type))) {
                continue;
            }
            const dx = sweep ? sweep.x - moved.x : 0;
            const dy = sweep ? sweep.y - moved.y : 0;
            let found: CollisionPair & { time: number };
            if (hurt.collides(hit)) {
                found = { initiator, receiver, time: sweep
                    ? sweptHullTime(hurt, hit, dx, dy) ?? 1 : 1 };
            } else {
                const time = sweep && (dx !== 0 || dy !== 0)
                    ? sweptHullTime(hurt, hit, dx, dy) : undefined;
                if (time === undefined) {
                    continue;
                }
                found = { initiator, receiver, time, impact: {
                    x: hurt.pos.x - (1 - time) * dx,
                    y: hurt.pos.y - (1 - time) * dy,
                } };
            }
            const key = [initiator, receiver].sort().join();
            const existing = chosen.get(key);
            if (!existing || initiator < existing.initiator) {
                chosen.set(key, found);
            }
        }
    }
    const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    return [...chosen.values()].sort((p, q) => p.time - q.time
        || order(p.initiator, q.initiator) || order(p.receiver, q.receiver))
        .map(({ initiator, receiver, impact }): CollisionPair =>
            impact ? { initiator, receiver, impact } : { initiator, receiver });
}

function polygon(points: [number, number][]) {
    return new SAT.Polygon(new SAT.Vector(),
        points.map(([x, y]) => new SAT.Vector(x, y)));
}

function circle(r: number) {
    return new SAT.Circle(new SAT.Vector(0, 0), r);
}

/** A ship: one to four convex pieces, now and then a circle among them. */
function shipShapes(random: () => number) {
    const pieces = 1 + Math.floor(random() * 4);
    return Array.from({ length: pieces }, (_, i) => {
        const y = (i - (pieces - 1) / 2) * 25;
        const w = 8 + random() * 35;
        return random() < 0.15 ? circle(w / 2) : polygon([
            [-w, y - 14], [w, y - 14], [w * random(), y + 14], [-w, y + 9]]);
    });
}

const HURT_SHAPES = {
    bolt: () => [polygon([[-2, -5], [2, -5], [2, 5], [-2, 5]])],
    fuse: (random: () => number) => [circle(10 + random() * 60)],
    blast: (random: () => number) => [circle(50 + random() * 250)],
    explosion: (random: () => number) => {
        const r = 30 + random() * 80;
        return [polygon([[-r, -r], [r, -r], [r, r], [-r, r]])];
    },
    beam: (random: () => number) => {
        const w = 0.5 + random() * 6;
        const length = 60 + random() * 1400;
        // As beam_plugin builds it: from the muzzle outward.
        return [polygon([[-w, 0], [-w, -length], [w, -length], [w, 0]])];
    },
};
type HurtKind = keyof typeof HURT_SHAPES;
const HURT_KINDS = Object.keys(HURT_SHAPES) as HurtKind[];

interface Scene {
    hitboxes: HitboxCollider[];
    hurtboxes: HurtboxCollider[];
    kinds: Map<string, HurtKind>;
}

function makeScene(random: () => number, center: readonly [number, number],
    spread: number): Scene {
    const place = <H extends Hull>(hull: H): H => {
        // Wrapped like every position: a scene at the edge has its colliders
        // on both sides of the system.
        const at = new Position(center[0] + (random() - 0.5) * spread,
            center[1] + (random() - 0.5) * spread);
        hull.angle = random() < 0.2 ? Math.floor(random() * 4) * Math.PI / 2
            : random() * 2 * Math.PI - Math.PI;
        hull.pos.x = at.x;
        hull.pos.y = at.y;
        return hull;
    };
    const motion = (speed: number): Displacement =>
        random() < 0.15 ? { x: 0, y: 0 } : {
            x: (random() - 0.5) * 2 * speed, y: (random() - 0.5) * 2 * speed };
    const uuid = (i: number) => `${Math.floor(random() * 1000)}-${i}`;
    const scene: Scene = { hitboxes: [], hurtboxes: [], kinds: new Map() };

    const vulnerable: CollisionVulnerability[] = [
        { vulnerableTo: new Set(['normal']) },
        { vulnerableTo: new Set(['normal', 'pointDefense']) },
        { vulnerableTo: new Set(['planetType', 'normal']) },
        { vulnerableTo: new Set(['made-up']) },
        { vulnerableTo: new Set() },
    ];
    for (let i = 0; i < 40; i++) {
        scene.hitboxes.push([place(new CompositeHull(shipShapes(random))),
            uuid(i), vulnerable[random() < 0.8 ? i % 2 : i % 5],
            random() < 0.8 ? motion(12) : undefined]);
    }
    const hitters: CollisionHitter[] = [
        { hitTypes: new Set(['normal']) },
        { hitTypes: new Set(['pointDefense']) },
        { hitTypes: new Set(['normal', 'planetType']) },
        { hitTypes: new Set(['made-up', 'debris']) },
    ];
    for (let i = 40; i < 120; i++) {
        const kind = HURT_KINDS[i % HURT_KINDS.length];
        const id = uuid(i);
        const hull = place(new CompositeHull(HURT_SHAPES[kind](random)));
        const swept = kind === 'bolt' || kind === 'fuse';
        const speed = [10, 60, 400][Math.floor(random() * 3)];
        scene.hurtboxes.push([hull, id,
            hitters[random() < 0.7 ? 0 : i % hitters.length],
            swept ? motion(speed) : undefined]);
        scene.kinds.set(id, kind);
        if (kind === 'fuse') {
            // A missile: point defense can hit its body.
            const body = new CompositeHull([circle(4)]);
            body.pos.x = hull.pos.x;
            body.pos.y = hull.pos.y;
            scene.hitboxes.push([body, id,
                { vulnerableTo: new Set(['pointDefense']) }, motion(speed)]);
        }
    }
    return scene;
}

const CENTERS: [string, readonly [number, number]][] = [
    ['mid-system', [120, -340]],
    ['at the system\'s side', [BOUNDARY, 500]],
    ['in the system\'s corner', [-BOUNDARY, BOUNDARY]],
];

describe('the collision search', () => {
    for (const [where, center] of CENTERS) {
        it(`finds what testing every pair finds, in its order (${where})`, () => {
            const random = lcg(97 + where.length);
            const found = new Map<string, number>();
            const count = (what: string) =>
                found.set(what, (found.get(what) ?? 0) + 1);
            for (let n = 0; n < 60; n++) {
                const { hitboxes, hurtboxes, kinds } =
                    makeScene(random, center, [300, 1200, 4000][n % 3]);
                const expected = referenceCollisions(hitboxes, hurtboxes);
                expect(findCollisions(hitboxes, hurtboxes))
                    .withContext(`scene ${n}`).toEqual(expected);
                for (const { initiator, impact } of expected) {
                    count(kinds.get(initiator)!);
                    if (impact) {
                        count('sweep only');
                    }
                }
            }
            // The scenes held hits of every kind.
            for (const kind of [...HURT_KINDS, 'sweep only']) {
                expect(found.get(kind) ?? 0).withContext(kind)
                    .toBeGreaterThan(40);
            }
        });
    }

    it('drops exactly the pairs refused early', () => {
        const random = lcg(515);
        let dropped = 0;
        for (let n = 0; n < 60; n++) {
            const { hitboxes, hurtboxes, kinds } =
                makeScene(random, CENTERS[n % 3][1], 900);
            const refused = (shot: string, victim: string) =>
                kinds.get(shot) !== 'blast'
                && (shot.length * 7 + shot.charCodeAt(0)
                    + victim.charCodeAt(0)) % 3 !== 0;
            const refusals: EarlyRefusals = {
                // Blasts are no shots; missiles' bodies are left alone.
                shot: (uuid, now) => {
                    expect(now).toBe(1234);
                    return kinds.get(uuid) === 'blast' ? undefined
                        : { target: uuid } as EarlyShot;
                },
                victim: uuid => kinds.has(uuid) ? undefined
                    : { uuid } as EarlyVictim,
                refuses: (shot, victim) => refused(shot.target!, victim.uuid),
            };
            const expected = referenceCollisions(hitboxes, hurtboxes,
                (shot, victim) => !kinds.has(victim) && refused(shot, victim));
            expect(findCollisions(hitboxes, hurtboxes, refusals, 1234))
                .withContext(`scene ${n}`).toEqual(expected);
            dropped += referenceCollisions(hitboxes, hurtboxes).length
                - expected.length;
        }
        expect(dropped).toBeGreaterThan(500);
    });

    it('judges a beam by its length and its width alike', () => {
        // Hulls all round a slanted beam, close enough that its own sides,
        // not its box, decide.
        const random = lcg(31);
        let hits = 0;
        let near = 0;
        for (let n = 0; n < 3000; n++) {
            const beam = new CompositeHull(HURT_SHAPES.beam(random));
            beam.angle = random() * 2 * Math.PI;
            beam.pos.x = random() * 100;
            beam.pos.y = random() * 100;
            const box = beam.bbox;
            const ship = new CompositeHull(shipShapes(random));
            ship.angle = random() * 2 * Math.PI;
            ship.pos.x = box.minX + random() * (box.maxX - box.minX);
            ship.pos.y = box.minY + random() * (box.maxY - box.minY);
            const hitboxes: HitboxCollider[] =
                [[ship, 'ship', { vulnerableTo: new Set(['normal']) }]];
            const hurtboxes: HurtboxCollider[] =
                [[beam, 'beam', { hitTypes: new Set(['normal']) }]];
            const expected = referenceCollisions(hitboxes, hurtboxes);
            expect(findCollisions(hitboxes, hurtboxes)).toEqual(expected);
            expected.length ? hits++ : near++;
        }
        expect(hits).toBeGreaterThan(300);
        expect(near).toBeGreaterThan(300);
    });
});
