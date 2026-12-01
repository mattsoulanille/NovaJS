/**
 * Headless-browser check of the Trade Center's "Other cargo:" line and the
 * player-info Cargo page for jünk the port does not trade (reference
 * "Other cargo: jünk the port doesn't trade (othercargo)").
 *
 * A fresh pilot's save is edited to fly a stock Argosy holding 3 t of
 * Equipment, 1 t of jünk 132 Stuffed Knup-Knups and 5 t of jünk 138
 * Ancient Vell-os Sculpture (MISSION=1 adds 4 t of mission cargo under a
 * stock mission's key) and lands on Earth (nova:128, Sol nova:130), which
 * trades no Equipment and buys only Duranium Alloy. It reads the exchange's
 * texts, then `p` > Cargo, and screenshots both into OUT.
 *
 * Exits 0 when the exchange shows EXPECT_OTHER (the original's line), the
 * Cargo page names both jünks by LCName, nothing prints a raw key, and
 * the page logged no errors.
 *
 *   PORT=<own server port> node scripts/other_cargo_browser.mjs
 *       [MISSION=1] [OUT=<dir for screenshots>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const MISSION = process.env.MISSION === '1';
const OUT = process.env.OUT ?? os.tmpdir();
const TAG = MISSION ? 'mission' : 'plain';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const EXPECT_OTHER = process.env.EXPECT_OTHER ?? (MISSION
    ? 'Other cargo: 10 tons of mission cargo and miscellaneous goods'
    : 'Other cargo: 6 tons of miscellaneous goods');

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-other-cargo-${process.pid}`),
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
    path: path.join(OUT, `other_cargo_${TAG}_${name}.png`) });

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

// A fresh pilot in Sol, its save edited to the reference's hold.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:130&enter=1`);
const edited = await page.evaluate(mission => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.ship = 'nova:138';
    save.data.cargo = [
        ['cargo:5', 3], ['junk:nova:132', 1], ['junk:nova:138', 5],
        ...(mission ? [['mission:nova:250', 4]] : []),
    ];
    return JSON.stringify(save);
}, MISSION);
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:128'));
await page.waitForFunction(
    () => document.body.classList.contains('nova-docked'),
    { timeout: 180000 });
await wait(4000);
await refuseOffers();
await shot('port');

await click('Button:Trade Center');
await refuseOffers();
const trade = await texts('TradeCenter');
console.log('exchange', JSON.stringify(trade));
await shot('trade');
await click('Button:Done', 'TradeCenter');

await page.keyboard.press('p');
await wait(1500);
await click('Button:Cargo', 'PlayerInfo');
const cargoPage = await texts('PlayerInfoFrame');
console.log('cargo page', JSON.stringify(cargoPage));
await shot('cargo_page');
await click('Button:Done', 'PlayerInfo');

console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();
const ok = trade.includes(EXPECT_OTHER)
    && !trade.some(t => t.includes('junk:'))
    && !cargoPage.some(t => t.includes('junk:'))
    // One sentence, small figures spelled out (reference "Player-info
    // Cargo page writes one sentence", 2026-11-30).
    && cargoPage.some(t => t.includes('one ton of stuffed knup-knups')
        && t.includes('five tons of ancient Vell-os sculpture.'))
    && errors.length === 0;
console.log(JSON.stringify({ ok, expected: EXPECT_OTHER }));
process.exit(ok ? 0 : 1);
