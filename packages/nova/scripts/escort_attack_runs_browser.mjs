/**
 * Headless-browser check of the escort attack RUNS (reference "Unarmed
 * escorts and the attack order (unarmedesc)"; escort_command_plugin.ts
 * steerAttack) on Matthew's case (2026-12-03): "escorts with no weapons
 * just do nothing when you tell them to attack another ship. Example
 * weaponless large ship is leviathan". The stock Leviathan (shïp nova:131:
 * no weapon, 45 px/s, 9 px/s², 30°/s) is hired as the only escort.
 *
 * Case `targeted` needs a data folder whose Plug-ins hold the check's
 * plug-in, an anchored victim: shïp / shän 779 AR Buoy, an immobile,
 * unarmed, very tough Shuttle clone (düde 300, AI 1, independent), Kania's
 * only traffic (sÿst 128 overridden). Build it from
 * `node scripts/escort_attack_runs_browser.mjs --spec`:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/escort_attack_runs_browser.mjs --spec > ar.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make ar.json "<dir>/Plug-ins/AR Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * targeted: a fresh pilot in a Raven (inertialess, so it stops where it
 * lets go) hires the Leviathan in Kania, Tabs to the buoy, flies to STOP
 * px from it and waits for the Leviathan to settle in its slot (the buoy
 * then 100-300 px from it: inside the old 250 px standoff), presses `f`
 * and samples the Leviathan against the buoy every 0.25 s for WATCH_S s.
 *
 * untargeted: the same Raven and Leviathan in SYSTEM (Sol) with the
 * pilot's record there set to RECORD, so its warships come for the
 * player; once one is within 600 px of the player, `f` with nothing
 * targeted, then the same sampling against whatever the Leviathan engages.
 *
 * Prints a track (offsets from the victim every 1 s) and, per case: the
 * order, the engagement, how far the Leviathan got from its slot, the
 * closest it came to the victim, the passes (closest approaches inside
 * PASS px) and the farthest it got from the victim after its first pass.
 * Screenshots go to OUT. Exits 0 when, in every case run, the Leviathan
 * took the order, engaged, left its slot by more than 150 px, and (the
 * targeted case) passed through the buoy at least twice and went out more
 * than 200 px past it, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_attack_runs_browser.mjs
 *       [CASES=targeted,untargeted] [ESCORT=nova:131] [SYSTEM=nova:130]
 *       [RECORD=-100000] [WATCH_S=90] [STOP=180] [PASS=60] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    console.log(JSON.stringify({
        name: 'AR Browser',
        resources: [
            { type: 'shïp', id: 779, name: 'AR Buoy', clone: 'shïp:128',
                set: { weapons: none(4), weaponCounts: zero(4), weaponAmmo: zero(4),
                    weapons2: none(4), weaponCounts2: zero(4), weaponAmmo2: zero(4),
                    speed: 0, accel: 0, turn: 30, shield: 30000, armor: 30000 } },
            { type: 'shän', id: 779, name: 'AR Buoy', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'AR Buoy', clone: 'düde:128',
                set: { ai: 1, govt: -1, flags: 0, ships: [779, ...none(15)],
                    probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 1 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const CASES = (process.env.CASES ?? 'targeted,untargeted').split(',');
const ESCORT = process.env.ESCORT ?? 'nova:131';
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const RECORD = Number(process.env.RECORD ?? -100000);
const WATCH_S = Number(process.env.WATCH_S ?? 90);
const STOP = Number(process.env.STOP ?? 180);
const PASS = Number(process.env.PASS ?? 60);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PLAYER_SHIP = 'nova:264'; // Raven: inertialess, tough
const BUOY = 'AR Browser:779';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Player and escort state off the display world. */
const SAMPLE = () => {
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
            player = { uuid, ...byName.MovementState,
                target: (byName.TargetComponent ?? byName.Target)?.target };
        }
    }
    const mv = uuid => all.get(uuid)?.MovementState;
    const escorts = [];
    for (const [uuid, byName] of all) {
        const owned = byName.PlayerEscortComponent ?? byName.PlayerEscort;
        if (owned?.player !== player?.uuid || !byName.MovementState) {
            continue;
        }
        const command = byName.EscortCommandComponent ?? byName.EscortCommand;
        const engaged = (byName.TargetComponent ?? byName.Target)?.target;
        const formation = byName.FormationComponent ?? byName.Formation;
        escorts.push({ uuid, ship: (byName.ShipComponent ?? byName.Ship)?.id,
            position: byName.MovementState.position,
            velocity: byName.MovementState.velocity,
            command: command?.command, commandTarget: command?.target,
            untargeted: command?.untargeted, engaged,
            engagedAt: engaged ? mv(engaged)?.position : undefined,
            slot: formation?.slot });
    }
    const ships = [];
    for (const [uuid, byName] of all) {
        if (byName.MovementState && uuid !== player?.uuid
            && (byName.ShipComponent ?? byName.Ship)) {
            ships.push({ uuid, ship: (byName.ShipComponent ?? byName.Ship).id,
                position: byName.MovementState.position,
                targetsPlayer: (byName.TargetComponent ?? byName.Target)?.target
                    === player?.uuid });
        }
    }
    const status = document.querySelector('#status-line, .status-line')
        ?.textContent;
    return { player, escorts, ships, status,
        targetShip: player?.target === undefined ? undefined
            : (all.get(player.target)?.ShipComponent
                ?? all.get(player.target)?.Ship)?.id,
        targetAt: player?.target ? mv(player.target)?.position : undefined };
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

