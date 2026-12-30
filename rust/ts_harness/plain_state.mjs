// Whether two peers of one room are in one state, by names (`state_by_name`): what tells only how a state came to be is let pass, and nothing else. For two_joiners.mjs.
// Each exception is named here, with who reads it in the engine and why no reader sees a difference (the table is DESIGN_BASELINE.md 6.6). None is good for a tick whose digests differ, and how often
// each was needed is counted: `differs` says so. What a new reader of one of these fields sees has to be looked at anew; one that sees a difference ends the exception.
// What stands beside a field and decides something stays in the text and is compared there. For `reinforcement_day` that matters: the digest does not tell its absence from the same day in `calls`.
//   node ts_harness/plain_state.mjs --check     that each lets pass what it is for, and not what is beside it (tiny.sh)

/** The items of a printed list whose items end with `},` at `at` + 4 spaces. */
const items = (list, at) => list.split(new RegExp(`(?<=^${at}    \\},\n)`, 'm'));
const by = key => (a, b) => { const [v, u] = [key(a), key(b)]; return v < u ? -1 : v > u ? 1 : 0; };
/** The world's own list `name`, by `key`, each key's own order as it was. */
const sorted = (name, key) => (text, was) => text.replace(new RegExp(`^( {4}${name}: \\[\n)([^]*?)(^ {4}\\],)`, 'm'), (_, a, list, z) => { was(list); return a + items(list, '    ').sort(by(key)).join('') + z; });
const NONE_SET = /^( {16}stellar: )(None|Some\(\n +StellarTarget \{\n(?: +\w+: None,\n)+ +\},\n +\)),$/gm;

