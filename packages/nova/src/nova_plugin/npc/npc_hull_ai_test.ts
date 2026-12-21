import 'jasmine';
import { decodeCloakModVal } from 'novadatainterface/cloak_data';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import {
    getDefaultShipAICloakFlags, getDefaultShipAIFlags, getDefaultShipData,
    ShipAIFlags, ShipData,
} from 'novadatainterface/ship_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import {
    getDefaultProjectileWeaponData, WeaponData,
} from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    restoreWorld, snapshotWorld, SnapshotPoliciesResource,
} from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { WeaponEntries, WeaponsComponent } from '../combat/index.js';
import { deriveEntityComponents, GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import {
    ArmorComponent, CloakActiveComponent, makeShip, OutfitsStateComponent,
    WeaponsStateComponent,
    ShieldComponent, TargetComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    ADVANCED_RATING_BURN_MIN, advancedRatingBurns, AI_AFTERBURNER_FACTOR,
    npcAfterburning,
} from './npc_afterburner.js';
import { CombatRatingComponent } from '../reputation/index.js';
import {
    cloakSustainable, NPC_CLOAK_RESUME_FRACTION, NPC_CLOAK_REVEAL_AFTER_STAY_MS,
    BurstReloadingResource, NPC_CLOAK_SCAN_REVEAL, npcCloaksWhileFlying,
    updateNpcCloak,
} from './npc_cloak.js';
import { MissionShipComponent } from '../player/index.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { NPC_FIXED_AIM_TOLERANCE } from './npc_fire_control.js';
import { outOfAmmo } from './npc_out_of_ammo.js';
import { SystemHoldComponent } from './system_hold.js';
import {
    STANDOFF_APPROACH_FRACTION, STANDOFF_HULL_BAND, STANDOFF_MIN_REACH,
    STANDOFF_MIN_TURRET_REACH, STANDOFF_REACH_FRACTION,
    STANDOFF_RETREAT_MAX, STANDOFF_RETREAT_SECONDS,
    STANDOFF_SHORT_GUN_FRACTION, standoffBand,
} from './npc_steering.js';

/**
 * ============================================================================
 * Hull AI flags against the reference: docs/reference_experiments.md
 * "W1 / C1 / H1 wave 15: first passes". Disc hulls, one flag each:
 *  - Flags2 0x0080 with ONLY a 5-round missile: attacked about 20 s, then
 *    left and was never seen again (npc_out_of_ammo.ts);
 *  - Flags 0x0040, no afterburner outfit: strafing runs at 1.6x the
 *    control's top speed, never over it while hanging close
 *    (npc_afterburner.ts);
 *  - Flags2 0x0800 trader with the stock Wraith Cloaking Device: seen only
 *    pulling away from the port; hostile 0x0800 + 0x1000 warships VISIBLE
 *    while attacking (npc_cloak.ts).
 * And "W1 / C1 / contraband / the shipyard prompt, wave 17": the Flags2
 * 0x0002 (standoff) hull, Tab-targeted, held still about 450 px from the
 * player for 80 s; revised by "Standoff attacks (shïp Flags2 0x0002)"
 * and its round 2 (2026-11-28): shot from close by it backs off about 3.7 s
 * of top speed, then holds anywhere within 0.9 of its LONGEST weapon's
 * reach (submunitions included, unless it swarms) and crawls in from beyond
 * it; a short longest weapon makes passes (npc_steering.ts standoffBand).
 * And "The Vell-os Javelin's standoff (shïp 175)" (2026-12-01): a hull whose
 * retreat would carry it out of its own reach backs off only to about 0.7
 * of it, and one that does not swarm flies back in at speed from beyond its
 * band; only the swarming Krypt Pod crawls.
 * ============================================================================
 */

const US = 'test:us';
const THEM = 'test:them';
const SYSTEM = 'test:system';
const PORT = 'test:port';
const PORT_2 = 'test:port-2';
const GUN = 'test:gun';
const GUN_OUTFIT = 'test:gun-outfit';
const MISSILE = 'test:missile';
const MISSILE_OUTFIT = 'test:missile-launcher';
const MISSILES = 'test:missiles';
const FUEL_GUN = 'test:fuel-gun';
const FUEL_GUN_OUTFIT = 'test:fuel-gun-outfit';
const CLOAK = 'test:cloak';
const DRAINING_CLOAK = 'test:draining-cloak';

const MISSILE_ONLY = 'test:missile-only';
const MISSILE_ONLY_NO_FLAG = 'test:missile-only-no-flag';
const GUN_AND_MISSILE = 'test:gun-and-missile';
const BURNER = 'test:burner';
const RATING_BURNER = 'test:rating-burner';
const CONTROL = 'test:control';
const STANDOFF = 'test:standoff';
const STANDOFF_SHORT = 'test:standoff-short';
const STANDOFF_POD = 'test:standoff-pod';
/** The Vell-os Javelin's shape: inertialess, its longest weapon a 340 px
 * turret (the reference's Autumn Petal beam). */
const STANDOFF_JAVELIN = 'test:standoff-javelin';
const JAVELIN_TURRET = 'test:javelin-turret';
const JAVELIN_TURRET_OUTFIT = 'test:javelin-turret-outfit';
/** STANDOFF (an inertial hull, the 1,200 px gun) that swarms too. */
const STANDOFF_SWARM = 'test:standoff-swarm';
const SHORT_GUN = 'test:short-gun';
/** A 400 px fixed gun (400 px/s for 1 s): the Fed Patrol Boat's 355 px
 * Medium Blaster, beside the long MISSILE (its Raven Rocket pods). */
const MID_GUN = 'test:mid-gun';
const MID_GUN_OUTFIT = 'test:mid-gun-outfit';
/** The stock Fed Patrol Boat's shape (shïp 142: Flags2 0x0002 + 0x0080):
 * a standoff hull with a mid-reach gun and a long ammo-using launcher. */
const STANDOFF_GUNBOAT = 'test:standoff-gunboat';
/** ...with its launcher loaded (1,000 rounds: never spent in a spec). */
const STANDOFF_GUNBOAT_LOADED = 'test:standoff-gunboat-loaded';
/** The stock Fed Patrol Boat at its own speed and turn (shïp 142: Speed
 * 400 = 180 px/s, Accel 600 = 108 px/s², Turn 55 = 165°/s), its 355 px
 * Medium Blaster (BLASTER) and the long launcher (MISSILE, 1,200 px)
 * loaded: reference ammohold's loaded hold. */
const PATROL_BOAT = 'test:patrol-boat';
const BLASTER = 'test:blaster';
const BLASTER_OUTFIT = 'test:blaster-outfit';
/** A 3,300 px guided missile (reference ammohold's far_m disc), and a
 * standoff hull carrying it beside BLASTER. */
const LONG_MISSILE = 'test:long-missile';
const LONG_MISSILE_OUTFIT = 'test:long-missile-outfit';
const STANDOFF_LONG = 'test:standoff-long';
const SHORT_GUN_OUTFIT = 'test:short-gun-outfit';
const POD_TURRET = 'test:pod-turret';
const POD_TURRET_OUTFIT = 'test:pod-turret-outfit';
const NANITES = 'test:nanites';
const NANITE = 'test:nanite';
const NANITES_OUTFIT = 'test:nanites-outfit';
const STANDOFF_NANITES = 'test:standoff-nanites';
const CLOAKER = 'test:cloaker';
const CLOAKER_NO_DEVICE = 'test:cloaker-no-device';
/** CLOAKER with a gun: an unarmed warship hunts nobody (on_sight.ts). */
const ARMED_CLOAKER = 'test:armed-cloaker';
const TARGET_HULL = 'test:target';
/** A 2-shot burst gun (BurstReload 3 s), and hulls carrying it with the
 * Wraith cloak: with Flags2 0x0100 and without. */
const BURST_GUN = 'test:burst-gun';
const BURST_GUN_OUTFIT = 'test:burst-gun-outfit';
const BURST_CLOAKER = 'test:burst-cloaker';
const BURST_CONTROL = 'test:burst-control';
/** The Wraith cloak with Flags2 0x0200 alone ("cloak when running"). */
const RUNNER = 'test:runner';

const SPEED = 100;

function hull(id: string, flags: Partial<ShipAIFlags>,
    outfits: Record<string, number>, over: Partial<ShipData> = {}): ShipData {
    const base = getDefaultShipData();
    return {
        ...base, id, name: id, outfits, strength: 100,
        physics: {
            ...base.physics, speed: SPEED, acceleration: 100, turnRate: 6,
        },
        aiFlags: { ...getDefaultShipAIFlags(), ...flags },
        ...over,
    };
}

function weapon(id: string, over: Partial<WeaponData> = {}): WeaponData {
    const data = getDefaultProjectileWeaponData();
    return {
        ...data, id, name: id, reload: 2000, shotDuration: 3000,
        damage: { ...data.damage, armor: 1, shield: 1 },
        physics: { ...data.physics, speed: 400 },
        ...over,
    } as WeaponData;
}

function outfit(id: string, over: Partial<OutfitData>): OutfitData {
    return { ...getDefaultOutfitData(), id, name: id, ...over };
}

const flyingAround = {
    cloak: { ...getDefaultShipAICloakFlags(), whenFlyingAround: true },
};

async function hullWorld() {
    const gameData = new MockGameData();
    gameData.data.Weapon.map.set(GUN, weapon(GUN));
    gameData.data.Weapon.map.set(MISSILE, weapon(MISSILE,
        { ammoType: ['weapon', MISSILE] }));
    gameData.data.Weapon.map.set(FUEL_GUN, weapon(FUEL_GUN,
        { ammoType: ['energy', 1] }));
    gameData.data.Outfit.map.set(GUN_OUTFIT,
        outfit(GUN_OUTFIT, { weapons: { [GUN]: 1 } }));
    gameData.data.Weapon.map.set(BURST_GUN, weapon(BURST_GUN,
        { reload: 300, burstCount: 2, burstReload: 3000 }));
    gameData.data.Outfit.map.set(BURST_GUN_OUTFIT,
        outfit(BURST_GUN_OUTFIT, { weapons: { [BURST_GUN]: 1 } }));
    // The reference rig's 150 px fixed gun, and the stock Krypt Pod's
    // Nanites turret (wëap 163: 375 px/s for 0.5 s, 187.5 px).
    gameData.data.Weapon.map.set(SHORT_GUN, weapon(SHORT_GUN,
        { shotDuration: 500, physics: { ...getDefaultProjectileWeaponData().physics, speed: 300 } }));
    gameData.data.Weapon.map.set(MID_GUN, weapon(MID_GUN, { shotDuration: 1000 }));
    gameData.data.Outfit.map.set(MID_GUN_OUTFIT,
        outfit(MID_GUN_OUTFIT, { weapons: { [MID_GUN]: 1 } }));
    gameData.data.Weapon.map.set(BLASTER, weapon(BLASTER, { shotDuration: 1000,
        proxRadius: 0,
        physics: { ...getDefaultProjectileWeaponData().physics, speed: 355 } }));
    gameData.data.Outfit.map.set(BLASTER_OUTFIT,
        outfit(BLASTER_OUTFIT, { weapons: { [BLASTER]: 1 } }));
    gameData.data.Outfit.map.set(SHORT_GUN_OUTFIT,
        outfit(SHORT_GUN_OUTFIT, { weapons: { [SHORT_GUN]: 1 } }));
    gameData.data.Weapon.map.set(POD_TURRET, weapon(POD_TURRET,
        { shotDuration: 500, physics: { ...getDefaultProjectileWeaponData().physics, speed: 375 },
            guidance: 'turret' } as Partial<WeaponData>));
    gameData.data.Outfit.map.set(POD_TURRET_OUTFIT,
        outfit(POD_TURRET_OUTFIT, { weapons: { [POD_TURRET]: 1 } }));
    gameData.data.Weapon.map.set(JAVELIN_TURRET, weapon(JAVELIN_TURRET,
        { shotDuration: 1000, physics: { ...getDefaultProjectileWeaponData().physics, speed: 340 },
            guidance: 'turret' } as Partial<WeaponData>));
    gameData.data.Outfit.map.set(JAVELIN_TURRET_OUTFIT,
        outfit(JAVELIN_TURRET_OUTFIT, { weapons: { [JAVELIN_TURRET]: 1 } }));
    // The stock Nanites (wëap 163 -> 229): the pod turret, subbing on expiry
    // into a guided nanite of 300 px/s for 7.5 s.
    gameData.data.Weapon.map.set(NANITE, weapon(NANITE, { shotDuration: 7500, proxRadius: 0,
        physics: { ...getDefaultProjectileWeaponData().physics, speed: 300 } }));
    gameData.data.Weapon.map.set(NANITES, weapon(NANITES,
        { shotDuration: 500, proxRadius: 0, physics: { ...getDefaultProjectileWeaponData().physics, speed: 375 },
            guidance: 'turret', submunitions: [{ id: NANITE, count: 1, theta: 0,
                limit: -1, fireAtNearest: true, subIfExpire: true }] } as Partial<WeaponData>));
    gameData.data.Outfit.map.set(NANITES_OUTFIT,
        outfit(NANITES_OUTFIT, { weapons: { [NANITES]: 1 } }));
    gameData.data.Outfit.map.set(MISSILE_OUTFIT,
        outfit(MISSILE_OUTFIT, { weapons: { [MISSILE]: 1 } }));
    gameData.data.Outfit.map.set(MISSILES,
        outfit(MISSILES, { ammoFor: MISSILE }));
    gameData.data.Outfit.map.set(FUEL_GUN_OUTFIT,
        outfit(FUEL_GUN_OUTFIT, { weapons: { [FUEL_GUN]: 1 } }));
    // The stock Wraith Cloaking Device's ModVal (oütf 266): 0x0002, no
    // drain. And one that drains 8 shield a second.
    gameData.data.Outfit.map.set(CLOAK,
        outfit(CLOAK, { cloak: decodeCloakModVal(0x0002) }));
    gameData.data.Outfit.map.set(DRAINING_CLOAK,
        outfit(DRAINING_CLOAK, { cloak: decodeCloakModVal(0x0800) }));

    const ships: ShipData[] = [
        hull(MISSILE_ONLY, { runsAwayWhenOutOfAmmo: true },
            { [MISSILE_OUTFIT]: 1, [MISSILES]: 5 }),
        hull(MISSILE_ONLY_NO_FLAG, {}, { [MISSILE_OUTFIT]: 1, [MISSILES]: 5 }),
        hull(GUN_AND_MISSILE, { runsAwayWhenOutOfAmmo: true },
            { [GUN_OUTFIT]: 1, [MISSILE_OUTFIT]: 1, [MISSILES]: 5 }),
        hull(BURNER, { alwaysHasAfterburner: true }, { [GUN_OUTFIT]: 1 }),
        hull(RATING_BURNER, { afterburnerAtAdvancedRating: true },
            { [GUN_OUTFIT]: 1 }),
        hull(CONTROL, {}, { [GUN_OUTFIT]: 1 }),
        hull(STANDOFF, { prefersStandoff: true }, { [GUN_OUTFIT]: 1 }),
        hull(STANDOFF_GUNBOAT,
            { prefersStandoff: true, runsAwayWhenOutOfAmmo: true },
            { [MID_GUN_OUTFIT]: 1, [MISSILE_OUTFIT]: 1, [MISSILES]: 0 }),
        hull(STANDOFF_GUNBOAT_LOADED,
            { prefersStandoff: true, runsAwayWhenOutOfAmmo: true },
            { [MID_GUN_OUTFIT]: 1, [MISSILE_OUTFIT]: 1, [MISSILES]: 1000 }),
        hull(STANDOFF_SHORT, { prefersStandoff: true },
            { [SHORT_GUN_OUTFIT]: 1 }),
        hull(PATROL_BOAT,
            { prefersStandoff: true, runsAwayWhenOutOfAmmo: true },
            { [BLASTER_OUTFIT]: 1, [MISSILE_OUTFIT]: 1, [MISSILES]: 1000 }, {
                physics: {
                    ...getDefaultShipData().physics, speed: 180,
                    acceleration: 108, turnRate: 165 * Math.PI / 180,
                },
            }),
        // The Krypt Pod swarms (Flags2 0x0001), which is what makes it
        // crawl in to its own reach.
        hull(STANDOFF_POD, { prefersStandoff: true, swarms: true },
            { [POD_TURRET_OUTFIT]: 1 }),
        hull(STANDOFF_SWARM, { prefersStandoff: true, swarms: true },
            { [GUN_OUTFIT]: 1 }),
        hull(STANDOFF_NANITES, { prefersStandoff: true },
            { [NANITES_OUTFIT]: 1 }),
        hull(STANDOFF_JAVELIN, { prefersStandoff: true },
            { [JAVELIN_TURRET_OUTFIT]: 1 }, {
                physics: {
                    ...getDefaultShipData().physics, speed: SPEED,
                    acceleration: 100, turnRate: 6, inertialess: true,
                },
            }),
        hull(CLOAKER, flyingAround, { [CLOAK]: 1 }),
        hull(ARMED_CLOAKER, flyingAround, { [CLOAK]: 1, [GUN_OUTFIT]: 1 }),
        hull(CLOAKER_NO_DEVICE, flyingAround, {}),
        hull(BURST_CLOAKER, {
            cloak: { ...getDefaultShipAICloakFlags(), onBurstReload: true },
        }, { [CLOAK]: 1, [BURST_GUN_OUTFIT]: 1 }),
        hull(BURST_CONTROL, {}, { [CLOAK]: 1, [BURST_GUN_OUTFIT]: 1 }),
        hull(RUNNER, {
            cloak: { ...getDefaultShipAICloakFlags(), whenRunningAway: true },
        }, { [CLOAK]: 1 }),
        hull(TARGET_HULL, {}, {}, {
            physics: {
                ...getDefaultShipData().physics, speed: 0, acceleration: 0,
                armor: 1e9, shield: 1e9,
            },
        }),
    ];
    for (const ship of ships) {
        gameData.data.Ship.map.set(ship.id, ship);
    }
    gameData.data.Govt.map.set(US, {
        ...getDefaultGovtData(), id: US, classes: [1], enemies: [2],
        maxOdds: 1000,
    });
    gameData.data.Govt.map.set(THEM, {
        ...getDefaultGovtData(), id: THEM, classes: [2], enemies: [1],
        maxOdds: 1000,
    });
    for (const [id, x] of [[PORT, -1500], [PORT_2, 1500]] as const) {
        gameData.data.Planet.map.set(id, {
            ...getDefaultPlanetData(), id, name: id, position: [x, 0],
        });
    }
    gameData.data.System.map.set(SYSTEM, {
        ...getDefaultSystemData(), id: SYSTEM, planets: [PORT, PORT_2],
    });
    const world = await makeSystem(SYSTEM, gameData, undefined,
        { npcs: false });

    async function addShip(uuid: string, hullId: string, x: number, y: number,
        govt: string, npc?: Partial<NpcState> & { aiType: number }) {
        const ship = makeShip(gameData.data.Ship.map.get(hullId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(x, y),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        ship.components.set(GovtComponent, { id: govt });
        if (npc) {
            ship.components.set(NpcComponent, {
                departAt: Number.MAX_SAFE_INTEGER, ...npc,
            });
        }
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        return ship;
    }
    return { world, gameData, addShip };
}

function now(world: World) {
    return world.resources.get(TimeResource)!.time;
}

function npcOf(world: World, uuid: string) {
    return world.entities.get(uuid)?.components.get(NpcComponent);
}

function runFor(world: World, seconds: number, each: () => void = () => { }) {
    const end = now(world) + seconds * 1000;
    while (now(world) < end) {
        world.step();
        each();
    }
}

function speedOf(world: World, uuid: string) {
    return world.entities.get(uuid)?.components.get(MovementStateComponent)
        ?.velocity.length ?? 0;
}

describe('hull AI flags (reference W1 / C1 wave 15)', () => {
    describe('out of ammo (shïp Flags2 0x0080)', () => {
        const weapons = (data: Record<string, WeaponData>) =>
            (id: string) => data[id];
        const outfits = (data: Record<string, OutfitData>) =>
            (id: string) => data[id];
        const missile = weapon(MISSILE, { ammoType: ['weapon', MISSILE] });
        const gun = weapon(GUN);
        const fuelGun = weapon(FUEL_GUN, { ammoType: ['energy', 1] });
        const ammo = { [MISSILES]: outfit(MISSILES, { ammoFor: MISSILE }) };
        const state = (count: number) => ({ count, firing: false });

        it('is every mounted weapon drawing from an empty magazine', () => {
            const ws = new Map([[MISSILE, state(1)]]);
            expect(outOfAmmo(ws, new Map([[MISSILES, { count: 0 }]]),
                weapons({ [MISSILE]: missile }), outfits(ammo))).toBeTrue();
            expect(outOfAmmo(ws, new Map(),
                weapons({ [MISSILE]: missile }), outfits(ammo))).toBeTrue();
            expect(outOfAmmo(ws, new Map([[MISSILES, { count: 1 }]]),
                weapons({ [MISSILE]: missile }), outfits(ammo))).toBeFalse();
        });

        it('counts only the ammo-using weapons: a gun or a fuel weapon '
            + 'beside the empty missiles does not keep it in (bayammo)', () => {
                const dry = new Map([[MISSILES, { count: 0 }]]);
                const all = weapons({
                    [MISSILE]: missile, [GUN]: gun, [FUEL_GUN]: fuelGun,
                });
                expect(outOfAmmo(new Map([[MISSILE, state(1)], [GUN, state(1)]]),
                    dry, all, outfits(ammo))).toBeTrue();
                expect(outOfAmmo(new Map([[MISSILE, state(1)],
                    [FUEL_GUN, state(1)]]), dry, all, outfits(ammo)))
                    .toBeTrue();
                // Missiles left: still in.
                expect(outOfAmmo(new Map([[MISSILE, state(1)], [GUN, state(1)]]),
                    new Map([[MISSILES, { count: 2 }]]), all, outfits(ammo)))
                    .toBeFalse();
            });

        it('is never for a ship with no ammo-using weapon', () => {
            const all = weapons({ [GUN]: gun, [FUEL_GUN]: fuelGun });
            expect(outOfAmmo(new Map([[GUN, state(1)], [FUEL_GUN, state(1)]]),
                new Map(), all, outfits(ammo))).toBeFalse();
        });

        it('is not for an unarmed ship, or a weapon not staged', () => {
            expect(outOfAmmo(new Map(), new Map(), weapons({}), outfits({})))
                .toBeFalse();
            expect(outOfAmmo(new Map([[MISSILE, state(0)]]), new Map(),
                weapons({ [MISSILE]: missile }), outfits(ammo))).toBeFalse();
            expect(outOfAmmo(new Map([[MISSILE, state(1)]]), new Map(),
                weapons({}), outfits(ammo))).toBeFalse();
        });

        it('a missile-only 0x0080 warship fires its rounds at an enemy, '
            + 'then leaves (W1)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 600, 0, THEM);
                const ship = await addShip('raider', MISSILE_ONLY, 0, 0, US,
                    { aiType: 3 });
                let attacked = false;
                let departedAt: number | undefined;
                let dryAt: number | undefined;
                runFor(world, 40, () => {
                    const npc = npcOf(world, 'raider');
                    attacked ||= npc?.mode === 'attack';
                    const left = ship.components.get(OutfitsStateComponent)!
                        .get(MISSILES)?.count ?? 0;
                    if (left === 0 && dryAt === undefined) {
                        dryAt = now(world);
                    }
                    if ((npc?.mode === 'depart' || !world.entities.has('raider'))
                        && departedAt === undefined) {
                        departedAt = now(world);
                    }
                });
                expect(attacked).toBeTrue();
                expect(dryAt).toBeDefined();
                expect(departedAt).toBeDefined();
                // On its next think after the last round (1 s interval).
                expect(departedAt! - dryAt!).toBeLessThanOrEqual(1100);
                expect(departedAt! - dryAt!).toBeGreaterThanOrEqual(0);
            });

        it('leaves with a gun aboard too once its missiles are spent '
            + '(bayammo w1gun); without the flag it stays', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 600, 0, THEM);
                const gunner = await addShip('gunner', GUN_AND_MISSILE, 0, 0,
                    US, { aiType: 3 });
                const unflagged = await addShip('unflagged',
                    MISSILE_ONLY_NO_FLAG, 0, 50, US, { aiType: 3 });
                const gunnerModes = new Set<string | undefined>();
                const unflaggedModes = new Set<string | undefined>();
                runFor(world, 30, () => {
                    gunnerModes.add(npcOf(world, 'gunner')?.mode);
                    unflaggedModes.add(npcOf(world, 'unflagged')?.mode);
                });
                expect(gunner.components.get(OutfitsStateComponent)!
                    .get(MISSILES)?.count ?? 0).toBe(0);
                expect(unflagged.components.get(OutfitsStateComponent)!
                    .get(MISSILES)?.count ?? 0).toBe(0);
                expect(gunnerModes.has('attack')).toBeTrue();
                expect(gunnerModes.has('depart')).toBeTrue();
                expect(unflaggedModes.has('attack')).toBeTrue();
                expect(unflaggedModes.has('depart')).toBeFalse();
            });
    });

    describe('AI afterburner (shïp Flags 0x0040)', () => {
        const flag = { alwaysHasAfterburner: true };

        it('burns the whole attack, thrusting or coasting (W1 wave 16)',
            () => {
                expect(npcAfterburning({ aiType: 3, mode: 'attack' }, flag,
                    false)).toBeTrue();
                for (const mode of ['travel', 'patrol', 'flee', 'depart'] as const) {
                    expect(npcAfterburning({ aiType: 3, mode }, flag, false))
                        .withContext(mode).toBeFalse();
                }
                expect(npcAfterburning({ aiType: 3, mode: 'attack' },
                    { alwaysHasAfterburner: false }, false)).toBeFalse();
                // A commanded escort not engaging (formation, holding, a
                // cloaked leader's chase), a gövt 0x0010 stand-off: no.
                expect(npcAfterburning({ aiType: 3, mode: 'attack' }, flag,
                    true)).toBeFalse();
                // A commanded escort engaging on an attack or defend order:
                // yes, whatever its NPC mode (reference fastlead).
                expect(npcAfterburning({ aiType: 3, mode: 'travel' }, flag,
                    true, false, true)).toBeTrue();
                expect(npcAfterburning({ aiType: 3 },
                    { alwaysHasAfterburner: false }, true, false, true))
                    .toBeFalse();
                expect(npcAfterburning({ aiType: 3 },
                    { afterburnerAtAdvancedRating: true }, true, true, true))
                    .toBeTrue();
                expect(npcAfterburning({ aiType: 3 },
                    { afterburnerAtAdvancedRating: true }, true, false, true))
                    .toBeFalse();
                expect(npcAfterburning({ aiType: 3, mode: 'attack',
                    retreatSince: 0 }, flag, false)).toBeFalse();
            });

        it('runs at 1.6x the control hull\'s top speed on an attack run '
            + '(W1)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 3000, THEM);
                await addShip('burner', BURNER, -100, 0, US, { aiType: 3 });
                await addShip('control', CONTROL, 100, 0, US, { aiType: 3 });
                let burner = 0;
                let control = 0;
                let burnerAttacked = false;
                runFor(world, 12, () => {
                    burner = Math.max(burner, speedOf(world, 'burner'));
                    control = Math.max(control, speedOf(world, 'control'));
                    burnerAttacked ||= npcOf(world, 'burner')?.mode === 'attack';
                });
                expect(burnerAttacked).toBeTrue();
                expect(control).toBeCloseTo(SPEED, 0);
                expect(burner).toBeCloseTo(SPEED * AI_AFTERBURNER_FACTOR, 0);
            });

        it('flies at the boosted speed MOST of an attack, not only on the '
            + 'closing leg (W1 wave 16: median 1.9x the control)',
            async () => {
                // Wave 16: the flagged hull's MEDIAN speed was 5.3 px a
                // frame against the control's 2.8, its 90th percentile 5.7
                // — near its boosted top speed most of the run. Sampled from
                // the first attack on, against a target 3000 px off.
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 3000, THEM);
                await addShip('burner', BURNER, -100, 0, US, { aiType: 3 });
                await addShip('control', CONTROL, 100, 0, US, { aiType: 3 });
                const burner: number[] = [];
                const control: number[] = [];
                runFor(world, 60, () => {
                    if (npcOf(world, 'burner')?.mode === 'attack') {
                        burner.push(speedOf(world, 'burner'));
                    }
                    if (npcOf(world, 'control')?.mode === 'attack') {
                        control.push(speedOf(world, 'control'));
                    }
                });
                const median = (xs: number[]) =>
                    [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
                expect(burner.length).toBeGreaterThan(100);
                expect(control.length).toBeGreaterThan(100);
                expect(median(burner))
                    .toBeGreaterThan(1.4 * median(control));
                expect(median(burner))
                    .toBeGreaterThan(0.8 * SPEED * AI_AFTERBURNER_FACTOR);
            });

        it('does not burn when it is not fighting', async () => {
            const { world, addShip } = await hullWorld();
            await addShip('burner', BURNER, 0, 0, US, { aiType: 3 });
            let top = 0;
            runFor(world, 20, () => {
                top = Math.max(top, speedOf(world, 'burner'));
            });
            expect(npcOf(world, 'burner')?.mode).toBe('patrol');
            expect(top).toBeLessThanOrEqual(SPEED + 1e-6);
        });
    });

    describe('AI afterburner at an advanced rating (shïp Flags 0x0020; '
        + 'reference "The Flags 0x0020 afterburner (A13\'s other half), '
        + 'wave 42")', () => {
        const flag = { afterburnerAtAdvancedRating: true };

        it('burns only in an attack against an advanced rating', () => {
            expect(npcAfterburning({ aiType: 3, mode: 'attack' }, flag,
                false, true)).toBeTrue();
            expect(npcAfterburning({ aiType: 3, mode: 'attack' }, flag,
                false, false)).toBeFalse();
            expect(npcAfterburning({ aiType: 3, mode: 'patrol' }, flag,
                false, true)).toBeFalse();
            expect(npcAfterburning({ aiType: 3, mode: 'attack' }, flag,
                true, true)).toBeFalse();
            // The draw means nothing to a hull without the flag.
            expect(npcAfterburning({ aiType: 3, mode: 'attack' }, {},
                false, true)).toBeFalse();
        });

        it('steps at exactly 1,332, with no spells (reference "The Flags '
            + '0x0020 burn with longer runs (A13 leftover), wave 44"; '
            + '"... rating edge (A13 leftover), wave 46" and "... wave '
            + '47")', () => {
                expect(ADVANCED_RATING_BURN_MIN).toBe(1332);
                // Never in 4 minutes (800), 2 minutes (1,200), wave 45's
                // 1,300, wave 46's 165 s (1,325), wave 47's 175 s (1,329,
                // 1,331).
                for (const rating of [0, 800, 1200, 1300, 1325, 1329, 1330,
                    1331]) {
                    expect(advancedRatingBurns(rating))
                        .withContext(`${rating}`).toBeFalse();
                }
                // Burned: every 10 s window of 2-4 minutes (wave 44), 1,400
                // (wave 45), 1,333 / 1,334 / 1,350 (wave 46), 1,332 (wave
                // 47).
                for (const rating of [1332, 1333, 1334, 1350, 1400, 1599, 1600,
                    3200, 12_800, 1_000_000]) {
                    expect(advancedRatingBurns(rating))
                        .withContext(`${rating}`).toBeTrue();
                }
            });

        async function attackRun(rating: number | undefined) {
            const { world, addShip } = await hullWorld();
            const enemy = await addShip('enemy', TARGET_HULL, 0, 3000, THEM);
            if (rating !== undefined) {
                enemy.components.set(CombatRatingComponent,
                    { kills: rating });
            }
            await addShip('burner', RATING_BURNER, -100, 0, US,
                { aiType: 3 });
            let top = 0;
            let attacked = false;
            runFor(world, 12, () => {
                top = Math.max(top, speedOf(world, 'burner'));
                attacked ||= npcOf(world, 'burner')?.mode === 'attack';
            });
            expect(attacked).toBeTrue();
            return top;
        }

        it('runs at the 0x0040 burn\'s speed against a 1,000,000, a '
            + '1,600 or a 1,332 player and at its own against a 1,331 or '
            + 'a rating-800 one, a '
            + 'rating-0 one or an NPC', async () => {
                expect(await attackRun(1_000_000))
                    .toBeCloseTo(SPEED * AI_AFTERBURNER_FACTOR, 0);
                expect(await attackRun(1600))
                    .toBeCloseTo(SPEED * AI_AFTERBURNER_FACTOR, 0);
                // The edge, measured to the point in reference wave 47.
                expect(await attackRun(1332))
                    .toBeCloseTo(SPEED * AI_AFTERBURNER_FACTOR, 0);
                expect(await attackRun(1331))
                    .toBeLessThanOrEqual(SPEED + 1e-6);
                expect(await attackRun(800))
                    .toBeLessThanOrEqual(SPEED + 1e-6);
                expect(await attackRun(0)).toBeLessThanOrEqual(SPEED + 1e-6);
                expect(await attackRun(undefined))
                    .toBeLessThanOrEqual(SPEED + 1e-6);
            });
    });

    describe('standoff (shïp Flags2 0x0002)', () => {
        /** Distance from `uuid` to the enemy at the origin. */
        function range(world: World, uuid: string) {
            return world.entities.get(uuid)!.components
                .get(MovementStateComponent)!.position.length;
        }
        // The hull spec's standoff hull: SPEED 100 px/s, one GUN of 1,200 px.
        const band = standoffBand(new Map([['gun', { count: 1, reach: 1200 }]]),
            SPEED)!;

        it('the band: back off to 3.7 s of top speed, hold within 0.9 of the '
            + 'LONGEST weapon\'s reach; a short longest weapon makes passes '
            + '(reference "Standoff attacks (shïp Flags2 0x0002)", round 2)',
            () => {
                type W = { count: number, reach?: number, subReach?: number,
                    turreted?: boolean };
                const gun = (reach: number): [string, W] =>
                    [`gun${reach}`, { count: 1, reach }];
                const turret = (reach: number): [string, W] =>
                    [`turret${reach}`, { count: 1, reach, turreted: true }];
                const at = (speed: number, ...ws: Array<[string, W]>) =>
                    standoffBand(new Map(ws), speed);
                // Kit disc, 135 px/s, a 1,200 px gun: backed off to 430-515
                // px, held 500 or 900-960 px (wherever it was).
                expect(at(135, gun(1200))!.near)
                    .toBeCloseTo(STANDOFF_RETREAT_SECONDS * 135, 6);
                expect(at(135, gun(1200))!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 1200, 6);
                // The Phoenix (Frunch'ek), 101 px/s: chaingun 360 (quadrant
                // turret), missiles 1,210, railgun 2,200: the LONGEST.
                const phoenix = at(101.25, turret(360), gun(1210),
                    turret(2200))!;
                expect(phoenix.near).toBeCloseTo(
                    STANDOFF_RETREAT_SECONDS * 101.25, 6);
                expect(phoenix.far).toBeCloseTo(
                    STANDOFF_REACH_FRACTION * 2200, 6);
                // The stock Nanites: a 187.5 px turret whose guided nanite
                // carries on to 2,437.5 px. A disc carrying them held 900-960
                // px (submunitions count); the Krypt Pod, a SWARM hull, crept
                // in to 166 px (its own reach).
                const nanites: [string, W] = ['nanites',
                    { count: 1, reach: 187.5, subReach: 2437.5, turreted: true }];
                expect(at(135, nanites)!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 2437.5, 6);
                const pod = standoffBand(new Map([nanites]), 121.5, true)!;
                expect(pod.far).toBeCloseTo(STANDOFF_REACH_FRACTION * 187.5, 6);
                expect(pod.near).toBe(pod.far);
                // The Vell-os Javelin (169 px/s, its longest weapon a 340 px
                // turret beam): 3.7 s of top speed (624 px) is far out of its
                // reach; shot, it backed off to 236-244 px, three runs
                // (reference "The Vell-os Javelin's standoff").
                const javelin = at(168.75, turret(340))!;
                expect(javelin.near)
                    .toBeCloseTo(STANDOFF_APPROACH_FRACTION * 340, 6);
                expect(javelin.near).toBeGreaterThan(230);
                expect(javelin.near).toBeLessThan(250);
                expect(javelin.far).toBeCloseTo(STANDOFF_REACH_FRACTION * 340, 6);
                // Its 300 px turret beam and 260 px fixed beam beside: the
                // longest still decides.
                expect(at(168.75, turret(340), turret(300), gun(260)))
                    .toEqual(javelin);
                // Long guns keep their retreat: 0.7 of 1,200 is past 500.
                expect(STANDOFF_APPROACH_FRACTION * 1200)
                    .toBeGreaterThan(STANDOFF_RETREAT_SECONDS * 135);
                // A short turret beside a long gun: the long gun (held
                // 460-530 px, not 168).
                expect(at(135, turret(187.5), gun(1200))!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 1200, 6);
                // A short fixed gun (150, 250) or 150 px turret as the LONGEST
                // weapon: passes, no standoff; a short gun beside a long one
                // stands off (the long one decides).
                expect(at(135, gun(150))).toBeUndefined();
                expect(at(135, gun(250))).toBeUndefined();
                expect(at(135, turret(150))).toBeUndefined();
                expect(at(135, gun(150), gun(1200))!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 1200, 6);
                // Reference ammohold: the dry Patrol Boat's 355 px Medium
                // Blasters (its longest working weapon) made passes; round
                // 1's 700 px gun held.
                expect(at(180, gun(355))).toBeUndefined();
                expect(at(135, gun(700))).toBeDefined();
                expect(STANDOFF_MIN_REACH).toBeGreaterThan(355);
                expect(STANDOFF_MIN_REACH).toBeLessThanOrEqual(700);
                expect(STANDOFF_MIN_TURRET_REACH).toBeGreaterThan(150);
                expect(STANDOFF_MIN_TURRET_REACH).toBeLessThanOrEqual(187.5);
                // Not aboard (count 0) or unbounded (a bay): ignored; an
                // unarmed hull only backs off (GUESS).
                expect(at(135, gun(1200), ['gone', { count: 0, reach: 5000 }],
                    ['bay', { count: 1 }])!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 1200, 6);
                expect(at(135)).toEqual({
                    near: STANDOFF_RETREAT_SECONDS * 135, far: Infinity });
                expect(standoffBand(undefined, 135)!.far).toBe(Infinity);
            });

        it('the loaded hold (reference ammohold): the Patrol Boat holds just '
            + 'past its short blasters, a fast hull backs off no farther than '
            + 'about 1,050 px', () => {
                type W = { count: number, reach?: number, turreted?: boolean };
                const at = (speed: number, ...ws: Array<[string, W]>) =>
                    standoffBand(new Map(ws), speed);
                // The stock Fed Patrol Boat, 180 px/s: five 355 px Medium
                // Blasters, four 1,633 px Raven Rocket pods. Held 356-395 px
                // in six runs, backing off from beside the player or flying
                // in from 1,490 px (3.7 s of its speed is 666 px).
                const boat = at(180, ['blaster', { count: 5, reach: 355 }],
                    ['ravens', { count: 4, reach: 1633 }])!;
                expect(boat.near).toBeGreaterThan(356);
                expect(boat.near).toBeLessThan(395);
                expect(boat.near)
                    .toBeCloseTo(STANDOFF_SHORT_GUN_FRACTION * 355, 6);
                // Provoked 1,490 px out it came in: beyond `far`.
                expect(boat.far).toBeCloseTo(STANDOFF_REACH_FRACTION * 1633, 6);
                expect(boat.far).toBeLessThan(1490);
                // The 450 px/s disc with a 3,300 px guided missile, shot
                // beside the player: backed off to 1,034-1,056 px, not 1,665.
                const fast = at(450, ['missile', { count: 1, reach: 3300 }])!;
                expect(fast.near).toBe(STANDOFF_RETREAT_MAX);
                expect(fast.near).toBeGreaterThan(1000);
                expect(fast.near).toBeLessThan(1060);
                // The same disc at 135 px/s held still 1,426-1,442 px and
                // 1,798-1,814 px out: inside its band.
                const slow = at(135, ['missile', { count: 1, reach: 3300 }])!;
                expect(slow.far).toBeGreaterThan(1814);
                // Unchanged: the round-1 discs (430-515 px; a 700 px gun
                // 450-510), a 187 px TURRET beside a 1,200 px gun (462-528,
                // a turret does not pull the hold in), the Phoenix's 3.7 s.
                expect(at(135, gun1200())!.near)
                    .toBeCloseTo(STANDOFF_RETREAT_SECONDS * 135, 6);
                const mid = at(135, ['gun700', { count: 1, reach: 700 }])!.near;
                expect(mid).toBeGreaterThan(450);
                expect(mid).toBeLessThan(510);
                expect(at(135, ['t187', { count: 1, reach: 187.5,
                    turreted: true }], gun1200())!.near)
                    .toBeCloseTo(STANDOFF_RETREAT_SECONDS * 135, 6);
                expect(at(101.25, ['chaingun', { count: 1, reach: 360,
                    turreted: true }], ['missiles', { count: 1, reach: 1210 }],
                ['railgun', { count: 1, reach: 2200, turreted: true }])!.near)
                    .toBeCloseTo(STANDOFF_RETREAT_SECONDS * 101.25, 6);
                function gun1200(): [string, W] {
                    return ['gun1200', { count: 1, reach: 1200 }];
                }
            });

        it('a weapon out of ammo does not set the band (Matthew\'s playtest, '
            + '2026-12-21: a held Fed Patrol Boat with its Ravens spent stood '
            + 'off at the Ravens\' reach, blasting at nothing)', () => {
                type W = { count: number, reach?: number,
                    ammoOutfits?: string[] };
                // The stock Patrol Boat's two weapons, as NovaJS derives them.
                const blasters: [string, W] = ['blaster', { count: 5, reach: 355 }];
                const ravens: [string, W] = ['ravens',
                    { count: 4, reach: 1633, ammoOutfits: ['rockets'] }];
                const band = (rockets: number | undefined) => standoffBand(
                    new Map([blasters, ravens]), 400, false,
                    rockets === undefined ? undefined
                        : new Map([['rockets', { count: rockets }]]));
                // Loaded: the Ravens decide.
                expect(band(60)!.far)
                    .toBeCloseTo(STANDOFF_REACH_FRACTION * 1633, 6);
                // Spent (or no outfit state at all, as isArmed reads it):
                // the blasters are its longest working weapon, too short to
                // stand off by: attack passes (reference ammohold, finding
                // 3: out to 250-440 px, never holding still).
                for (const rockets of [0, undefined]) {
                    expect(band(rockets)).toBeUndefined();
                }
                // Only the empty launcher aboard: no reach left, it only
                // backs off (the unarmed hull's band).
                expect(standoffBand(new Map([ravens]), 180, false,
                    new Map([['rockets', { count: 0 }]])))
                    .toEqual({ near: STANDOFF_RETREAT_SECONDS * 180,
                        far: Infinity });
            });

        it('dry (reference ammohold): a destroy target leaves like any other '
            + '0x0080 hull; mïsn ShipBehav 0 keeps it, making attack passes '
            + 'with its guns; loaded and held, it holds', async () => {
                /** 30 s of `hullId` starting 900 px from a sitting enemy:
                 * held in the system as a mission's destroy target
                 * (mission_ship_spawn.ts) or not, sworn to attack it (mïsn
                 * ShipBehav 0) or not; then 10 s of its range. */
                async function fight(hullId: string,
                    { held = false, sworn = false } = {}) {
                    const { world, addShip } = await hullWorld();
                    const enemy = await addShip('enemy', TARGET_HULL, 0, 0,
                        THEM);
                    const ship = await addShip('boat', hullId, -900, 0, US,
                        { aiType: 3 });
                    if (held) {
                        ship.components.set(SystemHoldComponent,
                            { reason: 'missionGoal' });
                    }
                    if (sworn) {
                        ship.components.set(MissionShipComponent, {
                            mission: 'test:mission', owner: 'enemy',
                            attacksOwner: true, untethered: true,
                        });
                    }
                    const shield = () =>
                        enemy.components.get(ShieldComponent)!.current;
                    world.step();
                    const before = shield();
                    // Its shield recharges past each 1-point hit, so a
                    // hit shows as a dip below where it started.
                    let lowest = before;
                    const modes = new Set<string | undefined>();
                    runFor(world, 30, () => {
                        modes.add(npcOf(world, 'boat')?.mode);
                        lowest = Math.min(lowest, shield());
                    });
                    const ranges: number[] = [];
                    runFor(world, 20, () => {
                        if (world.entities.has('boat')) {
                            ranges.push(range(world, 'boat'));
                        }
                    });
                    return { modes, ranges, damage: before - lowest,
                        mode: npcOf(world, 'boat')?.mode,
                        stillHeld: ship.components.has(SystemHoldComponent) };
                }
                // M1: a destroy target (the 'missionGoal' hold) that is not
                // sworn leaves once dry (g0b: jumped out 12 s after its last
                // hit), and the hold goes with it.
                const target = await fight(STANDOFF_GUNBOAT, { held: true });
                expect(target.modes.has('depart')).toBeTrue();
                expect(target.stillHeld).toBeFalse();
                // M2: ShipBehav 0, with the goal (g0, g0s) or without (gm1):
                // never leaves, fights on.
                for (const held of [false, true]) {
                    const sworn = await fight(STANDOFF_GUNBOAT,
                        { held, sworn: true });
                    expect(sworn.modes.has('depart')).withContext(`${held}`)
                        .toBeFalse();
                    expect(sworn.mode).withContext(`${held}`).toBe('attack');
                    expect(sworn.damage).withContext(`${held}`)
                        .toBeGreaterThan(0);
                    // M3: attack passes with its 400 px gun, never a still
                    // hold (on screen p50 157-175, p90 248-277, never past
                    // 437-457 px): it comes right in and goes back out.
                    const ranges = [...sworn.ranges].sort((x, y) => x - y);
                    expect(ranges[0]).withContext(`${held}`)
                        .toBeLessThan(100);
                    expect(ranges[ranges.length - 1]).withContext(`${held}`)
                        .toBeGreaterThan(200);
                    expect(ranges[ranges.length - 1]).withContext(`${held}`)
                        .toBeLessThan(600);
                }
                // Loaded and held, it holds where it was, inside 0.9 x
                // 1,200.
                const loaded = await fight(STANDOFF_GUNBOAT_LOADED,
                    { held: true });
                expect(loaded.mode).toBe('attack');
                expect(Math.min(...loaded.ranges)).toBeGreaterThan(850);
                expect(loaded.damage).toBeGreaterThan(0);
                // Not held, dry: the ordinary out-of-ammo departure.
                const free = await fight(STANDOFF_GUNBOAT);
                expect(free.modes.has('depart')).toBeTrue();
            });

        it('the Patrol Boat\'s loaded hold (reference ammohold): backed off '
            + 'from beside its target, or flown in from beyond its band, it '
            + 'holds still about 380 px out', async () => {
                for (const start of [-100, -1300]) {
                    const { world, addShip } = await hullWorld();
                    await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                    await addShip('boat', PATROL_BOAT, start, 0, US,
                        { aiType: 3 });
                    runFor(world, 30);
                    const ranges: number[] = [];
                    const speeds: number[] = [];
                    runFor(world, 15, () => {
                        ranges.push(range(world, 'boat'));
                        speeds.push(speedOf(world, 'boat'));
                    });
                    const context = `from ${start}: ${Math.round(Math.min(
                        ...ranges))}-${Math.round(Math.max(...ranges))}`;
                    expect(npcOf(world, 'boat')?.mode).withContext(context)
                        .toBe('attack');
                    // Measured 356-395 px (six runs); the hold band is
                    // +/- STANDOFF_HULL_BAND.
                    expect(Math.min(...ranges)).withContext(context)
                        .toBeGreaterThan(330);
                    expect(Math.max(...ranges)).withContext(context)
                        .toBeLessThan(430);
                    expect(Math.max(...speeds)).withContext(context)
                        .toBeLessThan(40);
                }
            });

        it('a point-defense turret does not pull the hold in like a short '
            + 'fixed gun (Matthew\'s playtest, 2026-12-21: the Abomination '
            + 'Dechanik and its Storm Chainguns)', async () => {
                // The stock Abomination (shïp 239), 157.5 px/s: three Fixed
                // Railguns (wëap 156, a front-quadrant turret, 2,200 px),
                // four Radar Missile pods (wëap 135, guided; here the
                // harness's 1,200 px MISSILE) and two Storm Chainguns
                // (wëap 161, Guidance 9 point defense: 360 px/s for 0.5 s,
                // 180 px). The chaingun picks its own prey (missiles,
                // PD-vulnerable hostile ships in its reach,
                // fire_weapon_plugin choosePointDefenseTarget) and is never
                // aimed at the hull's target, so it is no "short fixed
                // gun" (STANDOFF_SHORT_GUN_FRACTION): the hold stays 3.7 s
                // of top speed, not 1.07 x 180 = 193 px.
                const { world, gameData, addShip } = await hullWorld();
                const RAILGUN = 'test:railgun';
                const CHAINGUN = 'test:pd-chaingun';
                const ABOMINATION = 'test:abomination';
                const physics = getDefaultProjectileWeaponData().physics;
                gameData.data.Weapon.map.set(RAILGUN, weapon(RAILGUN, {
                    guidance: 'frontQuadrant', shotDuration: 3666.67,
                    proxRadius: 0, physics: { ...physics, speed: 600 },
                } as Partial<WeaponData>));
                gameData.data.Weapon.map.set(CHAINGUN, weapon(CHAINGUN, {
                    guidance: 'pointDefense', shotDuration: 500, proxRadius: 0,
                    physics: { ...physics, speed: 360 },
                } as Partial<WeaponData>));
                gameData.data.Outfit.map.set(RAILGUN + '-outfit',
                    outfit(RAILGUN + '-outfit', { weapons: { [RAILGUN]: 3 } }));
                gameData.data.Outfit.map.set(CHAINGUN + '-outfit',
                    outfit(CHAINGUN + '-outfit', { weapons: { [CHAINGUN]: 2 } }));
                gameData.data.Ship.map.set(ABOMINATION, hull(ABOMINATION,
                    { prefersStandoff: true, runsAwayWhenOutOfAmmo: true }, {
                        [RAILGUN + '-outfit']: 1, [MISSILE_OUTFIT]: 4,
                        [MISSILES]: 1000, [CHAINGUN + '-outfit']: 1,
                    }, { physics: {
                        ...getDefaultShipData().physics, speed: 157.5,
                        acceleration: 76.5, turnRate: 2.356,
                    } }));
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                const ship = await addShip('abom', ABOMINATION, -100, 0, US,
                    { aiType: 4 });
                world.step();
                const states = ship.components.get(WeaponsStateComponent)!;
                expect(states.get(CHAINGUN)?.reach).toBeCloseTo(180, 6);
                const band = standoffBand(states, 157.5, false,
                    ship.components.get(OutfitsStateComponent))!;
                expect(band.near)
                    .toBeCloseTo(STANDOFF_RETREAT_SECONDS * 157.5, 6);
                expect(band.far).toBeCloseTo(STANDOFF_REACH_FRACTION * 2200, 0);
                // Provoked from beside its target, it backs off to about
                // 3.7 s of its speed (583 px), not to the chaingun's 193.
                runFor(world, 30);
                const ranges: number[] = [];
                runFor(world, 10, () => ranges.push(range(world, 'abom')));
                const context = `${Math.round(Math.min(...ranges))}-${
                    Math.round(Math.max(...ranges))}`;
                expect(npcOf(world, 'abom')?.mode).withContext(context)
                    .toBe('attack');
                expect(Math.min(...ranges)).withContext(context)
                    .toBeGreaterThan(500);
            });

        it('fires a weapon whenever its target is inside that weapon\'s own '
            + 'reach, past 1,200 px too (reference ammohold: the 3,300 px '
            + 'missile disc fired from 1,800 px)', async () => {
                const { world, gameData, addShip } = await hullWorld();
                gameData.data.Weapon.map.set(LONG_MISSILE, weapon(LONG_MISSILE,
                    { guidance: 'guided', shotDuration: 3000,
                        physics: { ...getDefaultProjectileWeaponData().physics,
                            speed: 1100 } } as Partial<WeaponData>));
                gameData.data.Outfit.map.set(LONG_MISSILE_OUTFIT,
                    outfit(LONG_MISSILE_OUTFIT,
                        { weapons: { [LONG_MISSILE]: 1 } }));
                gameData.data.Ship.map.set(STANDOFF_LONG, hull(STANDOFF_LONG,
                    { prefersStandoff: true },
                    { [LONG_MISSILE_OUTFIT]: 1, [BLASTER_OUTFIT]: 1 }));
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                const ship = await addShip('disc', STANDOFF_LONG, -1800, 0, US,
                    { aiType: 3 });
                let missile = false;
                let blaster = false;
                runFor(world, 20, () => {
                    const states = ship.components.get(WeaponsStateComponent);
                    missile ||= states?.get(LONG_MISSILE)?.firing ?? false;
                    blaster ||= states?.get(BLASTER)?.firing ?? false;
                });
                expect(npcOf(world, 'disc')?.mode).toBe('attack');
                // It held out there (inside 0.9 x 3,300)...
                expect(range(world, 'disc')).toBeGreaterThan(1700);
                // ...and fired the missile, never the 355 px blaster.
                expect(missile).toBeTrue();
                expect(blaster).toBeFalse();
            });

        it('a weapon\'s synced state carries its submunitions\' reach '
            + '(subReach), and a hull holds within it', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                const ship = await addShip('nanites', STANDOFF_NANITES, -900, 0,
                    US, { aiType: 3 });
                runFor(world, 1);
                const state = ship.components.get(WeaponsStateComponent)
                    ?.get(NANITES);
                expect(state?.reach).toBeCloseTo(187.5, 6);
                expect(state?.subReach).toBeCloseTo(187.5 + 2250, 6);
                // 900 px out, inside 0.9 x 2,437.5: it stays (the reference
                // disc with the stock Nanites held 900-960 px).
                const ranges: number[] = [];
                runFor(world, 30, () => ranges.push(range(world, 'nanites')));
                expect(Math.min(...ranges)).toBeGreaterThan(850);
                expect(Math.max(...ranges)).toBeLessThan(950);
            });

        it('shot from close by, backs off to its retreat distance and holds '
            + 'still there; the control closes in', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                await addShip('standoff', STANDOFF, -100, 0, US,
                    { aiType: 3 });
                await addShip('control', CONTROL, 1200, 0, US, { aiType: 3 });
                let controlClosest = Infinity;
                let retreatSpeed = 0;
                let tick = 0;
                runFor(world, 30, () => {
                    controlClosest = Math.min(controlClosest,
                        range(world, 'control'));
                    if (++tick <= 4 * 60) {
                        retreatSpeed = Math.max(retreatSpeed,
                            speedOf(world, 'standoff'));
                    }
                });
                // It flew off at top speed, not at a holding crawl.
                expect(retreatSpeed).toBeGreaterThan(0.8 * SPEED);
                expect(npcOf(world, 'standoff')?.mode).toBe('attack');
                const ranges: number[] = [];
                const speeds: number[] = [];
                runFor(world, 20, () => {
                    ranges.push(range(world, 'standoff'));
                    speeds.push(speedOf(world, 'standoff'));
                });
                expect(Math.min(...ranges))
                    .toBeGreaterThan(band.near - 2 * STANDOFF_HULL_BAND);
                expect(Math.max(...ranges))
                    .toBeLessThan(band.near + 2 * STANDOFF_HULL_BAND);
                expect(Math.max(...speeds)).toBeLessThan(0.5 * SPEED);
                expect(controlClosest).toBeLessThan(300);
            });

        it('within its band it holds where it is (the disc already 900 px '
            + 'out when shot stayed there)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                await addShip('standoff', STANDOFF, -900, 0, US,
                    { aiType: 3 });
                const ranges: number[] = [];
                runFor(world, 30, () => ranges.push(range(world, 'standoff')));
                expect(npcOf(world, 'standoff')?.mode).toBe('attack');
                expect(Math.min(...ranges)).toBeGreaterThan(850);
                expect(Math.max(...ranges)).toBeLessThan(950);
            });

        it('beyond its band it crawls in (the Krypt Pod: 4-5 px/s) and holds '
            + 'at 0.9 of its reach; one with only a 150 px gun makes passes',
            async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                // 400 px out with a 187.5 px turret: 231 px to crawl.
                await addShip('pod', STANDOFF_POD, -400, 0, US,
                    { aiType: 3 });
                await addShip('short', STANDOFF_SHORT, 1200, 0, US,
                    { aiType: 3 });
                const podHold = STANDOFF_REACH_FRACTION * 187.5;
                // 20 s in: crawling, not there yet (it would be at top speed).
                runFor(world, 20);
                expect(range(world, 'pod')).toBeGreaterThan(podHold + 60);
                expect(range(world, 'pod')).toBeLessThan(400 - 40);
                runFor(world, 50);
                const pod: number[] = [];
                const short: number[] = [];
                runFor(world, 20, () => {
                    pod.push(range(world, 'pod'));
                    short.push(range(world, 'short'));
                });
                expect(Math.min(...pod))
                    .withContext(`${Math.min(...pod)}-${Math.max(...pod)}`)
                    .toBeGreaterThan(podHold - 60);
                expect(Math.max(...pod)).toBeLessThan(podHold + 60);
                expect(npcOf(world, 'short')?.mode).toBe('attack');
                // Passes: through the target and back out.
                expect(Math.min(...short)).toBeLessThan(100);
                expect(Math.max(...short)).toBeGreaterThan(200);
            });

        it('one that does not swarm flies in from beyond its band at top '
            + 'speed, not at a crawl, and holds at 0.7 of its reach (the '
            + 'Vell-os Javelin came back from 950 px to about 210 px at '
            + 'speed; NovaJS crawled it in at 4.5 px/s from 1,300 px, its '
            + 'beams firing at nothing)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                await addShip('javelin', STANDOFF_JAVELIN, -1000, 0, US,
                    { aiType: 3 });
                const hold = STANDOFF_APPROACH_FRACTION * 340;
                let fastest = 0;
                runFor(world, 10, () => {
                    fastest = Math.max(fastest, speedOf(world, 'javelin'));
                });
                expect(npcOf(world, 'javelin')?.mode).toBe('attack');
                expect(fastest).toBeGreaterThan(0.8 * SPEED);
                const ranges: number[] = [];
                runFor(world, 20, () => ranges.push(range(world, 'javelin')));
                expect(Math.min(...ranges))
                    .withContext(`${Math.min(...ranges)}-${Math.max(...ranges)}`)
                    .toBeGreaterThan(hold - 2 * STANDOFF_HULL_BAND);
                expect(Math.max(...ranges))
                    .toBeLessThan(hold + 2 * STANDOFF_HULL_BAND);
                // Inside the turret's 340 px.
                expect(Math.max(...ranges)).toBeLessThan(340);
            });

        it('a short-reach hull shot from close by backs off to 0.7 of its '
            + 'reach, not its 3.7 s of top speed, and holds', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                await addShip('javelin', STANDOFF_JAVELIN, -60, 0, US,
                    { aiType: 3 });
                const hold = STANDOFF_APPROACH_FRACTION * 340;
                runFor(world, 10);
                const ranges: number[] = [];
                runFor(world, 20, () => ranges.push(range(world, 'javelin')));
                expect(Math.min(...ranges))
                    .withContext(`${Math.min(...ranges)}-${Math.max(...ranges)}`)
                    .toBeGreaterThan(hold - 2 * STANDOFF_HULL_BAND);
                expect(Math.max(...ranges))
                    .toBeLessThan(hold + 2 * STANDOFF_HULL_BAND);
            });

        it('an INERTIAL long-gun hull from beyond its band flies in to its '
            + 'retreat distance, not at a crawl', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                // 1,500 px out, past its 1,080 px band: in to 370 px.
                await addShip('standoff', STANDOFF, -1500, 0, US,
                    { aiType: 3 });
                runFor(world, 30);
                const ranges: number[] = [];
                runFor(world, 20, () => ranges.push(range(world, 'standoff')));
                expect(Math.max(...ranges))
                    .withContext(`${Math.min(...ranges)}-${Math.max(...ranges)}`)
                    .toBeLessThan(band.near + 3 * STANDOFF_HULL_BAND);
                expect(Math.min(...ranges))
                    .toBeGreaterThan(band.near - 3 * STANDOFF_HULL_BAND);
            });

        /** Degrees the ship's nose turns through, and the share of samples
         * with its nose within `tolerance` rad of the enemy at the origin. */
        function noseLog(world: World, uuid: string) {
            let turned = 0;
            let previous: Angle | undefined;
            let onTarget = 0;
            let samples = 0;
            return {
                sample() {
                    const movement = world.entities.get(uuid)!.components
                        .get(MovementStateComponent)!;
                    const rotation = Angle.fromAngleLike(movement.rotation);
                    if (previous) {
                        turned += Math.abs(rotation.distanceTo(previous).angle);
                    }
                    previous = rotation;
                    const toEnemy = new Position(0, 0)
                        .subtract(movement.position);
                    samples++;
                    if (Math.abs(rotation.distanceTo(toEnemy.angle).angle)
                        < 0.25) {
                        onTarget++;
                    }
                },
                get turnedDegrees() { return turned * 180 / Math.PI; },
                get onTargetShare() { return onTarget / samples; },
            };
        }

        it('an INERTIAL swarming hull creeps in and holds nose on, without '
            + 'spinning (the Striker spun on the spot, firing; 2026-11-30)',
            async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                // 1,500 px out, 420 px past its 1,080 px hold: the creep
                // (only a swarming hull creeps).
                await addShip('standoff', STANDOFF_SWARM, -1500, 0, US,
                    { aiType: 3 });
                runFor(world, 3);
                const nose = noseLog(world, 'standoff');
                const ranges: number[] = [];
                runFor(world, 60, () => {
                    nose.sample();
                    ranges.push(range(world, 'standoff'));
                });
                // Before: the creep's single-tick burns flipped the steering
                // error round, and the nose chased it, turning through
                // thousands of degrees a minute.
                expect(nose.turnedDegrees).toBeLessThan(90);
                expect(nose.onTargetShare).toBeGreaterThan(0.95);
                // Crept in, and not past its hold.
                expect(ranges[ranges.length - 1]!).toBeLessThan(1500 - 150);
                expect(Math.min(...ranges))
                    .toBeGreaterThan(band.far - 2 * STANDOFF_HULL_BAND);
            });

        it('an INERTIAL hull pushed while it holds stops the drift nose on',
            async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 0, 0, THEM);
                const ship = await addShip('standoff', STANDOFF, -900, 0, US,
                    { aiType: 3 });
                runFor(world, 3);
                const nose = noseLog(world, 'standoff');
                // A knock straight out (a hit from the target), then one
                // across: neither is a reason to turn its back.
                for (const push of [new Vector(-12, 0), new Vector(0, 12)]) {
                    const movement = ship.components
                        .get(MovementStateComponent)!;
                    movement.velocity = Vector.fromVectorLike(
                        movement.velocity).add(push);
                    runFor(world, 10, () => nose.sample());
                }
                expect(speedOf(world, 'standoff')).toBeLessThan(5);
                expect(nose.onTargetShare).toBeGreaterThan(0.8);
                expect(nose.turnedDegrees).toBeLessThan(270);
            });
    });

    describe('NPC cloaking (shïp Flags2 0x0800)', () => {
        const trader = (over: Partial<NpcState>): NpcState =>
            ({ aiType: 1, ...over });

        it('a trader is cloaked travelling, parked and departing; visible '
            + 'just after a stay', () => {
                expect(npcCloaksWhileFlying(trader({ mode: 'travel' }), 0))
                    .toBeTrue();
                expect(npcCloaksWhileFlying(
                    trader({ mode: 'dwell', until: 5000 }), 1000)).toBeTrue();
                const after = trader({ mode: 'travel', until: 5000 });
                expect(npcCloaksWhileFlying(after, 5000)).toBeFalse();
                expect(npcCloaksWhileFlying(after,
                    5000 + NPC_CLOAK_REVEAL_AFTER_STAY_MS - 1)).toBeFalse();
                expect(npcCloaksWhileFlying(after,
                    5000 + NPC_CLOAK_REVEAL_AFTER_STAY_MS)).toBeTrue();
                expect(npcCloaksWhileFlying(trader({ mode: 'depart' }), 0))
                    .toBeTrue();
            });

        it('never fighting, fleeing or under attack', () => {
            for (const mode of ['flee', 'attack', 'mine'] as const) {
                expect(npcCloaksWhileFlying(trader({ mode }), 0))
                    .withContext(mode).toBeFalse();
            }
            expect(npcCloaksWhileFlying(
                trader({ mode: 'travel', aggressor: 'x' }), 0)).toBeFalse();
            expect(npcCloaksWhileFlying(
                trader({ mode: undefined }), 0)).toBeFalse();
            for (const aiType of [3, 4]) {
                for (const mode of ['attack', 'flee', 'board'] as const) {
                    expect(npcCloaksWhileFlying({ aiType, mode }, 0))
                        .withContext(`AI ${aiType} ${mode}`).toBeFalse();
                }
                expect(npcCloaksWhileFlying(
                    { aiType, mode: 'patrol', aggressor: 'x' }, 0))
                    .toBeFalse();
            }
        });

        it('a warship or interceptor is cloaked patrolling and leaving '
            + '(wraithcloak)', () => {
            for (const aiType of [3, 4]) {
                for (const mode of ['patrol', 'depart', 'gate'] as const) {
                    expect(npcCloaksWhileFlying({ aiType, mode }, 0))
                        .withContext(`AI ${aiType} ${mode}`).toBeTrue();
                }
            }
        });

        it('an interceptor buzzing a ship shows on it and while it sits '
            + 'by it (wraithcloak)', () => {
            const scan = (over: Partial<NpcState>): NpcState =>
                ({ aiType: 4, mode: 'scan', scanTarget: 'p', ...over });
            expect(npcCloaksWhileFlying(scan({}), 0, 500)).toBeTrue();
            expect(npcCloaksWhileFlying(scan({}), 0, undefined)).toBeTrue();
            expect(npcCloaksWhileFlying(scan({}), 0,
                NPC_CLOAK_SCAN_REVEAL + 1)).toBeTrue();
            expect(npcCloaksWhileFlying(scan({}), 0, NPC_CLOAK_SCAN_REVEAL))
                .toBeFalse();
            expect(npcCloaksWhileFlying(scan({ scanSatOn: 'p' }), 0, 120))
                .toBeFalse();
            expect(npcCloaksWhileFlying(scan({ scanSatOn: 'q' }), 0, 120))
                .toBeTrue();
        });

        it('engages a draining cloak only with the resource well up', () => {
            const draining = { ...decodeCloakModVal(0x0800), canCloak: true };
            const free = { ...decodeCloakModVal(0x0002), canCloak: true };
            const stat = (fraction: number) =>
                ({ current: fraction * 100, max: 100 });
            expect(cloakSustainable(free, undefined, undefined)).toBeTrue();
            expect(cloakSustainable(draining,
                stat(NPC_CLOAK_RESUME_FRACTION + 0.01), undefined)).toBeTrue();
            expect(cloakSustainable(draining,
                stat(NPC_CLOAK_RESUME_FRACTION), undefined)).toBeFalse();
        });

        it('a trader flies cloaked, shows as it leaves a stellar, and is '
            + 'never cloaked without a device (C1)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('cloaker', CLOAKER, -1200, 0, US, { aiType: 1 });
                await addShip('plain', CLOAKER_NO_DEVICE, -1200, 50, US,
                    { aiType: 1 });
                const seen = new Map<string, boolean>();
                let revealedAfterStay = false;
                let cloakedTravelling = false;
                let plainCloaked = false;
                runFor(world, 60, () => {
                    // A trader makes one stop and then jumps out (wave 15),
                    // so either ship may be gone before the minute is up.
                    const ship = world.entities.get('cloaker');
                    const npc = ship?.components.get(NpcComponent);
                    if (ship && npc) {
                        const cloaked = ship.components
                            .get(CloakActiveComponent)?.active === true;
                        seen.set(`${npc.mode}:${cloaked}`, true);
                        if (npc.mode === 'travel' && npc.until === undefined) {
                            cloakedTravelling ||= cloaked;
                        }
                        // Pulling away after the stay: now 'depart' (one
                        // stop per visit), or 'travel' for a held ship.
                        if ((npc.mode === 'travel' || npc.mode === 'depart')
                            && npc.until !== undefined
                            && now(world) < npc.until + 1000) {
                            revealedAfterStay ||= !cloaked;
                        }
                    }
                    plainCloaked ||= world.entities.get('plain')?.components
                        .get(CloakActiveComponent)?.active === true;
                });
                expect(cloakedTravelling).toBeTrue();
                expect(seen.get('dwell:true')).toBeTrue();
                expect(seen.get('dwell:false')).toBeUndefined();
                expect(revealedAfterStay).toBeTrue();
                expect(plainCloaked).toBeFalse();
            });

        it('a cloaking trader drops its cloak to run when attacked',
            async () => {
                const { world, addShip } = await hullWorld();
                await addShip('cloaker', CLOAKER, -1200, 0, US, { aiType: 1 });
                runFor(world, 3);
                const ship = world.entities.get('cloaker')!;
                expect(ship.components.get(CloakActiveComponent)?.active)
                    .toBeTrue();
                await addShip('raider', CONTROL, -1000, 0, THEM);
                ship.components.get(NpcComponent)!.aggressor = 'raider';
                runFor(world, 2);
                expect(ship.components.get(NpcComponent)!.mode).toBe('flee');
                expect(ship.components.get(CloakActiveComponent)?.active)
                    .toBeFalse();
            });

        it('a 0x0800 warship and interceptor with nobody to fight patrol '
            + 'cloaked (wraithcloak)', async () => {
                const { world, addShip } = await hullWorld();
                const warship = await addShip('warship', ARMED_CLOAKER, 0, 0,
                    US, { aiType: 3 });
                const interceptor = await addShip('interceptor',
                    ARMED_CLOAKER, 0, 300, US, { aiType: 4 });
                let samples = 0;
                let cloaked = 0;
                runFor(world, 3);
                runFor(world, 20, () => {
                    for (const ship of [warship, interceptor]) {
                        samples++;
                        cloaked += ship.components.get(CloakActiveComponent)
                            ?.active === true ? 1 : 0;
                    }
                });
                expect(npcOf(world, 'warship')?.mode).toBe('patrol');
                expect(npcOf(world, 'interceptor')?.mode).toBe('patrol');
                expect(cloaked).toBe(samples);
            });

        it('a 0x0100 warship hides through its burst reloads; its control '
            + 'stays drawn (wraithcloak)', async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 300, 0, THEM);
                const ship = await addShip('burster', BURST_CLOAKER, 0, 0, US,
                    { aiType: 3 });
                const control = await addShip('control', BURST_CONTROL,
                    0, 60, US, { aiType: 3 });
                let attacking = 0;
                let hidden = 0;
                let controlHidden = 0;
                runFor(world, 20, () => {
                    if (npcOf(world, 'burster')?.mode !== 'attack') {
                        return;
                    }
                    attacking++;
                    hidden += ship.components.get(CloakActiveComponent)
                        ?.active === true ? 1 : 0;
                    controlHidden += control.components
                        .get(CloakActiveComponent)?.active === true ? 1 : 0;
                });
                expect(attacking).toBeGreaterThan(0);
                // (Hidden at all means it fired: only a burst reload hides
                // it.) Two 0.3 s shots, then 3 s hidden: hidden most of the
                // attack, but not all of it (it shows to fire).
                expect(hidden / attacking).toBeGreaterThan(0.5);
                expect(hidden).toBeLessThan(attacking);
                expect(controlHidden).toBe(0);
            });

        it('a 0x0200 trader flies drawn, and cloaks to run when attacked '
            + '(wraithcloak)', async () => {
                const { world, addShip } = await hullWorld();
                const ship = await addShip('runner', RUNNER, -1200, 0, US,
                    { aiType: 1 });
                runFor(world, 3);
                expect(npcOf(world, 'runner')!.mode).not.toBe('flee');
                expect(ship.components.get(CloakActiveComponent)?.active)
                    .not.toBeTrue();
                await addShip('raider', CONTROL, -1000, 0, THEM);
                ship.components.get(NpcComponent)!.aggressor = 'raider';
                runFor(world, 2);
                expect(npcOf(world, 'runner')!.mode).toBe('flee');
                expect(ship.components.get(CloakActiveComponent)?.active)
                    .toBeTrue();
            });

        it('a 0x0100 cloak restored mid-burst-reload into a world with a '
            + 'COLD weapon cache matches the warm world (determinism)',
            async () => {
                const { world, addShip } = await hullWorld();
                await addShip('enemy', TARGET_HULL, 300, 0, THEM);
                const ship = await addShip('burster', BURST_CLOAKER, 0, 0, US,
                    { aiType: 3 });
                const cloaked = (w: World) => w.entities.get('burster')
                    ?.components.get(CloakActiveComponent)?.active === true;
                // Into its first burst reload.
                const end = now(world) + 20000;
                while (now(world) < end && !cloaked(world)) {
                    world.step();
                }
                expect(cloaked(world)).toBeTrue();
                expect(ship.components.get(WeaponsComponent)!
                    .get(BURST_GUN).reloadingBurst).toBeTrue();
                const snapshot = snapshotWorld(world);
                // A late joiner / restored peer: a fresh world that never
                // staged the gun, so its weapon cache is stone cold.
                const cold = (await hullWorld()).world;
                expect(cold.resources.get(WeaponEntries)!
                    .getCached(BURST_GUN)).toBeUndefined();
                restoreWorld(cold, snapshot, deriveEntityComponents);
                // The 0x0100 read on both peers, and the cloak decision it
                // feeds (updateNpcCloak, as NpcSteeringSystem runs it),
                // taken on the restored entity. (The cold world is not
                // stepped: its shots in flight are unstaged, which the
                // sim refuses outright, #345.)
                const at = now(world);
                const reading = (w: World) => w.resources
                    .get(BurstReloadingResource)!(w.entities.get('burster')!,
                        at);
                expect(reading(world)).toBeTrue();
                expect(reading(cold)).toBe(reading(world));
                const restored = cold.entities.get('burster')!;
                const coldNpc = restored.components.get(NpcComponent)!;
                updateNpcCloak(restored, coldNpc, at, undefined, undefined,
                    id => cold.entities.get(id),
                    cold.resources.get(BurstReloadingResource));
                expect(cloaked(cold)).toBeTrue();
            });

        it('a hostile 0x0800 warship attacks uncloaked (C1)', async () => {
            const { world, addShip } = await hullWorld();
            await addShip('enemy', TARGET_HULL, 400, 0, THEM);
            const ship = await addShip('wraith', ARMED_CLOAKER, 0, 0, US,
                { aiType: 3 });
            let attacked = false;
            let cloaked = false;
            runFor(world, 10, () => {
                attacked ||= npcOf(world, 'wraith')?.mode === 'attack';
                cloaked ||= ship.components.get(CloakActiveComponent)?.active
                    === true;
            });
            expect(attacked).toBeTrue();
            expect(cloaked).toBeFalse();
        });
    });

    it('replays identically after a rollback', async () => {
        const { world, addShip } = await hullWorld();
        await addShip('enemy', TARGET_HULL, 900, 0, THEM);
        await addShip('raider', MISSILE_ONLY, 0, 0, US, { aiType: 3 });
        await addShip('burner', BURNER, -300, 200, US, { aiType: 3 });
        await addShip('cloaker', CLOAKER, -1200, 0, US, { aiType: 1 });
        world.step();
        const before = snapshotWorld(world);
        const record = () => {
            const hashes: string[] = [];
            for (let i = 0; i < 1800; i++) {
                world.step();
                hashes.push(hashWorld(world).hash);
            }
            return {
                hashes,
                raider: npcOf(world, 'raider')?.mode ?? 'gone',
                cloaked: world.entities.get('cloaker')?.components
                    .get(CloakActiveComponent)?.active,
                shield: world.entities.get('enemy')?.components
                    .get(ShieldComponent)?.current,
                armor: world.entities.get('enemy')?.components
                    .get(ArmorComponent)?.current,
                target: world.entities.get('burner')?.components
                    .get(TargetComponent)?.target,
            };
        };
        const first = record();
        restoreWorld(world, before, deriveEntityComponents);
        expect(record()).toEqual(first);
        const policies = world.resources.get(SnapshotPoliciesResource)!;
        expect([...policies.unhandled]).toEqual([]);
    });
});

