/**
 * Headless-browser check of map outfits that explore around each arrival
 * (reference "Kept map outfits (toposense)"; spaceport/map_outfit.ts): a
 * fresh pilot's save is rewritten to carry OUTFITS and control BITS, with
 * an empty discovery record, and reloaded into flight. The ship then jumps
 * HOPS times along first-unvisited links; after each arrival the script
 * reads every system's discovery level (window.novaDiscovery) and the
 * player's outfit counts, and prints which systems became "landed" (level
 * 2) and how many jumps each is from the arrival and from the departure.
 *
 *   PORT=<own server port> node scripts/map_outfit_arrival_browser.mjs
 *       [SYSTEM=nova:128] [OUTFITS=nova:251:1,...] [BITS=nova:450,...]
 *       [HOPS=2] [EXPECT_RADIUS=2] [LAND=<spöb id>] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * The Vell-os Topographic Sense with Matthew's plug-ins:
 *   OUTFITS=nova:251:1 BITS=nova:450
 * ARPIA's Topographic Sensor (its OnPurchase already ran: b972 set, one
 * Arpia Area Map granted):
 *   OUTFITS=arpia:455:1,arpia:492:1 BITS=arpia:972
 *
 * With LAND (a stellar of the last system reached), the ship then lands
 * there, leaves, and the lift-off's reveals are printed too (a map granted
 * while docked is settled at the lift-off).
 *
 * With EXPECT_RADIUS set, exit 0 only when every arrival revealed at least
 * one system and every revealed system is within that many jumps of the
 * arrival, and the page logged no errors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const OUTFITS = (process.env.OUTFITS ?? 'nova:251:1').split(',')
    .filter(Boolean).map(s => {
        const parts = s.split(':');
        return [`${parts[0]}:${parts[1]}`, Number(parts[2] ?? '1')];
    });
const BITS = (process.env.BITS ?? '').split(',').filter(Boolean)
    .map(s => { const [ns, bit] = s.split(':'); return [ns, Number(bit)]; });
const HOPS = Number(process.env.HOPS ?? '2');
const EXPECT_RADIUS = process.env.EXPECT_RADIUS === undefined
    ? undefined : Number(process.env.EXPECT_RADIUS);
const OUT = process.env.OUT ?? os.tmpdir();
/** A stellar (spöb id) of the last system to land on and lift off from. */
const LAND = process.env.LAND;
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-map-arrival-${process.pid}`),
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
const shot = name => page.screenshot({
    path: path.join(OUT, `map_arrival_${name}.png`) });
async function clickNamed(name, pause = 1200) {
    const at = await page.evaluate(wanted => {
        let found;
        const walk = c => {
            if (found || (c !== window.app.stage && !c.worldVisible)) {
                return;
            }
            if (c.name === wanted) {
                found = c;
                return;
            }
            (c.children ?? []).forEach(walk);
        };
        walk(window.app.stage);
        if (!found) {
            return undefined;
        }
        const b = found.getBounds();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }, name);
    if (!at) {
        throw new Error(`no visible ${name}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}
async function inSpace(systemId) {
    await page.waitForFunction(id => window.novaClientState?.().kind === 'inSpace'
        && (!id || window.novaClientState().system.systemId === id)
        && window.novaDiscovery,
    { timeout: 180000, polling: 50 }, systemId);
}

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + '&enter=1', { waitUntil: 'networkidle2', timeout: 120000 });
await inSpace(SYSTEM);
await wait(3000);
const edited = await page.evaluate((outfits, bits) => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    const counts = new Map(save.data.outfits);
    for (const [id, n] of outfits) {
        counts.set(id, (counts.get(id) ?? 0) + n);
    }
    save.data.outfits = [...counts];
    save.data.controlBits = [...(save.data.controlBits ?? []), ...bits];
    save.data.discovery = [];
    return JSON.stringify(save);
}, OUTFITS, BITS);
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await page.goto(`http://localhost:${PORT}/?mute=1&enter=1`,
    { waitUntil: 'networkidle2', timeout: 120000 });
await inSpace(SYSTEM);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await wait(4000);

/** Every system's level, the link graph and the player's outfits. */
const read = () => page.evaluate(async () => {
    const ids = (await window.simulationGameData.ids).System;
    const levels = {};
    for (const id of ids) {
        const level = window.novaDiscovery.level(id);
        if (level > 0) {
            levels[id] = level;
        }
    }
    const outfits = {};
    for (const [key, value] of window.myShip?.components ?? []) {
        if (key.name === 'OutfitsStateComponent') {
            for (const [id, { count }] of value) {
                outfits[id] = count;
            }
        }
    }
    return { system: window.novaClientState().system.systemId, levels,
        outfits };
});
const links = new Map();
async function linksOf(id) {
    if (!links.has(id)) {
        links.set(id, await page.evaluate(async s =>
            (await window.simulationGameData.data.System.get(s)).links, id));
    }
    return links.get(id);
}
/** Breadth-first jump distances from `from`, up to `depth`. */
async function distances(from, depth = 6) {
    const dist = new Map([[from, 0]]);
    let frontier = [from];
    for (let d = 1; d <= depth; d++) {
        const next = [];
        for (const s of frontier) {
            for (const n of await linksOf(s)) {
                if (!dist.has(n)) {
                    dist.set(n, d);
                    next.push(n);
                }
            }
        }
        frontier = next;
    }
    return dist;
}

