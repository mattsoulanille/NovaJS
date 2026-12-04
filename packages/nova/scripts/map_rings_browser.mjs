/**
 * The star map at each of the original's seven zoom levels, around Sol, in
 * a real browser (maprings, reference "The star map at each zoom level
 * (maprings)"). Drives headless Chrome (muted, swiftshader) against YOUR
 * OWN server: the Shuttle at Sol (nova:130) with every system entered but
 * Tau Ceti (143), Wolf 359 (162), McMurdo (157) and Archenar (142), the
 * "Smooth map zoom" enhancement off (the original's levels). The same
 * steps as the seal run: shift-click Tau Ceti, Merrynne (the route), a
 * plain click on Spica (the brackets), a shot at 177.7 %, then 237 %,
 * 133.3 % ... 42.1 %; Clear Route, Tab (the single jump to Wolf 359) and
 * shots at 42.1, 100, 237 and 177.7 %.
 *
 * Each shot is the map pane cropped to the original's pane frame
 * (map_<label>.png, Sol's centre at the same pixel as on seal) next to
 * the full page. It also times the map: the graph build when the map
 * opens, a zoom step, and a frame of the open map (`timing.json`).
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> OUT=<dir> node scripts/map_rings_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-map-rings-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SOL = 'nova:130';
const SHIP = 'nova:128';
const UNEXPLORED = ['nova:143', 'nova:162', 'nova:157', 'nova:142'];
const TAU_CETI = 'nova:143', MERRYNNE = 'nova:179', SPICA = 'nova:144';
const [WIDTH, HEIGHT] = [832, 604];
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        `--window-size=${WIDTH},${HEIGHT}`],
    defaultViewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-profile-${process.pid}`),
});
const errors = [];
const failures = [];
const page = await browser.newPage();
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));

function expect(what, ok) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld, { timeout: 180000, polling: 100 });
    await sleep(3000);
}

async function press(code) {
    await page.keyboard.down(code);
    await sleep(100);
    await page.keyboard.up(code);
    await sleep(300);
}

/** The pane's top-left in page px, and the page's px per app px. */
function paneFrame() {
    return page.evaluate(() => {
        const g = window.novaStarmap.systemGraph;
        const b = g.container.getGlobalPosition();
        const scale = window.app.view.clientWidth / window.app.screen.width;
        return { x: b.x * scale, y: b.y * scale, scale };
    });
}

/**
 * A shot of the page and of the pane, cropped so Sol's centre lands where
 * the seal shots have it: window (354, 264), the pane's top-left at
 * (122, 52) there, so a 462 x 422 crop from 232 x 212 left / up of Sol
 * (floored, as the ring's pixel corner is: starmap_markers.ts).
 */
async function shot(label) {
    await sleep(500);
    await page.mouse.move(5, 5);
    const full = path.join(OUT, `page_${label}.png`);
    await page.screenshot({ path: full });
    const sol = await page.evaluate(id => {
        const g = window.novaStarmap.systemGraph;
        const s = window.novaStarmap.allSystems.find(x => x.id === id);
        const p = g.viewport.mapContainer.toGlobal(
            { x: s.position[0] * 2, y: s.position[1] * 2 });
        const scale = window.app.view.clientWidth / window.app.screen.width;
        const m = g.viewport.mapContainer;
        return { x: p.x * scale, y: p.y * scale,
            origin: [m.position.x, m.position.y, m.scale.x] };
    }, SOL);
    const clip = { x: Math.floor(sol.x) - 232, y: Math.floor(sol.y) - 212,
        width: 462, height: 422 };
    const file = path.join(OUT, `map_${label}.png`);
    await page.screenshot({ path: file, clip });
    console.log(`shot ${file} (Sol at ${sol.x.toFixed(2)}, ${sol.y.toFixed(2)}; `
        + `map origin and zoom ${sol.origin.map(v => v.toFixed(4))})`);
}

/** Sets the zoom to the original's level `pxPerUnit` and waits a frame. */
async function zoomTo(pxPerUnit) {
    const ms = await page.evaluate(async s => {
        const g = window.novaStarmap.systemGraph;
        const t0 = performance.now();
        g.zoomTo(s / 2);
        window.app.renderer.render(window.app.stage);
        const gl = window.app.renderer.gl;
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE,
            new Uint8Array(4));
        const t1 = performance.now();
        await new Promise(r => requestAnimationFrame(r));
        return t1 - t0;
    }, pxPerUnit);
    await sleep(300);
    return ms;
}

/** The median time of `n` renders of the whole stage with the map open. */
function frameTime(n = 30) {
    return page.evaluate(async k => {
        const r = window.app.renderer;
        const gl = r.gl;
        const px = new Uint8Array(4);
        // readPixels waits for the GPU (swiftshader: the CPU) to finish.
        const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA,
            gl.UNSIGNED_BYTE, px);
        r.render(window.app.stage);
        sync();
        const times = [];
        for (let i = 0; i < k; i++) {
            const t0 = performance.now();
            r.render(window.app.stage);
            sync();
            times.push(performance.now() - t0);
        }
        // The median: other work on the machine shows as outliers.
        return times.sort((x, y) => x - y)[k >> 1];
    }, n);
}

/**
 * The smooth zoom's cost (the "Smooth map zoom" enhancement on): 40 wheel
 * steps of x 1.02 in and 40 out, each followed by a frame, and 80 drag
 * pans of 3 px: the median ms of a step plus its frame.
 */
