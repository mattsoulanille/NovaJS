/**
 * Headless-browser check of landing on an UNINHABITED planet (reference
 * "Landing on an uninhabited planet (uninhab)"), on stock data: in Horizon
 * (nova:161), Greenwich (nova:185) is a port and its moons Chronos
 * (nova:186) and Hourglass (nova:187) are uninhabited (spöb Flags 0x21);
 * next door, Spica (nova:172 in nova:144) is too.
 *
 *  1. A fresh pilot in Horizon lands on Hourglass by the landing
 *     autopilot: its spaceport shows Leave and nothing else (no Mission
 *     BBS), and the Mission BBS (`n`), bar (`b`) and Recharge (`r`) keys
 *     do nothing.
 *  2. Leave, the nav cleared, `l` on the moon: the FIRST press lands, with
 *     no traffic-control line.
 *  3. Leave, jump to Spica: the press that selects Spica from the arrival
 *     says "You're too far away to land on this planet.", never "...
 *     traffic control reads you. Begin initial approach.".
 *  4. Land on Spica with the tank short a jump: no Recharge, `r` buys
 *     nothing.
 *  5. The control: back in Horizon, Greenwich's spaceport has its Mission
 *     BBS and its Recharge.
 *
 *   PORT=<own server port> node scripts/uninhabited_landing_browser.mjs
 *       [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running
 *   on STOCK data: NOVA_DATA_PATH at a folder holding a `Nova Files`
 *   symlink and an empty `Plug-ins`)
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
const SYSTEM = 'nova:161';
const GREENWICH = 'nova:185';
const HOURGLASS = 'nova:187';
const SPICA_SYSTEM = 'nova:144';
const SPICA = 'nova:172';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-uninhab-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `uninhab_${name}.png`) });

/** Whether a node named `name` is visible. */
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

/** Every visible node whose name starts with `Button:`. */
const visibleButtons = () => page.evaluate(() => {
    const out = [];
    const walk = c => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        if (typeof c.name === 'string' && c.name.startsWith('Button:')) {
            out.push(c.name.slice('Button:'.length));
        }
        (c.children ?? []).forEach(walk);
    };
    walk(window.app.stage);
    return out;
});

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

/** The local ship's fuel (window.myShip: docked too) and the selected
 * stellar. */
const playerState = () => page.evaluate(() => {
    const out = {};
    for (const [key, value] of window.myShip?.components ?? []) {
        if (key.name === 'Fuel') {
            out.fuel = value.current;
            out.fuelMax = value.max;
        }
    }
    // The selection, off the local ship in the display world.
    const peerId = window.communicator?.uuid;
    for (const [, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            out.target = byName.PlanetTargetComponent?.target;
        }
    }
    return out;
});
const docked = () => page.evaluate(
    () => document.body.classList.contains('nova-docked'));

async function inSpace(systemId) {
    await page.waitForFunction(id => window.novaClientState?.().kind === 'inSpace'
        && (!id || window.novaClientState().system.systemId === id),
    { timeout: 180000, polling: 50 }, systemId);
}

/** Routes the map to the neighbouring `systemId`, flies out and jumps. */
async function jumpTo(systemId) {
    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(800);
    await page.evaluate(id => window.novaStarmap.systemGraph
        .onClickSystem(id, false), systemId);
    await wait(300);
    await page.keyboard.press('Escape');
    await wait(500);
    await page.keyboard.down('ArrowUp');
    await wait(2500);
    await page.keyboard.up('ArrowUp');
    let left = false;
    for (let attempt = 0; attempt < 6 && !left; attempt++) {
        await page.keyboard.down('KeyJ');
        try {
            await page.waitForFunction(
                () => window.novaClientState?.().kind !== 'inSpace',
                { timeout: 8000, polling: 20 });
            left = true;
        } catch {
            await page.keyboard.up('KeyJ');
            await page.keyboard.down('ArrowUp');
            await wait(1500);
            await page.keyboard.up('ArrowUp');
        }
    }
    await page.keyboard.up('KeyJ');
    await inSpace(systemId);
}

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

