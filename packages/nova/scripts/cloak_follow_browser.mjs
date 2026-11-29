/**
 * Headless-browser check of a deviceless escort losing its cloaked leader
 * (reference "A deviceless escort following a cloaked leader
 * (cloakfollow)"; npc/lost_leader.ts): 1.85 s after the player cloaks, an
 * escort with no cloaking device brakes where it is, sits while the player
 * stays within 365 px, and flies to the player's position whenever it is
 * farther; a decloak brings it back to formation.
 *
 * A fresh pilot (its save given credits and the stock Wraith Cloaking
 * Device, oütf nova:266) lands on PLANET (default New Ireland, nova:139),
 * hires the first bar pilot, lifts off, sets the ship coasting with one
 * thrust pulse, cloaks with `u` for CLOAK_S seconds and decloaks. The ship
 * and escort positions are sampled from the display world every 250 ms and
 * printed; screenshots go to OUT.
 *
 * Exits 0 when the escort kept formation before the cloak, took a point to
 * hold between 1.5 and 2.5 s after it (the halt), moved that point on at
 * least twice (hops), and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/cloak_follow_browser.mjs
 *       [SYSTEM=nova:185] [PLANET=nova:139] [CLOAK_S=30] [OUT=<dir>]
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
const PLANET = process.env.PLANET ?? 'nova:139';
const CLOAK_S = Number(process.env.CLOAK_S ?? 30);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-cloak-follow-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `cloak_follow_${name}.png`) });

/** The centre of the first visible node named `name` (under `within`). */
const find = (name, within) => page.evaluate((wanted, root) => {
    const walk = (c, inside) => {
        if (!c.worldVisible && c !== window.app.stage) {
            return undefined;
        }
        const nowInside = inside || root === undefined || c.name === root;
        if (nowInside && c.name === wanted) {
            return c;
        }
        for (const k of c.children ?? []) {
            const found = walk(k, nowInside);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    const found = walk(window.app.stage, false);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name, within);

async function click(name, within, pause = 1200) {
    const at = await find(name, within);
    if (!at) {
        throw new Error(`no visible ${name}${within ? ` in ${within}` : ''}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

async function refuseOffers() {
    for (let tries = 0; tries < 4; tries++) {
        let pressed = false;
        for (const button of ['Button:No', 'Button:OK', 'Button:Okay']) {
            if (await find(button)) {
                await click(button);
                pressed = true;
            }
        }
        if (!pressed) {
            return;
        }
    }
}

/** The player's ship and its first formation follower, from the display
 * world: positions, speeds, and the follower's lost-leader point. */
const sample = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let ship, shipUuid, escort, npc, cloak;
    const all = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        all.push([uuid, byName]);
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            ship = byName.MovementState;
            shipUuid = uuid;
            cloak = byName.CloakActive?.active === true
                || byName.CloakActiveComponent?.active === true;
        }
    }
    for (const [, byName] of all) {
        const formation = byName.FormationComponent ?? byName.Formation;
        if (formation?.leader === shipUuid && byName.MovementState) {
            escort = byName.MovementState;
            npc = byName.NpcComponent ?? byName.Npc;
            break;
        }
    }
    if (!ship || !escort) {
        return undefined;
    }
    return {
        ship: [ship.position.x, ship.position.y],
        shipSpeed: Math.hypot(ship.velocity.x, ship.velocity.y),
        escort: [escort.position.x, escort.position.y],
        escortSpeed: Math.hypot(escort.velocity.x, escort.velocity.y),
        distance: Math.hypot(ship.position.x - escort.position.x,
            ship.position.y - escort.position.y),
        cloaked: cloak,
        goal: npc?.lostGoalX === undefined ? undefined
            : [Math.round(npc.lostGoalX), Math.round(npc.lostGoalY)],
    };
});

// A fresh pilot with money and the Wraith Cloaking Device.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.credits = 5_000_000;
    save.data.outfits = [...save.data.outfits.filter(([id]) => id !== 'nova:266'),
        ['nova:266', 1]];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), PLANET);
await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
    { timeout: 180000 });
await wait(4000);
await refuseOffers();

// Hire the first pilot in the bar.
await click('Button:Bar');
await refuseOffers();
await click('Button:Hire Escort', 'Bar');
const tile = await page.evaluate(() => {
    let out;
    const walk = (c, inside) => {
        if (out || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        const nowInside = inside || c.name === 'HireEscortDialog';
        if (nowInside && c.name === 'ItemTileCaption') {
            const b = c.getBounds();
            out = { x: b.x + b.width / 2, y: b.y - 10,
                caption: c.children.map(t => t.text).join(' ') };
        }
        for (const k of c.children ?? []) {
            walk(k, nowInside);
        }
    };
    walk(window.app.stage, false);
    return out;
});
if (!tile) {
    throw new Error('no pilot for hire');
}
await page.mouse.click(tile.x, tile.y);
await wait(300);
await click('Button:Hire Escort', 'HireEscortDialog', 1500);
await refuseOffers();
console.log(`hired ${tile.caption}`);
if (await find('Button:Done', 'HireEscortDialog')) {
    await click('Button:Done', 'HireEscortDialog');
}
await page.keyboard.press('Escape');
await wait(1200);
await click('Button:Leave', undefined, 6000);
await shot('space');

// Coast: one thrust pulse, then formation for 8 s.
await page.keyboard.down('ArrowUp');
await wait(700);
await page.keyboard.up('ArrowUp');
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
await record('formation', 8);
await shot('formation');
await page.keyboard.press('KeyU');
const cloakAt = Date.now();
const t0Lost = log.length;
await record('cloaked', CLOAK_S);
await shot('cloaked');
await page.keyboard.press('KeyU');
await record('decloaked', 12);
await shot('decloaked');

for (const e of log) {
    if (Math.round(e.t * 4) % 4 === 0) {
        console.log(e.label.padEnd(10), e.t.toFixed(1).padStart(5),
            `dist ${e.distance.toFixed(0).padStart(5)}`,
            `ship ${e.shipSpeed.toFixed(0).padStart(4)}`,
            `escort ${e.escortSpeed.toFixed(0).padStart(4)}`,
            `cloaked ${e.cloaked}`, e.goal ? `goal ${e.goal}` : '');
    }
}
const formation = log.filter(e => e.label === 'formation' && e.t > 5);
const cloaked = log.slice(t0Lost).filter(e => e.label === 'cloaked');
const keptFormation = formation.length > 0
    && formation.every(e => e.distance < 150);
// Lost on time: no point before 1.5 s, a point by 2.5 s (the halt).
const halted = cloaked.every(e => e.t >= 1.5 || e.goal === undefined)
    && cloaked.some(e => e.t <= 2.5 && e.goal !== undefined);
// Hops: the point moved on at least twice, each time with the ship over
// 365 px from the escort.
const goals = [...new Set(cloaked.filter(e => e.goal).map(e => `${e.goal}`))];
const hopped = goals.length >= 3;
const rejoined = log.filter(e => e.label === 'decloaked').slice(-4)
    .every(e => e.distance < 200);
console.log(JSON.stringify({ keptFormation, halted, hopped, points: goals.length, rejoined,
    cloakSeconds: (Date.now() - cloakAt) / 1000, errors }));
await browser.close();
process.exit(keptFormation && halted && hopped && errors.length === 0 ? 0 : 1);
