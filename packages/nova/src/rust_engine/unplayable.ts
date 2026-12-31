import { DEFAULT_MISSILE_GUIDANCE } from '../nova_plugin/combat/index.js';
import { ENGINE_LIMITS } from '../nova_plugin/core/index.js';
import { EngineBrokenError, EngineLoader } from './engine_loader.js';
import { engineJson, jsonSafe } from './engine_json.js';

/**
 * ============================================================================
 * Whether the Rust engine can play a game at all
 * ============================================================================
 *
 * It does not play some kinds of weapon (rust/REPORT.md, appendix C). It
 * says so by itself, but late: loading the tables it only notes which shïps
 * and oütfs have one, and refuses the first room that can hold such a thing,
 * or the pilot who brings it. A player is to know before the game begins.
 *
 * There is no list of these kinds here, which would drift from the engine's.
 * It is asked: with a room in which every shïp of the game may appear and
 * every oütf be given. Only its answer is put into other words.
 */

/** What the engine says of data that does not hold together. TypeScript
 * cannot fly such a ship either, and only a room that has it is refused.
 * (It names the first thing wrong and no more, hence `withoutGaps`.) */
const MISSING = /is not in the data|: no such shïp|TS throws/;

interface Named { name?: string }
interface Tables {
    dataId: string;
    systems: Record<string, unknown>;
    gameData: {
        Ship: Record<string, Named & { outfits?: Record<string, number> }>,
        Weapon: Record<string, Named>,
        Outfit: Record<string, Named & { weapons?: Record<string, number> }>,
    };
    outfitOrder: Record<string, string[]>;
    weaponOrder: Record<string, string[]>;
}

/** Words that are not ours (the engine's, a plug-in's name): one line, and not all of a long one. */
export function briefly(words: string): string {
    const line = words.replace(/\s+/g, ' ').trim();
    return line.length > MAX_WORDS ? line.slice(0, MAX_WORDS - 1) + '…' : line;
}
const MAX_WORDS = 160;

/** Why the engine says no, in a sentence for the player. `nameOf`: what a wëap is called.
 * `rarely`: how one begins that has no words of its own here. */
export function inPlainWords(why: string, nameOf: (weapon: string) => string | undefined,
    rarely = 'This game\'s data has something that the Rust engine does not take'): string {
    const weapon = (id: string) => {
        const name = briefly(nameOf(id) ?? '');
        return name ? `the weapon "${name}" (${id})` : `the weapon ${id}`;
    };
    const fighter = /wëap (.+) submunitions into a bay/.exec(why);
    if (fighter) {
        return `This game's data has ${weapon(fighter[1]!)}, which releases a fighter where its shot ends`;
    }
    const chain = /submunition chains of (.+): \d+, at most (\d+)/.exec(why);
    if (chain) {
        return `This game's data has ${weapon(chain[1]!)}, which releases weapons that release others, more than ${chain[2]} kinds in a chain`;
    }
    if (/^system order /.test(why)) {
        // (It goes on with every system of both.)
        return 'The Rust engine was made for another version of this game (its systems are others)';
    }
    // Rarer ones, limits against broken data.
    return `${rarely} (${briefly(why)})`;
}

/** An empty system where `ships` may appear, and a person who gives `outfits`. */
function roomWith({ dataId, systems }: Tables, ships: readonly string[],
    outfits: readonly string[], giver: string): string {
    const spawner = {
        targetCount: 0, nextSpawn: -1,
        entries: ships.length === 0 ? [] : [{
            weight: 1, dude: { aiType: 1, govt: null, ships: ships.map(id => ({ id, weight: 1 })) },
        }],
        persEntries: outfits.length === 0 ? [] : [{
            id: 'giver', name: '', subtitle: '', ship: giver, govt: null, aiType: 1, chance: 1,
            credits: 0, grant: { outfits, count: 1, chance: 1 },
        }],
    };
    return engineJson({
        dataId, scene: 'all of the game', system: Object.keys(systems)[0], instance: 'x',
        fixedDeltaMs: 1000 / 60,
        genesis: {
            time: { time: 0, delta_s: 0, delta_ms: 0, frame: 0 },
            rng: [1, 2, 3, 4], idCounter: 0, entities: [],
        },
        statics: [{ uuid: 'npc spawner', name: 'npc spawner', components: { NpcSpawner: spawner } }],
        order: ['npc spawner'],
        systemInterference: 0, systemGovt: null,
        encounters: { asteroids: {}, spawn: { readBits: [], tests: {} } },
        defenseFleets: {},
        rules: { limits: jsonSafe(ENGINE_LIMITS), missileGuidance: DEFAULT_MISSILE_GUIDANCE },
    });
}

/** `row`'s `list` without what `there` has not, and its place in `order` with it. */
function prune<L extends string>(rows: Record<string, { [list in L]?: Record<string, number> }>, list: L,
    order: Record<string, string[]>, there: object): boolean {
    let gaps = false;
    for (const [id, row] of Object.entries(rows)) {
        const named = Object.entries<number>(row[list] ?? {});
        const kept = named.filter(([name]) => Object.hasOwn(there, name));
        if (kept.length < named.length) {
            gaps = true;
            rows[id] = { ...row, [list]: Object.fromEntries(kept) };
            if (order[id]) {
                order[id] = order[id].filter(name => Object.hasOwn(there, name));
            }
        }
    }
    return gaps;
}

