/**
 * Headless-browser check that launched bay fighters refund their bay when
 * they dock after a JUMP, with every fighter of a bay out (Matthew
 * 2026-11-30, pilots_debug/Cade_Connelly_bay_escorts_lost.plt: "In the Sol
 * system, launch all 6 sigma vipers and 2 auroran lightnings, jump to
 * Alphara, and then recall them. Bays are not refilled."; the jump's date
 * advance used to drop the empty bay's zero-count ammo entry, see
 * escorts/bay_jump_refund_test.ts). The player flies a carrier (SHIP on a
 * fresh pilot, or PILOT's own), launches fighters from each bay BAYS
 * names, then optionally goes through a recovery while they are out:
 *
 *   MODE=none      nothing (the default; Matthew's report);
 *   MODE=restart   the server is killed and restarted (the dev server's
 *                  auto-reload, same build): the open page reconnects in
 *                  place over a new socket and re-enters under a new peer id;
 *   MODE=rebuild   the same, but the server comes back on a NEW build stamp
 *                  (a fast-forward of main): the page reloads itself
 *                  (client/version_reload.ts) and restores from its save;
 *   MODE=resync    a forced desync resync (novaSim.resync()),
 *
 * then jumps (HOP, default the current system's first link) and recalls
 * (Alt+C). Exits 0 when every bay's ammo after the recall is what it was
 * before the launch, no fighter of the player's is left out, and the page
 * logged no errors.
 *
 * This script STARTS AND OWNS its server (it needs to kill and restart
 * it): run from packages/nova with nothing on PORT.
 *
 *   PORT=<own port> [MODE=none] node scripts/bay_jump_refund_browser.mjs
 *       [SHIP=nova:143] [SYSTEM=nova:129] | [PILOT=<.plt export>]
 *       [BAYS='Viper:2' ("<bay name regex>:<count>;...")] [HOP=<system id>]
 *       [OUT=<dir>]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { writePilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to a free port of your own');
}
const MODE = process.env.MODE ?? 'none';
const SHIP = process.env.SHIP ?? 'nova:143';
/** "<regex>:<count>;..." — each bay to select (by its name on the status
 * bar) and how many fighters to launch from it. */
const BAYS = (process.env.BAYS ?? 'Viper:2').split(';').map(entry => {
    const at = entry.lastIndexOf(':');
    return [new RegExp(entry.slice(0, at)), Number(entry.slice(at + 1))];
});
const LAUNCH_GAP_MS = Number(process.env.LAUNCH_GAP_MS ?? 2500);
/** A novajs-pilot export to fly (its own ship and system), else SHIP and
 * SYSTEM on a fresh pilot. */
const PILOT = process.env.PILOT;
const SYSTEM = process.env.SYSTEM ?? 'nova:129';
/** The system to jump to (default: the start system's first link). */
const HOP = process.env.HOP;
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

let server;
const serverLog = fs.openSync(path.join(OUT, `server_${MODE}.log`), 'a');
async function startServer() {
    server = spawn('node', ['dist/server.js'], {
        env: { ...process.env, PORT }, stdio: ['ignore', serverLog, serverLog],
    });
    console.log(`server pid ${server.pid}`);
    for (let i = 0; i < 240; i++) {
        try {
            const r = await fetch(`http://localhost:${PORT}/version`);
            if (r.ok) {
                return;
            }
        } catch { /* not up yet */ }
        await wait(500);
    }
    throw new Error('server did not come up');
}
async function stopServer() {
    const exited = new Promise(r => server.once('exit', r));
    server.kill('SIGTERM');
    await exited;
}
/** A new build stamp, as a fast-forward of main gives: regenerate it. */
function rebuildStamp() {
    return new Promise((resolve, reject) => {
        const p = spawn('npm', ['run', 'build'], {
            stdio: ['ignore', serverLog, serverLog],
        });
        p.once('exit', code => code === 0 ? resolve() : reject(
            new Error(`build exited ${code}`)));
    });
}