async function launch(label) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(), `nova-attack-runs-${process.pid}-${label}`),
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    return { browser, page, errors };
}

async function enter(page, system) {
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${system}`
        + `&ship=${PLAYER_SHIP}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSpawnEscorts, { timeout: 90000 });
    await wait(4000);
}

/** Rotation (radians) of a display-world MovementState. */
const angleOf = rotation => typeof rotation === 'number' ? rotation
    : rotation?.angle ?? 0;
/** The unit vector at a NovaJS heading: (sin θ, -cos θ). */
const bearingTo = (from, to) => Math.atan2(to.x - from.x, -(to.y - from.y));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/** Flies the (inertialess) player to `stop` px short of `goal`'s live
 * position and lets go. */
async function flyTo(page, goalUuid, stop) {
    const held = new Set();
    const hold = async (key, on) => {
        if (on && !held.has(key)) {
            await page.keyboard.down(key);
            held.add(key);
        } else if (!on && held.has(key)) {
            await page.keyboard.up(key);
            held.delete(key);
        }
    };
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
        const s = await page.evaluate(SAMPLE);
        const goal = s.ships.find(x => x.uuid === goalUuid)?.position;
        if (!s.player || !goal) {
            break;
        }
        const d = dist(s.player.position, goal);
        const speed = Math.hypot(s.player.velocity.x, s.player.velocity.y);
        if (d <= stop + speed * 0.4) {
            break;
        }
        const error = wrap(bearingTo(s.player.position, goal)
            - angleOf(s.player.rotation));
        await hold('ArrowLeft', error < -0.05);
        await hold('ArrowRight', error > 0.05);
        await hold('ArrowUp', Math.abs(error) < 0.2);
        await wait(50);
    }
    for (const key of [...held]) {
        await hold(key, false);
    }
    // An inertialess hull keeps the speed it has: reverse to a stop.
    for (let i = 0; i < 40; i++) {
        const s = await page.evaluate(SAMPLE);
        const speed = Math.hypot(s.player.velocity.x, s.player.velocity.y);
        if (speed < 3) {
            break;
        }
        await page.keyboard.down('ArrowDown');
        await wait(100);
        await page.keyboard.up('ArrowDown');
    }
}

/** Waits until the escort is at rest in its slot (slow, near the player). */
async function settle(page, ms = 120000) {
    const t0 = Date.now();
    let s;
    while (Date.now() - t0 < ms) {
        s = await page.evaluate(SAMPLE);
        const e = s.escorts[0];
        if (e && s.player && Math.hypot(e.velocity.x - s.player.velocity.x,
            e.velocity.y - s.player.velocity.y) < 2
            && dist(e.position, s.player.position) < 150) {
            return s;
        }
        await wait(500);
    }
    return s;
}

