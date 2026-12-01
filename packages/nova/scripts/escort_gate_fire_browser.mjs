/**
 * Headless-browser check that nothing comes out of a hypergate shooting
 * (ship/weapons_state.ts leaveCombat). Matthew (2026-11-30): "Escorts that
 * were firing when I land on a hypergate continue firing for like 1 frame
 * when I exit the hypergate in the new system. I think they shouldn't."
 *
 * A fresh pilot (SHIP, the Raven by default) with hypergate access (ränk
 * nova:147) enters SYSTEM (nova:131, which has a hypergate) and hires
 * ESCORTS (window.novaSpawnEscorts). A VICTIM is spawned, targeted and
 * `f` orders the escorts onto it; once they are seen shooting, the
 * autopilot flies the player onto the gate with Space HELD (his own
 * trigger down as he docks), Space is let go while the gate map is open,
 * and the map's first destination is taken (Tab, Return).
 *
 * Every drawn frame the page records each new projectile or beam in the
 * display world and the ship it came from (its Source). Printed: the
 * escorts' and the player's shots in the WATCH_S seconds after the player
 * reappears in the destination, and how long after his first frame there
 * each came. Screenshots go to OUT.
 *
 * Exits 0 when the escorts were shooting as the player docked, came
 * through with him, and neither they nor the player fired a shot in the
 * destination's first WATCH_S seconds (nothing there is engaged: the
 * escorts arrive in formation with their guns cold, and no key is held),
 * and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/escort_gate_fire_browser.mjs
 *       [SYSTEM=nova:131] [SHIP=nova:164] [ESCORTS=nova:133,nova:133]
 *       [VICTIM=nova:143] [WATCH_S=3] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:131';
const SHIP = process.env.SHIP ?? 'nova:164';
const ESCORTS = (process.env.ESCORTS ?? 'nova:133,nova:133').split(',');
const VICTIM = process.env.VICTIM ?? 'nova:143';
const WATCH_S = Number(process.env.WATCH_S ?? 3);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = `http://localhost:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-gatefire-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const shot = name => page.screenshot({
    path: path.join(OUT, `escort_gate_fire_${name}.png`) });

async function boot(url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid
        && window.novaSpawnEscorts, { timeout: 180000, polling: 100 });
    await wait(3000);
}

await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&ship=${SHIP}&enter=1`);
await editPilotSave(page, BASE, save => {
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
    // A record the fight cannot sink: attacking the victim's govt must
    // not get the gate's docking request denied.
    save.data.legalRecords = [
        ...(save.data.legalRecords ?? []).filter(([s]) => s !== SYSTEM),
        [SYSTEM, 1000000]];
});
await boot(`${BASE}/?mute=1&enter=1`);

// Every drawn frame: each new shot (a projectile or a beam) and its
// source, with the client's state and system, and where the player and
// his escorts are (escorts: EscortCommand holders owned by the player).
await page.evaluate(() => {
    const log = window.gatefire = { shots: [], frames: [] };
    const seen = new Set();
    const byName = entity => {
        const c = {};
        for (const [component, value] of entity.components) {
            c[component.name] = value;
        }
        return c;
    };
    const frame = () => {
        const state = window.novaClientState?.();
        const me = window.communicator?.uuid;
        const world = window.displayWorld;
        const t = performance.now();
        let player;
        const escorts = [];
        const shots = [];
        for (const [uuid, entity] of world?.entities ?? []) {
            const c = byName(entity);
            if (c.ControlledBy?.peerId === me && c.MovementState) {
                player = uuid;
            } else if (c.PlayerEscort && c.MovementState) {
                escorts.push({ uuid,
                    firing: [...(c.WeaponsStateComponent ?? new Map()).values()]
                        .some(w => w.firing) });
            }
            if ((c.Projectile || c.BeamState) && !seen.has(uuid)) {
                seen.add(uuid);
                shots.push({ uuid, source: c.Source });
            }
        }
        log.frames.push({ t, kind: state?.kind,
            system: state?.system?.systemId, player,
            escorts: escorts.map(e => e.uuid),
            escortsFiring: escorts.filter(e => e.firing).length });
        if (log.frames.length > 4000) {
            log.frames.shift();
        }
        for (const s of shots) {
            log.shots.push({ ...s, t, system: state?.system?.systemId,
                fromPlayer: s.source === player,
                fromEscort: escorts.some(e => e.uuid === s.source) });
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
});

await page.evaluate(ids => window.novaSpawnEscorts(ids), ESCORTS);
await wait(4000);

// The victim: spawned, then targeted (Tab cycles) and ordered attacked.
const before = await page.evaluate(() => [...window.displayWorld.entities.keys()]);
await page.evaluate(id => {
    const event = [...window.displayWorld.events.keys()]
        .find(e => e.name === 'AddEnemyEvent');
    window.displayWorld.emit(event, { shipId: id });
}, VICTIM);
const victim = await page.waitForFunction((known, id) => {
    for (const [uuid, entity] of window.displayWorld.entities) {
        if (known.includes(uuid)) {
            continue;
        }
        for (const [component, value] of entity.components) {
            if (component.name === 'Ship' && value.id === id) {
                return uuid;
            }
        }
    }
    return false;
}, { timeout: 30000, polling: 100 }, before, VICTIM).then(h => h.jsonValue());
const playerTarget = () => page.evaluate(() => {
    const me = window.communicator.uuid;
    for (const entity of window.displayWorld.entities.values()) {
        let mine = false, target;
        for (const [component, value] of entity.components) {
            if (component.name === 'ControlledBy' && value.peerId === me) {
                mine = true;
            } else if (component.name === 'TargetComponent') {
                target = value.target;
            }
        }
        if (mine) {
            return target ?? null;
        }
    }
    return null;
});
for (let i = 0; i < 40 && await playerTarget() !== victim; i++) {
    await page.keyboard.press('Tab');
    await wait(250);
}
const targeted = await playerTarget() === victim;
await page.keyboard.press('KeyF');
console.log(`victim ${VICTIM} ${victim}, targeted: ${targeted}`);

// The escorts are shooting at it.
const fightStart = Date.now();
let escortShotsBefore = 0;
while (Date.now() - fightStart < 60000) {
    escortShotsBefore = await page.evaluate(() =>
        window.gatefire.shots.filter(s => s.fromEscort).length);
    if (escortShotsBefore >= 3) {
        break;
    }
    await wait(250);
}
await shot('fighting');
console.log(`escort shots before the gate: ${escortShotsBefore}`);

// Onto the gate, trigger held; let go while the map is open; first
// destination.
const origin = await page.evaluate(() => window.novaClientState().system.systemId);
const gate = await page.evaluate(() => {
    for (const [uuid, entity] of window.displayWorld.entities) {
        for (const [component, value] of entity.components) {
            if (component.name === 'PlanetData'
                && value.gate?.kind === 'hypergate') {
                return uuid;
            }
        }
    }
    return undefined;
});
if (!gate) {
    throw new Error(`no hypergate in ${SYSTEM}`);
}
await page.keyboard.down('Space');
await page.evaluate(u => window.novaAutopilot.navigateTo(u), gate);
try {
    await page.waitForFunction(() => window.novaClientState().kind === 'gateMap'
        && !!window.novaGateMap?.graph, { timeout: 120000, polling: 50 });
} catch (e) {
    await shot('no_gate_map');
    console.log(JSON.stringify(await page.evaluate(() => ({
        state: window.novaClientState().kind,
        autopilot: { active: window.novaAutopilot.active,
            destination: window.novaAutopilot.destination },
    }))));
    throw e;
}
const atDock = await page.evaluate(() => {
    const frames = window.gatefire.frames;
    // The last frame the escorts were still in the origin world.
    const last = [...frames].reverse().find(f => f.escorts.length > 0);
    // And what was being shot in the second before the gate took them.
    const recent = window.gatefire.shots.filter(s => last
        && s.t <= last.t && s.t > last.t - 1000);
    return { ...last, escortShots: recent.filter(s => s.fromEscort).length,
        playerShots: recent.filter(s => s.fromPlayer).length };
});
await shot('gate_map');
await wait(800);
await page.keyboard.up('Space');
await wait(400);
await page.keyboard.press('Tab');
await wait(300);
await page.keyboard.press('Enter');
await page.waitForFunction(o => {
    const s = window.novaClientState?.();
    return s?.kind === 'inSpace' && s.system?.systemId
        && s.system.systemId !== o;
}, { timeout: 120000, polling: 20 }, origin);
// The first frame with the player in the destination, then WATCH_S.
const arrived = await page.waitForFunction(o => {
    const f = window.gatefire.frames.find(f => f.system && f.system !== o
        && f.player);
    return f ? f.t : false;
}, { timeout: 60000, polling: 20 }, origin).then(h => h.jsonValue());
await wait(300);
await shot('arrival');
await wait(WATCH_S * 1000);
const result = await page.evaluate((o, t0, watch) => {
    const frames = window.gatefire.frames.filter(f => f.system !== o
        && f.t >= t0);
    const firstEscortFrame = frames.find(f => f.escorts.length > 0);
    const shots = window.gatefire.shots.filter(s => s.system !== o
        && s.t >= t0 && s.t <= t0 + watch * 1000);
    const escortUuids = new Set(frames.flatMap(f => f.escorts));
    const fromEscort = shots.filter(s => escortUuids.has(s.source));
    const fromPlayer = shots.filter(s => s.fromPlayer);
    return {
        destination: frames[0]?.system,
        escortsArrived: escortUuids.size,
        escortsAfterMs: firstEscortFrame
            ? Math.round(firstEscortFrame.t - t0) : null,
        escortShots: fromEscort.map(s => Math.round(s.t - t0)),
        playerShots: fromPlayer.map(s => Math.round(s.t - t0)),
        otherShots: shots.length - fromEscort.length - fromPlayer.length,
    };
}, origin, arrived, WATCH_S);
await shot('late');
console.log(JSON.stringify({ escortsAtDock: atDock?.escorts?.length,
    escortsFiringAtDock: atDock?.escortsFiring,
    escortShotsLastSecond: atDock?.escortShots,
    playerShotsLastSecond: atDock?.playerShots, ...result }));
console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
await browser.close();

const ok = escortShotsBefore > 0 && result.escortsArrived > 0
    && result.escortShots.length === 0 && result.playerShots.length === 0
    && errors.length === 0;
console.log(ok ? 'ok   nothing came out of the gate shooting'
    : 'FAIL see above');
process.exit(ok ? 0 : 1);
