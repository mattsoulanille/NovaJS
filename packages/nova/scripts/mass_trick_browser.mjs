/**
 * Headless-browser check of the Mass Trick (reference "Selling cargo
 * expansions below zero (masstrick)"; room rule `massTrick`,
 * spaceport/outfitter_rules.ts canSellOutfit, outfitter.ts
 * dropFreightOverHold), end to end in a real outfitter.
 *
 * A fresh pilot's save is rewritten to the reference rig: a Starbridge
 * (nova:133) with four Cargo Expansions (nova:189) and FOOD tons of food,
 * landed at Earth (nova:128). In the outfitter it buys Mass Expansions
 * (nova:190) until the hold is down to the freight (or MASS_EXPANSIONS of
 * them), then sells the Cargo Expansions one by one, reading the
 * "Available:" line, the status bar's "Free:" and the hold after each. It
 * then opens the player info (General, Cargo, Extras), lifts off and
 * lands again, and reads it all once more. Screenshots go to OUT.
 *
 * Under the room's rule (the server's NOVA_ROOM_MASS_TRICK):
 *  - 'original' (default): every Cargo Expansion sells; freight over the
 *    hold left is destroyed; the hold ends below zero, "Free: 0", and the
 *    free mass the Mass Expansions gave stays;
 *  - 'prevent': the sale that would not leave room for the freight, or
 *    would take the hold below zero, is refused (modal alert).
 *
 * Exits 0 when the outcome matches the rule the page reports and the page
 * logged no errors.
 *
 *   PORT=<own server port> node scripts/mass_trick_browser.mjs
 *       [FOOD=20] [MASS_EXPANSIONS=3] [OUT=<dir>]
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
const FOOD = Number(process.env.FOOD ?? 20);
const MASS_EXPANSIONS = Number(process.env.MASS_EXPANSIONS ?? 3);
const OUT = process.env.OUT ?? os.tmpdir();
const SYSTEM = 'nova:130';
const EARTH = 'nova:128';
const CARGO_EXPANSION = 'nova:189';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-mass-trick-${process.pid}`),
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
let shots = 0;
const shot = name => page.screenshot({ path: path.join(OUT,
    `mass_trick_${String(++shots).padStart(2, '0')}_${name}.png`) });

/** Every visible node named `name` (under `within`), with its centre and
 * text. */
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

async function click(name, within, pause = 1000) {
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
        const nowInside = inside || name === undefined || c.name === name;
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

/** The figure printed right of `label` on the same row, anywhere. */
async function figureRightOf(label, root) {
    const all = await texts(root);
    const at = all.find(t => t.text.trim() === label);
    if (!at) {
        return undefined;
    }
    const value = all.filter(t => Math.abs(t.y - at.y) <= 3 && t.x > at.x)
        .sort((a, b) => a.x - b.x)[0];
    return value?.text;
}
const barFree = async () => Number(
    (await figureRightOf('Free:'))?.replace(/,/g, '') ?? NaN);
const available = async () => (await figureRightOf('Available:', 'Outfitter'))
    ?? '(none)';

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

async function landAt(planet) {
    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        planet);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 180000 });
    await wait(4000);
    await refuseOffers();
}

/** The room's rules, off the display world's room-rules entity. */
const roomRule = () => page.evaluate(() => {
    for (const [, entity] of window.displayWorld.entities) {
        for (const [component, value] of entity.components) {
            if (component.name === 'RoomRules') {
                return value.massTrick;
            }
        }
    }
    return 'original (no record)';
});

/** Filters the shop's grid to `query` and selects the tile `caption`. */
async function select(query, caption) {
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyF');
    await page.keyboard.up('Control');
    await wait(200);
    // Clear the last query (the field keeps it after Enter).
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
    // The caption sits under the tile's picture: click above it.
    await page.mouse.click(tile.x, tile.y - 15);
    await wait(500);
}

async function cargoPage() {
    await page.keyboard.press('p');
    await wait(1500);
    const pages = {};
    for (const tab of ['General', 'Cargo', 'Extras']) {
        await click(`Button:${tab}`, 'PlayerInfo', 800);
        pages[tab] = (await texts('PlayerInfoFrame')).map(t => t.text);
        await shot(`info_${tab.toLowerCase()}`);
    }
    await click('Button:Done', 'PlayerInfo');
    return pages;
}

// The reference rig.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await editPilotSave(page, `http://localhost:${PORT}`, save => {
    save.data.ship = 'nova:133';
    save.data.credits = 5_000_000;
    save.data.outfits = [[CARGO_EXPANSION, 4]];
    save.data.cargo = FOOD > 0 ? [['cargo:0', FOOD]] : [];
});
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
const rule = await roomRule();
console.log(`room rule massTrick: ${rule}`);
await landAt(EARTH);
await shot('earth');
await click('Button:Outfitter');
await refuseOffers();
const log = [];
const read = async (step) => {
    const row = { step, free: await barFree(), available: await available() };
    log.push(row);
    console.log(JSON.stringify(row));
};
await select('Cargo Expansion', 'Cargo Expansion');
await read('start (Cargo Expansion selected)');
await shot('outfitter_start');

// Mass Expansions on the expanded hold.
await select('Mass Expansion', 'Mass Expansion');
for (let i = 0; i < MASS_EXPANSIONS; i++) {
    await click('Button:Buy', 'Outfitter', 600);
}
await read(`${MASS_EXPANSIONS} Mass Expansions bought`);
await shot('mass_expansions');

// Sell the Cargo Expansions back.
await select('Cargo Expansion', 'Cargo Expansion');
let sold = 0;
let refusal;
for (let i = 0; i < 4; i++) {
    await click('Button:Sell', 'Outfitter', 800);
    const alert = (await texts()).find(t => /Can't sell that item/.test(t.text));
    if (alert) {
        refusal = alert.text;
        await shot(`sell_${i + 1}_refused`);
        await click('Button:Okay', undefined, 600);
        break;
    }
    sold++;
    await read(`Cargo Expansion sold (${sold})`);
    await shot(`sell_${sold}`);
}
// A further Mass Expansion with the hold where it is (refused: the
// screenshot shows Buy grey).
await select('Mass Expansion', 'Mass Expansion');
await shot('mass_expansion_after');
await click('Button:Done', 'Outfitter');
await read('outfitter closed');
const info = await cargoPage();
console.log('player info', JSON.stringify(info));

// Lift off and land again: the state persists.
await click('Button:Leave');
await page.waitForFunction(
    () => !document.body.classList.contains('nova-docked'),
    { timeout: 60000 });
await wait(5000);
const flightFree = await barFree();
await shot('in_flight');
console.log(`in flight: Free ${flightFree}`);
await landAt(EARTH);
await click('Button:Outfitter');
await refuseOffers();
await select('Cargo Expansion', 'Cargo Expansion');
await read('landed again');
await shot('landed_again');
await click('Button:Done', 'Outfitter');
const infoAgain = await cargoPage();

console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();

const cargoLine = pages => pages.Cargo.join('\n')
    .match(/Free cargo space: [-\d,]+ tons/)?.[0];
const expectOriginal = rule !== 'prevent';
const ok = errors.length === 0 && (expectOriginal
    ? sold === 4 && refusal === undefined && flightFree === 0
        && /0 tons/.test(cargoLine(info) ?? '')
    : refusal !== undefined && sold < 4);
console.log(JSON.stringify({ ok, rule, sold, refusal: refusal ?? null,
    flightFree,
    cargoPage: cargoLine(info), cargoPageAgain: cargoLine(infoAgain),
    extras: info.Extras }));
process.exit(ok ? 0 : 1);
