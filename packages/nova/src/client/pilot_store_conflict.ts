/**
 * Which copy of a pilot key wins when localStorage and IndexedDB both hold
 * one and they differ (client/pilot_store.ts, migration).
 *
 * A localStorage copy is NOT automatically the newer one. An old-build tab
 * left open across a deploy keeps writing its periodic and pagehide saves
 * there from stale memory; its next checkpoint re-reads a history that has
 * moved away (so it looks empty) and writes a one-checkpoint history; and
 * a pilot it opens after the move loads as nothing and starts from the
 * defaults. Any of those must lose to the real pilot in IndexedDB. So the
 * localStorage copy wins only when its CONTENT proves it is further along:
 *
 *  - a save (`<saveKey>`): a strictly later in-game date. (The envelope has
 *    no wall-clock time; the date only moves forward in play, and a
 *    default-start save is on the scenario's first day.) Same day: the
 *    stored copy stays.
 *  - a history (`<saveKey>:history`): it EXTENDS the stored one — a larger
 *    `nextId` (ids are never reused) AND it still holds the stored
 *    history's newest checkpoint. A history rebuilt from nothing fails the
 *    second test however many checkpoints it has.
 *  - a discovery record (`<saveKey>:discovery`): levels only ever rise, so
 *    the two are MERGED (the higher level of each system); nothing is lost
 *    either way.
 *  - anything else (quarantines, backups): the stored copy stays.
 *
 * The caller keeps the loser under a backup key, so no outcome loses data;
 * a loser that only lost a tie is marked `contested` so the player can be
 * offered it back.
 */

/** The decision for one key. */
export type ConflictResolution =
    | { readonly winner: 'local' }
    /**
     * `contested`: the local copy lost only a tie (it is not provably
     * OLDER either), so it may be the player's real progress.
     */
    | { readonly winner: 'stored', readonly contested: boolean }
    /** Both are subsumed by `value` (a discovery merge). */
    | { readonly winner: 'merged', readonly value: string };

type KeyKind = 'save' | 'history' | 'discovery' | 'other';

/** What kind of pilot data `key` holds, by its suffix after the save key. */
export function pilotKeyKind(key: string): KeyKind {
    const match = /^novajs:save(?::pilot-[^:]+)?(:.*)?$/.exec(key);
    if (!match) {
        return 'other';
    }
    switch (match[1]) {
        case undefined:
            return 'save';
        case ':history':
            return 'history';
        case ':discovery':
            return 'discovery';
        default:
            return 'other';
    }
}

function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined;
}

/** A save envelope's in-game date as one sortable number. */
function saveDay(text: string): number | undefined {
    const date = record(record(record(parse(text))?.data)?.date);
    const { year, month, day } = date ?? {};
    if (typeof year !== 'number' || typeof month !== 'number'
        || typeof day !== 'number') {
        return undefined;
    }
    return year * 10000 + month * 100 + day;
}

interface HistoryShape { nextId: number; ids: string[] }

function historyShape(text: string): HistoryShape | undefined {
    const history = record(parse(text));
    const checkpoints = history?.checkpoints;
    if (!history || typeof history.nextId !== 'number'
        || !Array.isArray(checkpoints)) {
        return undefined;
    }
    return {
        nextId: history.nextId,
        ids: checkpoints.map(c => String(record(c)?.id)),
    };
}

function historyExtends(local: string, stored: string): boolean {
    const l = historyShape(local);
    const s = historyShape(stored);
    if (!l || !s || l.nextId <= s.nextId) {
        return false;
    }
    const newest = s.ids.at(-1);
    return newest === undefined || l.ids.includes(newest);
}

/**
 * A local history that got as far as the stored one (nextId) but went its
 * own way: not provably older. A history rebuilt from nothing (a small
 * nextId) is.
 */
function historyDiverged(local: string, stored: string): boolean {
    const l = historyShape(local);
    const s = historyShape(stored);
    return Boolean(l && s && l.nextId >= s.nextId);
}

function mergeDiscovery(local: string, stored: string): string | undefined {
    const l = record(parse(local));
    const s = record(parse(stored));
    if (!l || !s || l.version !== s.version || !Array.isArray(l.entries)
        || !Array.isArray(s.entries)) {
        return undefined;
    }
    const levels = new Map<unknown, unknown>();
    for (const entries of [s.entries, l.entries]) {
        for (const entry of entries) {
            if (!Array.isArray(entry) || typeof entry[1] !== 'number') {
                return undefined;
            }
            const current = levels.get(entry[0]);
            if (typeof current !== 'number' || entry[1] > current) {
                levels.set(entry[0], entry[1]);
            }
        }
    }
    return JSON.stringify({ ...s, entries: [...levels] });
}

/** Decides between two differing copies of `key` (see the header). */
export function resolveConflict(key: string, local: string, stored: string):
    ConflictResolution {
    switch (pilotKeyKind(key)) {
        case 'save': {
            const l = saveDay(local);
            const s = saveDay(stored);
            return l !== undefined && (s === undefined || l > s)
                ? { winner: 'local' }
                : { winner: 'stored', contested: l !== undefined && l === s };
        }
        case 'history':
            return historyExtends(local, stored) ? { winner: 'local' }
                : { winner: 'stored', contested: historyDiverged(local, stored) };
        case 'discovery': {
            const merged = mergeDiscovery(local, stored);
            return merged === undefined
                ? { winner: 'stored', contested: false }
                : { winner: 'merged', value: merged };
        }
        default:
            return { winner: 'stored', contested: false };
    }
}
