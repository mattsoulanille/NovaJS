#!/usr/bin/env node
// Late joiners of the scenes (DESIGN_BASELINE.md 6.2): node ts_harness/scene_baselines.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> [--seed N] [--count 3] [--at 5,90|ships|flying]
//   [--late 0.25] [--jobs 2] [--measure] [--load-only] [--draw N] [--ids N] [--joined N] <scenes...>
// TS plays each scene and gives what a joiner gets at `--count` ticks of it, drawn from the seed (scene_room.mjs). The engine loads that, must have the room as
// TS's joiner has it, and plays on to the end of the scene with TS's digest at every tick (replay_rooms.mjs); then in wasm, with
// rollbacks, and with records that come late; all of a scene on one set of tables (apart.mjs); what the display is told of each, and what one holds that follows the first of them to the others' ticks (display_texts.mjs, for which the build must have the bridge); and all that match as they are, together (two_joiners.mjs). Exits with 1 if anything else than that comes out.
// --measure, until all of a baseline is built: what is refused and on the list of report_rooms.mjs is taken out of both and told; all else fails.
// --late: the share of the records that come late (late_log.mjs). With 1 and --at ships the first of them always takes the room back to the baseline itself.
// --joined: in so many scenes at least two joiners must have been together with a record late, a rollback and a join within it. Else it's only told where there was none, and why:
// a scene may have no record that could come late, or (--measure) no two baselines that are whole.
// --at flying: at the moments of flying.mjs. How many of the baselines that match are of each is told; and with --moments all of them must be there, but those named after it, with commas ("" for none).
//   Two joiners of a scene are then, somewhere, one from before a shot was fired and one who loads it in flight.
// --draw: N more of our scenes, drawn from the seed.
// --ids: see scene_room.mjs.
// --no-display: what the display is told is not checked, and the last lines say so; without it a wasm that has no bridge fails.
// --load-only: neither wasm nor rollbacks nor late records (load_coverage.mjs).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { needsBridge } from './display.mjs';
import { LetPass } from './plain_state.mjs';
import { checksOf, pool, run } from './rerun.mjs';
import { report } from './report_rooms.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const SEED = option('--seed', '1'), COUNT = option('--count', '3'), AT = option('--at'), LATE = option('--late'), IDS = option('--ids'), JOBS = Number(option('--jobs', 2)), MEASURE = flag('--measure'), LOAD_ONLY = flag('--load-only'), NO_DISPLAY = flag('--no-display'), DRAW = Number(option('--draw', 0)), WANTED = option('--moments'), JOINED = Number(option('--joined', 0));
const [NATIVE, WASM, DIR, ...SCENES] = args, tool = f => path.join(import.meta.dirname, f);
/** The scenes that the seed draws after those: one in which there is nothing to join at hands its place on. */
let more = [];
if (DRAW) {
    const all = tool('../scenes'), named = new Set(SCENES.map(s => path.basename(s))), by = f => createHash('sha256').update(`${SEED} ${f}`).digest('hex');
    more = fs.readdirSync(all).filter(f => f.endsWith('.json') && !named.has(f)).map(f => [by(f), f]).sort().map(([, f]) => path.join(all, f));
    SCENES.push(...more.splice(0, DRAW));
}
if (!SCENES.length) { console.error('usage: see the head of scene_baselines.mjs'); process.exit(2); }
if (!NO_DISPLAY && !LOAD_ONLY) needsBridge(WASM, ' (--no-display leaves that out)');
fs.mkdirSync(DIR, { recursive: true });
const rows = [], problems = [], together = [], still = [], few = [], met = new Map();
const letPass = new LetPass();
let inFlight = 0;
// (`genesis`: the room by its log alone, where a scene is what `makeSystem` makes and no more: `natural`.)
const tickOf = r => Number(r.from.match(/\d+/)?.[0] ?? 0);
let could = 0, joiners = 0, shown = 0, texts = 0, followed = 0, toFollow = 0;
const NAMED = SCENES.length - DRAW;
await pool(JOBS, SCENES.map((first, k) => ({ go: async function play(_, scene = first) {
    const name = path.basename(scene, '.json'), room = path.join(DIR, `${name}.room`), scratch = path.join(DIR, name);
    fs.rmSync(scratch, { recursive: true, force: true });
    const made = await run('node', [tool('scene_room.mjs'), scene, room, '--seed', SEED, '--count', COUNT, ...(AT ? ['--at', AT] : []), ...(IDS ? ['--ids', IDS] : [])]).done;
    if (['ships', 'flying', 'births'].includes(AT) && /baselines of \s*$/.test(made.text.trimEnd() + ' ')) {
        console.error(made.text.trim());
        return k >= NAMED && more.length ? play(_, more.shift()) : undefined;
    }
    if (made.code !== 0) { problems.push(`${name}: TS makes no room of it: ${made.text.trim().slice(-400)}`); return; }
    const { code, text } = await run('node', [tool('replay_rooms.mjs'), NATIVE, scratch, '--baselines', 'all', ...(JSON.parse(fs.readFileSync(scene)).natural ? [] : ['--no-genesis']), '--keep', room]).done;
    const here = text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
    rows.push(...here);
    if (code !== 0 || !here.length) problems.push(`the replay of ${name} broke off (${code}): ${text.slice(-300)}`);
    // (Which data it was played on, by the replay's own word.)
    for (const r of here) if (!r.failed && r.set !== (process.env.NOVA_LOCAL_DATA ?? 'synthetic')) problems.push(`WRONG DATA: ${name} was played on ${r.set}`);
    const { moments = {} } = AT === 'flying' ? v8.deserialize(fs.readFileSync(room)) : {};
    for (const r of here) if (r.first === 'matched') for (const what of moments[tickOf(r)] ?? []) met.set(what, (met.get(what) ?? new Set()).add(name));
    // (One after the other: the scenes are what goes side by side.)
    for (const r of here.filter(r => r.base && !LOAD_ONLY)) for (const c of checksOf(r, NATIVE, WASM, { problems, late: SEED, share: LATE, start: tickOf(r) === 0, ...(r.from === 'genesis' && r.whole && !NO_DISPLAY ? { display: room } : {}) })) await c.go();
    // (All of them on one set of tables.)
    const all = here.filter(r => r.base).flatMap(r => ['bundle', 'inputs'].map(x => `${r.base}.${x}.json`));
    if (all.length && !LOAD_ONLY) {
        const { code, text } = await run('node', [tool('apart.mjs'), NATIVE, WASM, ...all]).done;
        if (code !== 0) problems.push(`the joiners of ${name} on one set of tables: ${text.trim().slice(-600)}`);
        // (Nobody was sent the room that begins by its log: there is no baseline to hold the display against. Its frames are compared above, bench/bridge/check.mjs.)
        const sent = here.filter(r => r.base && r.from !== 'genesis').map(r => `${r.base}.bundle.json`);
        joiners += sent.length;
        const told = NO_DISPLAY || !sent.length ? undefined : await run('node', [tool('display_texts.mjs'), '--any', WASM, ...sent]).done;
        const [, n, t] = told?.text.match(/OK: (\d+) rooms, \d+ values and (\d+) texts/) ?? [];
        if (told?.code === 0) { shown += +n; texts += +t; } else if (told) problems.push(`what the display is told of the joiners of ${name}: ${told.text.trim().slice(0, 600)}`);
    }
    // (Those that nothing was taken out of are of one room.)
    const whole = here.filter(r => r.base && r.first === 'matched' && r.from !== 'genesis');
    if (!LOAD_ONLY) could += here.filter(r => r.base).reduce((n, r) => n + (JSON.parse(fs.readFileSync(`${r.base}.inputs.json`, 'utf8')).records ?? []).length, 0);
    if (whole.length < 2) few.push(name);
    else if (!LOAD_ONLY) {
        const { code, text } = await run('node', [tool('two_joiners.mjs'), WASM, ...whole.map(r => r.base), '--seed', SEED]).done;
        letPass.add(text);
        // (3: the room has no record so late in it that somebody could join as another goes back for it.)
        if (code === 3) still.push(name);
        else if (code !== 0) problems.push(`two joiners of ${name}: ${text.trim().match(/^Error: .*/m)?.[0].slice(0, 600) ?? text.trim().slice(-600)}`);
        else together.push(name);
        // (The first of them plays on: a display that follows it against what TS has at the others' ticks.)
        if (!NO_DISPLAY) {
            const { code, text } = await run('node', [tool('display_texts.mjs'), '--one-room', WASM, ...whole.map(r => `${r.base}.bundle.json`)]).done;
            if (code !== 0) problems.push(`what a display holds that follows a joiner of ${name}: ${text.trim().slice(0, 600)}`);
            else followed += Number(text.match(/OK: a room at (\d+) later/)[1]);
            toFollow += whole.length - 1;
        }
        if (code === 0 || code === 3) {
            // (An id with a number from the room's count is one thing's only: what the later one has and the earlier has not was fired between them.)
            const flying = r => new Set(JSON.parse(fs.readFileSync(`${r.base}.bundle.json`, 'utf8')).baseline.entities.map(e => e.uuid).filter(u => /:(projectile|beam):\d+$/.test(u)));
            const [a, ...later] = whole.toSorted((a, b) => tickOf(a) - tickOf(b)).map(flying);
            if (later.some(l => [...l].some(u => !a.has(u)))) inFlight++;
        }
    }
    console.error(`${name}, ${made.text.trim().split('of ').pop()}: ${here.map(r => r.failed ? 'FAILED' : r.first).join(', ')}`);
} })));
const result = path.join(DIR, 'result.jsonl');
fs.writeFileSync(result, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
// (Without those checks nothing of them is told, nor missed.)
problems.push(...report([result], !MEASURE, { scenes: true }).filter(p => !LOAD_ONLY || !/ never ran$|^no record came late in |^nothing was rolled back in /.test(p)));
if (!LOAD_ONLY) {
    const again = rows.flatMap(r => Object.values(r.reruns ?? {})), [backs, late] = ['back', 'late'].map(k => again.reduce((n, x) => n + (x[k] ?? 0), 0));
    console.log(`Joiners of different ticks in one room (two_joiners.mjs): alike in ${together.length} scenes, with a record late, a rollback and a join within one in each. In ${still.length} more, which have no record to come late then, they are alike too.${few.length ? ` Not together: ${few.length} scenes without two baselines of which nothing is left out.` : ''}\n`
        + `Each joiner alone, going back: ${backs} rollbacks, ${late} records late, with ${could} in their logs.`);
    console.log(`${letPass}`);
    // (With one baseline of each scene there are no two.)
    if (!MEASURE && AT !== 'ships' && (AT?.split(',').length ?? Number(COUNT)) > 1 && !together.length && !still.length) problems.push('no two joiners were compared');
    if (AT === 'flying') console.log(`One of them loaded a shot in flight, and another was there before it was fired: in ${inFlight} scenes.`);
    if (AT === 'flying' && WANTED !== undefined && !inFlight) problems.push('no joiner had a shot in flight that another had from before');
    if (together.length < JOINED) problems.push(`two joiners were together with a record late, a rollback and a join within one in ${together.length} scenes only, not in ${JOINED}`);
    if (!backs) problems.push('no joiner went back');
    // (A quarter of them does. Of a few it may be none.)
    if (!late && could >= 40) problems.push(`no record came late, of ${could}`);
}
if (AT === 'flying') {
    const { MOMENTS } = await import('./flying.mjs'), but = WANTED?.split(',').filter(Boolean) ?? [];
    console.log(`\n| At this moment | Scenes with a joiner that matches |\n|---|---|\n${MOMENTS.map(m => `| ${m} | ${met.has(m) ? `${met.get(m).size}: ${[...met.get(m)].slice(0, 3).join(', ')}` : 'none'} |`).join('\n')}`);
    if (WANTED !== undefined) for (const m of MOMENTS) if (met.has(m) === but.includes(m)) problems.push(`${m}: ${met.has(m) ? 'is there; take it off --moments' : 'in no baseline that matches'}`);
}
if (NO_DISPLAY) console.log('\ndisplay texts: NOT CHECKED (--no-display)');
else if (!LOAD_ONLY) {
    console.log(`\ndisplay texts: ${shown} rooms, ${texts} texts, of ${joiners} joiners; a display that followed a joiner was as TS at ${followed} later baselines`);
    if (followed !== toFollow) problems.push(`a display that followed was compared at ${followed} of ${toFollow} later baselines`);
    if (shown !== joiners || joiners && !texts) problems.push(`what the display is told was checked of ${shown} of ${joiners} joiners, ${texts} texts`);
}
console.log(problems.length ? `\n## Not passed (seed ${SEED})\n\n${problems.map(p => `- ${p}`).join('\n')}` : `\nPassed: ${rows.length} baselines of ${SCENES.length} scenes, seed ${SEED}${process.env.NOVA_LOCAL_DATA ? `, ${rows.filter(r => r.set === process.env.NOVA_LOCAL_DATA).length} of them played on '${process.env.NOVA_LOCAL_DATA}'` : ''}.`);
process.exit(problems.length ? 1 : 0);
