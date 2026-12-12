/**
 * Headless-browser check of the SIMULATION's landing autopilot
 * (nova_plugin/travel/autopilot_plugin.ts): a real tap (a mouse click on
 * the game view) on a planet sends ONE `autopilot` input record, and the
 * simulation flies the ship there and lands it with nothing more sent.
 *
 *  1. Single player: a fresh pilot (browser A) in SYSTEM taps the
 *     farthest planet on screen and lands. Every `inputs` record the page
 *     sends is counted from the tap to the docking.
 *  2. A room: two fresh pilots (browsers B and C) in the same system; B
 *     taps a planet. Mid-flight both are parked on one tick and B's
 *     ship's entity hash compared across the two worlds; C's display
 *     follows B's ship until B docks; neither peer may record a desync.
 *
 * Screenshots go to OUT. Exits 0 when both flights landed, the pilot
 * sent exactly one record (the `autopilot` one) while flying each, the
 * mid-flight hashes agree, no desync was recorded and no page logged an
 * error.
 *
 *   PORT=<own server port> node scripts/autopilot_sim_browser.mjs
 *       [SYSTEM=nova:129] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:129';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const browsers = [];
const errors = [];

async function openClient(name) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(),
            `nova-autopilot-sim-${name}-${process.pid}`),
    });
    browsers.push(browser);
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(`${name}: ${m.text().slice(0, 300)}`);
        }
    });
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaAutopilot
        && !document.body.classList.contains('nova-docked'),
    { timeout: 120000 });
    // Count every `inputs` record this page sends to its room (the sim
    // worker's records go out through the main thread's communicator).
    await page.evaluate(() => {
        const sent = [];
        window.__sentRecords = sent;
        const communicator = window.communicator;
        const original = communicator.sendMessage.bind(communicator);
        const find = (value, depth = 0) => {
            if (!value || typeof value !== 'object' || depth > 8) {
                return undefined;
            }
            if (value.kind === 'inputs' && value.record) {
                return value.record;
            }
            for (const key of Object.keys(value)) {
                const found = find(value[key], depth + 1);
                if (found) {
                    return found;
                }
            }
            return undefined;
        };
        communicator.sendMessage = (message, destination) => {
            const record = find(message);
            if (record) {
                sent.push({ tick: record.tick,
                    kinds: record.inputs.map(input => input.kind) });
            }
            return original(message, destination);
        };
    });
    await wait(4000);
    return { name, page, browser };
}

/** The display world, by component names: the local ship and planets. */
const view = page => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    const byName = entity => {
        const out = {};
        for (const [component, value] of entity.components) {
            out[component.name] = value;
        }
        return out;
    };
    let ship;
    const planets = [];
    const ships = {};
    const allShips = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const c = byName(entity);
        if (c.Ship && c.MovementState) {
            allShips.push({ x: c.MovementState.position.x,
                y: c.MovementState.position.y });
        }
        if (c.ControlledBy && c.MovementState) {
            ships[c.ControlledBy.peerId] = {
                uuid, x: c.MovementState.position.x, y: c.MovementState.position.y,
                autopilot: c.Autopilot ?? null,
            };
        }
        if (c.ControlledBy?.peerId === peerId && c.MovementState) {
            ship = { uuid, x: c.MovementState.position.x,
                y: c.MovementState.position.y, autopilot: c.Autopilot ?? null,
                speed: Math.hypot(c.MovementState.velocity.x,
                    c.MovementState.velocity.y) };
        }
        if (c.Planet && c.MovementState) {
            planets.push({ uuid, x: c.MovementState.position.x,
                y: c.MovementState.position.y,
                canLand: c.PlanetData?.flags?.canLand ?? null,
                isStation: c.PlanetData?.flags?.isStation ?? null });
        }
    }
    let space;
    let scale = 1;
    for (const [resource, value] of world?.resources ?? []) {
        if (resource.name === 'SpaceContainer') {
            space = { x: value.position.x, y: value.position.y };
        }
        if (resource.name === 'DisplayScaleResource' || resource.name === 'DisplayScale') {
            scale = value.global ?? 1;
        }
    }
    return { peerId, ship, planets, ships, allShips, space, scale,
        docked: document.body.classList.contains('nova-docked') };
});

