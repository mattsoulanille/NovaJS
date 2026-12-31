import { DEFAULT_MISSILE_GUIDANCE } from '../nova_plugin/combat/index.js';
import { ENGINE_LIMITS } from '../nova_plugin/core/index.js';
import type { EngineLoader } from './engine_loader.js';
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
 * cannot fly such a ship either, and only a room that has it is refused. */
const MISSING = /is not in the data|: no such shïp|TS throws/;

interface Named { name?: string }
interface Tables {
    dataId: string;
    systems: Record<string, unknown>;
    gameData: Record<'Ship' | 'Weapon' | 'Outfit', Record<string, Named>>;
}

/** Why, in words for the player. */
function inPlainWords(why: string, { gameData }: Tables): string {
    const weapon = (id: string) => {
        const name = gameData.Weapon[id]?.name;
        return name ? `the weapon "${name}" (${id})` : `the weapon ${id}`;
    };
    const fighter = /wëap (.+) submunitions into a bay/.exec(why);
    if (fighter) {
        return `${weapon(fighter[1]!)} releases a fighter where its shot ends`;
    }
    const chain = /submunition chains of (.+): \d+, at most (\d+)/.exec(why);
    if (chain) {
        return `${weapon(chain[1]!)} releases weapons that release others, more than ${chain[2]} kinds in a chain`;
    }
    // Rarer ones, limits against broken data: the engine's own words.
    return `it does not take this game: ${why}`;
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

/**
 * Loads the tables into `engine` and asks it for every shïp and oütf in them.
 * Why the game can't be played on it, for the player to read ("the weapon
 * ... releases ..."), or undefined: then the tables are loaded, and there is a room
 * of no use in it. Before the first room, or on an instance of its own.
 *
 * Not told: what a single room is refused for (a shïp whose parts are in no
 * file, more rocks or planets than fit).
 */
export function whatRustCannotPlay(engine: EngineLoader, tables: Uint8Array): string | undefined {
    const read = JSON.parse(new TextDecoder().decode(tables)) as Tables;
    const refusal = (load: () => void): string | undefined => {
        try {
            load();
            return undefined;
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    };
    const refused = refusal(() => engine.loadTables(tables));
    if (refused !== undefined) {
        return inPlainWords(refused, read);
    }
    // One room for all of them, and two of half where something in it is
    // only missing: what is left at last is that thing alone, passed over.
    const sound: string[] = [];
    const ask = (some: readonly string[], roomOf: (some: readonly string[]) => string): string | undefined => {
        if (some.length === 0) {
            return undefined;
        }
        const why = refusal(() => engine.loadRoom(roomOf(some)));
        if (why === undefined) {
            sound.push(...some);
            return undefined;
        }
        if (!MISSING.test(why)) {
            return inPlainWords(why, read);
        }
        const half = some.length >> 1;
        return half === 0 ? undefined
            : ask(some.slice(0, half), roomOf) ?? ask(some.slice(half), roomOf);
    };
    const ofShips = ask(Object.keys(read.gameData.Ship), ships => roomWith(read, ships, [], ''));
    if (ofShips !== undefined || sound.length === 0) {
        return ofShips;
    }
    const giver = sound[0]!;
    return ask(Object.keys(read.gameData.Outfit), outfits => roomWith(read, [], outfits, giver));
}
