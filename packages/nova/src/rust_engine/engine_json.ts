/**
 * JSON as the Rust engine reads it (rust/crates/sim/src/scene.rs): what
 * JSON itself has no word for is written in one agreed way.
 *
 *  - `-0` is written `-0.0`. JSON.stringify writes it as `0`, and an
 *    inertialess ship at rest has a velocity of -0.
 *  - Infinity and NaN are the strings "Infinity", "-Infinity", "NaN".
 *  - A Map is a list of pairs, a Set a list, both in their own order.
 *  - Of an object only what is its own and does not begin with `_`; of a
 *    Stat (core/stat.ts) what its getters say.
 */

// Stands for -0 in what JSON.stringify is given, and is replaced in its
// text. (Private-use characters: no name or id has them by accident.)
const NEGATIVE_ZERO = '\uE000-0\uE000';
const NEGATIVE_ZERO_TEXT = JSON.stringify(NEGATIVE_ZERO);

/** Deeper than any game state is: something holds a World, or itself. */
const MAX_DEPTH = 12;
const STAT_GETTERS = ['current', 'recharge', 'max', 'min'] as const;

/** A copy of `value` in plain objects and lists, as above, but with -0 as it is. */
export function jsonSafe(value: unknown, depth = 0): unknown {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value);
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (depth > MAX_DEPTH) {
        throw new Error(`Nested more than ${MAX_DEPTH} deep: not game state`);
    }
    if (value instanceof Map) {
        return [...value].map(([key, item]) =>
            [jsonSafe(key, depth + 1), jsonSafe(item, depth + 1)]);
    }
    if (value instanceof Set || Array.isArray(value)) {
        return Array.from(value as Iterable<unknown>, item => jsonSafe(item, depth + 1));
    }
    const from = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(from)) {
        if (!key.startsWith('_')) {
            out[key] = jsonSafe(from[key], depth + 1);
        }
    }
    for (const getter of STAT_GETTERS) {
        if (!(getter in out) && getter in from && typeof from[getter] === 'number') {
            out[getter] = jsonSafe(from[getter], depth + 1);
        }
    }
    return out;
}

/** `value` with every -0 replaced by its stand-in; itself, if it has none. */
function markNegativeZeros(value: unknown): unknown {
    if (typeof value === 'number') {
        return Object.is(value, -0) ? NEGATIVE_ZERO : value;
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    // (Copied only where there is one: most rows have none.)
    if (Array.isArray(value)) {
        let list: unknown[] | undefined;
        for (let i = 0; i < value.length; i++) {
            const marked = markNegativeZeros(value[i]);
            if (!Object.is(marked, value[i])) {
                list ??= value.slice();
                list[i] = marked;
            }
        }
        return list ?? value;
    }
    const from = value as Record<string, unknown>;
    let object: Record<string, unknown> | undefined;
    for (const key of Object.keys(from)) {
        const marked = markNegativeZeros(from[key]);
        if (!Object.is(marked, from[key])) {
            object ??= { ...from };
            object[key] = marked;
        }
    }
    return object ?? value;
}

/** The text of a JSON-safe value. */
export function engineJson(value: unknown): string {
    const marked = markNegativeZeros(value);
    const text = JSON.stringify(marked);
    return Object.is(marked, value) ? text : text.replaceAll(NEGATIVE_ZERO_TEXT, '-0.0');
}

// (As NEGATIVE_ZERO.)
const INFINITE = '\uE000inf\uE000';

/**
 * The text of player records. An infinite number, which JSON.stringify makes
 * null of, is written 1e400: no f64 either, but no less than that, and the
 * engine then says that it can't take it instead of missing something else.
 * What is no number at all has no such word, and throws.
 */
export function recordsJson(records: unknown): string {
    let infinite = false;
    const mark = (value: unknown): unknown => {
        if (typeof value === 'number' && !Number.isFinite(value)) {
            if (Number.isNaN(value)) {
                throw new Error('a record with a number that is none');
            }
            infinite = true;
            return (value < 0 ? '-' : '') + INFINITE;
        }
        return value;
    };
    // (Seldom there: looked for first, and only then copied.)
    const has = (value: unknown): boolean => typeof value === 'number' ? !Number.isFinite(value)
        : typeof value === 'object' && value !== null && Object.values(value).some(has);
    const copy = (value: unknown): unknown => {
        if (Array.isArray(value)) {
            return value.map(copy);
        }
        return typeof value === 'object' && value !== null
            ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, copy(inner)]))
            : mark(value);
    };
    const text = engineJson(has(records) ? copy(records) : records);
    return infinite ? text.replaceAll(`"-${INFINITE}"`, '-1e400').replaceAll(`"${INFINITE}"`, '1e400') : text;
}
