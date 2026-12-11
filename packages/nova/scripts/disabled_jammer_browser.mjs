/**
 * Headless-browser check that a DISABLED ship's jammers are off (reference
 * "Disabled targets: jammers, finishing, boarding (distarget)";
 * combat/jamming_plugin.ts rule 6): a JamVuln1-100 turn-away missile fired
 * at a ship carrying a +100 type-1 jammer is jammed while the ship flies,
 * and tracks once it is disabled.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/disabled_jammer_browser.mjs --spec`: wëap 300 "DJ Missile"
 * (a clone of the stock Radar Missile, JamVuln1 100, Seeker 0x0010, no ammo) on
 * the stock Shuttle (shïp 128, overridden for the check); oütf 500 "DJ
 * Jammer" (ModType 33, ModVal 100) carried by shïp 778, an unarmed,
 * immobile clone of the Shuttle; stock sÿst 128 (Kania) flies two düdes of
 * that hull, AI 3: one of the stock Derelicts gövt 160 (Flags 0x0800: it
 * starts DISABLED), one of the neutral gövt 300, AvgShips 4:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/disabled_jammer_browser.mjs --spec > dj.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make dj.json "<dir>/Plug-ins/DJ Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Kania in the Shuttle, waits for the traffic, selects
 * the missile and Tabs through the ships; on each jammer hull it fires
 * missiles and reads every new missile's JamDecisionComponent from the
 * display world. Screenshots go to OUT.
 *
 * Exits 0 when missiles were fired at both a disabled and a live jammer
 * hull, every one at a disabled hull tracks, most at a live one are jammed
 * (veerAway), and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/disabled_jammer_browser.mjs
 *       [SECONDS=60] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    const one = (id, n) => [id, ...none(n - 1)];
    console.log(JSON.stringify({
        name: 'DJ Browser',
        resources: [
            { type: 'wëap', id: 300, name: 'DJ Missile', clone: 'wëap:135',
                set: { jamVuln: [100, 0, 0, 0], seekerFlags: 0x0010, ammoType: -1, reload: 20 } },
            { type: 'shïp', id: 128, name: 'Shuttle', clone: 'shïp:128', override: true,
                set: { weapons: one(300, 4), weaponCounts: [1, 0, 0, 0], weaponAmmo: zero(4) } },
            { type: 'oütf', id: 500, name: 'DJ Jammer', clone: 'oütf:130',
                set: { modType: 33, modVal: 100, max: 8, modType2: -1, modType3: -1, modType4: -1 } },
            { type: 'shïp', id: 778, name: 'DJ Jammer Hull', clone: 'shïp:128',
                set: { speed: 0, accel: 0, turn: 30, weapons: none(4), weaponCounts: zero(4),
                    weaponAmmo: zero(4), outfits: one(500, 4), outfitCounts: [1, 0, 0, 0],
                    outfits2: none(4), outfitCounts2: zero(4) } },
            { type: 'shän', id: 778, name: 'DJ Jammer Hull', clone: 'shän:128' },
            { type: 'gövt', id: 300, name: 'DJ Neutral', clone: 'gövt:128',
                set: { flags: 0, flags2: 0, enemies: none(4), allies: none(4), classes: none(4),
                    inhJam: zero(4) } },
            { type: 'düde', id: 300, name: 'DJ Derelict', clone: 'düde:128',
                set: { ai: 3, govt: 160, flags: 0, ships: one(778, 16), probs: [100, ...zero(15)] } },
            { type: 'düde', id: 301, name: 'DJ Live', clone: 'düde:128',
                set: { ai: 3, govt: 300, flags: 0, ships: one(778, 16), probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, 301, ...none(6)], dudeProbs: [50, 50, ...zero(6)], avgShips: 4 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 60);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** The player's target (is it a jammer hull? disabled?) and every missile
 * the player owns with its target and jam decision. */