/** name -> (text, was, system) => text. `was` gets what stood there: where that is not the same for both, the exception was needed. */
export const EXCEPTIONS = {
    'insertion_order, next_insertion': (text, was) => {
        const ranks = new Map([...text.matchAll(/\binsertion_order: (\d+)/g)].map(m => Number(m[1])).sort((a, b) => a - b).map((n, k) => [n, k]));
        return text.replace(/\binsertion_order: (\d+)/g, (_, n) => { was(n); return `insertion_order: rank ${ranks.get(Number(n))}`; }).replace(/^ *next_insertion: \d+,\n/m, t => { was(t); return ''; });
    },
    'gate_arrivals past n_gate': (text, was) => text.replace(/^( +)n_gate: (\d+),\n\1gate_arrivals: \[\n([^]*?)^\1\],\n/gm, (_, at, n, list) => {
        const all = items(list, at);
        was(all.slice(Number(n)).join(''));
        return `${at}n_gate: ${n},\n${at}gate_arrivals: [\n${all.slice(0, Number(n)).join('')}${at}],\n`;
    }),
    'flags': (text, was) => text.replace(/^ {4}flags: Flags\(\n +\d+,\n +\),\n/m, t => { was(t); return ''; }),
    'pilots, their order': sorted('pilots', e => e),
    'aggression, the order of the pilots': sorted('aggression', e => e.match(/victim: ([^]*?)\n {12}aggressor:/)[1]),
    'haggles, the order of the ships and of the two kinds': sorted('haggles', e => `${e.match(/ship: ([^]*?)\n {12}player:/)[1]} ${/ channel: None,/.test(e) ? 0 : 1}`),
    'live, the order of the missions': (text, was) => text.replace(/^( +)live: \[\n([^]*?)^\1\],/gm, (_, at, list) => {
        was(list);
        return `${at}live: [\n${items(list, at).sort(by(e => Number(e.match(/ mission: (\d+)/)?.[1]))).join('')}${at}],`;
    }),
    'bits, Genesis or Latched': (text, was) => text.replace(/^( +bits: )(Genesis|Latched\(\n +\d+,\n +\)),$/gm, (_, a, b) => { was(b); return `${a}there,`; }),
    'disowned, of a ship that no bay launched': (text, was) => text.split(/(?<=^ {8}\},\n)/m).map(e => / launched: true,/.test(e) ? e
        : e.replace(/^( +disowned: )(None|Some\(\n +true,\n +\)),$/m, (_, a, b) => { was(b); return `${a}None,`; })).join(''),
    // (A peer of this name owns every fighter that a bay launched and nobody else does, so whether the engine wrote the name down is the same: `owned_by`. One that is disowned is nobody's, and any other name stays.)
    'owner of a launched fighter, sim or none': (text, was) => text.split(/(?<=^ {8}\},\n)/m).map(e => !/ launched: true,/.test(e) || !/^ {16}disowned: None,/m.test(e) ? e
        : e.replace(/^( {16}owner: )(None|Some\(\n +"sim",\n +\)),$/m, (_, a, b) => { was(b); return `${a}None,`; })).join(''),
    // (`returning` and `hit_types` stay and are compared. Ships alone: a shot, a beam, a blast or a rock's debris strikes with its hurtbox.)
    'hurtbox of a fighter that flies home no more': (text, was) => text.split(/(?<=^ {8}\},\n)/m).map(e => !/^ +kind: Ship,/m.test(e) || / returning: true,/.test(e) || !/^ +hit_types: Some\(/m.test(e) ? e
        : e.replace(/^( +)hurtbox: (?:None|Some\(\n[^]*?^\1\)),\n/m, (t, at) => { was(t); return `${at}hurtbox: of no use,\n`; })).join(''),
    // (It had no hit box yet, so it got no hurtbox, and none later; a joiner's is made of the hit box. One that has another than that is unlike.)
    'hurtbox of a fighter called home in the tick of its launch': (text, was) => text.split(/(?<=^ {8}\},\n)/m).map(e => !/^ +kind: Ship,/m.test(e) || !/ returning: true,/.test(e) || !/^ +hit_types: Some\(/m.test(e) ? e
        : e.replace(/^( +)hurtbox: None,\n/m, (t, at) => { const hit = e.match(/^( +)hitbox: (Some\(\n[^]*?^\1\)),\n/m); if (!hit) return t; was(e.match(/^ {8}(\S.*): Entity \{$/m)[1]); return `${at}hurtbox: ${hit[2]},\n`; })).join(''),
    // (`reinforcement_day` stays and is compared: `consider_player_call` reads it alone.)
    'calls': (text, was, system) => text.replace(/^( {16}reinforcement_day: (None|Some\(\n +(\S+),\n +\)),\n {16}calls: )(None|Some\(\n +\[(.*)\],\n +\)),\n/gm, (_, head, day, today, calls, list) => {
        was(calls);
        if (day === 'None' && calls === 'None') return `${head}None,\n`;
        // (The list that the digest makes: the day of the latest call from here in the place of the older one, or behind all.)
        const map = new Map([...(list ?? '').matchAll(/\("((?:[^"\\]|\\.)*)", ([^()]+)\)/g)].map(m => [m[1], m[2]]));
        if (day !== 'None') map.set(system, today);
        return `${head}${JSON.stringify([...map])},\n`;
    }),
    'stellar, with no key set': (text, was) => text.replace(NONE_SET, (_, a, b) => { was(b); return `${a}None,`; }),
    // (Its kind stays. The name that it is for the digest has.)
    'origin of a blast, which wëap or shïp of one name': (text, was) => text.replace(/^( +origin: (?:Weapon|Ship)\(\n +)(\d+),$/gm, (_, a, n) => { was(n); return `${a}any,`; }),
    'a group in which there is nothing': (text, was) => text.replace(/^ {12}\w+: \w+ \{\n(?: {16}\w+: (?:None|false),\n)+ {12}\},\n/gm, t => { was(t); return ''; })
        .replace(/^ {20}(?:status|extra|travel|world_entity|npc_extra|escort|player|mission|fleet): (?:None|Some\(\n +\d+,\n +\)),\n/gm, t => { was(t); return ''; }),
};

/** Good only one way: who was there earlier may lack what a later joiner has. What `was` gets of these is whose it is. */
const ONLY_THE_FIRST = ['hurtbox of a fighter called home in the tick of its launch'];

/** `text` with nothing in it that an exception is for; `seen(name, what)` is told what stood there. `system`: which sÿst the room is. */
export function plain(text, system, seen = () => { }) {
    for (const [name, change] of Object.entries(EXCEPTIONS)) text = change(text, t => seen(name, t), system);
    return text;
}

/**
 * What is unlike in two states of a tick at which both have the same digest: undefined if nothing is, else the first line, with some before it. `used` (a Map) counts the exceptions that were needed.
 * `a` and `b`: {digest, state}; `a` was there no later than `b`.
 */
export function differs(a, b, system, used) {
    if (!a.digest || a.digest !== b.digest) throw new Error('no exception is good where the digests differ');
    const seen = [new Map(), new Map()], [x, y] = [a, b].map((p, i) => plain(p.state, system, (name, t) => seen[i].set(name, `${seen[i].get(name) ?? ''}${t}\n`)).split('\n'));
    for (const name of Object.keys(EXCEPTIONS)) if (seen[0].get(name) !== seen[1].get(name)) used.set(name, (used.get(name) ?? 0) + 1);
    for (const name of ONLY_THE_FIRST) {
        const [first, later] = seen.map(m => (m.get(name) ?? '').split('\n').filter(Boolean)), alone = later.filter(u => !first.includes(u));
        if (alone.length) return `${name}: ${alone.join(', ')} has none for the later one alone`;
    }
    const k = y.findIndex((l, j) => l !== x[j]), at = k < 0 ? Math.min(x.length, y.length) : k;
    return k < 0 && x.length === y.length ? undefined : `${y.slice(Math.max(0, at - 5), at + 1).map(l => l.trim()).join(' ')}, instead of ${x[at]?.trim()}`;
}

/** Counts of several runs as one text: `add` a run's output, which has a line `LET PASS {...}`. */
export class LetPass {
    #used = new Map();
    add(text) { for (const m of text.matchAll(/^LET PASS (\{.*\})$/gm)) for (const [k, n] of Object.entries(JSON.parse(m[1]))) this.#used.set(k, (this.#used.get(k) ?? 0) + n); }
    toString() { return `Let pass as the same (plain_state.mjs), in so many comparisons of two states: ${Object.keys(EXCEPTIONS).map(k => `${k} ${this.#used.get(k) ?? 0}`).join('; ')}.`; }
}

if (process.argv[1] === import.meta.filename && process.argv.includes('--check')) {
    const some = (v, at = 16) => v === undefined ? 'None' : `Some(\n${' '.repeat(at + 4)}${v},\n${' '.repeat(at)})`;
    const call = (day, calls) => `                reinforcement_day: ${some(day)},\n                calls: ${some(calls)},\n`, haggle = (ship, channel, asks) => `        Haggle {\n            ship: ${ship},\n            player: p,\n            channel: ${some(channel, 12)},\n            asks: ${asks},\n        },\n`;
    const list = (name, ...l) => `    ${name}: [\n${l.join('')}    ],\n`, hit = (victim, by) => `        Entry {\n            victim: ${victim},\n            aggressor: ${by},\n        },\n`;
    const fighter = (launched, gone) => `        A: Entity {\n                launched: ${launched},\n                disowned: ${some(gone)},\n        },\n`;
    const owned = (launched, owner, gone) => `        A: Entity {\n                launched: ${launched},\n                owner: ${some(owner)},\n                disowned: ${some(gone)},\n        },\n`;
    const wing = (kind, home, box, hits = true) => `        A: Entity {\n                returning: ${home},\n                    kind: ${kind},\n                    hitbox: ${some('Hull', 20)},\n                    hurtbox: ${some(box === true ? 'Hull' : box || undefined, 20)},\n                    hit_types: ${some(hits ? '16' : undefined, 20)},\n        },\n`;
    const gone = (name, ...l) => `            ${name}: [\n${l.join('')}            ],\n`, ship = (uuid, mission) => `                Live {\n                    uuid: ${uuid},\n                    mission: ${mission},\n                },\n`;
    const from = (kind, n) => `                        origin: ${kind}(\n                            ${n},\n                        ),\n`;
    const HERE = '[("nova:128", 3.0)]', stellar = v => `                stellar: Some(\n                    StellarTarget {\n                        target: ${v},\n                        cleared: None,\n                    },\n                ),\n`;
    const CASES = [
        // [exception, whether they are the same, one, the other]
        ['calls', true, call('3.0'), call('3.0', HERE)],
        ['calls', true, call('3.0', '[]'), call('3.0', HERE)],
        ['calls', true, call('5.0', HERE), call('5.0', '[("nova:128", 5.0)]')],
        ['calls', true, call('3.0', '[("nova:130", 1.0)]'), call('3.0', '[("nova:130", 1.0), ("nova:128", 3.0)]')],
        ['a list with the call from here, and no day', false, call('3.0', HERE), call(undefined, HERE)],
        ['the same, and none in the list', false, call('3.0'), call(undefined, HERE)],
        ['another day', false, call('3.0'), call('4.0', '[("nova:128", 4.0)]')],
        ['a call from another system is missing', false, call('3.0'), call('3.0', '[("nova:130", 1.0), ("nova:128", 3.0)]')],
        ['its day is another', false, call(undefined, '[("nova:130", 1.0)]'), call(undefined, '[("nova:130", 2.0)]')],
        ['the other order', false, call('3.0', '[("nova:128", 3.0), ("nova:130", 1.0)]'), call('3.0', '[("nova:130", 1.0), ("nova:128", 3.0)]')],
        ['a list with nothing in it, and none', false, call(), call(undefined, '[]')],
        ['haggles, the order of the ships and of the two kinds', true, list('haggles', haggle('b', '1.0', 1), haggle('a', undefined, 2), haggle('b', undefined, 3)), list('haggles', haggle('a', undefined, 2), haggle('b', undefined, 3), haggle('b', '1.0', 1))],
        ['the order in one ship', false, list('haggles', haggle('b', undefined, 1), haggle('b', undefined, 2)), list('haggles', haggle('b', undefined, 2), haggle('b', undefined, 1))],
        ['aggression, the order of the pilots', true, list('aggression', hit('b', 1), hit('a', 2)), list('aggression', hit('a', 2), hit('b', 1))],
        ['the order in one pilot', false, list('aggression', hit('b', 1), hit('b', 2)), list('aggression', hit('b', 2), hit('b', 1))],
        ['disowned, of a ship that no bay launched', true, fighter(false, 'true'), fighter(false)],
        ['disowned, of one that a bay launched', false, fighter(true, 'true'), fighter(true)],
        ['owner of a launched fighter, sim or none', true, owned(true, '"sim"'), owned(true)],
        ['another owner of it', false, owned(true, '"p-ben"'), owned(true)],
        ['sim, of a ship that no bay launched', false, owned(false, '"sim"'), owned(false)],
        ['sim, of one that is disowned', false, owned(true, '"sim"', 'true'), owned(true, undefined, 'true')],
        ['hurtbox of a fighter that flies home no more', true, wing('Ship', false, true), wing('Ship', false)],
        ['hurtbox of a fighter called home in the tick of its launch', true, wing('Ship', true, true), wing('Ship', true)],
        ['a hurtbox that is not its hit box', false, wing('Ship', true, 'Another'), wing('Ship', true)],
        ['two hurtboxes of one that flies home', false, wing('Ship', true, 'Another'), wing('Ship', true, true)],
        ['whether it flies home', false, wing('Ship', true, true), wing('Ship', false, true)],
        ['hurtbox of a shot', false, wing('Projectile', false, true), wing('Projectile', false)],
        ['hurtbox of a ship that strikes nothing', false, wing('Ship', false, true, false), wing('Ship', false, false, false)],
        ['whom it would strike', false, wing('Ship', false, true), wing('Ship', false, true, false)],
        ['stellar, with no key set', true, stellar('None'), '                stellar: None,\n'],
        ['a stellar as target', false, stellar('x'), '                stellar: None,\n'],
        ['origin of a blast, which wëap or shïp of one name', true, from('Weapon', 5), from('Weapon', 9)],
        ['a wëap and a shïp', false, from('Weapon', 3), from('Ship', 3)],
        ['bits, Genesis or Latched', true, '                    bits: Genesis,\n', '                    bits: Latched(\n                        3,\n                    ),\n'],
        ['flags', true, '    flags: Flags(\n        3,\n    ),\n', '    flags: Flags(\n        7,\n    ),\n'],
        ['insertion_order, next_insertion', true, 'insertion_order: 4,\ninsertion_order: 2,\n', 'insertion_order: 9,\ninsertion_order: 7,\n'],
        ['who came first', false, 'insertion_order: 4,\ninsertion_order: 2,\n', 'insertion_order: 2,\ninsertion_order: 4,\n'],
        ['pilots, their order', true, list('pilots', hit('b', 1), hit('a', 2)), list('pilots', hit('a', 2), hit('b', 1))],
        ['one pilot fewer', false, list('pilots', hit('b', 1), hit('a', 2)), list('pilots', hit('a', 2))],
        ['a group in which there is nothing', true, '            fleet: FleetState {\n                owner: None,\n            },\n', ''],
        ['a group with something', false, '            fleet: FleetState {\n                owner: Some(\n                    1,\n                ),\n            },\n', ''],
        ['live, the order of the missions', true, gone('live', ship('a', 1), ship('b', 0)), gone('live', ship('b', 0), ship('a', 1))],
        ['the order in one mission', false, gone('live', ship('a', 1), ship('b', 1)), gone('live', ship('b', 1), ship('a', 1))],
        ['gate_arrivals past n_gate', true, `            n_gate: 1,\n${gone('gate_arrivals', ship('a', 1), ship('b', 1))}`, `            n_gate: 1,\n${gone('gate_arrivals', ship('a', 1), ship('c', 1))}`],
        ['a gate arrival that is to come', false, `            n_gate: 1,\n${gone('gate_arrivals', ship('a', 1))}`, `            n_gate: 1,\n${gone('gate_arrivals', ship('c', 1))}`],
        ['bits, and none', false, '                    bits: Absent,\n', '                    bits: Genesis,\n'],
    ];
    const wrong = [];
    for (const [name, same, x, y] of CASES) for (const [a, b] of [[x, y], [y, x]]) {
        const used = new Map(), is = differs({ digest: 'd', state: a }, { digest: 'd', state: b }, 'nova:128', used) === undefined;
        // (Of those that are good one way, the pair stands with the later one before the first.)
        const may = same && !(ONLY_THE_FIRST.includes(name) && a === x);
        if (is !== may || may && [...used].join() !== `${name},1`) wrong.push(`${name}: ${is ? 'the same' : 'not the same'}, by ${[...used.keys()].join() || 'nothing'}`);
    }
    let threw = false;
    try { differs({ digest: 'd', state: '' }, { digest: 'e', state: '' }, '', new Map()); } catch { threw = true; }
    if (!threw) wrong.push('digests that differ are let pass');
    for (const w of wrong) console.error(w);
    console.log(`PLAIN STATE ${wrong.length ? 'WRONG' : 'OK'}: ${CASES.length} pairs, both ways`);
    process.exit(wrong.length ? 1 : 0);
}
