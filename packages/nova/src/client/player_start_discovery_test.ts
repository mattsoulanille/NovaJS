import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { FleetLedger } from './fleet_ledger.js';
import { preparePlayerStart } from './player_start.js';
import type { ClientRuntime } from './runtime.js';
import {
    DISCOVERY_ENTERED, DISCOVERY_UNKNOWN, discoveryLevel, markDiscovered,
    DISCOVERY_LANDED, newPilotKnownSystems,
} from '../nova_plugin/player/index.js';
import { encodeSave, SAVE_KEY, saveDefaults } from '../nova_plugin/pilot/index.js';

/**
 * ============================================================================
 * WHAT A NEW PILOT'S MAP KNOWS (reference "New pilot's explored systems
 * (newmap)", 2026-12-02)
 * ============================================================================
 *
 * The original's New Pilot writes the start system AND every system it
 * links to that the player can see at exploration 1, and nothing else: a
 * Moonrise pilot's map shows Moonrise and HJG-1034 labeled, with
 * HJG-1034's own neighbours as the dim rings (NovaJS used to start the
 * record empty, so its map showed Moonrise and one grey ring); a Kerella
 * pilot got Procyon 147 but not its hidden stacked twin 1127, which
 * Kerella links too.
 *
 * A miniature of that corner of the stock map, on MockGameData:
 *   Moonrise 184 -- HJG-1034 145 -- Nesre Secundus 133 / Nadir 186
 *   Moonrise 184 -- Hidden Twin 777 (Visibility b9: hidden unless the
 *   chär's OnStart sets bit 9)
 * plus Faraway 999, linked to nothing here.
 */

const SHIP = 'nova:128';
const everything = () => true;

