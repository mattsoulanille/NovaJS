/**
 * Headless-browser check of where a FOLLOWING mission escort (mïsn
 * ShipSyst -6 with ShipBehav 1 / ShipGoal 3) comes into a system after a
 * hyperspace jump, a hypergate and a wormhole (reference "Mission escorts
 * through gates and wormholes, mescgate"; Matthew 2026-11-30: "That escort
 * should ... appear with me when traveling through wormholes or hypergates
 * ..., but instead, they fly in from the edge of the system each time").
 *
 * Matthew's report pilot (pilots_debug/Cade_Connelly_mission_granted_
 * escort_should_appear_through_hypergates_and_wormholes.plt: ARPIA's
 * mïsn 950, Jullin, ShipStart 0) is loaded through the pilot store
 * (PILOT=<.plt>, a novajs-pilot export) once per leg, moved to the leg's
 * stock start system (the escort follows the player anywhere) and given
 * ränk nova:147 (hypergate access):
 *
 *   jump      nova:131, its first hyperlink by the star map, flown out and
 *             `j` (the control: ShipStart 0 appears at a random place);
 *   gate      nova:131's hypergate by the autopilot, its first destination
 *             (Tab, Return on the gate map);
 *   wormhole  nova:130's wormhole (nova:465) by the autopilot.
 *
 * Before each transit the escort is given up to FORM_S seconds to reach
 * the player. After it, the player, the escort and the arrival stellar
 * (the gate / wormhole the player came out of) are sampled every 100 ms
 * for WATCH_S seconds; the first sample with the escort in the world, the
 * time after the player's first sample, and its distance from the player
 * and from the arrival stellar are printed, with screenshots.
 *
 * Exits 0 when, after the gate and the wormhole, the escort first appears
 * within EMERGE_PX of the arrival stellar's centre and within 3 s of the
 * player, and the page logged no errors.
 *
 *   PORT=<own server port> PILOT=<.plt> node scripts/mission_escort_gate_browser.mjs
 *       [MISSION=arpia:950] [LEGS=jump,gate,wormhole] [OUT=<dir>]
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
const MISSION = process.env.MISSION ?? 'arpia:950';
const LEGS = (process.env.LEGS ?? 'jump,gate,wormhole').split(',');
const FORM_S = Number(process.env.FORM_S ?? 45);
const WATCH_S = Number(process.env.WATCH_S ?? 8);
const EMERGE_PX = Number(process.env.EMERGE_PX ?? 120);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = `http://localhost:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

const pilot = JSON.parse(fs.readFileSync(PILOT, 'utf8'));
if (pilot.format !== 'novajs-pilot') {
    throw new Error(`${PILOT} is not a novajs-pilot export`);
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-profile-${process.pid}`),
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
async function tap(code, hold = 100) {
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    await wait(150);
}
const shot = name => page.screenshot({
    path: path.join(OUT, `mission_escort_gate_${name}.png`) });

async function boot(system) {
    const save = structuredClone(pilot.save);
    save.data.system = system;
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
    await writePilotSave(page, ORIGIN, save);
    await page.goto(`${ORIGIN}/?mute=1&enter=1`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid,
    { timeout: 180000, polling: 100 });
    await wait(2000);
}

/** In the page: the client's system, the player, the escort, every gate. */
const sample = mission => page.evaluate(m => {
    const state = window.novaClientState?.();
    const out = { kind: state?.kind, system: state?.system?.systemId,
        t: performance.now(), gates: [] };
    const me = window.communicator?.uuid;
    for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
        const c = {};
        for (const [component, value] of entity.components) {
            c[component.name] = value;
        }
        const at = c.MovementState?.position;
        if (c.ControlledBy?.peerId === me && at) {
            out.player = { uuid, x: at.x, y: at.y };
        } else if (c.MissionShipComponent?.mission === m && at) {
            out.escort = { uuid, x: at.x, y: at.y,
                speed: Math.hypot(c.MovementState.velocity.x,
                    c.MovementState.velocity.y) };
        } else if (c.PlanetData?.gate && at) {
            out.gates.push({ uuid, id: c.PlanetData.id,
                kind: c.PlanetData.gate.kind, x: at.x, y: at.y });
        }
    }
    return out;
}, mission);

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Waits (up to FORM_S) for the escort to be within 500 px of the player. */
async function formUp(label) {
    const end = Date.now() + FORM_S * 1000;
    let s;
    while (Date.now() < end) {
        s = await sample(MISSION);
        if (s.player && s.escort && dist(s.player, s.escort) < 500) {
            console.log(`${label}: escort formed up (${dist(s.player, s.escort).toFixed(0)} px)`);
            return true;
        }
        await wait(500);
    }
    console.log(`${label}: escort not within 500 px after ${FORM_S} s `
        + `(${s?.escort ? dist(s.player, s.escort).toFixed(0) + ' px' : 'not in the world'})`);
    return false;
}

