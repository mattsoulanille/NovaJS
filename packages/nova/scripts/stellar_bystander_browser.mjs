/**
 * Headless-browser check of an armed stellar's shots and the ships in
 * their way (reference "Planet fire and bystanders (stellarff)";
 * combat/stellar_weapon.ts's stellarShotMayStrike): Rebel II (spöb
 * nova:421, the Rebellion's, in Koria nova:483) fires its Enormous Ion
 * Turret (wëap nova:198, ionization only) at pirates, and the player
 * parked ON it, whom it is not hostile to, takes none of it, though every
 * shot leaves from under his hull.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/stellar_bystander_browser.mjs --spec`: Koria's traffic
 * becomes one düde of the xenophobic Pirate gövt 137, AI 3, flying a clone
 * of the Shuttle (shïp / shän 778) armed with the stock Medium Blaster
 * Turret (wëap 131: no ionization), AvgShips 4, so the pirates come at the
 * player and into the stellar's reach; and Rebel II's MinStatus is
 * dropped so a fresh pilot may land:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/stellar_bystander_browser.mjs --spec > sf.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make sf.json "<dir>/Plug-ins/SF Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * A fresh pilot in nova:131 lands on Rebel II (the plug-in drops its
 * MinStatus 5 so he may) and lifts off, so his ship sits on the
 * stellar's centre; then for SECONDS samples the display
 * world every 250 ms: Rebel II's shots, the pirates, and the player's
 * Ionization (only Rebel II's gun ionizes here). Screenshots go to OUT.
 *
 * Exits 0 when Rebel II fired at least SHOTS (default 5) shots, the
 * player's Ionization never rose, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/stellar_bystander_browser.mjs
 *       [SECONDS=60] [SHOTS=5] [OUT=<dir>]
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
        name: 'SF Browser',
        resources: [
            { type: 'shïp', id: 778, name: 'SF Pirate Shuttle', clone: 'shïp:128',
                set: { weapons: one(131, 4), weaponCounts: [1, 0, 0, 0], weaponAmmo: zero(4) } },
            // Its sprite: the Shuttle's (a hull without a shän draws nothing).
            { type: 'shän', id: 778, name: 'SF Pirate Shuttle', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'SF Pirate', clone: 'düde:128',
                set: { ai: 3, govt: 137, flags: 0, ships: one(778, 16), probs: hundred(16) } },
            // A fresh pilot may land there (stock MinStatus 5).
            { type: 'spöb', id: 421, name: 'Rebel II', clone: 'spöb:421', override: true,
                set: { minStatus: -32767 } },
            { type: 'sÿst', id: 483, name: 'Koria;Rebs !assim', clone: 'sÿst:483', override: true,
                set: { dudes: [300, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 4 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 60);
const SHOTS = Number(process.env.SHOTS ?? 5);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SYSTEM = 'nova:483';
const PLANET = 'nova:421';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-stellar-bystander-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `stellar_bystander_${name}.png`) });

/** The first visible node named `name`, or undefined. */
const visible = name => page.evaluate(wanted => {
    const walk = c => {
        if (c !== window.app.stage && !c.worldVisible) {
            return false;
        }
        if (c.name === wanted) {
            return true;
        }
        return (c.children ?? []).some(walk);
    };
    return walk(window.app.stage);
}, name);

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

/** Rebel II's shots, the pirates and the player, from the display world. */
const sample = planetUuid => {
    const peerId = window.communicator?.uuid;
    const out = { shots: [], pirates: [], player: undefined, owners: {} };
    for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        const at = byName.MovementState?.position;
        if (byName.ControlledBy?.peerId === peerId && at) {
            out.player = { uuid, x: at.x, y: at.y,
                ion: byName.Ionization?.current ?? 0,
                ionMax: byName.Ionization?.max };
        }
        if (String(byName.Ship?.id ?? byName.ShipComponent?.id).endsWith(':778') && at) {
            out.pirates.push({ uuid, x: at.x, y: at.y });
        }
        if (byName.ProjectileData) {
            const owner = String(byName.Owner?.owner).split(' ')[0];
            out.owners[owner] = (out.owners[owner] ?? 0) + 1;
            if (byName.Owner?.owner === planetUuid) {
                out.shots.push(uuid);
            }
        }
    }
    return out;
};

let ok = false;
try {
    // ?projectileEntities: shots reach the display world as entities
    // (their owner), not on the packed projectile lane.
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
        + '&ship=nova:131&enter=1&projectileEntities', { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
    // He lands on Rebel II and lifts off: the ship sits on its centre.
    const planetUuid = `planet ${PLANET}`;
    await page.evaluate(p => window.novaAutopilot.navigateTo(p), planetUuid);
    await page.waitForFunction(() => document.body.classList.contains('nova-docked'),
        { timeout: 180000 }).catch(async e => {
        await shot('not_docked');
        throw e;
    });
    await wait(4000);
    for (let tries = 0; tries < 4; tries++) {
        let pressed = false;
        for (const button of ['Button:No', 'Button:OK', 'Button:Okay']) {
            if (await visible(button)) {
                await clickNamed(button);
                pressed = true;
            }
        }
        if (!pressed) {
            break;
        }
    }
    await clickNamed('Button:Leave', 3000);
    await wait(1000);
    await shot('parked');
    // Traffic arrives at random: give the pirates up to two minutes to
    // come within the gun's reach before the sampling window opens.
    for (let i = 0; i < 120; i++) {
        const s = await page.evaluate(sample, planetUuid);
        if (s.player && s.pirates.some(p => Math.hypot(p.x - s.player.x,
            p.y - s.player.y) < 800)) {
            break;
        }
        await wait(1000);
    }
    const shots = new Set();
    let maxIon = 0;
    let pirates = 0;
    let nearest = Infinity;
    let shotTaken = false;
    let start;
    const owners = {};
    const deadline = Date.now() + SECONDS * 1000;
    while (Date.now() < deadline) {
        const s = await page.evaluate(sample, planetUuid);
        start ??= s.player;
        pirates = Math.max(pirates, s.pirates.length);
        for (const p of s.pirates) {
            if (s.player) {
                nearest = Math.min(nearest, Math.hypot(p.x - s.player.x, p.y - s.player.y));
            }
        }
        for (const uuid of s.shots) {
            if (!shots.has(uuid)) {
                shots.add(uuid);
                if (!shotTaken) {
                    shotTaken = true;
                    await shot('first_stellar_shot');
                }
            }
        }
        for (const [owner, n] of Object.entries(s.owners)) {
            owners[owner] = Math.max(owners[owner] ?? 0, n);
        }
        maxIon = Math.max(maxIon, s.player?.ion ?? 0);
        await wait(250);
    }
    await shot('end');
    const end = await page.evaluate(sample, planetUuid);
    const drift = start && end.player
        ? Math.hypot(end.player.x - start.x, end.player.y - start.y) : NaN;
    console.log(`Rebel II fired ${shots.size} shots; ${pirates} pirates at most, `
        + `the nearest ${Math.round(nearest)} px from the player; the player's `
        + `Ionization peaked at ${maxIon} (start ${start?.ion} / ${start?.ionMax}); `
        + `he drifted ${Math.round(drift)} px`);
    console.log(`most shots in the air at once, by owner kind: ${JSON.stringify(owners)}`);
    console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
    ok = shots.size >= SHOTS && maxIon === 0 && errors.length === 0;
} finally {
    await browser.close();
}
process.exit(ok ? 0 : 1);
