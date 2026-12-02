/**
 * Headless-browser check of the option-click quantity dialog's 32000
 * limit in the outfitter (reference "Outfitter bulk-buy limit (qtycap)",
 * 2026-12-01): a zero-mass item with no Max on a pilot with two billion
 * credits prefills 32000 (NovaJS used to stop at 9999); 40000 typed is
 * refused and 32000 put back, selected; Return then buys 32000; and an
 * option-click Sell of those prefills 32000.
 *
 * Stock data sells no zero-mass item without a Max, so the page's own
 * copy of the IFF Decoder (nova:185: 0 t, Max 1) has its Max zeroed
 * (NovaJS reads Max <= 0 as unlimited) before the outfitter opens. That
 * touches only this page's cached resource, nothing saved.
 *
 * Writes qtycap_*.png and prints one JSON line per step; exits 0 when
 * each reading matches and the page logged no errors.
 *
 *   PORT=<own server port> OUT=<dir> node scripts/quantity_limit_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? os.tmpdir();
const BASE = `http://localhost:${PORT}`;
const SYSTEM = 'nova:130';
const EARTH = 'nova:128';
const ITEM = 'nova:185';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WIDTH = 1280;
const HEIGHT = 800;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox',
        `--window-size=${WIDTH},${HEIGHT}`, '--mute-audio'],
    defaultViewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-qtycap-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `qtycap_${name}.png`) });

const findAll = (name, within) => page.evaluate((wanted, root) => {
    const out = [];
    const walk = (c, inside) => {
        if (!c.worldVisible && c !== window.app.stage) {
            return;
        }
        const nowInside = inside || root === undefined || c.name === root;
        if (nowInside && c.name === wanted) {
            const b = c.getBounds();
            out.push({ x: b.x + b.width / 2, y: b.y + b.height / 2,
                text: (c.children ?? []).map(k => k.text ?? '').join(' ')
                    .trim() });
        }
        for (const k of c.children ?? []) {
            walk(k, nowInside);
        }
    };
    walk(window.app.stage, false);
    return out;
}, name, within);
const find = async (name, within) => (await findAll(name, within))[0];

async function click(name, within, pause = 1000, modifier) {
    const at = await find(name, within);
    if (!at) {
        throw new Error(`no visible ${name}${within ? ` in ${within}` : ''}`);
    }
    if (modifier) {
        await page.keyboard.down(modifier);
    }
    await page.mouse.click(at.x, at.y);
    if (modifier) {
        await page.keyboard.up(modifier);
    }
    await wait(pause);
}

/** Every visible text inside the container named `root`. */
const textsIn = root => page.evaluate(wanted => {
    const out = [];
    const walk = (c, inside) => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        const nowInside = inside || c.name === wanted;
        if (nowInside && typeof c.text === 'string' && c.text.length > 0) {
            out.push(c.text);
        }
        for (const k of c.children ?? []) {
            walk(k, nowInside);
        }
    };
    walk(window.app.stage, false);
    return out;
}, root);

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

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

/** Filters the outfitter to `query` and selects the tile `caption`. */
async function selectOutfit(query, caption) {
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyF');
    await page.keyboard.up('Control');
    await wait(200);
    for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Backspace');
    }
    await page.keyboard.type(query, { delay: 20 });
    await page.keyboard.press('Enter');
    await wait(500);
    const tiles = await findAll('ItemTileCaption', 'Outfitter');
    const tile = tiles.find(t => t.text.replace(/\s+/g, ' ') === caption);
    if (!tile) {
        throw new Error(`no ${caption} tile (saw ${JSON.stringify(
            tiles.map(t => t.text))})`);
    }
    await page.mouse.click(tile.x, tile.y - 15);
    await wait(500);
}

/** The digits in the open quantity dialog's field, or null. */
async function field() {
    const texts = await textsIn('QuantityDialog');
    return texts.length ? texts.find(t => /^\d+$/.test(t)) ?? '' : null;
}

/** The outfitter's texts (a tile's count is a bare number), joined. */
const owned = async () => (await textsIn('Outfitter')).join(',');

const results = [];
const check = (step, got, want) => {
    const ok = got === want;
    results.push(ok);
    console.log(JSON.stringify({ step, got, want, ok }));
};

await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await editPilotSave(page, BASE, save => {
    save.data.credits = 2_000_000_000;
});
await boot(`${BASE}/?mute=1&enter=1`);
const before = await page.evaluate(async id => {
    const outfit = await window.simulationGameData.data.Outfit.get(id);
    const was = { max: outfit.max, mass: outfit.physics?.freeMass,
        price: outfit.price, name: outfit.name };
    outfit.max = 0;
    return was;
}, ITEM);
console.log(JSON.stringify({ item: ITEM, before }));
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
    EARTH);
await page.waitForFunction(
    () => document.body.classList.contains('nova-docked'),
    { timeout: 180000 });
await wait(4000);
await refuseOffers();

await click('Button:Outfitter');
await refuseOffers();
await selectOutfit('IFF Decoder', 'IFF Decoder');

await click('Button:Buy', 'Outfitter', 800, 'Alt');
await shot('1_prefill');
check('option-click Buy prefill', await field(), '32000');

await page.keyboard.type('40000', { delay: 30 });
await wait(200);
check('typed', await field(), '40000');
await page.keyboard.press('Enter');
await wait(800);
await shot('2_over_entry');
check('40000 + Return: refused, 32000 put back', await field(), '32000');

await page.keyboard.press('Enter');
await wait(1500);
await shot('3_bought');
check('Return: dialog closed', await field(), null);
const countAfter = await owned();
console.log(JSON.stringify({ outfitterTexts: countAfter.slice(0, 300) }));
check('32000 owned', countAfter.split(',').includes('32000'), true);

await click('Button:Sell', 'Outfitter', 800, 'Alt');
await shot('4_sell_prefill');
check('option-click Sell prefill', await field(), '32000');
await click('Button:Cancel', 'QuantityDialog', 800);
await click('Button:Done', 'Outfitter');

console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();
const ok = errors.length === 0 && results.every(Boolean);
console.log(JSON.stringify({ ok, checks: results.length }));
process.exit(ok ? 0 : 1);
