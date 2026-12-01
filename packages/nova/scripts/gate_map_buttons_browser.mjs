/**
 * The hypergate map's button row, in a real browser (gatemapui, reference
 * "Gate map buttons (gatemapui)"). Drives headless Chrome (muted,
 * swiftshader) against YOUR OWN server: a pilot holding ränk nova:147
 * (hypergate access), every system entered, flies onto HG-Alphara
 * (nova:131) and, on the gate map, presses the row's buttons and keys with
 * real clicks and key presses, a screenshot after each:
 *
 *   open          the map as it opens (the star map's dialog and row)
 *   borders       Show Borders (the label reads Hide Borders)
 *   zoomout       the - disc twice
 *   find_dialog   `f`
 *   find_dest     Find of the first offered destination: picked
 *   find_other    Find of a hyperspace neighbour the gate does not
 *                 offer: "Selected System:", the pick kept
 *   space         Space: the current system again
 *   done          Done: the transit (to the pick)
 *   starmap       `m` in the new system: the star map at the gate map's
 *                 zoom, borders on
 *
 * and prints what the column, the buttons and the graph read at each. Exit
 * code 1 on a console error or a failed expectation. Builds that predate
 * the row (no `buttons.find`) stop after `open`.
 *
 *   PORT=<server port> OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/gate_map_buttons_browser.mjs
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
    ?? path.join(os.tmpdir(), `nova-gate-map-buttons-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SYSTEM = 'nova:131';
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
        `gatemap_${String(shotIndex++).padStart(2, '0')}_${name}.png`);
    await page.screenshot({ path: file });
    console.log(`shot ${file}`);
}

/** What the gate map reads now. */
function state() {
    return page.evaluate(() => {
        const map = window.novaGateMap;
        const buttons = map?.buttons ?? {};
        return {
            kind: window.novaClientState?.().kind,
            column: map?.propertiesText,
            date: map?.dateText?.text,
            picked: map?.graph?.selectedSystem,
            focused: map?.graph?.focusedSystem,
            zoom: map?.graph?.zoom,
            borders: map?.graph?.bordersShown,
            buttons: Object.fromEntries(Object.entries(buttons).map(
                ([k, b]) => [k, { state: b.state, label: b.label }])),
        };
    });
}

/** Clicks a gate-map button where it is drawn. */
async function clickButton(name) {
    const at = await page.evaluate(n => {
        const b = window.novaGateMap.buttons[n].container.getBounds();
        const scale = window.app.view.clientWidth / window.app.screen.width;
        return { x: (b.x + b.width / 2) * scale, y: (b.y + b.height / 2) * scale };
    }, name);
    await page.mouse.click(at.x, at.y);
    await sleep(300);
}

async function press(code) {
    await page.keyboard.down(code);
    await sleep(100);
    await page.keyboard.up(code);
    await sleep(300);
}

/** The uuid of the hypergate in the display world. */
function findGate() {
    return page.evaluate(() => {
        for (const [uuid, entity] of window.displayWorld.entities) {
            for (const [c, v] of entity.components) {
                if (c.name === 'PlanetData' && v.gate?.kind === 'hypergate') {
                    return { uuid, id: v.id };
                }
            }
        }
        return undefined;
    });
}

async function clickStellar(uuid) {
    const at = await page.evaluate(u => {
        const entity = window.displayWorld?.entities.get(u);
        for (const [c, v] of entity?.components ?? []) {
            if (c.name === 'AnimationGraphic') {
                const b = v.container.getBounds();
                const scale = window.app.view.clientWidth / window.app.screen.width;
                const x = (b.x + b.width / 2) * scale;
                const y = (b.y + b.height / 2) * scale;
                return x > 0 && y > 0 && x < window.innerWidth - 220
                    && y < window.innerHeight ? { x, y } : undefined;
            }
        }
        return undefined;
    }, uuid);
    if (!at) {
        return false;
    }
    await page.mouse.click(at.x, at.y);
    return true;
}

