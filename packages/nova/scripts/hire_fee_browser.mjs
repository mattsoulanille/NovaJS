/**
 * Headless-browser check of the bar's hire fees and the shipyard's ship
 * prices at a stellar (reference "Hire fees and the tech-level markdown
 * (hirefee)"; spaceport/price_mod.ts's stellarShipPrice): a fresh pilot
 * lands on PLANET (default New Ireland, nova:139, in Tuatha nova:185), opens
 * the bar's Hire Escort dialog and clicks every tile, then the shipyard and
 * every tile there, printing each hull's caption with the quoted figure.
 * Screenshots of both dialogs go to OUT.
 *
 * Exits 0 when both dialogs listed hulls and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/hire_fee_browser.mjs
 *       [SYSTEM=nova:185] [PLANET=nova:139] [OUT=<dir for screenshots>]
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
const PLANET = process.env.PLANET ?? 'nova:139';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-hire-fee-${process.pid}`),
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

/** The centre of the first visible stage node with this name, or undefined. */
const find = name => page.evaluate(wanted => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === wanted && c.worldVisible) {
            found = c;
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name);

async function click(name) {
    const at = await find(name);
    if (!at) {
        throw new Error(`no visible ${name}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(1200);
}

/**
 * Every visible tile caption in the named dialog (its text and centre),
 * and the dialog's figures ending in " cr" top to bottom.
 */
const readDialog = dialog => page.evaluate(name => {
    let root;
    (function walk(c) {
        if (root) {
            return;
        }
        if (c.name === name && c.worldVisible) {
            root = c;
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    if (!root) {
        return undefined;
    }
    const tiles = [];
    const figures = [];
    (function walk(c) {
        if (!c.worldVisible) {
            return;
        }
        if (c.name === 'ItemTileCaption') {
            const b = c.getBounds();
            tiles.push({
                caption: c.children.map(t => t.text).join(' '),
                x: b.x + b.width / 2, y: b.y - 10,
            });
            return;
        }
        if (typeof c.text === 'string' && / cr$/.test(c.text)) {
            figures.push({ text: c.text, y: c.getBounds().y });
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(root);
    figures.sort((a, b) => a.y - b.y);
    return { tiles, figures: figures.map(f => f.text) };
}, dialog);

async function readEveryTile(dialog, label) {
    const first = await readDialog(dialog);
    if (!first) {
        throw new Error(`${dialog} is not open`);
    }
    const rows = [];
    for (const tile of first.tiles) {
        await page.mouse.click(tile.x, tile.y);
        await wait(250);
        const now = await readDialog(dialog);
        rows.push(`${tile.caption}: ${now.figures.join(' / ')}`);
    }
    await page.screenshot({ path: path.join(OUT, `hire_fee_${label}.png`) });
    console.log(`${label} (${rows.length} hulls):\n  ${rows.join('\n  ')}`);
    return rows.length;
}

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + '&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.novaAutopilot, { timeout: 90000 });
await wait(3000);
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
    PLANET);
await page.waitForFunction(
    () => document.body.classList.contains('nova-docked'), { timeout: 180000 });
await wait(4000);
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

await refuseOffers();
await page.screenshot({ path: path.join(OUT, 'hire_fee_port.png') });

await click('Button:Bar');
await refuseOffers();
await page.screenshot({ path: path.join(OUT, 'hire_fee_bar.png') });
await click('Button:Hire Escort');
const hired = await readEveryTile('HireEscortDialog', 'hire');
await click('Button:Done');
// Escape closes the bar (a second 'Button:Leave' would be ambiguous).
await page.keyboard.press('Escape');
await wait(1200);
await click('Button:Shipyard');
const yard = await readEveryTile('Shipyard', 'shipyard');

console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();
process.exit(hired > 0 && yard > 0 && errors.length === 0 ? 0 : 1);
