// The hyperspace jump's sounds in a real browser, at 1x and at 2x
// (reference "The hyperspace jump sound (jumpsnd)", 2026-12-03: the
// original plays snd 128 "Warp up" resampled to fill the jump clock, 1.30x
// over 4.67 s for a normal hull, starting as the clock starts (after the
// brake from cruise) and ending exactly where snd 130 "Warp out" starts, at
// the departure's white flash; 130 plays at its own rate). AT 2X
// (reference "The jump sound at 2x (jumpsnd2x)", 2026-12-21) the original
// plays snd 129 "Warp up.x2" instead, whole, at the same rate, ending on
// the flash, on a jump sequence 0.69 of the 1x one in real time; NovaJS's
// 2x jump clock is JUMP_CLOCK_X2_SCALE longer in simulation time (2 x
// 129's length over 128's), and the simulation names 129 for its warp-up.
//
// Drives headless Chrome (audio output muted with --mute-audio; the Web
// Audio graph still runs) against YOUR OWN server: a fresh pilot in SYSTEM
// pins one hop on the star map, flies out of the no-jump zone and, still
// cruising, presses j. Per run it records:
//  - every play()/stop() of snd 128 and 130 (the options asked for, the
//    simulation clock and the player's jump state at that moment);
//  - the white frame, when the per-frame sampler catches it (it is one
//    frame, the destination's first, after the load);
//  - the mixed output itself: a ScriptProcessor on @pixi/sound's
//    compressor captures what would be heard, written as OUT/<run>.f32
//    (mono, 22050 Hz, starting at the capture's first block: the log's
//    audioT times are on the same clock).
// It checks: one warp-up play, fitted, from its start: 128 at 1x (speed =
// 128's length / 4.667 s), 129 at 2x (speed = 129's length over half the
// 2x warp-up, 6.464 s / 2, which is the same 1x rate; 129 already loaded
// by the jump fade plugin's warm-up; never 128), when the simulation clock
// is the hull's warp-up before the departure (departAt), so after the
// brake, not at the press; the hull's clock (x JUMP_CLOCK_X2_SCALE at 2x);
// and one 130 play, with no options, at the departure (the simulation
// clock at departAt), the 2x take over or stopped there too. Screenshots
// (the warp-up, just after the departure, the arrival) go to OUT. Exit
// code 1 on a failed check or a console error.
//
// PER HULL (reference "Per-hull jump sequence length (jumpspeed)"): SHIPS
// lists `<shïp id>@<jump rate>` pairs (default: the starting ship, rate
// 1); each is flown at every room speed (`?ship=`), and the checks use
// that hull's warp-up, WARP_UP_MS / rate, and its clock, JUMP_CLOCK_MS /
// rate (each x JUMP_CLOCK_X2_SCALE at 2x), timed from the stop (the first tick past 'stopping') to departAt;
// the burn must top out at the common jump speed (JUMP_BASE_SPEED).
//
//   PORT=<server port> node scripts/jump_sound_browser.mjs
//     [SYSTEM=nova:130] [OUT=<dir>] [SPEEDS=1,2]
//     [SHIPS=nova:129@1,nova:205@0.7,nova:200@1.3,nova:186@1.6]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-jump-sound-${process.pid}`);
const SPEEDS = (process.env.SPEEDS ?? '1,2').split(',').map(Number);
const SHIPS = (process.env.SHIPS ?? '@1').split(',').map(entry => {
    const [ship, rate] = entry.split('@');
    return { ship: ship || undefined, rate: Number(rate ?? 1) };
});
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** WARP_UP_MS, JUMP_CLOCK_MS, JUMP_BASE_SPEED (nova_plugin/travel/
 * jump_plugin.ts; jumpTimings rounds each to whole ms). */
const WARP_UP_MS = 4667;
const JUMP_CLOCK_MS = 4800;
const JUMP_BASE_SPEED = 1500;
/** JUMP_CLOCK_X2_SCALE (jump_plugin.ts THE 2X CLOCK). */
const JUMP_CLOCK_X2_SCALE = 2 * 4.209 / 6.078;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => { if (process.env.DEBUG) console.error(...a); };
fs.mkdirSync(OUT, { recursive: true });

