// How far the drawn ship's turn is out of step with the turn keys, over a
// connection with a given round trip and jitter: the check for the
// send-ahead lead (communication/send_lead.ts, #362). An input record that
// reaches the relay after its tick is logged at a later one, for everybody:
// the sender rolls back, its ship turns that much late, and goes on turning
// that much after the key is up.
//
// Drives headless Chrome (muted) against YOUR OWN server, through a delay
// proxy (scripts/lib/delay_proxy.mjs), and taps the turn keys. One browser
// per run, one after the other; nothing else should load the machine.
//
//   PORT=<server port> node scripts/turn_lag_browser.mjs
//     [RTT=0,40,80,120,200] [JITTER=0,15] [HZ=60] [SPEED=1] (lists)
//     [SPIKES=<stalls of the link: 150:3,400:10 is to 150 ms about every 3 s
//       and to 400 ms about every 10 s; delay_proxy.mjs>]
//     [COMPANY=<round trips, ms: a player (a node client) with each, tapping
//       its own turn keys in the same system>] [COMPANY_SPIKES=<theirs>]
//     [NPCS=0 (extra ships across the system, spawned by the first of them)]
//     [KINDS=fresh] (or fresh,takeoff,jump: also measured from the first
//       moment in space after a take-off and after a hyperspace jump)
//     [SHIP=nova:165] [SYSTEM=nova:130] [PLANET='planet nova:128'] [HOP=<id>]
//     [TURNS=24] [SETTLE_MS=4000 (a fresh entry's wait before the first key)]
//     [OUT=<dir for the raw json + screenshots>] [VERBOSE=1]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
//
// HZ is the display's rate: requestAnimationFrame is replaced by a timer
// for anything but 60. Key events are dispatched from inside the page.
//
// Prints one line per measurement:
//  - retimed: the player's records the relay logged later than stamped, of
//    all it sent (the key events, and an entry's own insertions);
//  - extra turn: how much further the drawn ship turned after the release,
//    in ms of its turn rate (median / max / least; a negative one stopped
//    short). +-8 ms is half a tick: the simulation takes keys at tick
//    boundaries;
//  - sim lag: while a key is held, how many ms the simulation's own turn
//    (the snapshots) trails the key;
//  - settle: ms after the release until the drawn heading is still;
//  - frame p95/max: ms between drawn frames;
//  - lead: the sender's lead on the relay's clock, in ms (if the build
//    reports it), at the first key and at the last;
//  - rate: the least and greatest simulation rate while measuring.
// Exit code 1 on console errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { delayProxy, parseSpikes } from './lib/delay_proxy.mjs';
import { flyPeer } from './lib/node_peer.mjs';

const list = (value, fallback) => (value ?? fallback).split(',').map(Number);
const PORT = Number(process.env.PORT ?? '8473');
const RTTS = list(process.env.RTT, '0,40,80,120,200');
const JITTERS = list(process.env.JITTER, '0,15');
const HZS = list(process.env.HZ, '60');
const SPEEDS = list(process.env.SPEED, '1');
const KINDS = (process.env.KINDS ?? 'fresh').split(',');
const SPIKES = parseSpikes(process.env.SPIKES);
const COMPANY = process.env.COMPANY ? list(process.env.COMPANY) : [];
const NPCS = Number(process.env.NPCS ?? '0');
const { VERBOSE } = process.env;
const SHIP = process.env.SHIP ?? 'nova:165';
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const PLANET = process.env.PLANET ?? 'planet nova:128';
const TURNS = Number(process.env.TURNS ?? '24');
const SETTLE_MS = Number(process.env.SETTLE_MS ?? '4000');
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-turn-lag-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

