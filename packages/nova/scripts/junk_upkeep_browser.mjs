/**
 * Headless-browser check of jünk that multiplies in the hold (reference
 * "jünk that multiplies or perishes in the hold (Gwaark Bacteria), gwaark";
 * nova_plugin/ship/junk_upkeep.ts): a fresh pilot's save is rewritten to
 * carry JUNK (default ARPIA's Gwaark Bacteria, jünk arpia:151, Flags 0x0001)
 * and reloaded into flight; the status bar's Free: readout is read every
 * second for SECONDS while the ship idles. Tribbles grow a ton per step
 * (4.66 s, an extra after every fourth: ~3.73 s a ton), so Free must fall
 * by about SECONDS / 3.73. Then `p` > Cargo is read and screenshotted.
 *
 *   PORT=<own server port> node scripts/junk_upkeep_browser.mjs
 *       [SYSTEM=nova:128] [SHIP=nova:128] [JUNK=arpia:151] [TONS=20]
 *       [SECONDS=40] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exit 0 when Free fell by the expected tons (±1) and the page logged no
 * errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const SHIP = process.env.SHIP ?? 'nova:128';
const JUNK = process.env.JUNK ?? 'arpia:151';
const TONS = Number(process.env.TONS ?? '20');
const SECONDS = Number(process.env.SECONDS ?? '40');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-junk-upkeep-${process.pid}`),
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
    path: path.join(OUT, `junk_upkeep_${name}.png`) });
async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

/** Every visible PIXI text, with its position. */
const texts = () => page.evaluate(() => {
    const out = [];
    const walk = (node, visible) => {
        const shown = visible && node.visible !== false;
        if (typeof node.text === 'string' && shown) {
            const b = node.getBounds();
            out.push({ text: node.text, x: Math.round(b.x),
                y: Math.round(b.y) });
        }
        for (const child of node.children ?? []) {
            walk(child, shown);
        }
    };
    walk(window.app.stage, true);
    return out;
});

/** The status bar's Free: value. */
async function free() {
    const all = await texts();
    const label = all.find(t => t.text === 'Free:');
    if (!label) {
        return undefined;
    }
    const value = all.filter(t => Math.abs(t.y - label.y) <= 2
        && t.x > label.x && /^\d+$/.test(t.text))
        .sort((a, b) => a.x - b.x)[0];
    return value ? Number(value.text) : undefined;
}

await boot(`http://localhost:${PORT}/?reset=1&mute=1&ship=${SHIP}`
    + `&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate((junk, tons) => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.cargo = [[`junk:${junk}`, tons]];
    return JSON.stringify(save);
}, JUNK, TONS);
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));

const readings = [];
const start = Date.now();
while (Date.now() - start < SECONDS * 1000) {
    readings.push({ t: Math.round((Date.now() - start) / 100) / 10,
        free: await free() });
    await wait(1000);
}
console.log('readings', JSON.stringify(readings));
await shot('flight');

await page.keyboard.press('KeyP');
await wait(1500);
const cargoButton = (await texts()).find(t => t.text === 'Cargo');
if (cargoButton) {
    await page.mouse.click(cargoButton.x + 10, cargoButton.y + 6);
    await wait(1000);
}
const page_ = (await texts()).map(t => t.text)
    .filter(t => /cargo|ton/i.test(t));
console.log('cargo page', JSON.stringify(page_));
await shot('cargo_page');

const first = readings.find(r => r.free !== undefined);
const last = [...readings].reverse().find(r => r.free !== undefined);
const grown = first && last ? first.free - last.free : NaN;
const span = first && last ? last.t - first.t : 0;
const expected = span / 3.728;
const ok = Math.abs(grown - expected) <= 1.5 && errors.length === 0;
console.log(JSON.stringify({ ok, grown, span, expected: +expected.toFixed(1),
    errors }));
await browser.close();
process.exit(ok ? 0 : 1);
