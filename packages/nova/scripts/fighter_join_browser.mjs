/**
 * Headless-browser check of bay fighters launched while their carrier
 * AFTERBURNS (reference "Fighters joining an afterburning carrier
 * (fighterjoin)"): in the original they join their formation slots; NovaJS
 * used to leave them behind at their own top speed. Also samples the
 * engine glow of the fighters once they hold their slots (the carry moves
 * them with no thrust of their own, so their glow follows their leader's).
 *
 * Matthew's report pilot (pilots_debug/Cade_Connelly_bay_launch_sound.plt,
 * an ARPIA Illyana, arpia:458, whose outfits give it an afterburner at
 * about 314 px/s, against its Hayai fighters' 225-236) is loaded through
 * the pilot store (PILOT=<path to the .plt>, a novajs-pilot export). In
 * flight: the first Hayai Bay is selected (`w`), Up is held 4 s, then the
 * afterburner (z) with it; LAUNCHES fighters are launched 1.7 s apart,
 * and the fighters are sampled from the display world every 250 ms for
 * BURN_S seconds of burning, then THRUST_S on Up alone and COAST_S coasting.
 *
 * Exits 0 when every launched fighter was carried in its slot (within
 * 250 px of the carrier) by the end of the burn, flew faster than its own
 * top speed to get there, its glow was lit while its carrier thrust and
 * dark while it coasted, and the page logged no errors.
 *
 *   PORT=<own server port> PILOT=<.plt> node scripts/fighter_join_browser.mjs
 *       [SYSTEM=<id>] [LAUNCHES=3] [BURN_S=14] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { writePilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
const PILOT = process.env.PILOT;
if (!PORT || !PILOT) {
    throw new Error('Set PORT (your own server) and PILOT (a .plt export)');
}
const LAUNCHES = Number(process.env.LAUNCHES ?? 3);
const BURN_S = Number(process.env.BURN_S ?? 14);
const THRUST_S = Number(process.env.THRUST_S ?? 5);
const COAST_S = Number(process.env.COAST_S ?? 4);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = `http://localhost:${PORT}`;

const pilot = JSON.parse(fs.readFileSync(PILOT, 'utf8'));
if (pilot.format !== 'novajs-pilot') {
    throw new Error(`${PILOT} is not a novajs-pilot export`);
}
const save = pilot.save;
if (process.env.SYSTEM) {
    save.data.system = process.env.SYSTEM;
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-fighter-join-${process.pid}`),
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
async function tap(code, hold = 120) {
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    await wait(120);
}
const shot = name => page.screenshot({
    path: path.join(OUT, `fighter_join_${name}.png`) });

await writePilotSave(page, ORIGIN, save);
await page.goto(`${ORIGIN}/?mute=1&enter=1`,
    { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(5000);

/** Every visible text on the pixi stage (the secondary weapon's name). */
const texts = () => page.evaluate(() => {
    const out = [];
    (function walk(c) {
        if (typeof c.text === 'string' && c.worldVisible) {
            out.push(c.text);
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    return out;
});

/** The player's speed and glow, and each of its own bay fighters: speed,
 * own top speed, distance from the carrier, carried flag, glow level. */
const sample = () => page.evaluate(() => {
    const me = window.communicator.uuid;
    const all = [...window.displayWorld.entities].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    const speed = m => Math.hypot(m.velocity.x, m.velocity.y);
    let player;
    for (const [uuid, comps] of all) {
        if (comps.get('ControlledBy')?.peerId === me) {
            player = { uuid, comps };
        }
    }
    if (!player) {
        return undefined;
    }
    const pm = player.comps.get('MovementState');
    const fighters = [];
    for (const [uuid, comps] of all) {
        const formation = comps.get('FormationComponent');
        if (!comps.has('BayFighterComponent') || formation?.leader !== player.uuid) {
            continue;
        }
        const m = comps.get('MovementState');
        fighters.push({
            id: uuid.slice(-4),
            speed: speed(m),
            top: comps.get('ShipPhysicsComponent')?.speed,
            distance: Math.hypot(m.position.x - pm.position.x,
                m.position.y - pm.position.y),
            carried: formation.carried === true,
            glow: comps.get('AnimationGraphic')?.motionDisplay?.glow.level ?? null,
        });
    }
    return {
        speed: speed(pm),
        glow: player.comps.get('AnimationGraphic')?.motionDisplay?.glow.level
            ?? null,
        fighters,
    };
});

let selected = false;
for (let i = 0; i < 8 && !selected; i++) {
    await tap('KeyW');
    await wait(300);
    selected = (await texts()).some(t => /Hayai|Bay/.test(t));
}
console.log(`bay selected: ${selected}`);

const log = [];
const record = async (label, seconds) => {
    const t0 = Date.now();
    while (Date.now() - t0 < seconds * 1000) {
        const s = await sample();
        if (s) {
            log.push({ label, t: (Date.now() - t0) / 1000, ...s });
        }
        await wait(250);
    }
};
await page.keyboard.down('ArrowUp');
await record('thrust0', 4);
await page.keyboard.down('KeyZ');
await record('burn0', 3);
for (let i = 0; i < LAUNCHES; i++) {
    await tap('ControlLeft', 150);
    await record(`launch${i}`, 1.7);
}
await shot('launched');
await record('burn', BURN_S);
await shot('burn_end');
await page.keyboard.up('KeyZ');
await record('thrust', THRUST_S);
await shot('thrust');
await page.keyboard.up('ArrowUp');
await wait(600);
await record('coast', COAST_S);
await shot('coast');

for (const e of log) {
    console.log(e.label.padEnd(8), e.t.toFixed(2).padStart(5),
        `carrier ${e.speed.toFixed(0).padStart(4)} glow ${e.glow?.toFixed(2)}`,
        e.fighters.map(f => `| ${f.id} ${f.speed.toFixed(0)}/${f.top?.toFixed(0)}`
            + ` d${f.distance.toFixed(0)} ${f.carried ? 'C' : '-'}`
            + ` g${f.glow?.toFixed(2)}`).join(' '));
}
const last = log.filter(e => e.label === 'burn').at(-1);
const fighters = last?.fighters ?? [];
const joined = fighters.length === LAUNCHES
    && fighters.every(f => f.carried && f.distance < 250);
const overspeed = log.some(e => e.label === 'burn'
    && e.fighters.some(f => f.carried && f.speed > (f.top ?? Infinity) + 1));
const thrustGlow = log.filter(e => e.label === 'thrust' && e.t > 1)
    .every(e => e.fighters.every(f => !f.carried || (f.glow ?? 0) > 0.5));
const coastDark = log.filter(e => e.label === 'coast' && e.t > 1)
    .every(e => e.fighters.every(f => (f.glow ?? 0) < 0.05));
console.log(JSON.stringify({ selected, joined, overspeed, thrustGlow, coastDark,
    carrierBurnSpeed: Math.round(last?.speed ?? 0),
    fighters: fighters.map(f => ({ top: Math.round(f.top ?? 0),
        distance: Math.round(f.distance), carried: f.carried })),
    errors }));
await browser.close();
process.exit(selected && joined && overspeed && thrustGlow && coastDark
    && errors.length === 0 ? 0 : 1);
