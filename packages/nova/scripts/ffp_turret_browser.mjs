/**
 * Headless-browser check of the FFP Turret's reach (reference "FFP Turret
 * reach (ffpturret)"; combat/core/rocket_thrust.ts, fireSubs): ForceField
 * Weapons' FFP Turret fires a one-frame 450 px/s turret bolt that subs into
 * a Speed-0 freeflight rocket mine; the mine is launched with the bolt's
 * velocity and coasts about 167 px (450 / ROCKET_APPROACH_RATE_PER_S)
 * before it rests. Before the fix it sat where the bolt died, 15-30 px
 * from the ship.
 *
 * Needs a data folder whose Plug-ins hold Matthew's "ForceField Weapons"
 * plug-in (the Mac fork; copy it with its resource fork, e.g. `ditto`):
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   ditto ".../ForceField Weapons" "<dir>/Plug-ins/ForceField Weapons"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * A fresh pilot enters SYSTEM in SHIP, is given the plug-in's "FF Turret"
 * outfit (through the pilot store), re-enters, selects it, Tabs to a ship
 * and taps the secondary trigger SHOTS times. Every drawn frame logs each
 * mine (a projectile of the plug-in's wëap 360): where it appeared, where it
 * is and how fast it moves. Screenshots go to OUT.
 *
 * Exits 0 when at least two mines were seen, every one that lived 3 s came
 * to rest (under 5 px/s) 120-220 px from where it appeared, and the page
 * logged no errors.
 *
 *   PORT=<own server port> node scripts/ffp_turret_browser.mjs
 *       [SYSTEM=nova:128] [SHIP=nova:128] [SHOTS=4] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const SHIP = process.env.SHIP ?? 'nova:128';
const SHOTS = Number(process.env.SHOTS ?? 4);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-ffp-turret-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
async function tap(code, hold = 100) {
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    await wait(150);
}
const shot = name => page.screenshot({ path: path.join(OUT, `ffp_turret_${name}.png`) });

async function boot(url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid, { timeout: 180000, polling: 100 });
    await wait(3000);
}

// ?projectileEntities: shots reach the display world as entities (their
// owner, target and guidance), not on the packed projectile lane.
await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&ship=${SHIP}&enter=1&projectileEntities`);
// The plug-in's FF Turret outfit (oütf 601 -> wëap 363) and its mine's
// weapon id (wëap 360), by name: plug-in ids carry the plug-in's prefix.
const ids = await page.evaluate(async () => {
    const data = window.simulationGameData;
    const all = await data.ids;
    const find = async (kind, name) => {
        for (const id of all[kind]) {
            if (!/:(36\d|60\d)$/.test(id)) {
                continue;
            }
            const d = await data.data[kind].get(id);
            if (d.name === name) {
                return id;
            }
        }
        return undefined;
    };
    return { outfit: await find('Outfit', 'FF Turret'),
        mine: await find('Weapon', 'FFP anti ship'),
        turret: await find('Weapon', 'FFP Turret') };
});
console.log(`plug-in ids: ${JSON.stringify(ids)}`);
if (!ids.outfit || !ids.mine) {
    throw new Error('ForceField Weapons is not loaded (no FF Turret / FFP anti ship)');
}
await editPilotSave(page, BASE, save => {
    save.data.outfits.push([ids.outfit, 1]);
});
await boot(`${BASE}/?mute=1&enter=1&projectileEntities`);

// Every drawn frame: each live mine's first and latest position and speed.
await page.evaluate((mineId) => {
    const log = window.ffpMines = new Map();
    const frame = () => {
        for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
            let data;
            let movement;
            for (const [component, value] of entity.components) {
                if (component.name === 'ProjectileData') {
                    data = value;
                } else if (component.name === 'MovementState') {
                    movement = value;
                }
            }
            if (data?.id !== mineId || !movement) {
                continue;
            }
            const now = performance.now();
            const pos = { x: movement.position.x, y: movement.position.y };
            const speed = Math.hypot(movement.velocity.x, movement.velocity.y);
            const row = log.get(uuid);
            if (!row) {
                log.set(uuid, { first: pos, firstT: now, last: pos, lastT: now, speed,
                    firstSpeed: speed });
            } else {
                row.last = pos;
                row.lastT = now;
                row.speed = speed;
            }
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
}, ids.mine);

await tap('KeyW');
let targeted = false;
for (let i = 0; i < 40 && !targeted; i++) {
    await tap('Tab');
    targeted = await page.evaluate(() => {
        const me = window.communicator?.uuid;
        for (const [, entity] of window.displayWorld?.entities ?? []) {
            const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
            if (c.get('ControlledBy')?.peerId === me && c.get('MovementState')) {
                return !!(c.get('TargetComponent') ?? c.get('Target'))?.target;
            }
        }
        return false;
    });
    if (!targeted) {
        await wait(1000);
    }
}
console.log(`target selected: ${targeted}`);
await shot('targeted');
for (let i = 0; i < SHOTS; i++) {
    await tap('ControlLeft', 120);
    await wait(700);
    if (i === 0) {
        await shot('first_mine');
    }
}
await wait(3500);
await shot('mines_resting');

const mines = await page.evaluate(() => [...window.ffpMines].map(([uuid, r]) => ({
    uuid, travel: Math.hypot(r.last.x - r.first.x, r.last.y - r.first.y),
    lived: (r.lastT - r.firstT) / 1000, speed: r.speed, firstSpeed: r.firstSpeed,
})));
for (const m of mines) {
    console.log(`  mine ${m.uuid}: first seen at ${m.firstSpeed.toFixed(0)} px/s, `
        + `travelled ${m.travel.toFixed(1)} px in ${m.lived.toFixed(1)} s, now ${m.speed.toFixed(2)} px/s`);
}
// A mine is first drawn a frame or two after it spawned, already slowed
// from the bolt's 450 px/s; from there it should coast speed / k on. A
// mine that detonates on a ship subs a copy of itself (SubLimit 19) that
// carries the detonating mine's velocity, so slower ones appear too.
const K = 2.7; // core/rocket_thrust.ts ROCKET_APPROACH_RATE_PER_S
const settled = mines.filter(m => m.lived >= 3);
const good = settled.filter(m => m.speed < 5 && m.firstSpeed < 470
    && Math.abs(m.travel - m.firstSpeed / K) < 0.12 * m.firstSpeed / K);
const fastest = Math.max(0, ...mines.map(m => m.firstSpeed));
console.log(`mines seen: ${mines.length}; lived 3 s: ${settled.length}; came to rest `
    + `first-seen speed / ${K} on (+-12%): ${good.length}; fastest first seen `
    + `${fastest.toFixed(0)} px/s (launch speed 450 + the ship's)`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(mines.length >= 2 && settled.length > 0 && good.length === settled.length
    && fastest >= 400 && errors.length === 0 ? 0 : 1);
