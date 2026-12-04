/**
 * Headless-browser check of UNARMED escorts on an attack order (reference
 * "Unarmed escorts and the attack order (unarmedesc)"): on the original,
 * hired escorts with no weapon at all go after the player's target on `f`
 * exactly as an armed escort does (they leave formation within half a
 * second and make attack runs at it until recalled).
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in (no stock
 * hull is unarmed). Build it with novaref's plugin-make from the spec
 * printed by `node scripts/escort_unarmed_attack_browser.mjs --spec`:
 * shïp / shän 778 UE Unarmed Shuttle, a clone of the Shuttle with no
 * weapon, and the victim: shïp / shän 779 UE Buoy, an immobile, unarmed,
 * very tough Shuttle (düde 300, AI 1, independent) that is Kania's only
 * traffic (sÿst 128 overridden), so the victim never lands or leaves:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/escort_unarmed_attack_browser.mjs --spec > ue.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make ue.json "<dir>/Plug-ins/UE Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * A fresh pilot enters SYSTEM (Kania by default) in a Shuttle and hires
 * ESCORTS (window.novaSpawnEscorts: two unarmed Shuttles and one stock,
 * armed Shuttle by default), Tabs until a UE Buoy is targeted, presses `f`,
 * and for WATCH_S seconds samples every escort's order, engagement and
 * distance from the victim off the display world; then `c`. Screenshots go
 * to OUT.
 *
 * Exits 0 when every escort, unarmed ones included, took the attack order
 * on the victim, engaged it and came within CLOSE px of it (from formation
 * beside the player), and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_unarmed_attack_browser.mjs
 *       [SYSTEM=nova:128] [ESCORTS='UE Browser:778,UE Browser:778,nova:128']
 *       [WATCH_S=20] [CLOSE=400] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    console.log(JSON.stringify({
        name: 'UE Browser',
        resources: [
            { type: 'shïp', id: 778, name: 'UE Unarmed Shuttle', clone: 'shïp:128',
                set: { weapons: none(4), weaponCounts: zero(4), weaponAmmo: zero(4),
                    weapons2: none(4), weaponCounts2: zero(4), weaponAmmo2: zero(4) } },
            // Its sprite: the Shuttle's (a hull without a shän draws nothing).
            { type: 'shän', id: 778, name: 'UE Unarmed Shuttle', clone: 'shän:128' },
            { type: 'shïp', id: 779, name: 'UE Buoy', clone: 'shïp:128',
                set: { weapons: none(4), weaponCounts: zero(4), weaponAmmo: zero(4),
                    weapons2: none(4), weaponCounts2: zero(4), weaponAmmo2: zero(4),
                    speed: 0, accel: 0, turn: 30, shield: 30000, armor: 30000 } },
            { type: 'shän', id: 779, name: 'UE Buoy', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'UE Buoy', clone: 'düde:128',
                set: { ai: 1, govt: -1, flags: 0, ships: [779, ...none(15)],
                    probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 2 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const ESCORTS = (process.env.ESCORTS ?? 'UE Browser:778,UE Browser:778,nova:128').split(',');
const WATCH_S = Number(process.env.WATCH_S ?? 20);
const CLOSE = Number(process.env.CLOSE ?? 400);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-unarmed-escort-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const shot = name => page.screenshot({ path: path.join(OUT, `unarmed_escort_${name}.png`) });

/** The player's target and every escort's hull, weapon count, order,
 * engagement and distances from the player and from the target. */
