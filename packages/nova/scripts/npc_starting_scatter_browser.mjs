// The ships already in a system when a player enters it, in a real browser
// (#412; reference "Ordinary hyperspace arrivals (Forgejo #412, wave 55)",
// finding 6: x and y each within about 800 px of the system centre, moving
// at their cruise, not jumping in).
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server: a
// fresh pilot enters each of SYSTEMS (a fresh room each, so the starting
// population is drawn on that entry). In the pilot's first frames in space
// it lists every other ship: where it is and how fast it moves over the
// first half second. A screenshot of the first second goes to OUT. Exit
// code 1 when a ship that is not disabled starts outside the square (plus
// 400 px for a flët's escort slots: a big flët is several rows deep) or at rest, when an entry found no
// ships at all, or on a console error.
//
//   PORT=<server port> node scripts/npc_starting_scatter_browser.mjs
//     [SYSTEMS=nova:130,nova:128,nova:200] [OUT=<dir>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEMS = (process.env.SYSTEMS ?? 'nova:130,nova:128,nova:200').split(',');
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-npc-scatter-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HALF_SIZE = 800;
const FLEET_SLACK = 400;
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Page side: every ship but the player's, from the first frame in space. */
function installSampler() {
    const rec = window.__scatter = { started: undefined, ships: {} };
    const tick = () => {
        const world = window.displayWorld;
        const state = window.novaClientState?.();
        if (world && state?.kind === 'inSpace') {
            const now = performance.now();
            rec.started ??= now;
            const age = now - rec.started;
            if (age < 1200) {
                for (const [uuid, entity] of world.entities) {
                    let ship = false, player = false, disabled = false, movement;
                    for (const [c, v] of entity.components) {
                        if (c.name === 'Ship') ship = true;
                        else if (c.name === 'ShipControl') player = true;
                        else if (c.name === 'DisabledComponent') disabled = true;
                        else if (c.name === 'MovementState') movement = v;
                    }
                    if (!ship || player || !movement) continue;
                    // Only the ships there from the start: the display may
                    // get them a little after it is in space on a busy
                    // machine, and a replacement takes 4 s or more.
                    if (!rec.ships[uuid] && age > 500) continue;
                    const track = rec.ships[uuid] ??= {
                        name: entity.name, disabled, samples: [],
                    };
                    track.samples.push([age, movement.position.x, movement.position.y]);
                }
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

function summarize(uuid, track) {
    const first = track.samples[0];
    const later = track.samples.findLast(sample => sample[0] <= first[0] + 500)
        ?? first;
    const seconds = (later[0] - first[0]) / 1000;
    const speed = seconds > 0
        ? Math.hypot(later[1] - first[1], later[2] - first[2]) / seconds : 0;
    const x = Math.round(first[1]), y = Math.round(first[2]);
    const inside = Math.abs(x) <= HALF_SIZE + FLEET_SLACK
        && Math.abs(y) <= HALF_SIZE + FLEET_SLACK;
    return {
        uuid, name: track.name, disabled: track.disabled, x, y,
        speed: Math.round(speed),
        ok: track.disabled || (inside && speed > 5),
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
    userDataDir: path.join(os.tmpdir(), `nova-npc-scatter-${process.pid}-${Date.now()}`),
});
const errors = [];
const results = [];
try {
    for (const system of SYSTEMS) {
        const page = await browser.newPage();
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', e => errors.push(String(e)));
        await page.evaluateOnNewDocument(installSampler);
        await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${encodeURIComponent(system)}`,
            { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForFunction(() => window.novaClientState?.()?.kind === 'inSpace',
            { timeout: 180000, polling: 20 });
        const file = path.join(OUT, `entry_${system.replace(/\W/g, '_')}.png`);
        await page.screenshot({ path: file });
        await sleep(1500);
        const tracks = await page.evaluate(() => window.__scatter.ships);
        const ships = Object.entries(tracks).map(([uuid, track]) => summarize(uuid, track));
        results.push({
            system, shot: file, ships,
            widestCoordinate: Math.max(0, ...ships.filter(s => !s.disabled)
                .map(s => Math.max(Math.abs(s.x), Math.abs(s.y)))),
            ok: ships.length > 0 && ships.every(s => s.ok),
        });
        await page.close();
    }
} finally {
    await browser.close();
}
for (const r of results) console.log(JSON.stringify(r));
console.log(JSON.stringify({ out: OUT, consoleErrors: errors.length, errors: errors.slice(0, 10) }));
process.exit(results.every(r => r.ok) && errors.length === 0 ? 0 : 1);
