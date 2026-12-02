import 'jasmine';
import { getDefaultAnimation, getDefaultAnimationImage } from 'novadatainterface/animation';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultSpriteSheetData } from 'novadatainterface/sprite_sheet_data';
import {
    getDefaultProjectileWeaponData, ProjectileWeaponData, SubmunitionType,
} from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import {
    ProjectileComponent, ROCKET_APPROACH_RATE_PER_S, rocketFlightDistance,
    rocketSpeedAfter, rocketVelocityStep,
} from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { weaponEffectiveReach, weaponReach } from '../ship/index.js';
import { loadWeaponsGameData } from '../spawn/index.js';
import { WeaponEntries } from './fire_weapon_plugin.js';

/**
 * Freeflight rockets and submunition launch velocity, against the original
 * (docs/reference_experiments.md, "FFP Turret reach (ffpturret)"): a rocket
 * relaxes toward its Speed along its heading at ROCKET_APPROACH_RATE_PER_S
 * from whatever it was launched with, and a ROCKET sub is launched with its
 * parent shot's velocity; any other sub with its own Speed only. The rig is
 * ForceField Weapons' FFP Turret: a one-frame 450 px/s bolt subbing into a
 * Speed-0 rocket mine (40 px fuse, 500-frame life), and the probes the
 * reference flew beside it.
 */

const SHOT_SPRITE = 'test:shot';
const K = ROCKET_APPROACH_RATE_PER_S;

function weapon(id: string, overrides: Partial<ProjectileWeaponData> & { speed?: number }
    = {}): ProjectileWeaponData {
    const base = getDefaultProjectileWeaponData();
    const { speed, ...rest } = overrides;
    return {
        ...base,
        id,
        reload: 1000,
        shotDuration: 1000,
        guidance: 'unguided',
        exitType: 'center',
        proxRadius: 0,
        vulnerableTo: [],
        damage: { ...base.damage, shield: 0, armor: 0 },
        animation: {
            ...getDefaultAnimation(),
            images: { baseImage: { ...getDefaultAnimationImage(), id: SHOT_SPRITE } },
        },
        ...rest,
        physics: { ...base.physics, speed: speed ?? 0 },
    };
}

function sub(id: string): SubmunitionType {
    return { id, count: 1, theta: 0, limit: -1, fireAtNearest: false, subIfExpire: true };
}

/** FF wëap 363 / 360: the turret bolt and its Speed-0 rocket mine. */
const FFP_TURRET = weapon('test:ffp-turret', {
    guidance: 'turret', speed: 450, shotDuration: 1000 / 30, proxRadius: 40,
    submunitions: [sub('test:ffp-mine')],
});
const FFP_MINE = weapon('test:ffp-mine', {
    guidance: 'rocket', speed: 0, shotDuration: 500 * 1000 / 30, proxRadius: 40,
});
/** The reference's probes: a 90 px/s bolt into an unguided Speed-0 sub, a
 * 180 px/s bolt into an unguided 60 px/s sub, and a 270 px/s bolt into a
 * 90 px/s rocket. */
const PROBE_B = weapon('test:probe-b', {
    speed: 90, shotDuration: 200, submunitions: [sub('test:probe-b-sub')],
});
const PROBE_B_SUB = weapon('test:probe-b-sub', { speed: 0, shotDuration: 2000 });
const PROBE_A = weapon('test:probe-a', {
    speed: 180, shotDuration: 200, submunitions: [sub('test:probe-a-sub')],
});
const PROBE_A_SUB = weapon('test:probe-a-sub', { speed: 60, shotDuration: 2000 });
const ROCKET_PARENT = weapon('test:rocket-parent', {
    speed: 270, shotDuration: 200, submunitions: [sub('test:rocket-sub')],
});
const ROCKET_SUB = weapon('test:rocket-sub', {
    guidance: 'rocket', speed: 90, shotDuration: 3000,
});
const ROCKET_600 = weapon('test:rocket-600', {
    guidance: 'rocket', speed: 180, shotDuration: 3000,
});
const ALL = [FFP_TURRET, FFP_MINE, PROBE_B, PROBE_B_SUB, PROBE_A, PROBE_A_SUB,
    ROCKET_PARENT, ROCKET_SUB, ROCKET_600];

