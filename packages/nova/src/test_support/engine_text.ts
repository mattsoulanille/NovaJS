const STAT = ['current', 'max', 'recharge', 'min'];

/**
 * Whether the Rust engine reads in its text what the game has: the first
 * place where `text` (parsed) says anything else than `value`, or undefined.
 *
 * For specs of the texts' makers (rust_engine/), and with nothing of theirs
 * in it: this is the format as rust/crates/sim/src/scene.rs takes it, put
 * down a second time from the reader's side.
 */
export function misread(text: unknown, value: unknown, at = ''): string | undefined {
    const say = () => `${at}: ${typeof text === 'object' ? JSON.stringify(text) : `${Object.is(text, -0) ? '-0' : text}`}`
        + ` for ${Object.is(value, -0) ? '-0' : value}`;
    if (typeof value === 'number') {
        const same = Number.isFinite(value) ? Object.is(text, value) : text === String(value);
        return same ? undefined : say();
    }
    if (value === null || typeof value !== 'object') {
        return text === value ? undefined : say();
    }
    if (value instanceof Map || value instanceof Set || Array.isArray(value)) {
        const items: unknown[] = [...value];
        if (!Array.isArray(text) || text.length !== items.length) {
            return say();
        }
        for (const [i, item] of items.entries()) {
            // (JSON has null for a hole in a list.)
            const why = misread(text[i], item === undefined ? null : item, `${at}[${i}]`);
            if (why) {
                return why;
            }
        }
        return undefined;
    }
    if (text === null || typeof text !== 'object' || Array.isArray(text)) {
        return say();
    }
    const [said, has] = [text as Record<string, unknown>, value as Record<string, unknown>];
    const names = Object.keys(has).filter(name => !name.startsWith('_') && has[name] !== undefined);
    if (STAT.every(getter => typeof has[getter] === 'number')) {
        names.push(...STAT.filter(getter => !names.includes(getter)));
    }
    const extra = Object.keys(said).find(name => !names.includes(name));
    if (extra !== undefined) {
        return `${at}.${extra}: there is none`;
    }
    for (const name of names) {
        const why = misread(said[name], has[name], `${at}.${name}`);
        if (why) {
            return why;
        }
    }
    return undefined;
}