/** Polls `test` every 50 ms for up to `ms`; true once it held. */
async function within(ms, test) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await test()) {
            return true;
        }
        await wait(50);
    }
    return false;
}

const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

// 1. A fresh pilot in Horizon lands on Hourglass.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
    HOURGLASS);
check('autopilot lands on Hourglass', await within(180000, docked));
await wait(4000);
await refuseOffers();
await shot('1_hourglass_spaceport');
const hourglassButtons = await visibleButtons();
check('Hourglass shows only Leave',
    JSON.stringify(hourglassButtons) === '["Leave"]',
    JSON.stringify(hourglassButtons));
for (const key of ['KeyN', 'KeyB', 'KeyR']) {
    await page.keyboard.press(key);
    await wait(1200);
}
const afterKeys = await visibleButtons();
check('n / b / r open nothing', JSON.stringify(afterKeys) === '["Leave"]',
    JSON.stringify(afterKeys));

// 2. Leave, clear the nav, `l` on the moon: the first press lands.
await clickNamed('Button:Leave', 6000);
await shot('2_hourglass_space');
await page.keyboard.press('Backquote');
await wait(300);
await page.keyboard.press('KeyL');
const lines = new Set();
const landedAtOnce = await within(4000, async () => {
    const line = await statusLine();
    if (line) {
        lines.add(line);
    }
    return docked();
});
check('first l lands on the moon', landedAtOnce);
check('no traffic-control line', ![...lines].some(l =>
    /traffic control|Begin initial approach|cleared to land/i.test(l)),
JSON.stringify([...lines]));
await wait(3000);
await refuseOffers();
await shot('2_hourglass_relanded');

// 3. Leave, jump to Spica, `l` from the arrival.
await clickNamed('Button:Leave', 6000);
await jumpTo(SPICA_SYSTEM);
// At once, from the arrival far out (later the ship coasts onto Spica,
// where the press says "too fast", as the original's did).
await page.keyboard.press('Backquote');
await wait(100);
await page.keyboard.press('KeyL');
await wait(400);
const farLine = await statusLine();
const far = await playerState();
await shot('3_spica_far_l');
check('the far l selects Spica', far.target === `planet ${SPICA}`,
    String(far.target));
check('and says only too far',
    farLine === 'You\'re too far away to land on this planet.', farLine);
await page.keyboard.press('KeyL');
await wait(400);
const farLine2 = await statusLine();
check('a second far l too', farLine2
    === 'You\'re too far away to land on this planet.', farLine2);

// 4. Land on Spica, a jump short of a full tank.
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
    SPICA);
check('autopilot lands on Spica', await within(180000, docked));
await wait(4000);
await refuseOffers();
const spicaFuel = await playerState();
await shot('4_spica_spaceport');
check('tank short', spicaFuel.fuel < spicaFuel.fuelMax,
    JSON.stringify(spicaFuel));
const spicaButtons = await visibleButtons();
check('Spica shows only Leave (no Recharge)',
    JSON.stringify(spicaButtons) === '["Leave"]', JSON.stringify(spicaButtons));
await page.keyboard.press('KeyR');
await wait(1200);
check('r buys no fuel', (await playerState()).fuel === spicaFuel.fuel,
    String((await playerState()).fuel));

// 5. The control: Greenwich has its Mission BBS and its Recharge.
await clickNamed('Button:Leave', 6000);
await jumpTo(SYSTEM);
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
    GREENWICH);
check('autopilot lands on Greenwich', await within(180000, docked));
await wait(4000);
await refuseOffers();
await shot('5_greenwich_spaceport');
const greenwichButtons = await visibleButtons();
check('Greenwich has its Mission BBS and Recharge',
    greenwichButtons.includes('Mission BBS')
    && greenwichButtons.includes('Recharge'), JSON.stringify(greenwichButtons));

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
process.exit(Object.values(results).every(Boolean) ? 0 : 1);