/** Page side: the sampler and the sound hooks (installed on load). */
function installRecorder() {
    const rec = window.__js = { frames: [], calls: [], pcm: [], capturing: false };
    const resource = (world, name) => {
        for (const [r, v] of world?.resources ?? []) {
            if (r.name === name) return v;
        }
        return undefined;
    };
    const player = () => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let selected = false, jump, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ShipControl') selected = true;
                else if (c.name === 'JumpSequence') jump = v;
                else if (c.name === 'MovementState') movement = v;
            }
            if (selected) return { jump, movement };
        }
        return undefined;
    };
    rec.snapshot = () => {
        const p = player();
        return {
            t: performance.now(),
            audioT: rec.ac?.currentTime,
            simT: resource(window.displayWorld, 'SimulationTime')?.time,
            stage: p?.jump?.stage, departAt: p?.jump?.departAt,
            speed: p?.movement ? Math.hypot(p.movement.velocity.x, p.movement.velocity.y) : undefined,
        };
    };
    const tick = () => {
        const overlay = window.app?.stage?.getChildByName?.('JumpFadeOverlay');
        rec.frames.push({
            ...rec.snapshot(),
            kind: window.novaClientState?.()?.state?.kind ?? window.novaClientState?.()?.kind,
            alpha: overlay ? (overlay.visible ? overlay.alpha : 0) : 0,
        });
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    /** Hooks snd `id`'s Sound (shared by every display world) and taps the
     * mixer once. */
    rec.hook = async (id) => {
        const sound = await window.displayAssetData.data.Sound.get(id);
        if (sound.__hooked) return sound.duration;
        sound.__hooked = true;
        for (const method of ['play', 'stop']) {
            const original = sound[method].bind(sound);
            sound[method] = (...args) => {
                rec.calls.push({ id, method, args: JSON.parse(JSON.stringify(args[0] ?? null)), ...rec.snapshot() });
                return original(...args);
            };
        }
        const ctx = sound.context;
        if (!rec.ac && ctx?.audioContext) {
            const ac = rec.ac = ctx.audioContext;
            const node = ac.createScriptProcessor(4096, 2, 1);
            node.onaudioprocess = (e) => {
                if (!rec.capturing) return;
                const l = e.inputBuffer.getChannelData(0), r = e.inputBuffer.getChannelData(1);
                const mono = new Float32Array(l.length);
                for (let i = 0; i < l.length; i++) mono[i] = (l[i] + r[i]) / 2;
                rec.pcm.push({ at: e.playbackTime, rate: ac.sampleRate, data: Array.from(mono) });
            };
            ctx.compressor.connect(node);
            node.connect(ac.destination);
            rec.state = ac.state;
        }
        return sound.duration;
    };
}

async function waitInSpace(page, timeout = 180000) {
    await page.waitForFunction(() => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace';
    }, { timeout, polling: 20 });
}

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

/** The capture as 22050 Hz mono f32, on the AudioContext clock from t0. */
function writePcm(chunks, file) {
    if (chunks.length === 0) return { t0: null, seconds: 0 };
    const rate = chunks[0].rate;
    const t0 = chunks[0].at;
    const total = Math.round((chunks.at(-1).at - t0) * rate) + chunks.at(-1).data.length;
    const raw = new Float32Array(total);
    for (const c of chunks) raw.set(c.data, Math.round((c.at - t0) * rate));
    const outRate = 22050, n = Math.floor(total * outRate / rate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const p = i * rate / outRate, j = Math.floor(p), f = p - j;
        out[i] = (raw[j] ?? 0) * (1 - f) + (raw[j + 1] ?? 0) * f;
    }
    fs.writeFileSync(file, Buffer.from(out.buffer));
    return { t0, seconds: n / outRate, rate };
}

