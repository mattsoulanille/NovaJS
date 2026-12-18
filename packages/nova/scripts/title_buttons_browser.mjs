/**
 * Headless-browser check that the title screen's buttons answer REAL
 * mouse clicks (page.mouse at the button's on-screen centre, through
 * PIXI's event system) every time the title comes back: at boot, and
 * after returning from the game by each way in:
 *
 *   - Enter Ship clicked, then Escape;
 *   - New Pilot (n, Return), then Escape;
 *   - Open Pilot (o, the Open button clicked), which returns to the menu
 *     (checked there too), then Enter Ship clicked, then Escape;
 *   - Open Pilot, a landing and take-off, then Escape;
 *   - Open Pilot, a self-destruct (death and respawn), then Escape.
 *
 * Each check clicks About Nova and expects its box to open (client state
 * title/about), then closes it with Return. On a failure it also reports
 * what is under the pointer (document.elementFromPoint, PIXI's hit test)
 * and the button's interactive flag, then presses `a` (the About hotkey)
 * and clicks again, the symptom of the bug this guards (buttons dead
 * until a hotkey was pressed).
 *
 * Exits 0 when every check passed and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/title_buttons_browser.mjs [OUT=<screenshot dir>]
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

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-title-buttons-'));
const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: profileDir,
});
const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}

const page = await browser.newPage();
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});

const kind = () => page.evaluate(() => window.novaClientState?.().kind);
const dialog = () => page.evaluate(() => window.novaClientState?.().dialog);
async function waitKind(kinds, timeout = 180000) {
    await page.waitForFunction(k => k.includes(window.novaClientState?.().kind),
        { timeout, polling: 50 }, kinds);
}

/** The on-screen centre of a title button (CSS px), with what the page
 * says is under it. */
async function probeButton(action) {
    return page.evaluate((a) => {
        const title = window.novaTitle;
        const button = title.buttons.find(b => b.spec.action === a);
        const bounds = button.container.getBounds();
        const canvas = window.app.view;
        const rect = canvas.getBoundingClientRect();
        const res = window.app.renderer.resolution;
        // getBounds is in renderer pixels; CSS = rect offset + px / (scale).
        const sx = rect.width / (canvas.width / res);
        const sy = rect.height / (canvas.height / res);
        const cx = bounds.x + bounds.width / 2;
        const cy = bounds.y + bounds.height / 2;
        const x = rect.left + cx * sx;
        const y = rect.top + cy * sy;
        const el = document.elementFromPoint(x, y);
        let hit;
        try {
            // The boundary has no root until the first pointer event.
            hit = window.app.renderer.events?.rootBoundary?.hitTest(cx, cy);
        } catch {
            hit = undefined;
        }
        return {
            x, y,
            element: el ? `${el.tagName}${el.id ? '#' + el.id : ''}`
                + `${el.className && typeof el.className === 'string' ? '.' + el.className : ''}`
                : null,
            pixiHit: hit ? (hit.name ?? hit.constructor?.name) : null,
            pixiHitParent: hit?.parent?.name ?? null,
            interactive: button.container.interactive,
            eventMode: button.container.eventMode,
            worldVisible: button.container.worldVisible,
        };
    }, action);
}

/** Clicks About Nova with the real mouse; true when its box opened (then
 * closed again with Return). */
async function clickAbout(label) {
    const probe = await probeButton('about');
    await page.mouse.move(probe.x, probe.y);
    await wait(50);
    await page.mouse.down();
    await wait(80);
    await page.mouse.up();
    let opened = false;
    for (let i = 0; i < 20 && !opened; i++) {
        await wait(100);
        opened = (await dialog()) === 'about';
    }
    if (opened) {
        await page.screenshot({ path: path.join(OUT, `${label}_about.png`) });
        await wait(300);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.novaClientState?.().dialog === undefined,
            { timeout: 10000, polling: 50 });
        await wait(300);
    }
    return { opened, probe };
}

/** The check after each return to the title. */
async function checkTitleClicks(label) {
    await waitKind(['title']);
    await wait(1500);
    await page.screenshot({ path: path.join(OUT, `${label}_title.png`) });
    const { opened, probe } = await clickAbout(label);
    check(opened, `${label}: a real click on About Nova opens it`
        + (opened ? '' : ` (under pointer: ${probe.element}, PIXI hit ${probe.pixiHit}`
            + ` in ${probe.pixiHitParent}, button interactive=${probe.interactive}`
            + ` eventMode=${probe.eventMode} worldVisible=${probe.worldVisible})`));
    if (!opened) {
        // The reported symptom: the buttons come back after a hotkey.
        await page.keyboard.press('a');
        await page.waitForFunction(() => window.novaClientState?.().dialog === 'about',
            { timeout: 10000, polling: 50 });
        await wait(300);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.novaClientState?.().dialog === undefined,
            { timeout: 10000, polling: 50 });
        await wait(300);
        const again = await clickAbout(`${label}_after_hotkey`);
        console.log(`  ${label}: after the 'a' hotkey a click ${again.opened ? 'works' : 'still fails'}`);
    }
}

async function escapeToTitle() {
    await page.keyboard.press('Escape');
    await waitKind(['title'], 60000);
}

async function settleInSpace() {
    await waitKind(['inSpace']);
    await wait(4000);
}

