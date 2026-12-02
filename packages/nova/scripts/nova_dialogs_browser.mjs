/**
 * Headless-browser check of the "Nova-style game dialogs" enhancement
 * (enhNovaStyleDialogs, ON by default; spaceport/nova_dialog.ts): each
 * in-game dialog it may touch, raised by its real flow in the real game,
 * once with the toggle off ("mac") and once on ("nova"), with the look
 * each must have (Matthew 2026-12-01: Nova style "everywhere except where
 * the player has to enter a quantity", and never on the title screen):
 *
 *  - the trade center's option-click Buy quantity dialog (Food): Mac in
 *    both, the player types into it;
 *  - the Jettison Cargo confirm (player info, docked, with 10 t of food
 *    bought): Nova with the toggle on;
 *  - the outfitter's option-click Sell quantity dialog (IR Missile): Mac
 *    in both;
 *  - the outfitter's negativeFreeMass sell refusal (Sell on the Mass
 *    Expansion that makes room for what is aboard), a one-button "Okay"
 *    alert: the game's popup in BOTH, as in the original (the toggle does
 *    not reach it);
 *  - the hangar's sell confirm (a stored Starbridge seeded into the
 *    save): Nova with the toggle on.
 * The outfits are seeded into the save: four IR Missiles (nova:135), and
 * fifteen IR Missile Launchers (nova:134, 5 t each) filling a Starbridge's
 * 66 t plus a Mass Expansion's (nova:190) 10 t.
 *
 * Each dialog is answered by its Cancel / Okay, so nothing but the food
 * is bought, and nothing is sold or jettisoned. Writes `<id>_<mac|nova>_full.png` (the whole screen),
 * `<id>_<look>.png` (the dialog, cropped) and nova_dialogs.json (each
 * dialog's screen box) to OUT. Last it unticks the toggle in Preferences >
 * NovaJS Enhancements (checking it starts ticked and saves). Exits 0 when
 * every dialog came up in the look it must have and the page logged no
 * errors.
 *
 *   PORT=<own server port> node scripts/nova_dialogs_browser.mjs [OUT=<dir>]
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
    userDataDir: path.join(os.tmpdir(), `nova-dialogs-${process.pid}`),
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
const shotPath = name => path.join(OUT, `${name}.png`);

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

/** Every visible text on screen, top to bottom. */
const texts = () => page.evaluate(() => {
    const out = [];
    const walk = c => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        if (typeof c.text === 'string' && c.text.length > 0) {
            const b = c.getBounds();
            out.push({ text: c.text, x: Math.round(b.x), y: Math.round(b.y),
                name: c.name });
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    };
    walk(window.app.stage);
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
});

