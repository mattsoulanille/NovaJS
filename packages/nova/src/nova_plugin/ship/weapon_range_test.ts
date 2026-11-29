import 'jasmine';
import {
    getDefaultBayWeaponData, getDefaultBeamWeaponData,
    getDefaultProjectileWeaponData, WeaponData,
} from 'novadatainterface/weapon_data';
import {
    longestReachOfStates, shortestSuicideReach, shortestSuicideReachOfStates,
    suicideWeaponInReach, suicideWeaponInReachState, weaponEffectiveReach,
    weaponReach,
} from './weapon_range.js';

function projectile(over: Partial<ReturnType<
    typeof getDefaultProjectileWeaponData>> = {}): WeaponData {
    const base = getDefaultProjectileWeaponData();
    return { ...base, ...over };
}

describe('weaponReach', () => {
    it('is flight distance plus the proximity fuse for a projectile', () => {
        // 45px/s for 100ms = 4.5px of flight, behind a 120px fuse: the
        // Intelligent EMP Torpedo's warhead.
        expect(weaponReach(projectile({
            shotDuration: 100, proxRadius: 120,
            physics: { ...getDefaultProjectileWeaponData().physics, speed: 45 },
        }))).toBeCloseTo(124.5, 6);
    });

    it('ignores blastRadius, which extends damage and not reach', () => {
        const near = projectile({
            shotDuration: 100, proxRadius: 120, blastRadius: 1000,
            physics: { ...getDefaultProjectileWeaponData().physics, speed: 45 },
        });
        expect(weaponReach(near)).toBeCloseTo(124.5, 6);
    });

    it('is the drawn length for a beam', () => {
        const beam = getDefaultBeamWeaponData();
        beam.beamAnimation = { ...beam.beamAnimation, length: 320 };
        expect(weaponReach(beam)).toBe(320);
    });

    it('is unbounded for a bay, which launches rather than throws', () => {
        expect(weaponReach(getDefaultBayWeaponData())).toBe(Infinity);
    });
});

describe('suicideWeaponInReach', () => {
    const suicide = projectile({
        destroyShipWhenFiring: true, shotDuration: 100, proxRadius: 120,
        physics: { ...getDefaultProjectileWeaponData().physics, speed: 45 },
    });

    it('holds a suicide weapon until the shot can connect', () => {
        expect(suicideWeaponInReach(suicide, 200 * 200)).toBeFalse();
        expect(suicideWeaponInReach(suicide, 100 * 100)).toBeTrue();
    });

    it('never restricts an ordinary weapon', () => {
        const ordinary = { ...suicide, destroyShipWhenFiring: false };
        expect(suicideWeaponInReach(ordinary, 1e9)).toBeTrue();
    });
});

describe('shortestSuicideReach', () => {
    const weapons = new Map<string, WeaponData>([
        ['short', projectile({
            id: 'short', destroyShipWhenFiring: true,
            shotDuration: 100, proxRadius: 120,
            physics: { ...getDefaultProjectileWeaponData().physics, speed: 45 },
        })],
        ['long', projectile({
            id: 'long', destroyShipWhenFiring: true,
            shotDuration: 1000, proxRadius: 0,
            physics: { ...getDefaultProjectileWeaponData().physics, speed: 500 },
        })],
        ['gun', projectile({ id: 'gun' })],
    ]);
    const get = (id: string) => weapons.get(id);

    it('picks the shortest, so every suicide weapon aboard is usable', () => {
        expect(shortestSuicideReach(['gun', 'long', 'short'], get))
            .toBeCloseTo(124.5, 6);
    });

    it('is undefined for a ship carrying no suicide weapon', () => {
        expect(shortestSuicideReach(['gun'], get)).toBeUndefined();
    });

    it('skips ids whose data is not cached yet', () => {
        expect(shortestSuicideReach(['not-loaded'], get)).toBeUndefined();
    });
});

describe('synced-state forms (never getCached at decision time)', () => {
    it('shortestSuicideReachOfStates picks the shortest suicideReach aboard', () => {
        expect(shortestSuicideReachOfStates([
            ['a', { suicideReach: 300 }],
            ['b', {}],
            ['c', { suicideReach: 124.5 }],
        ])).toBe(124.5);
    });

    it('shortestSuicideReachOfStates is undefined with no suicide weapon', () => {
        expect(shortestSuicideReachOfStates([['a', {}], ['b', {}]]))
            .toBeUndefined();
        expect(shortestSuicideReachOfStates([])).toBeUndefined();
    });

    it('shortestSuicideReachOfStates is order-independent', () => {
        const forward = shortestSuicideReachOfStates(
            [['a', { suicideReach: 5 }], ['b', { suicideReach: 2 }]]);
        const backward = shortestSuicideReachOfStates(
            [['b', { suicideReach: 2 }], ['a', { suicideReach: 5 }]]);
        expect(forward).toBe(2);
        expect(backward).toBe(2);
    });

    it('suicideWeaponInReachState holds a suicide weapon until in reach', () => {
        const state = { suicideReach: 100 };
        expect(suicideWeaponInReachState(state, 101 * 101)).toBeFalse();
        expect(suicideWeaponInReachState(state, 100 * 100)).toBeTrue();
        expect(suicideWeaponInReachState(state, 0)).toBeTrue();
    });

    it('suicideWeaponInReachState never restricts an ordinary weapon', () => {
        expect(suicideWeaponInReachState({}, Infinity)).toBeTrue();
    });
});

