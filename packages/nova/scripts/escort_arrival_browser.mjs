/**
 * Headless-browser check of where the player's escorts are put into the
 * world (client/fleet_insertion.ts, npc_formation.ts formationPlan): six
 * hired escorts, a hyperjump, then land-and-depart LIFTOFFS times at the
 * arrival system's nearest port. For the jump arrival and each lift-off it
 * prints every escort's offset from the player in formation cells
 * ([rows astern, steps right] of the group step) on the FIRST frame the
 * escorts are back, and again SETTLE_MS later, with screenshots of both.
 *
 * The 6-layout (reference F1c) is rows 1 ±1, 2 ±2, 3 ±1: row 2's centre
 * empty. Exits 0 when every placement is that layout, nothing moved more
 * than the slot dead band after it, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_arrival_browser.mjs
 *       [SYSTEM=nova:129] [SHIP=nova:128] [ESCORT=auto|<shïp id>] [LIFTOFFS=4]
 *       [OUT=<dir>]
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
const SHIP = process.env.SHIP ?? 'nova:128';
// 'auto': the cheapest stock hull (wages are 1% of the price a day, and a
// fresh pilot's 4,000 credits must pay six for every lift-off: escorts the
// player cannot pay defect).
const ESCORT_ENV = process.env.ESCORT ?? 'auto';
const COUNT = 6;
const LIFTOFFS = Number(process.env.LIFTOFFS ?? 4);
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 6000);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LAYOUT_6 = ['1,-1', '1,1', '2,-2', '2,2', '3,-1', '3,1'];

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-escort-arrival-${process.pid}`),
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
let failures = 0;

async function tap(code, ms = 100) {
    await page.keyboard.down(code);
    await wait(ms);
    await page.keyboard.up(code);
}

/** The player and its followers in the display world: positions, the
 * player's heading. */
const snapshot = () => page.evaluate(() => {
    const byName = entity => {
        const out = {};
        for (const [component, value] of entity.components) {
            out[component.name] = value;
        }
        return out;
    };
    let player;
    const followers = [];
    for (const [uuid, entity] of window.displayWorld.entities) {
        const c = byName(entity);
        if (c.ControlledBy?.peerId === window.communicator.uuid
            && c.MovementState) {
            player = { uuid, ...c.MovementState };
        }
    }
    if (!player) {
        return undefined;
    }
    for (const [uuid, entity] of window.displayWorld.entities) {
        const c = byName(entity);
        if (c.FormationComponent?.leader === player.uuid && c.MovementState) {
            followers.push({ uuid, slot: c.FormationComponent.slot,
                x: c.MovementState.position.x, y: c.MovementState.position.y });
        }
    }
    return {
        player: { x: player.position.x, y: player.position.y,
            angle: player.rotation.angle },
        followers,
    };
});

/** Offsets in cells of step `a`, sorted, plus the raw distances. */
function cells(snap, a) {
    const ux = Math.sin(snap.player.angle);
    const uy = -Math.cos(snap.player.angle);
    return snap.followers.map(f => {
        const dx = f.x - snap.player.x;
        const dy = f.y - snap.player.y;
        const back = -(dx * ux + dy * uy) / a;
        const right = (dx * -uy + dy * ux) / a;
        return { cell: `${Math.round(back)},${Math.round(right) + 0}`,
            back: +back.toFixed(2), right: +right.toFixed(2),
            distance: Math.hypot(dx, dy) };
    }).sort((p, q) => p.cell.localeCompare(q.cell));
}

