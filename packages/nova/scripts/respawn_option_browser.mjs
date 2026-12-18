/**
 * Headless-browser check of "Respawn after death" (enhancements.ts
 * `enhRespawn`; client/player_death.ts), both ways, through the real UI:
 *
 *   1. New Pilot, land and take off (a departure), self-destruct with the
 *      toggle ON (the default): the ship respawns, the game goes on.
 *   2. Escape, Preferences > NovaJS Enhancements..., untick "Respawn after
 *      death", OK, OK. Open Pilot, Enter Ship, land and take off again,
 *      fly away for a periodic save, then self-destruct with an OBSERVER
 *      peer in the same room (a second browser, `?system=`): "Ship
 *      destroyed.", the ship leaves both worlds when its explosion ends,
 *      the view holds, and about 5 s later the title has NO pilot loaded
 *      and "<pilot> has been killed"; the observer no longer sees the dead
 *      player's ship and stays in sync.
 *   3. Enter Ship (`e`) on that title does nothing; a reload keeps the
 *      title without a pilot ("No Pilot File Loaded"); Open Pilot loads the pilot again and Enter Ship puts it
 *      back at its last departure (by the planet it lifted off from), not
 *      where it died.
 *
 * Exits 0 when every check passed and the pages logged no errors.
 *
 *   PORT=<own server port> node scripts/respawn_option_browser.mjs [OUT=<screenshot dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT (your own server)');
}
const OUT = process.argv[2] ?? process.env.OUT ?? os.tmpdir();
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));
const BASE = `http://localhost:${PORT}`;

async function launch(tag) {
    return puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), `nova-respawn-${tag}-`)),
    });
}

const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
function watchErrors(page, tag) {
    page.on('pageerror', e => errors.push(`${tag}: ${String(e).slice(0, 300)}`));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(`${tag}: ${m.text().slice(0, 300)}`);
        }
    });
}

const browser = await launch('a');
let observerBrowser;
const page = await browser.newPage();
watchErrors(page, 'player');

const kind = (p = page) => p.evaluate(() => window.novaClientState?.().kind);
async function waitKind(kinds, timeout = 180000, p = page) {
    await p.waitForFunction(k => k.includes(window.novaClientState?.().kind),
        { timeout, polling: 50 }, kinds);
}
async function settleInSpace() {
    await waitKind(['inSpace']);
    await wait(4000);
}
const shot = name => page.screenshot({ path: path.join(OUT, `${name}.png`) });

/** The local player's ship in the display world: uuid, position, armor,
 * teleports, and whether it carries the NoRespawn marker. */
function localShip() {
    for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ShipControl !== undefined || 'ShipControl' in byName) {
            return {
                uuid,
                x: byName.MovementState?.position.x,
                y: byName.MovementState?.position.y,
                armor: byName.Armor ? [byName.Armor.current, byName.Armor.max] : null,
                teleports: byName.MovementState?.teleportCount ?? 0,
                noRespawn: 'NoRespawn' in byName,
            };
        }
    }
    return null;
}

/** The nearest landable stellar (uuid and position). */
function nearestLandable() {
    const world = window.displayWorld;
    let ship;
    const planets = [];
    for (const [uuid, entity] of world.entities) {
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
    return planets[0];
}

/** Lands on the nearest stellar and takes off again (a departure
 * checkpoint); resolves the stellar's position. */
async function landAndDepart() {
    const planet = await page.evaluate(nearestLandable);
    if (!planet) {
        throw new Error('No landable stellar in the start system');
    }
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), planet.uuid);
    await waitKind(['landed']);
    await wait(3000);
    for (let i = 0; i < 6 && (await kind()) === 'landed'; i++) {
        await page.keyboard.press('Enter');
        await wait(700);
        await page.keyboard.press('l');
        await wait(1500);
    }
    await settleInSpace();
    return planet.position;
}

async function selfDestruct() {
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Minus');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
}