function smoothTime() {
    return page.evaluate(async () => {
        window.novaSettings.enhancements = { enhSmoothMapZoom: true };
        const g = window.novaStarmap.systemGraph;
        const r = window.app.renderer;
        const gl = r.gl;
        const px = new Uint8Array(4);
        const frame = () => {
            r.render(window.app.stage);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        };
        const time = (step) => {
            frame();
            const times = [];
            for (let i = 0; i < 80; i++) {
                const t0 = performance.now();
                step(i);
                frame();
                times.push(performance.now() - t0);
            }
            return times.sort((x, y) => x - y)[40];
        };
        const zoomMs = time(i => g.zoomBy(i < 40 ? 1.02 : 1 / 1.02));
        const panMs = time(i => g.pan(i % 2 ? 3 : -3, 1));
        window.novaSettings.enhancements = { enhSmoothMapZoom: false };
        return { zoomMs, panMs };
    });
}

const BASE = `http://localhost:${PORT}`;
await boot(`${BASE}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=nova:136`);
// A new pilot starts at Fomalhaut (nova:136), far from the four, and the
// save moves it to Sol with its record written whole: a new pilot at Sol
// would already know Sol's neighbours, and the record never falls (the
// save's levels merge into the stored ones, the higher kept).
// A stacked copy (another sÿst at the same spot, e.g. one an NCB swaps in)
// counts for the system (discovery.ts systemStacks), so the copies of the
// four stay unexplored too, as in the original's pilot.
const { allIds, hidden } = await page.evaluate(async unexplored => {
    await window.novaStarmap.buildPromise;
    const systems = window.novaStarmap.allSystems;
    const spots = new Set(systems.filter(s => unexplored.includes(s.id))
        .map(s => s.position.join()));
    return {
        allIds: (await window.simulationGameData.ids).System,
        hidden: systems.filter(s => spots.has(s.position.join()))
            .map(s => s.id),
    };
}, UNEXPLORED);
await editPilotSave(page, BASE, save => {
    save.data.discovery = allIds.filter(id => !hidden.includes(id))
        .map(id => [id, 2]);
    save.data.system = SOL;
});
await boot(`${BASE}/?mute=1&enter=1`);
await page.evaluate(async () => {
    window.novaSettings.enhancements = { enhSmoothMapZoom: false };
    await window.novaStarmap.buildPromise;
});
const unknown = await page.evaluate(ids =>
    ids.filter(id => window.novaDiscovery.level(id) === 0), UNEXPLORED);
expect(`the four are unexplored (${unknown})`, unknown.length === 4);

const timing = { zoomStepMs: {}, frameMs: {} };
const openT0 = Date.now();
await press('KeyM');
await page.waitForFunction(() => window.novaStarmap?.container.visible
    && window.novaStarmap.systemGraph, { timeout: 30000, polling: 100 });
timing.openToVisibleMs = Date.now() - openT0;
await sleep(800);

await page.evaluate((a, b) => {
    const g = window.novaStarmap.systemGraph;
    g.clickSystem(a, true);
    g.clickSystem(b, true);
}, TAU_CETI, MERRYNNE);
await page.evaluate(c => window.novaStarmap.systemGraph.clickSystem(c, false),
    SPICA);
const route = await page.evaluate(() =>
    window.novaStarmap.systemGraph.getRouteState());
expect(`route Sol > Tau Ceti > Merrynne (${JSON.stringify(route)})`,
    route.pinned.includes(MERRYNNE));
await zoomTo(16 / 9);
await shot('z178_route_sel');
timing.frameMs.z178 = await frameTime();
for (const [label, s] of [['z237', 64 / 27], ['z133', 4 / 3], ['z100', 1],
    ['z075', 3 / 4], ['z056', 9 / 16], ['z042', 27 / 64]]) {
    timing.zoomStepMs[label] = await zoomTo(s);
    await shot(label);
    timing.frameMs[label] = await frameTime();
}
await page.evaluate(() => window.novaStarmap.systemGraph.clearRoute?.());
await page.evaluate(() => {
    const m = window.novaStarmap;
    if (m.buttons?.clear?.state === 'normal') {
        m.buttons.clear.container.emit('pointertap');
    }
});
await press('Tab');
for (const [label, s] of [['single_z042', 27 / 64], ['single_z100', 1],
    ['single_z237', 64 / 27], ['single_z178', 16 / 9]]) {
    await zoomTo(s);
    await shot(label);
}
timing.smooth = await smoothTime();

// The `h` minimap over the single jump (the map closed first).
await press('KeyM');
await sleep(800);
await press('KeyH');
await sleep(500);
await page.mouse.move(5, 5);
await page.screenshot({ path: path.join(OUT, 'page_minimap.png') });
await press('KeyM');
await page.waitForFunction(() => window.novaStarmap?.container.visible,
    { timeout: 30000, polling: 100 });
await sleep(800);
// The graph's build plus its first frame (geometry and textures go up to
// the GPU then), five times; last, as it leaves the map on empty bits.
timing.buildMs = await page.evaluate(() => {
    const m = window.novaStarmap;
    const out = [];
    for (let i = 0; i < 5; i++) {
        m.graphBitsKey = undefined;
        const t0 = performance.now();
        m.rebuildGraph(new Set());
        window.app.renderer.render(window.app.stage);
        const gl = window.app.renderer.gl;
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE,
            new Uint8Array(4));
        out.push(performance.now() - t0);
    }
    return out;
});
fs.writeFileSync(path.join(OUT, 'timing.json'), JSON.stringify(timing, null, 1));
console.log('timing', JSON.stringify(timing));

await browser.close();
if (errors.length) {
    console.log('console errors:\n' + errors.join('\n'));
}
expect(`no console errors (${errors.length})`, errors.length === 0);
process.exit(failures.length ? 1 : 0);
