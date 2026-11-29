/**
 * Headless-browser check of the fleet cargo order (reference "Fleet cargo
 * fill and drain order, cargofirst"; spaceport/fleet_cargo.ts): the
 * escorts' holds fill FIRST, so "Free cargo space in your ship" stays at
 * the whole hull until they are full; the player-info Cargo page speaks
 * for the fleet; a docked Jettison empties the fleet.
 *
 * A fresh pilot (credits raised through its save) lands on PLANET (default
 * New Ireland, nova:139, in Tuatha nova:185), hires bar pilots one at a
 * time until one carries cargo (the docked bar's Free grows), then in the
 * Trade Center buys the selected good click by click, reading the two
 * free-space lines after each; opens `p` > Cargo, jettisons, reads it
 * again; lifts off and lands once more (the hire is now a landed escort)
 * and buys again. Screenshots go to OUT.
 *
 * Exits 0 when the ship line held while the escort filled, the Cargo page
 * read "Current cargo in your fleet:" and then the empty-fleet line, and
 * the page logged no errors.
 *
 *   PORT=<own server port> node scripts/fleet_cargo_browser.mjs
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
    userDataDir: path.join(os.tmpdir(), `nova-fleet-cargo-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `fleet_cargo_${name}.png`) });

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

/** Every visible text under the named container, top to bottom. */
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
    return out.sort((a, b) => a.y - b.y || a.x - b.x).map(t => t.text);
}, root);

/** The status bar's Free figure. */
async function barFree() {
    const all = await page.evaluate(() => {
        const out = [];
        const walk = (c) => {
            if (c !== window.app.stage && !c.worldVisible) {
                return;
            }
            if (typeof c.text === 'string') {
                const b = c.getBounds();
                out.push({ text: c.text, x: Math.round(b.x), y: Math.round(b.y) });
            }
            for (const k of c.children ?? []) {
                walk(k);
            }
        };
        walk(window.app.stage);
        return out;
    });
    const label = all.find(t => t.text === 'Free:');
    if (!label) {
        return undefined;
    }
    const value = all.filter(t => Math.abs(t.y - label.y) <= 2 && t.x > label.x)
        .sort((a, b) => a.x - b.x)[0];
    return value ? Number(value.text.replace(/,/g, '')) : undefined;
}

/** The exchange's two free-space figures: [ship, fleet] (or [solo]). */
async function freeLines() {
    const lines = (await texts('TradeCenter'))
        .filter(t => t.startsWith('Free cargo space'));
    return lines.map(t => Number(t.match(/(\d+) tons/)?.[1]));
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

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

async function landAt(planet) {
    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        planet);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 180000 });
    await wait(4000);
    await refuseOffers();
}

// A fresh pilot with money for hires and goods.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.credits = 5_000_000;
    save.data.cargo = [];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await landAt(PLANET);
await shot('port');

// Hire pilots until one carries cargo (the docked bar's Free grows).
await click('Button:Bar');
await refuseOffers();
await click('Button:Hire Escort', 'Bar');
const free0 = await barFree();
let hiredCargo = false;
for (let attempt = 0; attempt < 6 && !hiredCargo; attempt++) {
    const tiles = await page.evaluate(() => {
        const out = [];
        const walk = (c, inside) => {
            if (c !== window.app.stage && !c.worldVisible) {
                return;
            }
            const nowInside = inside || c.name === 'HireEscortDialog';
            if (nowInside && c.name === 'ItemTileCaption') {
                const b = c.getBounds();
                out.push({ x: b.x + b.width / 2, y: b.y - 10,
                    caption: c.children.map(t => t.text).join(' ') });
            }
            for (const k of c.children ?? []) {
                walk(k, nowInside);
            }
        };
        walk(window.app.stage, false);
        return out;
    });
    const tile = tiles[attempt % Math.max(1, tiles.length)];
    if (!tile) {
        break;
    }
    const before = await barFree();
    await page.mouse.click(tile.x, tile.y);
    await wait(300);
    await click('Button:Hire Escort', 'HireEscortDialog', 1500);
    await refuseOffers();
    const after = await barFree();
    console.log(`hired ${tile.caption}: bar Free ${before} -> ${after}`);
    hiredCargo = after !== undefined && before !== undefined && after > before;
}
await shot('hired');
// A hire closes the dialog; Done only if it is still up.
if (await find('Button:Done', 'HireEscortDialog')) {
    await click('Button:Done', 'HireEscortDialog');
}
await page.keyboard.press('Escape');
await wait(1200);
console.log(`bar Free before hiring ${free0}`);

// The exchange: the ship line holds while the escort fills.
await click('Button:Trade Center');
await refuseOffers();
const start = await freeLines();
console.log('exchange opens', JSON.stringify(start),
    JSON.stringify((await texts('TradeCenter')).slice(0, 4)));
await shot('trade_0');
const readings = [start];
let held = start.length === 2;
const [shipFree0, fleetFree0] = start;
for (let i = 1; i <= 8 && held; i++) {
    await click('Button:Buy', 'TradeCenter', 500);
    const now = await freeLines();
    readings.push(now);
    const bought = fleetFree0 - now[1];
    // While the escorts have room (fleet free above the ship's own), the
    // ship line must not move.
    if (fleetFree0 - bought >= shipFree0 && now[0] !== shipFree0) {
        held = false;
    }
}
console.log('after each Buy [ship, fleet]:', JSON.stringify(readings));
await shot('trade_bought');
await click('Button:Done', 'TradeCenter');

// The player-info Cargo page, then a docked Jettison.
await page.keyboard.press('p');
await wait(1500);
await click('Button:Cargo', 'PlayerInfo');
const cargoPage = await texts('PlayerInfoFrame');
console.log('cargo page', JSON.stringify(cargoPage));
await shot('cargo_page');
let emptied = [];
if (await find('Button:Jettison Cargo', 'PlayerInfo')) {
    await click('Button:Jettison Cargo', 'PlayerInfo', 800);
    await page.keyboard.press('Enter');
    await wait(1500);
    await page.keyboard.press('p');
    await wait(1500);
    await click('Button:Cargo', 'PlayerInfo');
    emptied = await texts('PlayerInfoFrame');
    console.log('after jettison', JSON.stringify(emptied));
    await shot('cargo_page_jettisoned');
    await click('Button:Done', 'PlayerInfo');
}

// Lift off and land again: the hire is a landed escort now.
await click('Button:Leave');
await page.waitForFunction(
    () => !document.body.classList.contains('nova-docked'),
    { timeout: 60000 });
await wait(6000);
await landAt(PLANET);
await click('Button:Trade Center');
await refuseOffers();
const again = [await freeLines()];
await click('Button:Buy', 'TradeCenter', 500);
again.push(await freeLines());
console.log('second landing [ship, fleet]:', JSON.stringify(again));
await shot('trade_second_landing');

console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();
const ok = hiredCargo && held && readings.length > 2
    && cargoPage.some(t => t.startsWith('Current cargo in your fleet:'))
    && emptied.includes("You don't have any cargo aboard your fleet's ships")
    && again[1]?.[0] === again[0]?.[0] && errors.length === 0;
console.log(JSON.stringify({ ok, hiredCargo, held }));
process.exit(ok ? 0 : 1);
