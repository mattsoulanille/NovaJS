import 'jasmine';
import { getDefaultControlBitNamespaces } from 'novadatainterface/control_bit_namespaces';
import { BatchRequest, BatchResponse } from '../../server/setup_routes.js';
import { clearSimulationGameDataCache, SimulationGameData } from './simulation_game_data.js';

/**
 * A fake fetch whose /preloadData.json answer is held until the spec
 * releases it, so a spec can order "staging loads an id" before "the
 * preload bundle lands" — the order CPU load produces in a browser.
 */
function makeFetch(preload: object, tables: { [type: string]: { [id: string]: unknown } }) {
    let releasePreload!: () => void;
    const preloadGate = new Promise<void>(resolve => releasePreload = resolve);
    const fake = (async (url: string, init?: RequestInit) => {
        const respond = (body: unknown) => ({
            ok: true, status: 200, json: async () => body,
        } as Response);
        if (String(url).endsWith('/preloadData.json')) {
            await preloadGate;
            return respond(preload);
        }
        if (init?.method === 'POST') {
            const request = JSON.parse(String(init.body)) as BatchRequest;
            const result: BatchResponse = {};
            for (const [type, ids] of Object.entries(request)) {
                result[type] = {};
                for (const id of ids) {
                    result[type][id] = id in (tables[type] ?? {})
                        ? { data: tables[type][id] }
                        : { error: `missing ${type}:${id}`, notFound: true };
                }
            }
            return respond(result);
        }
        // ids / control-bit routes: not under test.
        return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    return { fake, releasePreload };
}

describe('SimulationGameData preload', () => {
    it('keeps ids staged before the preload bundle lands', async () => {
        // Synthetic built-in ammo outfits are not in the preload bundle.
        // When the bundle arrived after makeSystem staged one, the bundle
        // REPLACED the cache, a later getCached missed, and that peer's
        // NPCs fired a tick late: a desync only the slow peer had.
        const staged = { id: 'nova:161:builtInAmmo', name: 'staged' };
        const bundled = { id: 'nova:128', name: 'bundled' };
        const { fake, releasePreload } = makeFetch(
            { Outfit: { 'nova:128': bundled } },
            { Outfit: { 'nova:161:builtInAmmo': staged } });
        const gameData = new SimulationGameData('', fake);
        gameData.ids.catch(() => { });
        gameData.controlBitNamespaces.catch(() => { });

        expect(await gameData.data.Outfit.get('nova:161:builtInAmmo'))
            .toEqual(staged as never);

        releasePreload();
        await gameData.loaded;

        expect(gameData.data.Outfit.getCached('nova:161:builtInAmmo'))
            .toEqual(staged as never);
        expect(gameData.data.Outfit.getCached('nova:128'))
            .toEqual(bundled as never);
    });

    it('caches /preloadData.json and /controlBitNamespaces.json per (fetch, baseUrl)', async () => {
        const counts = new Map<string, number>();
        const bundled = { id: 'nova:128', name: 'bundled' };
        const namespaces = getDefaultControlBitNamespaces();
        const sharedFetch = (async (url: string) => {
            const key = String(url);
            counts.set(key, (counts.get(key) ?? 0) + 1);
            if (key.endsWith('/preloadData.json')) {
                return { ok: true, status: 200, json: async () => ({ Outfit: { 'nova:128': bundled } }) } as Response;
            }
            if (key.endsWith('/controlBitNamespaces.json')) {
                return { ok: true, status: 200, json: async () => namespaces } as Response;
            }
            return { ok: true, status: 200, json: async () => ({}) } as Response;
        }) as unknown as typeof fetch;

        const first = new SimulationGameData('', sharedFetch);
        const second = new SimulationGameData('', sharedFetch);
        await Promise.all([first.loaded, second.loaded,
            first.controlBitNamespaces, second.controlBitNamespaces]);

        expect(counts.get('/preloadData.json')).toBe(1);
        expect(counts.get('/gameData/controlBitNamespaces.json')).toBe(1);
        expect(first.data.Outfit.getCached('nova:128')).toEqual(bundled as never);
        expect(second.data.Outfit.getCached('nova:128')).toEqual(bundled as never);

        // Clearing the cache for this fetch forces a fresh request.
        clearSimulationGameDataCache(sharedFetch);
        const third = new SimulationGameData('', sharedFetch);
        await Promise.all([third.loaded, third.controlBitNamespaces]);
        expect(counts.get('/preloadData.json')).toBe(2);
        expect(counts.get('/gameData/controlBitNamespaces.json')).toBe(2);
    });

    it('skips fetching /preloadData.json when constructed with seeded system data (hyperjump)', async () => {
        const fetchedUrls: string[] = [];
        const namespaces = getDefaultControlBitNamespaces();
        const fake = (async (url: string) => {
            fetchedUrls.push(String(url));
            return { ok: true, status: 200, json: async () => ({}) } as Response;
        }) as unknown as typeof fetch;

        const seededShip = { id: 'nova:128', name: 'Shuttle' };
        const gameData = new SimulationGameData('', fake, {
            seed: {
                ids: {} as never,
                controlBitNamespaces: namespaces,
                data: { Ship: { 'nova:128': seededShip } },
            },
        });
        await Promise.all([gameData.loaded, gameData.ids, gameData.controlBitNamespaces]);

        expect(fetchedUrls).toEqual([]);
        expect(gameData.data.Ship.getCached('nova:128')).toEqual(seededShip as never);
    });

    it('retries /preloadData.json on a later instance if an earlier fetch failed', async () => {
        let attempts = 0;
        const bundled = { id: 'nova:128', name: 'recovered' };
        const flakyFetch = (async (url: string) => {
            if (String(url).endsWith('/preloadData.json')) {
                attempts++;
                if (attempts === 1) {
                    return { ok: false, status: 503, json: async () => ({}) } as Response;
                }
                return { ok: true, status: 200, json: async () => ({ Outfit: { 'nova:128': bundled } }) } as Response;
            }
            return { ok: true, status: 200, json: async () => ({}) } as Response;
        }) as unknown as typeof fetch;

        spyOn(console, 'warn');
        const first = new SimulationGameData('', flakyFetch);
        await first.loaded;
        expect(attempts).toBe(1);

        const second = new SimulationGameData('', flakyFetch);
        await second.loaded;
        expect(attempts).toBe(2);
        expect(second.data.Outfit.getCached('nova:128')).toEqual(bundled as never);
    });
});
