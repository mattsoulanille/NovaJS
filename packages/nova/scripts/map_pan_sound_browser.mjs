/**
 * The star map's route-click rules, Clear Route's greying, the maps' kept
 * pan and their Space / Find sounds, in a real browser (mappan, reference
 * "Star map pan, Space and Find sounds (mappan)"). Drives headless Chrome
 * (muted, swiftshader) against YOUR OWN server, at Tichel (nova:129) with
 * every system entered but Kon (nova:152) and Wittor (nova:324), and ränk
 * nova:147 (hypergate access).
 *
 * The star map (`m`): Clear Route grey; a plain click on the neighbour
 * Kania (the jump, Clear Route still grey), Kania again (kept), Uroa (two
 * jumps: the jump dropped), Kania; a shift-click route (Clear Route live).
 * The arrows pan; `m` `m` reopens where it was left; Space re-centres
 * (snd 154, and again already centred); Find Zzzq (153), Wittor
 * (unexplored: 153), Kon (K'onl, as the original: 154), Uroa (154). The map is left on Uroa, then the hypergate map at
 * HG-Tichel opens there too; its Space (154) re-centres; the arrows pan;
 * Done to a gate destination; the star map there opens centred on the new
 * system. Sounds are read off the maps' `sound` streams.
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/map_pan_sound_browser.mjs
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
    ?? path.join(os.tmpdir(), `nova-map-pan-${process.pid}`);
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
    await page.mouse.move(5, 5);
    const file = path.join(OUT,
        `pan_${String(shotIndex++).padStart(2, '0')}_${name}.png`);
    await page.screenshot({ path: file });
    console.log(`shot ${file}`);
}

async function press(code) {
    await page.keyboard.down(code);
    await sleep(100);
    await page.keyboard.up(code);
    await sleep(300);
}

/** The star map's state: the column, the route, Clear Route, the view. */
function star() {
    return page.evaluate(() => {
        const m = window.novaStarmap;
        const g = m.systemGraph;
        return {
            column: m.propContainer.children
                .filter(c => typeof c.text === 'string').slice(0, 2)
                .map(c => c.text).join(' '),
            route: g.getRouteState(),
            clear: m.buttons.clear.state,
            centre: g.viewCentre.map(Math.round),
            current: g.currentSystemId,
            sounds: window.__mapSounds.splice(0),
        };
    });
}

/** Where `id` is drawn (laid-out map units, BASE_SCALE 2). */
function drawnAt(id) {
    return page.evaluate(i => {
        const s = window.novaStarmap.allSystems.find(x => x.id === i);
        return s.position.map(c => Math.round(c * 2));
    }, id);
}

const same = (a, b) => Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

function click(id, shift = false) {
    return page.evaluate((i, s) =>
        window.novaStarmap.systemGraph.clickSystem(i, s), id, shift);
}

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
    await sleep(200);
}

async function openMap() {
    await press('KeyM');
    await page.waitForFunction(() => window.novaStarmap?.container.visible
        && window.novaStarmap.systemGraph, { timeout: 30000, polling: 100 });
    await sleep(800);
    await page.evaluate(() => {
        window.__mapSounds ??= [];
        if (window.__mapSoundsFrom !== window.novaStarmap) {
            window.__mapSoundsFrom = window.novaStarmap;
            window.novaStarmap.sound.subscribe(id => window.__mapSounds.push(id));
        }
    });
}

async function closeMap() {
    await press('KeyM');
    await sleep(800);
}

const BASE = `http://localhost:${PORT}`;
await boot(`${BASE}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=${TICHEL}`);
await editPilotSave(page, BASE, save => {
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
});
await boot(`${BASE}/?mute=1&enter=1`);
await page.evaluate(async () => {
    await window.novaStarmap.buildPromise;
    window.novaDiscovery.mark(window.novaStarmap.allSystems
        .map(s => s.id).filter(id => id !== 'nova:152' && id !== 'nova:324'),
        1);
});

const KANIA = 'nova:128', UNIN = 'nova:327', UROA = 'nova:326';

// --- Route clicks and Clear Route.
await openMap();
let s = await star();
expect(`opens: Clear Route grey (${s.clear})`, s.clear === 'grey');
await click(KANIA);
s = await star();
expect(`Kania: the jump, Clear Route grey (${s.route.single}, ${s.clear})`,
    s.route.single === KANIA && s.clear === 'grey'
    && s.column === 'Destination System: Kania');
await shot('kania_single_grey_clear');
await click(KANIA);
s = await star();
expect(`Kania again: still picked (${s.route.single})`,
    s.route.single === KANIA && s.column === 'Destination System: Kania');