/** The nearest landable stellar's uuid in the display world. */
function nearestLandable() {
    const world = window.displayWorld;
    let ship;
    const planets = [];
    for (const [uuid, entity] of world.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === window.communicator?.uuid
            && byName.MovementState) {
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
}

/**
 * Opens the current pilot through the Open Pilot dialog (o, Open), which
 * returns to the main menu (Matthew 2026-11-30): checks the buttons
 * answer a real click there too, then enters the game with a real click
 * on Enter Ship.
 */
async function openPilot(label) {
    await page.keyboard.press('o');
    await page.waitForSelector('[data-testid="open-pilot-open"]', { timeout: 10000 });
    await wait(500);
    await page.click('[data-testid="open-pilot-open"]');
    await checkTitleClicks(`${label}_menu`);
    const probe = await probeButton('enterShip');
    await page.mouse.click(probe.x, probe.y);
}

/** The player ship's MovementState.teleportCount in the display world. */
function playerTeleports() {
    for (const [, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === window.communicator?.uuid
            && byName.MovementState) {
            return byName.MovementState.teleportCount ?? 0;
        }
    }
    return -1;
}

try {
    await page.goto(`http://localhost:${PORT}/?mute=1&nointro`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.novaTitle && window.app,
        { timeout: 120000 });
    await page.evaluate(() => window.novaTitle.buildPromise);

    // 0. Boot.
    await checkTitleClicks('boot');

    // 0b. With no pilot yet, Enter Ship (clicked, and `e`) does nothing.
    {
        const probe = await probeButton('enterShip');
        await page.mouse.click(probe.x, probe.y);
        await wait(1000);
        await page.keyboard.press('e');
        await wait(2000);
        const at = await page.evaluate(() => ({
            kind: window.novaClientState().kind, line: window.novaTitle.noPilotLine,
        }));
        check(at.kind === 'title' && Boolean(at.line),
            `no pilot: Enter Ship stays on the title (${JSON.stringify(at)})`);
    }

    // 1. New Pilot (n, Return) -> game -> Escape.
    await page.keyboard.press('n');
    await page.waitForFunction(() => window.novaClientState?.().dialog === 'newPilot',
        { timeout: 10000, polling: 50 });
    await wait(500);
    await page.keyboard.press('Enter');
    await settleInSpace();
    await escapeToTitle();
    await checkTitleClicks('after_new_pilot');

    // 2. Enter Ship clicked -> game -> Escape.
    {
        const probe = await probeButton('enterShip');
        await page.mouse.click(probe.x, probe.y);
        await settleInSpace();
        await escapeToTitle();
        await checkTitleClicks('after_enter_ship_click');
    }

    // 3. Open Pilot (o, Open clicked) -> menu -> Enter Ship -> game ->
    // Escape.
    await openPilot('open_pilot');
    await settleInSpace();
    await escapeToTitle();
    await checkTitleClicks('after_open_pilot');

    // 4. Open Pilot -> land -> take off -> Escape. (Through a dialog, the
    // way in that left the buttons dead.)
    await openPilot('open_pilot_landing');
    await settleInSpace();
    {
        const planet = await page.evaluate(nearestLandable);
        if (!planet) {
            throw new Error('No landable stellar in the start system');
        }
        await page.evaluate(u => window.novaAutopilot.navigateTo(u), planet);
        await waitKind(['landed']);
        await wait(3000);
        // Clear any arrival popups, then leave: the spaceport's L key.
        for (let i = 0; i < 6 && (await kind()) === 'landed'; i++) {
            await page.keyboard.press('Enter');
            await wait(700);
            await page.keyboard.press('l');
            await wait(1500);
        }
        await settleInSpace();
        await escapeToTitle();
        await checkTitleClicks('after_landing');
    }

    // 5. Open Pilot -> self-destruct -> (respawn) -> Escape.
    await openPilot('open_pilot_death');
    await settleInSpace();
    const teleportsBefore = await page.evaluate(playerTeleports);
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Minus');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
    await wait(8000);
    const teleportsAfter = await page.evaluate(playerTeleports);
    // PlayerDeathSystem respawns the ship at the origin by a teleport.
    check(teleportsAfter > teleportsBefore,
        `self-destruct killed and respawned the player (teleports ${teleportsBefore} -> ${teleportsAfter})`);
    console.log(`  after self-destruct the client is ${await kind()}`);
    await page.screenshot({ path: path.join(OUT, 'after_death_game.png') });
    if ((await kind()) !== 'title') {
        await waitKind(['inSpace'], 60000);
        await wait(2000);
        await escapeToTitle();
    }
    await checkTitleClicks('after_death');
} catch (e) {
    failures.push(`run aborted: ${e?.stack ?? e}`);
    console.log(`FAIL run aborted: ${e?.stack ?? e}`);
    await page.screenshot({ path: path.join(OUT, 'aborted.png') }).catch(() => {});
} finally {
    await browser.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
}
for (const e of errors) {
    console.log(`console error: ${e}`);
}
console.log(failures.length === 0 && errors.length === 0
    ? 'ALL TITLE BUTTON CHECKS PASSED'
    : `${failures.length} failure(s), ${errors.length} console error(s)`);
process.exit(failures.length === 0 && errors.length === 0 ? 0 : 1);
