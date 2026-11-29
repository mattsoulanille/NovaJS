/**
 * Murk across a system transit, in a real browser (BUG_MURK_HYPERGATE,
 * Matthew 2026-11-29: "Murk seems to disappear when landing on a
 * hypergate."). Drives headless Chrome (muted, swiftshader) against YOUR
 * OWN server through one transit out of a murky stock system and records,
 * every drawn frame (requestAnimationFrame), the client state, whether
 * the player's ship is in the display world, the system's effective murk
 * and haze alpha, and FAR: how many space objects beyond the murk's
 * vanishing range (FULL_MURK_VANISH_DISTANCE * 100 / murk, measured from
 * the camera's focus) are drawn at more than half alpha. With murk applied
 * FAR is 0; a frame with FAR > 0 is a frame on which the murk is gone.
 *
 * Modes (MODE=gate|wormhole|jump):
 *   gate     a pilot holding ränk nova:147 (hypergate access) in Alphara
 *            (nova:131, murk 20) flies onto HG-Alphara, waits on the gate
 *            map, picks a neighbour and transits;
 *   wormhole a pilot in S7evyn (nova:472, murk 17) flies into its wormhole,
 *            500 px off the port (Kipa's is 9,800 px out; Obatta, murk
 *            50, has a station that kills the pilot first);
 *   jump     a pilot in Alphara hyperjumps to its first link.
 * Screenshots of each phase go to OUT, and a per-phase summary (runs of
 * frames with the same state) to stdout. Exit code 1 when any frame has
 * FAR > 0 while the screen is not covered by the jump white / hyperspace,
 * or on a console error.
 *
 * Before the fix (2026-11-29) the gate mode failed on every gate-map frame
 * (up to 28 objects past the murk at full alpha); wormhole and jump showed
 * no such frame (a wormhole tears its world down at once; a jump's
 * departing world is under the hyperspace layer).
 *
 *   PORT=<server port> MODE=gate OUT=<dir> [VIEWPORT=1920x1080]
 *       node scripts/murk_transit_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const MODE = process.env.MODE ?? 'gate';
const OUT = process.env.OUT
    ?? path.join(os.tmpdir(), `nova-murk-transit-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SYSTEM = process.env.SYSTEM
    ?? (MODE === 'wormhole' ? 'nova:472' : 'nova:131');
const SHIP = process.env.SHIP ?? 'nova:131';
const [WIDTH, HEIGHT] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Page side: one sample per drawn frame. */
function installSampler() {
    const rec = window.__murk = { frames: [] };
    const byName = map => {
        const out = {};
        for (const [key, value] of map) {
            out[key.name] = value;
        }
        return out;
    };
    const tick = () => {
        try {
            const world = window.displayWorld;
            const state = window.novaClientState?.();
            const stage = window.app?.stage;
            const overlay = stage?.getChildByName?.('JumpFadeOverlay');
            const hyperspace = stage?.getChildByName?.('JumpStarfield');
            const sample = {
                t: performance.now(),
                kind: state?.kind,
                system: state?.system?.systemId,
                white: overlay ? (overlay.visible ? overlay.alpha : 0) : 0,
                hyperspace: !!hyperspace,
                // How many display worlds the app stage draws (0 between
                // a torn-down world and the next).
                roots: stage?.children?.filter(c => c.name === 'DisplayRoot'
                    && c.visible).length,
            };
            if (world) {
                const resources = byName(world.resources);
                const murk = resources.Murk;
                const focus = resources.CameraFocus;
                const haze = resources.MurkHaze;
                const m = murk ? Math.max(0, Math.min(100,
                    murk.systemMurk - murk.murkReduction)) : 0;
                sample.murk = m;
                sample.haze = haze ? Number(haze.alpha.toFixed(3)) : undefined;
                let player = false;
                let far = 0;
                let farMax = 0;
                const vanish = m > 0 ? 120 * 100 / m : Infinity;
                for (const entity of world.entities.values()) {
                    const c = byName(entity.components);
                    // The local player's ship (PlayerShipSelector is not
                    // synced into the display world; ControlledBy is).
                    if (c.ControlledBy?.peerId === window.communicator?.uuid) {
                        player = true;
                        continue;
                    }
                    const graphic = c.AnimationGraphic;
                    const movement = c.MovementState;
                    if (!graphic || !movement || !focus) {
                        continue;
                    }
                    const container = graphic.container;
                    if (!container?.parent || !container.visible) {
                        continue;
                    }
                    const d = Math.hypot(movement.position.x - focus.x,
                        movement.position.y - focus.y);
                    // Past the range at more than half alpha: with the
                    // murk gone an object is drawn at its cloak alpha (1).
                    // (A fast projectile just past the edge reads a few
                    // per cent here: it moved between MurkFadeSystem's
                    // step and this sample.)
                    if (d > vanish * 1.02 && container.alpha > 0.5) {
                        far++;
                        farMax = Math.max(farMax, container.alpha);
                        (sample.farWho ??= []).push(`${entity.name ?? '?'}`
                            + ` d=${Math.round(d)} a=${container.alpha.toFixed(2)}`
                            + ` cloak=${graphic.cloakAlpha}`);
                    }
                }
                sample.player = player;
                sample.far = far;
                sample.farMax = Number(farMax.toFixed(3));
            }
            rec.frames.push(sample);
        } catch (e) {
            rec.error = String(e);
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        `--window-size=${WIDTH},${HEIGHT}`],
    defaultViewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 },
    userDataDir: path.join(OUT, `chrome-profile-${process.pid}`),
});
const errors = [];
const page = await browser.newPage();
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
await page.evaluateOnNewDocument(installSampler);