describe('longestReachOfStates (a brave trader\'s "out of range")', () => {
    it('picks the longest reach aboard, in any order', () => {
        expect(longestReachOfStates([
            ['a', { count: 1, reach: 300 }],
            ['b', { count: 2, reach: 900 }],
            ['c', { count: 1, reach: 450 }],
        ])).toBe(900);
        expect(longestReachOfStates([
            ['c', { count: 1, reach: 450 }],
            ['b', { count: 2, reach: 900 }],
        ])).toBe(900);
    });

    it('skips bays (no reach) and weapons no longer aboard', () => {
        expect(longestReachOfStates([
            ['bay', { count: 1 }],
            ['gone', { count: 0, reach: 5000 }],
            ['gun', { count: 1, reach: 600 }],
        ])).toBe(600);
    });

    it('is undefined for an unarmed or bay-only ship', () => {
        expect(longestReachOfStates([])).toBeUndefined();
        expect(longestReachOfStates([['bay', { count: 4 }]]))
            .toBeUndefined();
    });
});

describe('weaponEffectiveReach (submunitions counted)', () => {
    const physics = getDefaultProjectileWeaponData().physics;
    const sub = (id: string, subIfExpire = true, count = 1) =>
        ({ id, count, theta: 0, limit: -1, fireAtNearest: true, subIfExpire });
    // The stock Krypt Pod's Nanites (wëap 163: 375 px/s for 0.5 s, subs
    // into wëap 229 on expiry) and its guided nanite (300 px/s, 7.5 s).
    const nanite = projectile({ id: 'nanite', shotDuration: 7500,
        proxRadius: 0, physics: { ...physics, speed: 300 } });
    const nanites = projectile({ id: 'nanites', shotDuration: 500,
        proxRadius: 0, physics: { ...physics, speed: 375 },
        submunitions: [sub('nanite')] });
    const lookup = (...ws: WeaponData[]) => (id: string) =>
        ws.find(w => w.id === id);

    it('adds the farthest submunition chain to the parent\'s flight', () => {
        expect(weaponReach(nanites)).toBeCloseTo(187.5, 6);
        expect(weaponEffectiveReach(nanites, lookup(nanite)))
            .toBeCloseTo(187.5 + 2250, 6);
    });

    it('is the plain reach without submunitions, or when they do not fire '
        + 'on expiry (Flags2 0x0020) or the count is 0', () => {
        expect(weaponEffectiveReach(nanite, lookup())).toBeCloseTo(2250, 6);
        for (const s of [sub('nanite', false), sub('nanite', true, 0)]) {
            expect(weaponEffectiveReach({ ...nanites, submunitions: [s] } as
                WeaponData, lookup(nanite))).toBeCloseTo(187.5, 6);
        }
    });

    it('never shrinks below the parent\'s own reach (a short sub behind a '
        + 'long fuse)', () => {
        const fused = projectile({ id: 'fused', shotDuration: 100,
            proxRadius: 500, physics: { ...physics, speed: 100 },
            submunitions: [sub('tiny')] });
        const tiny = projectile({ id: 'tiny', shotDuration: 100,
            proxRadius: 0, physics: { ...physics, speed: 100 } });
        expect(weaponEffectiveReach(fused, lookup(tiny)))
            .toBeCloseTo(510, 6);
    });

    it('stops at a cycle or a recursive sub, and after the depth cap', () => {
        const a = projectile({ id: 'a', shotDuration: 1000, proxRadius: 0,
            physics: { ...physics, speed: 100 }, submunitions: [sub('b')] });
        const b = projectile({ id: 'b', shotDuration: 1000, proxRadius: 0,
            physics: { ...physics, speed: 100 }, submunitions: [sub('a')] });
        expect(weaponEffectiveReach(a, lookup(a, b))).toBeCloseTo(200, 6);
        const self = projectile({ id: 'self', shotDuration: 1000,
            proxRadius: 0, physics: { ...physics, speed: 100 },
            submunitions: [sub('self')] });
        expect(weaponEffectiveReach(self, lookup(self))).toBeCloseTo(100, 6);
        // A chain of six distinct generations counts the first five.
        const chain = [0, 1, 2, 3, 4, 5].map(i => projectile({ id: `g${i}`,
            shotDuration: 1000, proxRadius: 0,
            physics: { ...physics, speed: 100 },
            submunitions: i < 5 ? [sub(`g${i + 1}`)] : [] }));
        expect(weaponEffectiveReach(chain[0], lookup(...chain)))
            .toBeCloseTo(500, 6);
    });

    it('is undefined while a sub\'s data is not staged, so a synced reach '
        + 'waits rather than settling short', () => {
        expect(weaponEffectiveReach(nanites, lookup())).toBeUndefined();
    });
});
