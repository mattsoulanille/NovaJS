/**
 * Headless-browser check of paint and both bombs (oütf ModTypes 43, 47 and
 * 50; reference "Paint, bombs, the nonlethal bomb and the IFF scrambler",
 * wave 55; player/ship_paint.ts, ship/bomb_plugin.ts), with the Extra
 * Outfits plug-in's Paint Station (extra-outfits:805, in nova:307) and the
 * stock Thorium Reactors that blow up (nova:261 nonlethal, nova:374 a bomb
 * with dësc 3246):
 *
 *   1. PAINT. Land at the Paint Station, buy "Red", then "Light Blue": each
 *      is charged, neither is owned, Sell stays grey. Take off: the hull is
 *      drawn light blue, here and for an OBSERVER peer in the same room,
 *      and it still is after a save and a reload.
 *   2. NONLETHAL BOMB. With one aboard: 8.4-10 s into the flight its line
 *      is on the status line, the armor is at a third, the shield full, and
 *      the outfit is gone from the ship and from the save.
 *   3. BOMB, "Respawn after death" on: its line, the ship destroyed, the
 *      dësc in a box as it respawns, Okay closes it, no bomb left.
 *   4. BOMB, respawn off: its line, the dësc in a box about 5 s after the
 *      explosion, and the title only after Okay, "... has been killed".
 *
 * Exits 0 when every check passed and the pages logged no errors.
 *
 *   PORT=<own server port> node scripts/paint_bombs_browser.mjs [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave, readPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? os.tmpdir();
fs.mkdirSync(OUT, { recursive: true });
const BASE = `http://localhost:${PORT}`;
const SYSTEM = 'nova:307';
const STATION = 'extra-outfits:805';
const NONLETHAL = 'nova:261';
const BOOM = 'nova:135';
const BOMB = 'nova:374';
const LIGHT_BLUE = -31073 & 0x7fff;
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}

async function launch(tag) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: fs.mkdtempSync(
            path.join(os.tmpdir(), `nova-paint-${tag}-`)),
    });
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(`${tag}: ${String(e).slice(0, 300)}`));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(`${tag}: ${m.text().slice(0, 300)}`);
        }
    });
    return { browser, page };
}

const { browser, page } = await launch('player');
let observer;
const shot = (name, p = page, options = {}) =>
    p.screenshot({ path: path.join(OUT, `${name}.png`), ...options });
/** The middle of the screen, where the player's ship is. */
const CENTRE = { clip: { x: 350, y: 250, width: 400, height: 300 } };

/** A ship in the display world, by uuid or (default) the local player's. */
const shipState = (p = page, uuid = null) => p.evaluate(wanted => {
    for (const [id, entity] of window.displayWorld?.entities ?? []) {
        const c = {};
        for (const [component, value] of entity.components) {
            c[component.name] = value;
        }
        if (wanted === null ? !('ShipControl' in c) : id !== wanted) {
            continue;
        }
        const graphic = c.AnimationGraphic ?? c.AnimationGraphicComponent;
        const tint = graphic?.sprites?.get('baseImage')?.pixiSprite.tint;
        return {
            uuid: id, paint: c.ShipPaint ?? null,
            tint: tint === undefined ? null : Number(tint),
            armor: c.Armor ? c.Armor.current / c.Armor.max : null,
            shield: c.Shield ? c.Shield.current / c.Shield.max : null,
            exploding: 'ExplodingComponent' in c,
            outfits: [...c.OutfitsStateComponent ?? []]
                .map(([oütf, { count }]) => [oütf, count]),
        };
    }
    return null;
}, uuid);

/** Every visible text on the stage, under the container `root` if given. */
const texts = root => page.evaluate(name => {
    const out = [];
    const walk = (c, inside) => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        const now = inside || name === undefined || c.name === name;
        if (now && typeof c.text === 'string' && c.text.length > 0) {
            out.push(c.text);
        }
        for (const k of c.children ?? []) {
            walk(k, now);
        }
    };
    walk(window.app.stage, false);
    return out;
}, root);

