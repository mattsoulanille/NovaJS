/**
 * Headless-browser check of two "nothing is lost" fixes.
 *
 * PART 1, a lift-off that fails (issue #341). A fresh pilot (credits raised
 * through its save) lands on PLANET, hires a pilot at the bar, and hits
 * Leave while the page makes the player's own insertion reject (the
 * bridge's addEntity, for the player's uuid only). Before the fix the
 * launch was retried on every frame for ever with nothing on screen. Now:
 *   - it is tried three times, then the spaceport comes back up with a
 *     notice, the player still docked;
 *   - the hire is still pending on the hull, and a save taken then holds
 *     it (`pendingHires`);
 *   - no day has passed and no credit moved by the reopening;
 *   - with the bridge working again, Leave lifts off with the hire.
 *
 * PART 2, a pilot with no outfits (issue #419). The pilot's save is given
 * an empty outfit list and reopened: the ship has no outfits, not its
 * hull's stock ones.
 *
 * Screenshots go to OUT. Exits 0 when every check passed.
 *
 *   PORT=<own server port> node scripts/lift_off_failure_browser.mjs
 *       [SYSTEM=nova:185] [PLANET=nova:139] [OUT=<dir for screenshots>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave, readPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const PLANET = process.env.PLANET ?? 'nova:139';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = `http://localhost:${PORT}`;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-lift-off-${process.pid}`),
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
    { path: path.join(OUT, `lift_off_failure_${name}.png`) });
const checks = [];
function check(what, ok, detail = '') {
    checks.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? `  (${detail})` : ''}`);
}

/** The centre of the first visible node named `name` (under `within`). */
const find = (name, within) => page.evaluate((wanted, root) => {
    const walk = (c, inside) => {
        if (!c.worldVisible && c !== window.app.stage) {
            return undefined;
        }
        const nowInside = inside || root === undefined || c.name === root;
        if (nowInside && c.name === wanted) {
            return c;
        }
        for (const k of c.children ?? []) {
            const found = walk(k, nowInside);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    const found = walk(window.app.stage, false);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name, within);

async function click(name, within, pause = 1200) {
    const at = await find(name, within);
    if (!at) {
        throw new Error(`no visible ${name}${within ? ` in ${within}` : ''}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

/** Every visible text on the stage, joined. */
const allText = () => page.evaluate(() => {
    const out = [];
    const walk = c => {
        if (c !== window.app.stage && !c.worldVisible) {
            return;
        }
        if (typeof c.text === 'string' && c.text.length > 0) {
            out.push(c.text.replace(/\n/g, ' '));
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    };
    walk(window.app.stage);
    return out.join(' | ');
});

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaAutopilot,
    { timeout: 90000 });
    await wait(4000);
}

/** Refuses any offer (an arrival or a bar mission) sitting over the venue. */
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

/** The client's state and what the docked (or launching) hull holds. */
const docked = () => page.evaluate(() => {
    const state = window.novaClientState();
    const entity = state.launching ?? state.ship?.entity;
    const byName = {};
    for (const [component, value] of entity?.components ?? []) {
        byName[component.name] = value;
    }
    return {
        kind: state.kind,
        launching: state.launching !== undefined,
        dockedClass: document.body.classList.contains('nova-docked'),
        credits: byName.Credits?.credits ?? byName.CreditsComponent?.credits,
        date: byName.GameDate ?? byName.GameDateComponent,
        pendingHires: byName.PendingEscorts ?? [],
    };
});

/** The local player's ship and its escorts in the display world. */
const inSpace = () => page.evaluate(() => {
    const peer = window.communicator.uuid;
    let player;
    const ships = [];
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peer) {
            player = { uuid, outfits: [...(byName.OutfitsStateComponent ?? [])]
                .map(([id, { count }]) => [id, count]) };
        }
        ships.push({ uuid, escortOf: byName.PlayerEscort?.player });
    }
    return {
        player,
        escorts: ships.filter(s => player && s.escortOf === player.uuid).length,
    };
});

// ── Part 1: the lift-off that fails ──────────────────────────────────
await boot(`${ORIGIN}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
await editPilotSave(page, ORIGIN, save => {
    save.data.credits = 5_000_000;
});
await boot(`${ORIGIN}/?mute=1&enter=1`);
const stock = (await inSpace()).player?.outfits ?? [];
console.log('stock outfits of the starting hull:', JSON.stringify(stock));
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), PLANET);
await page.waitForFunction(
    () => document.body.classList.contains('nova-docked'), { timeout: 180000 });
await wait(4000);
await refuseOffers();

await click('Button:Bar');
await refuseOffers();
await click('Button:Hire Escort', 'Bar');
const tile = await page.evaluate(() => {
    let out;
    const walk = (c, inside) => {
        if (out || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        const nowInside = inside || c.name === 'HireEscortDialog';
        if (nowInside && c.name === 'ItemTileCaption') {
            const b = c.getBounds();
            out = { x: b.x + b.width / 2, y: b.y - 10,
                caption: c.children.map(t => t.text).join(' ') };
            return;
        }
        for (const k of c.children ?? []) {
            walk(k, nowInside);
        }
    };
    walk(window.app.stage, false);
    return out;
});
await page.mouse.click(tile.x, tile.y);
await wait(300);
await click('Button:Hire Escort', 'HireEscortDialog', 1500);
await refuseOffers();
if (await find('Button:Done', 'HireEscortDialog')) {
    await click('Button:Done', 'HireEscortDialog');
}
await page.keyboard.press('Escape');
await wait(1500);
const before = await docked();
console.log(`hired ${tile.caption}; docked:`, JSON.stringify(before));
check('the hire is pending on the docked hull',
    before.pendingHires.length === 1);
await shot('1_hired');

// The player's own insertion rejects from here on.
await page.evaluate(() => {
    const state = window.novaClientState();
    const bridge = state.system.bridge;
    const player = state.ship.uuid;
    const real = bridge.addEntity;
    window.__liftOff = { attempts: 0, restore: () => { bridge.addEntity = real; } };
    bridge.addEntity = function (uuid, entity) {
        if (uuid === player) {
            window.__liftOff.attempts++;
            return Promise.reject(
                new Error('TEST: the host refused the player entity'));
        }
        return real.call(this, uuid, entity);
    };
});
const pumpErrors = () => errors.filter(
    e => e.includes('Simulation frame pump error')).length;
const errorsBefore = errors.length;
const leftAt = Date.now();
await click('Button:Leave', undefined, 300);
let notice = false;
for (let i = 0; i < 120 && !notice; i++) {
    await wait(250);
    notice = (await allText()).includes('could not lift off');
}
const noticeAfterMs = Date.now() - leftAt;
await wait(1000);
await shot('2_notice');
const attempts = await page.evaluate(() => window.__liftOff.attempts);
const failed = await docked();
console.log(`after ${noticeAfterMs} ms: attempts ${attempts}, pump errors `
    + `${pumpErrors()}, docked:`, JSON.stringify(failed));
check('the spaceport came back up with the notice', notice,
    `${noticeAfterMs} ms after Leave`);
check('the launch was tried three times, not once a frame', attempts === 3,
    `${attempts} attempts`);
check('the pump logged the first two failures only', pumpErrors() === 2,
    `${pumpErrors()} pump errors`);
check('the player is docked again with no launch pending',
    failed.kind === 'landed' && !failed.launching && failed.dockedClass);
check('the hire is still pending', failed.pendingHires.length === 1);
// A further 3 s: nothing is retried behind the notice.
await wait(3000);
check('nothing is retried behind the notice',
    await page.evaluate(() => window.__liftOff.attempts) === 3);

// A save taken now holds the hire.
await page.evaluate(() => window.novaSaveNow());
const saved = await readPilotSave(page);
console.log('saved pendingHires:', JSON.stringify(saved?.data?.pendingHires));
check('the save holds the pending hire',
    saved?.data?.pendingHires?.length === 1);

for (const button of ['Button:Okay', 'Button:OK']) {
    if (await find(button)) {
        await click(button);
    }
}
await shot('3_spaceport_again');
const reopened = await docked();
check('the spaceport is back, the same day and the same credits as when '
    + 'the first Leave committed', reopened.kind === 'landed'
    && JSON.stringify(reopened.date) === JSON.stringify(failed.date)
    && reopened.credits === failed.credits,
JSON.stringify({ date: reopened.date, credits: reopened.credits }));
check('no day passed between the two Leaves',
    JSON.stringify(reopened.date) === JSON.stringify(before.date));

// The bridge works again: Leave lifts off, with the hire.
await page.evaluate(() => window.__liftOff.restore());
await click('Button:Leave', undefined, 300);
await page.waitForFunction(
    () => !document.body.classList.contains('nova-docked')
        && window.novaClientState().kind === 'inSpace', { timeout: 60000 });
await wait(5000);
const flying = await inSpace();
console.log('in space:', JSON.stringify(flying));
check('the ship lifted off', flying.player !== undefined);
check('the hired escort lifted off with it, once', flying.escorts === 1,
    `${flying.escorts} escort(s)`);
await shot('4_lifted_off');
const expectedErrors = errors.slice(errorsBefore).filter(e =>
    e.includes('Simulation frame pump error')
    || e.includes('The lift-off failed')
    || e.includes('TEST: the host refused'));
const otherErrors = errors.filter(e => !expectedErrors.includes(e));

// ── Part 2: a pilot with no outfits ──────────────────────────────────
await page.evaluate(() => window.novaSaveNow());
await editPilotSave(page, ORIGIN, save => {
    save.data.outfits = [];
    delete save.data.stockOutfits;
});
await boot(`${ORIGIN}/?mute=1&enter=1`);
const reopenedPilot = await inSpace();
console.log('reopened with outfits:',
    JSON.stringify(reopenedPilot.player?.outfits));
check('the starting hull has stock outfits to lose', stock.length > 0,
    `${stock.length} kinds`);
check('a pilot saved with no outfits reopens with none',
    reopenedPilot.player?.outfits.length === 0);
await page.keyboard.press('p');
await wait(2000);
await shot('5_no_outfits_player_info');

console.log(otherErrors.length
    ? `unexpected page errors:\n  ${otherErrors.join('\n  ')}`
    : 'no unexpected page errors');
await browser.close();
process.exit(checks.every(Boolean) && otherErrors.length === 0 ? 0 : 1);