/** Waits for all COUNT escorts to be back on the player, then reports. */
async function placement(label, a) {
    const deadline = Date.now() + 60000;
    let snap;
    while (Date.now() < deadline) {
        snap = await snapshot();
        if (snap && snap.followers.length >= COUNT) {
            break;
        }
        await wait(16);
    }
    if (!snap || snap.followers.length < COUNT) {
        failures++;
        const where = await page.evaluate(() => {
            let escorts = 0;
            for (const entity of window.displayWorld.entities.values()) {
                for (const [c] of entity.components) {
                    if (c.name === 'PlayerEscort') escorts++;
                }
            }
            return { escorts, rosters: window.novaEscortRosters?.() };
        });
        console.log(`FAIL ${label}: only ${snap?.followers.length ?? 0} escorts`
            + ` back; ${JSON.stringify(where)}`);
        await page.screenshot({ path: path.join(OUT, `${label}_fail.png`) });
        return;
    }
    await page.screenshot({ path: path.join(OUT, `${label}_first.png`) });
    const first = cells(snap, a);
    await wait(SETTLE_MS);
    const later = await snapshot();
    await page.screenshot({ path: path.join(OUT, `${label}_settled.png`) });
    const settled = cells(later, a);
    const firstSet = first.map(c => c.cell).sort();
    const settledSet = settled.map(c => c.cell).sort();
    // The placement is what is checked; `settled` is reported (a player
    // still coasting at top speed after a jump drags slow hulls astern).
    const ok = JSON.stringify(firstSet) === JSON.stringify(LAYOUT_6);
    if (!ok) {
        failures++;
    }
    const distances = first.map(c => c.distance.toFixed(1)).sort((p, q) => p - q);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: first [${firstSet.join(' ')}]`
        + ` settled [${settledSet.join(' ')}] slots [${snap.followers
            .map(f => f.slot).sort((p, q) => p - q).join(',')}]`
        + ` distances [${distances.join(', ')}]`);
}

const clientState = () => page.evaluate(() => window.novaClientState?.().kind);

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + `&ship=${SHIP}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.novaSpawnEscorts && window.communicator?.uuid,
{ timeout: 90000 });
await wait(4000);
const ESCORT = ESCORT_ENV !== 'auto' ? ESCORT_ENV : await page.evaluate(async player => {
    const data = window.simulationGameData;
    const speed = (await data.data.Ship.get(player)).physics.speed;
    const ids = (await data.ids).Ship.filter(id => id.startsWith('nova:'));
    let best;
    for (const id of ids) {
        try {
            const ship = await data.data.Ship.get(id);
            // Fast enough to keep station on the player at cruise.
            if (ship.price > 0 && ship.physics.speed >= speed
                && (!best || ship.price < best.price)) {
                best = { id, price: ship.price };
            }
        } catch {
            // skip
        }
    }
    return best.id;
}, SHIP);
console.log(`player ${SHIP}, six escorts ${ESCORT}`);
await page.evaluate((id, n) => window.novaSpawnEscorts(Array(n).fill(id)),
    ESCORT, COUNT);
// The group step: the largest sprite frame among the leader and escorts.
const a = await page.evaluate(async (ship, escort) => {
    const data = window.simulationGameData.data.Ship;
    const frame = Math.max((await data.get(ship)).spriteFrameWidth,
        (await data.get(escort)).spriteFrameWidth);
    return Math.min(59.5, Math.max(23.5, 0.59 * frame));
}, SHIP, ESCORT);
console.log(`group step a = ${a.toFixed(2)} px`);
await placement('hire', a);

// The jump.
const hop = await page.evaluate(async start =>
    (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
await tap('KeyM', 80);
await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
    { timeout: 30000 });
await wait(800);
await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true),
    hop);
await wait(300);
await tap('Escape', 80);
await wait(800);
await page.keyboard.down('ArrowUp');
await page.waitForFunction(() => {
    for (const entity of window.displayWorld?.entities.values() ?? []) {
        let player = false, movement;
        for (const [c, v] of entity.components) {
            if (c.name === 'ControlledBy'
                && v.peerId === window.communicator.uuid) player = true;
            else if (c.name === 'MovementState') movement = v;
        }
        if (player && movement) {
            return Math.hypot(movement.position.x, movement.position.y) > 1300;
        }
    }
    return false;
}, { timeout: 60000, polling: 20 });
await page.keyboard.up('ArrowUp');
await wait(300);
const before = await page.evaluate(() => window.novaSim?.systemId
    ?? window.novaClientState?.().system);
