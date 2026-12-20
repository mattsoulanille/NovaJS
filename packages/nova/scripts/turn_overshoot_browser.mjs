// The local player's turn around a key press and release, per display
// frame, at an emulated high refresh rate: with the key prediction
// (display/local_turn_prediction.ts) and without it, alternating in ONE
// session (novaSim.keyTurnPrediction), so both see the same machine load.
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server.
// requestAnimationFrame is replaced by a timer at HZ, so the game's ticker
// (and with it the display world and the frame pump) runs at that rate.
// Every display frame records the ship's drawn rotation (after the draw);
// every frame on which a simulation snapshot replaced its rotation
// records the simulation's rotation. Key events are dispatched on document
// from inside the page (CDP key dispatch stalls the renderer around each
// event, which a real key does not).
//
//   PORT=<server port> node scripts/turn_overshoot_browser.mjs
//     [HZ=160] [SHIP=nova:229] [SYSTEM=nova:130] [TURNS=24] [SPEED2=1]
//     [OUT=<dir for the raw json + screenshot>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
//
// Prints, per mode, for the turn key's presses and releases:
//  - press: ms and display frames from the key to the first drawn motion;
//  - release: frames that still turned (by over a quarter of a frame's
//    turn), how far past the release angle the drawn ship went, how far it
//    then snapped BACK, where the simulation's stop was relative to the
//    release angle (the residue: + forward, - back), and the largest
//    single-frame move after the release (a snap shows up here);
// and a per-frame table of one release in each mode. Events in which the
// page stalled (a frame gap over 50 ms, or no snapshot for 150 ms while
// the ship turned) or the ship was not flying on its keys (ionized,
// steered) are left out and counted. Exit code 1 on console errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.PORT ?? '8473');
const HZ = Number(process.env.HZ ?? '160');
const SHIP = process.env.SHIP ?? 'nova:229';
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const TURNS = Number(process.env.TURNS ?? '24');
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-turn-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

function installRecorder(hz) {
    const period = 1000 / hz;
    let queue = [];
    let next = performance.now();
    let scheduled = false;
    const flush = () => {
        scheduled = false;
        const callbacks = queue;
        queue = [];
        const now = performance.now();
        for (const callback of callbacks) {
            try { callback(now); } catch (e) { console.error(e); }
        }
    };
    let id = 0;
    window.requestAnimationFrame = callback => {
        queue.push(callback);
        if (!scheduled) {
            scheduled = true;
            next = Math.max(next + period, performance.now());
            setTimeout(flush, Math.max(0, next - performance.now()));
        }
        return ++id;
    };
    window.cancelAnimationFrame = () => { };

    const rec = window.__turn = { frames: [], snaps: [], keys: [] };
    const player = () => {
        const world = window.displayWorld;
        if (!world) return undefined;
        for (const entity of world.entities.values()) {
            let isPlayer = false, movement, physics;
            for (const [component, value] of entity.components) {
                if (component.name === 'ShipControl') isPlayer = true;
                else if (component.name === 'MovementState') movement = value;
                else if (component.name === 'MovementPhysics') physics = value;
            }
            if (isPlayer && movement) return { movement, physics };
        }
        return undefined;
    };
    let lastRotation;
    const install = () => {
        const app = window.app;
        if (!app?.ticker) { setTimeout(install, 50); return; }
        // Ahead of the frame pump's tick: a rotation other than the one the
        // last frame drew is a snapshot that landed since. (The rotation
        // object: a frame updates the MovementState itself in place.)
        app.ticker.add(() => {
            const p = player();
            if (p && p.movement.rotation !== lastRotation) {
                rec.snaps.push({ t: performance.now(), rot: p.movement.rotation.angle });
            }
        }, null, 50);
        // After the draw: what this frame showed.
        app.ticker.add(() => {
            const p = player();
            if (!p) return;
            lastRotation = p.movement.rotation;
            rec.frames.push({
                t: performance.now(), rot: p.movement.rotation.angle,
                rate: p.physics?.turnRate,
                steer: Boolean(p.movement.turnTo) || p.movement.turnBack,
                behind: window.novaSim?.pacing?.behindTicks,
            });
        }, null, -50);
    };
    install();
    for (const type of ['keydown', 'keyup']) {
        document.addEventListener(type, e => {
            if (!e.repeat) {
                rec.keys.push({ t: performance.now(), type, code: e.code,
                    predict: window.novaSim?.keyTurnPrediction });
            }
        }, true);
    }
}