const BASE = `http://localhost:${PORT}`;
await boot(`${BASE}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=${SYSTEM}`);
await editPilotSave(page, BASE, save => {
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
});
await boot(`${BASE}/?mute=1&enter=1`);
// Every system entered, so Find answers to every name.
await page.evaluate(() => window.novaDiscovery.markAll(1));
const gate = await findGate();
console.log(`gate ${gate?.id}`);
await page.evaluate(u => window.novaAutopilot.navigateTo(u), gate.uuid);
let clicked = false;
const end = Date.now() + 180000;
while (!await page.evaluate(() => window.novaClientState().kind === 'gateMap'
    && !!window.novaGateMap?.graph)) {
    if (Date.now() > end) {
        throw new Error('never docked at the gate');
    }
    if (!clicked) {
        clicked = await clickStellar(gate.uuid);
    }
    await sleep(250);
}
await sleep(1500);
await page.mouse.move(5, 5);
await shot('open');
let s = await state();
console.log(JSON.stringify(s));
if (!s.buttons.find) {
    console.log('no button row on this build: stopping after `open`');
    await browser.close();
    process.exit(errors.length ? 1 : 0);
}
expect('six buttons', Object.keys(s.buttons).length === 6);
expect('Clear Route grey', s.buttons.clear.state === 'grey');
expect('date drawn', !!s.date);
expect('prompt shown', s.column.includes('- Please select a hypergate destination -'));

await clickButton('borders');
await page.mouse.move(5, 5);
await shot('borders');
s = await state();
expect('borders shown', s.borders === true);
expect('label Hide Borders', s.buttons.borders.label === 'Hide Borders');

const zoomBefore = s.zoom;
await clickButton('zoomOut');
await clickButton('zoomOut');
await page.mouse.move(5, 5);
await shot('zoomout');
s = await state();
expect(`zoomed out (${zoomBefore} -> ${s.zoom})`, s.zoom < zoomBefore);
const gateZoom = s.zoom;

// Names: the first offered destination, and a hyperspace neighbour of
// Alphara the gate does not offer.
const names = await page.evaluate(() => {
    const map = window.novaGateMap;
    const byId = map.systemById;
    const current = byId.get(window.novaClientState().system?.systemId
        ?? 'nova:131') ?? byId.get('nova:131');
    const offered = [...map.selectableSpobs.keys()];
    const other = current.links.find(id => !map.selectableSpobs.has(id));
    const name = id => byId.get(id)?.name.split(';')[0];
    return { dest: offered[0], destName: name(offered[0]), other,
        otherName: name(other) };
});
console.log(JSON.stringify(names));

await press('KeyF');
await shot('find_dialog');
await page.keyboard.type(names.destName, { delay: 20 });
await press('Enter');
await page.mouse.move(5, 5);
await shot('find_dest');
s = await state();
expect(`Find picked ${names.destName}`, s.picked === names.dest
    && s.column[0] === 'Hypergate Destination:');

await press('KeyF');
await page.keyboard.type(names.otherName, { delay: 20 });
await press('Enter');
await page.mouse.move(5, 5);
await shot('find_other');
s = await state();
expect(`Find showed ${names.otherName}, pick kept`, s.focused === names.other
    && s.picked === names.dest && s.column[0] === 'Selected System:');

await press('Space');
await shot('space');
s = await state();
expect('Space: current system, pick kept', s.picked === names.dest
    && s.column[0] === 'Current System:');

await clickButton('done');
const arrive = Date.now() + 60000;
while (!await page.evaluate(() => window.novaClientState().kind === 'inSpace'
    && !!window.displayWorld)) {
    if (Date.now() > arrive) {
        throw new Error('no arrival after Done');
    }
    await sleep(250);
}
await sleep(2500);
await shot('done');
const arrived = await page.evaluate(() => window.novaClientState().system?.systemId);
expect(`transited to the pick (${arrived})`, arrived === names.dest);

await press('KeyM');
await sleep(1500);
await page.mouse.move(5, 5);
await shot('starmap');
const star = await page.evaluate(() => {
    const m = window.novaStarmap;
    return { zoom: m?.systemGraph?.zoom, borders: m?.systemGraph?.bordersShown };
});
expect(`star map at the gate map's zoom (${star.zoom})`,
    Math.abs(star.zoom - gateZoom) < 1e-6);
expect('star map borders on', star.borders === true);
await press('KeyM');

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();
process.exit(errors.length || failures.length ? 1 : 0);
