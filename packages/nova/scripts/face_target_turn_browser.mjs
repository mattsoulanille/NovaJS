/**
 * Holding 'a' (pointTo: face the target) on a target that is nearly still
 * relative to the ship, in a real browser: does the drawn ship vibrate?
 * Matthew 2026-12-12: "Holding 'a' while moving really slowly relative to
 * your target can sometimes make the frame predictor vibrate between turn
 * frames of the ship" (only 'a' held, no turn keys).
 *
 * Drives headless Chrome (muted, swiftshader) against YOUR OWN server.
 * Flies SHIP in SYSTEM, selects stellar 1 as the target, and for each
 * case holds 'a' for a few seconds, recording every display frame:
 *  - the simulation's heading (the last snapshot's MovementState, as
 *    LocalTurnPredictor saw it) and whether a snapshot landed that frame;
 *  - the display heading (the display world's MovementState after the
 *    predictor) and what the predictor did (keys or not);
 *  - the heading the hull is DRAWN at (its texture's heading, a sheet
 *    frame or an in-between, plus the sprite's own rotation), and the
 *    heading the in-betweens alone would draw (the nearest 2.5 degree
 *    position, unrotated: the drawing before the residual rotation).
 * Cases: still (the ship at rest), drift (a short burst of thrust first,
 * so the bearing moves slowly), each with the key-turn predictor on and
 * off (novaSim.keyTurnPrediction).
 *
 *   PORT=<own server port> OUT=<dir> [SHIP=nova:128] [SYSTEM=nova:128]
 *     node scripts/face_target_turn_browser.mjs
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
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-face-target-${process.pid}`);
const SHIP = process.env.SHIP ?? 'nova:128';
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const HOLD_MS = Number(process.env.HOLD_MS ?? 4000);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-face-target-${process.pid}`),
});
const errors = [];

async function openPage() {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    await page.goto(`http://localhost:${PORT}/?mute=1&enter=1&reset=1&ship=${SHIP}&system=${SYSTEM}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid, { timeout: 180000, polling: 100 });
    await wait(2000);
    return page;
}

/** In-page: the local player's display entity and its AnimationGraphic. */
const PLAYER = `(() => {
    for (const [uuid, entity] of window.displayWorld.entities) {
        let controlled, graphic, movement, planetTarget;
        for (const [c, v] of entity.components) {
            if (c.name === 'ControlledBy') controlled = v;
            if (c.name === 'AnimationGraphic') graphic = v;
            if (c.name === 'MovementState') movement = v;
            if (c.name === 'PlanetTargetComponent') planetTarget = v;
        }
        if (controlled?.peerId === window.communicator.uuid && graphic) {
            return { uuid, entity, graphic, movement, planetTarget };
        }
    }
})()`;

