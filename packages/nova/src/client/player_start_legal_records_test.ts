import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import {
    encodeSave, extractSaveData, SAVE_KEY, saveDefaults, setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import { FleetLedger } from './fleet_ledger.js';
import {
    isLegalRecordsUnavailableError, preparePlayerStart,
} from './player_start.js';
import type { ClientRuntime } from './runtime.js';

/**
 * Issue #463: a pilot last saved before legal records were kept per
 * system (save v5 or older) carries per-government records the start
 * places in systems. If the systems and governments cannot be loaded, the
 * start must not go on without them: the first save would write the pilot
 * with every record at its default.
 */
describe('starting an older pilot whose legal records need the systems (#463)',
    () => {
        const HULL = 'nova:128', SYSTEM = 'nova:184', GOVT = 'nova:128';
        let original: PropertyDescriptor | undefined;
        let stored: Map<string, string>;

        beforeEach(() => {
            original = Object.getOwnPropertyDescriptor(globalThis,
                'localStorage');
            stored = new Map();
            Object.defineProperty(globalThis, 'localStorage', {
                configurable: true, writable: true, value: {
                    getItem: (k: string) => stored.get(k) ?? null,
                    setItem: (k: string, v: string) => { stored.set(k, v); },
                    removeItem: (k: string) => { stored.delete(k); },
                    get length() { return stored.size; },
                    key: (i: number) => [...stored.keys()][i] ?? null,
                    clear: () => stored.clear(),
                },
            });
            setActiveSaveKey(SAVE_KEY);
        });

        afterEach(() => {
            if (original) {
                Object.defineProperty(globalThis, 'localStorage', original);
            } else {
                delete (globalThis as { localStorage?: unknown }).localStorage;
            }
        });

        /** A v5 envelope: per-government `reputations`, no `legalRecords`. */
        function v5Save(): string {
            const v7 = JSON.parse(encodeSave({
                ...saveDefaults(), ship: HULL, outfits: [], system: SYSTEM,
            })) as { data: Record<string, unknown> };
            const { legalRecords: _v6, ...data } = v7.data;
            return JSON.stringify({
                version: 5, data: { ...data, reputations: [[GOVT, -2500]] },
            });
        }

        /** Game data whose Govt reads fail `failures` times. */
        function bench(failures: number) {
            const data = new MockGameData();
            data.data.Ship.map.set(HULL, { ...getDefaultShipData(), id: HULL });
            data.data.System.map.set(SYSTEM, {
                ...data.data.System.defaultValue!, id: SYSTEM, links: [],
                govt: GOVT,
            });
            data.data.Govt.map.set(GOVT, { ...getDefaultGovtData(), id: GOVT });
            const getGovt = data.data.Govt.get.bind(data.data.Govt);
            let calls = 0;
            data.data.Govt.get = async (id: string) => {
                calls++;
                if (failures > 0) {
                    failures--;
                    throw new Error('batch request failed');
                }
                return getGovt(id);
            };
            const runtime = {
                gameData: data, fleet: new FleetLedger(), saves: {
                    controlBits: undefined,
                    loadCheckpointBaseline() { /* */ },
                    installCheckpointRecorder() { /* */ },
                    rebaseCheckpointShip() { /* */ },
                },
            } as unknown as ClientRuntime;
            return { runtime, calls: () => calls };
        }

        const start = (runtime: ClientRuntime) => preparePlayerStart(runtime,
            new URLSearchParams(), () => 'peer',
            { geographyRetryDelaysMs: [0, 0] });

        it('refuses the start, leaving the stored save as it was, when the '
            + 'systems cannot be loaded', async () => {
                spyOn(console, 'warn');
                const raw = v5Save();
                stored.set(SAVE_KEY, raw);
                const { runtime, calls } = bench(Infinity);
                let error: unknown;
                await start(runtime).catch(e => { error = e; });
                expect(isLegalRecordsUnavailableError(error)).toBeTrue();
                // Tried once and retried twice.
                expect(calls()).toBe(3);
                expect(stored.get(SAVE_KEY)).toBe(raw);
            });

        it('places the records after a failed request that a retry gets '
            + 'through, and the next save holds them', async () => {
                spyOn(console, 'warn');
                stored.set(SAVE_KEY, v5Save());
                const { runtime } = bench(1);
                const { ship } = await start(runtime);
                const records = ship.components.get(LegalRecordsComponent);
                expect(records?.get(SYSTEM)).toBe(-2500);
                const next = extractSaveData(ship, SYSTEM);
                expect(next?.legalRecords).toEqual([[SYSTEM, -2500]]);
            });
    });