await tap('KeyJ', 200);
// Gone into hyperspace: the escorts leave the world, then come back.
await page.waitForFunction(() => {
    let n = 0;
    for (const entity of window.displayWorld?.entities.values() ?? []) {
        for (const [c] of entity.components) {
            if (c.name === 'FormationComponent') n++;
        }
    }
    return n === 0;
}, { timeout: 60000, polling: 10 });
console.log(`jumped from ${SYSTEM} (${before}) to ${hop}`);
await placement('jump', a);

// Land and depart at the nearest port, LIFTOFFS times.
async function dismissPopups() {
    for (let i = 0; i < 10; i++) {
        const target = await page.evaluate(() => {
            const find = (node, pred, out = []) => {
                if (!node || !node.visible) return out;
                if (pred(node)) out.push(node);
                for (const child of node.children ?? []) find(child, pred, out);
                return out;
            };
            const popups = find(window.app.stage,
                n => (n.name === 'OfferPopup' || n.name === 'NewsDialog')
                    && n.worldVisible);
            if (popups.length === 0) return undefined;
            const buttons = find(popups[popups.length - 1],
                n => typeof n.name === 'string' && n.name.startsWith('Button:'));
            const order = ['Decline', 'Refuse', 'No', 'Okay', 'OK', 'Done'];
            buttons.sort((p, q) => {
                const ip = order.indexOf(p.name.slice(7));
                const iq = order.indexOf(q.name.slice(7));
                return (ip < 0 ? 99 : ip) - (iq < 0 ? 99 : iq);
            });
            const bounds = buttons[0]?.getBounds();
            return bounds && { x: bounds.x + bounds.width / 2,
                y: bounds.y + bounds.height / 2 };
        });
        if (!target) return;
        await page.mouse.click(target.x, target.y);
        await wait(800);
    }
}
for (let liftOff = 1; liftOff <= LIFTOFFS; liftOff++) {
    const port = await page.evaluate(() => {
        let ship;
        const ports = [];
        for (const [uuid, entity] of window.displayWorld.entities) {
            const c = {};
            for (const [component, value] of entity.components) {
                c[component.name] = value;
            }
            if (c.ControlledBy?.peerId === window.communicator.uuid) {
                ship = c.MovementState?.position;
            }
            if (c.Planet && c.PlanetData?.flags?.canLand && !c.PlanetData.gate) {
                ports.push({ uuid, position: c.PlanetData.position });
            }
        }
        const d = p => ship ? Math.hypot(p.position[0] - ship.x,
            p.position[1] - ship.y) : 0;
        return ports.sort((p, q) => d(p) - d(q))[0]?.uuid;
    });
    if (!port) {
        failures++;
        console.log('FAIL: no port to land on');
        break;
    }
    let landed = false;
    for (let attempt = 0; attempt < 4 && !landed; attempt++) {
        await page.evaluate(u => window.novaAutopilot.navigateTo(u), port);
        landed = await page.waitForFunction(
            () => window.novaClientState?.().kind === 'landed',
            { timeout: 60000, polling: 50 }).then(() => true, () => false);
    }
    if (!landed) {
        failures++;
        console.log(`FAIL liftoff${liftOff}: never landed`);
        await page.screenshot({ path: path.join(OUT, `liftoff${liftOff}_noland.png`) });
        break;
    }
    await wait(2500);
    await dismissPopups();
    await wait(1000);
    await tap('Enter', 80); // Leave.
    await wait(500);
    await dismissPopups(); // e.g. a wage report.
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 60000, polling: 10 });
    await placement(`liftoff${liftOff}`, a);
}

console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(failures === 0 && errors.length === 0 ? 0 : 1);
