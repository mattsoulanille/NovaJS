// The table over the lines of replay_rooms.mjs or survey.mjs: `node replay_rooms.mjs --report [--require] <files...>`. How the
// rooms end, what stops them, by rooms and inputs, how often each thing happened in the recordings, so that a gap shows, and
// what wasm and the rollback checks said. report() gives what stands in the way of a pass.
import fs from 'node:fs';

/** A message's class, and where its cure is planned (DESIGN_DERIVE.md section 11, DESIGN_CAPS.md). What is read by now must not be here: a refusal of it would pass. */
const CLASSES = [
    [/ was dropped$/, 'what was sent for a ship that was dropped', 'goes with the ship'],
    [/lacks DeathAIComponent/, 'a ship without `DeathAIComponent` that is no pilot (only the fuzz harness makes them)', 'nowhere'],
    [/(oütf|wëap) \S+ is not in the data/, 'an oütf or a wëap that the data do not have (a bug of TS that is not copied: PROGRESS.md)', 'the fix on both sides: it counts as nothing'],
];
export function classOf(kind, what) {
    const c = CLASSES.find(([r]) => r.test(kind === 'lost' ? `lost ${what}` : what));
    if (c) return [c[1], c[2]];
    return [what.replace(/^error: /, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|nova:\d+:\w+(:\w+)*:\d+|\b(warm|ship|x) \w+( \d+)*(?=[:. ])/g, '<X>').slice(0, 170), '?'];
}

/** What of a room's reasons is none that CLASSES knows: a refusal that is not listed, or no refusal at all (a difference, a panic, a loss). */
const strange = r => (r.reasons ?? []).filter(x => !['refused', 'refused in play'].includes(x.kind) || classOf(x.kind, x.what)[1] === '?');

/** The one thing that may be taken out of a room for good: a ship that no play makes (DESIGN_BASELINE.md 2.7), in a room of the fuzz harness, and what was sent for it. */
const forGood = r => (r.label ?? '').split('-')[0] === 'fuzz' && r.reasons.every(x => ['nowhere', 'goes with the ship'].includes(classOf(x.kind, x.what)[1])) && r.reasons.some(x => classOf(x.kind, x.what)[1] === 'nowhere');

/** [what, how it is counted from a room's counts]. */
const FEATURES = [
    ['pilots in the room at some time', c => c.pilots], ['a pilot enters', c => c['pilot enters']],
    ['... by a hyperspace jump', c => c['pilot by jump']], ['a jump out', c => c['jump out']], ['... over several systems at once', c => c['several systems at once']],
    ['a pilot enters by gate or wormhole', c => c['brings GateArrival']], ['a landing', c => c['event LandEvent']], ['the same ship back (lift-off)', c => c['pilot comes back']],
    ['a peer gone', c => c['input removePeer']], ['a hail', c => c['input hail']], ['... for tribute, mercy, a bribe or help', c => sum(c, 'hail', 'demandTribute', 'releaseTribute', 'bribe', 'requestAssistance', 'lowerPrice')], ['a ship boarded', c => c['has Boarded']], ['a boarding session', c => c['has Boarding']],
    ['captured as escort', c => c['capture escort']], ['captured, moved over', c => c['capture ship']], ['mission accepted in flight', c => c['input acceptMission']], ['mission refused in flight', c => c['input refuseMission']],
    ['a pilot enters with missions', c => c['brings Missions']], ["a mission's own ship here", c => c['has MissionShipComponent']],
    ['a ship destroyed', c => c['has ShipExplodingComponent']], ['speed changed', c => c['input roomSpeed']],
];
/** Escort play: what the final test must have seen, each by itself. */
const ESCORTS = [
    ['a ship of a fleet enters', c => c['other ship enters']], ['... with its pilot, by jump', c => c['fleet by jump']], ['... by gate or wormhole', c => c['fleet by gate']], ['... by lift-off', c => c['fleet by lift-off']],
    ['... a hired one', c => c['fleet: hired']], ['... a captured one', c => c['fleet: captured']], ['... a fighter', c => c['fleet: fighter']], ["... a mission's ship", c => c['fleet: mission ship']],
    ['escort at a jump, a gate or a landing with its pilot', c => c['escort leaves']],
    ...['attack', 'defend', 'formation', 'holdPosition', 'returnToBay'].map(k => [`order: ${k}, with an escort there`, c => c[`order ${k}`]]),
    ...['releaseEscort', 'queueSale', 'cancelSale', 'queueUpgrade', 'cancelUpgrade'].map(k => [`dialog: ${k}`, c => c[`escort ${k}`], 'the scene escort_orders_by_hail has it']),
    ['fighter launched, by anyone', c => c['has BayFighterComponent']], ['fighter docked', c => c['fighter docked']], ["a lost fighter's refund", c => c['input refundFighter'], 'the scene escort_orders_by_hail has it'],
    ['an escort hit', c => c['escort hit']], ['an escort lost', c => c['escort lost']],
];
const sum = (c, kind, ...of) => of.reduce((n, k) => n + (c[`${kind} ${k}`] ?? 0), 0);
const tally = list => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
/** The checks of survey.mjs, and those in which records come late. */
const CHECKS = ['wasm', 'rollback, native', 'rollback', 'rollback-many', 'rollback-ring'];


