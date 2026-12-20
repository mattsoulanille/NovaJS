import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import {
    decodeSave, encodeSave, extractSaveData, SAVE_KEY, SaveData,
    saveDefaults,
} from '../nova_plugin/pilot/index.js';
import {
    deriveShipOutfits, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { FleetLedger } from './fleet_ledger.js';
import { preparePlayerStart } from './player_start.js';
import type { ClientRuntime } from './runtime.js';

/**
 * ============================================================================
 * A PILOT SAVED WITH NO OUTFITS REOPENS WITH NONE (issue #419)
 * ============================================================================
 *
 * The player start restored the saved loadout only when the saved list was
 * not empty, so a pilot who had sold every outfit (or used up the only
 * one) got the hull's stock outfits back, free, at every load.
 *
 * An empty list had a second meaning, though: extractSaveData writes `[]`
 * for an entity with no OutfitsStateComponent at all, and until 2026-08-13
 * a ship just bought at the shipyard was such an entity. So the two are
 * told apart rather than both read as "none": `stockOutfits` marks a save
 * with no outfit list, written for a bare hull and by the v2 -> v3
 * migration for an old save's empty list; without it the list, empty or
 * not, is the loadout.
 */
describe('the saved loadout at a load (issue #419)', () => {
    const SHIP = 'nova:128';
    const STOCK_GUN = 'nova:200';
    const BOUGHT = 'nova:201';

    function gameData(): MockGameData {
        const data = new MockGameData();
        data.data.Ship.map.set(SHIP, {
            ...getDefaultShipData(), id: SHIP, outfits: { [STOCK_GUN]: 2 },
        });
        for (const id of [STOCK_GUN, BOUGHT]) {
            data.data.Outfit.map.set(id,
                { ...data.data.Outfit.defaultValue!, id });
        }
        data.data.System.map.set('nova:184', {
            ...data.data.System.defaultValue!, id: 'nova:184',
            name: 'Moonrise', links: [],
        });
        return data;
    }

    function runtimeFor(data: MockGameData): ClientRuntime {
        return {
            gameData: data,
            fleet: new FleetLedger(),
            saves: {
                controlBits: undefined,
                loadCheckpointBaseline() { /* no history here */ },
                installCheckpointRecorder() { /* nothing records here */ },
                rebaseCheckpointShip() { /* never a load-anyway here */ },
            },
        } as unknown as ClientRuntime;
    }

    function pilot(outfits: SaveData['outfits'],
        extra: Partial<SaveData> = {}): SaveData {
        return {
            ...saveDefaults(), ship: SHIP, outfits, system: 'nova:184',
            ...extra,
        };
    }

    let stored: Map<string, string>;
    let original: PropertyDescriptor | undefined;
    beforeEach(() => {
        stored = new Map<string, string>();
        original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            value: {
                getItem: (k: string) => stored.get(k) ?? null,
                setItem: (k: string, v: string) => { stored.set(k, v); },
                removeItem: (k: string) => { stored.delete(k); },
                get length() { return stored.size; },
                key: (i: number) => [...stored.keys()][i] ?? null,
                clear: () => stored.clear(),
            },
            configurable: true, writable: true,
        });
    });
    afterEach(() => {
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    /** The outfits the reopened pilot's hull carries into its first world:
     * what the start set, else what the stock deriver would give it. */
    async function reopenedOutfits(): Promise<[string, number][]> {
        const data = gameData();
        const { ship } = await preparePlayerStart(runtimeFor(data),
            new URLSearchParams(), () => 'peer-1');
        expect(ship.components.get(ShipComponent)?.id).toBe(SHIP);
        const outfits = ship.components.get(OutfitsStateComponent)
            // Absent: ShipOutfitsProvider derives the stock loadout when
            // the hull enters a world.
            ?? deriveShipOutfits(data.data.Ship.map.get(SHIP)!);
        return [...outfits].map(([id, { count }]) => [id, count]);
    }

    it('a pilot saved with no outfits reopens with none, not the stock ones',
        async () => {
            // As the game writes it: the hull's outfit component, emptied.
            const sold = extractSaveData(new Entity('player')
                .addComponent(ShipComponent, { id: SHIP })
                .addComponent(OutfitsStateComponent, new Map()), 'nova:184')!;
            expect(sold.outfits).toEqual([]);
            expect(sold.stockOutfits).toBeUndefined();
            stored.set(SAVE_KEY, encodeSave(sold));
            expect(await reopenedOutfits()).toEqual([]);
        });

    it('a pilot saved with outfits reopens with exactly those', async () => {
        stored.set(SAVE_KEY, encodeSave(pilot([[BOUGHT, 3]])));
        expect(await reopenedOutfits()).toEqual([[BOUGHT, 3]]);
    });

    it('a save written from a hull with no outfit list says so, and '
        + 'reopens with the stock outfits', async () => {
            const bare = extractSaveData(new Entity('player')
                .addComponent(ShipComponent, { id: SHIP }), 'nova:184')!;
            expect(bare.outfits).toEqual([]);
            expect(bare.stockOutfits).toBe(true);
            stored.set(SAVE_KEY, encodeSave(bare));
            expect(await reopenedOutfits()).toEqual([[STOCK_GUN, 2]]);
        });

    it('an older (v2) save with an empty list still reopens with the stock '
        + 'outfits, as it always did', async () => {
            const raw = JSON.stringify({
                version: 2,
                data: { ship: SHIP, outfits: [], system: 'nova:184' },
            });
            expect(decodeSave(raw)?.stockOutfits).toBe(true);
            stored.set(SAVE_KEY, raw);
            expect(await reopenedOutfits()).toEqual([[STOCK_GUN, 2]]);
        });

    it('an older (v2) save with outfits is not marked', () => {
        const save = decodeSave(JSON.stringify({
            version: 2,
            data: { ship: SHIP, outfits: [[BOUGHT, 1]], system: 'nova:184' },
        }));
        expect(save?.outfits).toEqual([[BOUGHT, 1]]);
        expect(save?.stockOutfits).toBeUndefined();
    });
});
