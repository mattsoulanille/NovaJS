// Two real browser clients follow each other through a wormhole (room
// rule `wormholes`, travel/gate_transit_plugin.ts). Drives two headless
// Chromes (muted, separate profiles) against YOUR OWN server: each starts
// a fresh pilot in Sol (?system=nova:130), autopilots to Sol's wormhole
// (nova:465) and is held there, stopped, before going in. Then A goes
// through, and B follows `gapMs` after A's client has left Sol. Reports
// the system each one arrives in, the transits each client's simulation
// reported (with their draws), what B's world held once A had gone (the
// room's rules, the wormhole's window), the console errors seen, and a
// screenshot of each on arrival.
//
// Passes when A's entry reached B's world (B's simulation ran it: the
// leader's client leaves the room on the heels of its own `land` press,
// rollback_relay.ts departureTick) and the room's rule held: under
// 'novajs', the server default, B came out on A's draw from A's window
// (keep gapMs well under 7 s); under 'original', on a draw of its own.
//
//   PORT=<server port> node scripts/wormhole_follow_browser.mjs \
//       [gapMs=1500] [outDir=.]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running;
//    NOVA_ROOM_WORMHOLES=original on the server for the original rule)
//
// Exit code 1 otherwise, or on console errors.
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.PORT ?? '8469');
const [gapArg = '1500', outDir = '.'] = process.argv.slice(2);
const GAP_MS = Number(gapArg);
const SYSTEM = 'nova:130';
const WORMHOLE_UUID = 'planet nova:465';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...args) => console.error(`[wormhole browser ${(performance.now() / 1000).toFixed(1)}s]`, ...args);

/** In the page: the client's live system, else its transit claim. */
function systemOf() {
    const state = window.novaClientState?.();
    return state?.system?.systemId ?? state?.claim?.systemId;
}

/** In the page: each frame, the own ship's distance and speed to the
 * wormhole; once it is there and nearly stopped (where the autopilot
 * starts tapping `land`), the autopilot is cancelled so the ship waits. */
function installHold(wormholeUuid) {
    const hold = window.__wormholeHold = {
        held: false, release: false, last: undefined, transits: [],
    };
    // Every wormhole transit this client's simulation reports (each
    // ship's, its own and the other pilot's), as the display hears it.
    for (const [event, subject] of window.displayWorld.events) {
        if (event.name === 'GateTransitEvent') {
            subject.subscribe(({ data }) => {
                let arrival;
                for (const [c, value] of data.entity.components) {
                    if (c.name === 'GateArrival') arrival = value;
                }
                const state = window.novaClientState?.();
                hold.transits.push({ uuid: data.uuid, from: data.fromSpob,
                    heardIn: `${state?.kind} ${state?.system?.systemId ?? ''}`,
                    destinationSpob: data.destinationSpob,
                    randomDraw: arrival?.randomDraw });
            });
        }
    }
    const tick = () => {
        const world = window.displayWorld;
        const peerId = window.communicator?.uuid;
        let ship, planet;
        for (const [uuid, entity] of world?.entities ?? []) {
            const byName = {};
            for (const [component, value] of entity.components) {
                byName[component.name] = value;
            }
            if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
                ship = byName.MovementState;
                hold.ownShip = uuid;
            }
        }
        planet = world?.entities.get(wormholeUuid);
        let planetPosition;
        for (const [component, value] of planet?.components ?? []) {
            if (component.name === 'MovementState') {
                planetPosition = value.position;
            }
        }
        if (ship && planetPosition) {
            // The system is a torus 20,000 px across (nova_ecs
            // position.ts wrapNearestDelta): Sol's wormhole sits on the
            // seam at x = 10,000.
            const wrap = d => d > 10000 ? d - 20000 : d < -10000 ? d + 20000 : d;
            const distance = Math.hypot(wrap(ship.position.x - planetPosition.x),
                wrap(ship.position.y - planetPosition.y));
            const speed = Math.hypot(ship.velocity.x, ship.velocity.y);
            hold.last = { distance, speed };
            if (!hold.held && !hold.release && distance < 800 && speed < 40) {
                window.novaAutopilot.cancel();
                hold.held = true;
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

async function startPilot(browser, name) {
    const page = await browser.newPage();
    const errors = [];
    page.on('console', m => {
        if (m.type() === 'error') errors.push(m.text());
        if (process.env.VERBOSE) console.error(`[${name}]`, m.type(), m.text().slice(0, 300));
    });
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`http://localhost:${PORT}/?mute=1&system=${SYSTEM}&ship=nova:128`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    // ?system= skips the title and enters the game at once.
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 180000, polling: 100 });
    log(`${name} in space in ${await page.evaluate(systemOf)}`);
    await page.evaluate(installHold, WORMHOLE_UUID);
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), WORMHOLE_UUID);
    return { name, page, errors };
}

