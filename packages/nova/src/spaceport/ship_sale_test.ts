import 'jasmine';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, PlayerShipSelector, StoredShip, StoredShipsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
    ShipPhysicsComponent, WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import {
    buildEscortFromRecord, sellEscort, sellStored, setStoredShips, shipSale,
    StorageLookups,
} from './ship_storage.js';
import { runShipTradeSetStrings, tradeInValue } from './shipyard_rules.js';
import { sellPrompt } from './hangar_dialog.js';

/**
 * The hangar's Sell (ship_storage.ts ShipSale; Matthew 2026-11-28): a
 * stored ship or a captured escort sells for exactly what the shipyard's
 * trade-in would credit for it, its persistent outfits move onto the hull
 * being flown (as a trade-in carries them), and its hold goes where it fits.
 */
describe('selling a ship from the hangar', () => {
    const SHUTTLE = 'nova:128';
    const FREIGHTER = 'nova:129';
    const BLASTER = 'nova:300';
    const LICENCE = 'nova:301';
    const CLOAK = 'nova:306';
    const POD = 'nova:302';

    function ship(id: string, name: string, price: number,
        freeCargo: number, fields: Partial<ShipData> = {}): ShipData {
        const base = getDefaultShipData();
        return {
            ...base, id, name, price, ...fields,
            physics: { ...base.physics, freeCargo, energy: 300 },
        };
    }
    function outfit(id: string, name: string, price: number,
        fields: Partial<OutfitData> = {}): OutfitData {
        return {
            ...getDefaultOutfitData(), id, name, price, ...fields,
            physics: { freeMass: 0, ...fields.physics },
        };
    }
    const SHIPS = new Map([
        [SHUTTLE, ship(SHUTTLE, 'Shuttle', 10_000, 10)],
        [FREIGHTER, ship(FREIGHTER, 'Freighter', 100_000, 100,
            { onRetire: '!b12' })],
    ]);
    const OUTFITS = new Map([
        [BLASTER, outfit(BLASTER, 'Blaster', 1_000)],
        [LICENCE, outfit(LICENCE, 'Licence', 50_000, { persistent: true })],
        // Persistent HARDWARE: the storage mass rule keeps it on its hull,
        // but a sold hull is gone, so it moves like a trade-in's.
        [CLOAK, outfit(CLOAK, 'Cloak', 20_000, {
            persistent: true, physics: { freeMass: 15 },
        } as Partial<OutfitData>)],
        [POD, outfit(POD, 'Pod', 500, {
            physics: { freeCargo: 5 },
        } as Partial<OutfitData>)],
    ]);
    const lookups: StorageLookups = {
        getShip: id => SHIPS.get(id),
        getOutfit: id => OUTFITS.get(id),
    };

    function pilot(fields: {
        outfits?: [string, number][], cargo?: [string, number][],
        stored?: StoredShip[], credits?: number,
    } = {}): Entity {
        const entity = new Entity('pilot')
            .addComponent(ShipComponent, { id: SHUTTLE })
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(MultiplayerData, { owner: 'peer-1' })
            .addComponent(CreditsComponent, { credits: fields.credits ?? 1_000 })
            .addComponent(ControlBitsComponent, new Set([7, 12]))
            .addComponent(OutfitsStateComponent, new Map(
                (fields.outfits ?? []).map(([id, count]) => [id, { count }])))
            .addComponent(CargoComponent, new Map(fields.cargo ?? []));
        if (fields.stored) {
            setStoredShips(entity, fields.stored);
        }
        return entity;
    }
    function stored(fields: Partial<StoredShip> = {}): StoredShip {
        return {
            ship: FREIGHTER, name: 'Freighter', outfits: [], cargo: [],
            fuel: 100, storedAt: 'nova:999', ...fields,
        };
    }

    describe('the price', () => {
        it('is the shipyard trade-in valuation of the hull and its '
            + 'non-persistent outfits: 25% of the hull, 50% of the outfits',
            () => {
                const record = stored({
                    outfits: [[BLASTER, 3], [LICENCE, 1]],
                });
                const sale = shipSale(pilot(), record, lookups);
                // 25,000 + 1,500; the persistent licence counts for nothing.
                expect(sale.value).toBe(26_500);
                expect(sale.value).toBe(tradeInValue({
                    currentShip: SHIPS.get(FREIGHTER)!,
                    outfits: new Map(record.outfits),
                    getOutfit: lookups.getOutfit, credits: 0,
                }));
            });

        it('is valued at the port as its trade-in is: the sold class\'s '
            + 'price factor there squared (judgment call 9)', () => {
                // The Freighter is TechLevel 0 by default; at a TechLevel-5
                // port with a PriceMod-50 rank its factor is 0.85 x 0.5.
                const record = stored({ outfits: [[BLASTER, 3]] });
                const prices = { priceMod: 50, stellarTechLevel: 5 };
                const sale = shipSale(pilot(), record, lookups, prices);
                // 26,500 x 0.425^2 = 4,786.5, floored to 4,780.
                expect(sale.value).toBe(4_780);
                expect(sale.value).toBe(tradeInValue({
                    currentShip: SHIPS.get(FREIGHTER)!,
                    outfits: new Map(record.outfits),
                    getOutfit: lookups.getOutfit, credits: 0, ...prices,
                }));
                const hull = pilot({ stored: [record], credits: 1_000 });
                expect(sellStored(hull, 0, lookups, prices).sale.value)
                    .toBe(4_780);
                // At a port above TechLevel 5 with no rank: the plain value.
                expect(shipSale(pilot(), record, lookups,
                    { stellarTechLevel: 7 }).value).toBe(26_500);
            });

        it('selling a stored ship pays exactly what the stored list loses',
            () => {
                const hull = pilot({
                    stored: [stored({ outfits: [[BLASTER, 1]] }),
                        stored({ ship: SHUTTLE, name: 'Shuttle' })],
                    credits: 1_000,
                });
                const { hull: after, sale } = sellStored(hull, 0, lookups);
                expect(sale.value).toBe(25_500);
                expect(after.components.get(CreditsComponent))
                    .toEqual({ credits: 26_500 });
                expect(after.components.get(StoredShipsComponent)!
                    .map(record => record.ship)).toEqual([SHUTTLE]);
                // The hull handed in is left as it was (the transaction's
                // rollback hands it back, as it does a traded-in hull).
                expect(hull.components.get(CreditsComponent))
                    .toEqual({ credits: 1_000 });
                expect(hull.components.get(StoredShipsComponent)!.length)
                    .toBe(2);
                expect(after).not.toBe(hull);
                expect(after.components.get(MultiplayerData))
                    .toEqual({ owner: 'peer-1' });
            });

        it('selling the last stored ship leaves no stored list at all',
            () => {
                const { hull: after } = sellStored(
                    pilot({ stored: [stored()] }), 0, lookups);
                expect(after.components.has(StoredShipsComponent)).toBeFalse();
            });

        it('refuses an index out of range', () => {
            expect(() => sellStored(pilot({ stored: [stored()] }), 1,
                lookups)).toThrowError(/No stored ship/);
        });
    });

    describe('persistent outfits', () => {
        it('move to the ship being flown, heavy ones too (a sold hull is '
            + 'gone: the trade-in rule, not the storage mass rule), and the '
            + 'derived stats are dropped to be rebuilt', () => {
                const hull = pilot({
                    outfits: [[LICENCE, 1], [BLASTER, 1]],
                    stored: [stored({
                        outfits: [[CLOAK, 1], [LICENCE, 1], [BLASTER, 2]],
                    })],
                });
                hull.components.set(WeaponsStateComponent, {} as never);
                hull.components.set(ShipPhysicsComponent, {} as never);
                const { hull: after, sale } = sellStored(hull, 0, lookups);
                expect(sale.kept).toEqual(new Map([[CLOAK, 1], [LICENCE, 1]]));
                expect(after.components.get(OutfitsStateComponent)).toEqual(
                    new Map([[LICENCE, { count: 2 }], [BLASTER, { count: 1 }],
                        [CLOAK, { count: 1 }]]));
                expect(after.components.has(WeaponsStateComponent)).toBeFalse();
                expect(after.components.has(ShipPhysicsComponent)).toBeFalse();
                // Only the blasters are paid for.
                expect(sale.value).toBe(25_000 + 1_000);
                // The flown hull handed in keeps its own.
                expect(hull.components.get(OutfitsStateComponent)!.size)
                    .toBe(2);
                expect(hull.components.has(WeaponsStateComponent)).toBeTrue();
            });

        it('a sale with none leaves the outfits and derived stats alone',
            () => {
                const hull = pilot({
                    outfits: [[BLASTER, 1]], stored: [stored()],
                });
                hull.components.set(WeaponsStateComponent, {} as never);
                const { hull: after } = sellStored(hull, 0, lookups);
                expect(after.components.get(OutfitsStateComponent))
                    .toBe(hull.components.get(OutfitsStateComponent));
                expect(after.components.has(WeaponsStateComponent)).toBeTrue();
            });
    });

    describe('cargo', () => {
        it('mission cargo always comes aboard, past capacity; commodities '
            + 'while there is room, in key order; the rest is lost', () => {
                // A 10 t Shuttle holding 4 t of its own.
                const hull = pilot({
                    cargo: [['cargo:0', 4]],
                    stored: [stored({ cargo: [
                        ['cargo:1', 5], ['cargo:2', 6], ['mission:9', 3],
                    ] })],
                });
                const { hull: after, sale } = sellStored(hull, 0, lookups);
                // 4 + 3 mission = 7 of 10: 3 t more room, all cargo:1's.
                expect(after.components.get(CargoComponent)).toEqual(new Map([
                    ['cargo:0', 4], ['mission:9', 3], ['cargo:1', 3],
                ]));
                expect(sale.cargoLost).toBe(2 + 6);
                expect(hull.components.get(CargoComponent))
                    .toEqual(new Map([['cargo:0', 4]]));
            });

        it('never drops the flown hull\'s own cargo, even over-full',
            () => {
                // Over-full already (mission freight): nothing is dropped.
                const hull = pilot({
                    cargo: [['mission:1', 12], ['cargo:0', 1]],
                    stored: [stored({ cargo: [['cargo:1', 2]] })],
                });
                const { hull: after, sale } = sellStored(hull, 0, lookups);
                expect(after.components.get(CargoComponent)).toEqual(new Map([
                    ['mission:1', 12], ['cargo:0', 1]]));
                expect(sale.cargoLost).toBe(2);
            });
    });

    describe('a captured escort', () => {
        it('sells at the same valuation, its outfits and hold read off the '
            + 'escort', () => {
                const escort = buildEscortFromRecord(stored({
                    outfits: [[BLASTER, 2], [LICENCE, 1]],
                    cargo: [['cargo:3', 4]],
                }), 'peer-1', lookups);
                const hull = pilot({ credits: 0 });
                const { hull: after, sale } = sellEscort(hull, escort,
                    'nova:200', lookups);
                expect(sale.value).toBe(25_000 + 1_000);
                expect(after.components.get(CreditsComponent))
                    .toEqual({ credits: 26_000 });
                expect(after.components.get(OutfitsStateComponent))
                    .toEqual(new Map([[LICENCE, { count: 1 }]]));
                expect(after.components.get(CargoComponent))
                    .toEqual(new Map([['cargo:3', 4]]));
                expect(after.components.has(StoredShipsComponent)).toBeFalse();
            });
    });

    it('a stored class\'s OnRetire runs on the new hull alone (the '
        + 'hangar\'s call; no OnPurchase)', () => {
            const { hull: after } = sellStored(
                pilot({ stored: [stored()] }), 0, lookups);
            const before = after.components.get(ControlBitsComponent);
            runShipTradeSetStrings(after, SHIPS.get(FREIGHTER)!, undefined);
            expect(after.components.get(ControlBitsComponent))
                .toEqual(new Set([7]));
            // Written as a new set: the old hull shares the old one.
            expect(before).toEqual(new Set([7, 12]));
        });

    describe('the confirmation\'s question', () => {
        const sale = (fields: Partial<ReturnType<typeof shipSale>> = {}) => ({
            value: 26_500, kept: new Map<string, number>(), hold: new Map(),
            cargoLost: 0, ...fields,
        });

        it('names the ship and its class, and the price', () => {
            expect(sellPrompt('Wanderer', 'Freighter', sale()))
                .toBe('Sell Wanderer (Freighter) for 26,500 credits?');
            expect(sellPrompt('Freighter', 'Freighter', sale()))
                .toBe('Sell the Freighter for 26,500 credits?');
        });

        it('says what moves to the ship flown and what cargo is lost', () => {
            expect(sellPrompt('Freighter', 'Freighter', sale({
                kept: new Map([[CLOAK, 1]]), cargoLost: 8,
            }), id => OUTFITS.get(id)!.name)).toBe(
                'Sell the Freighter for 26,500 credits? Cloak will move to '
                + 'your ship. 8 tons of cargo with no room in your hold will '
                + 'be sold with it.');
        });
    });
});