async function makeWorld() {
    const gameData = new MockGameData();
    for (const data of ALL) {
        gameData.data.Weapon.map.set(data.id, data);
    }
    gameData.data.SpriteSheet.map.set(SHOT_SPRITE, {
        ...getDefaultSpriteSheetData(), id: SHOT_SPRITE,
        hulls: [[[[-1, -1], [1, -1], [1, 1], [-1, 1]]]],
    });
    const world = await makeSystem('test:system', gameData);
    await loadWeaponsGameData(world, ALL.map(w => w.id));
    return world;
}

/** Fires `data` from the origin along Angle(0) (with the firer moving at
 * `sourceVelocity`), steps `seconds` of simulation time, and returns every
 * live shot of `id` with its position and velocity. */
function fireAndRun(world: World, data: ProjectileWeaponData, seconds: number,
    id: string, sourceVelocity?: Vector) {
    const entry = world.resources.get(WeaponEntries)!.getCached(data.id)!;
    const shot = entry.fire(new Position(0, 0), new Angle(0), 'shooter',
        undefined, 'shooter', sourceVelocity);
    expect(shot).toBeDefined();
    const time = () => world.resources.get(TimeResource)!.time;
    const start = time();
    let ticks = 0;
    while (time() - start < seconds * 1000 && ticks < 10000) {
        world.step();
        ticks++;
    }
    const found: { position: Position, velocity: Vector }[] = [];
    for (const [, entity] of world.entities) {
        if (entity.components.get(ProjectileComponent)?.id === id) {
            const movement = entity.components.get(MovementStateComponent)!;
            found.push({ position: movement.position, velocity: movement.velocity });
        }
    }
    return found;
}

describe('rocket thrust (core/rocket_thrust.ts)', () => {
    it('relaxes toward the Speed along the heading, exponentially', () => {
        const heading = new Angle(0);
        const forward = heading.getUnitVector();
        let v = forward.scale(450);
        for (let i = 0; i < 30; i++) {
            v = rocketVelocityStep(v, heading, 0, 1 / 30);
        }
        expect(v.length).toBeCloseTo(450 * Math.exp(-K), 6);
        let w = new Vector(0, 0);
        for (let i = 0; i < 300; i++) {
            w = rocketVelocityStep(w, heading, 180, 1 / 30);
        }
        expect(w.subtract(forward.scale(180)).length).toBeLessThan(0.01);
    });

    it('integrates to rocketFlightDistance', () => {
        // From rest to 180 px/s: the measured k 2.74 curve.
        expect(rocketFlightDistance(180, 1)).toBeCloseTo(180 - 180 / K * (1 - Math.exp(-K)), 9);
        // A Speed-0 rocket launched at 450 px/s comes to rest 450 / k on.
        expect(rocketFlightDistance(0, 100, 450)).toBeCloseTo(450 / K, 6);
        expect(rocketSpeedAfter(90, 0, 270)).toBe(270);
        expect(rocketSpeedAfter(90, 100, 270)).toBeCloseTo(90, 6);
    });

    it('uses the fitted rate (2.4-3.3 / s measured, 0.91 a 1/30 s step)', () => {
        expect(K).toBe(2.7);
        expect(450 / K).toBeGreaterThan(150);
        expect(450 / K).toBeLessThan(175);
    });
});

