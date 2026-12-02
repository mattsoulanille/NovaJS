/**
 * Headless-browser check of the New Pilot chär choice and the new pilot's
 * intro sequence (title/char_choice.ts, title/intro_sequence.ts; reference
 * "Choosing a starting character (charpick)"), through the real title UI.
 *
 * MODE=gp (a data tree with Galvenic Pirates v2): the dialog has NO
 * Background popup (stock ".Trader" is never offered, Turbulence is the
 * only chär left); Return makes the pilot; the intro shows PICT 8200 on
 * black, Space cuts to 8201, which advances by itself after 45 s, a click
 * cuts 8202 to the intro text in the About frame, Return enters the game:
 * the Turbulent Shuttle (shïp 411) with 100,000 credits on 1 Jan 1300 in
 * sÿst 409; Escape: the title reads "Jan. 1st, 1300 NC".
 *
 * MODE=multi (a data tree with NewCharacters v8, 23 chär): the popup lists
 * them by name ignoring case, "Trader (Original EVN Character)" (nova:128,
 * the flagged one) selected; "Pirate" (chär 134) is chosen; its intro is
 * the text alone; in the game: shïp 149, 35,000 credits, Kills 74, sÿst
 * 491; the title's date wears its suffix "NC" (no space).
 *
 * Exits 0 when every check passed and the page logged no errors.
 *
 *   MODE=gp|multi PORT=<own port> node scripts/char_choice_browser.mjs [OUT]
 *   (from packages/nova, with `NOVA_DATA_PATH=<tree> PORT=<port> node
 *   dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT (your own server)');
}
const MODE = process.env.MODE ?? 'gp';
const OUT = process.argv[2] ?? process.env.OUT ?? os.tmpdir();
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));
const BASE = `http://localhost:${PORT}`;

const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox',
        '--window-size=1280,800', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), `nova-charpick-${MODE}-`)),
});
const page = await browser.newPage();
page.on('pageerror', e => errors.push(String(e.stack ?? e).slice(0, 600)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const shot = name => page.screenshot({ path: path.join(OUT, `${MODE}_${name}.png`) });
const kind = () => page.evaluate(() => window.novaClientState?.().kind);
async function waitKind(kinds, timeout = 180000) {
    await page.waitForFunction(k => k.includes(window.novaClientState?.().kind),
        { timeout, polling: 50 }, kinds);
}
/** The intro's picture on screen ('' between pictures, null without one). */
const introPict = () => page.evaluate(() => {
    const intro = window.novaIntro;
    if (!intro) {
        return null;
    }
    const sprite = intro.container.children
        .find(c => c.name?.startsWith('IntroPict') && c.visible);
    return sprite ? sprite.name.slice('IntroPict '.length) : '';
});
async function waitPict(pict, timeout = 20000) {
    await page.waitForFunction(p => {
        const intro = window.novaIntro;
        return intro?.container.children.some(c => c.name === `IntroPict ${p}`
            && c.visible && c.texture?.width > 1);
    }, { timeout, polling: 50 }, pict);
}
/** Whether the About frame (the intro text) is up. */
const aboutUp = () => page.evaluate(() => {
    const layer = window.app.stage.children.find(c => c.name === 'TitleUiLayer');
    return layer?.children.some(c => c.name === 'AboutPopup') ?? false;
});
function localShip() {
    for (const [, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if ('ShipControl' in byName) {
            return {
                ship: byName.Ship?.id, credits: byName.Credits?.credits,
                date: byName.GameDate, kills: byName.CombatRating?.kills,
            };
        }
    }
    return null;
}

try {
    await page.goto(`${BASE}/?mute=1`, { waitUntil: 'networkidle2', timeout: 180000 });
    await page.waitForFunction(() => window.novaTitle && window.app, { timeout: 180000 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await waitKind(['title']);
    await wait(1500);

    await page.keyboard.press('n');
    await page.waitForSelector('[data-testid="new-pilot-dialog"]', { timeout: 10000 });
    await wait(500);
    const options = await page.evaluate(() => {
        const select = document.querySelector('[data-testid="new-pilot-char"]');
        return select ? {
            names: [...select.options].map(o => o.textContent),
            value: select.value,
            label: select.parentElement.firstChild.textContent,
        } : null;
    });
    await shot('1_new_pilot');

    if (MODE === 'gp') {
        check(options === null,
            'Galvenic Pirates: no Background popup (only Turbulence is offered)');
        await page.keyboard.press('Enter');
        await waitPict('nova:8200', 60000);
        await wait(300);
        await shot('2_intro_8200');
        check(await introPict() === 'nova:8200', 'the intro opens on PICT 8200');
        check(await kind() === 'title', 'the intro plays before the game is entered');
        await page.keyboard.press('Space');
        await waitPict('nova:8201');
        const shownAt = Date.now();
        await wait(300);
        await shot('3_intro_8201_after_space');
        check(true, 'Space cut to PICT 8201');
        await waitPict('nova:8202', 60000);
        const held = (Date.now() - shownAt) / 1000;
        check(held > 44 && held < 47,
            `PICT 8201 advanced by itself after its 45 s PictDelay (${held.toFixed(1)} s)`);
        await wait(300);
        await shot('4_intro_8202');
        await page.mouse.click(640, 400);
        await page.waitForFunction(() => {
            const layer = window.app.stage.children.find(c => c.name === 'TitleUiLayer');
            return layer?.children.some(c => c.name === 'AboutPopup');
        }, { timeout: 20000, polling: 50 });
        await wait(800);
        await shot('5_intro_text');
        check(await aboutUp(), 'a click cut PICT 8202 to the intro text in the About frame');
        await page.keyboard.press('Enter');
        await waitKind(['inSpace']);
        await wait(3000);
        await shot('6_in_space');
        const ship = await page.evaluate(localShip);
        const systemId = await page.evaluate(() => window.novaClientState().system.systemId);
        console.log('ship', JSON.stringify(ship), systemId);
        check(ship?.ship?.endsWith(':411'), `the Turbulent Shuttle (${ship?.ship})`);
        check(ship?.credits === 100000, `100,000 credits (${ship?.credits})`);
        check(ship?.date?.year === 1300 && ship.date.month === 1 && ship.date.day === 1,
            `1 Jan 1300 (${JSON.stringify(ship?.date)})`);
        check(systemId.endsWith(':409'), `in sÿst 409 (${systemId})`);
        await page.keyboard.press('Escape');
        await waitKind(['title'], 60000);
        await wait(2500);
        const date = await page.evaluate(() => window.novaTitle.rightValues.text);
        await shot('7_title');
        check(date.includes('Jan. 1st, 1300 NC'), `title date ${JSON.stringify(date.split('\n').pop())}`);
        // A second entry of the same pilot has a save: no intro.
        await page.keyboard.press('e');
        await waitKind(['inSpace', 'entering']);
        check(await introPict() === null, 'no intro at the second Enter Ship');
        await waitKind(['inSpace']);
    } else {
        const sorted = [...(options?.names ?? [])]
            .sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);
        check(options !== null && options.names.length === 23,
            `a Background popup of 23 chär (${options?.names.length})`);
        check(options?.label === 'Background:', `labelled ${JSON.stringify(options?.label)}`);
        check(JSON.stringify(options?.names) === JSON.stringify(sorted),
            `sorted by name ignoring case (${options?.names.slice(0, 4).join(' / ')} ...)`);
        check(options?.value === 'nova:128',
            `the flagged chär 128 is selected (${options?.value})`);
        const pirate = await page.evaluate(() => {
            const select = document.querySelector('[data-testid="new-pilot-char"]');
            const opt = [...select.options].find(o => o.textContent === 'Pirate');
            select.value = opt.value;
            return opt.value;
        });
        await shot('1b_pirate_chosen');
        await page.click('[data-testid="new-pilot-ok"]');
        await page.waitForFunction(() => {
            const layer = window.app.stage.children.find(c => c.name === 'TitleUiLayer');
            return layer?.children.some(c => c.name === 'AboutPopup');
        }, { timeout: 60000, polling: 50 });
        await wait(800);
        await shot('2_intro_text');
        check(await introPict() === '', 'Pirate: the intro text alone (no pictures)');
        await page.keyboard.press('Enter');
        await waitKind(['inSpace']);
        await wait(3000);
        await shot('3_in_space');
        const ship = await page.evaluate(localShip);
        const systemId = await page.evaluate(() => window.novaClientState().system.systemId);
        console.log('ship', JSON.stringify(ship), systemId, pirate);
        check(pirate.endsWith(':134'), `Pirate is chär 134 (${pirate})`);
        check(ship?.ship?.endsWith(':149'), `shïp 149 (${ship?.ship})`);
        check(ship?.credits === 35000, `35,000 credits (${ship?.credits})`);
        check(ship?.kills === 74, `Kills 74 (${ship?.kills})`);
        check(systemId.endsWith(':491'), `in sÿst 491 (${systemId})`);
        await page.keyboard.press('Escape');
        await waitKind(['title'], 60000);
        await wait(2500);
        const date = await page.evaluate(() => window.novaTitle.rightValues.text);
        await shot('4_title');
        check(date.includes('1177NC'), `title date wears the chär's suffix ${JSON.stringify(date.split('\n').pop())}`);
    }
} catch (e) {
    failures.push(`threw: ${e.message}`);
    console.log('FAIL threw', e);
    await shot('error').catch(() => {});
} finally {
    await browser.close();
}
console.log(`errors: ${JSON.stringify(errors)}`);
console.log(failures.length === 0 && errors.length === 0 ? 'ALL PASS'
    : `FAILED: ${failures.length} checks, ${errors.length} page errors`);
process.exit(failures.length === 0 && errors.length === 0 ? 0 : 1);
