// A hyperspace jump whose FinishJumpEvent never reaches the client (#342),
// in a real browser.
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server: a
// fresh pilot in SYSTEM pins one hop on the star map, flies out of the
// no-jump zone and presses j. Once the display has seen the jump start,
// the simulation is paused (novaSim.pause) while the room's clock runs on
// for STALL_MS, then resynced (novaSim.resync) and resumed. The resync
// rebuilds a history in which the jump has completed, and the bridge
// drops every event of the replay: the ship is removed from the world
// and no FinishJumpEvent comes.
//
// With the watch (client/lost_transfer.ts) the client follows the jump
// from the ship's last state and arrives in the next system. WATCH=off
// switches the watch off in the page, which is what the client did before
// it existed: the state stays inSpace in the origin with no player ship.
//
// Prints one JSON line (the state and whether the world holds a player
// ship, before the stall, after the resync, and SETTLE_MS later) and
// writes three screenshots to OUT. Exit code 0 when the outcome is the
// expected one for WATCH (arrived, or stuck shipless when off).
//
//   PORT=<server port> node scripts/lost_jump_browser.mjs
//     [SYSTEM=nova:130] [WATCH=off] [OUT=<dir>] [STALL_MS=9000]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const WATCH = process.env.WATCH !== 'off';
const STALL_MS = Number(process.env.STALL_MS ?? 9000);
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 15000);
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-lost-jump-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

/** Page side: where the client says it is, and its ship as displayed. */
function look() {
    const state = window.novaClientState?.();
    let ship = false, jump;
    for (const entity of window.displayWorld?.entities.values() ?? []) {
        let player = false, sequence;
        for (const [c, v] of entity.components) {
            if (c.name === 'ShipControl') player = true;
            else if (c.name === 'JumpSequence') sequence = v;
        }
        if (player) {
            ship = true;
            jump = sequence && { stage: sequence.stage, to: sequence.to };
        }
    }
    return {
        kind: state?.kind, system: state?.system?.systemId, playerShip: ship,
        jump, missing: window.novaLostTransfers?.missingShip?.verdict,
    };
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-lost-jump-${process.pid}-${Date.now()}`),
});
const logs = [];
let result;
try {
    const page = await browser.newPage();
    page.on('console', m => {
        if (/player's ship|lost transfer/i.test(m.text())) {
            logs.push(`${m.type()}: ${m.text()}`);
        }
    });
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.()?.kind === 'inSpace',
        { timeout: 180000, polling: 20 });
    await sleep(2500);
    if (!WATCH) {
        // What the client did before the watch existed: nothing.
        await page.evaluate(() => { window.novaLostTransfers.check = () => { }; });
    }
    const hop = await page.evaluate(async start =>
        (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
    await tap(page, 'KeyM', 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(800);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await sleep(300);
    await tap(page, 'Escape', 80);
    await sleep(800);
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let player = false, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ShipControl') player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x, movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 30000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await sleep(300);
    await tap(page, 'KeyJ', 200);
    // The display has seen the jump start: stall the simulation here.
    await page.waitForFunction(look => {
        const seen = (0, eval)(`(${look})`)();
        return seen.jump && seen.jump.stage !== 'arriving';
    }, { timeout: 30000, polling: 20 }, look.toString());
    await page.evaluate(() => window.novaSim.pause());
    const before = await page.evaluate(look);
    await page.screenshot({ path: path.join(OUT, '1_stalled_mid_jump.png') });
    await sleep(STALL_MS);
    const resynced = await page.evaluate(() => window.novaSim.resync());
    await page.evaluate(() => window.novaSim.resume());
    // The first frames after the resync: the ship is gone.
    await page.waitForFunction(look => !(0, eval)(`(${look})`)().playerShip
        || window.novaClientState?.()?.kind !== 'inSpace',
        { timeout: 60000, polling: 20 }, look.toString());
    const afterResync = await page.evaluate(look);
    await page.screenshot({ path: path.join(OUT, '2_after_resync.png') });
    const deadline = Date.now() + SETTLE_MS;
    let after = afterResync;
    while (Date.now() < deadline) {
        after = await page.evaluate(look);
        if (after.kind === 'inSpace' && after.system === hop && after.playerShip) {
            break;
        }
        await sleep(250);
    }
    await sleep(1500);
    after = await page.evaluate(look);
    await page.screenshot({ path: path.join(OUT, '3_settled.png') });
    const arrived = after.kind === 'inSpace' && after.system === hop
        && after.playerShip;
    const stuck = after.kind === 'inSpace' && after.system === SYSTEM
        && !after.playerShip;
    result = {
        watch: WATCH, from: SYSTEM, to: hop, resynced, before, afterResync,
        after, arrived, stuckShipless: stuck,
        ok: WATCH ? arrived : stuck,
    };
} finally {
    await browser.close();
}
console.log(JSON.stringify(result));
console.log(JSON.stringify({ out: OUT, logs }));
process.exit(result?.ok ? 0 : 1);
