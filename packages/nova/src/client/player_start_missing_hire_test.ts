import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { encodeSave, SAVE_KEY, saveDefaults } from '../nova_plugin/pilot/index.js';
import { pendingHires } from '../spaceport/pending_escorts.js';
import { FleetLedger } from './fleet_ledger.js';
import { preparePlayerStart } from './player_start.js';
import type { ClientRuntime } from './runtime.js';

/** A save naming a hire whose ship is missing (issue #468's review specs). */
describe('a save with a missing hire', () => {
    const HULL = 'nova:128', HIRE = 'nova:131';
    it('is refused, and Load Anyway opens the pilot with the rest', async () => {
        const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const stored = new Map<string, string>();
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
            getItem: (k: string) => stored.get(k) ?? null,
            setItem: (k: string, v: string) => { stored.set(k, v); },
            removeItem: (k: string) => { stored.delete(k); },
            get length() { return stored.size; }, key: (i: number) => [...stored.keys()][i] ?? null,
            clear: () => stored.clear() } });
        try {
            const data = new MockGameData();
            for (const id of [HULL, HIRE]) { data.data.Ship.map.set(id, { ...getDefaultShipData(), id }); }
            data.data.System.map.set('nova:184', { ...data.data.System.defaultValue!, id: 'nova:184', links: [] });
            const raw = encodeSave({ ...saveDefaults(), ship: HULL, outfits: [], system: 'nova:184',
                pendingHires: [{ ship: 'gone:128', cargo: [] }, { ship: HIRE, cargo: [['cargo:0', 5]] }] });
            stored.set(SAVE_KEY, raw);
            const runtime = { gameData: data, fleet: new FleetLedger(), saves: { controlBits: undefined,
                loadCheckpointBaseline() { /* */ }, installCheckpointRecorder() { /* */ },
                rebaseCheckpointShip() { /* */ } } } as unknown as ClientRuntime;
            await expectAsync(preparePlayerStart(runtime, new URLSearchParams(), () => 'p')).toBeRejected();
            expect(stored.get(SAVE_KEY)).toBe(raw);
            const { ship } = await preparePlayerStart(runtime, new URLSearchParams(), () => 'p', { loadAnyway: true });
            expect(pendingHires(ship)).toEqual([{ shipId: HIRE, cargo: new Map([['cargo:0', 5]]) }]);
        } finally {
            if (original) { Object.defineProperty(globalThis, 'localStorage', original); }
            else { delete (globalThis as { localStorage?: unknown }).localStorage; }
        }
    });
});
