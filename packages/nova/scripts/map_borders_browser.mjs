/**
 * Show Borders around Residio and Korell, in a real browser (borders,
 * 2026-11-30; reference "Map borders: who radiates (borders)"). Matthew's
 * comparison with ARPIA installed: the original draws one soft teal Arpia
 * blob around Residio and NOTHING around Korell (stock sÿst 414, gövt 136
 * Vell-os, minor; its only inhabited stellar is the hypergate HG-V0b),
 * where NovaJS drew a yellow Korell blob and rimmed the teal one in navy.
 *
 * Drives headless Chrome (muted, swiftshader) against YOUR OWN server
 * (which loads the Plug-ins, ARPIA among them) with a pilot export that
 * has entered Residio and Korell (PILOT, a NovaJS .plt such as
 * pilots_debug/Cade_Connelly_bay_escorts_lost.plt): the star map, Find
 * Residio, Show Borders, a screenshot, and the painted colours read off
 * the screenshot at Korell, at Residio and along Residio's fade.
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> PILOT=<.plt> OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/map_borders_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import puppeteer from 'puppeteer-core';
import { writePilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
const PILOT = process.env.PILOT;
if (!PORT || !PILOT) {
    throw new Error('Set PORT to your own server\'s port and PILOT to a .plt');
}
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-map-borders-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [WIDTH, HEIGHT] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
const KORELL = 'nova:414';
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

async function press(code) {
    await page.keyboard.down(code);
    await sleep(100);
    await page.keyboard.up(code);
    await sleep(300);
}

/** Clicks a button of the star map where it is drawn. */
async function clickButton(name) {
    const at = await page.evaluate(n => {
        const b = window.novaStarmap.buttons[n].container.getBounds();
        const scale = window.app.view.clientWidth / window.app.screen.width;
        return { x: (b.x + b.width / 2) * scale, y: (b.y + b.height / 2) * scale };
    }, name);
    await page.mouse.click(at.x, at.y);
    await sleep(300);
}

/** Where the map draws a system, in page pixels, and its map units per
 * page pixel. */
function systemOnScreen(name) {
    return page.evaluate(n => {
        const graph = window.novaStarmap.systemGraph;
        const target = graph.clickTargets.find(t => t.system.name === n
            || t.system.name.startsWith(`${n};`));
        if (!target) {
            return undefined;
        }
        const map = graph.viewport.mapContainer;
        const scale = window.app.view.clientWidth / window.app.screen.width;
        const at = map.toGlobal({ x: target.x, y: target.y });
        const next = map.toGlobal({ x: target.x + 100, y: target.y });
        // Laid-out units per map unit: SystemGraph scales sÿst positions
        // by BASE_SCALE before laying them out.
        const perUnit = target.x / target.system.position[0];
        return {
            id: target.system.id, x: at.x * scale, y: at.y * scale,
            pxPerUnit: (next.x - at.x) * scale / 100 * perUnit,
        };
    }, name);
}

const BASE = `http://localhost:${PORT}`;
await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
const pilot = JSON.parse(fs.readFileSync(PILOT, 'utf8'));
await writePilotSave(page, BASE, pilot.save);
await page.goto(`${BASE}/?mute=1&enter=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
    && window.displayWorld, { timeout: 180000, polling: 100 });
await sleep(3000);

await press('KeyM');
await page.waitForFunction(() => window.novaStarmap?.container.visible
    && window.novaStarmap.systemGraph, { timeout: 30000, polling: 100 });
await sleep(800);
await press('KeyF');
await page.keyboard.type('Residio', { delay: 20 });
await press('Enter');
await sleep(500);
const shown = await page.evaluate(() => window.novaStarmap.systemGraph.bordersShown);
if (!shown) {
    await clickButton('borders');
}
await page.mouse.move(5, 5);
await sleep(800);
const file = path.join(OUT, 'map_borders_residio.png');
await page.screenshot({ path: file });
console.log(`shot ${file}`);

const png = PNG.sync.read(fs.readFileSync(file));
const pixel = (x, y) => {
    const i = (Math.round(y) * png.width + Math.round(x)) * 4;
    return (png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2];
};
const hex = c => `#${c.toString(16).padStart(6, '0')}`;
const residio = await systemOnScreen('Residio');
const korell = await systemOnScreen('Korell');
console.log(`Residio ${JSON.stringify(residio)}`);
console.log(`Korell ${JSON.stringify(korell)}`);
expect('Residio and Korell are both on the map', !!residio && !!korell);
if (residio && korell) {
    const discovery = await page.evaluate(ids => ids.map(id =>
        window.novaDiscovery.level(id)), [residio.id, korell.id]);
    console.log(`discovery Residio ${discovery[0]}, Korell ${discovery[1]}`);
    expect('Korell has been entered (it could radiate)', discovery[1] >= 1);
    // 12 units out from Korell, beyond its dot and label: the yellow disc
    // NovaJS drew reached ~31 units (a minor gövt's half size).
    const u = residio.pxPerUnit;
    const nearKorell = [[-12, 0], [0, 12], [-9, -9], [9, 9]]
        .map(([dx, dy]) => pixel(korell.x + dx * u, korell.y + dy * u));
    console.log(`around Korell ${nearKorell.map(hex).join(' ')}`);
    expect('no territory around Korell (the original draws none)',
        nearKorell.every(c => c === 0));
    // Residio's flat disc and its fade, westward (left of the label).
    const profile = [];
    for (let d = 20; d <= 66; d += 2) {
        profile.push([d, pixel(residio.x - d * u, residio.y + 6 * u)]);
    }
    console.log(`Residio fade ${profile.map(([d, c]) => `${d}:${hex(c)}`).join(' ')}`);
    expect('Residio is ARPIA teal at full strength (#186363)',
        profile[0][1] === 0x186363);
    const navy = profile.filter(([, c]) => ((c >> 3) & 0x1f) - ((c >> 11) & 0x1f) > 0
        && c !== 0);
    expect(`the fade stays teal (green level = blue level; navy at ${navy.map(([d]) => d).join(',') || 'none'})`,
        navy.length <= 1);
}
expect(`no console errors (${errors.length})`, errors.length === 0);
for (const e of errors) {
    console.log(`console error: ${e}`);
}
await browser.close();
console.log(failures.length ? `FAILED ${failures.length}` : 'PASS');
process.exit(failures.length ? 1 : 0);
