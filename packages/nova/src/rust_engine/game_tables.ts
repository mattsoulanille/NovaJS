import type { NovaIDs } from 'novadatainterface/nova_ids';
import type { OutfitData } from 'novadatainterface/outfit_data';
import type { ShipData } from 'novadatainterface/ship_data';
import type { SystemData } from 'novadatainterface/system_data';
import type { WeaponData } from 'novadatainterface/weapon_data';
import { isBrokenResourceError } from 'novadatainterface/broken_resource_error';
import { isNovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { sha256Hex } from 'novaparse/data_fingerprint';
import type { SimulationGameDataInterface, SimulationGameDataResources } from '../client/gamedata/simulation_game_data.js';
import { keptPromise } from '../common/kept_promise.js';
import { loadWithRetries } from '../nova_plugin/core/index.js';
import { engineJson, jsonSafe } from './engine_json.js';
import { buildSystemOrder } from './system_order.js';

/**
 * ============================================================================
 * The game's tables, as the Rust engine loads them
 * ============================================================================
 *
 * The engine is loaded with two texts: the TABLES, all of the game's data
 * that it reads, the same for every system, and the ROOM (room_text.ts).
 * This makes the first, from the parsed files: the server's own, or a
 * player's (docs/byo_data.md). Not from rows that came over the network:
 * JSON has dropped the sign of every -0 and all of Infinity in them, and
 * the tables would be others than their server's. A client asks for its
 * server's instead (`engineTablesPath`).
 *
 * One text of one data set and one build: `dataId` is a hash of all the
 * rest, the system order included, and a room names the tables it was made
 * for by it. The bytes are compared with nothing and read by the engine
 * alone (sim::tables), so what is written here is its format.
 */
export interface GameTables {
    /** The text, in UTF-8: `{"dataId":"...","systemOrder":[...],...}`. */
    readonly bytes: Uint8Array<ArrayBuffer>;
    readonly dataId: string;
    /**
     * Rows that the data set lists and does not have, or cannot read (a
     * plug-in's broken shïp), each with the reason. TypeScript plays without them until
     * something names one, and so does the engine: it refuses what needs it.
     */
    readonly missing: readonly MissingRow[];
}
export interface MissingRow { type: string; id: string; reason: string }

export interface GameTablesOptions {
    /**
     * Called between rows, and waited for: where something else runs on the
     * same thread (the server's rooms) it lets that have its turn. Without
     * it the rows are asked for many at a time, so that the workers that
     * convert a player's sprite sheets (client/byo/sheet_pool.ts) all work.
     */
    breathe?: () => void | Promise<void>;
}

type Row<T extends keyof SimulationGameDataResources> =
    Awaited<ReturnType<SimulationGameDataResources[T]['get']>>;

/** How many rows are asked for at once, where nothing has to breathe. */
const BATCH = 64;

class Rows {
    readonly missing: MissingRow[] = [];

    constructor(private readonly gameData: SimulationGameDataInterface,
        readonly breathe: (() => void | Promise<void>) | undefined) { }

    /**
     * A row, or `lacking`: the error of one that the data set does not have
     * or cannot read, and never will. Any other failure passes (a file that
     * could not be opened just then), so it is tried again and at last
     * thrown: these tables are kept, and one row less in them would stay so.
     */
    private get<T extends keyof SimulationGameDataResources>(type: T, id: string):
        Promise<{ row: Row<T>, lacking?: undefined } | { lacking: Error }> {
        return loadWithRetries(async () => {
            try {
                return { row: await this.gameData.data[type].get(id) as Row<T> };
            } catch (e) {
                if (isNovaIDNotFoundError(e) || isBrokenResourceError(e)) {
                    return { lacking: e };
                }
                throw e;
            }
        }, `${type} ${id}`);
    }

    /**
     * `use` for each row, in the order of `ids`. One that the data set lacks
     * is `missing`; with `needed`, the whole fails, as makeSystem does for
     * every room: no table of these rows is whole without it.
     */
    async each<T extends keyof SimulationGameDataResources>(type: T,
        ids: readonly string[], needed: boolean,
        use: (id: string, row: Row<T>) => void | Promise<void>): Promise<void> {
        const batch = this.breathe ? 1 : BATCH;
        for (let i = 0; i < ids.length; i += batch) {
            const some = ids.slice(i, i + batch);
            const rows = await Promise.all(some.map(id => this.get(type, id)));
            for (const [k, got] of rows.entries()) {
                const id = some[k]!;
                if (!got.lacking) {
                    await use(id, got.row);
                } else if (needed) {
                    throw got.lacking;
                } else {
                    this.missing.push({ type, id, reason: got.lacking.message });
                }
            }
            await this.breathe?.();
        }
    }
}

/** The text in pieces, encoded as they come: no one long string, no one long pause. */
class Text {
    private readonly encoder = new TextEncoder();
    private readonly pieces: Uint8Array[] = [];
    private length = 0;

    add(text: string) {
        const piece = this.encoder.encode(text);
        this.pieces.push(piece);
        this.length += piece.length;
    }

    /** All of it behind `free` bytes that are the caller's to fill. */
    async join(free: number, breathe?: () => void | Promise<void>) {
        const all = new Uint8Array(free + this.length);
        let at = free;
        for (const piece of this.pieces) {
            all.set(piece, at);
            at += piece.length;
            await breathe?.();
        }
        return all;
    }
}

/** `"id":row,"id":row,...` of an object, row by row. */
class ObjectText {
    private first = true;
    constructor(private readonly text: Text) { }

    add(key: string, json: string) {
        this.text.add(`${this.first ? '' : ','}${JSON.stringify(key)}:${json}`);
        this.first = false;
    }
}

const sorted = (ids: readonly string[] | undefined) => [...ids ?? []].sort();

/** The sheet a shïp or wëap is drawn with, whose hulls are its shape. */
function sheetOf(row: ShipData | WeaponData): string | undefined {
    return 'animation' in row ? row.animation?.images?.baseImage?.id : undefined;
}

/** The names in an object of several, in their order: the engine's JSON reader sorts them. */
function namesInOrder(names: readonly string[]): string[] | undefined {
    return names.length > 1 ? [...names] : undefined;
}

export async function makeGameTables(gameData: SimulationGameDataInterface,
    { breathe }: GameTablesOptions = {}): Promise<GameTables> {
    const ids: NovaIDs = await gameData.ids;
    const rows = new Rows(gameData, breathe);
    const systemOrder = await buildSystemOrder();
    await breathe?.();

    // What a shot or ship is hit by is its sheet's hulls, so a row whose
    // sheet does not load is as missing as if it did not load itself (the
    // engine would refuse all of the tables). Sheets first, for that: they
    // stand behind the rows in the text.
    const sheets = new Map<string, string>();
    const badSheets = new Map<string, string>();
    const drawn = async <T extends 'Ship' | 'Weapon'>(type: T, listed: readonly string[]) => {
        const loaded = new Map<string, Row<T>>();
        await rows.each(type, sorted(listed), false, (id, row) => { loaded.set(id, row); });
        const wanted = new Set<string>();
        for (const row of loaded.values()) {
            const sheet = sheetOf(row);
            if (sheet !== undefined && !sheets.has(sheet) && !badSheets.has(sheet)) {
                wanted.add(sheet);
            }
        }
        const missed = rows.missing.length;
        await rows.each('SpriteSheet', [...wanted], false, (id, { hulls }) => {
            sheets.set(id, engineJson(hulls));
        });
        // (Said of the rows below, which are what somebody misses.)
        for (const { id, reason } of rows.missing.splice(missed)) {
            badSheets.set(id, reason);
        }
        for (const [id, row] of loaded) {
            const reason = badSheets.get(sheetOf(row) ?? '');
            if (reason !== undefined) {
                loaded.delete(id);
                rows.missing.push({ type, id, reason: `its sprite sheet: ${reason}` });
            }
        }
        return loaded;
    };
    const ships = await drawn('Ship', ids.Ship);
    const weapons = await drawn('Weapon', ids.Weapon);

    const text = new Text();
    const outfitOrder: Record<string, string[] | undefined> = {};
    const weaponOrder: Record<string, string[] | undefined> = {};
    const table = async <R>(name: string, some: Iterable<[string, R]>) => {
        text.add(`${name}:{`);
        const object = new ObjectText(text);
        for (const [id, row] of some) {
            object.add(id, engineJson(jsonSafe(row)));
            await breathe?.();
        }
        text.add('}');
    };

    text.add(`{"systemOrder":${JSON.stringify(systemOrder)},"gameData":{`);
    await table('"Ship"', ships);
    await table(',"Weapon"', weapons);

    const outfits = new Map<string, OutfitData>();
    const keepOutfit = (id: string, outfit: OutfitData) => { outfits.set(id, outfit); };
    await rows.each('Outfit', sorted(ids.Outfit), false, keepOutfit);
    // The oütfs a wëap makes of itself (`<wëap>:builtInWeapon`,
    // `:builtInAmmo`) are in no list of ids: the shïps that have one name it.
    // (Any other that a save brings the engine makes itself, of its wëap.)
    const named = new Set<string>();
    for (const [id, ship] of ships) {
        const stock = Object.keys(ship.outfits ?? {});
        outfitOrder[id] = namesInOrder(stock);
        for (const outfit of stock) {
            if (!outfits.has(outfit)) {
                named.add(outfit);
            }
        }
    }
    // (One that nothing defines is no news: TypeScript can't build that
    // shïp either, and the engine says so of the shïp.)
    const known = new Set(rows.missing.map(row => `${row.type} ${row.id}`));
    await rows.each('Outfit', [...named].filter(id => !known.has(`Outfit ${id}`)), false, keepOutfit);
    for (const [id, outfit] of outfits) {
        weaponOrder[id] = namesInOrder(Object.keys(outfit.weapons ?? {}));
    }
    await table(',"Outfit"', outfits);

    // What makeSystem stages whole for every room: without one of these
    // rows no room can be built, in either engine.
    const govts = new Map<string, unknown>();
    await rows.each('Govt', sorted(ids.Govt), true, (id, govt) => { govts.set(id, govt); });
    await table(',"Govt"', govts);
    text.add('}');

    text.add(`,"outfitOrder":${engineJson(outfitOrder)}`);
    text.add(`,"weaponOrder":${engineJson(weaponOrder)}`);

    text.add(',"hulls":{"spriteSheets":{');
    const hulls = new ObjectText(text);
    for (const [id, json] of sheets) {
        hulls.add(id, json);
        await breathe?.();
    }
    text.add('}}');

    // What else a record may name, that is or is not there: spöbs, and
    // whose animation (sim::wire).
    const otherIds = {
        Planet: [] as string[], planet: [] as string[],
        asteroid: [] as string[], asteroidDebris: [] as string[],
    };
    await rows.each('Planet', sorted(ids.Planet), false, (id, planet) => {
        otherIds.Planet.push(id);
        if (planet.animation) {
            otherIds.planet.push(id);
        }
    });
    await rows.each('Asteroid', sorted(ids.Asteroid), false, (id, asteroid) => {
        if (asteroid.animation) {
            otherIds.asteroid.push(id);
        }
        if (asteroid.debrisAnimation) {
            otherIds.asteroidDebris.push(id);
        }
    });
    text.add(`,"otherIds":${engineJson(otherIds)}`);

    // The galaxy, the ränks and the jünk: what flies by the map, and what
    // the legal records and the contraband scan read.
    const systems = new Map<string, SystemData>();
    await rows.each('System', ids.System, true, (id, system) => { systems.set(id, system); });
    const law = {
        systems: [...systems].map(([id, { govt, links, position }]) =>
            ({ id, govt: govt ?? null, links, position })),
        ranks: [] as unknown[],
        junk: [] as unknown[],
    };
    await rows.each('Rank', ids.Rank ?? [], true, (id, { affilGovt, weight, rankFlags }) => {
        law.ranks.push({ id, affilGovt, weight, rankFlags });
    });
    const junk: Record<string, unknown> = {};
    await rows.each('Junk', ids.Junk ?? [], true, (id, { name, lcName, scanMask, multiplies, decays }) => {
        law.junk.push({ id, name, lcName, scanMask, multiplies, decays });
        junk[id] = { multiplies, decays };
    });
    const galaxy = Object.fromEntries(sorted(ids.System).map(id => {
        const { links, position, planets, avgShips } = systems.get(id)!;
        return [id, { links, position: [position[0], position[1]], planets, avgShips }];
    }));
    text.add(`,"systems":${engineJson(jsonSafe(galaxy))}`);
    text.add(`,"law":${engineJson(jsonSafe(law))}`);
    text.add(`,"junk":${engineJson(jsonSafe(
        Object.fromEntries(sorted(ids.Junk).map(id => [id, junk[id]]))))}}`);

    // The hash is of the text without `dataId`, which is then written in
    // front of it, over its first brace: the text is made once.
    const head = (dataId: string) => new TextEncoder().encode(`{"dataId":"${dataId}",`);
    const free = head('0'.repeat(64)).length - 1;
    const bytes = await text.join(free, breathe);
    const dataId = await sha256Hex(bytes.subarray(free));
    bytes.set(head(dataId));
    return { bytes, dataId, missing: rows.missing };
}

/**
 * One data set's tables, made at the first asking and then kept. A failure
 * is not. What they lack is told in the log: the server's, or the page's.
 */
export class GameTablesCache {
    readonly get: () => Promise<GameTables>;

    constructor(gameData: SimulationGameDataInterface, options: GameTablesOptions = {}) {
        this.get = keptPromise(async () => {
            const tables = await makeGameTables(gameData, options);
            const { missing } = tables;
            if (missing.length > 0) {
                console.warn(`The Rust engine's tables lack ${missing.length} rows that the game data cannot give: `
                    + missing.slice(0, 10).map(({ type, id, reason }) => `${type} ${id} (${reason})`).join(', ')
                    + (missing.length > 10 ? ', ...' : ''));
            }
            return tables;
        });
    }
}
