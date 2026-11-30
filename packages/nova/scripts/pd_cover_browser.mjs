/**
 * Headless-browser check of point defense covering the fleet (reference
 * "Point defense covering the fleet (pdcover)"; room rule `pointDefense`,
 * combat/flock.ts pointDefenseCovers).
 *
 * The player flies a Fed Destroyer (nova:141: two Quad Light Blaster
 * Turrets, wëap nova:133, Guidance 9 point defense) with two hired Fed
 * Destroyers; a Manticore (nova:146: IR Missiles and an EMP Torpedo, both
 * PD-vulnerable) is spawned as an enemy, the player targets it (`r`) and
 * orders the escorts to attack (`f`), so missiles fly at the player and at
 * the escorts. Every 100 ms the display world is read: each point defense
 * shot's shooter (its owner) and the missile it is aimed at, and that
 * missile's own target. A shot is COVER when the missile flies at a ship
 * other than the shooter. Under the room's rule (the server's
 * NOVA_ROOM_POINT_DEFENSE):
 *  - 'novajs' (default): cover shots by any flock ship for any flock ship;
 *  - 'original': cover shots only by an escort for its leader (the player).
 * Prints the tallies; screenshots go to OUT.
 *
 * The display world carries no shot owner, so a round's SHOOTER is the
 * flock ship nearest it when first seen (within 120 px); rounds with none
 * are counted as unattributed. The Manticore's ion beams and the escorts'
 * fight make a run vary: rerun when it shows no rounds at all.
 *
 * Exits 0 when at least one PD round was attributed, every cover round is
 * allowed by the rule the page reports, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/pd_cover_browser.mjs
 *       [SYSTEM=nova:131] [SECONDS=60] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:131';
const SECONDS = Number(process.env.SECONDS ?? 60);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-pd-cover-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `pd_cover_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=nova:141&system=${SYSTEM}&enter=1`,
    { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(5000);
await page.evaluate(() => window.novaSpawnEscorts(['nova:141', 'nova:141']));
await wait(5000);
await page.evaluate(() => {
    const world = window.displayWorld;
    const event = [...world.events.keys()].find(e => e.name === 'AddEnemyEvent');
    world.emit(event, { shipId: 'nova:146' });
});
await wait(4000);
await shot('start');
const press = async key => { await page.keyboard.down(key); await wait(120); await page.keyboard.up(key); await wait(300); };
await press('KeyR');
await press('KeyF');

/** One reading of the display world: the room's rule, the player, its
 * escorts, and every point defense shot with its missile. */
const read = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    const byUuid = new Map();
    for (const [uuid, entity] of world.entities) {
        const c = {};
        for (const [component, value] of entity.components) {
            c[component.name] = value;
        }
        byUuid.set(uuid, { name: entity.name, c });
    }
    let player;
    const escorts = [];
    let rule;
    for (const [uuid, e] of byUuid) {
        if (e.c.ControlledBy?.peerId === peerId && e.c.MovementState) {
            player = uuid;
        }
        if (e.c.RoomRules) {
            rule = e.c.RoomRules.pointDefense;
        }
    }
    for (const [uuid, e] of byUuid) {
        if (e.c.PlayerEscort?.player === player || e.c.PlayerEscortComponent?.player === player) {
            escorts.push(uuid);
        }
    }
    // The display world does not carry a shot's owner, so the SHOOTER is
    // the ship nearest the shot when it is first seen (a PD round leaves
    // its exit point at 600 px/s and is read every 100 ms): only ships
    // within 120 px count, and the nearest wins.
    const ships = [];
    for (const [uuid, e] of byUuid) {
        if (e.c.Ship && e.c.MovementState && (uuid === player || escorts.includes(uuid))) {
            ships.push([uuid, e.c.MovementState.position]);
        }
    }
    const shots = [];
    for (const [uuid, e] of byUuid) {
        if (!/Quad Light Blaster/.test(e.name ?? '')) {
            continue;
        }
        const missile = e.c.TargetComponent?.target;
        const m = missile ? byUuid.get(missile) : undefined;
        // Missiles only (the turret's fighter prey is not this check's).
        if (!m || m.c.Ship) {
            continue;
        }
        const at = e.c.MovementState?.position;
        let shooter, best = 120;
        for (const [ship, p] of ships) {
            const d = at ? Math.hypot(p.x - at.x, p.y - at.y) : Infinity;
            if (d < best) {
                best = d;
                shooter = ship;
            }
        }
        const tgt = m.c.TargetComponent?.target;
        shots.push({ uuid, shooter, shooterName: byUuid.get(shooter)?.name,
            distance: Math.round(best), missile, missileName: m.name,
            missileTarget: tgt, missileTargetName: byUuid.get(tgt)?.name });
    }
    return { rule, player, escorts, shots };
});

const seen = new Map();
let rule, player, escorts = [];
const t0 = Date.now();
let shotIndex = 0;
while (Date.now() - t0 < SECONDS * 1000) {
    const r = await read();
    rule = r.rule ?? rule;
    player = r.player ?? player;
    if (r.escorts.length) {
        escorts = r.escorts;
    }
    for (const s of r.shots) {
        if (!seen.has(s.uuid) && s.missileTarget) {
            seen.set(s.uuid, s);
        }
    }
    if (Date.now() - t0 > (shotIndex + 1) * 15000) {
        await shot(`t${++shotIndex}`);
        // Keep the escorts on the enemy (an order lapses when it dies).
        await press('KeyF');
    }
    await wait(100);
}
await shot('end');

const role = uuid => uuid === player ? 'player' : escorts.includes(uuid) ? 'escort' : 'other';
const tally = new Map();
let bad = 0, unattributed = 0, attributed = 0;
for (const s of seen.values()) {
    if (s.shooter === undefined) {
        unattributed++; // No flock ship within 120 px when first seen.
        continue;
    }
    attributed++;
    const from = role(s.shooter);
    const at = s.missileTarget === s.shooter ? 'self' : role(s.missileTarget);
    const key = `${from} -> missile at ${at}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
    const allowed = at === 'self'
        || (rule === 'original' ? from === 'escort' && at === 'player'
            : at === 'player' || at === 'escort');
    if (!allowed) {
        bad++;
        console.log(`  NOT ALLOWED: ${s.shooterName} (${from}, ${s.distance} px from the round) -> `
            + `${s.missileName} at ${s.missileTargetName} (${at})`);
    }
}
console.log(`room rule pointDefense: ${rule}`);
console.log(`player ${player}, escorts ${escorts.join(', ')}`);
console.log(`point defense rounds at missiles: ${attributed} attributed to a flock ship, ${unattributed} not`);
for (const [key, n] of [...tally].sort()) {
    console.log(`  ${key}: ${n}`);
}
console.log(`rounds the rule does not allow: ${bad}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(attributed > 0 && bad === 0 && errors.length === 0 ? 0 : 1);