function installRecorder(hz) {
    if (hz !== 60) {
        const period = 1000 / hz;
        let queue = [], next = performance.now(), scheduled = false, id = 0;
        const flush = () => {
            scheduled = false;
            const callbacks = queue;
            queue = [];
            const now = performance.now();
            for (const callback of callbacks) {
                try { callback(now); } catch (e) { console.error(e); }
            }
        };
        window.requestAnimationFrame = callback => {
            queue.push(callback);
            if (!scheduled) {
                scheduled = true;
                next = Math.max(next + period, performance.now());
                setTimeout(flush, Math.max(0, next - performance.now()));
            }
            return ++id;
        };
        window.cancelAnimationFrame = () => { };
    }
    const rec = window.__turnLag = { frames: [], keys: [], kinds: [] };
    const named = (map, name) => {
        for (const [key, value] of map) if (key.name === name) return value;
        return undefined;
    };
    let cached;
    const player = () => {
        const world = window.displayWorld;
        if (!world) return undefined;
        // (The entity is looked up anew: a landing replaces it.)
        const known = cached?.world === world && world.entities.get(cached.uuid);
        if (known) return known;
        for (const [uuid, entity] of world.entities) {
            // (PlayerShipSelector's own name is ShipControl.)
            if ([...entity.components.keys()].some(c => c.name === 'ShipControl')) {
                cached = { world, uuid };
                return entity;
            }
        }
        return undefined;
    };
    let lastRotation, snapshot, lastKind;
    const install = () => {
        const app = window.app;
        if (!app?.ticker) { setTimeout(install, 50); return; }
        // Ahead of the frame pump's tick: a rotation the last frame did
        // not draw is a snapshot that landed since. (The ROTATION object:
        // frames update the MovementState itself in place.)
        app.ticker.add(() => {
            const kind = window.novaClientState?.().kind;
            if (kind !== lastKind) {
                rec.kinds.push({ t: performance.now(), kind });
                lastKind = kind;
            }
            const movement = player() && named(player().components, 'MovementState');
            snapshot = movement && movement.rotation !== lastRotation
                ? { rot: movement.rotation.angle } : undefined;
        }, null, 50);
        // After the draw: what this frame showed.
        app.ticker.add(() => {
            const entity = player();
            const movement = entity && named(entity.components, 'MovementState');
            if (!movement) return;
            lastRotation = movement.rotation;
            rec.position = { x: movement.position.x, y: movement.position.y };
            const pacing = window.novaSim?.pacing;
            rec.frames.push({
                t: performance.now(), rot: movement.rotation.angle, snapshot,
                turnRate: named(entity.components, 'MovementPhysics')?.turnRate,
                behind: pacing?.behindTicks, rate: pacing?.rate,
            });
        }, null, -50);
    };
    install();
}

const status = page => page.evaluate(async () => {
    const { rollbackEvents, leadMs, tick, desyncCount } = await window.novaSim.status();
    return { events: rollbackEvents ?? {}, leadMs, tick, desyncCount };
});

/** Taps the turn keys TURNS times and measures each release. */
async function measure(page, name, eventsBefore) {
    const before = await status(page);
    const t0 = await page.evaluate(() => performance.now());
    await page.evaluate(async turns => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const key = (type, code) => {
            window.__turnLag.keys.push({ t: performance.now(), type, code });
            document.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true }));
        };
        for (let i = 0; i < turns; i++) {
            const code = i % 2 ? 'ArrowRight' : 'ArrowLeft';
            key('keydown', code);
            await sleep(200 + (i * 37) % 300);
            key('keyup', code);
            await sleep(450 + (i * 53) % 200);
        }
    }, TURNS);
    const after = await status(page);
    const rec = await page.evaluate(() => window.__turnLag);
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ t0, before, after, ...rec }));
    const events = {};
    for (const [event, count] of Object.entries(after.events)) {
        const more = count - ((eventsBefore ?? before.events)[event] ?? 0);
        if (more) events[event] = more;
    }
    return { ...analyze(rec, t0), events, leadFirst: before.leadMs, leadLast: after.leadMs,
        desyncs: after.desyncCount };
}

function analyze(rec, t0) {
    const DEG = 180 / Math.PI;
    const wrap = d => d - 2 * Math.PI * Math.round(d / 2 / Math.PI);
    const frames = rec.frames.filter(f => f.t > t0 - 500);
    let unwrapped = 0, previous;
    for (const f of frames) {
        if (previous !== undefined) unwrapped += wrap(f.rot - previous);
        previous = f.rot;
        f.drawn = unwrapped * DEG;
        if (f.snapshot) f.sim = (unwrapped + wrap(f.snapshot.rot - f.rot)) * DEG;
    }
    const rates = frames.map(f => f.rate).filter(Number.isFinite);
    // Degrees a ms of real time: the room may run at 2x.
    const speed = frames.at(-1).rate > 1.5 ? 2 : 1;
    const perMs = frames[frames.length >> 1].turnRate * DEG / 1000 * speed;
    const keys = rec.keys.filter(k => k.t >= t0);
    const extra = [], simLag = [], settle = [];
    for (let i = 0; i + 1 < keys.length; i += 2) {
        const down = keys[i].t, up = keys[i + 1].t;
        const dir = keys[i].code === 'ArrowRight' ? 1 : -1;
        const start = frames.filter(f => f.t < down).at(-1);
        const atRelease = frames.filter(f => f.t <= up).at(-1);
        const released = frames.filter(f => f.t > up && f.t < up + 400);
        if (!start || !released.length) continue;
        const end = released.at(-1);
        extra.push(dir * (end.drawn - atRelease.drawn) / perMs);
        settle.push(Math.max(0, ...released
            .filter(f => Math.abs(f.drawn - end.drawn) > 0.1).map(f => f.t - up)));
        for (const f of frames) {
            if (f.sim !== undefined && f.t > down + 100 && f.t <= up) {
                simLag.push((f.t - down) - dir * (f.sim - start.drawn) / perMs);
            }
        }
    }
    const intervals = frames.slice(1).map((f, i) => f.t - frames[i].t);
    return { keys: keys.length, extra: stats(extra), simLag: stats(simLag),
        settle: stats(settle), frameMs: stats(intervals), rate: stats(rates),
        behind: stats(frames.map(f => f.behind)) };
}

