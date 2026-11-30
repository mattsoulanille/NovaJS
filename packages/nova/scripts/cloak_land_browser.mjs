/**
 * Headless-browser check of what a CLOAKED pilot may not do (reference
 * "What a cloaked player can do (cloakland)"): `l` at the port the ship
 * sits on says "Disengage cloaking device first." and does not land, `b`
 * says nothing at all (decloaked, the same press says "You have no ship
 * targeted to board."), `y` opens no channel; once decloaked the same `l`
 * `l` lands.
 *
 * A fresh pilot (its save given the stock Wraith Cloaking Device, oütf
 * nova:266) lands on PLANET (default New Ireland, nova:139), lifts off
 * (the ship sits on the port) and presses the keys. Screenshots go to OUT.
 *
 *   PORT=<own server port> node scripts/cloak_land_browser.mjs
 *       [SYSTEM=nova:185] [PLANET=nova:139] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every step behaved and the page logged no errors.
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
    userDataDir: path.join(os.tmpdir(), `nova-cloak-land-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `cloak_land_${name}.png`) });

/** The first visible node named `name`, or undefined. */
const visible = name => page.evaluate(wanted => {
    const walk = c => {
        if (c !== window.app.stage && !c.worldVisible) {
            return false;
        }
        if (c.name === wanted) {
            return true;
        }
        return (c.children ?? []).some(walk);
    };
    return walk(window.app.stage);
}, name);

async function clickNamed(name, pause = 1200) {
    const at = await page.evaluate(wanted => {
        let found;
        const walk = c => {
            if (found || (c !== window.app.stage && !c.worldVisible)) {
                return;
            }
            if (c.name === wanted) {
                found = c;
                return;
            }
            (c.children ?? []).forEach(walk);
        };
        walk(window.app.stage);
        if (!found) {
            return undefined;
        }
        const b = found.getBounds();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }, name);
    if (!at) {
        throw new Error(`no visible ${name}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

/** The status line's text while it is showing ('' when dark). */
const statusLine = () => page.evaluate(() => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === 'StatusLine') {
            found = c;
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    return found && found.worldVisible && found.alpha > 0
        ? (found.children[0]?.text ?? '') : '';
});

/** Whether the local player's ship is cloaked, from the display world. */
const cloaked = () => page.evaluate(() => {
    const peerId = window.communicator?.uuid;
    for (const [, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            return (byName.CloakActive ?? byName.CloakActiveComponent)
                ?.active === true;
        }
    }
    return undefined;
});
const docked = () => page.evaluate(
    () => document.body.classList.contains('nova-docked'));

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
            if (await visible(button)) {
                await clickNamed(button);
                pressed = true;
            }
        }
        if (!pressed) {
            return;
        }
    }
}

const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

// A fresh pilot with the Wraith Cloaking Device.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.outfits = [...save.data.outfits.filter(([id]) => id !== 'nova:266'),
        ['nova:266', 1]];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), PLANET);
await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
    { timeout: 180000 });
await wait(4000);
await refuseOffers();
await clickNamed('Button:Leave', 6000);
await shot('space');

// Cloak, then `l` twice on the port the ship sits on.
await page.keyboard.press('KeyU');
await wait(2500);
check('cloaked', await cloaked() === true);
await page.keyboard.press('KeyL');
await wait(400);
const line1 = await statusLine();
check('first l refused', line1 === 'Disengage cloaking device first.', line1);
await shot('cloaked_l1');
await page.keyboard.press('KeyL');
await wait(3000);
const line2 = await statusLine();
check('second l refused', line2 === 'Disengage cloaking device first.'
    && !await docked(), line2);
check('still cloaked after l', await cloaked() === true);
await shot('cloaked_l2');

// `b` cloaked: nothing (no target selected, so decloaked it would say so).
await wait(8500); // the line goes dark
await page.keyboard.press('KeyB');
await wait(400);
const boardCloaked = await statusLine();
check('cloaked b says nothing', boardCloaked === '', boardCloaked);
await shot('cloaked_b');

// `y` cloaked: no channel.
await page.keyboard.press('KeyY');
await wait(1500);
const hailOpen = await visible('HailDialog');
check('cloaked y opens no channel', !hailOpen && await statusLine() === '');
await shot('cloaked_y');

// Decloak: the same `b` answers, and `l` `l` lands.
await page.keyboard.press('KeyU');
await wait(2500);
check('decloaked', await cloaked() === false);
await page.keyboard.press('KeyB');
await wait(400);
const boardLine = await statusLine();
check('decloaked b answers', boardLine === 'You have no ship targeted to board.',
    boardLine);
await shot('decloaked_b');
await page.keyboard.press('KeyL');
await wait(600);
await page.keyboard.press('KeyL');
await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
    { timeout: 30000 }).catch(() => undefined);
check('decloaked l l lands', await docked());
await wait(2000);
await shot('landed');

// `l` just after the cloaking `u` still lands (the device is fading in),
// and the ship takes off cloaked.
await refuseOffers();
await clickNamed('Button:Leave', 6000);
await page.keyboard.press('KeyL');
await wait(600);
await page.keyboard.press('KeyU');
await wait(150);
await page.keyboard.press('KeyL');
await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
    { timeout: 30000 }).catch(() => undefined);
check('l just after u lands', await docked());
await wait(2000);
await refuseOffers();
await clickNamed('Button:Leave', 6000);
check('takes off cloaked', await cloaked() === true);
await shot('took_off_cloaked');
await page.keyboard.press('KeyL');
await wait(400);
const line3 = await statusLine();
check('and is refused there', line3 === 'Disengage cloaking device first.',
    line3);

console.log(JSON.stringify({ results, errors }));
await browser.close();
process.exit(Object.values(results).every(Boolean) && errors.length === 0 ? 0 : 1);