/** Samples the escort against its victim for WATCH_S s after the order. */
async function watch(page, label, victimOf) {
    const rows = [];
    const t0 = Date.now();
    let shots = 0;
    while (Date.now() - t0 < WATCH_S * 1000) {
        const s = await page.evaluate(SAMPLE);
        const e = s.escorts[0];
        const victim = victimOf(s, e);
        rows.push({ t: (Date.now() - t0) / 1000, e, victim,
            player: s.player?.position });
        const due = Math.floor((Date.now() - t0) / (WATCH_S * 250));
        if (due > shots && shots < 4) {
            shots++;
            await page.screenshot({ path: path.join(OUT, `attack_runs_${label}_${shots}.png`) });
        }
        await wait(250);
    }
    return rows;
}

function summarize(label, rows, slot) {
    const lines = [];
    const withVictim = rows.filter(r => r.e && r.victim);
    const d = withVictim.map(r => dist(r.e.position, r.victim));
    const passes = [];
    for (let i = 1; i < d.length - 1; i++) {
        if (d[i] < PASS && d[i] <= d[i - 1] && d[i] < d[i + 1]) {
            passes.push(withVictim[i].t);
        }
    }
    const firstPass = passes.length ? withVictim.findIndex(r => r.t === passes[0]) : -1;
    const outPast = firstPass < 0 ? 0 : Math.max(...d.slice(firstPass));
    const fromSlot = rows.filter(r => r.e && r.player).map(r =>
        dist({ x: r.e.position.x - r.player.x, y: r.e.position.y - r.player.y }, slot));
    let path = 0;
    for (let i = 1; i < rows.length; i++) {
        if (rows[i].e && rows[i - 1].e) {
            path += dist(rows[i].e.position, rows[i - 1].e.position);
        }
    }
    const last = rows.at(-1)?.e;
    lines.push(`[${label}] order ${last?.command}${last?.untargeted ? ' (untargeted)' : ''}, `
        + `engaged ${rows.some(r => r.e?.engaged) ? 'yes' : 'no'}; farthest from its slot `
        + `${Math.round(Math.max(0, ...fromSlot))} px; path ${Math.round(path)} px in ${WATCH_S} s; `
        + `victim at the order ${Math.round(d[0] ?? NaN)} px, closest ${Math.round(Math.min(...d))} px; `
        + `passes (< ${PASS} px) at ${passes.map(t => t.toFixed(1)).join(', ') || 'none'} s; `
        + `farthest past the victim after the first pass ${Math.round(outPast)} px`);
    lines.push(`[${label}] track (escort offset from the victim, every 1 s):`);
    for (let i = 0; i < withVictim.length; i += 4) {
        const r = withVictim[i];
        lines.push(`  ${r.t.toFixed(1)}s (${Math.round(r.e.position.x - r.victim.x)},`
            + `${Math.round(r.e.position.y - r.victim.y)}) d=${Math.round(d[i])}`);
    }
    return { lines, passes, outPast, fromSlot: Math.max(0, ...fromSlot), rows };
}

