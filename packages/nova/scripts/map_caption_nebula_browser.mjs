/**
 * The star map column's caption and the hypergate map's nebulae, in a real
 * browser (maplabel, reference "Star map caption and gate-map nebulae
 * (maplabel)"). Drives headless Chrome (muted, swiftshader) against YOUR
 * OWN server, at Tichel (nova:129) as the reference ran it: every system
 * entered but Kon (nova:152), a pilot holding ränk nova:147 (hypergate
 * access).
 *
 * The star map (`m`), a screenshot and the column's caption after each
 * step: open; plain clicks on the neighbour Kania, on Uroa (two jumps) and
 * on the unexplored Kon; shift-clicks Unin, Aria from "Selected"; the
 * neighbour Fomalhaut; Aria; `m` `m` (reopens on the next jump); Clear
 * Route; Kania then shift-click Unin; Tab; Find Uroa; Space; Vega; Find
 * Uroa; Tichel.
 * Then the hypergate map at HG-Tichel, beside Obatta Nebula: as it opens,
 * a zoom step out, Show Borders.
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/map_caption_nebula_browser.mjs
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
    ?? path.join(os.tmpdir(), `nova-map-caption-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TICHEL = 'nova:129';
const SHIP = 'nova:131';
const [WIDTH, HEIGHT] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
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

let shotIndex = 0;
async function shot(name) {
    await sleep(400);
    const file = path.join(OUT,
        `map_${String(shotIndex++).padStart(2, '0')}_${name}.png`);
    await page.screenshot({ path: file });
    console.log(`shot ${file}`);
}

async function press(code) {
    await page.keyboard.down(code);
    await sleep(100);
    await page.keyboard.up(code);
    await sleep(300);
}

/** The star map column's caption and the name under it. */
function column() {
    return page.evaluate(() => window.novaStarmap.propContainer.children
        .filter(c => typeof c.text === 'string').slice(0, 2)
        .map(c => c.text).join(' '));
}

/** A star map step: `act`, a screenshot, and the caption it should read. */
async function step(name, act, wanted) {
    await act();
    await page.mouse.move(5, 5);
    await shot(name);
    const got = await column();
    expect(`${name}: "${got}"`, got === wanted);
}

/** Acts as a click on the system (SystemGraph.clickSystem: the tap's
 * handler), shift held or not. */
function click(id, shift = false) {
    return page.evaluate((i, s) =>
        window.novaStarmap.systemGraph.clickSystem(i, s), id, shift);
}

/** Clicks a button of `menu` (a window global) where it is drawn. */
async function clickButton(menu, name) {
    const at = await page.evaluate((m, n) => {
        const b = window[m].buttons[n].container.getBounds();
        const scale = window.app.view.clientWidth / window.app.screen.width;
        return { x: (b.x + b.width / 2) * scale, y: (b.y + b.height / 2) * scale };
    }, menu, name);
    await page.mouse.click(at.x, at.y);
    await sleep(300);
}

async function find(name) {
    await press('KeyF');
    await page.keyboard.type(name, { delay: 20 });
    await press('Enter');
}

async function openMap() {
    await press('KeyM');
    await page.waitForFunction(() => window.novaStarmap?.container.visible
        && window.novaStarmap.systemGraph, { timeout: 30000, polling: 100 });
    await sleep(800);
}

const BASE = `http://localhost:${PORT}`;
await boot(`${BASE}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=${TICHEL}`);
await editPilotSave(page, BASE, save => {
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
});
await boot(`${BASE}/?mute=1&enter=1`);
// Every system entered but Kon (marks only ever raise a level).
await page.evaluate(async () => {
    await window.novaStarmap.buildPromise;
    window.novaDiscovery.mark(window.novaStarmap.allSystems
        .map(s => s.id).filter(id => id !== 'nova:152'), 1);
});

const KANIA = 'nova:128', UNIN = 'nova:327', ARIA = 'nova:310',
    UROA = 'nova:326', KON = 'nova:152', VEGA = 'nova:137',
    FOMALHAUT = 'nova:136';
