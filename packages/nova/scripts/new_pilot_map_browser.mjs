/**
 * A brand-new pilot's star map, in a real browser (newmap, 2026-12-02;
 * reference "New pilot's explored systems (newmap)"). The original's New
 * Pilot writes the start system and every system it links to at
 * exploration 1, so a Moonrise pilot's map shows Moonrise and HJG-1034
 * labeled, with HJG-1034's neighbours as the dim rings. NovaJS used to
 * start the record empty (Moonrise and one grey ring).
 *
 * Drives headless Chrome (muted, swiftshader) against YOUR OWN server:
 * `?reset=1&system=<SYSTEM>&enter=1` (a fresh pilot at SYSTEM), reads the
 * discovery record, opens the map (a screenshot), and checks the record
 * holds SYSTEM and every link with no Visibility test, nothing outside
 * SYSTEM's links, and each link at level 1 (a hidden stacked twin, such
 * as Kerella's 1127 / 531, stays unknown: SYSTEM=nova:134 shows it).
 *
 * Exit code 1 on a console error or a failed expectation.
 *
 *   PORT=<server port> [SYSTEM=nova:184] [UNKNOWN=nova:1127,nova:531]
 *       [OUT=<dir>]
 *       node scripts/new_pilot_map_browser.mjs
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
const SYSTEM = process.env.SYSTEM ?? 'nova:184';
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-new-pilot-map-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-profile-${process.pid}`),
});
const failures = [];
const errors = [];
function expect(what, ok) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));

    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
        + '&enter=1', { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(id => window.novaClientState?.().kind === 'inSpace'
        && window.novaClientState().system.systemId === id
        && window.novaDiscovery,
    { timeout: 180000, polling: 50 }, SYSTEM);
    await wait(3000);

    const { levels, links, names } = await page.evaluate(async start => {
        const data = window.simulationGameData;
        const ids = (await data.ids).System;
        // The record as written (window.novaDiscovery.level reads through
        // stacked copies, which the original's file gets only at a
        // landing: discovery.ts systemStacks).
        const levels = {};
        const names = {};
        for (const [id, level] of window.novaDiscovery.entries()) {
            if (level > 0) {
                levels[id] = level;
                names[id] = (await data.data.System.get(id)).name;
            }
        }
        const links = [];
        for (const id of (await data.data.System.get(start)).links) {
            if (ids.includes(id)) {
                links.push([id, (await data.data.System.get(id)).visibility ?? '']);
            }
        }
        return { levels, links, names };
    }, SYSTEM);
    console.log('known:', Object.entries(levels)
        .map(([id, l]) => `${id} ${names[id]} (${l})`).join(', '));

    // Links with no Visibility test must be known; a link with one may or
    // may not be (it is known only when visible for the new pilot).
    const plain = links.filter(([, v]) => !v.trim()).map(([id]) => id);
    const allowed = new Set([SYSTEM, ...links.map(([id]) => id)]);
    expect(`the record holds ${SYSTEM} and its ${plain.length} always-visible`
        + ` link(s) [${plain.join(' ')}], and nothing beyond its links`,
    [SYSTEM, ...plain].every(id => levels[id] >= 1)
        && Object.keys(levels).every(id => allowed.has(id)));
    for (const id of (process.env.UNKNOWN ?? '').split(',').filter(Boolean)) {
        expect(`${id} stays unknown`, levels[id] === undefined);
    }
    expect('every known link is at level 1 (entered, not landed)',
        links.every(([id]) => levels[id] === undefined || levels[id] === 1));

    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(1500);
    const file = path.join(OUT, `new_pilot_map_${SYSTEM.replace(':', '_')}.png`);
    await page.screenshot({ path: file });
    console.log(`screenshot ${file}`);
    await page.keyboard.press('Escape');
    await wait(500);
} finally {
    await browser.close();
}
for (const e of errors) {
    console.log(`console error: ${e}`);
}
expect('no console errors', errors.length === 0);
process.exit(failures.length ? 1 : 0);