describe('submunition launch velocity', () => {
    let world: World;
    beforeEach(async () => {
        world = await makeWorld();
    });

    it('throws the FFP Turret\'s Speed-0 rocket mine about 167 px on, then it rests', () => {
        const [mine] = fireAndRun(world, FFP_TURRET, 5, FFP_MINE.id);
        expect(mine).toBeDefined();
        const distance = Math.hypot(mine.position.x, mine.position.y);
        // The bolt's one frame (15 px on the original; NovaJS's lifespan
        // check lets a 33 ms shot fly to the step after it, up to 30 px),
        // then 450 / k of coasting (measured: 168-176 px from the ship's
        // centre, 150-160 of it after the spawn).
        expect(distance).toBeGreaterThan(15 + 0.95 * 450 / K);
        expect(distance).toBeLessThan(30 + 450 / K);
        expect(mine.velocity.length).toBeLessThan(1);
    });

    it('launches a rocket sub with the parent\'s velocity, toward its own Speed', () => {
        // 0.1 s after the 0.2 s parent ends, the sub is still well above
        // its 90 px/s, slowing from the parent's 270.
        const [early] = fireAndRun(world, ROCKET_PARENT, 0.3, ROCKET_SUB.id);
        expect(early).toBeDefined();
        expect(early.velocity.length).toBeGreaterThan(200);
        expect(early.velocity.length).toBeLessThan(270);
    });

    it('carries the firing ship\'s velocity into a rocket sub (through the bolt)', () => {
        const forward = new Angle(0).getUnitVector();
        const side = new Vector(-forward.y, forward.x);
        const [mine] = fireAndRun(world, FFP_TURRET, 5, FFP_MINE.id, side.scale(87));
        // Bolt: heading 450 + ship 87 sideways, then the mine coasts that
        // velocity off: it rests about 450 / k ahead and 87 / k to the side
        // of where the bolt died.
        const along = mine.position.x * forward.x + mine.position.y * forward.y;
        const across = Math.abs(mine.position.x * side.x + mine.position.y * side.y);
        expect(along).toBeGreaterThan(15 + 0.95 * 450 / K);
        expect(across).toBeGreaterThan(0.9 * 87 / K);
    });

    it('gives an unguided sub its own Speed only (the probes)', () => {
        const [still] = fireAndRun(world, PROBE_B, 1, PROBE_B_SUB.id);
        expect(still).toBeDefined();
        expect(still.velocity.length).toBe(0);
        // Where the 90 px/s, 0.2 s parent ended (18 px, and a step).
        const at = Math.hypot(still.position.x, still.position.y);
        expect(at).toBeGreaterThanOrEqual(18);
        expect(at).toBeLessThan(18 + 90 / 30);

        const [slow] = fireAndRun(world, PROBE_A, 1, PROBE_A_SUB.id);
        expect(slow.velocity.length).toBeCloseTo(60, 6);
    });

    it('slows a ship-fired Speed-0 rocket from the ship\'s velocity instead of stopping it dead', () => {
        const [grenade] = fireAndRun(world, FFP_MINE, 0.5, FFP_MINE.id, new Vector(0, 87));
        expect(grenade.velocity.length).toBeGreaterThan(87 * Math.exp(-K * 0.6));
        expect(grenade.velocity.length).toBeLessThan(87 * Math.exp(-K * 0.4));
    });

    it('brings a ship-fired rocket from rest up to its Speed', () => {
        const [rocket] = fireAndRun(world, ROCKET_600, 0.5, ROCKET_600.id);
        expect(rocket.velocity.length).toBeCloseTo(rocketSpeedAfter(180, 0.5), -1);
        expect(rocket.velocity.length).toBeLessThan(180);
    });
});

describe('effective reach with rocket subs', () => {
    const byId = new Map(ALL.map(w => [w.id, w]));
    const get = (id: string) => byId.get(id);
    it('counts the mine\'s coast: about 15 + 167 + 40 px for the FFP Turret', () => {
        expect(weaponReach(FFP_TURRET)).toBeCloseTo(15 + 40, 6);
        const reach = weaponEffectiveReach(FFP_TURRET, get)!;
        expect(reach).toBeCloseTo(15 + rocketFlightDistance(0, 500 / 30, 450) + 40, 6);
        expect(reach).toBeGreaterThan(215);
        expect(reach).toBeLessThan(230);
    });
    it('a rocket from rest falls short of speed x lifetime', () => {
        expect(weaponReach(ROCKET_600)).toBeCloseTo(rocketFlightDistance(180, 3), 6);
        expect(weaponReach(ROCKET_600)).toBeLessThan(180 * 3);
    });
});
