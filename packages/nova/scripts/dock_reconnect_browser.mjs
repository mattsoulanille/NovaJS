// Docks and lifts off around a reconnect, in a real browser behind a delay proxy (#506).
// The line is cut while the page loads things, at times: such a load fails, and is
// told of as CUT, not as an error. Only one that was under way at a cut, and failed
// at once; a longer RTT (in ms, default 80) makes them many.
//   CHROME_PATH=... [RTT=800] [OUT=<dir for screenshots>] [ENGINE=rust|both] [SYSTEM= PLANET=] node scripts/dock_reconnect_browser.mjs   (from packages/nova, built)
//   With the made-up data: NOVA_ROOM_SEED=59011 (no raiders on the way) NOVA_DATA_PATH=test_fixtures/synthetic SYSTEM=nova:128 PLANET=nova:128
// ENGINE: both players' (docs/rust_engine.md), and they have to be on it still at the end.
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { delayProxy } from './lib/delay_proxy.mjs';
import { editPilotSave } from './lib/pilot_save.mjs';
const OUT = process.env.OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dock-reconnect-')), { ENGINE, SYSTEM = 'nova:185', PLANET = 'nova:139' } = process.env;
fs.mkdirSync(OUT, { recursive: true });
const LACKS = /synthetic/.test(process.env.NOVA_DATA_PATH ?? ''); // (The made-up data has not every picture and sound.)
const QUERY = `/?reset=1&mute=1&system=${SYSTEM}&enter=1${ENGINE ? `&engine=${ENGINE}` : ''}`;
// Both players must be on it at every step, to the end.
const LABELS = { rust: 'Rust engine', both: 'Rust engine, compared with the standard one' };
const wait = ms => new Promise(r => setTimeout(r, ms));
const PORT = await new Promise(r => { const p = net.createServer().listen(0, () => { const { port } = p.address(); p.close(() => r(port)); }); });
const log = [], errors = [], bad = [], cuts = [];
const server = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise(r => { const f = c => { log.push(String(c)); if (String(c).includes('listening at port')) r(); }; server.stdout.on('data', f); server.stderr.on('data', f); });
const open = async name => {
    const proxy = await delayProxy({ target: PORT, rttMs: Number(process.env.RTT ?? 80) });
    const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, protocolTimeout: 180000,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--window-size=1000,700',
            '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
        defaultViewport: { width: 1000, height: 700 }, userDataDir: path.join(os.tmpdir(), `nova-dockrc-${process.pid}-${name}`) });
    const page = await browser.newPage();
    // What a cut took: loads begun before it (the browser tells of them a little late) that failed within a second of it.
    let cutAt = -Infinity, pictures = 0; const begun = new Map(), taken = new Map(), drop = proxy.drop;
    proxy.drop = () => { cutAt = performance.now(); drop(); };
    page.on('request', r => begun.set(r, performance.now())); page.on('requestfinished', r => begun.delete(r));
    page.on('requestfailed', r => { const from = begun.get(r), now = performance.now(), why = r.failure()?.errorText; begun.delete(r);
        if (from > cutAt + 100 || now > cutAt + 1000 || !/^net::ERR_(FAILED|EMPTY_RESPONSE|CONNECTION_(RESET|CLOSED|ABORTED)|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH)$/.test(why)) return;
        taken.set(r.url(), (taken.get(r.url()) ?? 0) + 1); if (r.url().endsWith('.png')) pictures++;
        cuts.push(`${name}: ${new URL(r.url()).pathname} was being loaded when the line was cut (${why}, ${Math.round(now - cutAt)} ms after it)`); });
    // Judged at the end: a console line may come before the news of the load that it is about.
    page.on('pageerror', e => errors.push({ text: `${name}: ${String(e).slice(0, 300)}`, cut: () => String(e) === 'Event: Event' && pictures-- > 0 })); // (a picture that did not load)
    page.on('console', m => { const url = m.location().url; if (m.type() === 'error' && !(LACKS && / 404 /.test(m.text()))) errors.push({ text: `${name}: ${m.text().slice(0, 300)} ${url ?? ''}`,
        cut: () => { const n = m.text().startsWith('Failed to load resource: net::') ? taken.get(url) ?? 0 : 0; taken.set(url, n - 1); return n > 0; } }); });
    return { name, proxy, browser, page, origin: `http://localhost:${proxy.port}` };
};
const boot = async (p, url) => { await p.page.goto(p.origin + url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await p.page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace' && window.novaSim?.pacing && window.novaAutopilot, { timeout: 90000 }); await wait(1500); };
const fleet = (p, owner) => p.page.evaluate(id => { const out = [];
    for (const [uuid, e] of window.displayWorld.entities) { for (const [c, v] of e.components) { if (c.name === 'MultiplayerData' && v?.owner === id) out.push(uuid); } } return out.sort(); }, owner);
const uuidOf = p => p.page.evaluate(() => window.communicator.uuid);
const kind = p => p.page.evaluate(() => window.novaClientState().kind);
const back = async (p, old) => p.page.waitForFunction(o => window.communicator.uuid !== o, { timeout: 60000, polling: 20 }, old);
const click = async (p, name) => { const at = await p.page.evaluate(w => { const walk = c => { if (!c.worldVisible && c !== window.app.stage) return; if (c.name === w) return c; for (const k of c.children ?? []) { const f = walk(k); if (f) return f; } };
        const f = walk(window.app.stage); if (!f) return; const b = f.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, name);
    if (at) await p.page.mouse.click(at.x, at.y); return !!at; };
const land = async p => { await watch(p); await p.page.evaluate(x => window.novaAutopilot.navigateTo(`planet ${x}`), PLANET); };
// A ship that is destroyed is at the system's centre from one frame to the next, whole again and without its autopilot: it never lands.
const watch = p => p.page.evaluate(() => { let last; window.died = false; if (window.watching) return; window.watching = true;
    const look = () => { for (const [, e] of window.displayWorld?.entities ?? []) { const c = new Map([...e.components].map(([k, v]) => [k.name, v]));
            if (c.get('ControlledBy')?.peerId !== window.communicator.uuid) continue; const at = c.get('MovementState')?.position; if (!at) continue;
            if (last && Math.hypot(at.x, at.y) < 40 && Math.hypot(at.x - last.x, at.y - last.y) > 100) window.died = true; last = { x: at.x, y: at.y }; }
        requestAnimationFrame(look); }; look(); });
const until = async (p, there, polling) => { await p.page.waitForFunction(`window.died || (${there})`, { timeout: 90000, polling });
    if (await p.page.evaluate(() => window.died)) throw new Error('the ship was destroyed on the way; run it again'); };
const docked = p => until(p, "window.novaClientState().kind === 'landed'", 5);
const clearOffers = async p => { for (let i = 0; i < 4; i++) { let any = false; for (const b of ['Button:No', 'Button:OK', 'Button:Okay']) { if (await click(p, b)) { any = true; await wait(400); } } if (!any) return; } };
const leave = async p => { await wait(600); await clearOffers(p); for (let i = 0; i < 20 && await kind(p) !== 'inSpace'; i++) { await click(p, 'Button:Leave'); await wait(300); if (i % 4 === 3) await clearOffers(p); } };
let a, b;
try {
    a = await open('a'); b = await open('b');
    await Promise.all([boot(a, QUERY), boot(b, QUERY)]);
    const check = async (what, want) => { await wait(3000); const id = await uuidOf(a);
        const mine = await fleet(a, id), other = await fleet(b, id); const st = await a.page.evaluate(() => window.novaSim.status());
        const ok = mine.length === want && other.length === want && !st.resyncFailed && !st.desyncCount;
        const engines = await Promise.all([a, b].map(p => p.page.evaluate(() => document.getElementById('nova-engine-label')?.textContent)));
        if (engines.some(engine => engine !== LABELS[ENGINE])) { bad.push('engine'); console.log(`FAIL ${what}: played on ${engines.map(engine => engine ?? 'the standard engine')}, not on ${ENGINE ?? 'that'}`); }
        console.log(`${ok ? 'PASS' : 'FAIL'} ${what}: a sees ${mine.length}, b sees ${other.length}, want ${want}, state ${await kind(a)}, refused ${st.rollbackEvents.inputRefused ?? 0}, reenter ${st.rollbackEvents.reenter ?? 0}, desyncs ${st.desyncCount}`);
        if (!ok) bad.push(what); await a.page.screenshot({ path: path.join(OUT, `${what.replace(/\W+/g, '_')}.png`) }); };
    await check('start', 1);
    // 1: dropped at the very moment it docks
    let id = await uuidOf(a); await land(a); await docked(a); a.proxy.drop(); await back(a, id); await check('dropped as it docked', 0);
    // 2: dropped as it lifts off
    id = await uuidOf(a); await leave(a); a.proxy.drop(); await back(a, id); await check('dropped as it lifted off', 1);
    // 3: docks right after a drop (with a resync asked for)
    id = await uuidOf(a); await land(a);
    await until(a, "window.novaClientState().kind !== 'inSpace'", 1);
    await a.page.evaluate(() => void window.novaSim.resync()); a.proxy.drop(); await back(a, id); await check('docked with a resync and a drop', 0);
    // 4: a reconnect while landed, then a lift-off at once, and one more drop
    id = await uuidOf(a); a.proxy.drop(); await back(a, id); id = await uuidOf(a); await leave(a); await wait(60); a.proxy.drop(); await back(a, id); await check('reconnect landed, lift-off, drop', 1);
    // 5: lands over a flapping line
    id = await uuidOf(a); const landing = land(a); for (let i = 0; i < 4; i++) { await wait(400); a.proxy.drop(); await back(a, id); id = await uuidOf(a); } await landing; await land(a); await docked(a); await check('landed after a flapping line', 0);
    await leave(a); await check('lifted off at last', 1);
    for (const p of [a, b]) { const label = await p.page.evaluate(() => document.getElementById('nova-engine-label')?.textContent), ok = label?.startsWith('Rust engine') === !!ENGINE || (!label && !ENGINE);
        console.log(`${ok ? 'PASS' : 'FAIL'} ${p.name} plays on: ${label ?? 'the standard engine'}`); if (!ok) bad.push('engine'); }
} catch (e) { errors.push({ text: `run: ${e?.stack ?? e}`, cut: () => false }); if (a) await a.page.screenshot({ path: path.join(OUT, 'dock_failure.png') }).catch(() => { }); }
finally { for (const p of [a, b]) { await p?.browser.close().catch(() => { }); p?.proxy.close(); } server.kill(); }
console.log('desync lines', log.join('').split('\n').filter(l => /desync/i.test(l)).length);
for (const c of cuts) console.log('CUT', c);
const real = errors.filter(e => !e.cut());
for (const e of real) console.log('ERROR', e.text);
process.exit(bad.length || real.length ? 1 : 0);