const sample = () => page.evaluate(() => {
    const peerId = window.communicator?.uuid;
    const all = new Map();
    let player;
    for (const [uuid, entity] of window.displayWorld.entities) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        all.set(uuid, byName);
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            player = { uuid, position: byName.MovementState.position,
                target: (byName.TargetComponent ?? byName.Target)?.target };
        }
    }
    const at = uuid => all.get(uuid)?.MovementState?.position;
    const dist = (a, b) => a && b ? Math.hypot(a.x - b.x, a.y - b.y) : undefined;
    const escorts = [];
    for (const [uuid, byName] of all) {
        const owned = byName.PlayerEscortComponent ?? byName.PlayerEscort;
        if (owned?.player !== player?.uuid || !byName.MovementState) {
            continue;
        }
        const weapons = byName.WeaponsStateComponent ?? byName.WeaponsState;
        const command = byName.EscortCommandComponent ?? byName.EscortCommand;
        escorts.push({ uuid, ship: (byName.ShipComponent ?? byName.Ship)?.id,
            guns: weapons ? [...weapons.values()].reduce((n, w) => n + w.count, 0) : undefined,
            command: command?.command, commandTarget: command?.target,
            engaged: (byName.TargetComponent ?? byName.Target)?.target,
            fromPlayer: dist(byName.MovementState.position, player?.position),
            fromTarget: dist(byName.MovementState.position, at(player?.target)) });
    }
    const targetShip = player?.target === undefined ? undefined
        : (all.get(player.target)?.ShipComponent ?? all.get(player.target)?.Ship)?.id;
    return { player, targetShip, escorts };
});

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid && window.novaSpawnEscorts, { timeout: 90000 });
await wait(4000);
await page.evaluate(ids => window.novaSpawnEscorts(ids), ESCORTS);
await wait(8000);
const VICTIM_SHIP = 'UE Browser:779';
for (let i = 0; i < 12 && (await sample()).targetShip !== VICTIM_SHIP; i++) {
    await page.keyboard.press('Tab');
    await wait(400);
}
const before = await sample();
const victim = before.player?.target;
console.log(`target ${victim} (${before.targetShip}); escorts: ${before.escorts.map(e =>
    `${e.ship}(${e.guns} guns, ${Math.round(e.fromPlayer)} px from the player, `
    + `${Math.round(e.fromTarget)} from the target)`).join(', ')}`);
await shot('before');
await page.keyboard.press('KeyF');

const rows = new Map(before.escorts.map(e => [e.uuid,
    { ship: e.ship, guns: e.guns, start: e.fromTarget, closest: e.fromTarget,
        attacked: false, engaged: false }]));
const t0 = Date.now();
let mid = false;
while (Date.now() - t0 < WATCH_S * 1000) {
    const s = await sample();
    for (const e of s.escorts) {
        const row = rows.get(e.uuid);
        if (!row) {
            continue;
        }
        if (e.command === 'attack' && e.commandTarget === victim) {
            row.attacked = true;
        }
        if (e.engaged === victim) {
            row.engaged = true;
        }
        if (s.player?.target === victim && e.fromTarget !== undefined) {
            row.closest = Math.min(row.closest ?? Infinity, e.fromTarget);
        }
    }
    if (process.env.TRACE) {
        console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)}s ${s.escorts.map(e =>
            `${e.guns}g:${Math.round(e.fromTarget ?? -1)}`).join(' ')}`);
    }
    if (!mid && Date.now() - t0 > WATCH_S * 500) {
        await shot('attacking');
        mid = true;
    }
    await wait(250);
}
await shot('end');
await page.keyboard.press('KeyC');
await wait(1500);
const after = await sample();
await browser.close();

for (const row of rows.values()) {
    console.log(`  ${row.ship} (${row.guns} guns): order on the target ${row.attacked}, `
        + `engaged ${row.engaged}, ${Math.round(row.start)} -> closest ${Math.round(row.closest)} px`);
}
console.log(`after c: ${after.escorts.map(e => e.command).join(', ')}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
const all = [...rows.values()];
const ok = victim !== undefined && before.targetShip === VICTIM_SHIP && all.length === ESCORTS.length
    && all.some(r => r.guns === 0) && all.some(r => r.guns > 0)
    && all.every(r => r.attacked && r.engaged && r.closest < CLOSE
        && r.closest < r.start - 100)
    && after.escorts.every(e => e.command === 'formation')
    && errors.length === 0;
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