function analyze(rec) {
    const DEG = 180 / Math.PI;
    const frames = rec.frames;
    let previous, unwrapped = 0;
    for (const f of frames) {
        if (previous !== undefined) {
            let d = f.rot - previous;
            while (d > Math.PI) d -= 2 * Math.PI;
            while (d < -Math.PI) d += 2 * Math.PI;
            unwrapped += d;
        } else unwrapped = f.rot;
        f.u = unwrapped;
        previous = f.rot;
    }
    const near = (a, ref) => {
        let d = a - ref;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        return ref + d;
    };
    const rates = new Map();
    for (const f of frames) rates.set(f.rate, (rates.get(f.rate) ?? 0) + 1);
    const nominal = [...rates.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const snapTimes = rec.snaps.map(s => s.t);
    const disturbed = (t, release) => {
        const win = frames.filter(f => f.t > t - 300 && f.t < t + 460);
        for (let i = 1; i < win.length; i++) {
            if (win[i].t - win[i - 1].t > 50) return true;
        }
        const lo = release ? t - 200 : t + 30, hi = release ? t : t + 230;
        for (let i = 1; i < snapTimes.length; i++) {
            const a = snapTimes[i - 1], b = snapTimes[i];
            if (b > lo && a < hi && b - a > 150) return true;
        }
        return win.some(f => f.rate !== nominal || f.steer);
    };
    const intervals = [];
    for (let i = 1; i < frames.length; i++) intervals.push(frames[i].t - frames[i - 1].t);
    intervals.sort((a, b) => a - b);
    const frameMs = intervals[intervals.length >> 1];
    const frameTurnDeg = nominal * DEG * frameMs / 1000;
    const modes = { on: { press: [], release: [], skipped: 0, table: undefined },
        off: { press: [], release: [], skipped: 0, table: undefined } };
    for (const k of rec.keys.filter(k => k.t >= rec.t0)) {
        if (k.code !== 'ArrowLeft' && k.code !== 'ArrowRight') continue;
        const mode = modes[k.predict === false ? 'off' : 'on'];
        if (disturbed(k.t, k.type === 'keyup')) { mode.skipped++; continue; }
        const dir = k.code === 'ArrowLeft' ? -1 : 1;
        const before = frames.filter(f => f.t < k.t).at(-1);
        const after = frames.filter(f => f.t > k.t && f.t < k.t + 450);
        if (!before || !after.length) continue;
        const p = f => dir * (f.u - before.u) * DEG;
        if (k.type === 'keydown') {
            const first = after.find(f => p(f) > 1e-6);
            mode.press.push({ ms: first ? first.t - k.t : NaN,
                frames: first ? after.indexOf(first) + 1 : NaN,
                behind: before.behind });
            continue;
        }
        let peak = 0, turningFrames = 0, last = 0, biggest = 0;
        after.forEach((f, i) => {
            const v = p(f);
            if (v - last > 0.25 * frameTurnDeg) turningFrames = i + 1;
            biggest = Math.max(biggest, Math.abs(v - last));
            peak = Math.max(peak, v);
            last = v;
        });
        const settled = p(after.at(-1));
        mode.release.push({ turningFrames, overshoot: peak, snapBack: peak - settled,
            residue: settled, biggest, behind: before.behind });
        if (!mode.table) {
            const rows = [`release ${k.code}, ${(nominal * DEG).toFixed(0)}°/s `
                + `(${(nominal * DEG / 60).toFixed(2)}° a tick), frame ${frameMs.toFixed(1)} ms`];
            for (const f of frames.filter(f => f.t > k.t - 30 && f.t < k.t + 110)) {
                const i = frames.indexOf(f);
                const s = rec.snaps.filter(s => s.t <= f.t && s.t > (frames[i - 1]?.t ?? 0)).at(-1);
                rows.push(`${(f.t - k.t).toFixed(1).padStart(7)} ms  drawn ${p(f).toFixed(2).padStart(6)}°`
                    + (s ? `   snapshot: simulation ${(dir * (near(s.rot, f.u) - before.u) * DEG).toFixed(2).padStart(6)}°` : ''));
            }
            mode.table = rows.join('\n');
        }
    }
    const stat = (list, key) => {
        const v = list.map(x => x[key]).filter(Number.isFinite).sort((a, b) => a - b);
        if (!v.length) return null;
        const mean = v.reduce((a, b) => a + b, 0) / v.length;
        return { mean: +mean.toFixed(2), median: +v[v.length >> 1].toFixed(2),
            min: +v[0].toFixed(2), max: +v.at(-1).toFixed(2) };
    };
    const summary = {};
    for (const [name, mode] of Object.entries(modes)) {
        summary[name] = {
            n: { press: mode.press.length, release: mode.release.length, skipped: mode.skipped },
            pressMs: stat(mode.press, 'ms'), pressFrames: stat(mode.press, 'frames'),
            releaseTurningFrames: stat(mode.release, 'turningFrames'),
            overshootDeg: stat(mode.release, 'overshoot'),
            snapBackDeg: stat(mode.release, 'snapBack'),
            residueDeg: stat(mode.release, 'residue'),
            biggestFrameMoveDeg: stat(mode.release, 'biggest'),
        };
    }
    return { summary, tables: { on: modes.on.table, off: modes.off.table },
        frameMs, tickDeg: nominal * DEG / 60 };
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1024,700'],
    defaultViewport: { width: 1024, height: 700, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-turn-${process.pid}-${Date.now()}`),
});
const errors = [];
let exitCode = 0;
try {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(installRecorder, HZ);
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=${SHIP}&system=${SYSTEM}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.__turn.frames.length > 50, { timeout: 180000, polling: 100 });
    if (process.env.SPEED2 === '1') {
        // Headless Chrome keeps no Caps Lock state: report it the way the
        // game reads it (as entry_control_lag.mjs does).
        await page.evaluate(() => {
            for (const Event of [KeyboardEvent, MouseEvent]) {
                const original = Event.prototype.getModifierState;
                Event.prototype.getModifierState = function (key) {
                    return key === 'CapsLock' || original.call(this, key);
                };
            }
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft' }));
        });
        await page.waitForFunction(() => window.novaSim?.pacing?.speed === 2, { timeout: 10000 });
    }
    await sleep(3000);
    const t0 = await page.evaluate(() => performance.now());
    await page.evaluate(async turns => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const key = (type, code) => document.dispatchEvent(new KeyboardEvent(type,
            { code, key: code, bubbles: true }));
        for (let i = 0; i < turns; i++) {
            // Two turns (one each way) per mode, alternating.
            window.novaSim.keyTurnPrediction = (i >> 1) % 2 === 0;
            await sleep(150);
            const code = i % 2 ? 'ArrowRight' : 'ArrowLeft';
            key('keydown', code);
            await sleep(250 + (i * 37) % 300);
            key('keyup', code);
            await sleep(450 + (i * 53) % 200);
        }
        window.novaSim.keyTurnPrediction = true;
    }, TURNS);
    await page.screenshot({ path: path.join(OUT, `turn_${SHIP.replace(':', '_')}_${HZ}hz${process.env.SPEED2 === '1' ? '_2x' : ''}.png`) });
    const rec = await page.evaluate(() => window.__turn);
    rec.t0 = t0;
    fs.writeFileSync(path.join(OUT, `turn_${SHIP.replace(':', '_')}_${HZ}hz${process.env.SPEED2 === '1' ? '_2x' : ''}.json`), JSON.stringify(rec));
    const result = analyze(rec);
    console.log(JSON.stringify({ ship: SHIP, hz: HZ, speed2: process.env.SPEED2 === '1',
        frameMs: +result.frameMs.toFixed(2), tickDeg: +result.tickDeg.toFixed(2),
        ...result.summary }));
    if (process.env.TABLES) {
        console.log(`--- with key prediction: ${result.tables.on}`);
        console.log(`--- without: ${result.tables.off}`);
    }
} finally {
    await browser.close();
}
if (errors.length) {
    console.error(`${errors.length} console errors:`);
    for (const e of errors.slice(0, 10)) console.error('  ' + e.slice(0, 300));
    exitCode = 1;
}
process.exit(exitCode);