await click(UROA);
s = await star();
expect(`Uroa: the jump dropped (${s.route.single}, "${s.column}")`,
    s.route.single === undefined && s.column === 'Selected System: Uroa');
await shot('uroa_drops_jump');
await click(KANIA);
s = await star();
expect(`Kania after Uroa: "Destination" (${s.column})`,
    s.column === 'Destination System: Kania' && s.route.single === KANIA);
await click(UNIN, true);
s = await star();
expect(`shift-click Unin: Clear Route live (${s.clear})`, s.clear === 'normal');
await shot('route_clear_live');
await clickButton('novaStarmap', 'clear');
s = await star();
expect(`Clear Route: nothing plotted, grey (${JSON.stringify(s.route)})`,
    s.route.single === undefined && s.route.pinned.length === 0
    && s.clear === 'grey');

// --- The kept pan, Space and Find.
const tichelAt = await drawnAt(TICHEL);
s = await star();
expect(`centred on Tichel (${s.centre} vs ${tichelAt})`,
    same(s.centre, tichelAt));
await press('ArrowRight');
await press('ArrowRight');
await press('ArrowDown');
const panned = (await star()).centre;
expect(`the arrows pan (${panned})`, !same(panned, tichelAt));
await shot('panned');
await closeMap();
await openMap();
s = await star();
expect(`reopens where it was left (${s.centre} vs ${panned})`,
    same(s.centre, panned));
await shot('reopened_panned');
await press('Space');
s = await star();
expect(`Space: centred, snd 154 (${s.centre}; ${s.sounds})`,
    same(s.centre, tichelAt) && s.sounds.join() === 'nova:154');
await press('Space');
s = await star();
expect(`Space already centred: snd 154 again (${s.sounds})`,
    s.sounds.join() === 'nova:154');
await find('Zzzq');
s = await star();
expect(`Find Zzzq: snd 153 (${s.sounds})`, s.sounds.join() === 'nova:153');
await find('Wittor');
s = await star();
expect(`Find Wittor (unexplored): snd 153 (${s.sounds})`,
    s.sounds.join() === 'nova:153');
// The original's Find of "Kon" (unexplored) found K'onl: a prefix
// match, punctuation ignored.
await find('Kon');
s = await star();
expect(`Find Kon: K'onl, snd 154 (${s.column}; ${s.sounds})`,
    s.column.endsWith("K'onl") && s.sounds.join() === 'nova:154');
await find('Uroa');
s = await star();
const uroaAt = await drawnAt(UROA);
expect(`Find Uroa: centred on it, snd 154 (${s.centre}; ${s.sounds})`,
    same(s.centre, uroaAt) && s.sounds.join() === 'nova:154');
await shot('find_uroa');
await closeMap();

// --- The hypergate map opens where the star map was left.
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
await page.evaluate(() => {
    window.__gateSounds = [];
    window.novaGateMap.sound.subscribe(id => window.__gateSounds.push(id));
});
const gateState = () => page.evaluate(() => ({
    centre: window.novaGateMap.graph.viewCentre.map(Math.round),
    sounds: window.__gateSounds.splice(0),
}));
let g = await gateState();
await shot('gatemap_open_on_uroa');
expect(`the gate map opens where the star map was left (${g.centre} vs ${uroaAt})`,
    same(g.centre, uroaAt));
await press('Space');
g = await gateState();
expect(`gate map Space: centred, snd 154 (${g.centre}; ${g.sounds})`,
    same(g.centre, tichelAt) && g.sounds.join() === 'nova:154');
await find('Zzzq');
g = await gateState();
expect(`gate map Find Zzzq: snd 153 (${g.sounds})`, g.sounds.join() === 'nova:153');
await press('ArrowLeft');
await press('ArrowLeft');
const dest = await page.evaluate(() =>
    [...window.novaGateMap.selectableSpobs.keys()][0]);
await page.evaluate(d => window.novaGateMap.pickSystem(d), dest);
await clickButton('novaGateMap', 'done');
const arrive = Date.now() + 60000;
while (!await page.evaluate(() => window.novaClientState().kind === 'inSpace'
    && !!window.displayWorld)) {
    if (Date.now() > arrive) {
        throw new Error('no arrival after Done');
    }
    await sleep(250);
}
await sleep(2500);
const arrived = await page.evaluate(() => window.novaClientState().system?.systemId);
expect(`transited to ${dest} (${arrived})`, arrived === dest);

// --- After the transit: the star map opens on the new system.
await openMap();
s = await star();
const destAt = await drawnAt(dest);
expect(`after the transit: centred on ${dest} (${s.centre} vs ${destAt})`,
    same(s.centre, destAt) && s.current === dest);
await shot('after_transit');
await closeMap();

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();
process.exit(errors.length || failures.length ? 1 : 0);