/** The screen box of the visible container named `name`. */
const boundsOf = name => page.evaluate(wanted => {
    let found;
    const walk = c => {
        if (found || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        if (c.name === wanted) {
            const b = c.getBounds();
            found = { x: b.x, y: b.y, width: b.width, height: b.height };
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    };
    walk(window.app.stage);
    return found;
}, name);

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

const setNova = on => page.evaluate(value => {
    window.novaSettings.enhancements = { enhNovaStyleDialogs: value };
}, on);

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

const results = [];

/**
 * Raises one dialog (`open`) in each look, screenshots it whole and
 * cropped around the dialog (`dialogName`), and answers it with
 * `answer` (a button name).
 */
async function capture(id, dialogName, open, answer,
    expectNova = nova => nova) {
    for (const nova of [false, true]) {
        await setNova(nova);
        await wait(200);
        await open();
        await wait(800);
        const look = nova ? 'nova' : 'mac';
        const state = await page.evaluate(n => {
            let shown;
            const walk = c => {
                if (shown || !c.worldVisible) {
                    return;
                }
                if (c.name === n) {
                    shown = { novaStyle: (c.children ?? []).some(
                        k => k.name === 'NovaDialog' && k.visible) };
                    return;
                }
                for (const k of c.children ?? []) {
                    walk(k);
                }
            };
            walk(window.app.stage);
            return shown;
        }, dialogName);
        const dialogTexts = (await texts()).filter(t =>
            /\?|quantity|Can't|You need|sell|Sell|Buy|Cancel|Okay/.test(
                t.text)).map(t => t.text);
        await page.screenshot({ path: shotPath(`${id}_${look}_full`) });
        // Crop: the dialog's own box (the frame for the Nova look, the
        // white panel for the Mac one), padded.
        const box = await page.evaluate(n => {
            let out;
            const walk = c => {
                if (out || !c.worldVisible) {
                    return;
                }
                if (c.name === n) {
                    // Skip the modal shield (its first child): the panel's
                    // bounds are those of the rest.
                    let minX = Infinity, minY = Infinity;
                    let maxX = -Infinity, maxY = -Infinity;
                    for (const k of c.children.slice(1)) {
                        if (!k.visible) {
                            continue;
                        }
                        const b = k.getBounds();
                        if (b.width <= 0 || b.width > 2000) {
                            continue;
                        }
                        minX = Math.min(minX, b.x);
                        minY = Math.min(minY, b.y);
                        maxX = Math.max(maxX, b.x + b.width);
                        maxY = Math.max(maxY, b.y + b.height);
                    }
                    out = { x: minX, y: minY, width: maxX - minX,
                        height: maxY - minY };
                    return;
                }
                for (const k of c.children ?? []) {
                    walk(k);
                }
            };
            walk(window.app.stage);
            return out;
        }, dialogName);
        const pad = 40;
        const clip = box && {
            x: Math.max(0, Math.floor(box.x - pad)),
            y: Math.max(0, Math.floor(box.y - pad)),
        };
        if (clip) {
            clip.width = Math.min(WIDTH - clip.x,
                Math.ceil(box.width + 2 * pad));
            clip.height = Math.min(HEIGHT - clip.y,
                Math.ceil(box.height + 2 * pad));
            await page.screenshot({ path: shotPath(`${id}_${look}`), clip });
        }
        results.push({ id, look, shown: Boolean(state),
            expectNova: expectNova(nova),
            novaStyle: state?.novaStyle ?? null, texts: dialogTexts,
            box: box && Object.fromEntries(Object.entries(box)
                .map(([k, v]) => [k, Math.round(v)])) });
        console.log(JSON.stringify(results[results.length - 1]));
        await click(answer, dialogName, 800);
        if (process.env.DEBUG_AFTER) {
            await page.screenshot({ path: shotPath(`${id}_${look}_after`) });
        }
    }
}

// A pilot with credits, a Starbridge with the outfits above, and a
// second Starbridge stored.
await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await editPilotSave(page, BASE, save => {
    save.data.ship = 'nova:133';
    save.data.credits = 5_000_000;
    save.data.outfits = [['nova:134', 15], ['nova:135', 4],
        ['nova:190', 1]];
    save.data.storedShips = [{
        ship: 'nova:133', name: 'Starbridge', outfits: [], cargo: [],
        fuel: 300, storedAt: EARTH, shipName: 'Starbridge 469',
    }];
});
await boot(`${BASE}/?mute=1&enter=1`);
console.log(JSON.stringify(await page.evaluate(() => {
    for (const [, entity] of window.displayWorld.entities) {
        for (const [component, value] of entity.components) {
            if (component.name === 'StoredShips' && value.length) {
                return { storedShips: value.map(s => s.shipName) };
            }
        }
    }
    return { storedShips: 'none found' };
})));
await landAt(EARTH);

// Trade center: option-click Buy on Food.
await click('Button:Trade Center');
await refuseOffers();
const food = (await texts()).find(t => t.text.trim() === 'Food');
if (!food) {
    throw new Error('no Food row in the trade center');
}
await page.mouse.click(food.x + 5, food.y + 5);
await wait(500);
const typedInto = () => false;
await capture('trade_quantity', 'QuantityDialog',
    () => click('Button:Buy', 'TradeCenter', 300, 'Alt'), 'Button:Cancel',
    typedInto);
// A plain Buy: 10 t of food, for the jettison confirm.
await click('Button:Buy', 'TradeCenter', 600);
await click('Button:Done', 'TradeCenter');

// Player info > Cargo > Jettison Cargo.
await page.keyboard.press('p');
await wait(1500);
await click('Button:Cargo', 'PlayerInfo', 800);
await capture('jettison_confirm', 'JettisonConfirm',
    () => click('Button:Jettison Cargo', 'PlayerInfo', 300),
    'Button:Cancel');
await click('Button:Done', 'PlayerInfo');

// Outfitter: option-click Sell on the missiles, Sell on the launcher.
await click('Button:Outfitter');
await refuseOffers();
await selectOutfit('IR Missile', 'IR Missile');
await capture('outfitter_quantity', 'QuantityDialog',
    () => click('Button:Sell', 'Outfitter', 300, 'Alt'), 'Button:Cancel',
    typedInto);
await selectOutfit('Mass Expansion', 'Mass Expansion');
await capture('outfitter_refusal', 'OutfitterSellAlert',
    () => click('Button:Sell', 'Outfitter', 300), 'Button:Okay',
    // Always the game's popup, as in the original.
    () => true);
await click('Button:Done', 'Outfitter');

// Shipyard > Your Ships > the stored Starbridge > Sell.
await click('Button:Shipyard');
await refuseOffers();
await click('Button:Your Ships', undefined, 1500);
const tiles = await findAll('ItemTileCaption', 'HangarDialog');
const stored = tiles.find(t => /Starbridge 469/.test(t.text)) ?? tiles[1];
if (!stored) {
    throw new Error(`no stored ship tile (saw ${JSON.stringify(tiles)})`);
}
await page.mouse.click(stored.x, stored.y - 15);
await wait(600);
await capture('hangar_sell', 'HangarSellConfirm',
    () => click('Button:Sell', 'HangarDialog', 300), 'Button:Cancel');

// The toggle itself: Preferences > NovaJS Enhancements..., its row
// (ticked by default) unticked and saved with the pilot (the looks above
// were switched through the session override instead).
await page.goto(`${BASE}/?mute=1`, { waitUntil: 'networkidle2',
    timeout: 90000 });
await wait(3000);
await page.keyboard.press('p');
await page.waitForSelector('[data-testid="prefs-enhancements"]',
    { timeout: 10000 });
await page.click('[data-testid="prefs-enhancements"]');
await page.waitForSelector('[data-testid="enh-enhNovaStyleDialogs"]',
    { timeout: 10000 });
const before = await page.evaluate(
    () => window.novaSettings.enhancements.enhNovaStyleDialogs);
await page.$eval('[data-testid="enh-enhNovaStyleDialogs"]',
    e => e.scrollIntoView());
await page.click('[data-testid="enh-enhNovaStyleDialogs"]');
await page.screenshot({ path: shotPath('enhancements_sheet') });
await page.click('[data-testid="enh-ok"]');
await wait(300);
await page.click('[data-testid="prefs-ok"]');
await wait(500);
const after = await page.evaluate(
    () => window.novaSettings.enhancements.enhNovaStyleDialogs);
console.log(JSON.stringify({ toggleDefault: before, toggleAfterTick: after }));
const toggleOk = before === true && after === false;

// The boxes, for pasting the two looks side by side on a common crop.
await import('node:fs').then(fs => fs.writeFileSync(
    path.join(OUT, 'nova_dialogs.json'), JSON.stringify(results, null, 1)));
console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
    : 'no page errors');
await browser.close();
const ok = errors.length === 0 && results.length === 10 && toggleOk
    && results.every(r => r.shown && r.novaStyle === r.expectNova);
console.log(JSON.stringify({ ok, captured: results.length }));
process.exit(ok ? 0 : 1);
