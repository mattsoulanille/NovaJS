// node met.mjs [--some] <file of check.mjs --met>...: over all those scenes, how often each component and event was told by both, and the names that no scene had:
// those were compared by nobody. Exit code 1 if there is one that is not in NEVER_TOLD (ts_harness/display.mjs; --some: these are not all the scenes, so it is only said), or one in there that was told after all. The last line is the short one.
import fs from 'node:fs';
import { NEVER_TOLD } from '../../ts_harness/display.mjs';

const SOME = process.argv.includes('--some'), files = process.argv.slice(2).filter(a => a !== '--some');
if (!files.length) { console.log('BRIDGE: nothing was compared'); process.exit(1); }
const sum = { components: {}, events: {} };
for (const f of files) for (const [list, names] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) for (const [k, n] of Object.entries(names)) sum[list][k] = (sum[list][k] ?? 0) + n;
const named = o => Object.entries(o).filter(([, n]) => n).sort(([, a], [, b]) => b - a).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
for (const list of ['components', 'events']) console.log(`${list} compared: ${named(sum[list])}`);
const all = { ...sum.components, ...sum.events }, never = Object.keys(all).filter(n => !all[n]), missing = never.filter(n => !(n in NEVER_TOLD)), told = Object.keys(NEVER_TOLD).filter(n => all[n]);
for (const [n, why] of Object.entries(NEVER_TOLD)) console.log(all[n] ? `${n} WAS TOLD: take it off NEVER_TOLD (ts_harness/display.mjs)` : `no frame can have ${n}: ${why}`);
console.log(`BRIDGE: ${files.length} scenes; ${Object.keys(all).length} components and events, never met: ${missing.join(', ') || 'none'}`);
if (missing.length && !SOME || told.length) process.exit(1);