const sample = () => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let player;
    let target;
    const hulls = new Map();
    const missiles = [];
    const all = [...(world?.entities ?? [])].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    for (const [uuid, c] of all) {
        if (c.get('ControlledBy')?.peerId === peerId && c.get('MovementState')) {
            player = uuid;
            target = (c.get('TargetComponent') ?? c.get('Target'))?.target;
        }
        const ship = String((c.get('Ship') ?? c.get('ShipComponent'))?.id);
        if (ship.endsWith(':778')) {
            hulls.set(uuid, { disabled: c.has('DisabledComponent') || c.has('Disabled') });
        }
    }
    for (const [uuid, c] of all) {
        const owner = (c.get('Owner') ?? c.get('OwnerComponent'))?.owner;
        if (c.get('ProjectileData') && owner === player) {
            missiles.push({
                uuid, target: (c.get('TargetComponent') ?? c.get('Target'))?.target,
                steer: (c.get('JamDecisionComponent') ?? c.get('JamDecision'))?.steer,
            });
        }
    }
    return { player, target, hulls: [...hulls], missiles };
};

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-disjam-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
async function tap(code, hold = 80) {
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    await wait(120);
}
const shot = name => page.screenshot({ path: path.join(OUT, `disjam_${name}.png`) });

// ?projectileEntities: shots reach the display world as entities (their
// owner, target and guidance), not on the packed projectile lane.
await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
    + '&ship=nova:128&enter=1&projectileEntities', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(6000);
for (let i = 0; i < 60; i++) {
    const s = await page.evaluate(sample);
    if (s.hulls.some(([, h]) => h.disabled) && s.hulls.some(([, h]) => !h.disabled)) {
        break;
    }
    await wait(1000);
}
const first = await page.evaluate(sample);
console.log(`jammer hulls: ${first.hulls.map(([, h]) => (h.disabled ? 'disabled' : 'live')).join(', ')}`);
await shot('start');
await tap('KeyW');

const decided = new Map(); // missile uuid -> {steer, disabled}
const firedAt = { disabled: new Set(), live: new Set() };
const deadline = Date.now() + SECONDS * 1000;
let i = 0;
while (Date.now() < deadline && (firedAt.disabled.size === 0 || firedAt.live.size === 0
    || [...decided.values()].length < 16)) {
    await tap('Tab');
    await wait(300);
    const s = await page.evaluate(sample);
    const hull = s.hulls.find(([uuid]) => uuid === s.target);
    if (!hull) {
        continue;
    }
    const kind = hull[1].disabled ? 'disabled' : 'live';
    if (firedAt[kind].size >= 2 && decided.size >= 4) {
        continue;
    }
    firedAt[kind].add(s.target);
    for (let k = 0; k < 4; k++) {
        await tap('ControlLeft', 120);
        await wait(700);
        const after = await page.evaluate(sample);
        for (const m of after.missiles) {
            if (m.steer && !decided.has(m.uuid) && m.target === s.target) {
                decided.set(m.uuid, { steer: m.steer, kind });
            }
        }
    }
    await shot(`${String(i++).padStart(2, '0')}_${kind}`);
}
await shot('end');

const rows = [...decided.values()];
const atDisabled = rows.filter(r => r.kind === 'disabled');
const atLive = rows.filter(r => r.kind === 'live');
const count = (list, steer) => list.filter(r => r.steer === steer).length;
console.log(`missiles at DISABLED jammer hulls: ${atDisabled.length}, tracking ${count(atDisabled, 'track')}, `
    + `jammed ${atDisabled.length - count(atDisabled, 'track')}`);
console.log(`missiles at LIVE jammer hulls: ${atLive.length}, tracking ${count(atLive, 'track')}, `
    + `jammed ${atLive.length - count(atLive, 'track')}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(atDisabled.length > 0 && atLive.length > 0
    && count(atDisabled, 'track') === atDisabled.length
    && count(atLive, 'veerAway') >= atLive.length * 0.8 && errors.length === 0 ? 0 : 1);
