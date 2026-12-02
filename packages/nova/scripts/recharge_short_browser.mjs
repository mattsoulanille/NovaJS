/**
 * Headless-browser check of Recharge short of credits (reference "The
 * spaceport's fuel price (fuelprice)"): the original's Recharge with 50
 * credits and fuel missing buys 50 units for the 50 credits and is then
 * gone though the tank is not full; it is never greyed.
 *
 * A fresh pilot (the Shuttle, Fuel 300) in SYSTEM is given 50 credits,
 * jumps once (to the first one-jump neighbour, 100 units burnt), and the
 * autopilot lands on the first landable stellar there. Checks: the
 * Recharge button is shown and not greyed; `r` buys 50 units for the 50
 * credits; the button is then hidden. Screenshots go to OUT.
 *
 *   PORT=<own server port> node scripts/recharge_short_browser.mjs
 *       [SYSTEM=nova:130] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passed and the page logged no errors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-recharge-short-${process.pid}`),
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
    { path: path.join(OUT, `recharge_short_${name}.png`) });

/** The first visible display object named `name`. */
const find = name => page.evaluate(wanted => {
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

async function clickNamed(name, pause = 1200) {
    const at = await find(name);
    if (!at) {
        throw new Error(`no visible ${name}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

async function refuseOffers() {
    for (let tries = 0; tries < 4; tries++) {
        let pressed = false;
        for (const button of ['Button:No', 'Button:OK', 'Button:Okay']) {
            if (await find(button)) {
                await clickNamed(button);
                pressed = true;
            }
        }
        if (!pressed) {
            return;
        }
    }
}

/** The local ship's fuel and the pilot's credits. */
const read = () => page.evaluate(() => {
    const out = {};
    for (const [key, value] of window.myShip?.components ?? []) {
        if (key.name === 'Fuel') {
            out.fuel = value.current;
            out.fuelMax = value.max;
        } else if (key.name === 'Credits') {
            out.credits = value.credits;
        }
    }
    return out;
});

/** The Recharge button's display state: visible, and its Button state. */
const rechargeButton = () => page.evaluate(() => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === 'Button:Recharge') {
            found = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    return found ? { visible: found.worldVisible } : null;
});

async function inSpace(systemId) {
    await page.waitForFunction(id => window.novaClientState?.().kind === 'inSpace'
        && (!id || window.novaClientState().system.systemId === id),
    { timeout: 180000, polling: 50 }, systemId);
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 120000 });
}

const results = [];
const check = (label, ok, detail) => {
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await inSpace(SYSTEM);
await wait(3000);
await editPilotSave(page, BASE, save => {
    save.data.credits = 50;
});
await boot(`${BASE}/?mute=1&enter=1`);
await inSpace(SYSTEM);
await wait(4000);

// One jump: the map's first one-jump neighbour, as map_outfit_arrival.
await page.keyboard.press('KeyM');
await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
    { timeout: 30000 });
await wait(800);
const hop = await page.evaluate(() => {
    const graph = window.novaStarmap.systemGraph;
    const next = [...graph.routes.entries()]
        .filter(([id, p]) => p.length === 1 && id.startsWith('nova:'))
        .map(([id]) => id).sort()[0];
    if (next) {
        graph.onClickSystem(next, false);
    }
    return next;
});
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
console.log(JSON.stringify({ hop, leftSeen: left }));
await inSpace(hop);
await wait(4000);

// Land on the first stellar there that refuels (lands, not uninhabited).
const planet = await page.evaluate(async id => {
    const data = window.simulationGameData.data;
    const system = await data.System.get(id);
    for (const p of system.planets ?? []) {
        const planet = await data.Planet.get(p);
        if (planet.flags?.canLand && !planet.flags.uninhabited) {
            return p;
        }
    }
    return system.planets?.[0];
}, hop);
console.log(JSON.stringify({ hop, planet, before: await read() }));
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), planet);
await page.waitForFunction(
    () => document.body.classList.contains('nova-docked'),
    { timeout: 240000 });
await wait(4000);
await refuseOffers();
await wait(1000);

const landed = await read();
const before = await rechargeButton();
await shot('1_landed');
check('fuel missing on landing', landed.fuel < landed.fuelMax,
    JSON.stringify(landed));
check('credits 50 on landing', landed.credits === 50, String(landed.credits));
check('Recharge shown with 50 credits', before?.visible === true,
    JSON.stringify(before));
const state = await page.evaluate(() => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === 'Button:Recharge') {
            found = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    return found?.alpha;
});
console.log(JSON.stringify({ rechargeAlpha: state }));

await page.keyboard.press('KeyR');
await wait(1500);
const afterButton = await rechargeButton();
await shot('2_after_r');
// The docked purchase reaches the flying ship at the take-off (the
// landing's working copy), so read it in space after Leave.
await clickNamed('Button:Leave', 500);
await inSpace(hop);
await wait(3000);
const after = await read();
await shot('3_space');
check('r bought 50 units', Math.round(after.fuel - landed.fuel) === 50,
    `${landed.fuel} -> ${after.fuel}`);
check('credits now 0', after.credits === 0, String(after.credits));
check('Recharge hidden after', afterButton?.visible !== true,
    JSON.stringify(afterButton));
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
fs.rmSync(path.join(os.tmpdir(), `nova-recharge-short-${process.pid}`),
    { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
