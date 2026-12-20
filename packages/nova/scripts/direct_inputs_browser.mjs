// Direct connections between players (#420, client/direct_connections.ts),
// in two real browsers: that they connect only when both have the setting
// on, that the other player's inputs then come sooner and cost shallower
// rollbacks, and that nothing but the delay changes when the direct
// connection is killed in mid-flight, when a socket reconnects, and when a
// player jumps to another system and back.
//
// Starts a server of its own and two headless Chromes (muted), each behind
// its own delay proxy (scripts/lib/delay_proxy.mjs), so the server's path
// has a round trip of RTT for each while the direct one is this machine's
// loopback. Nothing else should load the machine.
//
//   CHROME_PATH=<a Chrome> node scripts/direct_inputs_browser.mjs
//     [RTT=80 (each player's round trip to the server, ms)] [SECONDS=20]
//     [SHIP=nova:165] [SYSTEM=nova:130] [HOP=<a neighbouring system>]
//     [STEPS=off,on,kill,reconnect,jump,dialog] [OUT=<dir for screenshots>]
//     [VERBOSE=1]
//   (from packages/nova, after a build)
//
// Prints one line per step: how each player reaches the other, the mean and
// greatest rollback depth in ticks while both tapped their keys, how much
// sooner the other's inputs came directly (ms), and what the simulation did
// with the direct copies. Exit code 1 on a console error, a desync (either
// player's count, or a line in the server's log), or a step that did not
// come out as it should.
//
// The browsers are told not to hide their local addresses behind mDNS names
// (WebRtcHideLocalIpsWithMdns): two headless Chromes on one machine cannot
// resolve each other's. Players' browsers keep the default.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { delayProxy } from './lib/delay_proxy.mjs';

const { env } = process;
const RTT = Number(env.RTT ?? '80');
const SECONDS = Number(env.SECONDS ?? '20');
const SHIP = env.SHIP ?? 'nova:165';
const SYSTEM = env.SYSTEM ?? 'nova:130';
const STEPS = (env.STEPS ?? 'off,on,kill,reconnect,jump,dialog').split(',');
const OUT = env.OUT ?? path.join(os.tmpdir(), `nova-direct-${process.pid}`);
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

/** In the page: counts the connections made, and can kill them. */
function instrument() {
    const made = window.__directMade = [];
    const Original = window.RTCPeerConnection;
    window.RTCPeerConnection = function (...args) {
        const connection = new Original(...args);
        made.push(connection);
        return connection;
    };
    window.RTCPeerConnection.prototype = Original.prototype;
}

