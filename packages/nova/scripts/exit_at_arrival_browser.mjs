// Leaving the game in the moment an arrival has happened and its first
// picture has not been drawn (#523), in a real browser.
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server. The
// moment is not hit by luck: the page's own bridge is told of the arrival
// inside the very state change that publishes the new system
// (setSpeedVote, game_session.ts publishSpeedVote), and the script's hook on
// that call presses Escape right there, before any frame can run.
//
// Each case is a fresh pilot, in flight with an escort. Just before the
// journey it is given 1,000,000 credits, and the stored save is kept as it
// was before that (the periodic save is blocked), so an exit that leaves the
// old save standing shows in the credits as well as in the system and date:
//
//   jump            a hyperspace jump, Escape at the arrival
//   jump-late       ...and the ship comes only LATE_MS after the system
//   jump-never      ...and the ship never comes: the exit must still end,
//                   with the old save
//   jump-close      ...and instead of Escape the page is hidden for good
//                   (pagehide), which cannot wait for anything
//   wormhole        through S7evyn's wormhole, Escape at the arrival
//   wormhole-during ...Escape while still between the systems
//   wormhole-escort ...Escape in the frame that puts the escort out of the
//                   gate, before the display shows it
//   wormhole-enter  ...Escape as the frame that takes the ship into the
//                   wormhole comes back: the pilot stays, with all it has
//   liftoff         Escape as the ship leaves a port, before it is shown
//   resync          Escape while a resync rebuilds the simulation
//   reconnect       Escape right after the connection dropped
//
// Every case ends with Enter Ship from the title (a page load for
// jump-close), to see where the pilot is and what is in the tank. Prints a
// JSON line per case; exit code 1 if any case is not as it should be.
//
//   PORT=<server port> node scripts/exit_at_arrival_browser.mjs [case ...]
//     [SYSTEM=nova:130] [OUT=<dir>] [LATE_MS=1500] [JOBS=3]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
/** S7evyn, whose wormhole is a few ship lengths from where a pilot enters. */
const WORMHOLE_SYSTEM = 'nova:472';
const WORMHOLE = 'planet nova:514';
const PORT_OF_CALL = 'planet nova:128';
const ESCORT = 'nova:133';
const LATE_MS = Number(process.env.LATE_MS ?? 1500);
const JOBS = Number(process.env.JOBS ?? 3);
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-exit-at-arrival-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ALL = ['jump', 'jump-late', 'jump-never', 'jump-close', 'wormhole',
    'wormhole-during', 'wormhole-escort', 'wormhole-enter', 'liftoff',
    'resync', 'reconnect'];