await startServer();
const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-bay-jump-refund-${process.pid}`),
});
let exitCode = 1;
try {
    exitCode = await run();
} finally {
    await browser.close();
    await stopServer();
}
process.exit(exitCode);

async function run() {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
        if (/fighter|refund|reenter|re-ent|identity|reload|resync/i
            .test(m.text())) {
            console.log(`[page] ${m.text().slice(0, 300)}`);
        }
    });
    async function tap(code, hold = 80) {
        const keys = code.split('+');
        for (const key of keys) {
            await page.keyboard.down(key);
        }
        await wait(hold);
        for (const key of keys.reverse()) {
            await page.keyboard.up(key);
        }
        await wait(120);
    }
    const shot = name => page.screenshot({
        path: path.join(OUT, `${MODE}_${name}.png`) });
    const texts = () => page.evaluate(() => {
        const out = [];
        (function walk(c) {
            if (typeof c.text === 'string' && c.worldVisible) {
                out.push(c.text);
            }
            for (const k of c.children ?? []) {
                walk(k);
            }
        })(window.app.stage);
        return out;
    });
    const sample = () => page.evaluate(() => {
        const me = window.communicator?.uuid;
        let player;
        let outfits;
        const all = [...window.displayWorld?.entities ?? []].map(
            ([uuid, entity]) => [uuid, new Map([...entity.components]
                .map(([c, v]) => [c.name, v]))]);
        for (const [uuid, comps] of all) {
            if (comps.get('ControlledBy')?.peerId === me) {
                player = uuid;
                outfits = Object.fromEntries([...comps.get(
                    'OutfitsStateComponent') ?? []]
                    .map(([id, o]) => [id, o.count]));
            }
        }
        const fighters = [];
        for (const [uuid, comps] of all) {
            if (comps.has('BayFighterComponent')) {
                fighters.push({
                    uuid, source: comps.get('Source') === player ? 'player'
                        : comps.get('Source'),
                    escortOf: comps.get('PlayerEscort')?.player === player
                        ? 'player' : comps.get('PlayerEscort')?.player,
                    owner: comps.get('MultiplayerData')?.owner === me
                        ? 'me' : comps.get('MultiplayerData')?.owner,
                    command: comps.get('EscortCommand')?.command,
                });
            }
        }
        return {
            me, system: window.novaClientState?.().system?.systemId, player,
            outfits, fighters, rosters: window.novaEscortRosters?.(),
        };
    });
    /** The player's own fighters (launched from its own bays). */
    const own = s => s.fighters.filter(f => f.source === 'player');

    if (PILOT) {
        const pilot = JSON.parse(fs.readFileSync(PILOT, 'utf8'));
        await writePilotSave(page, `http://localhost:${PORT}`, pilot.save);
        await page.goto(`http://localhost:${PORT}/?mute=1&enter=1`,
            { waitUntil: 'networkidle2', timeout: 90000 });
    } else {
        await page.goto(`http://localhost:${PORT}/?reset=1&mute=1`
            + `&ship=${encodeURIComponent(SHIP)}&system=${SYSTEM}&enter=1`,
            { waitUntil: 'networkidle2', timeout: 90000 });
    }
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);

    await tap('Space');
    await wait(400);
    const s0 = await sample();
    let selected = true;
    for (const [pattern, count] of BAYS) {
        let found = false;
        for (let i = 0; i < 12 && !found; i++) {
            await tap('KeyW');
            await wait(300);
            found = (await texts()).some(t => pattern.test(t));
        }
        console.log(`bay ${pattern} selected: ${found}`);
        selected &&= found;
        for (let i = 0; i < count; i++) {
            await tap('ControlLeft', 150);
            await wait(LAUNCH_GAP_MS);
        }
    }
    await wait(1500);
    const s1 = await sample();
    const changed = Object.keys(s0.outfits ?? {})
        .filter(id => s0.outfits[id] !== s1.outfits?.[id]);
    const counts = s => changed.map(id => `${id}=${s.outfits?.[id]}`).join(' ');
    console.log(`bay ammo before launch ${counts(s0)}; after ${counts(s1)}; `
        + `own fighters out ${own(s1).length}`);
    await shot('1_launched');
    // Let the save catch the fighters out (a reload restores from it).
    await page.evaluate(() => window.novaSaveNow?.());

    // ── The recovery, with the fighters out ──────────────────────────
    if (MODE === 'restart' || MODE === 'rebuild') {
        await stopServer();
        console.log('server stopped');
        await wait(3000);
        if (MODE === 'rebuild') {
            await rebuildStamp();
            console.log('rebuilt (new build stamp)');
        }
        await startServer();
        console.log('server restarted');
        // The page reconnects (or reloads, on a new stamp) on its own.
        await wait(4000);
        await page.waitForFunction(() => window.displayWorld
            && window.communicator?.uuid
            && window.novaClientState?.().kind === 'inSpace',
            { timeout: 120000, polling: 250 });
        await wait(6000);
    } else if (MODE === 'resync') {
        await page.evaluate(() => window.novaSim.resync());
        await wait(6000);
    }
    const s2 = await sample();
    console.log(`after ${MODE}: me ${s1.me} -> ${s2.me}, player `
        + `${s1.player} -> ${s2.player}, ${counts(s2)}`,
        JSON.stringify(own(s2)), JSON.stringify(s2.rosters));
    await shot('2_recovered');

    // ── The jump, fighters out ───────────────────────────────────────
    const hop = HOP ?? await page.evaluate(async start =>
        (await window.simulationGameData.data.System.get(start)).links[0],
    s2.system);
    await tap('KeyM', 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(800);
    await page.evaluate(id =>
        window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await wait(300);
    await tap('Escape', 80);
    await wait(800);
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let player = false, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ControlledBy'
                    && v.peerId === window.communicator.uuid) player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x,
                    movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 120000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await wait(300);
    await tap('KeyJ', 200);
    await page.waitForFunction(hop => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && s.system?.systemId === hop;
    }, { timeout: 60000, polling: 50 }, hop);
    await wait(4000);
    const s3 = await sample();
    console.log(`after jump to ${hop}: ${counts(s3)}`,
        JSON.stringify(own(s3)), JSON.stringify(s3.rosters));
    await shot('3_arrived');

    // ── The recall ───────────────────────────────────────────────────
    await tap('Alt+KeyC', 120);
    let s4 = s3;
    for (let t = 0; t < 40; t++) {
        await wait(1000);
        s4 = await sample();
        if (own(s4).length === 0) {
            break;
        }
    }
    await wait(1500);
    s4 = await sample();
    console.log(`after recall: ${counts(s4)} (before launch `
        + `${counts(s0)})`, JSON.stringify(own(s4)),
    JSON.stringify(s4.rosters));
    await shot('4_recalled');
    // A lost-fighter refund (if any is owed) lands at the next entry: give
    // it a jump back to show up too.
    console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
    // The page cannot reach a server that is down on purpose.
    const unexpected = errors.filter(e => !((MODE === 'restart'
        || MODE === 'rebuild') && /ERR_CONNECTION_REFUSED/.test(e)));
    const ok = selected && changed.length > 0
        && changed.every(id => s4.outfits?.[id] === s0.outfits?.[id])
        && own(s4).length === 0 && unexpected.length === 0;
    console.log(`${MODE}: ${ok ? 'PASS' : 'FAIL'}`);
    return ok ? 0 : 1;
}