async function run(browser, speed, errors, { ship, rate }) {
    const name = `jump_${ship ? ship.replace(':', '') + '_' : ''}${speed}x`;
    const scale = speed > 1 ? JUMP_CLOCK_X2_SCALE : 1;
    const warpUpMs = Math.round(WARP_UP_MS * scale / rate);
    const clockMs = Math.round(JUMP_CLOCK_MS * scale / rate);
    const oneXWarpUpMs = Math.round(WARP_UP_MS / rate);
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(installRecorder);
    await page.goto(`http://localhost:${PORT}/?reset=1&system=${encodeURIComponent(SYSTEM)}`
        + (ship ? `&ship=${encodeURIComponent(ship)}` : ''),
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await waitInSpace(page);
    if (speed === 2) {
        // As entry_control_lag.mjs: report Caps Lock the way the game reads
        // it (the 2x speed vote), on every later key event.
        await page.evaluate(() => {
            for (const Event of [KeyboardEvent, MouseEvent]) {
                const original = Event.prototype.getModifierState;
                Event.prototype.getModifierState = function (key) {
                    return key === 'CapsLock' || original.call(this, key);
                };
            }
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft' }));
        });
        await page.waitForFunction(() => window.novaSim?.pacing?.speed === 2, { timeout: 10000 });
    }
    await sleep(2500);
    const takeWarm = await page.evaluate(() =>
        !!window.displayAssetData.data.Sound.getCached('nova:129')?.isLoaded);
    const durations = {
        take: await page.evaluate(() => window.__js.hook('nova:129')),
        up: await page.evaluate(() => window.__js.hook('nova:128')),
        out: await page.evaluate(() => window.__js.hook('nova:130')),
    };
    const hop = await page.evaluate(async start =>
        (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
    log(name, "map"); await tap(page, "KeyM", 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(800);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await sleep(300);
    await tap(page, 'Escape', 80);
    await sleep(800);
    log(name, "fly out"); await page.keyboard.down("ArrowUp");
    await page.waitForFunction(() => (window.__js.snapshot().speed ?? 0) > 0
        && (() => {
            for (const entity of window.displayWorld?.entities.values() ?? []) {
                let selected = false, movement;
                for (const [c, v] of entity.components) {
                    if (c.name === 'ShipControl') selected = true;
                    else if (c.name === 'MovementState') movement = v;
                }
                if (selected && movement) return Math.hypot(movement.position.x, movement.position.y) > 1400;
            }
            return false;
        })(), { timeout: 30000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await page.evaluate(() => { window.__js.capturing = true; window.__js.calls.length = 0; });
    await sleep(300);
    log(name, "press j"); const pressed = await page.evaluate(() => window.__js.snapshot());
    await tap(page, 'KeyJ', 150);
    // A shot in the middle of the warp-up, the white, the arrival.
    await page.waitForFunction(() => window.__js.calls.some(c => (c.id === 'nova:128' || c.id === 'nova:129') && c.method === 'play'),
        { timeout: 20000, polling: 20 }).catch(async () => {
        const diag = await page.evaluate(() => ({
            snap: window.__js.snapshot(), calls: window.__js.calls.length,
            paused: window.displayAssetData.data.Sound.getCached('nova:128')?.context?.paused,
            state: window.__js.ac?.state,
            frames: window.__js.frames.filter((f, i, a) => i % 30 === 0).slice(-25)
                .map(f => [f.stage, Math.round(f.speed ?? -1), f.simT, f.departAt]),
        }));
        throw new Error(`no warp-up play: ${JSON.stringify(diag)}`);
    });
    await sleep(1500 / speed);
    await page.screenshot({ path: path.join(OUT, `${name}_warpup.png`) });
    // The departure: the warp-up's stop and the warp-out's play together.
    await page.waitForFunction(() => window.__js.calls.some(c => c.id === 'nova:130' && c.method === 'play'),
        { timeout: 30000, polling: 20 });
    await sleep(150);
    await page.screenshot({ path: path.join(OUT, `${name}_departed.png`) });
    // The destination (its first frame is the one white frame: noted when
    // the sampler caught it; jump_flash_browser.mjs times the white).
    await page.waitForFunction(origin => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && s.system?.systemId !== origin;
    }, { timeout: 120000, polling: 50 }, SYSTEM);
    await sleep(1000);
    await page.screenshot({ path: path.join(OUT, `${name}_arrived.png`) });
    await sleep(2000);
    const rec = await page.evaluate(() => ({
        calls: window.__js.calls, frames: window.__js.frames, pcm: window.__js.pcm, state: window.__js.ac?.state,
    }));
    await page.close();

    const pcm = writePcm(rec.pcm, path.join(OUT, `${name}.f32`));
    const upId = speed > 1 ? 'nova:129' : 'nova:128';
    const ups = rec.calls.filter(c => c.id === upId && c.method === 'play');
    const otherUps = rec.calls.filter(c => (c.id === 'nova:128' || c.id === 'nova:129')
        && c.id !== upId && c.method === 'play');
    const outs = rec.calls.filter(c => c.id === 'nova:130' && c.method === 'play');
    const white = rec.frames.find(f => f.t > pressed.t && f.alpha > 0);
    const up = ups[0], out = outs[0];
    // Whole over the warp-up's real time (fittedPlayback), which at 2x
    // comes out at the 1x warp-up's rate.
    const expectSpeed = (speed > 1 ? durations.take : durations.up) * 1000
        * speed / warpUpMs;
    const oneXRate = durations.up * 1000 / oneXWarpUpMs;
    const expectStart = 0;
    // The clock: from the first frame past the brake to departAt (the
    // display's mirrored clock: a frame late at most), and the burn's top
    // speed.
    const afterPress = rec.frames.filter(f => f.t > pressed.t);
    const clockStart = afterPress.find(f => f.stage && f.stage !== 'stopping');
    const clockSeen = clockStart && up?.departAt !== undefined
        ? up.departAt - clockStart.simT : undefined;
    const burnTop = Math.max(0, ...afterPress
        .filter(f => f.stage === 'accelerating').map(f => f.speed ?? 0));
    const checks = {
        oneWarpUp: ups.length === 1 && otherUps.length === 0,
        takeWarm: speed === 1 || takeWarm,
        fitted: !!up && Math.abs(up.args?.speed - expectSpeed) < 0.01,
        // The hull's 1x rate, at either speed (jumpsnd2x: 129 at 1.302x on
        // a normal hull, 2.08x on a fast one).
        oneXRate: !!up && Math.abs(up.args?.speed - oneXRate) < 0.01,
        start: !!up && Math.abs((up.args?.start ?? 0) - expectStart) < 1e-3,
        // The 2x take ends at the departure: stopped there, or already
        // over (its fitted end a frame or so before the warp-out).
        takeEndsAtDeparture: speed === 1 || (!!up && !!out && (rec.calls.some(c =>
            c.id === 'nova:129' && c.method === 'stop' && Math.abs(c.t - out.t) < 50)
            || Math.abs(up.audioT + (durations.take - (up.args?.start ?? 0)) / up.args?.speed
                - out.audioT) < 0.05)),
        // The clock's last 4.667 s: the display sees it a frame or two late.
        onTheClock: !!up && up.departAt !== undefined
            && up.departAt - up.simT <= warpUpMs + 1
            && up.departAt - up.simT > warpUpMs - 100,
        // The hull's clock (the frame sampler sees the stop up to a frame
        // or two late, at 2x two ticks a frame).
        hullClock: clockSeen !== undefined && clockSeen <= clockMs + 1
            && clockSeen > clockMs - 60 * speed,
        commonTopSpeed: burnTop > JUMP_BASE_SPEED * 0.9
            && burnTop <= JUMP_BASE_SPEED + 1,
        afterTheBrake: !!up && up.t - pressed.t > 500 / speed,
        oneWarpOut: outs.length === 1 && out.args === null,
        // The departure tick (the display's mirrored clock lags it a tick
        // or two), as the ship leaves the display world: the white frame
        // comes later, when the destination has loaded.
        warpOutAtDeparture: !!out && out.departAt !== undefined
            && Math.abs(out.simT - out.departAt) < 50 * speed + 50,
    };
    const ok = Object.values(checks).every(Boolean);
    return {
        name, ok, checks, roomSpeed: speed, ship, rate, warpUpMs, clockMs,
        clockSeen, clockRealMs: clockMs / speed, oneXRate, burnTop: Math.round(burnTop), durations, hop,
        audioContext: rec.state,
        press: { cruise: Math.round(pressed.speed) },
        warpUp: up && {
            id: upId, msAfterPress: Math.round(up.t - pressed.t), args: up.args, expectStart,
            simMsBeforeDeparture: up.departAt - up.simT, stage: up.stage, shipSpeed: Math.round(up.speed),
            audioT: up.audioT - (pcm.t0 ?? 0),
        },
        warpOut: out && { msAfterPress: Math.round(out.t - pressed.t), simMsAfterDepartAt: out.simT - out.departAt,
            msBeforeWhiteFrame: white ? Math.round(white.t - out.t) : null,
            audioT: out.audioT - (pcm.t0 ?? 0) },
        whiteMsAfterPress: white ? Math.round(white.t - pressed.t) : null,
        stops: rec.calls.filter(c => c.method === 'stop').map(c => ({ id: c.id, msAfterPress: Math.round(c.t - pressed.t) })),
        pcm: { file: path.join(OUT, `${name}.f32`), seconds: pcm.seconds },
    };
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-jump-sound-${process.pid}-${Date.now()}`),
});
const errors = [];
const results = [];
try {
    for (const hull of SHIPS) {
        for (const speed of SPEEDS) {
            try {
                results.push(await run(browser, speed, errors, hull));
            } catch (e) {
                results.push({ name: `jump_${hull.ship ?? ''}_${speed}x`, ok: false,
                    error: String(e).slice(0, 300) });
            }
        }
    }
} finally {
    await browser.close();
}
for (const r of results) console.log(JSON.stringify(r));
console.log(JSON.stringify({ out: OUT, consoleErrors: errors.length, errors: errors.slice(0, 10) }));
process.exit(results.every(r => r.ok) && errors.length === 0 ? 0 : 1);