/** After a transit out of `from`: samples the arrival and reports it. */
async function watchArrival(label, from) {
    await page.waitForFunction(f => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && s.system?.systemId
            && s.system.systemId !== f;
    }, { timeout: 120000, polling: 20 }, from);
    const samples = [];
    let firstPlayer, firstEscort, arrivalGate;
    const end = Date.now() + WATCH_S * 1000;
    while (Date.now() < end) {
        const s = await sample(MISSION);
        if (s.player) {
            if (!firstPlayer) {
                firstPlayer = s;
                // The stellar the player came out of: the gate nearest its
                // first position (a jump has none within 400 px).
                arrivalGate = s.gates
                    .map(g => ({ ...g, d: dist(g, s.player) }))
                    .sort((a, b) => a.d - b.d)[0];
                if (arrivalGate && arrivalGate.d > 400) {
                    arrivalGate = undefined;
                }
            }
            if (s.escort && !firstEscort) {
                firstEscort = s;
                await shot(`${label}_first`);
            }
            samples.push(s);
        }
        await wait(100);
    }
    await shot(`${label}_late`);
    const result = { label, system: firstPlayer?.system,
        arrival: arrivalGate ? `${arrivalGate.kind} ${arrivalGate.id}` : 'none' };
    if (firstEscort) {
        result.escortAfterS = +((firstEscort.t - firstPlayer.t) / 1000).toFixed(2);
        result.escortFromPlayer = +dist(firstEscort.escort, firstEscort.player).toFixed(0);
        if (arrivalGate) {
            result.escortFromGate = +dist(firstEscort.escort, arrivalGate).toFixed(0);
            result.playerFromGate = +dist(firstEscort.player, arrivalGate).toFixed(0);
        }
        result.escortFromCentre = +Math.hypot(firstEscort.escort.x,
            firstEscort.escort.y).toFixed(0);
        const last = samples.at(-1);
        result.lastFromPlayer = last.escort
            ? +dist(last.escort, last.player).toFixed(0) : null;
    } else {
        result.escort = 'never appeared';
    }
    console.log(JSON.stringify(result));
    return result;
}

async function legJump() {
    const start = 'nova:131';
    await boot(start);
    await formUp('jump');
    const hop = await page.evaluate(async s =>
        (await window.simulationGameData.data.System.get(s)).links[0], start);
    await tap('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(800);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await wait(300);
    await tap('Escape');
    await wait(800);
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let player = false, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ControlledBy'
                    && v.peerId === window.communicator.uuid) player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x, movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 90000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await wait(300);
    await tap('KeyJ', 200);
    return watchArrival('jump', start);
}

async function legThrough(label, start, kind, uuid) {
    await boot(start);
    await formUp(label);
    const target = uuid ?? (await sample(MISSION)).gates
        .find(g => g.kind === kind)?.uuid;
    if (!target) {
        throw new Error(`no ${kind} in ${start}`);
    }
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), target);
    if (kind === 'hypergate') {
        await page.waitForFunction(() => window.novaClientState().kind === 'gateMap'
            && !!window.novaGateMap?.graph, { timeout: 180000, polling: 100 });
        await wait(1000);
        await tap('Tab');
        await wait(300);
        await tap('Enter');
    }
    return watchArrival(label, start);
}

const results = [];
for (const leg of LEGS) {
    try {
        if (leg === 'jump') {
            results.push(await legJump());
        } else if (leg === 'gate') {
            results.push(await legThrough('gate', 'nova:131', 'hypergate'));
        } else if (leg === 'wormhole') {
            results.push(await legThrough('wormhole', 'nova:130', 'wormhole',
                'planet nova:465'));
        }
    } catch (e) {
        console.log(`${leg}: FAILED ${e}`);
        await shot(`${leg}_error`).catch(() => { });
        results.push({ label: leg, error: String(e) });
    }
}

let failures = 0;
for (const r of results) {
    if (r.label === 'jump') {
        continue; // The control: ShipStart 0 keeps its random place.
    }
    const ok = r.escortFromGate !== undefined && r.escortFromGate <= EMERGE_PX
        && r.escortAfterS <= 3;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.label}: escort came out of the `
        + `${r.arrival} (${r.escortFromGate ?? '-'} px from its centre, `
        + `${r.escortAfterS ?? '-'} s after the player)`);
    failures += ok ? 0 : 1;
}
console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();
process.exit(failures || errors.length ? 1 : 0);