async function waitHeld(pilot) {
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
        const hold = await pilot.page.evaluate(() => window.__wormholeHold);
        if (hold.held) {
            log(`${pilot.name} held at the wormhole`, JSON.stringify(hold.last));
            return;
        }
        const system = await pilot.page.evaluate(systemOf);
        if (system !== SYSTEM) {
            const kind = await pilot.page.evaluate(
                () => window.novaClientState?.().kind);
            throw new Error(`${pilot.name} left ${SYSTEM} before it was held `
                + `(now ${kind} ${system}; last ${JSON.stringify(hold.last)})`);
        }
        await sleep(200);
    }
    throw new Error(`${pilot.name} never reached the wormhole`);
}

async function goThrough(pilot) {
    await pilot.page.evaluate(u => {
        window.__wormholeHold.release = true;
        window.novaAutopilot.navigateTo(u);
    }, WORMHOLE_UUID);
    await pilot.page.waitForFunction(s => {
        const state = window.novaClientState?.();
        return (state?.system?.systemId ?? state?.claim?.systemId) !== s
            || state?.kind === 'transit';
    }, { timeout: 60000, polling: 20 }, SYSTEM);
    pilot.leftAt = Date.now();
    log(`${pilot.name} left ${SYSTEM}`);
}

async function arrival(pilot) {
    await pilot.page.waitForFunction(s => {
        const state = window.novaClientState?.();
        return state?.kind === 'inSpace' && state.system.systemId !== s;
    }, { timeout: 120000, polling: 100 }, SYSTEM);
    await sleep(3000);
    const system = await pilot.page.evaluate(systemOf);
    const shot = path.join(outDir, `wormhole_follow_${pilot.name}.png`);
    await pilot.page.screenshot({ path: shot });
    return { system, shot };
}

const launch = name => puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-wormhole-${name}-${process.pid}-${Date.now()}`),
});
const browsers = [await launch('A'), await launch('B')];
let ok = false;
try {
    const [a, b] = await Promise.all([
        startPilot(browsers[0], 'A'), startPilot(browsers[1], 'B')]);
    await Promise.all([waitHeld(a), waitHeld(b)]);
    await goThrough(a);
    await sleep(GAP_MS);
    // What B's display world holds once A has gone: the room's rules and
    // the wormhole's held exit (synced sim state; none under 'original').
    const shipA = (await a.page.evaluate(
        () => window.__wormholeHold.ownShip));
    const seenByB = await b.page.evaluate((wormholeUuid, shipA) => {
        const component = (uuid, name) => {
            for (const [c, value] of window.displayWorld.entities.get(uuid)
                ?.components ?? []) {
                if (c.name === name) return value;
            }
            return undefined;
        };
        return {
            roomRules: component('room rules', 'RoomRules') ?? null,
            wormholeWindow: component(wormholeUuid, 'WormholeWindow') ?? null,
            shipAStillHere: window.displayWorld.entities.has(shipA),
        };
    }, WORMHOLE_UUID, shipA);
    log('B sees', JSON.stringify(seenByB));
    await goThrough(b);
    const [arrivedA, arrivedB] = await Promise.all([arrival(a), arrival(b)]);
    const errors = { A: a.errors, B: b.errors };
    const heard = page => page.evaluate(() => ({
        ownShip: window.__wormholeHold.ownShip,
        heard: window.__wormholeHold.transits,
    }));
    const transits = { A: await heard(a.page), B: await heard(b.page) };
    // A's entry must reach B's world (B's simulation runs it before B
    // goes in), and B's own draw is A's under 'novajs' (A's window), its
    // own under 'original'. The proof that it reached B is the window
    // under 'novajs' (B's world holds A's draw), and under 'original' that
    // B did NOT draw A's value: Sol spends no other draws, so a world
    // that missed A's entry draws exactly A's number again. (Whether B's
    // display heard A's transit is reported, not judged: an event that
    // happens in a rollback's resimulation is not bridged.)
    const drawOf = (list, uuid) => list.heard.find(t => t.uuid === uuid)?.randomDraw;
    const aDraw = drawOf(transits.A, transits.A.ownShip);
    const bDraw = drawOf(transits.B, transits.B.ownShip);
    const rule = seenByB.roomRules?.wormholes ?? 'novajs';
    const followed = bDraw === aDraw && arrivedA.system === arrivedB.system;
    const ruleHeld = rule === 'original'
        ? bDraw !== aDraw && seenByB.wormholeWindow === null
        : followed && seenByB.wormholeWindow?.randomDraw === aDraw;
    ok = a.errors.length === 0 && b.errors.length === 0 && ruleHeld;
    console.log(JSON.stringify({
        ok, rule, followed, ruleHeld, aDraw, bDraw,
        gapMs: GAP_MS, leftGapMs: b.leftAt - a.leftAt, seenByB,
        arrived: { A: arrivedA.system, B: arrivedB.system },
        sameSystem: arrivedA.system === arrivedB.system,
        transitsHeardBy: transits,
        screenshots: [arrivedA.shot, arrivedB.shot],
        errors,
    }, null, 2));
} finally {
    await Promise.all(browsers.map(browser => browser.close()));
}
process.exit(ok ? 0 : 1);
