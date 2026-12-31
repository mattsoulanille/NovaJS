#!/usr/bin/env node
// One room of many_pilots.mjs through every check: node ts_harness/many_check.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> <scene.json> [--seed N] [--joiners "5,90"]
// TS, native and wasm at every tick (digests); native and wasm rollbacks; overlapping rollbacks, and one log of theirs as it stood in the middle, in TS as well; joiners at these ticks. And every ship as TS completed it (nova_sim derive).
// Prints one JSON line: {scene, ok, refusedAlone, ...}. What the engine alone refuses fails the check: every such input in a room of what a client sends, and in one that
// many_pilots.mjs made with --anything or --values (its `made_with`) those whose reason is not on the list of refused_alone.mjs. The listed ones are taken from TS too, and counted.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { oneNaN } from './compare_traces.mjs';
import { isOfTs, notAsTsSays, refusedAlone } from './refused_alone.mjs';
const args = process.argv.slice(2), option = (n, or) => { const i = args.indexOf(n); return i < 0 ? or : args.splice(i, 2)[1]; };
const SEED = option('--seed', '1'), JOIN = option('--joiners'), QUICK = args.includes('--quick') && !!args.splice(args.indexOf('--quick'), 1), [NATIVE, WASM, DIR, SCENE] = args, tool = f => path.join(import.meta.dirname, f);
fs.mkdirSync(DIR, { recursive: true });
const took = {};
const sh = (cmd, ...a) => new Promise(done => { let text = ''; const t0 = Date.now(), what = `${path.basename(cmd === 'node' ? a[0] : a[0])}${a.find(x => /^--(rollback|joiners|at)/.test(x)) ?? ''}`; const p = spawn(cmd, a, { cwd: path.join(import.meta.dirname, '..') }); for (const s of [p.stdout, p.stderr]) s.on('data', d => { text += d; }); p.on('close', code => { took[what] = (took[what] ?? 0) + (Date.now() - t0) / 1000; done({ code, text }); }); });
const node = (f, ...a) => sh('node', tool(f), ...a), out = { scene: path.basename(SCENE), ok: true, refusedAlone: {} }, bad = (what, text) => { out.ok = false; (out.problems ??= []).push(`${what}: ${text.trim().slice(0, 1500)}`); };
const lines = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
async function alike(scene, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'scene.json'), f = n => path.join(dir, n), text = fs.readFileSync(scene, 'utf8');
    fs.writeFileSync(file, text);
    for (let round = 0; round < 2; round++) {
        for (const [what, x] of [['record', () => node('record_inputs.mjs', file, f('inputs.json'))], ['ts', () => node('run_scene.mjs', file, f('inputs.json'), dir, '--digest-every', '1')], ['native', () => sh(NATIVE, 'run', f('bundle.json'), f('inputs.json'), f('rust_trace.jsonl'), '--dropped', f('dropped.jsonl'), '--digest', f('rust_digest.jsonl'), '--digest-every', '1')]]) {
            const { code, text } = await x(); if (code) { bad(`${what} broke off`, text.slice(-900)); return false; }
        }
        const drops = lines(f('dropped.jsonl')).map(l => JSON.parse(l));
        if (!drops.length || round) break;
        const rows = drops.map(d => ({ tick: d.tick, peer: d.peer, seq: d.seq, input: d.input, kind: d.kind, ...(d.uuid ? { uuid: d.uuid } : {}), ...(d.because_of ? { because_of: d.because_of } : {}), why: d.why, ...(isOfTs(d) ? { ts: true } : {}) }));
        const { counts, wrong } = refusedAlone(drops, JSON.parse(text).made_with);
        for (const [k, n] of Object.entries(counts)) out.refusedAlone[k] = (out.refusedAlone[k] ?? 0) + n;
        for (const w of wrong) bad(`refusal (${dir})`, w);
        out.tsRefused = (out.tsRefused ?? 0) + rows.filter(d => d.ts).length;
        // (`-0` survives: the text is not written anew.)
        fs.writeFileSync(file, text.replace(/^\{/, () => `{"dropped":${JSON.stringify(rows)},`));
        if (rows.every(d => d.ts)) { await node('record_inputs.mjs', file, f('inputs.json')); break; }
    }
    for (const w of notAsTsSays(lines(f('dropped.jsonl')).map(l => JSON.parse(l)), lines(f('ts_drops.jsonl')).map(l => JSON.parse(l)))) bad(`whose refusal (${dir})`, w);
    const [a, b] = [lines(f('ts_digest.jsonl')), lines(f('rust_digest.jsonl'))].map(l => l.map(x => { const o = JSON.parse(x); return o.hash ?? x; }));
    const k = a.findIndex((h, i) => h !== b[i]);
    out.ticks = (out.ticks ?? 0) + a.length - 1;
    if (k >= 0 || a.length !== b.length) { const { text } = await node('compare_digests.mjs', f('ts_digest.jsonl'), f('rust_digest.jsonl'), '--allow', NATIVE, '--diagnose', file, f('inputs.json'), f('bundle.json'), NATIVE); bad(`TS and native part at tick ${k} (${dir})`, text.split('\n').filter(l => !l.startsWith('Dropping')).join('\n')); return false; }
    const t = await node('compare_traces.mjs', f('ts_trace.jsonl'), f('rust_trace.jsonl')); if (t.code) bad(`traces (${dir})`, t.text);
    return true;
}
const f = n => path.join(DIR, n), check = async (what, p, ok) => { const { code, text } = await p; if (code || ok && !ok.test(text)) bad(what, text.slice(-1200)); return text; };
if (await alike(SCENE, DIR)) {
    const [B, I] = [f('bundle.json'), f('inputs.json')], de = ['--digest-every', '1'];
    await check('wasm run', node('run_wasm.mjs', WASM, B, I, f('wasm_trace.jsonl'), '--dropped', f('wasm_dropped.jsonl'), '--digest', f('wasm_digest.jsonl'), ...de));
    const one = p => createHash('sha256').update(oneNaN(fs.readFileSync(f(p), 'latin1'))).digest('hex');
    for (const x of ['trace', 'digest']) if (one(`wasm_${x}.jsonl`) !== one(`rust_${x}.jsonl`)) bad(`wasm ${x}`, 'is not that of native');
    if (!fs.readFileSync(f('wasm_dropped.jsonl')).equals(fs.readFileSync(f('dropped.jsonl')))) bad('wasm dropped', 'is not that of native');
    // (A ship that the engine does not take is judged as an input of the room is; one that TS cannot decode is TS's to refuse.)
    const ships = await sh(NATIVE, 'derive', B), rest = ships.text.trim().split('\n').slice(1), REFUSED = /^NOT EXPECTED: REFUSED (addEntity of|mission ship) (.*?): (.*)$/;
    out.derive = ships.text.trim().slice(0, 700);
    const turned = rest.map(l => l.match(REFUSED)).filter(Boolean).map(([, by, uuid, why]) => ({ kind: by === 'mission ship' ? 'acceptMission' : 'addEntity', uuid, why, alone: true })).filter(d => d.why !== 'TS cannot decode it');
    if (!/^derive: \d+ ships, 0 differences$/m.test(ships.text) || rest.some(l => !REFUSED.test(l))) bad('ships', ships.text);
    for (const w of refusedAlone(turned, JSON.parse(fs.readFileSync(SCENE)).made_with).wrong) bad('ships', w);
    await check('native rollback', sh(NATIVE, 'rollback', B, I)); await check('names again', sh(NATIVE, 'reuse', B, I)); if (!QUICK) await check('lists', sh(NATIVE, 'lists', B, I));
    for (const m of ['--rollback-many', '--rollback-ring']) await check(`wasm ${m}`, node('run_wasm.mjs', WASM, B, I, '-', m));
    const o = await check('overlap', node('overlap_log.mjs', WASM, DIR, '--seed', SEED, '--guess', f('guess.json')), /OVERLAP OK/); out.overlap = JSON.parse(o.match(/OK (\{.*\})/)?.[1] ?? '{}');
    if (!QUICK) { const o2 = await check('overlap 2', node('overlap_log.mjs', WASM, DIR, '--seed', String(Number(SEED) + 100001)), /OVERLAP OK/); for (const [k, v] of Object.entries(JSON.parse(o2.match(/OK (\{.*\})/)?.[1] ?? '{}'))) out.overlap[k] += v; }
    if (fs.existsSync(f('guess.json'))) {
        const { at, records } = JSON.parse(fs.readFileSync(f('guess.json'))), scene = JSON.parse(fs.readFileSync(f('scene.json'))), { plainText } = await import('./bundle_text.mjs');
        const all = JSON.parse(fs.readFileSync(I)).records;
        delete scene.dropped; scene.records = records.map(i => all[i]); scene.ticks = at; fs.writeFileSync(f('guess_scene.json'), plainText(scene));
        if (await alike(f('guess_scene.json'), f('guess'))) out.guess = at;
    }
    if (JOIN) {
        const { code, text } = await node('scene_baselines.mjs', NATIVE, WASM, f('join'), '--seed', SEED, '--at', JOIN, '--late', '0.5', '--measure', f('scene.json'));
        out.join = [text.match(/^(Passed.*)$/m)?.[1], text.match(/going back: (\d+ rollbacks, \d+ records late)/)?.[1]].join('; ');
        // (A ship that comes out of a jump with a brake of -1 is nowhere, in both engines; and nobody can join such a room, by TS's own codec: PROGRESS.md, "TS bugs found".)
        const why = text.slice(text.indexOf('## Not passed')).split('\n').filter(l => l.startsWith('- '));
        if (code && why.length && why.every(l => /"\$nonfinite".*which its codec does not take/.test(l))) out.named = `a state with NaN, which TS's codec does not take: ${why.length} joiners`;
        else if (code) bad('joiners', text.slice(text.indexOf('## Not passed')).slice(0, 1500));
    }
}
console.log(JSON.stringify({ ...out, took }));
process.exit(out.ok ? 0 : 1);