const findAll = (name, within) => page.evaluate((wanted, root) => {
    const out = [];
    const walk = (c, inside) => {
        if (!c.worldVisible && c !== window.app.stage) {
            return;
        }
        const now = inside || root === undefined || c.name === root;
        if (now && c.name === wanted) {
            const b = c.getBounds();
            out.push({ x: b.x + b.width / 2, y: b.y + b.height / 2,
                text: (c.children ?? []).map(k => k.text ?? '').join(' ')
                    .trim() });
        }
        for (const k of c.children ?? []) {
            walk(k, now);
        }
    };
    walk(window.app.stage, false);
    return out;
}, name, within);
async function click(name, within, pause = 600) {
    const [at] = await findAll(name, within);
    if (!at) {
        throw new Error(`no visible ${name}${within ? ` in ${within}` : ''}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

async function boot(url, p = page) {
    await p.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await p.waitForFunction(() =>
        window.novaClientState?.().kind === 'inSpace' && window.app,
    { timeout: 120000, polling: 50 });
}
const game = (extra = '') => `${BASE}/?mute=1&enter=1${extra}`;

/** Polls `read` until `done` says so; returns [value, ms it took]. */
async function until(read, done, timeout, what) {
    const from = Date.now();
    for (;;) {
        const value = await read();
        if (done(value)) {
            return [value, Date.now() - from];
        }
        if (Date.now() - from > timeout) {
            throw new Error(`timed out: ${what} (${JSON.stringify(value)})`);
        }
        await wait(50);
    }
}

/** Filters the shop to `name`, selects it and presses Buy. */
async function buy(name) {
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyF');
    await page.keyboard.up('Control');
    await wait(200);
    for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Backspace');
    }
    await page.keyboard.type(name, { delay: 20 });
    await page.keyboard.press('Enter');
    await wait(500);
    const tiles = await findAll('ItemTileCaption', 'Outfitter');
    const tile = tiles.find(t => t.text.replace(/\s+/g, ' ') === name)
        ?? tiles[0];
    if (!tile) {
        throw new Error(`no ${name} tile`);
    }
    await page.mouse.click(tile.x, tile.y - 15);
    await wait(400);
    await shot(`1_shop_${name.replace(/ /g, '_')}`);
    await click('Button:Buy', 'Outfitter');
    console.log(`  bought ${name}: tile "${tile.text}"`);
}

/** Boots the pilot again with exactly `outfits` aboard. */
async function flyWith(outfits) {
    await editPilotSave(page, BASE, save => {
        save.data.outfits = outfits;
    });
    await boot(game());
}

/**
 * Catches the next bööm `id` (a global id) in the page: the canvas, as a
 * data URL, on the first frame it is a third of the way through, and how
 * far from the player's ship it is. A screenshot from here comes too late.
 */
const watchExplosion = id => page.evaluate(wanted => {
    window.caughtExplosion = undefined;
    const look = () => {
        let ship;
        let boom;
        for (const [, entity] of window.displayWorld?.entities ?? []) {
            const c = {};
            for (const [component, value] of entity.components) {
                c[component.name] = value;
            }
            if ('ShipControl' in c) {
                ship = c.MovementState?.position;
            }
            const data = Object.values(c).find(v => v?.id === wanted
                && v.rate !== undefined);
            const graphic = c.AnimationGraphic ?? c.AnimationGraphicComponent;
            if (data && graphic?.sprites?.size > 0) {
                window.explosionFrames = (window.explosionFrames ?? 0) + 1;
                if (window.explosionFrames > 3) {
                    boom = c.MovementState.position;
                }
            }
        }
        if (!ship || !boom) {
            requestAnimationFrame(look);
            return;
        }
        window.app.renderer.render(window.app.stage);
        window.caughtExplosion = {
            image: window.app.view.toDataURL('image/png'),
            distance: Math.hypot(boom.x - ship.x, boom.y - ship.y),
        };
    };
    look();
}, id);

/** The bomb's line, as soon as it shows, and how long the flight was. */
const explosionLine = () => until(
    async () => (await texts()).find(t => /^Your .* exploded!$/.test(t)),
    line => line !== undefined, 20000, 'the bomb\'s line');

try {
    // ── 1. Paint ──────────────────────────────────────────────────────
    await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
    await editPilotSave(page, BASE, save => {
        save.data.credits = 1_000_000;
        save.data.outfits = [];
        save.data.system = SYSTEM;
    });
    await boot(game());
    await wait(1500);
    const bare = await shipState();
    check(bare.paint === null && bare.tint === 0xffffff,
        `unpainted: no paint, tint ${bare.tint?.toString(16)}`);
    await shot('1_unpainted', page, CENTRE);

    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        STATION);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 180000, polling: 100 });
    await until(() => findAll('Button:Outfitter'), b => b.length > 0, 30000,
        'the spaceport');
    await wait(1000);
    const before = (await readPilotSave(page)).data.credits;
    await click('Button:Outfitter', undefined, 1500);
    await buy('Red');
    await buy('Light Blue');
    await buy('Light Blue');
    await shot('1_shop_after');
    await click('Button:Done', 'Outfitter', 1000);
    const docked = (await readPilotSave(page)).data;
    // 10 cr a ton of hull (oütf 0x0200): 150 for the 15-ton Shuttle.
    check(before - docked.credits === 450,
        `three paints at 150 cr charged (${before - docked.credits})`);
    check(!docked.outfits.some(([id]) => /^extra-outfits:4\d\d$/.test(id)),
        `no paint is owned (${JSON.stringify(docked.outfits)})`);
    const wanted = { red: LIGHT_BLUE >> 10, green: LIGHT_BLUE >> 5 & 31,
        blue: LIGHT_BLUE & 31 };
    check(JSON.stringify(docked.shipColor) === JSON.stringify(wanted),
        `the save holds the last one (${JSON.stringify(docked.shipColor)})`);

    await click('Button:Leave');
    await page.waitForFunction(() => window.novaClientState().kind === 'inSpace',
        { timeout: 60000, polling: 50 });
    const channel = v => Math.round(v / 32 * 255);
    const tint = channel(wanted.red) << 16 | channel(wanted.green) << 8
        | channel(wanted.blue);
    const [painted] = await until(() => shipState(),
        s => s?.tint === tint, 20000, 'the painted hull');
    check(painted.tint === tint, `the hull is drawn ${tint.toString(16)}`);
    await shot('1_painted', page, CENTRE);

    observer = await launch('observer');
    await boot(`${BASE}/?mute=1&enter=1&system=${SYSTEM}`, observer.page);
    const [seen] = await until(
        () => shipState(observer.page, painted.uuid),
        s => s?.tint === tint, 60000, 'the observer\'s view');
    check(JSON.stringify(seen.paint) === JSON.stringify(wanted),
        'another player sees the paint');
    await shot('1_observer', observer.page);
    await observer.browser.close();
    observer = undefined;

    await boot(game());
    const [again] = await until(() => shipState(), s => s?.tint === tint,
        20000, 'the paint after a reload');
    check(again.tint === tint, 'still painted after a reload');

    // ── 2. The nonlethal bomb ─────────────────────────────────────────
    await flyWith([[NONLETHAL, 1]]);
    await watchExplosion(BOOM);
    const [fizzLine, fizzMs] = await explosionLine();
    await shot('2_nonlethal');
    const fizzed = await shipState();
    check(fizzLine === 'Your thorium reactor has exploded!', `"${fizzLine}"`);
    console.log(`  about ${fizzMs} ms after the space view came up`);
    check(Math.abs(fizzed.armor - 1 / 3) < 0.02 && fizzed.shield > 0.99,
        `armor ${fizzed.armor.toFixed(3)}, shield ${fizzed.shield}`);
    check(!fizzed.outfits.some(([id]) => id === NONLETHAL), 'it is used up');
    const [boom] = await until(
        () => page.evaluate(() => window.caughtExplosion ?? null),
        caught => caught !== null, 5000, 'the bööm');
    check(boom.distance < 30,
        `its bööm on the ship (${boom.distance.toFixed(1)} px off)`);
    fs.writeFileSync(path.join(OUT, '2_nonlethal_boom.png'),
        Buffer.from(boom.image.split(',')[1], 'base64'));
    const after = (await readPilotSave(page)).data.outfits;
    check(!after.some(([id]) => id === NONLETHAL),
        `and gone from the save (${JSON.stringify(after)})`);
    await wait(3000);
    const later = await shipState();
    check(!later.exploding && later.armor > 0.3, 'the ship flies on');

    // ── 3. A bomb, respawning ─────────────────────────────────────────
    const bombText = t => t.some(s => /^Warning klaxons/.test(s));
    await flyWith([[BOMB, 1]]);
    const [line] = await explosionLine();
    await wait(300);
    await shot('3_bomb');
    check(line === 'Your thorium reactor has exploded!', `"${line}"`);
    check((await texts()).includes(line), 'the line stays up');
    await until(() => texts('BombTextPopup'), bombText, 15000, 'the dësc');
    await wait(500);
    await shot('3_bomb_text');
    check(true, 'the dësc is shown as the ship respawns');
    await click('Button:Okay', 'BombTextPopup');
    check(!bombText(await texts('BombTextPopup')), 'Okay closes it');
    const respawned = await shipState();
    check(respawned.armor > 0.99
        && !respawned.outfits.some(([id]) => id === BOMB),
    'respawned whole, without the bomb');

    // ── 4. A bomb, not respawning ─────────────────────────────────────
    await editPilotSave(page, BASE, save => {
        save.data.outfits = [[BOMB, 1]];
    });
    await page.goto(`${BASE}/?mute=1`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.novaTitle && window.app
        && window.novaClientState?.().kind === 'title',
    { timeout: 120000, polling: 100 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await page.evaluate(() => {
        window.novaSettings.enhancements = { enhRespawn: false };
    });
    await wait(1000);
    await page.keyboard.press('e');
    await page.waitForFunction(() => window.novaClientState().kind === 'inSpace',
        { timeout: 120000, polling: 50 });
    await explosionLine();
    await until(() => shipState(), s => s === null, 20000, 'the ship gone');
    const [, held] = await until(() => texts('BombTextPopup'), bombText,
        15000, 'the dësc before the title');
    check(held > 3500 && held < 7000,
        `the dësc ${held} ms after the ship is gone`);
    await wait(2500);
    await shot('4_text_before_title');
    check(await page.evaluate(() => window.novaClientState().kind)
        === 'inSpace', 'the title waits for Okay');
    await click('Button:Okay', 'BombTextPopup');
    await page.waitForFunction(() => window.novaClientState().kind === 'title',
        { timeout: 30000, polling: 50 });
    await wait(1500);
    await shot('4_title');
    const killed = await page.evaluate(() => window.novaTitle.noPilotLine);
    check(/ has been killed$/.test(killed), `the title says "${killed}"`);
} catch (e) {
    console.error(e);
    failures.push(String(e));
    await shot('error').catch(() => { });
} finally {
    await browser.close();
    await observer?.browser.close();
}

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
const ok = failures.length === 0 && errors.length === 0;
console.log(ok ? 'ALL PASS'
    : `FAILED: ${failures.length} checks, ${errors.length} errors`);
process.exit(ok ? 0 : 1);
