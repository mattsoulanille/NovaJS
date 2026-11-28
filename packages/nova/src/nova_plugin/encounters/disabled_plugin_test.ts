import 'jasmine';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getIntegrationGameData, getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { CloakActiveComponent } from '../ship/index.js';
import {
    deriveRepair,
    DisabledComponent,
    disabledCoastSpeed,
    DISABLED_COAST_TIME_CONSTANT_S,
    DISABLED_REST_SPEED,
    isBelowDisableThreshold,
    OUTFIT_REPAIR_DELAY_MAX_MS,
    OUTFIT_REPAIR_DELAY_MIN_MS,
    RepairComponent,
    repairedArmor,
    REPAIR_MARGIN_FRACTION,
    rollRepairTime,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { ShipDisabledEvent, ShipRepairedEvent } from './disabled_plugin.js';
import { SourceComponent } from '../combat/index.js';
import { ArmorComponent, FuelComponent, ShieldComponent } from '../ship/index.js';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import {
    FormationComponent, formationSlotPosition, formationSpacing,
} from '../npc/index.js';
import { OutfitsState, OutfitsStateComponent } from '../ship/index.js';
import { ControlledByComponent, ShipControlEvent, ShipControlStateComponent } from '../player/index.js';
import { ShipDataComponent, ShipPhysicsComponent } from '../ship/index.js';
import { PlayerSoundEvent } from '../core/index.js';
import { Stat } from '../core/index.js';

/** A gameData stub exposing only Outfit.getCached. */
function mockGameData(outfits: { [id: string]: OutfitData | undefined }) {
    return { data: { Outfit: { getCached: (id: string) => outfits[id] } } } as any;
}

/**
 * The coast (reference "A disabled ship's coast, wave 25"): the original's
 * trader, hit at 34.4 px/s, slowed as v = 34.4 e^(-t / 3.74 s) and came
 * to rest about 12 s and 125 px after the hit. Stepped here at the sim's
 * 60 Hz from the fitted start speed.
 */
describe('the disabled coast (exponential drag)', () => {
    const DT = 1 / 60;
    /** Speed at each whole step and the distance covered, from v0. */
    function coast(v0: number) {
        const speeds = [v0];
        let distance = 0;
        let v = v0;
        while (v > 0 && speeds.length < 60 * 120) {
            v = disabledCoastSpeed(v, DT);
            distance += v * DT;
            speeds.push(v);
        }
        return { speeds, distance, restS: (speeds.length - 1) * DT };
    }

    it('is a constant factor a step: about x0.991 per 1/30 s', () => {
        expect(DISABLED_COAST_TIME_CONSTANT_S).toBe(3.74);
        expect(disabledCoastSpeed(100, 1 / 30) / 100)
            .toBeCloseTo(0.9911, 4);
        // Two 1/60 s steps are one 1/30 s tick.
        expect(disabledCoastSpeed(disabledCoastSpeed(100, DT), DT))
            .toBeCloseTo(disabledCoastSpeed(100, 1 / 30), 10);
        // About 23% lost a second, whatever the speed.
        for (const v of [20, 300]) {
            expect(disabledCoastSpeed(v, 1) / v).toBeCloseTo(0.765, 3);
        }
        // A zero step (a fresh world's first) changes nothing.
        expect(disabledCoastSpeed(34.4, 0)).toBe(34.4);
    });

    it('follows the measured track and rests at about 12 s, 125 px',
        () => {
            const { speeds, distance, restS } = coast(34.4);
            // The original's 0.6 s differences (px/s) at these times,
            // within the track's own scatter.
            const measured: [number, number][] = [
                [1.8, 21.3], [3.0, 14.9], [4.2, 11.1], [5.4, 7.0],
                [6.6, 5.6], [7.8, 4.7]];
            for (const [t, v] of measured) {
                expect(Math.abs(speeds[Math.round(t * 60)] - v))
                    .withContext(`t ${t}`).toBeLessThan(2);
            }
            expect(restS).toBeGreaterThan(11.5);
            expect(restS).toBeLessThan(12.5);
            expect(distance).toBeGreaterThan(115);
            expect(distance).toBeLessThan(130);
        });

    it('snaps to rest below DISABLED_REST_SPEED, never creeping', () => {
        expect(DISABLED_REST_SPEED).toBe(1.4);
        expect(disabledCoastSpeed(1.4, DT)).toBe(0);
        expect(disabledCoastSpeed(1.405, DT)).toBe(0);
        expect(disabledCoastSpeed(1.5, DT)).toBeGreaterThan(1.4);
        // A fast hull drifts on far longer (GUESS: one tau for every
        // hull): 300 px/s rests after about 20 s and 1,100 px.
        const fast = coast(300);
        expect(fast.restS).toBeGreaterThan(19);
        expect(fast.restS).toBeLessThan(21);
        expect(fast.distance).toBeGreaterThan(1050);
        expect(fast.distance).toBeLessThan(1150);
    });
});

describe('disable threshold helpers', () => {
    it('detects the threshold crossing', () => {
        const armor = { current: 331, max: 1000 };
        expect(isBelowDisableThreshold(armor, 0.33)).toBeFalse();
        armor.current = 330;
        expect(isBelowDisableThreshold(armor, 0.33)).toBeTrue();
        // The same armor is fine for a 10%-threshold ship.
        expect(isBelowDisableThreshold(armor, 0.10)).toBeFalse();
        armor.current = 100;
        expect(isBelowDisableThreshold(armor, 0.10)).toBeTrue();
    });

    it('never disables a ship with no armor stat', () => {
        expect(isBelowDisableThreshold({ current: 0, max: 0 }, 0.33))
            .toBeFalse();
    });

    it('repairs to slightly above the threshold, capped at max', () => {
        expect(repairedArmor(1000, 0.33))
            .toBeCloseTo((0.33 + REPAIR_MARGIN_FRACTION) * 1000, 9);
        expect(isBelowDisableThreshold(
            { current: repairedArmor(1000, 0.33), max: 1000 }, 0.33))
            .toBeFalse();
        // A margin that would exceed max armor is capped.
        expect(repairedArmor(10, 0.995)).toEqual(10);
    });

    it('repairs to just over a third (reference wave 38 A10: 33.8%)', () => {
        // Repair Droids lifted the bar to 51 of 151 px, the first pixel
        // over the one-third line; 43% (the old 10% margin) was too high.
        const repaired = repairedArmor(2500, 0.33) / 2500;
        expect(repaired).toBeGreaterThan(0.33);
        expect(repaired).toBeLessThan(0.35);
    });

    it('rolls repair times only for a repair outfit, inside its window '
        + '(#383: no inherent player repair)', () => {
        const outfit = rollRepairTime(1000, true, () => 0.5)!;
        expect(outfit).toBeGreaterThanOrEqual(1000 + OUTFIT_REPAIR_DELAY_MIN_MS);
        expect(outfit).toBeLessThan(1000 + OUTFIT_REPAIR_DELAY_MAX_MS);

        // No outfit: no self-repair, and no draw is spent.
        let draws = 0;
        expect(rollRepairTime(1000, false, () => { draws++; return 0.5; }))
            .toBeNull();
        expect(draws).toEqual(0);

        // Deterministic: the same draw gives the same time.
        expect(rollRepairTime(1000, true, () => 0.25))
            .toEqual(rollRepairTime(1000, true, () => 0.25));
    });
});

describe('deriveRepair', () => {
    it('finds a repair-system outfit', () => {
        const outfits: OutfitsState = new Map([['r', { count: 1 }]]);
        expect(deriveRepair(outfits, mockGameData({
            r: { ...getDefaultOutfitData(), id: 'r', repairSystem: true },
        }))).toEqual({ hasRepairSystem: true });
    });

    it('ignores zero-count outfits and reports absence', () => {
        const outfits: OutfitsState = new Map([['r', { count: 0 }]]);
        expect(deriveRepair(outfits, mockGameData({
            r: { ...getDefaultOutfitData(), id: 'r', repairSystem: true },
        }))).toEqual({ hasRepairSystem: false });
    });

    it('returns undefined until the outfit data is cached', () => {
        const outfits: OutfitsState = new Map([['missing', { count: 1 }]]);
        expect(deriveRepair(outfits, mockGameData({}))).toBeUndefined();
    });
});

// Real Nova data: the shïp Flags 0x0010 bit splits the fleet into
// 33%-threshold civilians and 10%-threshold warships. Pin one of each
// (plus the ships other specs lean on).
describe('disable thresholds against real Nova data', () => {
    it('pins stock ships to their thresholds', async () => {
        const gameData = await getIntegrationGameData();
        // Shuttle: no flag, disables at 33%.
        expect((await gameData.data.Ship.get('nova:128'))!.disableArmorFraction)
            .toEqual(0.33);
        // Fed Carrier: also a 33% ship.
        expect((await gameData.data.Ship.get('nova:143'))!.disableArmorFraction)
            .toEqual(0.33);
        // Fed Destroyer: Flags 0x0010, disables at 10%.
        expect((await gameData.data.Ship.get('nova:141'))!.disableArmorFraction)
            .toEqual(0.10);
        // Raven: 10% too.
        expect((await gameData.data.Ship.get('nova:164'))!.disableArmorFraction)
            .toEqual(0.10);
    }, 120_000);
});

/**
 * World-level behavior against the real simulation stack. Worlds build
 * with the 'worker' platform (control systems included) in an
 * asteroid-free system with NPC traffic off — a controlled battlefield.
 *
 * Almost everything here runs on the SYNTHETIC scenario: the Wren Skiff
 * is the 33%-threshold hull and the Shrike Ghost (shïp Flags 0x0010) the
 * 10% one. The few specs that need an outfit the scenario has no
 * counterpart for — a stock Afterburner, a ModType 49 repair system —
 * pass `stock: true` and run on the real Nova data, and say so.
 */
describe('ship disabling in a live world', () => {
    const SHIP = 'ship under test';
    /** No shïp Flags 0x0010: disables at 33%, and carries a blaster. */
    const SKIFF = SYNTHETIC.ships.skiff;
    /** shïp Flags 0x0010: disables at 10%. */
    const GHOST = SYNTHETIC.ships.ghost;
    /** The stock hulls the two `stock: true` specs use. */
    const SHUTTLE = 'nova:128';

    async function shipWorld(shipId: string, {
        controlled = false,
        extraOutfits = {} as { [id: string]: number },
        stock = false,
    } = {}) {
        const gameData = stock
            ? await getIntegrationGameData() : await getSyntheticGameData();
        const world = await makeSystem(
            stock ? 'nova:226' : SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        const shipData = (await gameData.data.Ship.get(shipId))!;
        const ship = makeShip(shipData);
        if (controlled) {
            ship.components.set(ControlledByComponent, { peerId: 'a' });
        }
        if (Object.keys(extraOutfits).length > 0) {
            // Seed the outfits state before completion so the derivers
            // (weapons, cloak, repair) all see the extra outfits and
            // the loader stages their data.
            const outfits: OutfitsState = new Map(Object.entries({
                ...shipData.outfits, ...extraOutfits,
            }).map(([id, count]) => [id, { count }]));
            ship.components.set(OutfitsStateComponent, outfits);
        }
        await completeEntity(world, ship);
        world.entities.set(SHIP, ship);
        world.step();
        return { world, ship, gameData };
    }

    function armorOf(ship: Entity): Stat {
        return ship.components.get(ArmorComponent)!;
    }

    function damageToFraction(ship: Entity, fraction: number) {
        const armor = armorOf(ship);
        armor.current = fraction * armor.max;
        const shield = ship.components.get(ShieldComponent);
        if (shield) {
            shield.current = 0;
        }
    }

    function holdControls(world: World, ship: Entity,
        held: { [action: string]: true | 'start' }) {
        ship.components.set(ShipControlStateComponent,
            new Map(Object.entries(held)) as any);
        world.emit(ShipControlEvent, undefined, [SHIP]);
    }

    it('keeps a full-armor hulk disabled, and un-disables it only when '
        + 'the component is deleted (boarding repair)', async () => {
        const { world, ship } = await shipWorld(SKIFF);
        // A spawn-disabled derelict: full armor + shields, hulk flag
        // (Matthew's playtest observation: the original's derelicts read
        // "disabled" yet take a whole hull's worth of shots to destroy).
        ship.components.set(DisabledComponent,
            { repairAt: null, hulk: true });
        world.step();
        world.step();
        // Armor is far above the threshold, but the hulk stays disabled.
        expect(armorOf(ship).current).toBe(armorOf(ship).max);
        expect(ship.components.get(DisabledComponent)).toBeDefined();
        // Boarding repair deletes the component; the ship comes back and
        // stays back (armor was never below the threshold).
        ship.components.delete(DisabledComponent);
        world.step();
        expect(ship.components.get(DisabledComponent)).toBeUndefined();
    });

    it('enters at 33% for a Wren Skiff and NOT at 33% for a Shrike Ghost',
        async () => {
            {
                const { world, ship } = await shipWorld(SKIFF);
                damageToFraction(ship, 0.34);
                world.step();
                expect(ship.components.has(DisabledComponent)).toBeFalse();
                damageToFraction(ship, 0.33);
                world.step();
                expect(ship.components.has(DisabledComponent)).toBeTrue();
            }
            {
                // The Ghost keeps fighting at 33% and disables at 10%.
                const { world, ship } = await shipWorld(GHOST);
                damageToFraction(ship, 0.33);
                world.step();
                expect(ship.components.has(DisabledComponent)).toBeFalse();
                damageToFraction(ship, 0.10);
                world.step();
                expect(ship.components.has(DisabledComponent)).toBeTrue();
            }
        }, 120_000);

    // STAYS ON REAL DATA: the synthetic scenario has no afterburner
    // outfit (no ModType 30/31), so there is nothing there whose fuel
    // burn a disable could suspend.
    it('spends no afterburner fuel while disabled', async () => {
        // The stock Shuttle has no afterburner; fit the stock Afterburner
        // outfit (nova:197, 37 fuel/s) through the real provider path.
        const { world, ship } = await shipWorld(SHUTTLE, {
            stock: true, extraOutfits: { 'nova:197': 1 },
        });
        expect(ship.components.get(ShipPhysicsComponent)!.afterburner)
            .toBeGreaterThan(0);
        const fuel = ship.components.get(FuelComponent)!;
        fuel.current = fuel.max;

        // Enabled: holding afterburner drains fuel (the control reaches
        // EffectiveMovementPhysicsSystem).
        holdControls(world, ship, { afterburner: true });
        world.step();
        const afterEnabledBurn = fuel.current;
        expect(afterEnabledBurn).toBeLessThan(fuel.max);

        // Disabled: DisabledMovementSystem erased the thrust afterwards
        // but the fuel was still being spent up front (shipped bug).
        damageToFraction(ship, 0.2);
        world.step();
        expect(ship.components.has(DisabledComponent)).toBeTrue();
        const beforeDisabledBurn = fuel.current;
        for (let i = 0; i < 30; i++) {
            holdControls(world, ship, { afterburner: true });
            world.step();
        }
        expect(fuel.current).toEqual(beforeDisabledBurn);
    }, 120_000);

    it('suspends thrust and turning, and the ship slows to rest',
        async () => {
            const { world, ship } = await shipWorld(SKIFF);
            const movement = ship.components.get(MovementStateComponent)!;
            movement.velocity = new Vector(100, 0);
            damageToFraction(ship, 0.2);
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeTrue();

            holdControls(world, ship, { accelerate: true, turnRight: true });
            const speedBefore = movement.velocity.length;
            world.step();
            // The control system's writes were erased.
            expect(movement.accelerating).toEqual(0);
            expect(movement.turning).toEqual(0);
            expect(movement.velocity.length).toBeLessThan(speedBefore);

            // The exponential coast: still drifting after 5 s (100 px/s
            // keeps about a quarter of its speed), along its own line...
            for (let i = 0; i < 5 * 60; i++) {
                holdControls(world, ship, { accelerate: true });
                world.step();
            }
            expect(movement.velocity.length).toBeGreaterThan(20);
            expect(movement.velocity.length).toBeLessThan(30);
            expect(movement.velocity.y).toEqual(0);
            // ...and at rest by tau x ln(100 / DISABLED_REST_SPEED), about
            // 16 s (plus slack).
            const restSteps = Math.ceil(DISABLED_COAST_TIME_CONSTANT_S
                * Math.log(100 / DISABLED_REST_SPEED) * 60) + 10;
            for (let i = 5 * 60; i < restSteps; i++) {
                holdControls(world, ship, { accelerate: true });
                world.step();
            }
            expect(movement.velocity.length).toEqual(0);
            expect(ship.components.has(DisabledComponent)).toBeTrue();
        }, 120_000);

    it('suspends weapon fire while disabled', async () => {
        const projectilesFrom = (world: World) => [...world.entities]
            .filter(([, entity]) =>
                entity.components.get(SourceComponent) === SHIP).length;

        // Control case: a healthy skiff firing its primary spawns
        // projectiles once past the initial reload window. (Controlled:
        // the trigger->firing translation only runs for controlled
        // ships, which carry ActiveSecondaryWeapon.)
        {
            const { world, ship } = await shipWorld(SKIFF,
                { controlled: true });
            for (let i = 0; i < 300; i++) {
                holdControls(world, ship, { firePrimary: true });
                world.step();
            }
            expect(projectilesFrom(world)).toBeGreaterThan(0);
        }
        // Disabled: the same trigger-holding spawns nothing.
        {
            const { world, ship } = await shipWorld(SKIFF,
                { controlled: true });
            damageToFraction(ship, 0.2);
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            for (let i = 0; i < 300; i++) {
                holdControls(world, ship, { firePrimary: true });
                world.step();
            }
            expect(projectilesFrom(world)).toEqual(0);
        }
    }, 120_000);

    it('suspends shield/armor/fuel recharge but still clamps', async () => {
        const { world, ship } = await shipWorld(SKIFF);
        const armor = armorOf(ship);
        const shield = ship.components.get(ShieldComponent)!;
        const fuel = ship.components.get(FuelComponent)!;
        expect(shield.recharge).toBeGreaterThan(0);

        damageToFraction(ship, 0.2);
        fuel.current = 10;
        world.step();
        expect(ship.components.has(DisabledComponent)).toBeTrue();

        const armorBefore = armor.current;
        const shieldBefore = shield.current;
        const fuelBefore = fuel.current;
        for (let i = 0; i < 60; i++) {
            world.step();
        }
        expect(armor.current).toEqual(armorBefore);
        expect(shield.current).toEqual(shieldBefore);
        expect(fuel.current).toEqual(fuelBefore);

        // Damage overshoot is still clamped to the stat floor even
        // though the recharge step is suspended.
        shield.current = shield.min - 500;
        world.step();
        expect(shield.current).toEqual(shield.min);
    }, 120_000);

    it('decloaks once on disable and blocks re-cloaking', async () => {
        // The Shadow Cloak: the scenario's ModType 17 cloaking device.
        // CLOAK_OFF_SOUND is a constant in cloak_plugin, not a snd
        // resource lookup, so the sound assertion holds on any data set.
        const { world, ship } = await shipWorld(SKIFF,
            { extraOutfits: { [SYNTHETIC.outfits.cloak]: 1 } });

        let cloakOffSounds = 0;
        world.addSystem(new System({
            name: 'CountCloakOffSounds',
            events: [PlayerSoundEvent],
            args: [PlayerSoundEvent, UUID] as const,
            step(sound) {
                if (sound.id === 'nova:380') {
                    cloakOffSounds++;
                }
            },
        }));

        holdControls(world, ship, { cloak: 'start' });
        world.step();
        expect(ship.components.get(CloakActiveComponent)?.active).toBeTrue();

        damageToFraction(ship, 0.2);
        world.step();
        expect(ship.components.has(DisabledComponent)).toBeTrue();
        expect(ship.components.get(CloakActiveComponent)?.active).toBeFalse();
        expect(cloakOffSounds).toEqual(1);

        // Steps while disabled do not re-emit the decloak.
        for (let i = 0; i < 30; i++) {
            world.step();
        }
        expect(cloakOffSounds).toEqual(1);

        // The cloak toggle is offline while disabled.
        holdControls(world, ship, { cloak: 'start' });
        world.step();
        expect(ship.components.get(CloakActiveComponent)?.active).toBeFalse();
    }, 120_000);

    // STAYS ON REAL DATA: nothing in the synthetic scenario is a ModType
    // 49 repair system, so there is no outfit there to put a ship on the
    // outfit repair schedule.
    it('repairs on the outfit schedule to above the threshold and resumes',
        async () => {
            // nova:437: the stock ModType 49 repair-system outfit.
            const { world, ship } = await shipWorld(SHUTTLE,
                { stock: true, extraOutfits: { 'nova:437': 1 } });
            expect(ship.components.get(RepairComponent))
                .toEqual({ hasRepairSystem: true });

            damageToFraction(ship, 0.2);
            world.step();
            const disabled = ship.components.get(DisabledComponent)!;
            expect(disabled.repairAt).not.toBeNull();

            // Step to just past the rolled repair time.
            const steps = Math.ceil(disabled.repairAt! / (1000 / 60)) + 5;
            for (let i = 0; i < steps; i++) {
                world.step();
            }
            expect(ship.components.has(DisabledComponent)).toBeFalse();
            const armor = armorOf(ship);
            const shipData = ship.components.get(ShipDataComponent)!;
            expect(armor.current).toBeCloseTo(
                repairedArmor(armor.max, shipData.disableArmorFraction), 6);

            // Systems resume: the shield recharges again.
            const shield = ship.components.get(ShieldComponent)!;
            const before = shield.current;
            for (let i = 0; i < 60; i++) {
                world.step();
            }
            expect(shield.current).toBeGreaterThan(before);
        }, 120_000);

    // STAYS ON REAL DATA for the same reason: the outfit repair schedule
    // needs a ModType 49 outfit, which only the stock data has.
    it('rolls the same repair delay for the same seed', async () => {
        const roll = async () => {
            const { world, ship } = await shipWorld(SHUTTLE,
                { stock: true, extraOutfits: { 'nova:437': 1 } });
            damageToFraction(ship, 0.2);
            world.step();
            return ship.components.get(DisabledComponent)!.repairAt;
        };
        const a = await roll();
        const b = await roll();
        expect(a).not.toBeNull();
        expect(a).toEqual(b);
    }, 120_000);

    // #383 (Matthew's ruling, "Remove player auto-repair"): the original
    // never repairs a disabled player on its own (reference "A disabled
    // player (A10), wave 37": 290 s, nobody around, two hulls).
    it('leaves a player-controlled ship with no repair outfit disabled '
        + 'indefinitely (#383)', async () => {
        const { world, ship } = await shipWorld(SKIFF, { controlled: true });
        expect(ship.components.get(RepairComponent))
            .toEqual({ hasRepairSystem: false });
        damageToFraction(ship, 0.2);
        world.step();
        expect(ship.components.get(DisabledComponent)!.repairAt).toBeNull();
        const armorBefore = armorOf(ship).current;
        // 300 s of sim, past the old 20-45 s inherent droid.
        for (let i = 0; i < 300 * 60; i++) {
            world.step();
        }
        expect(ship.components.has(DisabledComponent)).toBeTrue();
        expect(armorOf(ship).current).toEqual(armorBefore);
    }, 120_000);

    // STAYS ON REAL DATA: the repair outfit is stock-only (see above).
    it('repairs a player-controlled ship WITH a repair outfit inside the '
        + 'outfit window (reference wave 38 A10: 10.9 / 25.7 s)', async () => {
        const { world, ship } = await shipWorld(SHUTTLE, {
            stock: true, controlled: true, extraOutfits: { 'nova:437': 1 },
        });
        expect(ship.components.get(RepairComponent))
            .toEqual({ hasRepairSystem: true });
        damageToFraction(ship, 0.2);
        world.step();
        const disabledAt = world.resources.get(TimeResource)!.time;
        const repairAt = ship.components.get(DisabledComponent)!.repairAt!;
        expect(repairAt - disabledAt)
            .toBeGreaterThanOrEqual(OUTFIT_REPAIR_DELAY_MIN_MS);
        expect(repairAt - disabledAt)
            .toBeLessThan(OUTFIT_REPAIR_DELAY_MAX_MS);
        for (let i = 0; i < 31 * 60
            && ship.components.has(DisabledComponent); i++) {
            world.step();
        }
        expect(ship.components.has(DisabledComponent)).toBeFalse();
        const repairedAt = world.resources.get(TimeResource)!.time;
        expect(repairedAt - disabledAt)
            .toBeGreaterThanOrEqual(OUTFIT_REPAIR_DELAY_MIN_MS);
        expect(repairedAt - disabledAt)
            .toBeLessThan(OUTFIT_REPAIR_DELAY_MAX_MS + 100);
    }, 120_000);

    it('tells a player-controlled ship once, at the disable, and an NPC '
        + 'never (reference "A disabled player (A10), wave 37": "Ship '
        + 'disabled.")', async () => {
        for (const controlled of [true, false]) {
            const { world, ship } = await shipWorld(SKIFF, { controlled });
            const told: string[] = [];
            world.addSystem(new System({
                name: 'CountShipDisabled',
                events: [ShipDisabledEvent],
                args: [UUID] as const,
                step(uuid) {
                    told.push(uuid);
                },
            }));
            world.step();
            expect(told).toEqual([]);
            damageToFraction(ship, 0.2);
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            for (let i = 0; i < 30; i++) {
                world.step();
            }
            expect(told).toEqual(controlled ? [SHIP] : []);
        }
    }, 120_000);

    it('tells a player-controlled ship "Propulsion systems repaired." once, '
        + 'at its own repair, and not on an outside repair (reference '
        + 'wave 38 A10)', async () => {
        // The repair outfit is the only self-repair (#383), so stock data.
        const { world, ship } = await shipWorld(SHUTTLE, {
            stock: true, controlled: true, extraOutfits: { 'nova:437': 1 },
        });
        const told: string[] = [];
        world.addSystem(new System({
            name: 'CountShipRepaired',
            events: [ShipRepairedEvent],
            args: [UUID] as const,
            step(uuid) {
                told.push(uuid);
            },
        }));
        damageToFraction(ship, 0.2);
        world.step();
        const repairAt = ship.components.get(DisabledComponent)!.repairAt!;
        const steps = Math.ceil(repairAt / (1000 / 60)) + 5;
        for (let i = 0; i < steps
            && ship.components.has(DisabledComponent); i++) {
            world.step();
        }
        expect(ship.components.has(DisabledComponent)).toBeFalse();
        for (let i = 0; i < 10; i++) {
            world.step();
        }
        expect(told).toEqual([SHIP]);

        // An outside repair (armor lifted above the threshold) says nothing.
        told.length = 0;
        damageToFraction(ship, 0.2);
        world.step();
        expect(ship.components.has(DisabledComponent)).toBeTrue();
        armorOf(ship).current = armorOf(ship).max;
        for (let i = 0; i < 10; i++) {
            world.step();
        }
        expect(ship.components.has(DisabledComponent)).toBeFalse();
        expect(told).toEqual([]);
    }, 120_000);

    it('never repairs a ship in its explosion, even when its repair outfit '
        + 'comes due mid-explosion (Matthew\'s playtest: "Propulsion systems '
        + 'repaired." on a wreck), player and NPC alike', async () => {
        const { DamagedEvent, DeathEvent, ExplodingComponent } =
            await import('../ship/index.js');
        const lethal = {
            shield: 1e6, armor: 1e6, ionization: 0,
            ionizationColor: 0xffffff, passThroughShield: 0, knockback: 0,
        };
        for (const controlled of [true, false]) {
            const { world, ship } = await shipWorld(SHUTTLE, {
                stock: true, controlled, extraOutfits: { 'nova:437': 1 },
            });
            const told: string[] = [];
            const deaths: string[] = [];
            world.addSystem(new System({
                name: 'CountShipRepaired',
                events: [ShipRepairedEvent],
                args: [UUID] as const,
                step(uuid) {
                    told.push(uuid);
                },
            }));
            world.addSystem(new System({
                name: 'CountDeaths',
                events: [DeathEvent],
                args: [UUID] as const,
                step(uuid) {
                    deaths.push(uuid);
                },
            }));
            const time = world.resources.get(TimeResource)!;
            const movement = ship.components.get(MovementStateComponent)!;
            damageToFraction(ship, 0.2);
            world.step();
            const repairAt = ship.components.get(DisabledComponent)!.repairAt!;
            // Adrift until just before the Repair Droids come due...
            while (time.time < repairAt - 200) {
                world.step();
            }
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            // ...then finished off. The shuttle burns for 850 ms, so the
            // repair time falls inside its explosion.
            world.emit(DamagedEvent, { damage: lethal, damager: 'nobody' },
                [SHIP]);
            let sawRepairTimeWhileDying = false;
            for (let i = 0; i < 10 * 60 && deaths.length === 0; i++) {
                holdControls(world, ship, { accelerate: true, turnLeft: true });
                world.step();
                if (deaths.length > 0) {
                    break;
                }
                expect(ship.components.has(ExplodingComponent))
                    .withContext(`tick ${i}`).toBeTrue();
                sawRepairTimeWhileDying ||= time.time >= repairAt;
                // Still a disabled wreck: no repair, no thrust, no turning,
                // and the armor stays at zero.
                expect(ship.components.has(DisabledComponent))
                    .withContext(`tick ${i}`).toBeTrue();
                expect(armorOf(ship).current).withContext(`tick ${i}`)
                    .toBe(0);
                expect(movement.accelerating).toBe(0);
                expect(movement.turning).toBe(0);
            }
            expect(sawRepairTimeWhileDying).toBeTrue();
            expect(deaths).toEqual([SHIP]);
            expect(told).toEqual([]);
            if (controlled) {
                // The respawn is what ends the disable: full armor, back
                // online on the next tick, and still no repair line.
                world.step();
                expect(armorOf(ship).current).toBe(armorOf(ship).max);
                expect(ship.components.has(DisabledComponent)).toBeFalse();
                expect(told).toEqual([]);
            }
        }
    }, 120_000);

    it('a dying ship regenerates nothing, disabled or not (a stellar\'s '
        + 'defence ship is never disabled)', async () => {
        const { DamagedEvent, ExplodingComponent } =
            await import('../ship/index.js');
        const { StellarDefenderComponent } = await import('../ship/index.js');
        // The Heron Warden recharges its armor (5) as well as its shield.
        const { world, ship } = await shipWorld(SYNTHETIC.ships.warden);
        ship.components.set(StellarDefenderComponent, { planet: 'nowhere' });
        const fuel = ship.components.get(FuelComponent)!;
        fuel.current = fuel.max / 2;
        world.emit(DamagedEvent, {
            damage: {
                shield: 1e6, armor: 1e6, ionization: 0,
                ionizationColor: 0xffffff, passThroughShield: 0,
                knockback: 0,
            }, damager: 'nobody',
        }, [SHIP]);
        world.step();
        expect(ship.components.has(ExplodingComponent)).toBeTrue();
        const shield = ship.components.get(ShieldComponent)!;
        const levels = () => [shield.current, armorOf(ship).current,
            fuel.current];
        const atDeath = levels();
        for (let i = 0; i < 30
            && ship.components.has(ExplodingComponent); i++) {
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeFalse();
            expect(levels()).withContext(`tick ${i}`).toEqual(atDeath);
        }
    }, 120_000);

    it('leaves NPCs with no repair outfit stranded', async () => {
        const { world, ship } = await shipWorld(SKIFF);
        damageToFraction(ship, 0.2);
        world.step();
        expect(ship.components.get(DisabledComponent)!.repairAt).toBeNull();
        for (let i = 0; i < 120; i++) {
            world.step();
        }
        expect(ship.components.has(DisabledComponent)).toBeTrue();
    }, 120_000);

    it('re-enables when outside repair lifts armor above the threshold',
        async () => {
            const { world, ship } = await shipWorld(SKIFF);
            damageToFraction(ship, 0.2);
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            armorOf(ship).current = armorOf(ship).max;
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeFalse();
        }, 120_000);

    it('self-destruct kills the ship through the zero-armor death path',
        async () => {
            const { world, ship } = await shipWorld(SKIFF,
                { controlled: true });
            holdControls(world, ship, { selfDestruct: 'start' });
            world.step();
            expect(armorOf(ship).current).toEqual(0);
            // The normal death path: the ship explodes for its
            // deathDelay, then (being player-controlled) respawns with
            // full stats — so after enough steps it is alive, at full
            // armor, and not disabled.
            for (let i = 0; i < 300; i++) {
                world.step();
            }
            expect(world.entities.has(SHIP)).toBeTrue();
            expect(armorOf(ship).current).toEqual(armorOf(ship).max);
            expect(ship.components.has(DisabledComponent)).toBeFalse();
        }, 120_000);

    it('one hit that takes the whole shield and 70% of the armor disables '
        + '(the Kit Disable Gun, 3000 shield / 2100 armor, on a 3000 / 3000 '
        + 'hull: MEASURED, reference "Disabled ships, wave 24"); a second '
        + 'destroys', async () => {
            const { DamagedEvent, ExplodingComponent } =
                await import('../ship/index.js');
            const { world, ship } = await shipWorld(SKIFF);
            const shield = ship.components.get(ShieldComponent)!;
            const armor = armorOf(ship);
            expect(shield.current).toEqual(shield.max);
            // The kit gun against the kit hull, scaled to this hull: the
            // shield half empties the shield exactly, and the armor half
            // lands in the same hit (the shield is not above 0), leaving
            // 30% armor, under the 33% threshold.
            const kitHit = {
                shield: shield.max, armor: 0.7 * armor.max, ionization: 0,
                ionizationColor: 0xffffff, passThroughShield: 0,
                knockback: 0,
            };
            world.emit(DamagedEvent,
                { damage: kitHit, damager: 'nobody' }, [SHIP]);
            world.step();
            expect(armor.current).toBeCloseTo(0.3 * armor.max, 6);
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            expect(ship.components.has(ExplodingComponent)).toBeFalse();
            world.emit(DamagedEvent,
                { damage: kitHit, damager: 'nobody' }, [SHIP]);
            world.step();
            expect(armor.current).toEqual(0);
            expect(ship.components.has(ExplodingComponent)).toBeTrue();
        }, 120_000);

    it('disable-only weapons floor armor above zero; a normal weapon ' +
        'finishes the job', async () => {
            const { DamagedEvent, DISABLE_ONLY_ARMOR_FLOOR, ExplodingComponent } =
                await import('../ship/index.js');
            const ionBarrage = {
                shield: 100_000, armor: 100_000, ionization: 0,
                ionizationColor: 0xffffff, passThroughShield: 0,
                knockback: 0, disableOnly: true,
            };
            const lightBlaster = {
                shield: 0, armor: 5, ionization: 0,
                ionizationColor: 0xffffff, passThroughShield: 1,
                knockback: 0,
            };
            // Both threshold flavors: 33% Wren Skiff and 10% Shrike Ghost.
            for (const shipId of [SKIFF, GHOST]) {
                const { world, ship } = await shipWorld(shipId);
                world.emit(DamagedEvent,
                    { damage: ionBarrage, damager: 'nobody' }, [SHIP]);
                world.step();
                const armor = armorOf(ship);
                // Far below the disable threshold, but never zero.
                expect(armor.current).toEqual(DISABLE_ONLY_ARMOR_FLOOR);
                expect(ship.components.has(DisabledComponent)).toBeTrue();
                expect(ship.components.has(ExplodingComponent)).toBeFalse();
                // More ion fire changes nothing.
                world.emit(DamagedEvent,
                    { damage: ionBarrage, damager: 'nobody' }, [SHIP]);
                world.step();
                expect(armor.current).toEqual(DISABLE_ONLY_ARMOR_FLOOR);
                expect(ship.components.has(ExplodingComponent)).toBeFalse();
                // One tap from a lethal weapon destroys it.
                world.emit(DamagedEvent,
                    { damage: lightBlaster, damager: 'nobody' }, [SHIP]);
                world.step();
                expect(armor.current).toEqual(0);
                expect(ship.components.has(ExplodingComponent)).toBeTrue();
            }
        }, 120_000);

    // STAYS ON REAL DATA: no synthetic wëap sets the disable-only
    // (ionising, non-lethal) damage type, and the assertion is about the
    // stock resources that do.
    it('pins the stock disable-only weapons (real data)', async () => {
        const gameData = await getIntegrationGameData();
        const damageOf = async (id: string) => {
            const weapon = await gameData.data.Weapon.get(id);
            if (!weapon || !('damage' in weapon)) {
                throw new Error(`No damage on weapon ${id}`);
            }
            return weapon.damage;
        };
        // Ion Cannon (the Manticore's Ionic Particle Cannons fire it).
        expect((await damageOf('nova:142')).disableOnly).toBeTrue();
        // A normal blaster turret is lethal.
        expect((await damageOf('nova:131')).disableOnly).toBeFalse();
        // The Manticore stocks 8 Ionic Particle Cannons.
        const manticore = (await gameData.data.Ship.get('nova:146'))!;
        expect(manticore.outfits['nova:148']).toEqual(8);
    }, 120_000);

    it('NPC warships drop disabled ships as attack targets', async () => {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        const { makeNpcShip } = await import('../spawn/index.js');
        const { NpcComponent } = await import('../npc/index.js');
        const { TargetComponent } = await import('../ship/index.js');
        const { Position } = await import('nova_ecs/datatypes/position');
        const { Angle } = await import('nova_ecs/datatypes/angle');

        // A Meridian Heron Warden warship and a nearby raider-governed
        // ship (Meridian's gövt enemies name the raiders' class).
        const wardenData = (await gameData.data.Ship.get(
            SYNTHETIC.ships.warden))!;
        const warship = makeNpcShip(wardenData, 3, SYNTHETIC.govts.meridian,
            new Position(0, 0), new Angle(0), new Vector(0, 0));
        await completeEntity(world, warship);
        world.entities.set('warship', warship);

        const preyData = (await gameData.data.Ship.get(SKIFF))!;
        const prey = makeNpcShip(preyData, 1, SYNTHETIC.govts.raiders,
            new Position(400, 0), new Angle(0), new Vector(0, 0));
        await completeEntity(world, prey);
        world.entities.set('prey', prey);

        // Let the decision system run (1s think interval, faster with
        // govt SkillMult). Only as far as the first think: a long
        // dogfight would end with the prey destroyed rather than intact —
        // this spec is about the disabled-target drop, so keep the
        // shooting window short.
        for (let i = 0; i < 70; i++) {
            world.step();
        }
        expect(warship.components.get(TargetComponent)?.target)
            .toEqual('prey');
        expect(warship.components.get(NpcComponent)?.mode).toEqual('attack');

        // Disable the prey: the warship drops it at its next think.
        const preyArmor = prey.components.get(ArmorComponent)!;
        preyArmor.current = 0.05 * preyArmor.max;
        const preyShield = prey.components.get(ShieldComponent);
        if (preyShield) {
            preyShield.current = 0;
        }
        // Clear the sky of in-flight ordnance: at 5% armor a single
        // already-launched missile would destroy the prey and turn
        // this into a death test instead of a disable test.
        const { ProjectileDataComponent } =
            await import('../core/index.js');
        for (const [uuid, entity] of [...world.entities]) {
            if (entity.components.has(ProjectileDataComponent)) {
                world.entities.delete(uuid);
            }
        }
        for (let i = 0; i < 180; i++) {
            world.step();
        }
        expect(prey.components.has(DisabledComponent)).toBeTrue();
        expect(warship.components.get(TargetComponent)?.target)
            .not.toEqual('prey');
        expect(warship.components.get(NpcComponent)?.mode)
            .not.toEqual('attack');
    }, 120_000);

    it('a DISABLED escort drifts instead of holding its formation slot',
        async () => {
            // The playtest bug: formation keeping's RCS regime writes
            // movement.velocity DIRECTLY, so DisabledMovementSystem running
            // afterwards could not undo it and a hulk kept station.
            const { world, ship: leader } = await shipWorld(SKIFF);
            const gameData = await getSyntheticGameData();
            const shipData = await gameData.data.Ship.get(SKIFF);
            const follower = makeShip(shipData);
            await completeEntity(world, follower);
            world.entities.set('follower', follower);

            const leaderMovement =
                leader.components.get(MovementStateComponent)!;
            leaderMovement.position = new Position(0, 0);
            leaderMovement.velocity = new Vector(0, 0);
            leaderMovement.rotation = new Angle(0);

            follower.components.set(FormationComponent,
                { leader: SHIP, slot: 0, rcs: true });
            // 20px off station with the leader at rest: a small enough
            // correction that station-keeping uses the RCS nudge (the only
            // regime that survives the disabled sweep).
            const slot = formationSlotPosition(new Position(0, 0),
                new Angle(0), 0, formationSpacing(shipData.spriteFrameWidth));
            const start = new Position(slot.x + 20, slot.y);
            const followerMovement =
                follower.components.get(MovementStateComponent)!;
            followerMovement.position = start;
            followerMovement.velocity = new Vector(0, 0);
            // A hulk: disabled with full armor, so it stays disabled.
            follower.components.set(DisabledComponent,
                { repairAt: null, hulk: true });

            for (let i = 0; i < 60; i++) {
                world.step();
            }

            expect(follower.components.has(DisabledComponent)).toBeTrue();
            // Dead in space: not a single pixel of station-keeping.
            expect(followerMovement.velocity.length).toBe(0);
            expect(followerMovement.position.x).toBe(start.x);
            expect(followerMovement.position.y).toBe(start.y);
        }, 120_000);

    it('an ABLE escort in the same spot does close on its slot',
        async () => {
            // The control for the test above: without the disable, station
            // keeping pulls the escort in, so the assertion there is really
            // about the disabled gate and not about a dead formation.
            const { world, ship: leader } = await shipWorld(SKIFF);
            const gameData = await getSyntheticGameData();
            const shipData = await gameData.data.Ship.get(SKIFF);
            const follower = makeShip(shipData);
            await completeEntity(world, follower);
            world.entities.set('follower', follower);

            const leaderMovement =
                leader.components.get(MovementStateComponent)!;
            leaderMovement.position = new Position(0, 0);
            leaderMovement.velocity = new Vector(0, 0);
            leaderMovement.rotation = new Angle(0);

            follower.components.set(FormationComponent,
                { leader: SHIP, slot: 0, rcs: true });
            const slot = formationSlotPosition(new Position(0, 0),
                new Angle(0), 0, formationSpacing(shipData.spriteFrameWidth));
            const followerMovement =
                follower.components.get(MovementStateComponent)!;
            followerMovement.position = new Position(slot.x + 20, slot.y);
            followerMovement.velocity = new Vector(0, 0);

            for (let i = 0; i < 60; i++) {
                world.step();
            }

            expect(followerMovement.position.subtract(slot).length)
                .toBeLessThan(20);
        }, 120_000);

    it('self-destruct works while disabled (the escape hatch)',
        async () => {
            const { world, ship } = await shipWorld(SKIFF,
                { controlled: true });
            damageToFraction(ship, 0.2);
            world.step();
            expect(ship.components.has(DisabledComponent)).toBeTrue();
            holdControls(world, ship, { selfDestruct: 'start' });
            world.step();
            expect(armorOf(ship).current).toEqual(0);
            for (let i = 0; i < 300; i++) {
                world.step();
            }
            // Respawned at full armor; the disable cleared with it.
            expect(armorOf(ship).current).toEqual(armorOf(ship).max);
            expect(ship.components.has(DisabledComponent)).toBeFalse();
        }, 120_000);
});

// Playtest 2026-11-24 (Matthew on novajs.net): a disabled Fed Viper
// "disappeared before I could board it", then a Fed Destroyer hit with a
// weapon that can only disable "disappeared right as it was disabled".
// The cause was NpcSteeringSystem's delete-at-the-edge fallback: an NPC in
// 'depart' (or 'flee') past NPC_DEPART_RADIUS that could not jump because
// it was disabled was deleted on the very next tick. STAYS ON REAL DATA:
// the stock hull, govt, system and disable-only Ion Cannon of the report.
describe('a stock Fed Viper disabled by the Ion Cannon (real data)', () => {
    it('stays boardable when shot out of its jump past the depart radius',
        async () => {
            const gameData = await getIntegrationGameData();
            const { makeNpcShip } = await import('../spawn/index.js');
            const { NpcComponent, NPC_DEPART_RADIUS } =
                await import('../npc/index.js');
            const { JumpComponent } = await import('../travel/index.js');
            const { DamagedEvent } = await import('../ship/index.js');
            // Sol (Federation), traffic off: one ship under test.
            const world = await makeSystem('nova:130', gameData, 'worker',
                { npcs: false });
            const ion = await gameData.data.Weapon.get('nova:142');
            if (!ion || !('damage' in ion)) {
                throw new Error('No stock Ion Cannon');
            }
            expect(ion.damage.disableOnly).toBeTrue();
            const viper = makeNpcShip(
                (await gameData.data.Ship.get('nova:144'))!, 3, 'nova:128',
                new Position(NPC_DEPART_RADIUS + 200, 0), new Angle(0),
                new Vector(0, 0));
            await completeEntity(world, viper);
            world.entities.set('viper', viper);
            // Its departure roll is up: it decides to leave and, already
            // past the no-jump zone, starts the jump sequence.
            viper.components.get(NpcComponent)!.departAt = 0;
            for (let i = 0; i < 10; i++) {
                world.step();
            }
            expect(viper.components.has(JumpComponent)).toBeTrue();

            // Ion Cannon hits until it is disabled.
            for (let i = 0; i < 600
                && !viper.components.has(DisabledComponent); i++) {
                world.emit(DamagedEvent,
                    { damage: ion.damage, damager: 'nobody' }, ['viper']);
                world.step();
            }
            expect(viper.components.has(DisabledComponent)).toBeTrue();

            // Two minutes later it is still there, disabled, at rest, not
            // jumping.
            for (let i = 0; i < 120 * 60; i++) {
                world.step();
                if (!world.entities.has('viper')) {
                    fail(`gone ${i + 1} ticks after being disabled`);
                    return;
                }
            }
            expect(viper.components.has(DisabledComponent)).toBeTrue();
            expect(viper.components.has(JumpComponent)).toBeFalse();
            expect(viper.components.get(MovementStateComponent)!
                .velocity.length).toEqual(0);
        }, 300_000);
});
