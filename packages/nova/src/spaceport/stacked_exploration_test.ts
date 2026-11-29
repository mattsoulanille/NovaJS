import 'jasmine';
import { SystemData } from 'novadatainterface/system_data';
import {
    getIntegrationGameData, getPluginGameData,
} from '../communication/simulation_test_fixture.js';
import { novaDataInstalled, requireNovaData } from '../test_support/nova_data_gate.js';
import {
    DISCOVERY_ENTERED, DISCOVERY_LANDED, DISCOVERY_UNKNOWN,
    discoveryNCBOperators, DiscoveryStore, drawnSystems,
    knownSystemProperties, loadDiscoveryStacks,
} from '../nova_plugin/player/index.js';
import { buildAdjacency } from './route.js';
import { systemVisible } from './system_graph_data.js';

/**
 * ============================================================================
 * Exploring one copy of a stacked system explores them all
 * ============================================================================
 *
 * Matthew (2026-11-28): "Culuria frequently swaps systems to change text
 * on the planet, I think. This seems to be causing the system to be
 * un-discovered. Is that supposed to happen?" It is not. ARPIA's Residio
 * is thirteen sÿst copies at one map position (arpia:769-844, each with
 * its own Culuria), picked by Visibility; its missions swap them while the
 * player is landed on Culuria, and NovaJS kept exploration per sÿst id, so
 * every swap showed a copy the player had never "visited".
 *
 * The original (reference "Stacked systems and exploration", 2026-11-28):
 * a copy explored at level 1 or 2 left the higher-numbered systems at the
 * SAME exact coordinates explored at that level (in the pilot file it
 * wrote, on the hidden copies too); the star map then showed the newly
 * visible copy labeled, with its own stellar and services, and `Exxx` on a
 * copy never visited was true. A renamed copy counted; a copy four map
 * units off did not; nothing carried down to a lower-numbered copy.
 * Residio's opening copy is the lowest-numbered (769), so exploring it
 * carries to every later chapter's copy.
 *
 * These specs pin that against the real data: ARPIA's Residio and stock's
 * own stacked Sol, through the store the map, the status bar and the NCB
 * operators all read.
 */

const RESIDIO = 'arpia:769';
/** "Residio;f", visible only under the bits of Culuria;f's chapter. */
const RESIDIO_F = 'arpia:837';
/** Every Residio copy at (-332, -227). */
const RESIDIO_COPIES = ['arpia:769', 'arpia:770', 'arpia:832', 'arpia:833',
    'arpia:834', 'arpia:835', 'arpia:836', 'arpia:837', 'arpia:840',
    'arpia:841', 'arpia:842', 'arpia:843', 'arpia:844'];

describe('ARPIA\'s Residio: a swapped-in copy stays explored', () => {
    async function bench() {
        const gameData = await getPluginGameData('arpia');
        if (!gameData) {
            return undefined;
        }
        const store = new DiscoveryStore();
        await loadDiscoveryStacks(gameData, store);
        return { gameData, store };
    }

    it('explores every copy at Residio\'s spot at the level reached', async () => {
        const b = await bench();
        if (!b) {
            pending('ARPIA plug-in not installed');
            return;
        }
        // The data is what the report describes: thirteen copies, one spot.
        const residio = await b.gameData.data.System.get(RESIDIO);
        for (const id of RESIDIO_COPIES) {
            const copy = await b.gameData.data.System.get(id);
            expect(copy.position).withContext(id).toEqual(residio.position);
        }
        b.store.mark(RESIDIO, DISCOVERY_LANDED);
        for (const id of RESIDIO_COPIES) {
            expect(b.store.level(id)).withContext(id).toBe(DISCOVERY_LANDED);
        }
        // A neighbour is still the dim unexplored ring.
        expect(b.store.level(residio.links[0])).toBe(DISCOVERY_UNKNOWN);
        // And the pilot's record holds only the copy they were in.
        expect(b.store.entries()).toEqual([[RESIDIO, DISCOVERY_LANDED]]);
    });

    it('draws the swapped-in copy labeled, with its services known', async () => {
        const b = await bench();
        if (!b) {
            pending('ARPIA plug-in not installed');
            return;
        }
        // Landed in the opening Residio; later a mission sets the bits of
        // Culuria;f's chapter, which hide it and show Residio;f.
        b.store.mark(RESIDIO, DISCOVERY_LANDED);
        const residioF = await b.gameData.data.System.get(RESIDIO_F);
        const chapter = /^\(b(\d+) & b(\d+)\)/.exec(residioF.visibility ?? '');
        expect(chapter).withContext(residioF.visibility).not.toBeNull();
        const bits = new Set([Number(chapter![1]), Number(chapter![2])]);
        const ids = (await b.gameData.ids).System;
        const systems: SystemData[] = await Promise.all(
            ids.map(id => b.gameData.data.System.get(id)));
        const visible = systems.filter(s => systemVisible(s, bits));
        const visibleIds = new Set(visible.map(s => s.id));
        expect(visibleIds.has(RESIDIO_F)).toBeTrue();
        expect(visibleIds.has(RESIDIO)).toBeFalse();

        const level = (id: string) => b.store.level(id);
        const discovered = visible.map(s => s.id)
            .filter(id => level(id) >= DISCOVERY_ENTERED);
        expect(discovered).toContain(RESIDIO_F);
        const drawn = drawnSystems(discovered, buildAdjacency(visible));
        for (const link of residioF.links) {
            if (visibleIds.has(link)) {
                expect(drawn.has(link)).withContext(link).toBeTrue();
            }
        }
        expect(knownSystemProperties(level(RESIDIO_F)))
            .toEqual({ identity: true, commerce: true });
    });

    it('answers Exxx for a copy the player was never in', async () => {
        const b = await bench();
        if (!b) {
            pending('ARPIA plug-in not installed');
            return;
        }
        b.store.mark(RESIDIO, DISCOVERY_ENTERED);
        const ops = discoveryNCBOperators(b.store.access,
            id => `arpia:${id}`);
        expect(ops.hasExplored(837)).toBeTrue();
        expect(ops.hasExplored(775)).toBeFalse();
    });

    it('carries nothing down to a lower-numbered copy', async () => {
        const b = await bench();
        if (!b) {
            pending('ARPIA plug-in not installed');
            return;
        }
        // First seen as Residio;f (837): the later copies 840-844 know it,
        // the opening Residio (769) and 770, 832-836 do not.
        b.store.mark(RESIDIO_F, DISCOVERY_ENTERED);
        expect(b.store.level('arpia:844')).toBe(DISCOVERY_ENTERED);
        expect(b.store.level('arpia:836')).toBe(DISCOVERY_UNKNOWN);
        expect(b.store.level(RESIDIO)).toBe(DISCOVERY_UNKNOWN);
    });
});

describe('stock\'s stacked Sol', () => {
    beforeEach(requireNovaData);

    it('is one place for exploration', async () => {
        if (!novaDataInstalled()) return;
        const gameData = await getIntegrationGameData();
        const store = new DiscoveryStore();
        await loadDiscoveryStacks(gameData, store);
        const [sol, laterSol] = await Promise.all([
            gameData.data.System.get('nova:130'),
            gameData.data.System.get('nova:531')]);
        expect(laterSol.position).toEqual(sol.position);
        store.mark('nova:130', DISCOVERY_ENTERED);
        expect(store.level('nova:531')).toBe(DISCOVERY_ENTERED);
    });
});
