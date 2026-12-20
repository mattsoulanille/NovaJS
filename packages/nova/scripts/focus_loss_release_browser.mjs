// Keys held when the window loses focus (#461), in two real browsers: player
// a holds flight controls, its window loses focus (where the key-up goes
// instead), and both a and the OTHER player b must see a's ship let go.
//
// Ways of losing focus, one step each:
//   blur    the window's `blur` (Cmd+Tab / Alt+Tab, a click on another
//           window): a held Up and Left, real CDP key presses.
//   switch  the same, by another tab of a's browser being brought to the
//           front (what a headless shell does with focus there).
//   hidden  `visibilitychange` to hidden with no blur (a phone switching
//           apps, a tab hidden behind another).
//   touch   ?touch=1: a finger on the stick and one on the primary fire
//           button, then a blur. A LATCHED fire button is #465's business
//           and is left as it is (it keeps firing, and stays lit).
//
// Starts a server of its own and two headless Chromes (muted).
//
//   CHROME_PATH=<a Chrome> node scripts/focus_loss_release_browser.mjs
//     [DIRECT=on|off] [SHIP=nova:165] [SYSTEM=nova:130]
//     [STEPS=blur,switch,hidden,touch] [OUT=<dir for screenshots>] [VERBOSE=1]
//   (from packages/nova, after a build)
//
// Prints, per step, what each player saw of a's ship while the controls
// were held and two seconds after the focus went. Exit code 1 on a console
// error, a desync, or a ship that kept going.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const { env } = process;
const DIRECT = (env.DIRECT ?? 'on') === 'on';
const SHIP = env.SHIP ?? 'nova:165';
const SYSTEM = env.SYSTEM ?? 'nova:130';
const STEPS = (env.STEPS ?? 'blur,switch,hidden,touch').split(',');
const OUT = env.OUT ?? path.join(os.tmpdir(), `nova-focus-${process.pid}`);
const CHROME = env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
const serverLog = [];
const freePort = () => new Promise(resolve => {
    const probe = net.createServer().listen(0, () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});
const PORT = await freePort();
const server = spawn(process.execPath, ['dist/server.js'], {
    cwd: path.join(here, '..'), env: { ...env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
});
const listening = new Promise((resolve, reject) => {
    const read = chunk => {
        for (const line of String(chunk).split('\n')) {
            serverLog.push(line);
            if (line.includes(`listening at port ${PORT}`)) resolve();
        }
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    server.on('exit', code => reject(new Error(`the server exited (${code})`)));
});

/** In the page: counts the focus-loss events the window really got. */
function instrument() {
    window.__focusLost = [];
    window.addEventListener('blur', () => window.__focusLost.push('blur'));
    document.addEventListener('visibilitychange',
        () => window.__focusLost.push(`visibility:${document.visibilityState}`));
}

async function player(name, query = '') {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 180000,
        args: ['--mute-audio', '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--disable-features=WebRtcHideLocalIpsWithMdns',
            '--enable-unsafe-swiftshader', '--window-size=1000,700'],
        defaultViewport: { width: 1000, height: 700 },
        userDataDir: path.join(os.tmpdir(), `nova-focus-${process.pid}-${name}`),
    });
    const page = await browser.newPage();
    page.on('console', m => {
        if (m.type() === 'error') errors.push(`${name}: ${m.text().slice(0, 300)}`);
        if (env.VERBOSE) console.error(`[${name}]`, m.type(), m.text().slice(0, 300));
    });
    page.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
    await page.evaluateOnNewDocument(instrument);
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=${SHIP}`
        + `&system=${SYSTEM}${query}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(id => {
        const state = window.novaClientState?.();
        return state?.kind === 'inSpace' && state.system?.systemId === id
            && window.novaSim?.pacing !== undefined;
    }, { timeout: 180000, polling: 50 }, SYSTEM);
    return { name, browser, page };
}

/** What `page` sees of the ship flown by `peerId`. */
const shipOf = (page, peerId) => page.evaluate(id => {
    for (const [, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === id && byName.MovementState) {
            const m = byName.MovementState;
            return {
                accelerating: m.accelerating, turning: m.turning,
                turnTo: m.turnTo == null ? undefined
                    : Number(m.turnTo.angle ?? m.turnTo).toFixed(2),
                rotation: Number(m.rotation.angle).toFixed(3),
            };
        }
    }
    return undefined;
}, peerId);

/** Shots flying, as `page` sees them (packed lane and entities). */
const shots = page => page.evaluate(() => {
    const world = window.displayWorld;
    let count = 0;
    for (const [resource, store] of world?.resources ?? []) {
        if (resource.name === 'ProjectileRenderStoreResource') {
            count += store.count;
        }
    }
    for (const [, entity] of world?.entities ?? []) {
        for (const [component] of entity.components) {
            if (component.name === 'Projectile') {
                count++;
                break;
            }
        }
    }
    return count;
});

const lines = [];
const report = line => { lines.push(line); console.log(line); };
const expect = (ok, what) => { if (!ok) errors.push(what); };
const fmt = s => s ? `accelerating ${s.accelerating} turning ${s.turning}`
    + (s.turnTo !== undefined ? ` turnTo ${s.turnTo}` : '') : 'no ship';

/** Holds a's controls with `hold`, loses focus with `lose`, and checks
 * both players see a's ship let go. */
async function step(label, a, b, hold, lose, expectAnalog = false) {
    const peerId = await a.page.evaluate(() => window.communicator.uuid);
    await a.page.evaluate(() => { window.__focusLost.length = 0; });
    await hold();
    await sleep(1500);
    const heldA = await shipOf(a.page, peerId);
    const heldB = await shipOf(b.page, peerId);
    const shotsHeld = await shots(b.page);
    await lose();
    await sleep(2500);
    const goneA = await shipOf(a.page, peerId);
    const goneB = await shipOf(b.page, peerId);
    const shotsBefore = await shots(b.page);
    await sleep(1500);
    const shotsAfter = await shots(b.page);
    const lost = await a.page.evaluate(() => window.__focusLost.join(','));
    report(`${label.padEnd(7)} events [${lost}]`);
    report(`${label.padEnd(7)} held:  a sees ${fmt(heldA)} | b sees ${fmt(heldB)} | shots seen by b ${shotsHeld}`);
    report(`${label.padEnd(7)} after: a sees ${fmt(goneA)} | b sees ${fmt(goneB)} | shots seen by b ${shotsBefore} then ${shotsAfter}`);
    expect(shotsAfter === 0 || shotsAfter < shotsBefore,
        `${label}: a's shots keep coming after the focus went (${shotsBefore} then ${shotsAfter})`);
    const pressed = s => s && (s.accelerating || s.turning !== 0
        || (expectAnalog && s.turnTo !== undefined));
    expect(pressed(heldB), `${label}: b never saw a's controls held (${fmt(heldB)})`);
    for (const [who, s] of [['a', goneA], ['b', goneB]]) {
        expect(s && !s.accelerating && s.turning === 0 && s.turnTo === undefined,
            `${label}: ${who} still sees a's ship held after the focus went (${fmt(s)})`);
    }
    await a.page.screenshot({ path: path.join(OUT, `${label}_a.png`) });
    await b.page.screenshot({ path: path.join(OUT, `${label}_b.png`) });
}

/** Focus back, and every key up (the real key-ups went elsewhere). */
async function restore(a) {
    await a.page.bringToFront();
    await a.page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState',
            { value: 'visible', configurable: true });
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
    });
    for (const key of ['ArrowUp', 'ArrowLeft', 'Space']) {
        await a.page.keyboard.up(key).catch(() => { });
    }
    await sleep(1500);
}