await step('open', openMap, 'Current System: Tichel');
await step('kania', () => click(KANIA), 'Destination System: Kania');
await step('uroa_two_jumps', () => click(UROA), 'Selected System: Uroa');
await step('kon_unexplored', () => click(KON), 'Selected System: <Unknown>');
await step('shift_unin', () => click(UNIN, true), 'Selected System: Unin');
await step('shift_aria', () => click(ARIA, true), 'Selected System: Aria');
// Fomalhaut, not Kania again: NovaJS keeps the single jump through a click
// on a non-neighbour, and a second click on it un-picks it.
await step('fomalhaut_over_route', () => click(FOMALHAUT),
    'Destination System: Fomalhaut');
await step('aria_route_end', () => click(ARIA), 'Selected System: Aria');
await step('reopen', async () => {
    await press('KeyM');
    await sleep(800);
    await openMap();
}, 'Destination System: Unin');
await step('clear_route', () => clickButton('novaStarmap', 'clear'),
    'Selected System: Unin');
await step('kania_then_shift_unin', async () => {
    await click(KANIA);
    await click(UNIN, true);
}, 'Destination System: Unin');
const tabbed = await (async () => {
    await press('Tab');
    return column();
})();
await page.mouse.move(5, 5);
await shot('tab');
expect(`tab: "${tabbed}"`, tabbed.startsWith('Destination System: '));
await step('find_uroa_destination', () => find('Uroa'),
    'Destination System: Uroa');
await step('space', () => press('Space'), 'Destination System: Tichel');
await step('vega', () => click(VEGA), 'Selected System: Vega');
await step('find_uroa_selected', () => find('Uroa'), 'Selected System: Uroa');
await step('tichel', () => click('nova:129'), 'Current System: Tichel');
await clickButton('novaStarmap', 'clear');
await press('KeyM');
await sleep(800);

// The hypergate map at HG-Tichel, beside Obatta Nebula.
const gate = await page.evaluate(() => {
    for (const [uuid, entity] of window.displayWorld.entities) {
        for (const [c, v] of entity.components) {
            if (c.name === 'PlanetData' && v.gate?.kind === 'hypergate') {
                return { uuid, id: v.id };
            }
        }
    }
    return undefined;
});
console.log(`gate ${gate?.id}`);
await page.evaluate(u => window.novaAutopilot.navigateTo(u), gate.uuid);
const end = Date.now() + 180000;
let clicked = false;
while (!await page.evaluate(() => window.novaClientState().kind === 'gateMap'
    && !!window.novaGateMap?.graph)) {
    if (Date.now() > end) {
        throw new Error('never docked at the gate');
    }
    if (!clicked) {
        clicked = await page.evaluate(u => {
            const entity = window.displayWorld?.entities.get(u);
            for (const [c, v] of entity?.components ?? []) {
                if (c.name === 'AnimationGraphic') {
                    const b = v.container.getBounds();
                    const scale = window.app.view.clientWidth / window.app.screen.width;
                    const x = (b.x + b.width / 2) * scale;
                    const y = (b.y + b.height / 2) * scale;
                    if (x > 0 && y > 0 && x < window.innerWidth - 220
                        && y < window.innerHeight) {
                        return [x, y];
                    }
                }
            }
            return false;
        }, gate.uuid);
        if (clicked) {
            await page.mouse.click(clicked[0], clicked[1]);
        }
    }
    await sleep(250);
}
await sleep(1500);
await page.mouse.move(5, 5);
await shot('gatemap_open');
const nebulae = await page.evaluate(() => ({
    shown: window.novaGateMap.graph.nebulae?.shown,
    pictures: [...(window.novaGateMap.graph.nebulae?.pictures ?? [])],
}));
console.log(`gate map nebulae ${JSON.stringify(nebulae)}`);
expect('the gate map draws Obatta Nebula (nova:129)',
    nebulae.shown?.includes('nova:129'));
await clickButton('novaGateMap', 'zoomOut');
await page.mouse.move(5, 5);
await shot('gatemap_zoomout');
await clickButton('novaGateMap', 'borders');
await page.mouse.move(5, 5);
await shot('gatemap_borders');
await clickButton('novaGateMap', 'borders');
await clickButton('novaGateMap', 'zoomIn');
await clickButton('novaGateMap', 'done');
await sleep(2000);

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();
process.exit(errors.length || failures.length ? 1 : 0);