/**
 * The tables without the oütfs that a shïp and the wëaps that an oütf only
 * names, or undefined if there are none. Of a shïp that lacks a part the
 * engine says just that, whatever else it mounts.
 */
function withoutGaps(tables: Tables): Tables | undefined {
    const { gameData, outfitOrder, weaponOrder } = tables;
    const whole = {
        ...tables,
        gameData: { ...gameData, Ship: { ...gameData.Ship }, Outfit: { ...gameData.Outfit } },
        outfitOrder: { ...outfitOrder }, weaponOrder: { ...weaponOrder },
    };
    const gaps = [
        prune(whole.gameData.Outfit, 'weapons', whole.weaponOrder, gameData.Weapon),
        prune(whole.gameData.Ship, 'outfits', whole.outfitOrder, gameData.Outfit),
    ];
    return gaps.includes(true) ? whole : undefined;
}

/** The tables with every shïp as its bare hull. */
function withBareHulls(tables: Tables): Tables {
    const Ship = Object.fromEntries(Object.entries(tables.gameData.Ship)
        .map(([id, ship]) => [id, { ...ship, outfits: {} }]));
    return { ...tables, gameData: { ...tables.gameData, Ship }, outfitOrder: {} };
}

/**
 * Loads the tables into `engine` and asks it for every shïp and oütf in them.
 * Why the game can't be played on it, in a sentence for the player, or
 * undefined: then the tables are loaded, and there may be a room of no use
 * on it. Before the first room, or on an instance of its own.
 *
 * An oütf that nobody has or sells refuses the game as well. That is meant:
 * a crön, a mission or a plug-in's next version may give it, and a game that
 * stops in the middle is worse than one played on TypeScript.
 *
 * Not told: what a single room is refused for when it is entered, and that
 * room is then TypeScript's to play. A shïp whose parts are in no file, more
 * rocks or planets than fit, and a wëap that only an armed stellar has: the
 * tables have no row of a stellar.
 */
export function whatRustCannotPlay(engine: EngineLoader, tables: Uint8Array): string | undefined {
    const read = JSON.parse(new TextDecoder().decode(tables)) as Tables;
    const nameOf = (id: string) => read.gameData.Weapon[id]?.name;
    /** What it says, or undefined if it takes it. A broken one is told as it is. */
    const refusal = (load: () => void): string | undefined => {
        try {
            load();
            return undefined;
        } catch (e) {
            if (e instanceof EngineBrokenError) {
                throw e;
            }
            return e instanceof Error ? e.message : String(e);
        }
    };
    const ask = () => {
        const refused = refusal(() => engine.loadTables(tables));
        if (refused !== undefined) {
            return inPlainWords(refused, nameOf);
        }
        let changed = false;
        const loadChanged = (others: Tables) => {
            changed = true;
            return refusal(() => engine.loadTables(new TextEncoder().encode(engineJson(others))));
        };
        const whole = withoutGaps(read);
        const why = (whole && loadChanged(whole)) ?? whatOfAny(whole ?? read,
            room => refusal(() => engine.loadRoom(room)), loadChanged);
        if (changed) {
            engine.loadTables(tables);
        }
        return why === undefined ? undefined : inPlainWords(why, nameOf);
    };
    try {
        return ask();
    } catch (e) {
        if (e instanceof EngineBrokenError) {
            return e.message;
        }
        throw e;
    }
}

/**
 * The first thing that the engine has against a shïp or oütf of `tables`,
 * which are loaded. `refusal` is of a room; `load` puts other tables there.
 */
function whatOfAny(tables: Tables, refusal: (room: string) => string | undefined,
    load: (others: Tables) => string | undefined): string | undefined {
    /** One room for all of them, and two of half where something in it is
     * only missing: what is left at last is that thing alone, passed over. */
    const ask = (some: readonly string[], roomOf: (some: readonly string[]) => string,
        sound: string[] = []): string | undefined => {
        if (some.length === 0) {
            return undefined;
        }
        const why = refusal(roomOf(some));
        if (why === undefined) {
            sound.push(...some);
            return undefined;
        }
        if (!MISSING.test(why)) {
            return why;
        }
        const half = some.length >> 1;
        return half === 0 ? undefined
            : ask(some.slice(0, half), roomOf, sound) ?? ask(some.slice(half), roomOf, sound);
    };
    const sound: string[] = [];
    const askShips = () =>
        ask(Object.keys(tables.gameData.Ship), ships => roomWith(tables, ships, [], ''), sound);

    let why = askShips();
    if (why === undefined && sound.length === 0) {
        // Somebody must give the oütfs: a bare hull does.
        why = load(withBareHulls(tables)) ?? askShips();
    }
    if (why !== undefined || sound.length === 0) {
        // (Without one hull that flies there is no game, in either engine.)
        return why;
    }
    const giver = sound[0]!;
    return ask(Object.keys(tables.gameData.Outfit), outfits => roomWith(tables, [], outfits, giver));
}