/** Prints; gives what stands in the way of a pass: a difference, or a refusal that is not on the list, always. `require`: nothing may be refused, but for `forGood`. (That something never happened is one always: the recordings are not
 * what they should be, whatever Rust does with them.) `[2]` of ESCORTS: a session does not bring it about for sure, and which scene has it. */
/** The inputs that were not compared, and why. */
function told(here) {
    const before = {};
    for (const r of here) for (const [k, n] of Object.entries(r.before ?? {})) before[k] = (before[k] ?? 0) + n;
    const out = here.reduce((n, r) => n + (r.reasons ?? []).reduce((m, x) => m + (x.inputs ?? 0), 0), 0), start = Object.values(before).reduce((a, b) => a + b, 0);
    const rest = here.reduce((n, r) => n + r.inputs - (r.compared ?? 0), 0) - out - start;
    return `Not compared: ${out} that were taken out (below), ${start} that the start holds already (${Object.entries(before).map(([k, n]) => `${n} ${k}`).join(', ')})${rest ? `, and ${rest} BEHIND A DIFFERENCE` : ''}.`;
}

/** `scenes`: these are no recordings but scenes, of which nobody asks what has happened. */
export function report(files, require = false, { scenes = false } = {}) {
    const problems = [], happened = new Map();
    const all = files.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
    // (The fuzz harness begins each run with the same room: rooms that are alike in everything count once.)
    const known = new Map(), alike = r => JSON.stringify([r.system, r.from, r.ticks, r.inputs, r.counts, r.reasons?.map(x => x.kind)]);
    const rows = all.filter(r => { const k = alike(r); if (known.has(k) && known.get(k) !== r.room) return false; known.set(k, r.room); return true; });
    if (!rows.length) problems.push('nothing was played');
    // By driver: the label up to its first '-'.
    const drivers = [...new Set(rows.map(r => (r.label ?? '?').split('-')[0]))].sort();
    for (const d of drivers) { console.log(`\n## ${d}`); part(rows.filter(r => (r.label ?? '?').split('-')[0] === d), happened, scenes); }
    // Over all of it: a session counts by what its log shows.
    if (!scenes) console.log('\n## Never seen\n');
    const never = [...happened].filter(([, n]) => !n).map(([what]) => what), elsewhere = new Map(ESCORTS.filter(e => e[2]).map(e => [e[0], e[2]]));
    if (!scenes) console.log(never.length ? never.map(w => `- ${w}${elsewhere.has(w) ? ` (not a failure: ${elsewhere.get(w)})` : ''}`).join('\n') : 'nothing: each has happened');
    const rerun = rows.filter(r => r.reruns);
    if (rerun.length || require) {
        console.log(`\n## Wasm, late records, rollback\n\n| Check | Starts | Passed | Rollbacks | Records late |\n|---|---|---|---|---|`);
        for (const k of scenes ? [...CHECKS, 'late log'] : CHECKS) {
            const said = rerun.map(r => r.reruns[k]).filter(Boolean), n = f => said.reduce((a, x) => a + (x[f] ?? 0), 0);
            console.log(`| ${k} | ${said.length} | ${said.filter(x => x.ok).length} | ${n('back') || ''} | ${n('late') || ''} |`);
            if (/many|ring/.test(k) && (!scenes || rows.some(r => r.inputs))) for (const [f, what] of [['late', 'no record came late'], ['back', 'nothing was rolled back']]) if (!n(f) && !(scenes && f === 'late' && rows.reduce((a, r) => a + (r.inputs ?? 0), 0) < 40)) problems.push(`${what} in ${k}`); // (Of a few it may be none, as scene_baselines.mjs has it.)
            if (!said.length) problems.push(`${k} never ran`);
        }
        const whole = rerun.filter(r => r.first === 'matched').length;
        console.log(`\n${whole} of these ${rerun.length} starts with nothing taken out; of ${rerun.filter(r => r.first !== 'matched' && forGood(r)).length} ships were taken out that only the fuzz harness makes.`);
    }
    for (const r of rows) {
        const of = `${r.room} from ${r.from}`;
        if (r.failed || r.recordedDiffers !== undefined) problems.push(`${of}: ${r.failed ? `the replay itself failed: ${r.failed.split('\n')[0]}` : `TS does not play it as recorded, tick ${r.recordedDiffers}`}`);
        else if (strange(r).length) problems.push(`${of}: ${strange(r).map(x => `${x.kind}: ${x.what}`.slice(0, 200)).join('; ')}`);
        else if (r.matchedTo === undefined) problems.push(`${of}: does not load, or not to the end`);
        else if (require && r.first !== 'matched' && !forGood(r)) problems.push(`${of}: ${r.first}: ${classOf(r.reasons[0].kind, r.reasons[0].what)[0]}`);
    }
    const hand = rows.filter(r => r.byHand);
    if (hand.length) console.log(`\n## Staged by hand for the joiner of TS\n\n${hand.map(r => `- ${r.room} from ${r.from}: ${r.byHand.join('; ')}`).join('\n')}`);
    // Each reason of each baseline, not only the first.
    // (A load tells the first 200 and how many more there are. What those name comes up once the rest is taken out: it is in `reasons`.)
    const untold = /^and (\d+) more$/, based = rows.filter(r => r.list).map(r => ({ ...r, list: r.list.filter(l => !untold.test(l)), more: r.list.reduce((n, l) => n + Number(l.match(untold)?.[1] ?? 0), 0) })), lists = new Map();
    if (based.length) {
        for (const r of based) for (const [name, n] of tally(r.list.map(l => classOf('refused', l).join(' | ')))) {
            const c = lists.get(name) ?? { baselines: 0, times: 0, alone: 0 };
            c.baselines++; c.times += n; c.alone += n === r.list.length;
            lists.set(name, c);
        }
        const same = based.filter(r => r.same === 'yes').length;
        console.log(`\n## What baselines are refused for\n\n${based.length} baselines, ${based.filter(r => !r.list.length).length} of them loaded as they are; ${same} compared with TS's joiner, as they are or once the refused is taken out, and the same.\n\n| What | Baselines | and nothing else | Times | Planned |\n|---|---|---|---|---|`);
        for (const [name, c] of [...lists].sort((a, b) => b[1].baselines - a[1].baselines)) { const [what, plan] = name.split(' | '); console.log(`| ${what} | ${c.baselines} | ${c.alone || ''} | ${c.times} | ${plan} |`); }
        const more = based.filter(r => r.more);
        if (more.length) console.log(`\n${more.length} of them had more reasons than a load tells, ${more.reduce((n, r) => n + r.more, 0)} in all: not in this table.`);
        // (Behind a refusal that is taken out and one that is not, a reason may hide which never comes to be the first.)
        for (const r of based) for (const l of r.list) if (classOf('refused', l)[1] === '?') problems.push(`${r.room} from ${r.from}: refused for what is not on the list: ${l.slice(0, 200)}`);
    }
    // (By DESIGN_BASELINE.md 2.7 only the fuzz harness makes them. A client that did would be news.)
    console.log('\n## Ships with neither `ControlledBy` nor `DeathAIComponent`\n');
    for (const d of drivers) {
        const here = rows.filter(r => (r.label ?? '?').split('-')[0] === d && r.unended), of = k => here.reduce((n, r) => n + r.unended[k], 0), based = here.filter(r => r.from !== 'genesis');
        console.log(`- ${d}: ${of(0)} in ${based.length} baselines (${based.filter(r => r.unended[0]).length} have one), ${of(1)} brought by records of ${here.length} starts`);
        if (d !== 'fuzz' && d !== 'scene' && of(0) + of(1)) problems.push(`${d}: ${of(0) + of(1)} ships with neither ControlledBy nor DeathAIComponent, which play cannot make`);
        if (here.length < rows.filter(r => (r.label ?? '?').split('-')[0] === d && !r.failed).length) problems.push(`${d}: a start whose ships were not counted`);
    }
    problems.push(...never.filter(w => !elsewhere.has(w)).map(w => `never seen: ${w}`));
    return problems;
}