async function targeted() {
    const { browser, page, errors } = await launch('targeted');
    await enter(page, 'nova:128');
    await page.evaluate(ids => window.novaSpawnEscorts(ids), [ESCORT]);
    await wait(6000);
    for (let i = 0; i < 60 && !(await page.evaluate(SAMPLE)).ships.some(x => x.ship === BUOY); i++) {
        await wait(1000);
    }
    for (let i = 0; i < 12 && (await page.evaluate(SAMPLE)).targetShip !== BUOY; i++) {
        await page.keyboard.press('Tab');
        await wait(400);
    }
    let s = await page.evaluate(SAMPLE);
    if (s.targetShip !== BUOY) {
        await browser.close();
        return { ok: false, lines: [`[targeted] no ${BUOY} to target (is the plug-in installed?); `
            + `ships: ${s.ships.map(x => x.ship).join(', ')}; target ${s.targetShip}`], errors };
    }
    const buoy = s.player.target;
    await flyTo(page, buoy, STOP);
    s = await settle(page);
    const e0 = s.escorts[0];
    const slot = { x: e0.position.x - s.player.position.x, y: e0.position.y - s.player.position.y };
    console.log(`[targeted] at the order: player ${Math.round(dist(s.player.position, s.targetAt))} px `
        + `from the buoy, the ${e0.ship} ${Math.round(dist(e0.position, s.targetAt))} px from it, `
        + `${Math.round(dist(e0.position, s.player.position))} px from the player`);
    await page.screenshot({ path: path.join(OUT, 'attack_runs_targeted_0_before_f.png') });
    await page.keyboard.press('KeyF');
    const rows = await watch(page, 'targeted', st => st.ships.find(x => x.uuid === buoy)?.position);
    await page.keyboard.press('KeyC');
    await wait(1500);
    const after = await page.evaluate(SAMPLE);
    await browser.close();
    const sum = summarize('targeted', rows, slot);
    sum.lines.push(`[targeted] after c: ${after.escorts.map(x => x.command).join(', ')}`);
    const ok = rows.some(r => r.e?.command === 'attack' && r.e.commandTarget === buoy)
        && rows.some(r => r.e?.engaged === buoy)
        && sum.fromSlot > 150 && sum.passes.length >= 2 && sum.outPast > 200
        && after.escorts.every(x => x.command === 'formation');
    return { ok, lines: sum.lines, errors };
}

async function untargeted() {
    const { browser, page, errors } = await launch('untargeted');
    // A first visit writes the pilot save; then its record goes criminal.
    await enter(page, SYSTEM);
    await editPilotSave(page, `http://localhost:${PORT}`, save => {
        save.data.legalRecords = [
            ...save.data.legalRecords.filter(([id]) => id !== SYSTEM),
            [SYSTEM, RECORD]];
    });
    await page.goto(`http://localhost:${PORT}/?mute=1&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.communicator?.uuid
        && window.novaSpawnEscorts, { timeout: 90000 });
    await wait(4000);
    // Wait for a warship to come for the player, THEN hire the escort (a
    // Leviathan hired first can be shot down while the player waits).
    let s;
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
        s = await page.evaluate(SAMPLE);
        const near = s.ships.filter(x => x.targetsPlayer
            && dist(x.position, s.player.position) < 900);
        if (near.length) {
            break;
        }
        await wait(500);
    }
    await page.evaluate(ids => window.novaSpawnEscorts(ids), [ESCORT]);
    s = await settle(page, 15000);
    const e0 = s.escorts[0];
    if (!e0) {
        await browser.close();
        return { ok: false, lines: ['[untargeted] the escort did not spawn or was lost before the order'], errors };
    }
    const slot = { x: e0.position.x - s.player.position.x, y: e0.position.y - s.player.position.y };
    if (s.player?.target !== undefined) {
        await page.keyboard.press('Escape');
    }
    console.log(`[untargeted] at the order: ships within 600 px of the player: ${s.ships
        .filter(x => x.uuid !== e0.uuid && dist(x.position, s.player.position) < 600)
        .map(x => `${x.ship}${x.targetsPlayer ? ' (on the player)' : ''} `
            + `${Math.round(dist(x.position, s.player.position))} px`).join(', ') || 'none'}`);
    await page.screenshot({ path: path.join(OUT, 'attack_runs_untargeted_0_before_f.png') });
    await page.keyboard.press('KeyF');
    const rows = await watch(page, 'untargeted', (st, e) => e?.engagedAt);
    await browser.close();
    const sum = summarize('untargeted', rows, slot);
    const ok = rows.some(r => r.e?.command === 'attack' && r.e.untargeted)
        && rows.some(r => r.e?.engaged) && sum.fromSlot > 150;
    return { ok, lines: sum.lines, errors };
}

fs.mkdirSync(OUT, { recursive: true });
let ok = true;
const allErrors = [];
for (const name of CASES) {
    const result = name === 'targeted' ? await targeted() : await untargeted();
    for (const line of result.lines) {
        console.log(line);
    }
    console.log(`[${name}] ${result.ok ? 'OK' : 'FAIL'}`);
    ok &&= result.ok;
    allErrors.push(...result.errors);
}
console.log(`errors: ${allErrors.length ? allErrors.join('\n  ') : 'none'}`);
ok &&= allErrors.length === 0;
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
