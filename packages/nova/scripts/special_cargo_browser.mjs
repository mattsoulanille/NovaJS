/**
 * Headless-browser check of the status bar's "Special:" line for a mission
 * whose cargo weighs nothing (Matthew, 2026-11-28, on the Wild Geese intro
 * from Sol: the pane read "Med: 390 Free: 0" with no "Special: Michaleen").
 *
 * A fresh Shuttle pilot in sÿst nova:128 (Port Kane), then its save
 * rewritten to carry a FULL hold of
 * Medical Supplies and the stock mïsn 634 "Take Michaleen to New Ireland;
 * Wild Geese 1" as accepted (CargoType 53 "*Michaleen Houge", CargoQty 0,
 * PickupMode 0), exactly the record mission_accept_offer.ts writes. The
 * page is reloaded into flight and the cargo pane's PIXI texts are read
 * back (and screenshotted): it must show "Special:" / "Michaleen" with
 * "Med:" and "Free: 0". Then it lands on the nearest port and reads the
 * docked pane, and accepts the landing's job offer if there is one (the
 * tutorial's 0-ton "*Barry Fletcher": the pane then reads "Multiple").
 *
 *   PORT=<own server port> node scripts/special_cargo_browser.mjs [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exit 0 when both readouts name Michaleen and the page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? os.tmpdir();
const SHIP = process.env.SHIP ?? 'nova:128';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-special-cargo-${process.pid}`),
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
async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(5000);
}

/** The visible PIXI texts of the cargo pane, top to bottom, left to right. */
function cargoPane() {
    return page.evaluate(() => {
        const texts = [];
        const walk = (node, visible) => {
            const shown = visible && node.visible !== false;
            if (node.text !== undefined && shown) {
                const b = node.getBounds();
                texts.push({ text: node.text, x: Math.round(b.x),
                    y: Math.round(b.y) });
            }
            for (const child of node.children ?? []) {
                walk(child, shown);
            }
        };
        walk(window.app.stage, true);
        const credits = texts.find(t => t.text === 'Credits:');
        if (!credits) {
            return null;
        }
        // The pane: the texts in the status bar's column from four rows
        // above "Credits:" down to its value.
        return texts.filter(t => t.x >= credits.x - 120
            && t.y >= credits.y - 90 && t.y <= credits.y + 30)
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map(t => t.text);
    });
}

await boot(`http://localhost:${PORT}/?reset=1&mute=1&ship=${SHIP}`
    + '&system=nova:128&enter=1');
const empty = await cargoPane();
console.log('empty hold', JSON.stringify(empty));
const capacity = Number(empty[empty.indexOf('Free:') + 1]);
if (!(capacity > 0)) {
    throw new Error(`no cargo capacity read: ${JSON.stringify(empty)}`);
}
const edited = await page.evaluate(capacity => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.cargo = [['cargo:2', capacity]];
    save.data.missions = [['nova:634', {
        id: 'nova:634', acceptedDay: 0, acceptedAt: 'nova:128',
        travelPlanet: null, returnPlanet: 'nova:139',
        cargoType: 53, cargoQty: 0, cargoLoaded: true, travelDone: false,
        deadlineDay: null,
    }]];
    return JSON.stringify(save);
}, capacity);
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
const flying = await cargoPane();
console.log('in flight', JSON.stringify(flying));
await page.screenshot({ path: path.join(OUT, 'special_cargo_flight.png') });

// Land on the nearest landable stellar and read the docked pane.
const planet = await page.evaluate(() => {
    let ship;
    const planets = [];
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if ('ShipControl' in byName && byName.MovementState) {
            ship = byName.MovementState.position;
        }
        if (byName.Planet && byName.PlanetData?.flags?.canLand
            && !byName.PlanetData.gate) {
            planets.push({ uuid, position: byName.PlanetData.position });
        }
    }
    const dist = p => ship ? Math.hypot(p.position[0] - ship.x,
        p.position[1] - ship.y) : 0;
    planets.sort((a, b) => dist(a) - dist(b));
    return planets[0]?.uuid;
});
await page.evaluate(u => window.novaAutopilot.navigateTo(u), planet);
await page.waitForFunction(() => window.novaClientState?.().kind === 'landed',
    { timeout: 180000, polling: 100 });
await wait(4000);
const docked = await cargoPane();
console.log('docked', JSON.stringify(docked));
await page.screenshot({ path: path.join(OUT, 'special_cargo_docked.png') });

// The real accept path, when the landing offers a job (a fresh pilot
// landing at Port Kane is offered the tutorial's "Head to Sol",
// stock mïsn 251: 0 t of "*Barry Fletcher", STR# 4002 "Barry"): press its
// accepting button and read the pane again. Informational.
const offered = await page.evaluate(() => {
    const find = (node, pred, out = []) => {
        if (!node || !node.visible) {
            return out;
        }
        if (pred(node)) {
            out.push(node);
        }
        for (const child of node.children ?? []) {
            find(child, pred, out);
        }
        return out;
    };
    const popups = find(window.app.stage,
        n => n.name === 'OfferPopup' && n.worldVisible);
    if (popups.length === 0) {
        return undefined;
    }
    const buttons = find(popups[popups.length - 1],
        n => typeof n.name === 'string' && n.name.startsWith('Button:'));
    const accept = buttons.find(b => ['Button:Yes', 'Button:Accept']
        .includes(b.name));
    const bounds = accept?.getBounds();
    return { labels: buttons.map(b => b.name), at: bounds && {
        x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } };
});
console.log('landing offer', JSON.stringify(offered ?? null));
if (offered?.at) {
    await page.mouse.click(offered.at.x, offered.at.y);
    await wait(3000);
    console.log('after accepting it', JSON.stringify(await cargoPane()));
    await page.screenshot({
        path: path.join(OUT, 'special_cargo_accepted.png') });
}
await browser.close();

const names = pane => pane !== null && pane.includes('Special:')
    && pane.includes('Michaleen') && pane.includes('Med:');
const ok = names(flying) && names(docked) && errors.length === 0;
console.log(JSON.stringify({ ok, errors }));
process.exit(ok ? 0 : 1);
