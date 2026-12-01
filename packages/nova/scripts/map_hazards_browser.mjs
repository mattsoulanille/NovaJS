/**
 * The star map's Navigation Hazards line in a real browser (navhaz,
 * reference "Navigation hazards line (navhaz)"). Drives headless Chrome
 * (muted, swiftshader) against YOUR OWN server, at Tichel (nova:129) with
 * every system entered, as the reference ran it: the star map (`m`), then a
 * Find of each stock system the original was read on, a screenshot and
 * the Navigation Hazards readout each time.
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/map_hazards_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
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
    ?? path.join(os.tmpdir(), `nova-map-hazards-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TICHEL = 'nova:129';
const SHIP = 'nova:131';
const [WIDTH, HEIGHT] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

// What the original's map reads for each (stock data; South Manchester,
// Uroa: navhaz run 1; the rest: the maplabel run's shots).
const READINGS = [
    ['South Manchester', 'Moderate asteroid field'],
    ['Uroa', 'Moderate asteroid field'],
    ['Kania', 'Sparse asteroid field'],
    ['Aria', 'Sparse asteroid field'],
    ['Unin', 'Moderate asteroid field'],
    ['Vega', 'Sparse asteroid field, light interference'],
    ['Alphara',
        'Moderate asteroid field, light interference, reduced visibility'],
];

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

const BASE = `http://localhost:${PORT}`;
await page.goto(`${BASE}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=${TICHEL}`,
    { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
    && window.displayWorld, { timeout: 180000, polling: 100 });
await sleep(3000);
await page.evaluate(async () => {
    await window.novaStarmap.buildPromise;
    window.novaDiscovery.mark(window.novaStarmap.allSystems.map(s => s.id), 1);
});

await press('KeyM');
await page.waitForFunction(() => window.novaStarmap?.container.visible
    && window.novaStarmap.systemGraph, { timeout: 30000, polling: 100 });
await sleep(800);

let index = 0;
for (const [name, wanted] of READINGS) {
    await press('KeyF');
    await page.keyboard.type(name, { delay: 20 });
    await press('Enter');
    await page.mouse.move(5, 5);
    await sleep(400);
    const file = path.join(OUT, `hazards_${String(index++).padStart(2, '0')}_`
        + `${name.replace(/\W+/g, '_').toLowerCase()}.png`);
    await page.screenshot({ path: file });
    console.log(`shot ${file}`);
    const got = await page.evaluate(() => ({
        column: window.novaStarmap.propContainer.children
            .filter(c => typeof c.text === 'string').slice(0, 2)
            .map(c => c.text).join(' '),
        hazards: window.novaStarmap.hazardsValue.text,
    }));
    expect(`${got.column}: Navigation Hazards "${got.hazards}"`,
        got.column.endsWith(name) && got.hazards === wanted);
}
await press('KeyM');
await sleep(800);

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();
process.exit(errors.length || failures.length ? 1 : 0);