describe('NPC fire discipline (Matthew, 2026-11-30: "fire randomly in all '
    + 'directions")', () => {
    it('a fixed gun fires only with the nose on the target, never while '
        + 'the hull is still turning onto it', async () => {
            const { world, addShip } = await hullWorld();
            await addShip('enemy', TARGET_HULL, 0, 0, THEM);
            // Nose along -y (Angle 0), the enemy along +x: 90° to turn.
            const ship = await addShip('control', CONTROL, -600, 0, US,
                { aiType: 3 });
            let offWhileFiring = 0;
            let fired = 0;
            let before = Infinity;
            runFor(world, 10, () => {
                const movement = ship.components.get(MovementStateComponent)!;
                const gun = ship.components.get(WeaponsStateComponent)
                    ?.get(GUN);
                const toEnemy = new Position(0, 0).subtract(movement.position);
                const off = Math.abs(Angle.fromAngleLike(movement.rotation)
                    .distanceTo(toEnemy.angle).angle);
                if (gun?.firing) {
                    fired++;
                    // The trigger is set mid-step, between this sample
                    // and the last (the hull turns and moves after it).
                    offWhileFiring = Math.max(offWhileFiring,
                        Math.min(before, off));
                }
                before = off;
            });
            expect(npcOf(world, 'control')?.mode).toBe('attack');
            expect(fired).toBeGreaterThan(0);
            expect(offWhileFiring).toBeLessThanOrEqual(NPC_FIXED_AIM_TOLERANCE);
        });
});
