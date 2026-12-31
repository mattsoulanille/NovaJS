// A pilot whose escorts name a removed plug-in, in a real browser (#511), on
// synthetic data only: plays with the plug-in, restarts the server without it,
// sees the notice, presses Load Anyway and watches the escorts fly; then puts the
// plug-in back, rewinds to the load in the history view and has the fleet again.
// With ENGINE=rust all of it on the Rust engine, whose save it then is that has the
// missing content; and nobody but Rust having saved, no copy of the pilot is made
// anew (client/rust_copies.ts), by Load Anyway or by the rewind.
//   CHROME_PATH=... [ENGINE=rust] [OUT=<dir for screenshots>] node scripts/fleet_missing_browser.mjs
//   (from packages/nova, built, for Rust with `npm run build:rust` too)
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { PLUGIN, PLUGIN_IDS, writeSyntheticRoot } from '../dist/src/communication/synthetic_plugin_fixture.js';
import { encodePict, placeholderImage } from 'novaparse/synthetic/pict';
import { buildResourceFork } from 'resource_fork/write';
import { pilotTexts, rustMarkFits, rustMarkKey } from '../dist/src/client/rust_mark.js';
import { readPilotSave, writePilotSave, SAVE_KEY } from './lib/pilot_save.mjs';
import { records } from './lib/rust_switch.mjs';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-missing-'));
const OUT = process.env.OUT ?? path.join(TMP, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const RUST = process.env.ENGINE === 'rust', QUERY = RUST ? '&engine=rust' : '';
const HULL = 'nova:129'; // Gannet Corsair
const wait = ms => new Promise(r => setTimeout(r, ms));
const PORT = await new Promise(r => { const p = net.createServer().listen(0, () => { const { port } = p.address(); p.close(() => r(port)); }); });
const BASE = `http://localhost:${PORT}`, errors = [], bad = [];
let server, phase = '';
const serve = async withPlugin => {
    const root = writeSyntheticRoot(path.join(TMP, withPlugin ? 'with' : 'without'), withPlugin);
    // The scenario has no title art, and the title screen will not open without its background.
    fs.writeFileSync(path.join(root, 'Nova Files', 'Title.ndat'), new Uint8Array(buildResourceFork(
        [{ type: 'PICT', id: 8000, name: 'Title', data: encodePict(placeholderImage(1024, 768, 0x101020, 0x303050)) }])));
    server = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), NOVA_DATA_PATH: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => { const f = c => { if (String(c).includes('listening at port')) resolve(); };
        server.stdout.on('data', f); server.stderr.on('data', f); server.once('exit', code => reject(new Error(`server exited ${code}`))); });
};
const stop = () => new Promise(r => { if (!server || server.exitCode !== null) return r(); server.once('exit', r); server.kill(); });
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) bad.push(what); };
let browser, page;
const shot = name => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const inSpace = async () => { await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace' && window.novaAutopilot, { timeout: 30000 }); await wait(1500); };
/** On Rust: that it is Rust which plays, and (`copies` given) that there are no other copies than those. */
const rust = async (when, copies) => { if (!RUST) return;
    const label = await page.evaluate(() => document.getElementById('nova-engine-label')?.textContent);
    check(label === 'Rust engine', `${when}: "${label}" plays`); await page.evaluate(() => window.novaSaveNow());
    const values = await records(page), now = Object.fromEntries(Object.entries(values).filter(([k]) => k.includes(':backup:before-rust')));
    check(rustMarkFits(values[rustMarkKey(SAVE_KEY)], pilotTexts(SAVE_KEY, { getItem: k => values[k] ?? null })), `${when}: the mark fits the pilot`);
    if (copies) check(JSON.stringify(now) === JSON.stringify(copies), `${when}: the copies are as they were (${Object.keys(now)})`);
    return now; };
const ships = () => page.evaluate(() => { const out = {};
    for (const [uuid, e] of window.displayWorld.entities) { const g = n => { for (const [c, v] of e.components) if (c.name === n) return v; };
        if (g('PlayerEscort')) { const p = g('MovementState').position; out[uuid] = { x: p.x, y: p.y, hull: g('Ship')?.id, outfits: [...(g('OutfitsStateComponent')?.keys() ?? [])], shield: g('Shield')?.current }; } } return out; });
const click = async name => { const at = await page.evaluate(w => { const walk = c => { if (!c.worldVisible && c !== window.app.stage) return; if (c.name === w) return c; for (const k of c.children ?? []) { const f = walk(k); if (f) return f; } };
        const f = walk(window.app.stage); if (!f) return; const b = f.getBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, name);
    if (at) await page.mouse.click(at.x, at.y); return !!at; };
const dom = text => page.waitForFunction(t => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(t)); b?.click(); return !!b; }, { timeout: 15000, polling: 50 }, text).then(() => true, () => false);
const title = async () => { await page.goto(`${BASE}/?mute=1&nointro=1${QUERY}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.novaTitle && window.novaPilotStore && window.novaClientState?.().kind === 'title', { timeout: 30000 }); await page.evaluate(() => window.novaTitle.buildPromise); await wait(1500); };
const texts = () => page.evaluate(() => { const out = []; const walk = c => { if (!c.worldVisible && c !== window.app.stage) return; if (typeof c.text === 'string') out.push(c.text); for (const k of c.children ?? []) walk(k); }; walk(window.app.stage); return out.join('\n'); });
/** The player's own ship: where it is, and whether it is disabled. */
const own = () => page.evaluate(() => { for (const [, e] of window.displayWorld.entities) { const g = n => { for (const [c, v] of e.components) if (c.name === n) return v ?? true; };
    if (e.components && [...e.components].some(([c]) => c.name === 'ShipControl')) { const p = g('MovementState').position; return { x: p.x, y: p.y, disabled: !!g('DisabledComponent') }; } } });
/** Whether an escort flew: 100 px, or, the player disabled by the system's own fights, as far as the player drifted with it beside. */
let player; const went = s => s?.moved > 100 || !!player?.disabled && s?.moved > 20 && Math.abs(s.moved - player.moved) < 20;
/** The player flies off for a few seconds; how far each escort went. */
const flown = async () => { const before = await ships(), from = await own(); await page.keyboard.down('ArrowUp'); await wait(5000); await page.keyboard.up('ArrowUp'); const after = await ships(), to = await own();
    player = { ...to, moved: from && to ? Math.round(Math.hypot(to.x - from.x, to.y - from.y)) : -1 }; console.log(`the player moved ${player.moved}${player.disabled ? ', disabled in a fight' : ''}`);
    return Object.entries(after).map(([uuid, s]) => ({ ...s, moved: before[uuid] ? Math.round(Math.hypot(s.x - before[uuid].x, s.y - before[uuid].y)) : -1 })); };
try {
    browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, protocolTimeout: 120000,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--window-size=1200,900', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
        defaultViewport: { width: 1200, height: 900 }, userDataDir: path.join(TMP, 'profile') });
    page = await browser.newPage();
    page.on('pageerror', e => errors.push(`${phase}: ${String(e).slice(0, 300)}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${phase}: ${m.text().slice(0, 300)}`); });

    phase = 'with the plug-in'; await serve(true);
    await page.goto(`${BASE}/?reset=1&mute=1&nointro=1&enter=1${QUERY}`, { waitUntil: 'domcontentloaded' }); await inSpace();
    await page.evaluate(ids => window.novaSpawnEscorts(ids), [HULL, PLUGIN_IDS.carrier]); await wait(1500);
    const save = await readPilotSave(page);
    check(save.data.escorts.length === 2, `the save has both escorts (${save.data.escorts.length})`);
    for (const { entity } of save.data.escorts) { const data = n => entity.components.find(([k]) => k === n)[1];
        if (data('Ship').id === HULL) data('OutfitsStateComponent').push([PLUGIN_IDS.capacitor, { count: 1 }]); }
    await writePilotSave(page, BASE, save);
    let copies;
    if (RUST) { // Played and saved by Rust, with the outfit.
        await title(); await page.keyboard.press('e'); await inSpace(); copies = await rust('with the plug-in');
        check(Object.values(await ships()).some(s => s.outfits.includes(PLUGIN_IDS.capacitor)), 'Rust flies the escort with the outfit');
        await page.goto('about:blank'); await title();
    }
    const written = await page.evaluate(k => window.novaPilotStore.getItem(k), SAVE_KEY);

    phase = 'without the plug-in'; await stop(); await serve(false);
    await title();
    await page.keyboard.press('e');
    await page.waitForFunction(() => window.novaClientState?.().dialog === 'notice', { timeout: 30000 }); await wait(500); await shot('1_notice');
    const notice = (await texts()).replace(/\s+/g, ' ');
    check(notice.includes(PLUGIN) && notice.includes('are left off the escorts') && notice.includes('are let go'), 'the notice names the plug-in, the outfits left off and the escorts let go');
    check(await page.evaluate(k => window.novaPilotStore.getItem(k), SAVE_KEY) === written, 'the save is untouched while the notice is up');
    check(await click('Button:Load Anyway'), 'Load Anyway pressed'); await inSpace(); await shot('2_loaded'); await rust('loaded anyway', copies);
    const history = JSON.parse(await page.evaluate(k => window.novaPilotStore.getItem(`${k}:history`), SAVE_KEY));
    check(history.checkpoints.some(c => c.label === `Loaded anyway without "${PLUGIN}"`) && JSON.stringify(history).includes(PLUGIN_IDS.capacitor), 'the history has the load, with the save as it was');
    const fleet = await flown(); console.log('fleet', JSON.stringify(fleet)); await shot('3_flown');
    check(fleet.length === 1 && fleet[0].hull === HULL, 'the corsair is there and the plug-in\'s carrier is let go');
    check(went(fleet[0]), `the escort moves (${fleet[0]?.moved})`);
    check(fleet[0]?.shield > 0 && !fleet[0].outfits.some(o => o.startsWith(PLUGIN)), `the escort has shield (${fleet[0]?.shield}) and nothing of the plug-in`);
    const now = await readPilotSave(page);
    check(!JSON.stringify(now).includes(PLUGIN), 'the next save names nothing missing');
    await rust('flown', copies);

    phase = 'the plug-in back'; await page.goto('about:blank'); await stop(); await serve(true); await title();
    await page.keyboard.press('o'); await wait(800); check(await dom('History'), 'the history view opens'); await wait(3000); await shot('4_history');
    check((await texts()).includes('Loaded anyway without'), 'it lists the load');
    await click('Button:Rewind'); await wait(400); await click('Button:Rewind') || await click('Button:Confirm?'); await wait(1000);
    await dom('Open'); await wait(1000); await page.keyboard.press('e'); await inSpace(); await rust('rewound', copies);
    const back = await flown(); console.log('fleet', JSON.stringify(back)); await shot('5_back');
    const corsair = back.find(s => s.hull === HULL), carrier = back.find(s => s.hull === PLUGIN_IDS.carrier);
    check(back.length === 2 && corsair?.outfits.includes(PLUGIN_IDS.capacitor), 'the corsair has its outfit and the carrier is back');
    check(went(corsair) && went(carrier), `both move (${corsair?.moved}, ${carrier?.moved})`);
} catch (e) { bad.push('run'); console.log('ERROR run:', e?.stack ?? e); if (page) await shot('failure').catch(() => { }); }
finally { await browser?.close().catch(() => { }); await stop(); if (process.env.OUT) fs.rmSync(TMP, { recursive: true, force: true }); }
for (const e of errors) console.log('CONSOLE ERROR', e);
console.log('screenshots in', OUT);
process.exit(bad.length ? 1 : 0);
