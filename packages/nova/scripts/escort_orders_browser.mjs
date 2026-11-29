/**
 * Headless-browser check of the escort-order status lines (reference
 * "Escort order status lines, escortorders"; display/escort_order_message.ts):
 * a fresh pilot enters space, presses the order keys with no escorts, then
 * with hired escorts (closed panel, then panel rows), and prints the status
 * line after each press. Screenshots go to OUT.
 *
 * Exits 0 when every line matched and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_orders_browser.mjs
 *       [SYSTEM=nova:185] [ESCORTS=nova:137,nova:146] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const ESCORTS = (process.env.ESCORTS ?? 'nova:137,nova:146').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-escort-orders-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const wait = ms => new Promise(r => setTimeout(r, ms));

/** The status line's text and whether it is showing. */
const statusLine = () => page.evaluate(() => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === 'StatusLine') {
            found = c;
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    return found ? { text: found.children[0]?.text ?? '',
        shown: found.worldVisible && found.alpha > 0 } : undefined;
});

let failures = 0;
async function press(keys, expected, label) {
    for (const key of keys) {
        await page.keyboard.press(key);
        await wait(150);
    }
    await wait(500);
    const line = await statusLine();
    const ok = expected === '' ? !line?.shown
        : line?.shown && line.text === expected;
    if (!ok) {
        failures++;
    }
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${keys.join(' ')}: ${JSON.stringify(line?.text)}`
        + (ok ? '' : ` (expected ${JSON.stringify(expected)}, shown ${line?.shown})`));
    if (label) {
        await page.screenshot({ path: path.join(OUT, `escort_orders_${label}.png`) });
    }
}

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + '&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.novaEscortPanel && window.novaSpawnEscorts, { timeout: 90000 });
await wait(4000);

const LEAD = 'New escort orders assigned:  ';
// No escorts: `e` says so; an order key adds nothing (the line stays as
// it was).
await press(['e'], 'You don\'t have any escorts.', 'none_e');
await press(['f'], 'You don\'t have any escorts.', 'none_f');

// A Medium and a Warship escort (the original rig's Esc Medium / Warship).
await page.evaluate(ids => window.novaSpawnEscorts(ids), ESCORTS);
await wait(5000);

await press(['f'], `${LEAD}All ships will attack.`, 'f');
await press(['d'], `${LEAD}All ships defending.`);
await press(['v'], `${LEAD}All ships holding position.`);
await press(['c'], `${LEAD}All ships returning to formation.`, 'c');
await press(['e', '3', 'f'], `${LEAD}Medium ships will attack.`, 'row3_f');
await press(['3', 'd'], `${LEAD}Medium ships defending.`, 'row3_d');
await press(['4', 'v'], `${LEAD}Warships holding position.`, 'row4_v');
// Grey rows (no Fighters, no Freighters) cannot be selected: the order
// still goes to the Warships.
await press(['2', 'd'], `${LEAD}Warships defending.`, 'row2_grey');
await press(['5', 'c'], `${LEAD}Warships returning to formation.`, 'row5_grey');
await press(['1', 'c'], `${LEAD}All ships returning to formation.`, 'row1_c');
const panelRows = await page.evaluate(() => window.novaEscortPanel.rows());
console.log('panel rows:', panelRows.map(r => `${r.label}|${r.order}|${r.enabled}`).join('; '));
// The line goes dark about 4.5 s later.
await wait(3200);
const late = await statusLine();
await wait(1500);
const later = await statusLine();
console.log(`hold: shown at ~3.9 s ${late?.shown}, at ~5.4 s ${later?.shown}`);
if (!late?.shown || later?.shown) {
    failures++;
}
// Nothing changes: no line.
await press(['c'], '', 'c_again');
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(failures === 0 && errors.length === 0 ? 0 : 1);