async function player(name) {
    const proxy = await delayProxy({ target: PORT, rttMs: RTT });
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 180000,
        args: ['--mute-audio', '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--disable-features=WebRtcHideLocalIpsWithMdns',
            '--enable-unsafe-swiftshader', '--window-size=1000,700'],
        defaultViewport: { width: 1000, height: 700 },
        userDataDir: path.join(os.tmpdir(), `nova-direct-${process.pid}-${name}`),
    });
    const page = await browser.newPage();
    page.on('console', m => {
        if (m.type() === 'error') errors.push(`${name}: ${m.text().slice(0, 300)}`);
        if (env.VERBOSE) console.error(`[${name}]`, m.type(), m.text().slice(0, 300));
    });
    page.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
    await page.evaluateOnNewDocument(instrument);
    await page.goto(`http://localhost:${proxy.port}/?reset=1&mute=1&ship=${SHIP}`
        + `&system=${SYSTEM}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await inSpace(page, SYSTEM);
    return { name, proxy, browser, page };
}

async function inSpace(page, systemId) {
    await page.waitForFunction(id => {
        const state = window.novaClientState?.();
        return state?.kind === 'inSpace' && (!id || state.system?.systemId === id)
            && window.novaSim?.pacing !== undefined;
    }, { timeout: 180000, polling: 50 }, systemId);
}

const setting = ({ page }, on) => page.evaluate(value => {
    window.novaSettings.enhancements = { enhDirectInputs: value };
}, on);

const read = ({ page }) => page.evaluate(async () => {
    const status = await window.novaSim.status();
    const direct = await window.novaSim.direct();
    return {
        made: window.__directMade.length, players: direct.players,
        gainMs: direct.gainMs, events: direct.events,
        depth: status.rollbackDepth, desyncs: status.desyncCount,
        uuid: window.communicator.uuid,
    };
});

/** Until both reach each other as `state` ('direct' or 'server'). */
async function reach(players, state) {
    for (const { page, name } of players) {
        await page.waitForFunction(async wanted => {
            const { players } = await window.novaSim.direct();
            return players.length === 1 && players[0].state === wanted;
        }, { timeout: 40000, polling: 200 }, state).catch(() => {
            errors.push(`${name} never reached the other as '${state}'`);
        });
    }
}

/** Both tap their turn and thrust keys for SECONDS. */
async function play(players) {
    await Promise.all(players.map(({ page }, i) => page.evaluate(async (seconds, offset) => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const key = (type, code) => document.dispatchEvent(
            new KeyboardEvent(type, { code, key: code, bubbles: true }));
        await sleep(offset);
        const until = performance.now() + seconds * 1000;
        for (let i = 0; performance.now() < until; i++) {
            const code = ['ArrowLeft', 'ArrowRight', 'ArrowUp'][i % 3];
            key('keydown', code);
            await sleep(150 + (i * 37) % 200);
            key('keyup', code);
            await sleep(250 + (i * 53) % 200);
        }
    }, SECONDS, i * 310)));
}

const lines = [];
/** Plays, and prints what it cost. */
async function measure(label, players, before) {
    before ??= await Promise.all(players.map(read));
    await play(players);
    const after = await Promise.all(players.map(read));
    const result = after.map((now, i) => {
        // (A new system is a new simulation: its counts start over.)
        const was = now.depth.count >= before[i].depth.count
            ? before[i] : { depth: { count: 0, sum: 0 }, events: {} };
        const rollbacks = now.depth.count - was.depth.count;
        const events = Object.fromEntries(Object.entries(now.events)
            .map(([event, count]) => [event.replace('direct', '').toLowerCase(),
                count - (was.events[event] ?? 0)]).filter(([, count]) => count));
        return {
            reach: now.players.map(p => p.state + (p.roundTripMs !== undefined
                ? ` ${p.roundTripMs.toFixed(1)} ms` : '')).join(',') || 'alone',
            rollbacks, meanDepth: rollbacks
                ? (now.depth.sum - was.depth.sum) / rollbacks : 0,
            gainMs: now.gainMs, events, desyncs: now.desyncs, made: now.made,
        };
    });
    for (const [i, r] of result.entries()) {
        const line = `${label.padEnd(10)} ${players[i].name}  ${r.reach.padEnd(16)} `
            + `rollbacks ${String(r.rollbacks).padStart(4)}  mean depth `
            + `${r.meanDepth.toFixed(2).padStart(5)}  sooner `
            + `${r.gainMs === undefined ? '    -' : r.gainMs.toFixed(1).padStart(5)} ms  `
            + `connections made ${r.made}  ${JSON.stringify(r.events)}`
            + (r.desyncs ? `  DESYNCS ${r.desyncs}` : '');
        lines.push(line);
        console.log(line);
        if (r.desyncs) errors.push(`${label}: ${players[i].name} desynced`);
    }
    await players[0].page.screenshot({ path: path.join(OUT, `${label}.png`) });
    return result;
}

const expect = (ok, what) => { if (!ok) errors.push(what); };

/** Plots a one-hop route to `hop` and jumps it. */
async function jump({ page }, hop) {
    await page.keyboard.press('KeyM', { delay: 80 });
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(1000);
    await page.evaluate(to => window.novaStarmap.systemGraph.clickSystem(to, true), hop);
    await sleep(300);
    await page.keyboard.press('Escape', { delay: 80 });
    await sleep(800);
    // Out of the no-jump zone, then jump.
    await page.keyboard.down('ArrowUp');
    await sleep(9000);
    await page.keyboard.up('ArrowUp');
    await page.keyboard.down('KeyJ');
    await page.waitForFunction(() => window.novaClientState?.().kind !== 'inSpace',
        { timeout: 90000, polling: 50 });
    await page.keyboard.up('KeyJ');
    await inSpace(page, hop);
}

let players = [];
try {
    await listening;
    players = [await player('a'), await player('b')];
    await sleep(4000);
    let off, on;
    if (STEPS.includes('off')) {
        // Off, and one of two on: nothing is made.
        off = await measure('off', players);
        await setting(players[0], true);
        await sleep(3000);
        const made = (await Promise.all(players.map(read))).map(r => r.made);
        expect(made.every(count => count === 0),
            `a connection was made with one player's setting off: ${made}`);
    }
    await Promise.all(players.map(p => setting(p, true)));
    await reach(players, 'direct');
    if (STEPS.includes('on')) {
        await sleep(1000);
        on = await measure('on', players);
        if (off) {
            for (const i of [0, 1]) {
                expect(on[i].meanDepth < off[i].meanDepth,
                    `${players[i].name}: rollbacks no shallower directly `
                    + `(${on[i].meanDepth.toFixed(2)} against ${off[i].meanDepth.toFixed(2)})`);
                expect((on[i].events.confirmed ?? 0) > 0,
                    `${players[i].name}: no direct copy was confirmed`);
            }
        }
    }
    if (STEPS.includes('kill')) {
        // The direct connection dies half way through the keys.
        const before = await Promise.all(players.map(read));
        const playing = measure('kill', players, before);
        await sleep(SECONDS * 500);
        await players[0].page.evaluate(() => {
            for (const connection of window.__directMade) connection.close();
        });
        const killed = await playing;
        await reach(players, 'server');
        expect(killed.every(r => r.made === before[0].made || r.made === before[1].made),
            'a connection was made again after the direct one died');
    }
    if (STEPS.includes('reconnect')) {
        // a's socket goes away and comes back: a new uuid, and a new try.
        const { uuid } = await read(players[0]);
        players[0].proxy.drop();
        await players[0].page.waitForFunction(old =>
            window.communicator.uuid !== undefined && window.communicator.uuid !== old,
            { timeout: 60000, polling: 100 }, uuid);
        await reach(players, 'direct');
        await sleep(3000);
        await measure('reconnect', players);
    }
    if (STEPS.includes('jump')) {
        const hop = env.HOP ?? await players[0].page.evaluate(async from =>
            (await window.simulationGameData.data.System.get(from)).links[0], SYSTEM);
        await jump(players[0], hop);
        await sleep(2000);
        const away = await Promise.all(players.map(read));
        expect(away.every(r => r.players.length === 0),
            `still reaching each other from different systems: ${JSON.stringify(away.map(r => r.players))}`);
        await jump(players[0], SYSTEM);
        await reach(players, 'direct');
        await sleep(3000);
        await measure('jump back', players);
    }
    if (STEPS.includes('dialog')) {
        // The setting itself: Preferences > NovaJS Enhancements..., off
        // until the player ticks it, and saved with the pilot.
        const { page } = players[0];
        await page.evaluate(() => { window.novaSettings.enhancements = {}; });
        await reach(players, 'server');
        const madeBefore = (await read(players[1])).made;
        await sleep(2000);
        expect((await read(players[1])).made === madeBefore,
            'a connection was made after one player switched the setting off');
        // (The title screen, as a page opened without a ship to fly.)
        await page.goto(`http://localhost:${players[0].proxy.port}/?mute=1`,
            { waitUntil: 'networkidle2', timeout: 120000 });
        await page.waitForFunction(() => window.novaClientState?.().kind === 'title',
            { timeout: 60000 });
        await sleep(1500);
        await page.keyboard.press('p');
        await page.waitForSelector('[data-testid="prefs-enhancements"]', { timeout: 10000 });
        await page.click('[data-testid="prefs-enhancements"]');
        const box = '[data-testid="enh-enhDirectInputs"]';
        await page.waitForSelector(box, { timeout: 10000 });
        await page.$eval(box, element => element.scrollIntoView({ block: 'center' }));
        expect(await page.$eval(box, element => element.checked) === false,
            'the Direct connections box starts ticked');
        const row = await page.$eval(box, element =>
            element.closest('label, div').parentElement.textContent);
        expect(/IP address/.test(row), `the row does not mention the IP address: ${row}`);
        await page.click(box);
        await page.screenshot({ path: path.join(OUT, 'dialog.png') });
        await page.click('[data-testid="enh-ok"]');
        await sleep(300);
        await page.click('[data-testid="prefs-ok"]');
        await sleep(500);
        expect(await page.evaluate(() =>
            window.novaSettings.enhancements.enhDirectInputs) === true,
            'ticking the box did not turn direct connections on');
        console.log('dialog     the box starts unticked, names the IP address, and is saved');
    }
    await sleep(3000);
} catch (error) {
    errors.push(`run failed: ${error?.stack ?? error}`);
    for (const { page, name } of players) {
        await page.screenshot({ path: path.join(OUT, `failure_${name}.png`) })
            .catch(() => { });
    }
} finally {
    for (const { browser, proxy } of players) {
        await browser.close().catch(() => { });
        proxy.close();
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