/** Taps (clicks) the farthest landable planet (not a station: a fresh
 * pilot may be refused docking, which the autopilot answers by asking
 * again, as the player's own `l` would) that is on screen. */
async function tapPlanet(client) {
    const v = await view(client.page);
    if (!v.space || !v.ship) {
        throw new Error(`${client.name}: no Space resource / ship to tap from`);
    }
    const onScreen = v.planets.map(p => ({
        ...p,
        sx: (p.x + v.space.x) * v.scale, sy: (p.y + v.space.y) * v.scale,
        distance: Math.hypot(p.x - v.ship.x, p.y - v.ship.y),
    })).filter(p => p.canLand !== false && p.isStation !== true
        && p.sx > 40 && p.sx < 1000
        && p.sy > 40 && p.sy < 760)
        .sort((a, b) => b.distance - a.distance);
    const planet = onScreen[0];
    if (!planet) {
        throw new Error(`${client.name}: no landable planet on screen: `
            + JSON.stringify(v.planets));
    }
    // A tap within 45 px of ANY ship targets the ship instead (tap
    // targeting prefers ships), so tap the part of the planet's 70 px
    // pick circle farthest from every ship.
    let best = { dx: 0, dy: 0, clear: -Infinity };
    for (let dx = -60; dx <= 60; dx += 15) {
        for (let dy = -60; dy <= 60; dy += 15) {
            if (Math.hypot(dx, dy) > 60) {
                continue;
            }
            const clear = Math.min(Infinity, ...v.allShips.map(other =>
                Math.hypot(planet.x + dx - other.x, planet.y + dy - other.y)));
            if (clear > best.clear) {
                best = { dx, dy, clear };
            }
        }
    }
    planet.sx += best.dx * v.scale;
    planet.sy += best.dy * v.scale;
    const before = await client.page.evaluate(() => window.__sentRecords.length);
    await client.page.mouse.click(planet.sx, planet.sy);
    console.log(`${client.name}: tapped ${planet.uuid} at screen `
        + `(${planet.sx.toFixed(0)}, ${planet.sy.toFixed(0)}), `
        + `${planet.distance.toFixed(0)} px from the ship`);
    return { planet, before };
}

async function status(client) {
    return await client.page.evaluate(() => window.novaSim.status());
}

/** Waits for the client's docking; returns the flight's numbers. */
async function flyToDock(client, tap, shotName) {
    const t0 = Date.now();
    const start = (await status(client)).tick;
    let shot = false;
    let sawAutopilot = false;
    for (;;) {
        const v = await view(client.page);
        if (v.ship?.autopilot) {
            sawAutopilot = true;
        }
        if (!shot && Date.now() - t0 > 3000) {
            shot = true;
            await client.page.screenshot({
                path: path.join(OUT, `${shotName}_flying.png`) });
        }
        if (v.docked) {
            break;
        }
        if (Date.now() - t0 > 180000) {
            throw new Error(`${client.name}: no landing within 180 s`);
        }
        await wait(250);
    }
    const end = (await status(client)).tick;
    await wait(1500);
    await client.page.screenshot({ path: path.join(OUT, `${shotName}_landed.png`) });
    const records = await client.page.evaluate(() => window.__sentRecords);
    // The docking's own removeEntity (client/docking.ts, after the
    // simulation's LandEvent) is the landing, not the flight.
    const during = records.slice(tap.before).filter(r =>
        !(r.kinds.length === 1 && r.kinds[0] === 'removeEntity'));
    return {
        sawAutopilot, ticks: end - start, seconds: (Date.now() - t0) / 1000,
        recordsWhileFlying: during.length,
        recordKinds: during.map(r => r.kinds.join('+')),
    };
}

