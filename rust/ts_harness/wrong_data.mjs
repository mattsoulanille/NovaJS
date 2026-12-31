#!/usr/bin/env node
// A room is played on the data it was made on, or the replay fails: node ts_harness/wrong_data.mjs <nova_sim> <scratch dir> [--set stock|installed] [--as synthetic|stock|installed] [--scene <file>]
// One scene is made a room of (scene_room.mjs), on the synthetic set or on `--set`. As it is it must pass; then it lies about its data in each way there is, and with each it must be told so, by name.
// --as: what else it is played on. Without it, on the synthetic set, a set that need not be here: it may then also fail for want of it.
// With `--set`, LOCAL ONLY: <scratch dir> must be in the git-ignored rust/out.
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { run } from './rerun.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const tool = f => path.join(import.meta.dirname, f), SET = option('--set', 'synthetic'), OTHER = option('--as', SET === 'synthetic' ? 'stock' : 'synthetic'), SCENE = option('--scene', tool('../scenes/tick0_stellars.json')), [NATIVE, DIR] = args;
if (args.length !== 2 || SET === OTHER) { console.error('usage: see the head of wrong_data.mjs'); process.exit(2); }
if (SET !== 'synthetic' && !path.resolve(DIR).startsWith(path.resolve(import.meta.dirname, '../out') + path.sep)) throw new Error('real data stays in rust/out');
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
/** A process whose data are `set`. */
const on = (set, ...a) => run('env', [...(set === 'synthetic' ? ['-u', 'NOVA_LOCAL_DATA'] : [`NOVA_LOCAL_DATA=${set}`]), process.execPath, ...a]).done;
const made = path.join(DIR, 'made.room'), { code, text } = await on(SET, tool('scene_room.mjs'), SCENE, made, '--count', '1');
if (code !== 0) throw new Error(`no room: ${text.slice(-400)}`);
const room = v8.deserialize(fs.readFileSync(made)), said = set => set === 'synthetic' ? undefined : set;
let bad = 0;
/** What the replay and its report say of the room so changed, in a process that asks for the data of `asked`. */
async function play(name, change, asked, wants) {
    const file = path.join(DIR, `${name}.room`), rows = path.join(DIR, `${name}.jsonl`), r = { ...room, ...change };
    fs.writeFileSync(file, v8.serialize(r));
    const { text } = await on(asked, tool('replay_rooms.mjs'), NATIVE, path.join(DIR, name), '--baselines', 'all', '--no-genesis', file);
    fs.writeFileSync(rows, text.split('\n').filter(l => l.startsWith('{')).join('\n') + '\n');
    // (What the report says of this room. That neither wasm nor a rollback was played is no matter here.)
    const report = await on('synthetic', tool('replay_rooms.mjs'), '--report', '--require', rows), why = report.text.split('\n').filter(l => l.startsWith(`- ${name}.room from `)).map(l => l.replace(/^- \S+ from [^:]*: /, ''));
    const ok = /"room":/.test(text) && (wants ? report.code === 1 && why.length > 0 && why.every(w => wants.test(w)) : !why.length && /"first":"matched"/.test(text));
    if (!ok) bad++;
    console.log(`${ok ? 'as it should' : 'NOT AS IT SHOULD'}: ${name}: ${why.length ? `fails: ${why[0].slice(0, 160)}` : 'matches'}`);
}
const WRONG = /WRONG DATA/, GONE = /WRONG DATA|no game data here/, UNLIKE = /TS does not play it as recorded|the replay itself failed/;
await Promise.all([
    play('as_it_is', {}, SET),
    // (The fault that there was: the room says nothing, and the caller knows.)
    ...(SET === 'synthetic' ? [] : [play('says_nothing', { set: undefined, data: undefined }, SET, WRONG),
        play('says_nothing_and_nobody_asks', { set: undefined, data: undefined }, 'synthetic', UNLIKE)]),
    play('says_another_set', { set: said(OTHER) }, 'synthetic', GONE),
    // (Nobody can ask for the synthetic set by name: a room that says its own is then played on that.)
    ...(OTHER === 'synthetic' ? [] : [play('asked_for_another', {}, OTHER, WRONG)]),
    // (Neither its word nor the caller's helps here: TS does not give the recorded digests, or cannot make the room.)
    play('says_another_set_and_has_no_mark', { set: said(OTHER), data: undefined }, 'synthetic', UNLIKE),
    play('another_mark', { data: 'x' }, SET, WRONG),
]);
console.log(bad ? `${bad} BAD` : `WRONG DATA OK: made on ${SET}, and played on ${OTHER} it fails`);
process.exit(bad ? 1 : 0);
