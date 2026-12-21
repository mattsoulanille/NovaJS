import 'jasmine';
import {
    getDefaultBayWeaponData, getDefaultBeamWeaponData,
    getDefaultProjectileWeaponData, ProjectileGuidanceType, WeaponData,
} from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import {
    NPC_FIXED_AIM_TOLERANCE, NPC_UNBOUNDED_FIRE_RANGE, npcWeaponBears,
    npcWeaponReaches,
} from './npc_fire_control.js';

/**
 * NPC fire discipline (npcWeaponBears): a weapon that points where the
 * hull points fires only with the nose on the target; a quadrant gun only
 * with the target in its quadrant; everything that aims or steers itself
 * always. Matthew, 2026-11-30: "NPCs sometimes fire randomly in all
 * directions rather than firing at their target" (a Striker, whose
 * BioRelay Laser is a fixed beam, spinning on the spot while it fought a
 * Fed Destroyer in Kania).
 */
describe('npcWeaponBears', () => {
    const projectile = (guidance: ProjectileGuidanceType): WeaponData =>
        ({ ...getDefaultProjectileWeaponData(), guidance });
    /** A ship at the origin, its nose `offDegrees` off a target 500 px
     * away. Angle 0 points along -y (Angle.getUnitVector). */
    function bears(weapon: WeaponData, offDegrees: number) {
        const target = new Position(0, -500);
        return npcWeaponBears(weapon, {
            position: new Position(0, 0),
            rotation: new Angle(offDegrees * Math.PI / 180),
        }, target);
    }
    const tolerance = NPC_FIXED_AIM_TOLERANCE * 180 / Math.PI;

    it('a fixed gun, a rocket or a fixed beam: only with the nose on it',
        () => {
            for (const weapon of [projectile('unguided'),
                projectile('rocket'), getDefaultBeamWeaponData()]) {
                const name = weapon.guidance;
                expect(bears(weapon, 0)).withContext(name).toBeTrue();
                expect(bears(weapon, tolerance - 1)).withContext(name)
                    .toBeTrue();
                expect(bears(weapon, -(tolerance - 1))).withContext(name)
                    .toBeTrue();
                expect(bears(weapon, tolerance + 1)).withContext(name)
                    .toBeFalse();
                expect(bears(weapon, 90)).withContext(name).toBeFalse();
                expect(bears(weapon, 180)).withContext(name).toBeFalse();
            }
        });

    it('a front- or rear-quadrant gun: with the target in its quadrant',
        () => {
            expect(bears(projectile('frontQuadrant'), 40)).toBeTrue();
            expect(bears(projectile('frontQuadrant'), -40)).toBeTrue();
            expect(bears(projectile('frontQuadrant'), 50)).toBeFalse();
            expect(bears(projectile('frontQuadrant'), 180)).toBeFalse();
            expect(bears(projectile('rearQuadrant'), 180)).toBeTrue();
            expect(bears(projectile('rearQuadrant'), 140)).toBeTrue();
            expect(bears(projectile('rearQuadrant'), 130)).toBeFalse();
            expect(bears(projectile('rearQuadrant'), 0)).toBeFalse();
        });

    it('turrets, guided missiles, bombs, point defence and bays: always',
        () => {
            const always: WeaponData[] = [
                projectile('turret'), projectile('guided'),
                projectile('freefallBomb'), projectile('pointDefense'),
                { ...getDefaultBeamWeaponData(), guidance: 'beamTurret' },
                { ...getDefaultBeamWeaponData(),
                    guidance: 'pointDefenseBeam' },
                getDefaultBayWeaponData(),
            ];
            for (const weapon of always) {
                expect(bears(weapon, 180)).withContext(weapon.guidance)
                    .toBeTrue();
            }
        });

    it('a target on top of the ship bears', () => {
        expect(npcWeaponBears(projectile('unguided'), {
            position: new Position(10, 10), rotation: new Angle(2),
        }, new Position(10, 10))).toBeTrue();
    });
});

/**
 * NPC fire range (npcWeaponReaches): each weapon fires whenever the target
 * is inside its OWN reach, its submunitions' when they carry farther.
 * Reference ammohold (2026-12-21): a standoff disc whose guided missile
 * reaches 3,300 px fired its whole magazine from 1,034-1,814 px, where
 * NovaJS held every weapon to a flat 1,200 px.
 */
describe('npcWeaponReaches', () => {
    const sq = (d: number) => d * d;
    it('a weapon reaches as far as its own reach, past 1,200 px too', () => {
        const missile = { reach: 3300 };
        expect(npcWeaponReaches(missile, sq(1814))).toBeTrue();
        expect(npcWeaponReaches(missile, sq(3300))).toBeTrue();
        expect(npcWeaponReaches(missile, sq(3301))).toBeFalse();
        const blaster = { reach: 355 };
        expect(npcWeaponReaches(blaster, sq(350))).toBeTrue();
        expect(npcWeaponReaches(blaster, sq(800))).toBeFalse();
    });
    it('submunitions that carry farther count (the Nanites)', () => {
        const nanites = { reach: 187.5, subReach: 2437.5 };
        expect(npcWeaponReaches(nanites, sq(2000))).toBeTrue();
        expect(npcWeaponReaches(nanites, sq(2500))).toBeFalse();
    });
    it('a bay (no bounded reach) launches within the old flat radius', () => {
        expect(npcWeaponReaches({}, sq(NPC_UNBOUNDED_FIRE_RANGE))).toBeTrue();
        expect(npcWeaponReaches({}, sq(NPC_UNBOUNDED_FIRE_RANGE + 1)))
            .toBeFalse();
    });
});