function gameData(onStart = ''): MockGameData {
    const data = new MockGameData();
    data.data.Ship.map.set(SHIP, { ...getDefaultShipData(), id: SHIP });
    const defaults = data.data.System.defaultValue!;
    for (const [id, links, visibility] of [
        ['nova:184', ['nova:145', 'nova:777'], ''],
        ['nova:145', ['nova:184', 'nova:133', 'nova:186'], ''],
        ['nova:133', ['nova:145'], ''],
        ['nova:186', ['nova:145'], ''],
        ['nova:777', ['nova:184'], 'b9'],
        ['nova:999', [], ''],
    ] as const) {
        data.data.System.map.set(id,
            { ...defaults, id, name: id, links: [...links], visibility });
    }
    data.data.PlayerStart.map.set('nova:128', {
        ...data.data.PlayerStart.defaultValue!,
        id: 'nova:128', ship: SHIP, systems: ['nova:184'], isDefault: true,
        onStart,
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

describe('a new pilot\'s known systems', () => {
    it('are the start system and its visible links, once each', () => {
        expect(newPilotKnownSystems('nova:184', ['nova:145'], everything))
            .toEqual(['nova:184', 'nova:145']);
        expect(newPilotKnownSystems('nova:136',
            ['nova:152', 'nova:129', 'nova:154', 'nova:153', 'nova:129'],
            everything))
            .toEqual(['nova:136', 'nova:152', 'nova:129', 'nova:154',
                'nova:153']);
        expect(newPilotKnownSystems('nova:999', [], everything))
            .toEqual(['nova:999']);
        // Kerella: the hidden twins 1127 and 531 are left out.
        const hidden = new Set(['nova:1127', 'nova:531']);
        expect(newPilotKnownSystems('nova:134', ['nova:148', 'nova:1127',
            'nova:531', 'nova:130', 'nova:147', 'nova:149', 'nova:391'],
        id => !hidden.has(id)))
            .toEqual(['nova:134', 'nova:148', 'nova:130', 'nova:147',
                'nova:149', 'nova:391']);
    });

    it('a brand-new pilot at Moonrise knows Moonrise and HJG-1034, at the '
        + 'entered level, and nothing hidden or two jumps out', async () => {
            const start = await preparePlayerStart(runtimeFor(gameData()),
                new URLSearchParams(), () => 'peer-1');
            expect(start.systemId).toBe('nova:184');
            expect(discoveryLevel('nova:184')).toBe(DISCOVERY_ENTERED);
            expect(discoveryLevel('nova:145')).toBe(DISCOVERY_ENTERED);
            expect(discoveryLevel('nova:777')).toBe(DISCOVERY_UNKNOWN);
            expect(discoveryLevel('nova:133')).toBe(DISCOVERY_UNKNOWN);
            expect(discoveryLevel('nova:186')).toBe(DISCOVERY_UNKNOWN);
            expect(discoveryLevel('nova:999')).toBe(DISCOVERY_UNKNOWN);
        });

    it('judges a link\'s visibility by the bits the chär OnStart left',
        async () => {
            await preparePlayerStart(runtimeFor(gameData('b9')),
                new URLSearchParams(), () => 'peer-1');
            expect(discoveryLevel('nova:777')).toBe(DISCOVERY_ENTERED);
            expect(discoveryLevel('nova:145')).toBe(DISCOVERY_ENTERED);
        });

    it('an OnStart Xxxx explores that system alone', async () => {
        await preparePlayerStart(runtimeFor(gameData('X145')),
            new URLSearchParams('system=nova:999'), () => 'peer-1');
        // Faraway has no links; X145 gave HJG-1034 and nothing around it.
        expect(discoveryLevel('nova:999')).toBe(DISCOVERY_ENTERED);
        expect(discoveryLevel('nova:145')).toBe(DISCOVERY_ENTERED);
        expect(discoveryLevel('nova:133')).toBe(DISCOVERY_UNKNOWN);
        expect(discoveryLevel('nova:184')).toBe(DISCOVERY_UNKNOWN);
    });

    it('follows a ?system= start', async () => {
        await preparePlayerStart(runtimeFor(gameData()),
            new URLSearchParams('system=nova:145'), () => 'peer-1');
        for (const id of ['nova:145', 'nova:184', 'nova:133', 'nova:186']) {
            expect(discoveryLevel(id)).withContext(id).toBe(DISCOVERY_ENTERED);
        }
        expect(discoveryLevel('nova:999')).toBe(DISCOVERY_UNKNOWN);
    });

    it('never lowers what the record already holds', async () => {
        markDiscovered('nova:145', DISCOVERY_LANDED);
        await preparePlayerStart(runtimeFor(gameData()),
            new URLSearchParams(), () => 'peer-1');
        expect(discoveryLevel('nova:145')).toBe(DISCOVERY_LANDED);
    });

    describe('a saved pilot', () => {
        let original: PropertyDescriptor | undefined;
        beforeEach(() => {
            const map = new Map<string, string>();
            original = Object.getOwnPropertyDescriptor(globalThis,
                'localStorage');
            Object.defineProperty(globalThis, 'localStorage', {
                value: {
                    getItem: (k: string) => map.get(k) ?? null,
                    setItem: (k: string, v: string) => { map.set(k, v); },
                    removeItem: (k: string) => { map.delete(k); },
                    get length() { return map.size; },
                    key: (i: number) => [...map.keys()][i] ?? null,
                    clear: () => map.clear(),
                },
                configurable: true, writable: true,
            });
            map.set(SAVE_KEY, encodeSave({
                ...saveDefaults(), ship: SHIP, outfits: [],
                system: 'nova:184', discovery: [['nova:184', 1]],
            }));
        });
        afterEach(() => {
            if (original) {
                Object.defineProperty(globalThis, 'localStorage', original);
            } else {
                delete (globalThis as { localStorage?: unknown }).localStorage;
            }
        });

        it('gains nothing at a load: only New Pilot hands out the links',
            async () => {
                await preparePlayerStart(runtimeFor(gameData()),
                    new URLSearchParams(), () => 'peer-1');
                expect(discoveryLevel('nova:184')).toBe(DISCOVERY_ENTERED);
                expect(discoveryLevel('nova:145')).toBe(DISCOVERY_UNKNOWN);
            });
    });
});
