#!/usr/bin/env node
// Records sessions of real_sessions.mjs, each at a server of its own with the recorder and on the installed game data.
//   node rust/ts_harness/record_real.mjs <stock|installed> <dir> <session...>
// LOCAL ONLY: <dir> belongs into the git-ignored rust/out. Rooms in <dir>/rooms, logs and screenshots beside them.
import './own_checkout.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const [SET, DIR_, ...names] = process.argv.slice(2), NOVA = path.resolve(import.meta.dirname, '../../packages/nova'), HERE = import.meta.dirname;
if (!['stock', 'installed'].includes(SET) || !names.length) { console.error('usage: record_real.mjs <stock|installed> <dir> <session...>'); process.exit(2); }
const DIR = path.resolve(DIR_), LOGS = path.join(DIR, 'logs'), ROOMS = path.join(DIR, 'rooms'), finds = path.join(DIR, `finds_${SET}.json`);
for (const d of [LOGS, ROOMS]) fs.mkdirSync(d, { recursive: true });
if (!fs.existsSync(finds)) { const r = spawnSync('node', [path.join(HERE, 'real_finds.mjs'), SET, finds], { stdio: 'inherit' }); if (r.status) process.exit(1); }
/** Stock: the same files without the plug-ins, by a folder of links. */
let data = path.join(NOVA, 'Nova_Data');
if (SET === 'stock') {
    data = path.join(DIR, 'stock_data');
    fs.mkdirSync(path.join(data, 'Plug-ins'), { recursive: true });
    const link = path.join(data, 'Nova Files');
    if (!fs.existsSync(link)) fs.symlinkSync(fs.realpathSync(path.join(NOVA, 'Nova_Data/Nova Files')), link);
}
const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
let bad = 0;
for (const name of names) {
    const log = what => fs.openSync(path.join(LOGS, `${what}-${SET}-${name}.log`), 'w'), a = log('server'), b = log('session');
    const server = spawn('node', ['--import', path.join(HERE, 'record_rooms.mjs'), 'dist/server.js'], { cwd: NOVA, stdio: ['ignore', a, a],
        env: { ...process.env, PORT: String(port), NOVA_DATA_PATH: data, NOVA_RECORD_ROOMS: ROOMS, NOVA_RECORD_LABEL: `${SET}-${name}`, NOVA_RECORD_SET: SET } });
    process.on('exit', () => server.kill('SIGKILL'));
    for (let i = 0; i < 600 && server.exitCode === null && !await fetch(`http://localhost:${port}/`).then(r => r.ok, () => false); i++) await new Promise(r => setTimeout(r, 200));
    const scratch = path.join(DIR, 'play', `${SET}-${name}`), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-'));
    fs.mkdirSync(scratch, { recursive: true });
    const session = spawn('node', [path.join(HERE, 'real_sessions.mjs'), String(port), scratch, finds, name], { stdio: ['ignore', b, b], env: { ...process.env, TMPDIR: tmp } });
    const code = await new Promise(resolve => session.on('exit', c => resolve(c)));
    fs.rmSync(tmp, { recursive: true, force: true });
    const gone = new Promise(resolve => server.on('exit', resolve));
    if (server.exitCode === null) { server.kill(); await gone; }
    console.log(`${SET} ${name}: ${code}; ${fs.readdirSync(ROOMS).filter(f => f.startsWith(`${SET}-${name}_${server.pid}_`)).length} rooms`);
    bad ||= code !== 0 ? 1 : 0;
}
process.exit(bad);
