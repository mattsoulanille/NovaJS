import { AsteroidData } from 'novadatainterface/asteroid_data';
import { BaseData } from 'novadatainterface/base_data';
import { GameDataInterface, PreloadData } from 'novadatainterface/game_data_interface';
import { Gettable } from 'novadatainterface/gettable';
import { isNovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { NovaDataType } from 'novadatainterface/nova_data_interface';
import { NovaIDs } from 'novadatainterface/nova_ids';
import { CronData } from 'novadatainterface/cron_data';
import { GovtData } from 'novadatainterface/govt_data';
import { DudeData } from 'novadatainterface/dude_data';
import { FleetData } from 'novadatainterface/fleet_data';
import { JunkData } from 'novadatainterface/junk_data';
import { OopsData } from 'novadatainterface/oops_data';
import { MissionData } from 'novadatainterface/mission_data';
import { OutfitData } from 'novadatainterface/outfit_data';
import { PersData } from 'novadatainterface/pers_data';
import { PlanetData } from 'novadatainterface/planet_data';
import { PlayerStartData } from 'novadatainterface/player_start_data';
import { RankData } from 'novadatainterface/rank_data';
import { ShipData } from 'novadatainterface/ship_data';
import { SpriteSheetData } from 'novadatainterface/sprite_sheet_data';
import { SystemData } from 'novadatainterface/system_data';
import { WeaponData } from 'novadatainterface/weapon_data';
import urlJoin from 'url-join';
import {
    controlBitNamespacesPath, dataFingerprintPath, idsPath,
} from '../../common/game_data_paths.js';
import type { DataDeclaration } from '../../communication/rollback_protocol.js';
import {
    ControlBitNamespaces, getDefaultControlBitNamespaces,
} from 'novadatainterface/control_bit_namespaces';
import { BatchDataFetcher } from './batch_data_fetcher.js';

/**
 * Weapons, each given only once every shot it releases, and what those
 * release in turn, is cached too: the simulation reads them with getCached.
 *
 * A shot may release itself, or be in a ring of shots that release each
 * other, so each id is visited once a walk. Whether an id is cached says
 * nothing about its submunitions: a seed fills the cache without a load.
 */
class WeaponGettable extends Gettable<WeaponData> {
    /** The walk over what each weapon releases, by the weapon's id. */
    private readonly released = new Map<string, Promise<void>>();

    override async get(id: string, priority = 0) {
        const weapon = await super.get(id, priority);
        let released = this.released.get(id);
        if (!released) {
            released = this.loadReleased(weapon, new Set([id]), priority);
            this.released.set(id, released);
            released.catch(error => {
                // One that does not exist never will: said once, and the
                // weapon does without it. Another failure is tried again.
                if (isNovaIDNotFoundError(error)) {
                    this.released.set(id, Promise.resolve());
                } else {
                    this.released.delete(id);
                }
            });
        }
        await released;
        return weapon;
    }

    private async loadReleased(weapon: WeaponData, visited: Set<string>,
        priority: number): Promise<void> {
        if (weapon.type !== 'ProjectileWeaponData') {
            return;
        }
        await Promise.all(weapon.submunitions.map(async ({ id }) => {
            if (visited.has(id)) {
                return;
            }
            visited.add(id);
            await this.loadReleased(
                await super.get(id, priority), visited, priority);
        }));
    }
}

export type SimulationGameDataResources = Pick<GameDataInterface['data'],
    'Ship' | 'Outfit' | 'Weapon' | 'Planet' | 'System' | 'Govt' | 'Dude'
    | 'Fleet' | 'Junk' | 'Oops' | 'SpriteSheet' | 'Asteroid' | 'Mission'
    | 'Pers' | 'Cron' | 'PlayerStart' | 'Rank'>;

export interface SimulationGameDataInterface {
    readonly data: SimulationGameDataResources;
    readonly ids: Promise<NovaIDs>;
    readonly preloadData?: Promise<PreloadData>;
    readonly controlBitNamespaces?: Promise<ControlBitNamespaces>;
    readonly loaded?: Promise<void>;
    getSettings?(file: string): Promise<unknown>;
    /** The settings files read so far (SimulationGameData). */
    readonly settingsRead?: { readonly [file: string]: unknown };
}

/**
 * Game data a fresh SimulationGameData starts with instead of fetching
 * it: the sim worker's, on a system entry, from the main thread's caches
 * (client/next_hop_prefetch.ts). `data` is { type: { id: value } } of
 * values exactly as the server serves them; `ids` the id catalog;
 * `settings` the settings files already read (controls.json: every
 * simulating world's ControlsPlugin reads it before staging starts).
 *
 * DETERMINISM: a seed only changes WHEN a value is in the cache, never
 * what it is, and it is merged under the fetches (never replacing an
 * entry; see preload()). It must hold no more than the staging that
 * follows would have loaded anyway — the system resource list is what
 * genesis stages, by construction — because simulation code may never
 * branch on cache warmth (Gettable.getCached).
 */
export interface GameDataSeed {
    ids?: NovaIDs;
    settings?: { [file: string]: unknown };
    data: { [type: string]: { [id: string]: unknown } };
    /** Preloaded universe tables, when already held by the caller. */
    preloadData?: PreloadData;
    /** Server control-bit namespace mapping, when already held by the caller. */
    controlBitNamespaces?: ControlBitNamespaces;
}

const defaultFetch: typeof fetch =
    (...args: Parameters<typeof fetch>) => fetch(...args);

/**
 * Module-scoped caches of static server metadata keyed by `(fetchImpl, baseUrl)`.
 * Using a WeakMap on `fetchImpl` gives automatic isolation and GC for tests
 * that pass fresh fake fetches, while default `fetch` calls in the same JS
 * context share one request per `baseUrl`.
 */
const preloadDataCache = new WeakMap<typeof fetch, Map<string, Promise<PreloadData>>>();
const controlBitNamespacesCache =
    new WeakMap<typeof fetch, Map<string, Promise<ControlBitNamespaces>>>();

function getCachedMetadata<T>(
    cache: WeakMap<typeof fetch, Map<string, Promise<T>>>,
    fetchImpl: typeof fetch,
    baseUrl: string,
    loader: () => Promise<T>,
): Promise<T> {
    let byBaseUrl = cache.get(fetchImpl);
    if (!byBaseUrl) {
        byBaseUrl = new Map();
        cache.set(fetchImpl, byBaseUrl);
    }
    let cached = byBaseUrl.get(baseUrl);
    if (!cached) {
        const pending = loader();
        byBaseUrl.set(baseUrl, pending);
        pending.catch(() => {
            if (byBaseUrl!.get(baseUrl) === pending) {
                byBaseUrl!.delete(baseUrl);
            }
        });
        cached = pending;
    }
    return cached;
}

/** Clears cached preloadData and controlBitNamespaces entries (for tests). */
export function clearSimulationGameDataCache(fetchImpl: typeof fetch = defaultFetch): void {
    preloadDataCache.delete(fetchImpl);
    controlBitNamespacesCache.delete(fetchImpl);
}

const seedEncoder = new TextEncoder();
const seedDecoder = new TextDecoder();

/**
 * Serializes a {@link GameDataSeed} into UTF-8 JSON bytes so the main thread
 * can transfer a copied `ArrayBuffer` zero-copy to the sim worker (avoiding
 * structured-cloning the large object graph in `postMessage`).
 */
export function encodeGameDataSeed(seed: GameDataSeed): Uint8Array {
    return seedEncoder.encode(JSON.stringify(seed));
}

/** Decodes a {@link GameDataSeed} produced by {@link encodeGameDataSeed}. */
export function decodeGameDataSeed(bytes: ArrayBuffer | Uint8Array): GameDataSeed {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return JSON.parse(seedDecoder.decode(view)) as GameDataSeed;
}

export interface SimulationGameDataOptions {
    seed?: GameDataSeed;
}

/**
 * The cached values of `types` (a system resource list's data) that
 * `gameData` holds right now, as a seed's `data`. Starts no loads.
 */
export function cachedSeedData(gameData: SimulationGameDataInterface,
    types: { [type: string]: readonly string[] | undefined }):
    GameDataSeed['data'] {
    const seed: GameDataSeed['data'] = {};
    for (const [type, ids] of Object.entries(types)) {
        const gettable = Object.hasOwn(gameData.data, type)
            ? gameData.data[type as keyof SimulationGameDataResources]
            : undefined;
        if (!gettable || !ids) {
            continue;
        }
        const gotten = gettable.gotten as Record<string, unknown>;
        const table: { [id: string]: unknown } = {};
        let any = false;
        for (const id of ids) {
            if (id in gotten) {
                table[id] = gotten[id];
                any = true;
            }
        }
        if (any) {
            seed[type] = table;
        }
    }
    return seed;
}

export class SimulationGameData implements SimulationGameDataInterface {
    public readonly data: SimulationGameDataResources;
    public readonly ids: Promise<NovaIDs>;
    readonly preloadData: Promise<PreloadData>;
    readonly controlBitNamespaces: Promise<ControlBitNamespaces>;
    public loaded = Promise.resolve();

    /**
     * `baseUrl` lets node tooling (the desync analyzer, the
     * cross-engine node client) consume the *running server's* exact
     * parse over HTTP instead of re-parsing Nova_Data locally — a
     * local re-parse can genuinely differ for plugin content, which
     * poisons replay-based forensics. Browsers pass nothing: their
     * fetches are same-origin relative.
     *
     * `fetchImpl` replaces the global fetch for every request this
     * instance makes (the JSON routes and the batched data POSTs);
     * the round-trip meter (round_trip_meter.ts) injects latency and
     * counts sequential round trips through it.
     */
    private readonly batchFetcher: BatchDataFetcher;

    constructor(private baseUrl = '',
        private readonly fetchImpl: typeof fetch = defaultFetch,
        options: SimulationGameDataOptions = {}) {
        this.batchFetcher = new BatchDataFetcher(baseUrl, 0, fetchImpl);
        this.data = {
            Ship: this.addGettable<ShipData>(NovaDataType.Ship),
            Outfit: this.addGettable<OutfitData>(NovaDataType.Outfit),
            Weapon: this.addWeaponGettable(),
            Planet: this.addGettable<PlanetData>(NovaDataType.Planet),
            System: this.addGettable<SystemData>(NovaDataType.System),
            Govt: this.addGettable<GovtData>(NovaDataType.Govt),
            Dude: this.addGettable<DudeData>(NovaDataType.Dude),
            Fleet: this.addGettable<FleetData>(NovaDataType.Fleet),
            Junk: this.addGettable<JunkData>(NovaDataType.Junk),
            Oops: this.addGettable<OopsData>(NovaDataType.Oops),
            SpriteSheet: this.addGettable<SpriteSheetData>(NovaDataType.SpriteSheet),
            Asteroid: this.addGettable<AsteroidData>(NovaDataType.Asteroid),
            Mission: this.addGettable<MissionData>(NovaDataType.Mission),
            Pers: this.addGettable<PersData>(NovaDataType.Pers),
            Cron: this.addGettable<CronData>(NovaDataType.Cron),
            PlayerStart: this.addGettable<PlayerStartData>(NovaDataType.PlayerStart),
            Rank: this.addGettable<RankData>(NovaDataType.Rank),
        };

        if (options.seed) {
            this.seed(options.seed.data);
            for (const [file, value] of Object.entries(
                options.seed.settings ?? {})) {
                this.settingsRead[file] = value;
                this.settings.set(file, Promise.resolve(value));
            }
        }
        this.preloadData = this.resolvePreload(options.seed);
        this.loaded = this.preloadData.then(() => { });
        this.ids = options.seed?.ids
            ? Promise.resolve(options.seed.ids) : this.getIds();
        this.controlBitNamespaces = options.seed?.controlBitNamespaces
            ? Promise.resolve(options.seed.controlBitNamespaces)
            : this.getControlBitNamespaces();
    }

    private readonly settings = new Map<string, Promise<unknown>>();
    /** The settings files read so far, by file (a seed's `settings`). */
    readonly settingsRead: { [file: string]: unknown } = {};

    /**
     * A settings file (controls.json), read once per instance: the files
     * are static for the server's lifetime, and every simulating world
     * built on this cache reads controls.json before its staging starts.
     * Each caller gets its own copy.
     */
    async getSettings(file: string): Promise<unknown> {
        let read = this.settings.get(file);
        if (!read) {
            read = this.getJson(urlJoin('/settings', file)).then(value => {
                this.settingsRead[file] = value;
                return value;
            });
            this.settings.set(file, read);
            read.catch(() => this.settings.delete(file));
        }
        return structuredClone(await read);
    }

    /**
     * Merges `tables` ({ type: { id: value } }) into the caches: an id
     * already cached keeps its value (MERGE, never replace — see
     * preload()). See GameDataSeed for when this is sound.
     */
    seed(tables: GameDataSeed['data']): void {
        for (const [type, values] of Object.entries(tables)) {
            const resource = Object.hasOwn(this.data, type)
                ? this.data[type as keyof SimulationGameDataResources]
                : undefined;
            if (!resource) {
                continue;
            }
            const gotten = resource.gotten as Record<string, unknown>;
            for (const [id, value] of Object.entries(values)) {
                if (!(id in gotten)) {
                    gotten[id] = value;
                }
            }
        }
    }

    private mergePreloadData(data: PreloadData): void {
        for (const [uncastKey, val] of Object.entries(data)) {
            const key = uncastKey as keyof typeof data;
            const resource = this.data[key as keyof SimulationGameDataResources];
            if (resource) {
                // MERGE, never replace: the bundle can land after
                // makeSystem has staged ids it does not hold (the
                // synthetic built-in ammo/weapon outfits). Replacing
                // the cache dropped them, so a later getCached
                // missed on that peer alone and its NPCs fired a
                // tick late: a desync under CPU load.
                const gotten = resource.gotten as Record<string, unknown>;
                for (const [id, value] of Object.entries(val as object)) {
                    if (!(id in gotten)) {
                        gotten[id] = value;
                    }
                }
            }
        }
    }

    private resolvePreload(seed?: GameDataSeed): Promise<PreloadData> {
        if (seed?.preloadData !== undefined) {
            this.mergePreloadData(seed.preloadData);
            return Promise.resolve(seed.preloadData);
        }
        // A hyperjump sim worker seeded with the destination system's
        // genesis data already holds everything makeSystem needs: reuse
        // an in-memory preload cache if present, but never kick off a
        // redundant ~2 MB /preloadData.json fetch over the network.
        if (seed && Object.keys(seed.data).length > 0) {
            const alreadyCached = preloadDataCache.get(this.fetchImpl)?.get(this.baseUrl);
            if (!alreadyCached) {
                return Promise.resolve({} as PreloadData);
            }
            return alreadyCached.then(data => {
                this.mergePreloadData(data);
                return data;
            }, () => ({} as PreloadData));
        }
        return this.preload();
    }

    private async preload() {
        // Purely a cache warmer; a missing preload bundle must not
        // wedge `loaded` (node tooling servers may not serve it).
        try {
            const data = await getCachedMetadata(
                preloadDataCache,
                this.fetchImpl,
                this.baseUrl,
                () => this.getJson('/preloadData.json') as Promise<PreloadData>,
            );
            this.mergePreloadData(data);
            return data;
        } catch (e) {
            console.warn('Failed to preload game data:', e);
            return {} as PreloadData;
        }
    }

    private async getJson(url: string): Promise<unknown> {
        const response = await this.fetchImpl(
            this.baseUrl ? urlJoin(this.baseUrl, url) : url);
        if (!response.ok) {
            throw new Error(`${url}: HTTP ${response.status}`);
        }
        return response.json();
    }

    private addGettable<T extends BaseData>(dataType: NovaDataType): Gettable<T> {
        // Route through the batch fetcher so the many per-id metadata
        // loads on join coalesce into batched POSTs. Gettable's caching
        // and dedup sit above this, unchanged.
        return new Gettable<T>((id: string): Promise<T> => {
            return this.batchFetcher.fetch<T>(dataType, id);
        });
    }

    private addWeaponGettable(): WeaponGettable {
        return new WeaponGettable((id: string): Promise<WeaponData> => {
            return this.batchFetcher.fetch<WeaponData>(NovaDataType.Weapon, id);
        });
    }

    private dataDeclaration?: Promise<DataDeclaration | undefined>;

    /**
     * The served game data's fingerprint and plug-in summary (bring-your-
     * own data, docs/byo_data.md): what this peer declares on joinRequest.
     * The server's for its own files, the page's local host for a picked
     * folder — the same URL either way. Fetched once; undefined when the
     * server serves none (an older server).
     */
    getDataDeclaration(): Promise<DataDeclaration | undefined> {
        if (!this.dataDeclaration) {
            this.dataDeclaration = this.getJson(dataFingerprintPath + '.json')
                .then(json => {
                    const { fingerprint, plugins } = json as DataDeclaration;
                    return typeof fingerprint === 'string' && Array.isArray(plugins)
                        ? { fingerprint, plugins } : undefined;
                }, e => {
                    console.warn('No game data fingerprint:', e);
                    return undefined;
                });
        }
        return this.dataDeclaration;
    }

    private async getIds(): Promise<NovaIDs> {
        return await this.getJson(idsPath + '.json') as NovaIDs;
    }

    /**
     * The server's control-bit namespace mapping (see
     * novadatainterface/control_bit_namespaces.ts). Older servers do not
     * serve it; the default (no plug-ins, stock numbering) keeps a save's
     * stock bits round-tripping and parks the rest.
     */
    private async getControlBitNamespaces(): Promise<ControlBitNamespaces> {
        try {
            return await getCachedMetadata(
                controlBitNamespacesCache,
                this.fetchImpl,
                this.baseUrl,
                () => this.getJson(controlBitNamespacesPath + '.json') as
                    Promise<ControlBitNamespaces>,
            );
        } catch (e) {
            console.warn('Failed to load control bit namespaces:', e);
            return getDefaultControlBitNamespaces();
        }
    }
}