/** The cases that go nowhere: what has to be kept is the rest. */
const STAYS = ['wormhole-enter', 'liftoff', 'resync', 'reconnect'];
const cases = process.argv.length > 2 ? process.argv.slice(2) : ALL;
const unknown = cases.filter(name => !ALL.includes(name));
if (unknown.length > 0) {
    throw new Error(`No such case: ${unknown}. There are: ${ALL}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Clicks the visible button of that name; false when there is none. */
async function clickButton(page, name) {
    const at = await page.evaluate(wanted => {
        const find = node => {
            if (!node.worldVisible && node !== window.app.stage) return;
            if (node.name === wanted) return node;
            for (const child of node.children ?? []) {
                const found = find(child);
                if (found) return found;
            }
        };
        const bounds = find(window.app.stage)?.getBounds();
        return bounds && {
            x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
        };
    }, name);
    if (at) await page.mouse.click(at.x, at.y);
    return Boolean(at);
}

/** Page side: where the client is, and its ship as displayed; and the
 * periodic save, which the script stops and lets go (`__noClockSaves`). */
function installLook() {
    window.__sockets = [];
    window.WebSocket = class extends WebSocket {
        constructor(...args) {
            super(...args);
            window.__sockets.push(this);
        }
    };
    const { setInterval } = window;
    window.setInterval = (call, ms, ...args) => setInterval(
        ms === 10_000 ? () => window.__noClockSaves || call() : call, ms, ...args);
    window.__look = () => {
        const state = window.novaClientState?.();
        let ship;
        const leaders = [];
        for (const [uuid, entity] of state?.system?.world.entities ?? []) {
            const byName = {};
            for (const [c, v] of entity.components) byName[c.name] = v;
            if ('ShipControl' in byName) {
                ship = byName;
                window.__myUuid = uuid;
            }
            if (byName.PlayerEscort) leaders.push(byName.PlayerEscort.player);
        }
        // (The other cases' pilots fly in the same room, escorts and all.)
        const escorts = leaders.filter(l => l === window.__myUuid).length;
        return {
            kind: state?.kind, system: state?.system?.systemId,
            playerShip: ship !== undefined, escorts,
            stage: ship?.JumpSequence?.stage,
            fuel: ship?.Fuel?.current, fuelMax: ship?.Fuel?.max,
            far: ship?.MovementState && Math.hypot(
                ship.MovementState.position.x, ship.MovementState.position.y),
            credits: ship?.Credits?.credits,
        };
    };
    window.__saved = () => {
        const { data } = JSON.parse(window.novaPilotStore.getItem('novajs:save'));
        return {
            system: data.system, credits: data.credits,
            date: Object.values(data.date).join('/'),
            escorts: data.escorts.length,
        };
    };
}

/** Page side: what the case does at the arrival (see the top). */
function armCase({ name, lateMs, from }) {
    const armed = window.__armed = { at: undefined, title: undefined };
    const press = () => {
        if (armed.at) return;
        armed.at = { ...window.__look(), time: performance.now() };
        document.dispatchEvent(new KeyboardEvent('keydown',
            { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent('keyup',
            { key: 'Escape', code: 'Escape', bubbles: true }));
    };
    const watch = setInterval(() => {
        if (window.novaClientState().kind === 'title') {
            armed.title = performance.now();
            clearInterval(watch);
        }
    }, 5);
    if (name === 'wormhole-during') {
        const during = setInterval(() => {
            if (window.novaClientState().kind === 'transit') {
                clearInterval(during);
                press();
            }
        }, 1);
        return;
    }
    if (name === 'resync' || name === 'reconnect') {
        if (name === 'resync') {
            window.novaSim.resync().catch(() => { /* closed by the exit */ });
        } else {
            for (const socket of window.__sockets) socket.close();
        }
        setTimeout(press, 60);
        return;
    }
    const proto = Object.getPrototypeOf(window.novaClientState().system.bridge);
    const { setSpeedVote, stepAndSnapshot, catchUpToRoomClock, addEntity } = proto;
    if (name === 'jump-late' || name === 'jump-never') {
        let since;
        proto.catchUpToRoomClock = async () => 0;
        proto.stepAndSnapshot = async function (...args) {
            const state = window.novaClientState();
            if (state.kind === 'inSpace' && state.system.systemId !== from
                && state.system.bridge === this) {
                since ??= performance.now();
                if (name === 'jump-never') {
                    return { frame: { added: [], changed: [], removed: [], events: [] } };
                }
                while (performance.now() - since < lateMs) {
                    await new Promise(r => setTimeout(r, 10));
                }
            }
            return stepAndSnapshot.apply(this, args);
        };
    }
    if (name === 'wormhole-enter') {
        proto.stepAndSnapshot = async function (...args) {
            const result = await stepAndSnapshot.apply(this, args);
            // (This ship's: the other cases' pilots go through it too.)
            const gone = JSON.stringify(result.frame.events);
            if (gone.includes('GateTransitEvent')
                && gone.includes(window.__myUuid)) {
                press();
            }
            return result;
        };
        return;
    }
    if (name === 'wormhole-escort') {
        // The flush puts the escort in while the player is already shown:
        // no step runs after it until the exit has had its say.
        let hold;
        proto.addEntity = async function (...args) {
            const result = await addEntity.apply(this, args);
            const look = window.__look();
            if (!hold && look.system && look.system !== from && look.playerShip) {
                hold = performance.now();
                proto.stepAndSnapshot = async function () {
                    return { frame: { added: [], changed: [], removed: [], events: [] } };
                };
                press();
            }
            return result;
        };
        return;
    }
    proto.setSpeedVote = function (...args) {
        const state = window.novaClientState();
        if (!armed.at && state.kind === 'inSpace'
            && (name === 'liftoff' || state.system.systemId !== from)) {
            if (name === 'jump-close') {
                armed.at = { ...window.__look(), time: performance.now() };
                window.dispatchEvent(new PageTransitionEvent('pagehide'));
                armed.closed = window.__saved();
            } else {
                press();
            }
        }
        return setSpeedVote.apply(this, args);
    };
    window.__disarm = () => Object.assign(proto,
        { setSpeedVote, stepAndSnapshot, catchUpToRoomClock, addEntity });
}

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

/** Page side: Enter Ship, again until the title has taken it. */
const enterShip = () => new Promise(resolve => {
    const timer = setInterval(() => {
        if (window.novaClientState().kind !== 'title') {
            clearInterval(timer);
            resolve();
        } else {
            window.novaTitle.action.next('enterShip');
        }
    }, 100);
});

const inSpaceWithShip = () => {
    const look = window.__look?.();
    return look?.kind === 'inSpace' && look.playerShip;
};

async function run(name) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 180000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--window-size=1280,800'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(),
            `nova-exit-at-arrival-${name}-${process.pid}-${Date.now()}`),
    });
    const errors = [], warnings = [];
    let page;
    try {
        page = await browser.newPage();
        page.on('console', m => {
            if (m.type() === 'error') errors.push(m.text());
            if (/ship never came|exit to title/i.test(m.text())) {
                warnings.push(m.text());
            }
        });
        page.on('pageerror', e => errors.push(String(e)));
        await page.evaluateOnNewDocument(installLook);
        const from = name.startsWith('wormhole') ? WORMHOLE_SYSTEM : SYSTEM;
        await page.goto(`${BASE}/?reset=1&mute=1&system=${encodeURIComponent(from)}`,
            { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(inSpaceWithShip, { timeout: 40000, polling: 20 });
        // A deep link has no title behind it, and so no Escape: in again
        // from the title, as a player comes.
        await page.evaluate(async () => {
            window.novaSaveNow();
            await window.novaPilotStore.flush();
        });
        await page.goto(`${BASE}/?mute=1`,
            { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => window.novaTitle
            && window.novaClientState?.().kind === 'title',
            { timeout: 20000, polling: 20 });
        await page.evaluate(enterShip);
        await page.waitForFunction(inSpaceWithShip, { timeout: 40000, polling: 20 });
        await sleep(1000);
        await page.evaluate(id => window.novaSpawnEscorts([id]), ESCORT);
        await page.waitForFunction(() => window.__look().escorts === 1,
            { timeout: 20000, polling: 20 });
        await page.evaluate(() => window.novaSaveNow());
        const before = await page.evaluate(() => window.__saved());

        // From here until the exit nothing is saved by the clock: the
        // interval's save must not hide what the exit's own save does.
        await page.evaluate(() => {
            window.__noClockSaves = true;
            window.novaControls.send([{ action: 'debugGiveCredits', state: 'start' }]);
            window.novaControls.send([{ action: 'debugGiveCredits', state: false }]);
        });
        await page.waitForFunction(c => window.__look().credits > c,
            { timeout: 10000, polling: 20 }, before.credits);
        const credits = (await page.evaluate(() => window.__look())).credits;

        let to;
        if (name.startsWith('jump')) {
            to = await page.evaluate(async start => (await window
                .simulationGameData.data.System.get(start)).links[0], from);
            await tap(page, 'KeyM', 80);
            await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
                { timeout: 30000 });
            await sleep(800);
            await page.evaluate(id =>
                window.novaStarmap.systemGraph.clickSystem(id, true), to);
            await sleep(300);
            await tap(page, 'Escape', 80);
            await sleep(800);
            await page.keyboard.down('ArrowUp');
            await page.waitForFunction(() => window.__look().far > 1300,
                { timeout: 60000, polling: 20 });
            await page.keyboard.up('ArrowUp');
            await sleep(300);
            await page.evaluate(armCase, { name, lateMs: LATE_MS, from });
            await tap(page, 'KeyJ', 200);
        } else if (name === 'liftoff') {
            await page.evaluate(u => window.novaAutopilot.navigateTo(u), PORT_OF_CALL);
            await page.waitForFunction(() => window.__look().kind === 'landed',
                { timeout: 40000, polling: 20 });
            await sleep(800);
            await page.evaluate(armCase, { name, lateMs: LATE_MS, from });
            // No to whatever is offered, then Leave.
            for (let i = 0; i < 40 && await page.evaluate(
                () => window.__look().kind === 'landed'); i++) {
                for (const name of ['Button:No', 'Button:OK', 'Button:Okay',
                    'Button:Leave']) {
                    if (await clickButton(page, name)) {
                        await sleep(250);
                        break;
                    }
                }
                await sleep(100);
            }
        } else if (STAYS.includes(name) && !name.startsWith('wormhole')) {
            await page.evaluate(armCase, { name, lateMs: LATE_MS, from });
        } else {
            await page.evaluate(armCase, { name, lateMs: LATE_MS, from });
            await page.evaluate(u => window.novaAutopilot.navigateTo(u), WORMHOLE);
        }
        await page.waitForFunction(() => window.__armed.at,
            { timeout: 45000, polling: 20 });
        let saved;
        if (name === 'jump-close') {
            saved = (await page.evaluate(() => window.__armed)).closed;
        } else {
            await page.waitForFunction(() => window.__armed.title,
                { timeout: 15000, polling: 20 });
            saved = await page.evaluate(() => window.__saved());
            await page.screenshot({ path: path.join(OUT, `${name}_title.png`) });
        }
        const armed = await page.evaluate(() => window.__armed);
        const exitMs = armed.title && Math.round(armed.title - armed.at.time);

        // And back in.
        if (name === 'jump-close') {
            await page.evaluate(() => window.novaPilotStore.flush());
            await page.goto(`${BASE}/?mute=1&enter=1`,
                { waitUntil: 'domcontentloaded', timeout: 120000 });
        } else {
            await page.evaluate(() => {
                window.__disarm?.();
            });
            await page.evaluate(enterShip);
        }
        if (name !== 'wormhole-escort') {
            await page.waitForFunction(inSpaceWithShip,
                { timeout: 40000, polling: 20 });
            await sleep(1500);
        }
        const after = await page.evaluate(() => window.__look());
        await page.screenshot({ path: path.join(OUT, `${name}_back.png`) });

        // A jump and a lift-off pass a day, and the escort is paid for it.
        const aDayPasses = name.startsWith('jump') || name === 'liftoff';
        const kept = (saved.system !== from) === !STAYS.includes(name) && (!to || saved.system === to)
            // (A jump's day pays the escort; a wormhole takes no days.)
            && saved.credits > before.credits
            && (aDayPasses || saved.credits === credits)
            && saved.escorts === 1
            && (!aDayPasses || saved.date !== before.date);
        const stood = JSON.stringify(saved) === JSON.stringify(before);
        const back = name === 'wormhole-escort'
            || after.system === saved.system;
        const momentHit = name === 'wormhole-escort'
            ? armed.at.playerShip && armed.at.escorts === 0
            : armed.at.playerShip === (STAYS.includes(name) && name !== 'liftoff');
        return {
            name, ok: momentHit && back && errors.length === 0
                && (name === 'jump-never' ? stood : kept),
            momentHit, kept, oldSaveStands: stood, exitMs, before, credits,
            saved, pressedAt: armed.at, back: after, warnings, errors,
        };
    } catch (e) {
        const line = /exit_at_arrival_browser\.mjs:(\d+)/.exec(e.stack ?? '')?.[1];
        const now = await page?.evaluate(() => JSON.stringify(
            [window.__look(), window.__armed])).catch(() => undefined);
        await page?.screenshot({ path: path.join(OUT, `${name}_failed.png`) })
            .catch(() => { });
        throw new Error(`line ${line}: ${e} ${now} ${errors.join(' | ')}`);
    } finally {
        await browser.close();
    }
}

let failed = 0;
const waiting = [...cases];
await Promise.all(Array.from({ length: JOBS }, async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) {
        let result;
        try {
            result = await run(name);
        } catch (e) {
            result = { name, ok: false, error: String(e) };
        }
        console.log(`${result.ok ? 'PASS' : 'FAIL'} ${JSON.stringify(result)}`);
        failed += result.ok ? 0 : 1;
    }
}));
console.log(JSON.stringify({ out: OUT, failed }));
process.exit(failed > 0 ? 1 : 0);
