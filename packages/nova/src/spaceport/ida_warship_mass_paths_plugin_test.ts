import 'jasmine';
import { OutfitData } from 'novadatainterface/outfit_data';
import { ShipData } from 'novadatainterface/ship_data';
import { WeaponData } from 'novadatainterface/weapon_data';
import { Entity } from 'nova_ecs/entity';
import { Stat } from '../nova_plugin/core/index.js';
import {
    CargoComponent, FuelComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { getPluginGameData } from '../communication/simulation_test_fixture.js';
import {
    canBuyOutfit, canSellOutfit, freeMass, maxBuyCount, OutfitterContext,
} from './outfitter_rules.js';
import { buyAndKeep, setStoredShips } from './ship_storage.js';
import { buildPurchasedShip, canBuyShip, ShipPurchaseContext } from './shipyard_rules.js';

/**
 * BUG_IDA_NEGATIVE_MASS (Matthew, 2026-11-29): "The IDA Frigate Warship
 * seems to have negative mass (can't buy zero mass outfits)", with no
 * railguns aboard (the arpia grant was on another hull and sold), and
 * earlier: "When computing the available mass of a ship that's sold in the
 * outfitter, are we taking into account mass of ammo?"
 *
 * Every way of coming to own a Sigma Expansion IDA Frigate "Warship" (shïp
 * 572, FreeMass 0) is walked here through the shipyard's own functions,
 * from a Starbridge loaded the way Matthew's pilots are (stock items, the
 * arpia railguns, three Mass Retools, licences, a persistent weightless
 * Vell-os weapon): a trade-in, a buy-and-keep, the ammo spent in flight and
 * bought back, a sale. None of them leaves the hull below 0 t. The ammo
 * counts in full (1 t per Gravimetric Missile), as on the original
 * (reference "Free mass with stock items ... wave 42"), and the hull's
 * FreeMass 0 already has the 50 stock missiles aboard.
 *
 * What a full Warship DOES refuse is every mass expansion (Mass Expansion,
 * both Mass Retools, Sigma Mass Expansion), whatever its free mass: its
 * shïp Holds is negative, which the EVN Bible's Holds entry defines as "no
 * mass expansions allowed". The original enforces it, greying Buy with
 * no caption (reference "A mass expansion on a negative-Holds hull
 * (idamass)"); NovaJS worded it as a MASS refusal ("Can't hold any of this
 * item!") beside "Available: 0 tons", which is the "negative mass" the
 * report describes. It now says nothing either, or with the "Explain
 * refused mass expansions" enhancement on (the default) "Can't take mass
 * expansions!" (outfitter.ts denialCaption;
 * outfitter_negative_free_mass_test.ts drives the real outfitter).
 */
describe('the Sigma Expansion IDA Frigate Warship, every way of owning one '
    + '(real plug-in data)', () => {
    const WARSHIP = 'Sigma Expansion:572';
    const IDA_1170 = 'nova:284';
    const STARBRIDGE = 'nova:133';
    const RAILGUN = 'nova:171';
    const MASS_RETOOL = 'nova:192';
    const MASS_EXPANSION = 'nova:190';
    const HEAVY_WEAPONS_LICENSE = 'nova:257';
    const CAPITAL_SHIPS_LICENSE = 'nova:263';
    const SUMMER_BLOOM = 'nova:222';
    const IFF_DECODER = 'nova:185';
    const GRAV_LAUNCHER = 'nova:138';
    const GRAV_MISSILE = 'nova:139';
    const HERE = 'nova:128';

    let ships: Map<string, ShipData> | undefined;
    const outfits = new Map<string, OutfitData>();
    const weapons = new Map<string, WeaponData>();

    beforeAll(async () => {
        const gameData = await getPluginGameData('Sigma Expansion');
        if (!gameData) {
            return;
        }
        const ids = await gameData.ids;
        for (const id of ids.Outfit) {
            outfits.set(id, await gameData.data.Outfit.get(id));
        }
        for (const id of ids.Weapon) {
            weapons.set(id, await gameData.data.Weapon.get(id));
        }
        ships = new Map();
        for (const id of [WARSHIP, IDA_1170, STARBRIDGE]) {
            ships.set(id, await gameData.data.Ship.get(id));
        }
    });

    function installed(): boolean {
        if (!ships) {
            pending('Sigma Expansion plug-in not installed');
            return false;
        }
        return true;
    }

    /** The stock loadout of `shipId` as [id, count] pairs, plus `extra`. */
    function loadout(shipId: string, extra: [string, number][] = []):
        [string, number][] {
        return [...Object.entries(ships!.get(shipId)!.outfits), ...extra];
    }

    /** A Starbridge carrying everything Matthew's pilots carry across. */
    function loadedStarbridge(): [string, number][] {
        return loadout(STARBRIDGE, [
            [RAILGUN, 2], [MASS_RETOOL, 3], [HEAVY_WEAPONS_LICENSE, 1],
            [CAPITAL_SHIPS_LICENSE, 1], [SUMMER_BLOOM, 1],
        ]);
    }

    function pilot(shipId: string, aboard: [string, number][]): Entity {
        const entity = new Entity('pilot')
            .addComponent(ShipComponent, { id: shipId })
            .addComponent(OutfitsStateComponent, new Map(
                aboard.map(([id, count]) => [id, { count }])))
            .addComponent(CargoComponent, new Map())
            .addComponent(FuelComponent, new Stat({
                current: 100, max: 100, recharge: 0,
            }));
        setStoredShips(entity, []);
        return entity;
    }

    function purchaseContext(shipId: string, aboard: [string, number][]):
        ShipPurchaseContext {
        return {
            currentShip: ships!.get(shipId)!, outfits: new Map(aboard),
            getOutfit: id => outfits.get(id), credits: 100_000_000,
        };
    }

    /** The outfitter's view of `entity` (its hull class and outfits). */
    function shop(entity: Entity): OutfitterContext {
        const shipId = entity.components.get(ShipComponent)!.id;
        return {
            shipData: ships!.get(shipId)!,
            outfits: new Map([...entity.components.get(OutfitsStateComponent)!]
                .map(([id, { count }]) => [id, count])),
            getOutfit: id => outfits.get(id),
            getWeapon: id => weapons.get(id),
            bits: new Set(), credits: 100_000_000,
        };
    }

    function withCount(context: OutfitterContext, id: string, count: number):
        OutfitterContext {
        const owned = new Map(context.outfits);
        owned.set(id, count);
        return { ...context, outfits: owned };
    }

    it('a trade-in keeps only the weightless persistent items and starts '
        + 'the Warship at exactly 0 t', () => {
        if (!installed()) {
            return;
        }
        const aboard = loadedStarbridge();
        const context = purchaseContext(STARBRIDGE, aboard);
        const warship = ships!.get(WARSHIP)!;
        expect(canBuyShip(warship, context).allowed).toBeTrue();
        const bought = buildPurchasedShip(pilot(STARBRIDGE, aboard), warship,
            context);
        const shopped = shop(bought);
        // The railguns and the retools were traded in with the Starbridge.
        expect(shopped.outfits.has(RAILGUN)).toBeFalse();
        expect(shopped.outfits.has(MASS_RETOOL)).toBeFalse();
        expect(shopped.outfits.get(HEAVY_WEAPONS_LICENSE)).toBe(1);
        expect(shopped.outfits.get(CAPITAL_SHIPS_LICENSE)).toBe(1);
        expect(shopped.outfits.get(SUMMER_BLOOM)).toBe(1);
        expect(shopped.outfits.get(GRAV_MISSILE)).toBe(50);
        expect(freeMass(shopped)).toBe(0);
        expect(canBuyOutfit(outfits.get(IFF_DECODER)!, shopped))
            .toEqual({ allowed: true });
    });

    it('a buy-and-keep brings the same weightless items and also starts at '
        + 'exactly 0 t', () => {
        if (!installed()) {
            return;
        }
        const aboard = loadedStarbridge();
        const bought = buyAndKeep(pilot(STARBRIDGE, aboard),
            ships!.get(WARSHIP)!, purchaseContext(STARBRIDGE, aboard), HERE, {
                getShip: id => ships!.get(id),
                getOutfit: id => outfits.get(id),
            });
        const shopped = shop(bought);
        expect(shopped.outfits.has(RAILGUN)).toBeFalse();
        expect(shopped.outfits.get(SUMMER_BLOOM)).toBe(1);
        expect(freeMass(shopped)).toBe(0);
    });

    it('counts the ammo: missiles fired free a ton each, and buying them back '
        + 'stops at 0 t', () => {
        if (!installed()) {
            return;
        }
        const aboard = loadout(WARSHIP);
        const bought = buildPurchasedShip(pilot(STARBRIDGE, loadedStarbridge()),
            ships!.get(WARSHIP)!, purchaseContext(STARBRIDGE, loadedStarbridge()));
        expect(new Map(shop(bought).outfits)).toEqual(new Map([
            ...aboard,
            [HEAVY_WEAPONS_LICENSE, 1], [CAPITAL_SHIPS_LICENSE, 1],
            [SUMMER_BLOOM, 1],
        ]));
        // 20 of the 50 stock missiles fired in flight.
        const afterFight = withCount(shop(bought), GRAV_MISSILE, 30);
        expect(freeMass(afterFight)).toBe(20);
        // Its Require (a missile licence) waived: only the mass is asked.
        const missile = { ...outfits.get(GRAV_MISSILE)!, require: '0x0' };
        expect(missile.physics.freeMass).toBe(1);
        expect(maxBuyCount(missile, afterFight)).toBe(20);
        const restocked = withCount(afterFight, GRAV_MISSILE, 50);
        expect(freeMass(restocked)).toBe(0);
        expect(canBuyOutfit(missile, restocked)).toEqual(
            jasmine.objectContaining({ allowed: false, reason: 'mass' }));
    });

    it('selling stock items frees their mass and never goes below 0 t', () => {
        if (!installed()) {
            return;
        }
        const context = shop(pilot(WARSHIP, loadout(WARSHIP)));
        const launcher = outfits.get(GRAV_LAUNCHER)!;
        expect(canSellOutfit(launcher, context).allowed).toBeTrue();
        const sold = withCount(context, GRAV_LAUNCHER, 1);
        expect(freeMass(sold)).toBe(launcher.physics.freeMass);
    });

    it('refuses every mass expansion on this hull, as a mass refusal, and '
        + 'only on this hull', () => {
        if (!installed()) {
            return;
        }
        const warship = ships!.get(WARSHIP)!;
        expect(warship.noMassExpansions).toBeTrue();
        const full = shop(pilot(WARSHIP, loadout(WARSHIP)));
        expect(freeMass(full)).toBe(0);
        for (const id of [MASS_EXPANSION, MASS_RETOOL]) {
            const expansion = outfits.get(id)!;
            expect(expansion.physics.freeMass).toBeLessThan(0);
            expect(canBuyOutfit(expansion, full)).toEqual(
                jasmine.objectContaining(
                    { allowed: false, reason: 'noMassExpansions' }));
        }
        // With room to spare it is the same refusal: it is the hull's
        // Holds, not its mass.
        const roomy = withCount(full, GRAV_MISSILE, 0);
        expect(freeMass(roomy)).toBe(50);
        expect(canBuyOutfit(outfits.get(MASS_RETOOL)!, roomy)).toEqual(
            jasmine.objectContaining(
                { allowed: false, reason: 'noMassExpansions' }));
        // The stock IDA Frigate (Holds positive) takes one.
        const ida1170 = ships!.get(IDA_1170)!;
        expect(ida1170.noMassExpansions).toBeFalse();
        expect(canBuyOutfit(outfits.get(MASS_RETOOL)!,
            shop(pilot(IDA_1170, loadout(IDA_1170))))).toEqual({ allowed: true });
    });
});