/** Starts the per-frame recorder (and the predictor tap) in the page. */
async function startRecording(page) {
    await page.evaluate(src => {
        const TWO_PI = 2 * Math.PI;
        let limit;
        for (const [r, v] of window.displayWorld.resources) {
            if (r.name === 'MovementTimeLimit') limit = v;
        }
        const tap = window.__tap = { calls: 0 };
        const predictor = limit?.predictor ?? window.__predictor;
        window.__predictor = predictor;
        if (predictor && !predictor.__tapped) {
            predictor.__tapped = true;
            const before = predictor.before.bind(predictor);
            const after = predictor.after.bind(predictor);
            predictor.before = (state, synced) => {
                before(state, synced);
                tap.turningUsed = state.turning;
            };
            predictor.after = (state, physics, frameTime, synced) => {
                tap.integrated = state.rotation.angle;
                after(state, physics, frameTime, synced);
                const t = window.__tap;
                t.calls++;
                t.synced = synced;
                t.sim = predictor.sim?.rotation;
                t.simTurning = predictor.sim?.turning;
                t.steered = predictor.sim?.steered;
                t.keys = predictor.predictingFromKeys;
                t.shown = state.rotation.angle;
                t.turnTo = typeof state.turnTo === 'string' ? 'uuid'
                    : state.turnTo ? 'angle' : null;
            };
        }
        const samples = window.__samples = [];
        window.__stop = false;
        const tick = now => {
            const p = eval(src);
            if (p) {
                const sprite = p.graphic.sprites.get('baseImage');
                const ps = sprite.pixiSprite;
                const range = sprite.frameRange;
                const framesPer = range.length;
                let texAngle = NaN;
                const i = sprite.frameTextures.indexOf(ps.texture);
                if (i >= 0) {
                    texAngle = (i - range.start) * TWO_PI / framesPer;
                } else {
                    const group = sprite.smoothLink?.group();
                    for (const [gap, byLayer] of group?.textures ?? []) {
                        const subs = byLayer.get('baseImage')?.get(range.start) ?? [];
                        const k = subs.indexOf(ps.texture);
                        if (k >= 0) {
                            texAngle = (gap + (k + 1) / group.steps) * TWO_PI / framesPer;
                        }
                    }
                }
                const steps = sprite.smoothLink?.group()?.steps ?? 1;
                const t = window.__tap;
                samples.push({
                    now, calls: t.calls, synced: t.synced, sim: t.sim,
                    simTurning: t.simTurning, steered: t.steered, keys: t.keys,
                    turnTo: t.turnTo, integrated: t.integrated, turningUsed: t.turningUsed,
                    display: p.graphic.rotation, drawn: texAngle + ps.rotation,
                    spriteRotation: ps.rotation, framesPer, steps,
                    x: p.movement?.position.x, y: p.movement?.position.y,
                });
            }
            if (!window.__stop) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }, PLAYER);
}

const DEG = 180 / Math.PI;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/** Sign reversals of a per-frame series' steps (moves under `eps` skipped). */
function reversals(values, eps = 1e-5) {
    let last = 0;
    let n = 0;
    let biggest = 0;
    for (let i = 1; i < values.length; i++) {
        const d = wrap(values[i] - values[i - 1]);
        if (!Number.isFinite(d) || Math.abs(d) < eps) {
            continue;
        }
        const s = Math.sign(d);
        if (last !== 0 && s !== last) {
            n++;
            biggest = Math.max(biggest, Math.abs(d));
        }
        last = s;
    }
    return { reversals: n, biggestReversingStepDeg: +(biggest * DEG).toFixed(3) };
}

function summarize(name, samples) {
    const held = samples.filter(s => s.turnTo === 'uuid');
    const s = held.length ? held : samples;
    const quantized = s.map(x => {
        const total = x.framesPer * x.steps;
        return Math.round(x.display / (2 * Math.PI) * total) * 2 * Math.PI / total;
    });
    const steps = (values) => values.slice(1).map((v, i) => Math.abs(wrap(v - values[i])) * DEG);
    const max = a => +Math.max(0, ...a.filter(Number.isFinite)).toFixed(3);
    const simChanges = [];
    for (let i = 1; i < s.length; i++) {
        if (s[i].sim !== s[i - 1].sim) simChanges.push(s[i].sim);
    }
    const out = {
        name, frames: s.length,
        syncedFrames: s.filter(x => x.synced).length,
        predictorFromKeysFrames: s.filter(x => x.keys).length,
        steeredFrames: s.filter(x => x.steered).length,
        simTurningValues: [...new Set(s.map(x => x.simTurning))],
        turningUsedValues: [...new Set(s.map(x => x.turningUsed))],
        sim: { changes: simChanges.length, ...reversals(simChanges),
            spanDeg: +((Math.max(...simChanges.map(wrap)) - Math.min(...simChanges.map(wrap))) * DEG || 0).toFixed(3) },
        display: { maxStepDeg: max(steps(s.map(x => x.display))), ...reversals(s.map(x => x.display)) },
        displayVsSimDegMax: max(s.map(x => Math.abs(wrap(x.display - x.sim)) * DEG)),
        drawnNow: { maxStepDeg: max(steps(s.map(x => x.drawn))), ...reversals(s.map(x => x.drawn)),
            vsDisplayDegMax: max(s.map(x => Math.abs(wrap(x.drawn - x.display)) * DEG)) },
        inbetweensUnrotated: { maxStepDeg: max(steps(quantized)), ...reversals(quantized),
            positionFlips: steps(quantized).filter(d => d > 1).length },
    };
    console.log(JSON.stringify(out));
    return out;
}

async function runCase(page, name, { drift, prediction }) {
    await page.evaluate(on => { window.novaSim.keyTurnPrediction = on; }, prediction);
    // Stop first: reverse turns an inertial hull retrograde; thrust to brake.
    if (drift) {
        await page.keyboard.down('ArrowUp');
        await wait(Number(process.env.DRIFT_MS ?? 120));
        await page.keyboard.up('ArrowUp');
        await wait(300);
    }
    await page.keyboard.press('Digit1');
    await wait(300);
    await page.keyboard.down('KeyA');
    // Settle onto the bearing first, then record.
    await wait(1500);
    await startRecording(page);
    await wait(HOLD_MS);
    const at = await page.evaluate(src => {
        const g = eval(src).graphic.container.getGlobalPosition();
        return { x: g.x, y: g.y };
    }, PLAYER);
    await page.screenshot({
        path: path.join(OUT, `${name}.png`),
        clip: { x: at.x - 50, y: at.y - 50, width: 100, height: 100, scale: 4 },
    });
    const samples = await page.evaluate(() => {
        window.__stop = true;
        return window.__samples;
    });
    await page.keyboard.up('KeyA');
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(samples));
    return summarize(name, samples);
}

const results = [];
for (const prediction of [true, false]) {
    for (const drift of [false, true]) {
        const page = await openPage();
        const target = await page.evaluate(src => {
            const p = eval(src);
            return p?.planetTarget;
        }, PLAYER);
        results.push(await runCase(page,
            `${drift ? 'drift' : 'still'}_${prediction ? 'predictor' : 'nopredictor'}`,
            { drift, prediction }));
        if (!target && !results.at(-1).frames) {
            console.log('no planet target?');
        }
        await page.close();
    }
}
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(results, null, 1));
await browser.close();
if (errors.length) {
    console.log('CONSOLE ERRORS:\n' + errors.join('\n'));
    process.exit(1);
}
console.log('no console errors');
