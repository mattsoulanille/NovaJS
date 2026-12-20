/**
 * Headless-browser check that the Trade Center prices the six standard
 * commodities off the data's STR# 4004 (#311), for a server whose data
 * has a plug-in replacing that table.
 *
 * Start the server on a data root whose Plug-ins folder holds a file with
 * a STR# 4004 (NOVA_DATA_PATH=<root>), and pass the same six prices as
 * PRICES. A fresh pilot lands on LAND (default Earth, nova:128, in
 * SYSTEM nova:130) and opens the Trade Center; the script reads each
 * commodity row's price and screenshots the exchange into OUT.
 *
 * Exits 0 when every row the port trades shows floor(PRICES[i] x its
 * tier) (80% Low, 100% Med, 125% High) and the page logged no errors.
 * With PRICES left out it expects the stock table, which is the check
 * that an unmodified data set still trades as before.
 *
 *   PORT=<own server port> [PRICES=60,400,701,1000,250,500]
 *       node scripts/plugin_prices_browser.mjs [OUT=<dir for screenshots>]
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
const OUT = process.argv[2] ?? process.env.OUT ?? os.tmpdir();
fs.mkdirSync(OUT, { recursive: true });
const TAG = process.env.TAG ?? (process.env.PRICES ? 'plugin' : 'stock');
const PRICES = (process.env.PRICES ?? '75,350,750,900,200,550')
    .split(',').map(Number);
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const LAND = process.env.LAND ?? 'nova:128';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = `http://localhost:${PORT}`;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nova-plugin-prices-')),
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
const shot = name => page.screenshot({
    path: path.join(OUT, `plugin_prices_${TAG}_${name}.png`) });

/** The centre of the first visible node named `name` (under `within`). */
const find = (name, within) => page.evaluate((wanted, root) => {
    const walk = (c, inside) => {
        if (!c.worldVisible && c !== window.app.stage) {
            return undefined;
        }
        const nowInside = inside || root === undefined || c.name === root;
        if (nowInside && c.name === wanted) {
            return c;
        }
        for (const k of c.children ?? []) {
            const found = walk(k, nowInside);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    const found = walk(window.app.stage, false);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name, within);

async function click(name, within, pause = 1200) {
    const at = await find(name, within);
    if (!at) {
        throw new Error(`no visible ${name}${within ? ` in ${within}` : ''}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

/** Every visible text under the named container, with where it is. */
const texts = root => page.evaluate(name => {
    const out = [];
    const walk = (c, inside) => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        const nowInside = inside || c.name === name;
        if (nowInside && typeof c.text === 'string' && c.text.length > 0) {
            const b = c.getBounds();
            out.push({ text: c.text, x: Math.round(b.x), y: Math.round(b.y) });
        }
        for (const k of c.children ?? []) {
            walk(k, nowInside);
        }
    };
    walk(window.app.stage, false);
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
}, root);

/** Refuses any offer (an arrival or a bar mission) sitting over the venue. */
async function refuseOffers() {
    for (let tries = 0; tries < 4; tries++) {
        let pressed = false;
        for (const button of ['Button:No', 'Button:OK', 'Button:Okay']) {
            if (await find(button)) {
                await click(button);
                pressed = true;
            }
        }
        if (!pressed) {
            return;
        }
    }
}

let ok = false;
try {
    await page.goto(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 120000 });
    await wait(4000);
    await page.evaluate(
        id => window.novaAutopilot.navigateTo(`planet ${id}`), LAND);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 180000 });
    await wait(4000);
    await refuseOffers();
    await click('Button:Trade Center');
    await refuseOffers();
    await shot('trade');

    // The port's own tiers, to say what each row should cost.
    const tiers = await page.evaluate(async id => {
        const planet = await (await fetch(`/gameData/Planet/${id}.json`)
            .catch(() => undefined))?.json().catch(() => undefined);
        return planet?.tradeTiers ?? null;
    }, LAND);
    const rows = await texts('TradeCenter');
    console.log('exchange', JSON.stringify(rows.map(r => r.text)));
    // A row's texts share a y: its name, its price, its tier word.
    const NAMES = ['Food', 'Industrial', 'Medical Supplies', 'Luxury Goods',
        'Metal', 'Equipment'];
    const factor = { Low: 0.8, Med: 1, Medium: 1, High: 1.25 };
    ok = true;
    let checked = 0;
    for (const [index, name] of NAMES.entries()) {
        const label = rows.find(r => r.text === name);
        if (!label) {
            continue;
        }
        const row = rows.filter(r => Math.abs(r.y - label.y) <= 4);
        const tier = row.map(r => r.text.replace(/[()]/g, ''))
            .find(t => t in factor)
            ?? { low: 'Low', med: 'Med', high: 'High' }[tiers?.[index]];
        const shown = row.map(r => r.text.replace(/[, ]|cr\.?$/g, ''))
            .filter(t => /^\d+$/.test(t)).map(Number);
        const expected = Math.floor(PRICES[index] * factor[tier]);
        const good = shown.includes(expected);
        console.log(`${good ? 'PASS' : 'FAIL'} ${name} (${tier}): `
            + `expected ${expected}, row shows ${JSON.stringify(row.map(r => r.text))}`);
        ok &&= good;
        checked++;
    }
    if (checked === 0) {
        console.log('FAIL no commodity rows found');
        ok = false;
    }
} finally {
    console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
        : 'no page errors');
    await browser.close();
}
if (!ok || errors.length) {
    console.log('FAILED');
    process.exit(1);
}
console.log('OK');
