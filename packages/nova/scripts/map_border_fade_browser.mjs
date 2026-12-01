/**
 * The Show Borders fade at every star-map zoom, in a real browser
 * (borderfade, reference "Map borders: the fade by zoom (borderfade)").
 * Drives headless Chrome (muted, swiftshader) against YOUR OWN server,
 * started on a data folder whose Plug-ins hold the run-only reference rig
 * scripts/novaref/kits/br_fade.mjs (built with `novaref plugin-make`), so
 * the map shows the same scene groups the original was measured on:
 *
 *   mkdir -p data/Plug-ins && ln -sh "<Nova_Data>/Nova Files" "data/Nova Files"
 *   node scripts/novaref/novaref.mjs plugin-make scripts/novaref/kits/br_fade.mjs data/Plug-ins/br_fade
 *   PORT=<port> NOVA_DATA_PATH=data node dist/server.js
 *   PORT=<port> OUT=<dir> node scripts/map_border_fade_browser.mjs
 *
 * For each of the original's seven map scales and each scene group it
 * centres the group's first system (as the map's Find does) with borders
 * on, then off, and saves a crop the size of the original's map pane
 * (460 x 421, the group at (230, 211)) as `z<scale>-<on|off>-<name>.png`,
 * so the crops line up with the reference's window shots cropped at
 * (124, 53). Exit code 1 on a console error.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-border-fade-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PREFIX = process.env.PREFIX ?? 'br_fade';
const GROUPS = ['zqteal', 'zqlime', 'zqred', 'zqnearl', 'zqfarl', 'zqtrl',
    'zqtgl', 'zqtria'];
const SCALES = [2.37, 1.77, 1.333, 1, 0.75, 0.562, 0.421];
const LABEL = s => String(Math.round(s * 100)).padStart(3, '0');
// The original's map pane, and where Find puts a system in it.
const PANE = { w: 460, h: 421, cx: 230, cy: 211 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1920,1080'],
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-profile-${process.pid}`),
});
const errors = [];
const page = await browser.newPage();
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));

try {
    const BASE = `http://localhost:${PORT}`;
    await page.goto(`${BASE}/?reset=1&mute=1&enter=1&system=${PREFIX}:1710`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld, { timeout: 180000, polling: 100 });
    await sleep(3000);
    await page.evaluate(() => window.novaDiscovery.markAll(1));
    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => window.novaStarmap?.systemGraph,
        { timeout: 30000, polling: 100 });
    await sleep(1000);
    await page.mouse.move(5, 5);
    const ids = await page.evaluate((names) => {
        const graph = window.novaStarmap.systemGraph;
        const out = {};
        for (const [id, s] of graph.systems) {
            const name = s.name.split(';')[0];
            if (names.includes(name)) {
                out[name] = id;
            }
        }
        return out;
    }, GROUPS);
    console.log(JSON.stringify(ids));
    for (const scale of SCALES) {
        for (const on of [true, false]) {
            for (const name of GROUPS) {
                const at = await page.evaluate((id, zoom, shown) => {
                    const graph = window.novaStarmap.systemGraph;
                    graph.setBordersShown(shown);
                    graph.zoomTo(zoom);
                    graph.centerOn(id);
                    const [x, y] = graph.systems.get(id).position;
                    const p = graph.viewport.mapContainer.toGlobal(
                        { x: x * 2, y: y * 2 });
                    const k = window.app.view.clientWidth / window.app.screen.width;
                    return { x: p.x * k, y: p.y * k, zoom: graph.zoom };
                }, ids[name], scale / 2, on);
                await sleep(250);
                const file = path.join(OUT,
                    `z${LABEL(scale)}-${on ? 'on' : 'off'}-${name}.png`);
                await page.screenshot({
                    path: file, clip: {
                        x: Math.round(at.x) - PANE.cx,
                        y: Math.round(at.y) - PANE.cy,
                        width: PANE.w, height: PANE.h,
                    },
                });
            }
        }
        console.log(`scale ${scale}: ${GROUPS.length * 2} crops`);
    }
    // One whole-screen look at the default scale, borders on, through the
    // keys (Escape closes nothing here; the map stays open).
    await page.evaluate((id) => {
        const graph = window.novaStarmap.systemGraph;
        graph.setBordersShown(true);
        graph.zoomTo(1.77 / 2);
        graph.centerOn(id);
    }, ids.zqteal);
    await sleep(300);
    await page.screenshot({ path: path.join(OUT, 'full-178.png') });
} finally {
    console.log(errors.length ? `console errors:\n${errors.join('\n')}`
        : 'console errors: none');
    await browser.close();
}
process.exit(errors.length ? 1 : 0);