let ok = true;
try {
    // ---- 1. single player ----------------------------------------------
    const a = await openClient('A');
    const tapA = await tapPlanet(a);
    const single = await flyToDock(a, tapA, 'autopilot_single');
    console.log('single player:', JSON.stringify(single));
    ok &&= single.sawAutopilot && single.recordsWhileFlying === 1
        && single.recordKinds[0] === 'autopilot';
    await a.browser.close();
    browsers.splice(browsers.indexOf(a.browser), 1);

    // ---- 2. a two-client room ------------------------------------------
    const b = await openClient('B');
    const c = await openClient('C');
    for (let i = 0; i < 60; i++) {
        const seen = await view(c.page);
        if (seen.ships[(await view(b.page)).peerId]) {
            break;
        }
        await wait(500);
    }
    const bPeer = (await view(b.page)).peerId;
    if (!(await view(c.page)).ships[bPeer]) {
        throw new Error('C never saw B\'s ship: not one room?');
    }
    const tapB = await tapPlanet(b);
    // As soon as B's own display shows the flight (a short hop lands in
    // a few seconds).
    await b.page.waitForFunction(() => {
        const peer = window.communicator.uuid;
        for (const entity of window.displayWorld.entities.values()) {
            const names = new Map([...entity.components].map(([c, v]) => [c.name, v]));
            if (names.get('ControlledBy')?.peerId === peer) {
                return names.has('Autopilot');
            }
        }
        return false;
    }, { timeout: 10000, polling: 50 });
    // Mid-flight: park both on one tick and compare B's ship.
    for (const client of [b, c]) {
        await client.page.evaluate(() => window.novaSim.pause());
    }
    await wait(500);
    let tickB = (await status(b)).tick;
    let tickC = (await status(c)).tick;
    const target = Math.max(tickB, tickC) + 5;
    for (const client of [b, c]) {
        const tick = (await status(client)).tick;
        await client.page.evaluate(n => window.novaSim.step(n), target - tick);
    }
    for (let i = 0; i < 40; i++) {
        tickB = (await status(b)).tick;
        tickC = (await status(c)).tick;
        if (tickB === target && tickC === target) {
            break;
        }
        await wait(100);
    }
    await wait(500);
    const hashes = await Promise.all([b, c].map(client =>
        client.page.evaluate(() => window.novaSim.hashes())));
    const shipUuid = (await view(b.page)).ship.uuid;
    const hashOf = dump => new Map(dump.entities).get(shipUuid);
    const midFlight = {
        tick: [hashes[0].tick, hashes[1].tick],
        shipHash: [hashOf(hashes[0]), hashOf(hashes[1])],
        autopilotOnB: (await view(b.page)).ship.autopilot,
        autopilotOnC: (await view(c.page)).ships[bPeer]?.autopilot ?? null,
    };
    console.log('mid-flight:', JSON.stringify(midFlight));
    await c.page.screenshot({ path: path.join(OUT, 'autopilot_room_observer.png') });
    for (const client of [b, c]) {
        await client.page.evaluate(() => window.novaSim.resume());
    }
    const room = await flyToDock(b, tapB, 'autopilot_room');
    const statuses = await Promise.all([b, c].map(status));
    console.log('room flight:', JSON.stringify(room));
    console.log('desyncs:', statuses.map(s => s.desyncCount));
    ok &&= room.sawAutopilot && room.recordsWhileFlying === 1
        && room.recordKinds[0] === 'autopilot'
        && midFlight.tick[0] === midFlight.tick[1]
        && midFlight.shipHash[0] !== undefined
        && midFlight.shipHash[0] === midFlight.shipHash[1]
        && midFlight.autopilotOnC?.target === midFlight.autopilotOnB?.target
        && statuses.every(s => (s.desyncCount ?? 0) === 0);
} catch (error) {
    ok = false;
    console.error(error);
} finally {
    for (const browser of browsers) {
        await browser.close();
    }
}
console.log('page errors:', JSON.stringify(errors, null, 1));
ok &&= errors.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
