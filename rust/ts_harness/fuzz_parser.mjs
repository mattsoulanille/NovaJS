#!/usr/bin/env node
// Random values in the data file itself: words of the synthetic set's resources overwritten, and both parsers on the file, TS's novaparse against Rust's (parser_diff.mjs).
//   node ts_harness/fuzz_parser.mjs <nova_sim> <outDir> --seeds <first>[-<last>] [--jobs <n>] [--words 10] [--types wëap,shïp,...]
// Each seed: --words 16-bit words, in resources of types drawn evenly (not resource by resource: some types have many). A file on which the two do not agree is kept in <outDir>, and which words.
// Exit 1 if there is one. The sprites and all else that is no table are left alone. From the final round (Fable).
import './own_checkout.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readRez, isRez, parseResourceFork } from 'resource_fork';
import { draws } from './late_room.mjs';

const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv.splice(i, 2)[1]; }, HERE = import.meta.dirname;
const [FIRST, LAST = FIRST] = opt('--seeds', '1').split('-').map(Number), JOBS = Number(opt('--jobs', 4)), WORDS = Number(opt('--words', 10));
const TYPES = opt('--types', 'wëap,shïp,oütf,gövt,düde,flët,përs,sÿst,spöb,mïsn,jünk,ränk,röid,shän,spïn,bööm,öops,crön,chär,nëbu').split(',').map(t => t.normalize('NFC')), [NATIVE, OUT] = argv.map(a => path.resolve(a));
if (!OUT) { console.error('usage: see the head of fuzz_parser.mjs'); process.exit(2); }

const file = fs.readFileSync(path.join(HERE, '../../packages/nova/test_fixtures/synthetic/Nova Files/Synthetic Data.ndat')), whole = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), view = new DataView(whole);
/** type -> [{id, at, length}], of the file's bytes. */
const places = new Map();
for (const [type, byId] of Object.entries(isRez(view) ? readRez(view) : parseResourceFork(whole))) for (const [id, { data }] of Object.entries(byId)) {
    if (data.buffer !== whole) throw new Error(`${type} ${id} is no piece of the file`);
    if (data.byteLength >= 2) places.set(type.normalize('NFC'), [...places.get(type.normalize('NFC')) ?? [], { id, at: data.byteOffset, length: data.byteLength }]);
}
const none = TYPES.filter(t => !places.has(t)), types = TYPES.filter(t => places.has(t));

let bad = 0, next = FIRST;
async function one(seed) {
    const rand = draws(seed * 104729 + 7), int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = l => l[int(0, l.length - 1)], bytes = Buffer.from(file), edits = [], root = path.join(OUT, `root_${seed}`), into = path.join(root, 'Nova Files/Synthetic Data.ndat');
    for (let k = 0; k < WORDS; k++) {
        const type = pick(types), r = pick(places.get(type)), at = r.at + 2 * int(0, (r.length >> 1) - 1), old = bytes.readInt16BE(at), x = rand();
        const v = x < 0.25 ? pick([0, 1, -1, 2, -2, 127, 128, 255, 256]) : x < 0.4 ? -old : x < 0.55 ? old ^ 1 << int(0, 15) : x < 0.7 ? old + int(-3, 3)
            : x < 0.85 ? pick([32767, -32768, 1000, -1000, 10000, -10000, 9999, -999, -1000 - int(0, 50), 128 + int(0, 40)]) : int(-32768, 32767);
        bytes.writeInt16BE(v << 16 >> 16, at);
        edits.push(`${type} ${r.id}+${at - r.at}: ${old} to ${v << 16 >> 16}`);
    }
    fs.mkdirSync(path.dirname(into), { recursive: true });
    fs.mkdirSync(path.join(root, 'Plug-ins'), { recursive: true });
    fs.writeFileSync(into, bytes);
    const said = await new Promise(done => {
        const p = spawn('node', [path.join(HERE, 'parser_diff.mjs'), root, '--bin', NATIVE, '--show', '6'], { timeout: 300_000 });
        let text = '';
        for (const o of [p.stdout, p.stderr]) o.setEncoding('utf8').on('data', d => { text += d; });
        p.on('close', (code, signal) => done(code === 0 && /PARSER IDENTICAL/.test(text) ? undefined : `${signal ?? code}: ${text.split('\n').filter(l => l.trim() && !/identical|^\s+at /.test(l)).slice(0, 8).join(' | ').slice(0, 900)}`));
    });
    if (said) {
        bad++;
        fs.copyFileSync(into, path.join(OUT, `seed_${seed}.ndat`));
        console.log(`FAILED seed ${seed}: ${edits.join('; ')}: ${said}`);
    }
    fs.rmSync(root, { recursive: true, force: true });
}
await Promise.all(Array.from({ length: JOBS }, async () => { while (next <= LAST) await one(next++); }));
console.log(`FUZZ PARSER ${bad ? 'FAILED' : 'OK'}: ${LAST - FIRST + 1} files, ${WORDS} words each, ${bad} not alike${none.length ? ` (none in the file: ${none.join(', ')})` : ''}`);
process.exit(bad ? 1 : 0);
