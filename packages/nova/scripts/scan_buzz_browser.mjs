/**
 * Headless-browser check of SCANNERS BUZZING ship after ship (reference
 * "Scanner behaviour after a scan (scanhover)"; npc/contraband_target.ts
 * chooseScanTarget, contraband_scan.ts, npc_steering.ts steerBuzz): an AI 4
 * of a scanning govt no longer hovers over the player once it has scanned
 * him; it flies through every other ship there in turn and comes back
 * past the player again and again.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/scan_buzz_browser.mjs --spec`: stock sÿst 135 (Altair,
 * owned by the Federation, gövt 128, ScanMask 0x8000) gets AI 4 Fed Patrol
 * Boats (düde 300: shïp 142, gövt 128, Matthew's playtest scanner) and
 * independent AI 1 Shuttles (düde 301: shïp 128, no govt), 30 / 70,
 * AvgShips 6 (the stock Civvies fleets still come; the Federation never
 * buzzes its allies):
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/scan_buzz_browser.mjs --spec > sb.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make sb.json "<dir>/Plug-ins/SB Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Altair in a Shuttle and sits. For SECONDS it samples
 * every Fed AI 4 (mode, scanTarget, scanLast, distance to the player)
 * twice a second, from the display world, and screenshots the play area
 * whenever one is within 120 px of the player (and at the start / end).
 * Screenshots go to OUT.
 *
 * Exits 0 when the player was scanned and then buzzed again by a scanner
 * that buzzed some OTHER ship in between, at least one non-player ship was
 * buzzed, no scanner sat by the player while another ship was in the
 * system, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/scan_buzz_browser.mjs
 *       [SECONDS=90] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    const one = (id, n) => [id, ...none(n - 1)];
    const hundred = n => [100, ...zero(n - 1)];
    console.log(JSON.stringify({
        name: 'SB Browser',
        resources: [
            { type: 'düde', id: 300, name: 'SB Fed Patrol', clone: 'düde:128',
                set: { ai: 4, govt: 128, flags: 0, ships: one(142, 16), probs: hundred(16) } },
            { type: 'düde', id: 301, name: 'SB Shuttle', clone: 'düde:128',
                set: { ai: 1, govt: -1, flags: 0, ships: one(128, 16), probs: hundred(16) } },
            { type: 'sÿst', id: 135, name: 'Altair', clone: 'sÿst:135', override: true,
                set: { dudes: [300, 301, ...none(6)], dudeProbs: [30, 70, ...zero(6)], avgShips: 6 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 90);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-scanbuzz-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `scanbuzz_${name}.png`) });

/** The player, every ship's uuid, and every Fed AI 4's brain and distance
 * to the player, from the display world. */
const sample = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let player, playerAt;
    const ships = [];
    const scanners = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        const movement = byName.MovementState;
        if (!movement || !(byName.ShipComponent ?? byName.Ship)) {
            continue;
        }
        const govt = byName.GovtComponent?.id ?? byName.Govt?.id;
        ships.push({ uuid, govt, at: movement.position });
        if (byName.ControlledBy?.peerId === peerId) {
            player = uuid;
            playerAt = movement.position;
        }
        const npc = byName.NpcComponent ?? byName.Npc;
        if (npc?.aiType === 4 && govt === 'nova:128') {
            scanners.push({ uuid, at: movement.position, mode: npc.mode,
                scanTarget: npc.scanTarget, scanLast: npc.scanLast });
        }
    }
    const dist = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y));
    for (const s of scanners) {
        s.d = playerAt ? dist(s.at, playerAt) : undefined;
        // The ships it may buzz besides the player: the check's
        // independent shuttles (no govt; the Federation's own and its
        // allies' ships, the Civvies of the stock fleets, are never
        // buzzed), within the 3000 px seek range.
        s.others = ships.filter(o => o.govt === undefined && o.uuid !== player
            && dist(o.at, s.at) <= 3000).length;
        delete s.at;
    }
    return { player, scanners };
});

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:135`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(6000);
await shot('start');

/** Per scanner: the sequence of ships it buzzed (scanLast changes). */
const buzzed = new Map();
let satWithOthers = 0;
let minDistance = Infinity;
let closeShots = 0;
let lastClose = 0;
let samples = 0;
let player;
const deadline = Date.now() + SECONDS * 1000;
while (Date.now() < deadline) {
    const s = await sample();
    player = s.player ?? player;
    samples++;
    for (const n of s.scanners) {
        const seq = buzzed.get(n.uuid) ?? [];
        if (n.scanLast !== undefined && seq.at(-1) !== n.scanLast) {
            seq.push(n.scanLast);
            if (process.env.DEBUG) {
                console.log(`  ${n.uuid} buzzed ${n.scanLast === s.player ? 'the PLAYER' : n.scanLast} (d ${n.d})`);
            }
        }
        buzzed.set(n.uuid, seq);
        if (n.mode === 'scan' && n.scanTarget === s.player
            && n.scanLast === s.player && n.others > 0) {
            satWithOthers++;
        }
        if (n.d !== undefined) {
            minDistance = Math.min(minDistance, n.d);
            if (n.d < 120 && closeShots < 6 && Date.now() - lastClose > 4000) {
                lastClose = Date.now();
                await shot(`close_${String(closeShots++).padStart(2, '0')}_${n.d}px_${n.mode}`);
            }
        }
    }
    await wait(500);
}
await shot('end');

let backAfterOther = false;
let otherBuzzes = 0;
let playerBuzzes = 0;
for (const [uuid, seq] of buzzed) {
    const firstPlayer = seq.indexOf(player);
    const players = seq.filter(u => u === player).length;
    playerBuzzes += players;
    otherBuzzes += seq.length - players;
    if (firstPlayer >= 0 && seq.slice(firstPlayer + 1).some(u => u !== player)
        && seq.lastIndexOf(player) > seq.findIndex((u, i) => i > firstPlayer && u !== player)) {
        backAfterOther = true;
    }
    console.log(`  scanner ${uuid}: ${seq.map(u => u === player ? 'P' : 'o').join(' ')}`);
}
console.log(`${samples} samples; Fed scanners ${buzzed.size}; buzzes of the player ${playerBuzzes}, `
    + `of other ships ${otherBuzzes}; back to the player after another ship: ${backAfterOther}`);
console.log(`samples with a scanner SITTING on the player while others were there: ${satWithOthers}`);
console.log(`closest a scanner came to the player: ${minDistance} px`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(backAfterOther && otherBuzzes > 0 && satWithOthers === 0
    && errors.length === 0 ? 0 : 1);
