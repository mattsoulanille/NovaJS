/**
 * Headless-browser frame record of NPC hypergate ARRIVALS (reference "NPC
 * hypergate traffic, wave 60", "What an arrival looks like": the gate opens,
 * a grey silhouette fades in at its centre, the ship comes out, the gate
 * closes about 0.6 s after the last ship).
 *
 * A fresh pilot launches in a system with a working hypergate and gövt
 * Flags2 0x0040 traffic (default Koria, nova:483), flies over beside the
 * gate (the autopilot, cancelled GATE_PARK px out) and records, ON EVERY
 * DISPLAY FRAME (a requestAnimationFrame hook in the page), the gate's
 * animation frame and mode, any gate silhouette, and every NPC within
 * 120 px of the gate's centre. After the watch it prints, per arrival
 * (an NPC first seen within 60 px of the centre), the timeline around it:
 * when the gate started opening, when it was fully open, when the ship
 * appeared, when the gate started closing and was closed again. While a
 * gate is not closed it also takes screenshots ~every 150 ms (up to SHOTS).
 *
 *   PORT=<own server port> node scripts/npc_gate_arrival_frames.mjs
 *       [SYSTEM=nova:483] [SECONDS=150] [OUT=<dir>] [SHOTS=60]
 *       [GATE_PARK=260]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exit 0 when at least one arrival was recorded and the page logged no
 * errors; the verdict per arrival says whether the gate was ALREADY open
 * (it opened before the ship appeared) or snapped open with it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:483';
const SECONDS = Number(process.env.SECONDS ?? '150');
const OUT = process.env.OUT ?? os.tmpdir();
const SHOTS = Number(process.env.SHOTS ?? '60');
const GATE_PARK = Number(process.env.GATE_PARK ?? '260');
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-gate-frames-${process.pid}`),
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

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=nova:131`
    + `&system=${SYSTEM}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(4000);

// The per-frame recorder: one row per display frame.
const gateUuid = await page.evaluate(() => {
    const get = (entity, name) => {
        for (const [component, value] of entity.components) {
            if (component.name === name) {
                return value;
            }
        }
        return undefined;
    };
    let gate;
    for (const [uuid, entity] of window.displayWorld.entities) {
        const planet = get(entity, 'PlanetData');
        if (planet?.gate?.kind === 'hypergate'
            && planet.gate.destinations.length > 0) {
            gate = uuid;
        }
    }
    if (!gate) {
        return undefined;
    }
    window.__gateRows = [];
    const t0 = performance.now();
    const tick = () => {
        const world = window.displayWorld;
        const gateEntity = world?.entities.get(gate);
        if (gateEntity) {
            const animation = get(gateEntity, 'GateAnimation');
            const gp = get(gateEntity, 'MovementState')?.position;
            const near = [];
            for (const [uuid, entity] of world.entities) {
                const npc = get(entity, 'NpcComponent');
                const movement = get(entity, 'MovementState');
                if (npc && movement && gp) {
                    const d = Math.hypot(movement.position.x - gp.x,
                        movement.position.y - gp.y);
                    if (d < 120) {
                        near.push([uuid, Math.round(d), npc.mode]);
                    }
                }
            }
            let pending = 0;
            const spawner = world.entities.get('npc spawner');
            const arrivals = spawner && get(spawner, 'NpcSpawner')?.gateArrivals;
            if (arrivals) {
                pending = arrivals.filter(a => a.gate === gate).length;
            }
            const ghosts = window.__gateGhostAlpha?.();
            window.__gateRows.push([
                Math.round(performance.now() - t0), animation?.frame ?? -1,
                animation?.mode ?? '?', near, pending, ghosts ?? null]);
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return gate;
});
if (!gateUuid) {
    throw new Error(`no working hypergate in ${SYSTEM}`);
}
// The gate silhouettes' alphas (display/gate_silhouette_plugin.ts exposes
// them as window.novaGateSilhouettes), when present.
await page.evaluate(() => {
    window.__gateGhostAlpha = () => window.novaGateSilhouettes?.(window.displayWorld)
        ?.map(alpha => Number(alpha.toFixed(2))) ?? null;
});

await page.evaluate(uuid => window.novaAutopilot.navigateTo(uuid), gateUuid);
let flying = true;
let brakeUntil = 0;
let shots = 0;
let lastShot = 0;
const end = Date.now() + SECONDS * 1000;
const shotLog = [];
while (Date.now() < end) {
    await wait(100);
    const status = await page.evaluate((gate) => {
        const get = (entity, name) => {
            for (const [component, value] of entity.components) {
                if (component.name === name) {
                    return value;
                }
            }
            return undefined;
        };
        const world = window.displayWorld;
        let player;
        for (const [, entity] of world.entities) {
            if (get(entity, 'ControlledBy')?.peerId === window.communicator.uuid) {
                player = get(entity, 'MovementState')?.position;
            }
        }
        const gateEntity = world.entities.get(gate);
        const animation = get(gateEntity, 'GateAnimation');
        const gp = get(gateEntity, 'MovementState').position;
        return { d: player ? Math.hypot(player.x - gp.x, player.y - gp.y) : 1e9,
            frame: animation?.frame ?? 0, mode: animation?.mode,
            ghosts: window.__gateGhostAlpha?.() };
    }, gateUuid);
    if (flying && status.d < GATE_PARK) {
        flying = false;
        await page.evaluate(() => window.novaAutopilot.cancel());
        await page.keyboard.down('ArrowDown');
        brakeUntil = Date.now() + 3000;
    }
    if (brakeUntil && Date.now() > brakeUntil) {
        brakeUntil = 0;
        await page.keyboard.up('ArrowDown');
    }
    if (!flying && !brakeUntil && status.d > GATE_PARK + 200) {
        // Drifted off: fly back over.
        flying = true;
        await page.evaluate(uuid => window.novaAutopilot.navigateTo(uuid),
            gateUuid);
    }
    if (!flying && (status.mode !== 'closed' || status.ghosts?.length)
        && shots < SHOTS && Date.now() - lastShot > 150) {
        const t = await page.evaluate(() => window.__gateRows.at(-1)?.[0]);
        const file = path.join(OUT,
            `arrival_${String(shots).padStart(3, '0')}.png`);
        await page.screenshot({ path: file });
        shotLog.push({ file, t, frame: status.frame, mode: status.mode,
            ghosts: status.ghosts });
        shots++;
        lastShot = Date.now();
    }
}
const rows = await page.evaluate(() => window.__gateRows);
await browser.close();

fs.writeFileSync(path.join(OUT, 'frames.json'), JSON.stringify(rows));
fs.writeFileSync(path.join(OUT, 'shots.json'), JSON.stringify(shotLog, null, 1));

// Arrivals: an NPC first seen within 60 px of the gate's centre.
const firstSeen = new Map();
for (let i = 0; i < rows.length; i++) {
    for (const [uuid, d] of rows[i][3]) {
        if (!firstSeen.has(uuid)) {
            firstSeen.set(uuid, { i, d });
        }
    }
}
const arrivals = [...firstSeen].filter(([, { d, i }]) => d < 60 && i > 0)
    .map(([uuid, { i }]) => ({ uuid, i }));
const report = [];
for (const { uuid, i } of arrivals) {
    const t = rows[i][0];
    // Walk back to the frame the gate left 'closed'.
    let open = i;
    while (open > 0 && rows[open - 1][2] !== 'closed') {
        open--;
    }
    let full = open;
    while (full < rows.length && rows[full][2] !== 'flicker') {
        full++;
    }
    let close = i;
    while (close < rows.length && rows[close][2] !== 'closing') {
        close++;
    }
    let shut = close;
    while (shut < rows.length && rows[shut][2] !== 'closed') {
        shut++;
    }
    const at = k => k < rows.length ? rows[k][0] - t : null;
    const entry = {
        uuid, appearedAtFrame: rows[i][1], appearedMode: rows[i][2],
        gateOpeningStartMs: at(open), fullyOpenMs: at(full),
        closingStartMs: at(close), closedMs: at(shut),
        verdict: at(open) < -300 ? 'OPENED BEFORE THE SHIP' : 'SNAPPED OPEN WITH THE SHIP',
    };
    report.push(entry);
    console.log(JSON.stringify(entry));
}
console.log(JSON.stringify({ arrivals: arrivals.length, frames: rows.length,
    shots, errors }));
const ok = arrivals.length > 0 && errors.length === 0;
console.log(ok ? 'RECORDED' : 'NOTHING RECORDED / ERRORS');
process.exit(ok ? 0 : 1);
