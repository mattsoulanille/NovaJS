#!/usr/bin/env node
// Adds up what late_inputs_fuzz.mjs --engines --report=<file> wrote: how much was
// played, and how often each thing that is drawn was really met.
//   node scripts/mixed_rooms_totals.mjs <report.jsonl>..
import fs from 'node:fs';
import { POINT } from './lib/mixed_rooms.mjs';

const rooms = process.argv.slice(2).flatMap(file => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean))
    .map(line => JSON.parse(line));
const count = (of, by = () => 1) => list => {
    const counts = {};
    for (const one of list) {
        const key = of(one);
        if (key !== undefined) { counts[key] = (counts[key] ?? 0) + by(one); }
    }
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1));
};
const line = (what, value) => console.log(`${what}: ${typeof value === 'object'
    ? Object.entries(value).map(([key, n]) => `${key} ${n}`).join(', ') || 'none' : value}`);
const stays = rooms.flatMap(({ played = [] }) => played);
const clients = rooms.flatMap(({ peers }) => peers);
const events = name => count(({ engine }) => engine, ({ counts }) => counts[name] ?? 0)(stays);
const add = list => list.reduce((sum, n) => sum + n, 0);

line('rooms', rooms.length);
line('by mode', count(({ mode }) => mode)(rooms));
line('rooms by number of clients', count(({ peers }) => peers.length)(rooms));
line('rooms by mix', count(({ peers }) => [...new Set(peers.map(({ engine }) => engine))].sort().join('+'))(rooms));
line('clients', count(({ engine }) => engine)(clients));
line('stays in a system', count(({ engine }) => engine)(stays));
line('stays on an engine kept from the one before', stays.filter(({ resumed }) => resumed).length);
// (From a stay's first frame to its last, each tick once, by the engine that played it: who gave
// up did the rest on TypeScript. Not the way to there, which a join or a resync plays.)
const ticks = {};
for (const { engine, from, left, ticks: to } of stays) {
    if (from === undefined) { continue; }
    const until = engine === 'ts' ? from : Math.max(from, left ?? to);
    ticks[engine] = (ticks[engine] ?? 0) + until - from;
    ticks.ts = (ticks.ts ?? 0) + Math.max(0, to - until);
}
line('ticks that clients played, by engine', ticks);
console.log('of the stays of clients that began on each engine, also after a give-up (the hosts\' counters):');
line('rollbacks', count(({ engine }) => engine, ({ rollbacks }) => rollbacks?.count ?? 0)(stays));
const depths = new Map();
for (const [depth, n] of rooms.flatMap(room => room.depths ?? [])) { depths.set(depth, (depths.get(depth) ?? 0) + n); }
const sorted = [...depths].sort(([a], [b]) => a - b), all = add(sorted.map(([, n]) => n));
const at = q => { let sum = 0; return sorted.find(([, n]) => (sum += n) >= q * all)?.[0]; };
line('ticks back, on Rust', { half: at(0.5), '90%': at(0.9), '99%': at(0.99), most: sorted.at(-1)?.[0] });
for (const [what, name] of [['inputs the server moved to a later tick', 'retimed'], ['waits for the room', 'holdForRelay'], ['changes of connection', 'identityChanged'],
    ['joins and joins anew', 'join'], ['resyncs', 'resync'], ['tries again', 'joinRetry'], ['tries again in a resync', 'resyncRetry']]) {
    line(what, events(name));
}
for (const [what, name] of [['records that came too late', 'lateRecord'], ['rollbacks that reached too far', 'rollbackTooOld']]) {
    // (Forced: a stay in which a record was held back for it, lib/mixed_rooms.mjs `late`.)
    for (const [how, forced] of [['forced', true], ['by themselves', false]]) {
        line(`${what}, ${how}`, count(({ engine }) => engine, ({ counts }) => counts[name] ?? 0)(stays.filter(({ forcedLate }) => forcedLate > 0 === forced)));
    }
}
line('speeds', count(({ speeds }) => speeds)(rooms));
const moments = {};
for (const room of rooms) { for (const [name, n] of Object.entries(room.moments ?? {})) { moments[name] = (moments[name] ?? 0) + n; } }
console.log('how often met:');
for (const [name, n] of Object.entries(moments).sort(([a], [b]) => a < b ? -1 : 1)) { line(`   ${name}`, n); }
const quits = clients.filter(({ givesUp }) => givesUp);
line('give-ups drawn', count(({ givesUp: { call, how, when } }) => `${when ?? 'any'} ${call}/${how}`)(quits));
const quit = rooms.flatMap(({ peers, played = [] }) => played.filter(({ refusal }) => refusal !== undefined)
    .map(({ peer }) => peers.find(({ uuid }) => uuid === peer)));
line('give-ups by how their cost was judged', count(({ cost }) => cost)(stays));
line('of those judged both ways, otherwise than with nobody giving up, and accounted for by the books', count(one => one)(stays.flatMap(({ apart = [] }) => apart)));
line('of those judged by the books, passed by a rule of theirs, one give-up under each that it needed', count(one => one)(stays.flatMap(({ by = [] }) => by)));
line('give-ups judged, by call', count(({ name }) => name)(rooms.flatMap(({ peers, played = [] }) => played.filter(({ cost }) => cost?.startsWith('judged'))
    .map(({ peer }) => peers.find(({ uuid }) => uuid === peer).givesUp).map(by => ({ name: by ? `${by.when ?? 'any'} ${by.call}/${by.how}` : 'by itself' })))));
line('give-ups met', count(({ givesUp }) => givesUp ? `${givesUp.when ?? 'any'} ${givesUp.call}/${givesUp.how}` : 'by itself')(quit));
for (const [who, of] of [['', ({ others }) => others], [' whose own line never went', ({ others }) => others?.steady]]) {
    const some = rooms.filter(room => of(room)).map(room => ({ ...of(room), name: `${room.seed} ${room.mode}` }));
    const more = some.filter(({ here, alone }) => here > alone), fewer = some.filter(({ here, alone }) => here < alone);
    line(`resyncs of the others${who} in rooms where somebody gave up`, { here: add(some.map(({ here }) => here)),
        'if nobody does': add(some.map(({ alone }) => alone)), 'rooms with more': more.length, 'with fewer': fewer.length, rooms: some.length });
    line('   more in', more.map(({ name }) => name).join(', ') || 'none');
}
const failures = of => count(({ kind }) => `${kind} (point ${POINT[kind] ?? '-'})`)(rooms.flatMap(room => room[of] ?? []));
line('failed rooms', rooms.filter(room => room.failures.length > 0).length);
line('failures', failures('failures'));
line('rooms that fail with TypeScript alone too', rooms.filter(({ failures, standard }) => failures.length === 0 && standard?.length > 0)
    .map(({ seed, mode }) => `${mode} ${seed}`).join(', ') || 'none');
line('of TypeScript alone', failures('standard'));
