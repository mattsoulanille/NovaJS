import 'jasmine';
import { OutfitData } from 'novadatainterface/outfit_data';
import { getPluginGameData } from '../communication/simulation_test_fixture.js';
import { canBuyOutfit, freeMass, OutfitterContext } from './outfitter_rules.js';
import { outfitsForNewShip, ShipPurchaseContext } from './shipyard_rules.js';

/**
 * Matthew's playtest (2026-11-29): "The IDA Frigate Warship seems to have
 * negative mass (can't buy zero mass outfits)." That hull is the Sigma
 * Expansion plug-in's shïp 572 "IDA Frigate; Sigma" (subtitle "Warship"),
 * whose shïp FreeMass is 0: a new one is built FULL. Its stock items
 * (Gravimetric Missile AmmoLoad 50 at 1 t included) are added back to the
 * empty hull's capacity exactly (novaparse ship_parse.ts), as the original
 * shows a stock hull (reference "Free mass with stock items ... wave 42":
 * the Rebel Starbridge read Available 20 with its 15 stock missiles
 * aboard). So a new Warship starts at exactly 0 t free, not below, and a
 * weightless item was already buyable there. What took a hull below zero
 * was the other report of the same day: an arpia mission's Gxxx grant of
 * two 100mm Fixed Railguns (30 t), here -30 t, where the old mass gate
 * refused even a weightless item (outfitter_rules massRefuses; the
 * original sells it, reference "Buying on a negative free mass
 * (zeromass)"). A Mass Retool cannot help on this hull either way: its
 * shïp Holds is negative, which takes no mass expansions.
 */
describe('the Sigma Expansion IDA Frigate Warship (real plug-in data)', () => {
    const WARSHIP = 'Sigma Expansion:572';
    const RAILGUN = 'nova:171';
    const IFF_DECODER = 'nova:185';
    const MASS_RETOOL = 'nova:192';
    const ESCAPE_POD = 'nova:188';

    async function newWarship(granted: [string, number][] = []):
        Promise<OutfitterContext | undefined> {
        const gameData = await getPluginGameData('Sigma Expansion');
        if (!gameData) {
            return undefined;
        }
        const ids = await gameData.ids;
        const outfits = new Map<string, OutfitData>();
        for (const id of ids.Outfit) {
            outfits.set(id, await gameData.data.Outfit.get(id));
        }
        const shipData = await gameData.data.Ship.get(WARSHIP);
        // Bought with nothing persistent aboard the old hull.
        const purchase: ShipPurchaseContext = {
            currentShip: shipData, outfits: new Map(),
            getOutfit: id => outfits.get(id), credits: Infinity,
        };
        const aboard = new Map([...outfitsForNewShip(shipData, purchase)]
            .map(([id, { count }]) => [id, count]));
        for (const [id, count] of granted) {
            aboard.set(id, (aboard.get(id) ?? 0) + count);
        }
        return {
            shipData, outfits: aboard,
            getOutfit: id => outfits.get(id), getWeapon: () => undefined,
            bits: new Set(), credits: Infinity,
        };
    }

    it('is the plug-in hull with FreeMass 0 and starts at exactly 0 t free',
        async () => {
            const context = await newWarship();
            if (!context) {
                pending('Sigma Expansion plug-in not installed');
                return;
            }
            expect(context.shipData.subtitle).toBe('Warship');
            expect(context.shipData.freeSpace).toBe(0);
            // 50 stock Gravimetric Missiles at 1 t among the stock items.
            expect(context.outfits.get('nova:139')).toBe(50);
            expect(freeMass(context)).toBe(0);
            // Full, not over: a weightless item fits, a 1 t one does not.
            expect(canBuyOutfit(context.getOutfit(IFF_DECODER)!, context))
                .toEqual({ allowed: true });
            expect(canBuyOutfit(context.getOutfit(ESCAPE_POD)!, context))
                .toEqual(jasmine.objectContaining(
                    { allowed: false, reason: 'mass' }));
        });

    it('goes to -30 t with the arpia grant of two railguns and still sells '
        + 'a weightless item; it takes no mass expansions at all',
        async () => {
            const context = await newWarship([[RAILGUN, 2]]);
            if (!context) {
                pending('Sigma Expansion plug-in not installed');
                return;
            }
            expect(freeMass(context)).toBe(-30);
            expect(canBuyOutfit(context.getOutfit(IFF_DECODER)!, context))
                .toEqual({ allowed: true });
            // Its shïp Holds is negative ("prevent the player from
            // purchasing mass expansions"), so a Mass Retool is refused for
            // that reason (Buy greyed with no caption, as on the original:
            // reference "A mass expansion on a negative-Holds hull
            // (idamass)").
            expect(context.shipData.noMassExpansions).toBeTrue();
            expect(canBuyOutfit(context.getOutfit(MASS_RETOOL)!, context))
                .toEqual(jasmine.objectContaining(
                    { allowed: false, reason: 'noMassExpansions' }));
            expect(canBuyOutfit(context.getOutfit(ESCAPE_POD)!, context))
                .toEqual(jasmine.objectContaining(
                    { allowed: false, reason: 'mass' }));
        });
});