function part(rows, happened, scenes) {
    for (const [title, test] of [['From the start of the room', r => r.from === 'genesis'], ['From a baseline', r => r.from !== 'genesis']]) {
        const here = rows.filter(test);
        if (!here.length) continue;
        const ends = {}, classes = new Map(), end = r => r.failed ? 'the replay itself failed' : r.recordedDiffers !== undefined ? "TS's replay is not as recorded"
            : r.first === 'matched' ? 'matches as it is' : r.matchedTo === undefined ? 'does not load, or not to the end' : r.reasons.some(x => ['diverged', 'panicked', 'input'].includes(x.kind)) ? 'DIFFERS: alike only when started again behind it'
            : strange(r).length ? 'matches once something is taken out that is NOT ON THE LIST of known refusals' : 'matches once the refused is taken out';
        for (const r of here) {
            ends[end(r)] = (ends[end(r)] ?? 0) + 1;
            const seen = new Map();
            for (const [i, x] of (r.reasons ?? []).entries()) {
                const [name, plan] = classOf(x.kind, x.what), key = `${x.kind} | ${name} | ${plan}`;
                const s = seen.get(key) ?? { inputs: 0, first: i === 0 };
                s.inputs += x.inputs ?? 0;
                seen.set(key, s);
            }
            for (const [key, s] of seen) {
                const c = classes.get(key) ?? { rooms: 0, inputs: 0, first: 0 };
                c.rooms++; c.inputs += s.inputs; c.first += s.first;
                classes.set(key, c);
            }
        }
        console.log(`\n### ${title}: ${here.length} rooms, ${here.reduce((n, r) => n + (r.ticks ?? 0), 0)} ticks, ${here.reduce((n, r) => n + (r.inputs ?? 0), 0)} inputs; TS's replay gave the ${here.reduce((n, r) => n + (r.checked ?? 0), 0)} digests its server recorded\n`);
        for (const [k, n] of Object.entries(ends).sort((a, b) => b[1] - a[1])) console.log(`- ${n}: ${k}`);
        console.log(`\n${here.reduce((n, r) => n + (r.compared ?? 0), 0)} inputs compared one by one: what became of each, the digest and the pilot's keys right after it. ${told(here)}`);
        const both = here.filter(r => r.dropped);
        if (both.length) console.log(`\nIn ${both.length} of them TS did not let a ship in, and neither did Rust: ${both.reduce((n, r) => n + r.dropped, 0)} times.`);
        console.log('\n| | What | Rooms | first in | Inputs | Planned |\n|---|---|---|---|---|---|');
        for (const [key, c] of [...classes].sort((a, b) => b[1].rooms - a[1].rooms || b[1].inputs - a[1].inputs)) {
            const [kind, name, plan] = key.split(' | ');
            console.log(`| ${kind} | ${name} | ${c.rooms} | ${c.first} | ${c.inputs || ''} | ${plan} |`);
        }
    }
    if (scenes) return;
    const rooms = rows.filter(r => r.from === 'genesis' && r.counts);
    for (const [title, list] of [['In the recordings', FEATURES], ['Escort play in them', ESCORTS]]) {
        console.log(`\n### ${title}\n\n| | Rooms | Times |\n|---|---|---|`);
        for (const [what, of] of list) {
            const n = rooms.map(r => of(r.counts) ?? 0), times = n.reduce((a, b) => a + b, 0);
            happened.set(what, (happened.get(what) ?? 0) + times);
            console.log(`| ${what} | ${n.filter(Boolean).length} | ${times} |`);
        }
    }
    const events = {};
    for (const r of rooms) for (const [k, n] of Object.entries(r.counts)) if (/^(event|input|hail|key|capture|escort|order|fleet:?) /.test(k)) events[k] = (events[k] ?? 0) + n;
    if (process.env.ALL) console.log(Object.entries(events).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`).join('\n'));
}
