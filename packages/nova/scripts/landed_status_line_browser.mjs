/**
 * Headless-browser check of the status line across a landing (reference
 * "The status line while landed (landedline)"): the clearance line is gone
 * the moment the spaceport opens and nothing is drawn at the bottom left
 * while landed (the status bar stays); the Leave says "<lead> <stellar> on
 * <date>." for about 4.4 s, then the line is empty; a second `l` `l`
 * landing (from the pad, with the clearance line fresh) clears it again.
 *
 * A fresh pilot autopilots to PLANET (default New Ireland, nova:139, in
 * nova:185) and lands. Screenshots go to OUT.
 *
 *   PORT=<own server port> node scripts/landed_status_line_browser.mjs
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
    userDataDir: path.join(os.tmpdir(), `nova-landed-line-${process.pid}`),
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
const shot = name => page.screenshot(
    { path: path.join(OUT, `landed_line_${name}.png`) });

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
const docked = () => page.evaluate(
    () => document.body.classList.contains('nova-docked'));
const untilDocked = (timeout) => page.waitForFunction(
    () => document.body.classList.contains('nova-docked'),
    { timeout, polling: 'raf' });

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
const TAKE_OFF = /^(Launching from|Blasting off from|Taking off from|Leaving|Departing) .+ on \w+ \d+(st|nd|rd|th), \d+.*\.$/;

await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);

// 1. Autopilot down: the clearance line is up on the approach.
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), PLANET);
let approachLine = '';
for (let i = 0; i < 1800 && !await docked(); i++) {
    const line = await statusLine();
    if (/cleared to land|Cleared to land/.test(line)) {
        approachLine = line;
    }
    await wait(100);
}
check('clearance line on the approach', approachLine !== '', approachLine);
check('landed', await docked());
const atLanding = await statusLine();
check('no status line the moment the spaceport opens', atLanding === '',
    atLanding);
await wait(1500);
await shot('1_landed');
check('status bar drawn while landed', await visible('StatusBar'));
await refuseOffers();
await wait(3000);
const landedLate = await statusLine();
check('still none later in the spaceport', landedLate === '', landedLate);

// 2. Leave: the take-off line, about 4.4 s.
await clickNamed('Button:Leave', 600);
const takeOff = await statusLine();
check('take-off line', TAKE_OFF.test(takeOff), takeOff);
await shot('2_takeoff');
await wait(4500);
const afterTakeOff = await statusLine();
check('take-off line gone after ~4.4 s', afterTakeOff === '', afterTakeOff);
await shot('3_after_takeoff');

// 3. `l` `l` from the pad: the clearance line is fresh at the touch-down.
await page.keyboard.press('KeyL');
await wait(600);
const clearance = await statusLine();
check('second clearance line', clearance !== '', clearance);
await page.keyboard.press('KeyL');
await untilDocked(30000).catch(() => undefined);
const atSecondLanding = await statusLine();
check('second landing clears it at once', await docked()
    && atSecondLanding === '', atSecondLanding);
await wait(1500);
await shot('4_landed_again');
await refuseOffers();
await clickNamed('Button:Leave', 600);
const takeOff2 = await statusLine();
check('second take-off line', TAKE_OFF.test(takeOff2), takeOff2);

console.log(JSON.stringify({ results, errors }));
await browser.close();
process.exit(Object.values(results).every(Boolean) && errors.length === 0 ? 0 : 1);
