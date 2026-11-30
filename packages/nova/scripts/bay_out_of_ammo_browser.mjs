/**
 * Headless-browser check of bay fighters out of ammo (reference "Bay
 * fighters out of ammo (bayammo)"; escorts/escort_command_plugin.ts
 * OutOfAmmoFighterSystem): the player flies a stock Fed Carrier, spawns a
 * a dev enemy (ENEMY, default a Leviathan: unarmed, 450 / 150, so it
 * outlasts the missiles),
 * selects the Anaconda Bay, launches both Anacondas and orders them to
 * attack (`f`). Each Fed Anaconda (Flags2 0x0080) carries 2 Light Blasters
 * and 6 IR missiles: once its missiles are spent it must be ordered home
 * (EscortCommand returnToBay), fly back and dock (its entity gone, the
 * bay's count back up). Samples the display world every second and takes
 * screenshots into OUT.
 *
 * Exits 0 when every launched Anaconda went home after its last missile and
 * docked, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/bay_out_of_ammo_browser.mjs
 *       [SYSTEM=nova:226] [SECONDS=90] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:226';
const SECONDS = Number(process.env.SECONDS ?? '90');
const ENEMY = process.env.ENEMY ?? 'nova:131';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ANACONDA = 'nova:145';
const IR_MISSILE = 'nova:135';
const ANACONDA_AMMO = 'nova:160';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-bay-ammo-${process.pid}`),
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
async function tap(code, hold = 80) {
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    await wait(120);
}
const shot = name => page.screenshot({
    path: path.join(OUT, `bay_out_of_ammo_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=nova:143`
    + `&system=${SYSTEM}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(4000);

/** Every text on the pixi stage (to find the secondary weapon's name). */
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

const sample = () => page.evaluate((ids) => {
    const me = window.communicator.uuid;
    const anacondas = [];
    let bay;
    let player;
    const all = [...window.displayWorld.entities].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    for (const [uuid, comps] of all) {
        if (comps.get('ControlledBy')?.peerId === me) {
            player = uuid;
            bay = comps.get('OutfitsStateComponent')?.get(ids.ammo)?.count;
        }
    }
    for (const [uuid, comps] of all) {
        const outfits = comps.get('OutfitsStateComponent');
        // The player's own Anacondas (not a dev enemy carrier's).
        if (comps.get('Ship')?.id === ids.anaconda
            && comps.has('BayFighterComponent')
            && comps.get('Source') === player) {
            anacondas.push({
                uuid, missiles: outfits?.get(ids.missile)?.count,
                command: comps.get('EscortCommand')?.command,
                returning: comps.has('ReturnComponent'),
            });
        }
    }
    return { bay, anacondas };
}, { anaconda: ANACONDA, missile: IR_MISSILE, ammo: ANACONDA_AMMO });

// A tough dev enemy to fight.
await page.evaluate((shipId) => {
    const world = window.displayWorld;
    for (const [event] of world.events) {
        if (event.name === 'AddEnemyEvent') {
            world.emit(event, { shipId });
        }
    }
}, ENEMY);
await wait(3000);
await tap('Space');
await tap('KeyR');
let selected = false;
for (let i = 0; i < 6 && !selected; i++) {
    await tap('KeyW');
    await wait(300);
    selected = (await texts()).some(t => /Anaconda/.test(t));
}
console.log(`Anaconda Bay selected: ${selected}`);
await tap('ControlLeft', 200);
await wait(2800);
await tap('ControlLeft', 200);
await wait(1500);
// Tab: the Leviathan (`r` picks only hostile ships).
await tap('Tab');
await tap('KeyF');
await shot('launched');
console.log('start', JSON.stringify(await sample()));

const seen = new Map(); // uuid -> {dryAt, homeAt, gone}
const t0 = Date.now();
let shotHome = false;
while (Date.now() - t0 < SECONDS * 1000) {
    await wait(1000);
    const t = Math.round((Date.now() - t0) / 1000);
    const s = await sample();
    const present = new Set(s.anacondas.map(a => a.uuid));
    for (const a of s.anacondas) {
        const rec = seen.get(a.uuid) ?? {};
        if (a.missiles === 0 && rec.dryAt === undefined) {
            rec.dryAt = t;
        }
        if ((a.command === 'returnToBay' || a.returning)
            && rec.homeAt === undefined) {
            rec.homeAt = t;
            rec.missilesAtHome = a.missiles;
            if (!shotHome) {
                shotHome = true;
                await shot('going_home');
            }
        }
        seen.set(a.uuid, rec);
    }
    for (const [uuid, rec] of seen) {
        if (!present.has(uuid) && rec.goneAt === undefined) {
            rec.goneAt = t;
        }
    }
    console.log(t, JSON.stringify(s));
    // `f` again now and then (the same order again is a no-op).
    if (t % 4 === 0 && s.anacondas.some(a => !a.returning)) {
        await tap('KeyF');
    }
    if ([...seen.values()].length >= 2
        && [...seen.values()].every(r => r.goneAt !== undefined)) {
        break;
    }
}
await shot('end');
const end = await sample();
console.log('end', JSON.stringify(end));
console.log('anacondas', JSON.stringify([...seen.entries()]));
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
const ok = selected && seen.size >= 2 && [...seen.values()].every(r =>
    r.homeAt !== undefined && r.missilesAtHome === 0
    && r.goneAt !== undefined) && end.bay === 2;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok && errors.length === 0 ? 0 : 1);