const statusLine = () => page.evaluate(() => {
    // The status line's text, wherever the display draws it.
    const texts = [];
    const visit = (o) => {
        if (o.text !== undefined && typeof o.text === 'string' && o.visible
            && o.worldVisible) {
            texts.push(o.text);
        }
        for (const c of o.children ?? []) {
            visit(c);
        }
    };
    visit(window.app.stage);
    return texts.filter(t => /destroyed/i.test(t));
});

try {
    await page.goto(`${BASE}/?mute=1&nointro`, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.novaTitle && window.app, { timeout: 120000 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await waitKind(['title']);
    await wait(1500);

    // ── 1. Respawn ON (the default) ───────────────────────────────────
    check(await page.evaluate(() => window.novaSettings.enhancements.enhRespawn) === true,
        'Respawn after death defaults ON');
    await page.keyboard.press('n');
    await page.waitForFunction(() => window.novaClientState?.().dialog === 'newPilot',
        { timeout: 10000, polling: 50 });
    await wait(500);
    await page.keyboard.press('Enter');
    await settleInSpace();
    await landAndDepart();
    const before = await page.evaluate(localShip);
    check(before && !before.noRespawn, 'ON: the inserted ship has no NoRespawn marker');
    await selfDestruct();
    await wait(1200);
    const onLines = await statusLine();
    await shot('1_on_destroyed');
    check(onLines.includes('Ship destroyed.'),
        `ON: "Ship destroyed." on the status line (${JSON.stringify(onLines)})`);
    await wait(7000);
    const after = await page.evaluate(localShip);
    await shot('1_on_respawned');
    check((await kind()) === 'inSpace' && after !== null
        && after.uuid === before.uuid && after.teleports > before.teleports
        && after.armor[0] === after.armor[1],
    `ON: respawned in flight at full armor (${JSON.stringify(after)})`);

    // ── 2. Respawn OFF ────────────────────────────────────────────────
    await page.keyboard.press('Escape');
    await waitKind(['title'], 60000);
    await wait(1500);
    await page.keyboard.press('p');
    await page.waitForSelector('[data-testid="prefs-enhancements"]', { timeout: 10000 });
    await page.click('[data-testid="prefs-enhancements"]');
    await page.waitForSelector('[data-testid="enh-enhRespawn"]', { timeout: 10000 });
    await page.click('[data-testid="enh-enhRespawn"]');
    await shot('2_enhancements_sheet');
    await page.click('[data-testid="enh-ok"]');
    await wait(300);
    await page.click('[data-testid="prefs-ok"]');
    await wait(500);
    check(await page.evaluate(() => window.novaSettings.enhancements.enhRespawn) === false,
        'OFF: the toggle is saved with the pilot');

    await page.keyboard.press('o');
    await page.waitForSelector('[data-testid="open-pilot-open"]', { timeout: 10000 });
    await wait(500);
    await page.click('[data-testid="open-pilot-open"]');
    await waitKind(['title']);
    await wait(1000);
    await page.keyboard.press('e');
    await settleInSpace();
    const pad = await landAndDepart();
    const departed = await page.evaluate(localShip);
    check(departed?.noRespawn === true, 'OFF: the inserted ship carries NoRespawn');
    const systemId = await page.evaluate(() => window.novaClientState().system.systemId);

    // The observer peer: a second browser straight into the same system.
    observerBrowser = await launch('b');
    const observer = await observerBrowser.newPage();
    watchErrors(observer, 'observer');
    await observer.goto(`${BASE}/?mute=1&system=${encodeURIComponent(systemId)}`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    await waitKind(['inSpace'], 180000, observer);
    await wait(5000);
    const sees = uuid => observer.evaluate(u => window.displayWorld?.entities.has(u), uuid);
    check(await sees(departed.uuid), 'observer sees the player\'s ship');

    // Fly away from the pad, past a periodic save (every 10 s).
    await page.keyboard.down('ArrowUp');
    await wait(4000);
    await page.keyboard.up('ArrowUp');
    await wait(11000);
    const deathSpot = await page.evaluate(localShip);
    const padDistance = p => Math.hypot(p.x - pad[0], p.y - pad[1]);
    console.log(`  died ${Math.round(padDistance(deathSpot))} px from the pad`);

    await selfDestruct();
    const t0 = Date.now();
    await wait(1200);
    const offLines = await statusLine();
    await shot('2_off_destroyed');
    check(offLines.includes('Ship destroyed.'),
        `OFF: "Ship destroyed." on the status line (${JSON.stringify(offLines)})`);
    // The explosion ends, the ship leaves the world, the view holds.
    await page.waitForFunction(() => {
        for (const [, e] of window.displayWorld?.entities ?? []) {
            for (const [c] of e.components) {
                if (c.name === 'ShipControl') {
                    return false;
                }
            }
        }
        return true;
    }, { timeout: 30000, polling: 50 });
    const tGone = Date.now() - t0;
    await wait(1500);
    await shot('2_off_hold');
    check((await kind()) === 'inSpace', `OFF: the view holds in space after the ship is gone (${tGone} ms after the hit)`);
    check(!(await sees(departed.uuid)), 'observer: the dead player\'s ship left its world too');
    await waitKind(['title'], 30000);
    const tTitle = Date.now() - t0;
    console.log(`  ship gone ${tGone} ms, title ${tTitle} ms after the hit`);
    check(tTitle - tGone >= 4000 && tTitle - tGone <= 7000,
        `OFF: the title about 5 s after the death (${tTitle - tGone} ms)`);
    await wait(2000);
    await shot('2_off_title_killed');
    const titleState = await page.evaluate(() => ({
        line: window.novaTitle.noPilotLine,
        left: window.novaTitle.leftStatus.text,
        right: window.novaTitle.rightStatus.text,
    }));
    const pilotName = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('novajs:pilots') ?? 'null')?.pilots?.[0]?.name ?? null);
    check(/ has been killed$/.test(titleState.line) && titleState.left === ''
        && titleState.right === '',
    `OFF: the title has no pilot loaded and "${titleState.line}" (${pilotName})`);
    const observerKind = await kind(observer);
    check(observerKind === 'inSpace', `observer still flying (${observerKind})`);
    await observer.screenshot({ path: path.join(OUT, '2_observer.png') });

    // ── 3. No pilot loaded; reopen ─────────────────────────────────────
    await page.keyboard.press('e');
    await wait(2500);
    check((await kind()) === 'title', 'Enter Ship with no pilot loaded does nothing');

    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => window.novaTitle && window.app, { timeout: 120000 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await waitKind(['title']);
    await wait(2000);
    const reloaded = await page.evaluate(() => ({
        line: window.novaTitle.noPilotLine, left: window.novaTitle.leftStatus.text,
    }));
    await shot('3_reloaded');
    check(reloaded.left === '' && reloaded.line === 'No Pilot File Loaded',
        `after a reload still no pilot loaded (${JSON.stringify(reloaded)})`);

    await page.keyboard.press('o');
    await page.waitForSelector('[data-testid="open-pilot-open"]', { timeout: 10000 });
    await wait(500);
    await page.click('[data-testid="open-pilot-open"]');
    await waitKind(['title']);
    await wait(1500);
    const reopened = await page.evaluate(() => ({
        line: window.novaTitle.noPilotLine, left: window.novaTitle.leftStatus.text,
    }));
    await shot('3_reopened_title');
    check(reopened.line === '' && /Pilot Name:/.test(reopened.left),
        'Open Pilot loads the pilot (its readout is back)');
    await page.keyboard.press('e');
    await settleInSpace();
    const back = await page.evaluate(localShip);
    await shot('3_reentered');
    console.log(`  re-entered ${Math.round(padDistance(back))} px from the pad`);
    check(back && padDistance(back) < padDistance(deathSpot) && padDistance(back) < 300,
        `re-entered at the last departure, not where it died (${Math.round(padDistance(back))} px vs ${Math.round(padDistance(deathSpot))} px)`);
} catch (e) {
    console.error(e);
    failures.push(String(e));
    await shot('error').catch(() => {});
} finally {
    await browser.close();
    await observerBrowser?.close();
}

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
console.log(failures.length === 0 && errors.length === 0 ? 'ALL PASS' : `FAILED: ${failures.length} checks, ${errors.length} errors`);
process.exit(failures.length === 0 && errors.length === 0 ? 0 : 1);