/** Plots a one-jump route to the first neighbour the map can route to
 * that is not in `visited`; returns it (undefined: none). */
async function jumpOnwards(visited) {
    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(800);
    const hop = await page.evaluate(seen => {
        const graph = window.novaStarmap.systemGraph;
        const next = [...graph.routes.entries()]
            .filter(([id, p]) => p.length === 1 && !seen.includes(id)
                && id.startsWith('nova:'))
            .map(([id]) => id).sort()[0];
        if (next) {
            graph.onClickSystem(next, false);
        }
        return next;
    }, [...visited]);
    if (!hop) {
        await page.keyboard.press('Escape');
        return undefined;
    }
    await wait(300);
    await page.keyboard.press('Escape');
    await wait(500);
    await page.keyboard.down('ArrowUp');
    await wait(2500);
    await page.keyboard.up('ArrowUp');
    let left = false;
    for (let attempt = 0; attempt < 6 && !left; attempt++) {
        await page.keyboard.down('KeyJ');
        try {
            await page.waitForFunction(
                () => window.novaClientState?.().kind !== 'inSpace',
                { timeout: 8000, polling: 20 });
            left = true;
        } catch {
            await page.keyboard.up('KeyJ');
            await page.keyboard.down('ArrowUp');
            await wait(1500);
            await page.keyboard.up('ArrowUp');
        }
    }
    await page.keyboard.up('KeyJ');
    if (!left) {
        await shot('no-jump');
        const route = await page.evaluate(() => {
            for (const [key, value] of window.myShip?.components ?? []) {
                if (/JumpRoute|Fuel/.test(key.name)) {
                    console.log(key.name);
                }
            }
            return [...(window.myShip?.components ?? [])]
                .filter(([key]) => /JumpRoute|Fuel/.test(key.name))
                .map(([key, value]) => [key.name, JSON.stringify(value)]);
        });
        throw new Error(`the jump never started (to ${hop}): `
            + JSON.stringify(route));
    }
    await inSpace(hop);
    await wait(5000);
    return hop;
}

const steps = [];
let before = await read();
steps.push({ at: 'start', system: before.system, outfits: before.outfits,
    landed: Object.keys(before.levels).filter(id => before.levels[id] >= 2) });
await shot('start');
const visited = new Set([before.system]);
let ok = true;
for (let hopIndex = 0; hopIndex < HOPS; hopIndex++) {
    const from = before.system;
    const hop = await jumpOnwards(visited);
    if (!hop) {
        break;
    }
    visited.add(hop);
    const after = await read();
    const fromArrival = await distances(hop);
    const fromDeparture = await distances(from);
    const revealed = Object.keys(after.levels).filter(id =>
        after.levels[id] >= 2 && (before.levels[id] ?? 0) < 2);
    steps.push({ at: `arrival ${hopIndex + 1}`, from, to: hop,
        outfits: after.outfits,
        revealed: revealed.map(id => ({ id,
            fromArrival: fromArrival.get(id) ?? '>6',
            fromDeparture: fromDeparture.get(id) ?? '>6' })) });
    if (EXPECT_RADIUS !== undefined) {
        if (revealed.length === 0 || revealed.some(id =>
            (fromArrival.get(id) ?? 99) > EXPECT_RADIUS)) {
            ok = false;
        }
    }
    await shot(`arrival${hopIndex + 1}`);
    before = after;
}
if (LAND) {
    // Land (the landing's day runs the crons while docked), Leave, and
    // read what the lift-off settled around this system.
    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        LAND);
    try {
        await page.waitForFunction(
            () => document.body.classList.contains('nova-docked'),
            { timeout: 120000 });
    } catch (e) {
        await shot('no-dock');
        throw e;
    }
    await wait(4000);
    for (let tries = 0; tries < 4; tries++) {
        let pressed = false;
        for (const name of ['Button:No', 'Button:OK', 'Button:Okay']) {
            if (await clickNamed(name).then(() => true, () => false)) {
                pressed = true;
            }
        }
        if (!pressed) {
            break;
        }
    }
    await shot('docked');
    await clickNamed('Button:Leave');
    await inSpace(before.system);
    await wait(4000);
    const after = await read();
    const around = await distances(before.system);
    const revealed = Object.keys(after.levels).filter(id =>
        after.levels[id] >= 2 && (before.levels[id] ?? 0) < 2);
    steps.push({ at: `lift-off from ${LAND}`, system: before.system,
        outfits: after.outfits,
        revealed: revealed.map(id => ({ id, from: around.get(id) ?? '>6' })) });
    if (EXPECT_RADIUS !== undefined && revealed.some(id =>
        (around.get(id) ?? 99) > EXPECT_RADIUS)) {
        ok = false;
    }
    before = after;
}
await page.keyboard.press('KeyM');
await wait(1500);
await shot('map');
for (const step of steps) {
    console.log(JSON.stringify(step));
}
ok = ok && errors.length === 0;
console.log(JSON.stringify({ ok, errors }));
await browser.close();
process.exit(ok ? 0 : 1);