async function boot(url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld, { timeout: 180000, polling: 100 });
    await sleep(3000);
}

let shotIndex = 0;
async function shot(name) {
    const file = path.join(OUT,
        `${MODE}_${String(shotIndex++).padStart(2, '0')}_${name}.png`);
    await page.screenshot({ path: file });
    const last = await page.evaluate(() => window.__murk.frames.at(-1));
    console.log(`shot ${path.basename(file)} ${JSON.stringify(last)}`);
    return file;
}

/** The uuid of the first stellar in the display world matching `test`. */
function findStellar(kind) {
    return page.evaluate(kind => {
        for (const [uuid, entity] of window.displayWorld.entities) {
            for (const [c, v] of entity.components) {
                if (c.name === 'PlanetData' && v.gate?.kind === kind) {
                    return { uuid, id: v.id };
                }
            }
        }
        return undefined;
    }, kind);
}

/**
 * Clicks the stellar `uuid` where it is drawn, as a player does, if it is
 * on screen; returns whether it clicked. window.novaAutopilot alone never
 * SELECTS the stellar, so its land taps act on whatever the land key
 * picks (Spacedock III rather than HG-Alphara, or nothing at all by a
 * wormhole); a click's tap targeting selects it and autopilots in
 * (client/game_session.ts navigateToPlanet).
 */
async function clickStellar(uuid) {
    const at = await page.evaluate(u => {
        const entity = window.displayWorld?.entities.get(u);
        for (const [c, v] of entity?.components ?? []) {
            if (c.name === 'AnimationGraphic') {
                const b = v.container.getBounds();
                const scale = window.app.view.clientWidth / window.app.screen.width;
                const x = (b.x + b.width / 2) * scale;
                const y = (b.y + b.height / 2) * scale;
                // Clear of the status bar on the right.
                return x > 0 && y > 0 && x < window.innerWidth - 220
                    && y < window.innerHeight ? { x, y } : undefined;
            }
        }
        return undefined;
    }, uuid);
    if (!at) {
        return false;
    }
    await page.mouse.click(at.x, at.y);
    return true;
}

