/**
 * Headless-browser check of a formation follower CARRIED at its leader's
 * speed (reference "Escorts and a fast leader (fastlead)";
 * npc/npc_formation.ts FORMATION_CARRY_SETTLE_SPEED, FormationCarrySystem):
 * an escort settled on its slot holds it behind a leader faster than its
 * own hull, through the leader's climb and back down.
 *
 * A fresh pilot (its save given the stock Afterburner, oütf nova:197, and
 * fuel) enters space in SYSTEM, spawns one escort of the player's own hull
 * (window.novaSpawnEscorts), lets it settle, thrusts to top speed, then
 * holds the afterburner (z) for BURN_S seconds: the player flies about 1.8x
 * its hull's top speed, faster than the escort's. The escort's distance
 * from its slot, its speed and its own hull's top speed are sampled from
 * the display world every 250 ms; screenshots go to OUT.
 *
 * Exits 0 when the escort was carried, flew faster than its own top speed
 * while the player burned, never strayed more than 20 px from its slot
 * once settled, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/formation_carry_browser.mjs
 *       [SYSTEM=nova:185] [BURN_S=6] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const BURN_S = Number(process.env.BURN_S ?? 6);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-formation-carry-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `formation_carry_${name}.png`) });

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSpawnEscorts,
    { timeout: 90000 });
    await wait(4000);
}

/** The player's ship and its first formation follower from the display
 * world: speeds, the follower's own top speed and its distance from the
 * leader (the slot itself is the sim's; the distance is what a player
 * sees), and the carry flag. */
const sample = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let ship, shipUuid;
    const all = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        all.push(byName);
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            ship = byName.MovementState;
            shipUuid = uuid;
        }
    }
    for (const byName of all) {
        const formation = byName.FormationComponent ?? byName.Formation;
        if (formation?.leader === shipUuid && byName.MovementState) {
            const escort = byName.MovementState;
            const physics = byName.ShipPhysicsComponent ?? byName.ShipPhysics;
            const dx = ship.position.x - escort.position.x;
            const dy = ship.position.y - escort.position.y;
            return {
                shipSpeed: Math.hypot(ship.velocity.x, ship.velocity.y),
                escortSpeed: Math.hypot(escort.velocity.x, escort.velocity.y),
                escortTop: physics?.speed,
                distance: Math.hypot(dx, dy),
                carried: formation.carried === true,
            };
        }
    }
    return undefined;
});

// A fresh pilot with the Afterburner and a full tank.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.outfits = [...save.data.outfits.filter(([id]) => id !== 'nova:197'),
        ['nova:197', 1]];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
const hull = await page.evaluate(() => {
    const peerId = window.communicator?.uuid;
    for (const [, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId) {
            return (byName.ShipComponent ?? byName.Ship)?.id;
        }
    }
    return undefined;
});
console.log(`player hull ${hull}; spawning one escort of it`);
await page.evaluate(id => window.novaSpawnEscorts([id]), hull);
await wait(8000);
await shot('settled');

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
await record('rest', 2);
await page.keyboard.down('ArrowUp');
await record('thrust', 6);
await shot('cruise');
await page.keyboard.down('KeyZ');
await record('burn', BURN_S);
await shot('burn');
await page.keyboard.up('KeyZ');
await page.keyboard.up('ArrowUp');
await record('coast', 4);
await shot('coast');

for (const e of log) {
    console.log(e.label.padEnd(7), e.t.toFixed(2).padStart(5),
        `player ${e.shipSpeed.toFixed(0).padStart(4)}`,
        `escort ${e.escortSpeed.toFixed(0).padStart(4)} (top ${e.escortTop})`,
        `dist ${e.distance.toFixed(1).padStart(6)}`, `carried ${e.carried}`);
}
const burn = log.filter(e => e.label === 'burn' && e.t > 1);
const settled = log.filter(e => e.label !== 'rest');
const restDistance = log.find(e => e.label === 'rest')?.distance ?? 0;
const carried = burn.length > 0 && burn.every(e => e.carried);
const overspeed = burn.some(e => e.escortSpeed > (e.escortTop ?? Infinity) + 1);
const heldSlot = settled.every(e => Math.abs(e.distance - restDistance) < 20);
console.log(JSON.stringify({ carried, overspeed, heldSlot,
    maxEscortSpeed: Math.max(...burn.map(e => e.escortSpeed)),
    escortTop: burn[0]?.escortTop, errors }));
await browser.close();
process.exit(carried && overspeed && heldSlot && errors.length === 0 ? 0 : 1);
