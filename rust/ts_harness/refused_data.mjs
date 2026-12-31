// What the engine may refuse of a room whose data fuzz_data.mjs has changed: only this. Any other reason is a fault, by name. Each stands in NO_PANIC.md, "What the engine refuses alone, and who looks".

const LIST = [
    // (A room of the game is loaded with the last stage, `missions`, which has all of this; so there none of these passes. Nor does the last stage's own "unsupported in the missions stage".)
    ['the scene is of an earlier stage, which has not what the changed data ask for', ({ slice }) => slice !== 'missions', /unsupported in the (?!missions )\w+ stage: |^unsupported: world entity .* has component \w+, which none of the room's own things is loaded with$/],
    // (The limits of PROGRESS.md: a constant each, which keep broken data from filling the room.)
    ['more than 64 of a wëap from one oütf', () => true, /^(.*: )?unsupported: (6[5-9]|[7-9]\d|[1-9]\d{2,})(\.\d+)? of a wëap from one oütf, at most 64$/],
    // (novaparse gives a whole id or null, and a mask as a number: no data file brings these.)
    ['a gövt whose name is empty', ({ empty }) => empty, /^(.*: |a spawn of )?unknown gövt $|: unknown gövt \)$/],
    ['a mask that is an empty text', ({ empty }) => empty, /^(.*: )?a mask ""$/],
];

const MORE = /^and \d+ more, and the last:$/m, THING = /^(?:error: )?unsupported: world entity (.*) has component \w+, which/gm;
/** `text` with every reason. The engine writes out 200 and counts the rest (`baseline::all`): so `again` runs the room without the things that it has named, until it tells all. What it cannot be made to tell stays "and N more", which is on no list. */
export async function allReasons(text, bundle, again) {
    let all = text;
    while (MORE.test(text)) {
        const named = new Set([...text.matchAll(THING)].map(m => m[1])), left = bundle.statics.filter(t => !named.has(t.uuid));
        if (left.length === bundle.statics.length) return all;
        bundle = { ...bundle, statics: left, order: bundle.order.filter(u => !named.has(u)) };
        text = await again(bundle);
        all = all.replace(MORE, '').trimEnd() + '\n' + text.slice(Math.max(0, text.search(/^error: /m))).replace(/^error: /, '');
    }
    return all;
}

/** The names of the reasons that `text`, what `nova_sim run` said as it refused a room, has, and what of it is on no list. `slice`: the scene's stage; `empty`: texts of the data were made ''. */
export function refusedData(text, room) {
    const names = new Set(), wrong = [], at = text.search(/^error: /m), lines = at < 0 ? [] : text.slice(at).replace(/^error: /, '').split('\n').filter(l => l.trim());
    for (const l of lines) {
        const name = LIST.find(([, where, why]) => where(room) && why.test(l))?.[0];
        if (name) names.add(name); else wrong.push(l);
    }
    if (!lines.length) wrong.push(`it gives no reason: ${text.trim().slice(0, 300)}`);
    return { names: [...names], wrong };
}

if (process.argv[1] === import.meta.filename && process.argv.includes('--check')) {
    const stage = 'error: npc0: unsupported in the combat stage: wëap nova:1 uses weapon type Bay', thing = "error: unsupported: world entity a has component Asteroid, which none of the room's own things is loaded with";
    const CASES = [
        [true, stage, { slice: 'combat' }], [false, stage, { slice: 'missions' }], [false, stage.replace('combat', 'missions'), { slice: 'missions' }], [false, stage.replace('combat', 'missions'), { slice: 'combat' }],
        [true, thing, { slice: 'ai' }], [false, thing, { slice: 'missions' }], [false, `${stage}\nWeapon.reload`, { slice: 'combat' }], [true, `${stage}\n${thing.slice(7)}`, { slice: 'combat' }],
        [true, 'error: sÿst nova:1: unknown gövt ', { slice: 'missions', empty: true }], [false, 'error: sÿst nova:1: unknown gövt ', { slice: 'missions' }], [false, 'error: sÿst nova:1: unknown gövt nova:9', { slice: 'missions', empty: true }],
        [true, 'error: shïp nova:1: a mask ""', { slice: 'missions', empty: true }], [false, 'error: shïp nova:1: a mask "0xzz"', { slice: 'missions', empty: true }], [false, '', { slice: 'combat', empty: true }],
        [true, 'error: player0: unsupported: 107 of a wëap from one oütf, at most 64', { slice: 'missions' }], [false, 'error: player0: unsupported: 64 of a wëap from one oütf, at most 64', { slice: 'missions' }],
        [false, 'error: player0: unsupported: 9 of a wëap from one oütf, at most 8', { slice: 'missions' }], [false, 'error: player0: unsupported: 107 of a wëap, at most 64', { slice: 'missions' }],
    ];
    const bad = CASES.filter(([ok, text, room]) => ok !== !refusedData(text, room).wrong.length);
    // A room of five things of which the fake engine tells two reasons at a time; what the last is of, is on the list or not.
    const about = u => u === 'odd' ? 'odd: something else' : thing.slice(7).replace('entity a ', `entity ${u} `);
    const fake = async ({ statics }) => { const l = statics.map(t => about(t.uuid)); return `error: ${l.length > 3 ? [l[0], `and ${l.length - 2} more, and the last:`, l.at(-1)].join('\n') : l.join('\n')}`; };
    for (const [ok, names] of [[true, ['a', 'b', 'c', 'd', 'e', 'f']], [false, ['a', 'b', 'odd', 'd', 'e', 'f']]]) {
        const bundle = { statics: names.map(uuid => ({ uuid })), order: names }, text = await allReasons(await fake(bundle), bundle, fake);
        CASES.push([ok, text, {}]);
        if (ok !== !refusedData(text, { slice: 'ai' }).wrong.length || names.some(n => !text.includes(about(n)))) bad.push([ok, text]);
    }
    for (const c of bad) console.log(`not so: ${JSON.stringify(c)}`);
    console.log(bad.length ? `REFUSED DATA FAILED: ${bad.length}` : `REFUSED DATA OK: ${CASES.length} cases`);
    process.exit(bad.length ? 1 : 0);
}
