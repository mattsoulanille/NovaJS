// The names of TypeScript's components (`new Component<...>('Name')`) against
// the Rust engine's lists of them:
//  - every name in a list there must be a real one, or it silently never fits;
//  - every TS component must be in one group of sim::known: hashed (the digest's
//    COMPONENTS), read but not hashed (`unhashed`), or
//    refused (REFUSED). A new one is refused by the engine anyway; this says so.
// Exit 1 and list the strays otherwise.
//
//   node ts_harness/refusal_names.mjs
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const rustDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(rustDir, '..');

function walk(dir, ext, out = []) {
    for (const name of readdirSync(dir)) {
        if (['node_modules', 'target', 'dist', 'demo'].includes(name)) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, ext, out);
        else if (p.endsWith(ext)) out.push(p);
    }
    return out;
}

/** The name of every component the TypeScript has (its tests' and demos' own left out). */
export function tsComponents() {
    const ts = new Set();
    for (const f of walk(join(repo, 'packages'), '.ts')) {
        if (/_test\.ts$|\.d\.ts$/.test(f)) continue;
        const s = readFileSync(f, 'utf8').replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/[^\n]*/g, '');
        for (const m of s.matchAll(/\bnew\s+Component\b/g)) {
            // (Its type may be an object over several lines, with functions in it: up to the first `('`.)
            const name = s.slice(m.index).match(/^new\s+Component\s*(?:<(?:(?!new\s+Component\b)[^])*?>)?\s*\(\s*(?:(['"])(\w+)\1|\w+)/);
            if (!name) throw new Error(`${f}: what is this component's name? ${s.slice(m.index, m.index + 80)}`);
            if (name[2]) ts.add(name[2]);
        }
    }
    return [...ts].sort();
}

const names = body => [...body.replace(/\/\/[^\n]*/g, '').matchAll(/"([^"\s]+)"/g)].map(m => m[1]);
const LISTS = /const (UNSUPPORTED\w*|PLAYER_COMPONENTS|PILOT_COMPONENTS|ESCORT_COMPONENTS|CARRIED|PROVIDED|REFUSED)\s*:\s*&\[&str\]\s*=\s*&\[(.*?)\];/gs;

/** sim::known's groups. */
export function knownComponents() {
    const read = f => readFileSync(join(rustDir, 'crates/sim/src', f), 'utf8');
    const part = (text, from, to) => { const t = text.split(from)[1]?.split(to)[0]; if (!t) throw new Error(`where is ${from}?`); return t; };
    const known = read('known.rs');
    return {
        hashed: names(part(read('digest/components.rs'), '\ndigest_components! {', '\n}')),
        unhashed: names(part(known, 'pub fn unhashed(', '\n}')),
        refused: names(part(known, 'pub const REFUSED: &[&str] = &[', '\n];')),
    };
}

function check() {
    const ts = new Set(tsComponents()), strays = [];
    let lists = 0;
    for (const f of walk(join(rustDir, 'crates'), '.rs')) {
        for (const m of readFileSync(f, 'utf8').matchAll(LISTS)) {
            lists++;
            for (const n of names(m[2])) if (!ts.has(n)) strays.push(`${f.slice(rustDir.length + 1)} ${m[1]}: "${n}" is not a TS component`);
        }
    }
    const groups = knownComponents();
    for (const [g, list] of Object.entries(groups)) {
        if (!list.length) strays.push(`no component is ${g}?`);
        for (const n of list) if (!ts.has(n)) strays.push(`sim::known: ${g} "${n}" is not a TS component`);
    }
    for (const n of ts) {
        const of = Object.keys(groups).filter(g => groups[g].includes(n));
        if (of.length !== 1) strays.push(`sim::known: TS component ${n} is ${of.join(' and ') || 'in no group'}`);
    }
    strays.forEach(s => console.log(s));
    if (strays.length) process.exit(1);
    console.log(`REFUSAL NAMES OK (${lists} lists, ${ts.size} TS components: ${Object.entries(groups).map(([g, l]) => `${l.length} ${g}`).join(', ')})`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) check();
