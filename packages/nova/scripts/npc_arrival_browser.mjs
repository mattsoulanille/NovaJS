// Ordinary NPC hyperspace arrivals in a real browser (#412; reference
// "Ordinary hyperspace arrivals (Forgejo #412, wave 55)": traffic comes out
// of hyperspace about 1,900 px from the system centre at about 1,000 px/s
// when first seen, and is down to its cruise within about 0.8 s, whatever
// the hull).
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server: a
// fresh pilot sits still in SYSTEM while a requestAnimationFrame sampler
// follows every ship of the display world. A ship first seen after the
// first seconds, more than 1,500 px from the centre and moving, is an
// arrival. Per arrival it prints the distance from the centre when first
// drawn and the mean speed over each quarter second after that (the
// original's radar refresh: about 1,040, 630, 235 px/s, then the cruise).
// Screenshots of the first COUNT arrivals (when first seen, and about half
// a second and a second and a half later; watch the radar) go to OUT.
// Exit code 1 when fewer than COUNT arrivals came within WAIT_S, one of
// them was not a braking arrival, or the console logged an error.
//
//   PORT=<server port> node scripts/npc_arrival_browser.mjs
//     [SYSTEM=nova:130] [COUNT=3] [WAIT_S=240] [OUT=<dir>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const COUNT = Number(process.env.COUNT ?? 3);
const WAIT_S = Number(process.env.WAIT_S ?? 240);
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-npc-arrival-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Page side: follows every ship but the player's, one sample a frame. */
function installSampler() {
    const rec = window.__arrivals = { started: undefined, tracks: {}, seen: {}, late: [], frames: 0 };
    const tick = () => {
        const world = window.displayWorld;
        const state = window.novaClientState?.();
        if (world && state?.kind === 'inSpace') {
            const now = performance.now();
            rec.started ??= now;
            rec.frames++;
            for (const [uuid, entity] of world.entities) {
                let ship = false, player = false, movement;
                for (const [c, v] of entity.components) {
                    if (c.name === 'Ship') ship = true;
                    else if (c.name === 'ShipControl') player = true;
                    else if (c.name === 'MovementState') movement = v;
                }
                if (!ship || player || !movement) continue;
                const { x, y } = movement.position;
                if (!rec.seen[uuid]) {
                    rec.seen[uuid] = true;
                    // Not the ships that were there at the entry.
                    if (now - rec.started > 3000) {
                        rec.late.push({ uuid, s: Math.round((now - rec.started) / 100) / 10,
                            fromCentre: Math.round(Math.hypot(x, y)) });
                    }
                    if (now - rec.started > 3000 && Math.hypot(x, y) > 1500) {
                        rec.tracks[uuid] = { name: entity.name, at: now, samples: [] };
                    }
                }
                const track = rec.tracks[uuid];
                if (track && now - track.at < 2600) {
                    track.samples.push([now - track.at, x, y]);
                }
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

/** The track's place at `ms` after it was first seen, interpolated. */
function at(samples, ms) {
    const next = samples.findIndex(sample => sample[0] >= ms);
    if (next <= 0) {
        return next === 0 ? samples[0] : samples.at(-1);
    }
    const [t0, x0, y0] = samples[next - 1];
    const [t1, x1, y1] = samples[next];
    const share = (ms - t0) / (t1 - t0);
    return [ms, x0 + (x1 - x0) * share, y0 + (y1 - y0) * share];
}

function summarize(uuid, track) {
    const { samples } = track;
    const first = samples[0];
    const speeds = [];
    for (let ms = 0; ms + 250 <= 2000; ms += 250) {
        const a = at(samples, ms), b = at(samples, ms + 250);
        speeds.push(Math.round(Math.hypot(b[1] - a[1], b[2] - a[2]) / 0.25));
    }
    const end = at(samples, 2000);
    const distance = Math.round(Math.hypot(first[1], first[2]));
    return {
        uuid, name: track.name,
        firstSeenFromCentre: distance,
        speedEachQuarterSecond: speeds,
        fromCentreAfter2s: Math.round(Math.hypot(end[1], end[2])),
        // First seen where the original's are, coming in fast, and down to
        // a cruise (under a third of the arrival speed) a second later.
        ok: distance >= 1500 && distance <= 2400 && speeds[0] > 700
            && speeds[4] < speeds[0] / 3,
    };
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-npc-arrival-${process.pid}-${Date.now()}`),
});
const errors = [];
const results = [];
try {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(installSampler);
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.()?.kind === 'inSpace',
        { timeout: 180000, polling: 20 });
    const shot = new Set();
    const deadline = Date.now() + WAIT_S * 1000;
    while (shot.size < COUNT && Date.now() < deadline) {
        const fresh = await page.evaluate(() => Object.keys(window.__arrivals.tracks));
        const uuid = fresh.find(id => !shot.has(id));
        if (!uuid) {
            await sleep(15);
            continue;
        }
        shot.add(uuid);
        const n = shot.size;
        const stamp = async label => {
            const ms = await page.evaluate(id =>
                Math.round(performance.now() - window.__arrivals.tracks[id].at), uuid);
            const file = path.join(OUT, `arrival${n}_${label}.png`);
            await page.screenshot({ path: file });
            return { file, takenMsAfterFirstSeen: ms };
        };
        const shots = [await stamp('a')];
        await sleep(350);
        shots.push(await stamp('b'));
        await sleep(900);
        shots.push(await stamp('c'));
        await sleep(1500);
        const track = await page.evaluate(id => window.__arrivals.tracks[id], uuid);
        results.push({ ...summarize(uuid, track), shots });
    }
    console.log(JSON.stringify(await page.evaluate(() => ({
        framesSampled: window.__arrivals.frames,
        shipsFirstSeenAfter3s: window.__arrivals.late,
    }))));
    await page.close();
} finally {
    await browser.close();
}
for (const r of results) console.log(JSON.stringify(r));
console.log(JSON.stringify({
    out: OUT, arrivals: results.length, wanted: COUNT,
    consoleErrors: errors.length, errors: errors.slice(0, 10),
}));
process.exit(results.length >= COUNT && results.every(r => r.ok)
    && errors.length === 0 ? 0 : 1);
