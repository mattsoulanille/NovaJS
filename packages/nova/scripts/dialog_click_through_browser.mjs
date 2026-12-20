/**
 * Headless-browser check that the click which closes a dialog does not
 * also reach the space behind it (Forgejo #363), with REAL mouse input
 * (puppeteer's page.mouse, i.e. CDP Input.dispatchMouseEvent: the browser
 * makes the pointer events itself, in its own order).
 *
 * tap_targeting.ts picks a ship (target it) or a planet (fly there and
 * land) under a click on the canvas. A dialog's button closes the dialog
 * before tap_targeting hears the release, so the same click used to act
 * on whatever was drawn behind the button.
 *
 * A fresh pilot flies until the planet PLANET (default: the stellar
 * nearest to where it starts) is drawn exactly behind the
 * button about to be clicked (the pick radius is 70 px), then:
 *
 *  1. hail dialog (Tab, `y`): Close Channel over the planet;
 *  2. player info (`p`): Done over the planet;
 *  3. an ordinary click on a ship still targets it, and an ordinary click
 *     on that planet still flies there and lands;
 *  4. spaceport: answers whatever offer popup comes up with its No
 *     or OK, clicks Leave; none of these clicks may reach space. (The
 *     spaceport covers the screen, so only Leave could: after lift-off
 *     the ship sits on PLANET, and nothing is behind the button unless
 *     another stellar happens to be.)
 *
 * Each step records the calls tap targeting makes: novaAutopilot.navigateTo
 * and the bridge's setTarget. A click on a dialog must make none.
 *
 *   PORT=<own server port> node scripts/dialog_click_through_browser.mjs
 *       [PLANET=nova:195] [OUT=<dir>]
 *   (a fresh pilot starts in one of several systems: give SYSTEM with
 *   PLANET, e.g. SYSTEM=nova:170 PLANET=nova:195)
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passed and the page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
/** The planet to park behind the buttons; set after boot if not given. */
let PLANET_UUID = process.env.PLANET ? `planet ${process.env.PLANET}` : undefined;
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** How close to the button's centre the planet must be parked (pick: 70). */
const PARK_TOLERANCE = 30;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-click-through-${process.pid}`),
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
    { path: path.join(OUT, `click_through_${name}.png`) });

const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

/** Centre of the first visible node named `name`, or undefined. */
const centreOf = name => page.evaluate(wanted => {
    let found;
    (function walk(c) {
        if (found || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        if (c.name === wanted) {
            found = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name);

/** A real click: move, press, hold a moment, release. */
async function realClick(at) {
    await page.mouse.move(at.x, at.y);
    await wait(80);
    await page.mouse.down();
    await wait(60);
    await page.mouse.up();
}

/**
 * Records what tap targeting asks for from here on. Wraps the live
 * objects, so it is re-applied after anything that may replace them.
 */
const record = () => page.evaluate(() => {
    window.clickThroughCalls = [];
    const autopilot = window.novaAutopilot;
    if (autopilot && !autopilot.clickThroughWrapped) {
        const navigateTo = autopilot.navigateTo;
        autopilot.navigateTo = function (...args) {
            window.clickThroughCalls.push(`navigateTo ${args[0]}`);
            return navigateTo.apply(this, args);
        };
        autopilot.clickThroughWrapped = true;
    }
    const bridge = window.novaClientState().system?.bridge;
    if (bridge && !bridge.clickThroughWrapped) {
        const setTarget = bridge.setTarget;
        bridge.setTarget = function (...args) {
            window.clickThroughCalls.push(`setTarget ${args[0]}`);
            return setTarget.apply(this, args);
        };
        bridge.clickThroughWrapped = true;
    }
});
const calls = () => page.evaluate(() => window.clickThroughCalls ?? []);

/** The player's ship, the planet and ships on screen, in screen terms. */
const scene = planetUuid => page.evaluate(wantedPlanet => {
    const peerId = window.communicator?.uuid;
    let mine, planet;
    const ships = [];
    for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        const m = byName.MovementState;
        if (!m) {
            continue;
        }
        const at = { uuid, x: m.position.x, y: m.position.y };
        if (byName.Ship && byName.ControlledBy?.peerId === peerId) {
            mine = { ...at, vx: m.velocity.x, vy: m.velocity.y,
                angle: m.rotation.angle };
        } else if (byName.Ship) {
            ships.push(at);
        } else if (uuid === wantedPlanet) {
            planet = at;
        }
    }
    // The camera keeps the player's ship at the centre of the viewport.
    let layer;
    (function walk(c) {
        if (layer) {
            return;
        }
        if (c.name === 'PlayerShipBaseLayer') {
            layer = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    const b = layer?.getBounds();
    const centre = b && b.width > 0
        ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : undefined;
    const onScreen = at => mine && centre ? {
        uuid: at.uuid,
        x: centre.x + at.x - mine.x,
        y: centre.y + at.y - mine.y,
    } : undefined;
    return {
        mine, centre,
        planet: planet && onScreen(planet),
        ships: ships.map(onScreen).filter(s => s),
    };
}, planetUuid);

const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

/** Holds a turn key until the ship faces `heading` (0 = up, clockwise). */
async function face(heading) {
    for (let i = 0; i < 400; i++) {
        const { mine } = await scene(PLANET_UUID);
        const error = wrapAngle(heading - mine.angle);
        if (Math.abs(error) < 0.06) {
            break;
        }
        const key = error > 0 ? 'ArrowRight' : 'ArrowLeft';
        await page.keyboard.down(key);
        await wait(Math.abs(error) > 0.4 ? 90 : 25);
        await page.keyboard.up(key);
        await wait(40);
    }
}

/** Brings the ship to rest: face backwards along its motion, then burn. */
async function stop() {
    for (let tries = 0; tries < 6; tries++) {
        let { mine } = await scene(PLANET_UUID);
        let speed = Math.hypot(mine.vx, mine.vy);
        if (speed < 2) {
            return;
        }
        await face(Math.atan2(-mine.vx, mine.vy));
        for (let i = 0; i < 200; i++) {
            await page.keyboard.down('ArrowUp');
            await wait(speed > 15 ? 60 : 20);
            await page.keyboard.up('ArrowUp');
            await wait(60);
            ({ mine } = await scene(PLANET_UUID));
            const now = Math.hypot(mine.vx, mine.vy);
            if (now < 2 || now > speed) {
                break;
            }
            speed = now;
        }
    }
}

/**
 * Flies the ship until PLANET is drawn at `at` on screen (within
 * PARK_TOLERANCE), at rest. Returns how far off it ended up.
 */
async function parkPlanetAt(at) {
    let off = Infinity;
    for (let hop = 0; hop < 12; hop++) {
        await stop();
        const { planet } = await scene(PLANET_UUID);
        // Moving the ship by d moves the planet's image by -d.
        const dx = planet.x - at.x;
        const dy = planet.y - at.y;
        off = Math.hypot(dx, dy);
        if (off <= PARK_TOLERANCE) {
            return off;
        }
        await face(Math.atan2(dx, -dy));
        // A short burn, a coast, and the stop at the top of the loop.
        await page.keyboard.down('ArrowUp');
        await wait(off > 150 ? 500 : 200);
        await page.keyboard.up('ArrowUp');
        for (let i = 0; i < 400; i++) {
            const now = await scene(PLANET_UUID);
            const speed = Math.hypot(now.mine.vx, now.mine.vy);
            const left = Math.hypot(now.planet.x - at.x, now.planet.y - at.y);
            // Turning round and burning takes about a second and a half.
            if (left < speed * 1.5 + 10 || left > off + 20) {
                break;
            }
            await wait(40);
        }
    }
    await stop();
    return off;
}

const docked = () => page.evaluate(
    () => document.body.classList.contains('nova-docked'));

/** Answers the spaceport's offer popups with real clicks; how many. */
async function answerOffers() {
    let popups = 0;
    for (let tries = 0; tries < 6; tries++) {
        let pressed = false;
        for (const button of ['Button:No', 'Button:OK', 'Button:Okay']) {
            const at = await centreOf('OfferPopup') && await centreOf(button);
            if (at) {
                await realClick(at);
                await wait(1500);
                pressed = true;
                popups++;
            }
        }
        if (!pressed) {
            break;
        }
    }
    return popups;
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

/**
 * Opens a dialog with `open`, parks the planet behind `button`, and
 * clicks the button. The click must close the dialog and do nothing else.
 */
async function closingClick(label, open, button, dialog) {
    // The button's place is the dialog's, not the ship's: read it once.
    await open();
    const at = await centreOf(button);
    if (!at) {
        check(`${label}: opened`, false, `no ${button}`);
        return;
    }
    await page.keyboard.press('Escape');
    await wait(800);
    const off = await parkPlanetAt(at);
    await open();
    const before = await scene(PLANET_UUID);
    const behind = Math.hypot(before.planet.x - at.x, before.planet.y - at.y);
    check(`${label}: the planet is behind ${button}`,
        await centreOf(dialog) !== undefined && behind <= 60,
        `${behind.toFixed(0)} px from the button's centre (parked ${
            off.toFixed(0)} px off)`);
    await shot(`${label}_open`);
    await record();
    await realClick(at);
    await wait(1200);
    const made = await calls();
    check(`${label}: the click closed the dialog`,
        await centreOf(dialog) === undefined);
    check(`${label}: and reached nothing behind it`, made.length === 0,
        JSON.stringify(made));
    await shot(`${label}_closed`);
    await page.evaluate(() => window.novaAutopilot.cancel());
    await wait(300);
    // When the click did get through to the planet, the ship (parked next
    // to it) may have landed already. Lift off so the next step can run.
    if (await docked()) {
        check(`${label}: and did not land the ship`, false);
        await wait(4000);
        await answerOffers();
        await realClick(await centreOf('Button:Leave'));
        await page.waitForFunction(
            () => window.novaClientState().kind === 'inSpace',
            { timeout: 60000 });
        await wait(3000);
    }
}

await boot(`http://localhost:${PORT}/?reset=1&mute=1${
    process.env.SYSTEM ? `&system=${process.env.SYSTEM}` : ''}&enter=1`);
PLANET_UUID ??= await page.evaluate(() => {
    const peerId = window.communicator?.uuid;
    let mine;
    const planets = [];
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        const at = byName.MovementState?.position;
        if (at && byName.Ship && byName.ControlledBy?.peerId === peerId) {
            mine = at;
        } else if (at && byName.Planet) {
            planets.push({ uuid, at });
        }
    }
    const distance = p => Math.hypot(p.at.x - mine.x, p.at.y - mine.y);
    return planets.sort((a, b) => distance(a) - distance(b))[0]?.uuid;
});
console.log(`planet: ${PLANET_UUID}`);
await shot('start');

// 1. The hail dialog.
await closingClick('hail', async () => {
    await page.keyboard.press('Tab');
    await wait(400);
    await page.keyboard.press('KeyY');
    await wait(1500);
}, 'Button:Close Channel', 'HailDialog');

// 2. Player info.
await closingClick('player info', async () => {
    await page.keyboard.press('KeyP');
    await wait(1500);
}, 'Button:Done', 'PlayerInfo');

// 3. Ordinary clicks still work: a ship, then the planet (which lands).
await stop();
{
    let clicked, made = [];
    for (let i = 0; i < 300 && made.length === 0; i++) {
        const now = await scene(PLANET_UUID);
        // On the game view, clear of the status bar and of the planet.
        clicked = now.ships.find(s => s.x > 60 && s.x < 1040
            && s.y > 40 && s.y < 740
            && Math.hypot(s.x - now.planet.x, s.y - now.planet.y) > 120);
        if (!clicked) {
            await wait(500);
            continue;
        }
        await record();
        await realClick(clicked);
        await wait(400);
        made = await calls();
    }
    check('an ordinary click on a ship targets it',
        made.length === 1 && made[0] === `setTarget ${clicked?.uuid}`,
        `${JSON.stringify(made)} for ${clicked?.uuid}`);
    await shot('ship_click');
}
{
    const { planet } = await scene(PLANET_UUID);
    await record();
    await realClick(planet);
    await wait(300);
    const made = await calls();
    check('an ordinary click on the planet flies there',
        made.length === 1 && made[0] === `navigateTo ${PLANET_UUID}`,
        JSON.stringify(made));
    await shot('planet_click');
}

// 4. The spaceport (that click lands there): offer popups, then Leave.
await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
    { timeout: 180000 }).catch(() => undefined);
check('and lands', await docked());
await wait(4000);
await record();
await shot('landed');
const popups = await answerOffers();
check(`the spaceport's offer popups (${popups}) reached nothing behind them`,
    (await calls()).length === 0, JSON.stringify(await calls()));
await shot('offers_answered');
const leave = await centreOf('Button:Leave');
check('the spaceport is open with a Leave button', leave !== undefined);
if (leave) {
    await record();
    await realClick(leave);
    await page.waitForFunction(
        () => !document.body.classList.contains('nova-docked')
            && window.novaClientState().kind === 'inSpace', { timeout: 60000 })
        .catch(() => undefined);
    await wait(3000);
    const state = await page.evaluate(() => window.novaClientState().kind);
    check('Leave lifts off', state === 'inSpace', state);
    check('and its click reached nothing behind it',
        (await calls()).length === 0, JSON.stringify(await calls()));
    await shot('left');
}

console.log(JSON.stringify({ results, errors }));
await browser.close();
process.exit(Object.values(results).every(Boolean) && errors.length === 0 ? 0 : 1);