function stats(values) {
    const v = values.filter(Number.isFinite).sort((a, b) => a - b);
    const round = x => Number(x.toFixed(3));
    return v.length ? { n: v.length, median: round(v[v.length >> 1]),
        p95: round(v[Math.floor(0.95 * (v.length - 1))]),
        least: round(v[0]), max: round(v.at(-1)) } : null;
}

async function waitInSpace(page, systemId) {
    await page.waitForFunction(id => {
        const state = window.novaClientState?.();
        return state?.kind === 'inSpace' && (!id || state.system?.systemId === id)
            && window.novaSim?.pacing !== undefined;
    }, { timeout: 180000, polling: 10 }, systemId);
}

/** Lands on PLANET on the autopilot, waits there, and takes off again. */
async function takeOff(page) {
    await page.evaluate(planet => window.novaAutopilot.navigateTo(planet), PLANET);
    await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
        { timeout: 120000 });
    await sleep(4000);
    for (let tries = 0; tries < 60; tries++) {
        const target = await page.evaluate(() => {
            const wanted = ['Button:No', 'Button:Refuse', 'Button:OK', 'Button:Okay', 'Button:Done', 'Button:Leave'];
            const found = new Map();
            (function walk(c) {
                if (c.name && c.worldVisible && wanted.includes(c.name) && !found.has(c.name)) found.set(c.name, c);
                for (const child of c.children ?? []) walk(child);
            })(window.app.stage);
            const button = wanted.map(name => found.get(name)).find(Boolean);
            if (!button) return undefined;
            const b = button.getBounds();
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        });
        if (target) await page.mouse.click(target.x, target.y);
        else await page.keyboard.press('KeyD');
        await sleep(200);
        if (await page.evaluate(() => window.novaClientState?.().kind === 'inSpace')) break;
    }
    await waitInSpace(page);
}

/** Plots a one-hop route and jumps it. */
async function jump(page) {
    const hop = await page.evaluate(async wanted => {
        const from = window.novaClientState().system.systemId;
        return wanted ?? (await window.simulationGameData.data.System.get(from)).links[0];
    }, process.env.HOP);
    await page.keyboard.press('KeyM', { delay: 80 });
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(1000);
    await page.evaluate(to => window.novaStarmap.systemGraph.clickSystem(to, true), hop);
    await sleep(300);
    await page.keyboard.press('Escape', { delay: 80 });
    await sleep(800);
    // Out of the no-jump zone, then jump.
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        const position = window.__turnLag.position;
        return position && Math.hypot(position.x, position.y) > 1400;
    }, { timeout: 60000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await page.keyboard.down('KeyJ');
    await page.waitForFunction(() => window.novaClientState?.().kind !== 'inSpace',
        { timeout: 60000, polling: 20 });
    await page.keyboard.up('KeyJ');
    await waitInSpace(page, hop);
}