const holdKeys = a => async () => {
    await a.page.keyboard.down('ArrowUp');
    await a.page.keyboard.down('ArrowLeft');
    await a.page.keyboard.down('Space');
};

let players = [];
try {
    await listening;
    const touch = STEPS.includes('touch');
    players = [await player('a', touch ? '&touch=1' : ''), await player('b')];
    const [a, b] = players;
    if (DIRECT) {
        await Promise.all(players.map(({ page }) => page.evaluate(() => {
            window.novaSettings.enhancements = { enhDirectInputs: true };
        })));
        for (const { page, name } of players) {
            await page.waitForFunction(async () => {
                const { players } = await window.novaSim.direct();
                return players.length === 1 && players[0].state === 'direct';
            }, { timeout: 40000, polling: 200 }).catch(() => {
                errors.push(`${name} never reached the other directly`);
            });
        }
    }
    await sleep(3000);
    const reach = await a.page.evaluate(async () =>
        (await window.novaSim.direct()).players.map(p => p.state).join(',') || 'alone');
    report(`direct ${DIRECT ? 'on' : 'off'}: a reaches b as ${reach}`);
    if (STEPS.includes('blur')) {
        await step('blur', a, b, holdKeys(a),
            () => a.page.evaluate(() => window.dispatchEvent(new Event('blur'))));
        await restore(a);
    }
    if (STEPS.includes('switch')) {
        let other;
        await step('switch', a, b, holdKeys(a), async () => {
            other = await a.browser.newPage();
            await other.bringToFront();
            // A headless shell may not move focus between tabs: say so
            // rather than pass on nothing.
            const lost = await a.page.evaluate(() => window.__focusLost.length);
            if (lost === 0) {
                report('switch  (the headless shell sent no blur for the other tab: dispatching it)');
                await a.page.evaluate(() => window.dispatchEvent(new Event('blur')));
            }
        });
        await other?.close();
        await restore(a);
    }
    if (STEPS.includes('hidden')) {
        await step('hidden', a, b, holdKeys(a), () => a.page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState',
                { value: 'hidden', configurable: true });
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        }));
        await restore(a);
    }
    if (touch) {
        // A finger on the stick, pushed up-left, and one held on primary
        // fire; neither lifts (the lift goes to the other window).
        const hold = () => a.page.evaluate(() => {
            const stick = document.querySelector('.nova-joystick');
            const fire = [...document.querySelectorAll('.nova-touch-button')]
                .find(button => button.textContent === '✹');
            const at = (element, dx, dy) => {
                const r = element.getBoundingClientRect();
                return { clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2 + dy };
            };
            const pointer = (element, type, id, dx, dy) => element.dispatchEvent(
                new PointerEvent(type, { pointerId: id, pointerType: 'touch',
                    bubbles: true, cancelable: true, isPrimary: id === 11, ...at(element, dx, dy) }));
            pointer(stick, 'pointerdown', 11, 0, 0);
            pointer(stick, 'pointermove', 11, -60, -60);
            pointer(fire, 'pointerdown', 12, 0, 0);
        });
        await step('touch', a, b, hold,
            () => a.page.evaluate(() => window.dispatchEvent(new Event('blur'))), true);
        const pressedLeft = await a.page.evaluate(() =>
            document.querySelectorAll('.nova-touch-pressed').length);
        report(`touch   buttons still drawn pressed after the blur: ${pressedLeft}`);
        expect(pressedLeft === 0, 'a touch button is still drawn pressed after the blur');
        await restore(a);
        // A LATCHED primary (double-tap) is not held by a finger: a blur
        // leaves it on, lit and firing (#465 is about latched buttons).
        await a.page.evaluate(async () => {
            const fire = [...document.querySelectorAll('.nova-touch-button')]
                .find(button => button.textContent === '✹');
            const tap = type => fire.dispatchEvent(new PointerEvent(type, {
                pointerId: 21, pointerType: 'touch', bubbles: true, cancelable: true }));
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            tap('pointerdown'); await sleep(60); tap('pointerup'); await sleep(80);
            tap('pointerdown'); await sleep(60); tap('pointerup');
        });
        await sleep(1500);
        const latchedShots = await shots(b.page);
        await a.page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await sleep(4000);
        const latchedAfter = await shots(b.page);
        const lit = await a.page.evaluate(() =>
            document.querySelectorAll('.nova-touch-latched').length);
        report(`latched lit after the blur: ${lit}; shots seen by b before ${latchedShots}, 4 s after ${latchedAfter}`);
        expect(lit === 1 && latchedAfter > 0,
            'a latched fire button was turned off or stopped firing by a blur');
        await a.page.screenshot({ path: path.join(OUT, 'latched_a.png') });
        await restore(a);
    }
    const status = await Promise.all(players.map(({ page }) => page.evaluate(
        async () => (await window.novaSim.status()).desyncCount)));
    report(`desyncs: a ${status[0]}, b ${status[1]}`);
    expect(status.every(count => count === 0), 'a player desynced');
} catch (error) {
    errors.push(`run failed: ${error?.stack ?? error}`);
    for (const { page, name } of players) {
        await page.screenshot({ path: path.join(OUT, `failure_${name}.png`) })
            .catch(() => { });
    }
} finally {
    for (const { browser } of players) {
        await browser.close().catch(() => { });
    }
    server.kill();
}
const desyncLines = serverLog.filter(line => /desync/i.test(line));
for (const line of desyncLines.slice(0, 5)) {
    errors.push(`server log: ${line.slice(0, 200)}`);
}
console.log(`server log: ${desyncLines.length} desync lines`);
for (const error of errors) {
    console.error(`ERROR ${error}`);
}
console.log(errors.length ? `FAILED (${errors.length})` : 'OK');
console.log(`screenshots in ${OUT}`);
process.exit(errors.length ? 1 : 0);