async function tap(code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

const url = `http://localhost:${PORT}/?mute=1&enter=1`;
await boot(`${url}&reset=1&ship=${SHIP}&system=${SYSTEM}`);
let from = 0;
let to;

if (MODE === 'gate') {
    // The stock network is locked (stellar_clearance.ts): hand the pilot
    // ränk nova:147 "Have Access to Hypergate System" and reload.
    const edited = await page.evaluate(() => {
        window.novaSaveNow();
        const save = JSON.parse(localStorage.getItem('novajs:save'));
        save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
        return JSON.stringify(save);
    });
    await page.evaluateOnNewDocument(
        s => localStorage.setItem('novajs:save', s), edited);
    await boot(url);
    await shot('launch');
    const gate = await findStellar('hypergate');
    if (!gate) {
        throw new Error(`no hypergate in ${SYSTEM}`);
    }
    console.log(`gate ${gate.id}`);
    from = await page.evaluate(() => performance.now());
    // Approach (clicking the gate once it is on screen: clickStellar),
    // with a shot every few seconds, until the gate map is up.
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), gate.uuid);
    const end = Date.now() + 180000;
    let clicked = false;
    let lastApproach = Date.now();
    while (!await page.evaluate(() => window.novaClientState().kind === 'gateMap'
        && !!window.novaGateMap?.graph)) {
        if (Date.now() > end) {
            throw new Error('never docked at the gate');
        }
        if (!clicked) {
            clicked = await clickStellar(gate.uuid);
        }
        if (Date.now() - lastApproach > 2500 && await page.evaluate(
            () => window.novaClientState().kind) === 'inSpace') {
            lastApproach = Date.now();
            await shot('approach');
        }
        await sleep(100);
    }
    await sleep(300);
    await shot('gatemap');
    await sleep(2500);
    await shot('gatemap_later');
    to = await page.evaluate(() => {
        const map = window.novaGateMap;
        const options = [...map.selectableSpobs.keys()];
        // Prefer a murky neighbour, so the arrival shows the new murk.
        const murky = ['nova:137', 'nova:159', 'nova:170', 'nova:366', 'nova:133'];
        const pick = options.find(id => murky.includes(id)) ?? options[0];
        map.pickSystem(pick);
        return pick;
    });
    console.log(`picked ${to}`);
    await sleep(500);
    await shot('picked');
    await page.evaluate(() => window.novaGateMap.done());
} else if (MODE === 'wormhole') {
    const hole = await findStellar('wormhole');
    if (!hole) {
        throw new Error(`no wormhole in ${SYSTEM}`);
    }
    console.log(`wormhole ${hole.id}`);
    await shot('launch');
    from = await page.evaluate(() => performance.now());
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), hole.uuid);
    // Fly in (re-engaging the autopilot if anything cancels it), with a
    // shot every few seconds, then as fast as possible once it is close.
    const end = Date.now() + 240000;
    let lastApproach = 0;
    let clicked = false;
    while (Date.now() < end) {
        const s = await page.evaluate((u, start) => {
            const f = window.__murk.frames.at(-1);
            if (f?.system === start && !window.novaAutopilot.active) {
                window.novaAutopilot.navigateTo(u);
            }
            let d = Infinity;
            const get = (e, n) => {
                for (const [c, v] of e?.components ?? []) {
                    if (c.name === n) return v;
                }
            };
            const hole = get(window.displayWorld?.entities.get(u), 'MovementState');
            for (const e of window.displayWorld?.entities.values() ?? []) {
                const m = get(e, 'MovementState');
                if (hole && m && get(e, 'ControlledBy')?.peerId === window.communicator?.uuid) {
                    d = Math.hypot(m.position.x - hole.position.x,
                        m.position.y - hole.position.y);
                }
            }
            return { system: f?.system, player: f?.player, d };
        }, hole.uuid, SYSTEM);
        if (s.system && s.system !== SYSTEM && s.player) {
            break;
        }
        if (s.d < 400 && !clicked) {
            clicked = await clickStellar(hole.uuid);
        }
        if (s.d < 400 || s.system !== SYSTEM) {
            await shot('transit');
        } else if (Date.now() - lastApproach > 3000) {
            lastApproach = Date.now();
            console.log(`approach: ${Math.round(s.d)} px from the wormhole`);
            await shot('approach');
        } else {
            await sleep(100);
        }
    }
} else if (MODE === 'jump') {
    to = await page.evaluate(async start =>
        (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
    await tap('KeyM', 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await sleep(800);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), to);
    await sleep(300);
    await tap('Escape', 80);
    await sleep(800);
    await shot('launch');
    from = await page.evaluate(() => performance.now());
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let player = false;
            let movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ControlledBy'
                    && v.peerId === window.communicator?.uuid) player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x, movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 60000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await sleep(300);
    await shot('departing');
    await tap('KeyJ', 200);
    for (let i = 0; i < 6; i++) {
        await sleep(400);
        await shot('jumping');
    }
} else {
    throw new Error(`unknown MODE ${MODE}`);
}

// Arrival.
await page.waitForFunction(start => {
    const f = window.__murk.frames.at(-1);
    return f?.kind === 'inSpace' && f.system !== start && f.player
        && f.white === 0 && !f.hyperspace;
}, { timeout: 180000, polling: 'raf' }, SYSTEM);
await shot('arrived');
await sleep(1500);
await shot('arrived_later');

const { frames, error } = await page.evaluate(() => window.__murk);
await browser.close();

const after = frames.filter(f => f.t >= from);
const covered = f => f.white >= 0.999 || f.hyperspace;
// Group the frames into runs of the same (kind, system, player, covered).
const runs = [];
for (const f of after) {
    const key = `${f.kind} ${f.system} player=${f.player} covered=${covered(f)}`
        + ` murk=${f.murk} roots=${f.roots}`;
    const run = runs.at(-1);
    if (run?.key === key) {
        run.frames++;
        run.farFrames += f.far > 0 ? 1 : 0;
        run.farMax = Math.max(run.farMax, f.far);
        run.ms = Math.round(f.t - run.t0);
    } else {
        runs.push({ key, t0: f.t, ms: 0, frames: 1,
            farFrames: f.far > 0 ? 1 : 0, farMax: f.far ?? 0,
            haze: f.haze });
    }
}
for (const run of runs) {
    console.log(`  ${run.key}: ${run.frames} frames over ${run.ms} ms, `
        + `haze ${run.haze}, frames with far objects drawn ${run.farFrames}`
        + ` (most ${run.farMax})`);
}
const bad = after.filter(f => f.far > 0 && !covered(f));
for (const f of bad.slice(0, 8)) {
    console.log(`  unmurked at ${Math.round(f.t)} ms (${f.kind}): `
        + f.farWho.slice(0, 4).join('; '));
}
console.log(JSON.stringify({
    mode: MODE, system: SYSTEM, to, out: OUT, samplerError: error,
    framesSampled: after.length, unmurkedFrames: bad.length,
    unmurkedKinds: [...new Set(bad.map(f => `${f.kind}/${f.system}/player=${f.player}`))],
    consoleErrors: errors.length, errors: errors.slice(0, 10),
}));
process.exit(bad.length === 0 && errors.length === 0 && !error ? 0 : 1);