async function holdCapsLock(page) {
    // Headless Chrome keeps no Caps Lock state: report it the way the game
    // reads it (as entry_control_lag.mjs does).
    await page.evaluate(() => {
        for (const Event of [KeyboardEvent, MouseEvent]) {
            const original = Event.prototype.getModifierState;
            Event.prototype.getModifierState = function (key) {
                return key === 'CapsLock' || original.call(this, key);
            };
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft' }));
    });
    await page.waitForFunction(() => window.novaSim?.pacing?.speed === 2, { timeout: 10000 });
}

/** The other players: in the system first, and flying until `stop`. */
async function makeCompany() {
    const peers = [];
    for (const [i, rttMs] of COMPANY.entries()) {
        peers.push(await flyPeer({ name: `company${i}`, port: PORT, rttMs,
            spikes: parseSpikes(process.env.COMPANY_SPIKES), seed: i + 2,
            system: SYSTEM, ship: SHIP, npcs: i === 0 ? NPCS : 0, offsetMs: 310 * i,
            dist: process.env.DIST && path.resolve(process.env.DIST) }));
    }
    return {
        vote: fast => peers.forEach(peer => peer.vote(fast)),
        async stop() {
            for (const peer of peers) {
                const report = await peer.report();
                if (VERBOSE) console.error(JSON.stringify(report));
                if (report.desyncs) errors.push(`${report.peer}: ${report.desyncs} desyncs`);
                peer.stop();
            }
        },
    };
}

const errors = [];
async function run({ rtt, jitter, hz, speed }) {
    const company = await makeCompany();
    const proxy = await delayProxy({ target: PORT, rttMs: rtt, jitterMs: jitter,
        spikes: SPIKES });
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 180000,
        // Metal on a Mac; elsewhere (Linux, no GPU) software GL, without
        // which PIXI finds no renderer and the page never enters space.
        args: [...(process.platform === 'darwin' ? ['--use-angle=metal']
            : ['--use-gl=angle', '--use-angle=swiftshader',
                '--enable-unsafe-swiftshader', '--no-sandbox']), '--mute-audio', '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
            '--window-size=1400,900'],
        defaultViewport: { width: 1400, height: 900 },
        userDataDir: path.join(os.tmpdir(), `nova-turn-lag-${process.pid}-${Date.now()}`),
    });
    const label = `rtt${rtt}_j${jitter}_${hz}hz_${speed}x`;
    try {
        const page = await browser.newPage();
        page.on('console', m => {
            if (m.type() === 'error') errors.push(`${label}: ${m.text().slice(0, 300)}`);
            if (VERBOSE) console.error('[page]', m.type(), m.text().slice(0, 300));
        });
        page.on('pageerror', e => errors.push(`${label}: ${String(e).slice(0, 300)}`));
        await page.evaluateOnNewDocument(installRecorder, hz);
        // Straight to the server without a delay to wait out, with one.
        await page.goto(`http://localhost:${rtt || jitter || SPIKES.length ? proxy.port : PORT}`
            + `/?reset=1&mute=1&ship=${SHIP}&system=${SYSTEM}`,
            { waitUntil: 'domcontentloaded', timeout: 120000 });
        await waitInSpace(page);
        company.vote(speed === 2);
        if (speed === 2) await holdCapsLock(page);
        for (const kind of KINDS) {
            // A new system is a new simulation, its event counts from 0; a
            // take-off goes on in the same one.
            let eventsBefore;
            if (kind === 'fresh') {
                await sleep(SETTLE_MS);
            } else if (kind === 'takeoff') {
                eventsBefore = (await status(page)).events;
                await takeOff(page);
            } else if (kind === 'jump') {
                eventsBefore = {};
                await jump(page);
            }
            const name = `${label}_${kind}`;
            const r = await measure(page, name, eventsBefore);
            await page.screenshot({ path: path.join(OUT, `${name}.png`) });
            print({ kind, rtt, jitter, hz, speed, stalls: proxy.stalls(), ...r });
        }
    } catch (e) {
        errors.push(`${label}: run failed: ${e}`);
        console.error(`${label} failed:`, e);
        try {
            const pages = await browser.pages();
            await pages.at(-1).screenshot({ path: path.join(OUT, `${label}_failure.png`) });
        } catch { /* best effort */ }
    } finally {
        await browser.close();
        proxy.close();
        await company.stop();
    }
}

const COLUMNS = [['entry', 8], ['rtt', 5], ['jitter', 7], ['hz', 4], ['speed', 6],
    ['retimed', 9], ['extra turn med/max/least', 25], ['sim lag med/max', 16],
    ['settle med', 11], ['frame p95/max', 14], ['lead first/last', 16], ['rate', 14], ['events', 0]];
console.log(COLUMNS.map(([name, width]) => name.padEnd(width)).join(' '));
function print(r) {
    const n = (value, digits = 0) => value === undefined || value === null
        ? '-' : value.toFixed(digits);
    const { retimed = 0, ...events } = r.events;
    const cells = [r.kind, n(r.rtt), n(r.jitter), n(r.hz), `${r.speed}x`,
        `${retimed}/${r.keys}`,
        `${n(r.extra?.median)} / ${n(r.extra?.max)} / ${n(r.extra?.least)}`,
        `${n(r.simLag?.median)} / ${n(r.simLag?.max)}`, n(r.settle?.median),
        `${n(r.frameMs?.p95)} / ${n(r.frameMs?.max)}`,
        `${n(r.leadFirst)} / ${n(r.leadLast)}`,
        `${n(r.rate?.least, 3)}-${n(r.rate?.max, 3)}`,
        (SPIKES.length ? `stalls ${r.stalls} ` : '') + JSON.stringify(events) + (r.desyncs ? ` DESYNCS ${r.desyncs}` : '')];
    console.log(cells.map((cell, i) => cell.padEnd(COLUMNS[i][1])).join(' '));
}

for (const hz of HZS) {
    for (const speed of SPEEDS) {
        for (const jitter of JITTERS) {
            for (const rtt of RTTS) {
                await run({ rtt, jitter, hz, speed });
            }
        }
    }
}
if (errors.length) {
    console.error(`${errors.length} console errors:`);
    for (const e of errors.slice(0, 10)) console.error('  ' + e);
}
process.exit(errors.length ? 1 : 0);
