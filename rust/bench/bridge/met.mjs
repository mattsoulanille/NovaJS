// node met.mjs <file of check.mjs --met>...: over all those scenes, what the bridge does not send yet, each name with how often TS told it, and the names that no scene had.
// So also of what it does send: a component or an event that no scene had was compared by nobody. The last line is the short one.
import fs from 'node:fs';
import { LEFT_OUT, NEVER_TOLD, NOT_TAPPED } from '../../ts_harness/display.mjs';
import { EVENT_NAMES } from './decode.mjs';

const files = process.argv.slice(2);
if (!files.length) { console.log('BRIDGE: nothing was compared'); process.exit(1); }
const sum = { leftOut: {}, notTapped: {}, components: {}, events: {} };
for (const f of files) for (const [list, names] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) for (const [k, n] of Object.entries(names)) sum[list][k] = (sum[list][k] ?? 0) + n;
const named = o => Object.entries(o).filter(([, n]) => n).sort(([, a], [, b]) => b - a).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
const never = (all, o) => [...all].filter(n => !o[n]);
console.log(`components not sent yet: ${named(sum.leftOut)}`);
console.log(`events not tapped yet: ${named(sum.notTapped)}`);
console.log(`components compared: ${named(sum.components)}; never met: ${never(Object.keys(sum.components), sum.components).join(', ') || 'none'}`);
console.log(`events compared: ${named(sum.events)}; never met: ${never(EVENT_NAMES, sum.events).join(', ') || 'none'}`);
const missing = [...never(LEFT_OUT, sum.leftOut), ...never(NOT_TAPPED, sum.notTapped)], c = missing.filter(n => !(n in NEVER_TOLD));
for (const [n, why] of Object.entries(NEVER_TOLD)) console.log(missing.includes(n) ? `no frame can have ${n}: ${why}` : `${n} WAS TOLD: take it off NEVER_TOLD (ts_harness/display.mjs)`);
console.log(`BRIDGE: ${files.length} scenes; on the lists but never met: ${c.join(', ') || 'none'}`);
if (Object.keys(NEVER_TOLD).some(n => !missing.includes(n))) process.exit(1);
