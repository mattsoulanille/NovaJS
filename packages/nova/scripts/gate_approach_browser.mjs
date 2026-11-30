/**
 * Headless-browser check of a hypergate approach (reference "Hypergate
 * approach (gateapproach)"): a pilot holding ränk nova:147 in Alphara
 * (nova:131) is flown by the autopilot to about 450 px from HG-Alphara and
 * stopped; `l` selects the gate from there (the REQUEST line, snd 151, the
 * gate stays closed); the autopilot then flies on with no press until the
 * ship enters the 249 px clearance square, where it is cleared with no
 * press ("Cleared for hypergate entry, <ship>.", snd 151 again, the gate
 * opens and runs its working loop) and stopped beside the gate. The gate
 * then gives up (the clearance lapses, STELLAR_CLEARANCE_MS) and closes,
 * silently; a later `l` there clears the ship again (snd 151) and the gate
 * reopens.
 *
 * Every UiSoundEvent and status-line change is logged with its time, and
 * the gate's animation (mode / frame) sampled every drawn frame while it
 * stands open, to check the working loop's order (37, 39, 41, 38, 40).
 *
 *   PORT=<own server port> node scripts/gate_approach_browser.mjs [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every step behaved and the page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:131';
const SHIP = process.env.SHIP ?? 'nova:164';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-gate-approach-${process.pid}`),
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
let shotIndex = 0;
const shot = name => page.screenshot({ path: path.join(OUT,
    `gate_approach_${String(shotIndex++).padStart(2, '0')}_${name}.png`) });

const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

/** Installs the page-side recorder: UI sounds, status-line changes and the
 * gate's animation, each stamped with performance.now(). Re-arms itself on
 * a new display world. */
function installRecorder(gateUuid) {
    return page.evaluate(gate => {
        const rec = window.__gate = {
            t0: performance.now(), sounds: [], lines: [], anim: [],
            world: undefined, lastLine: '', lastAnim: '',
        };
        const statusLine = () => {
            let found;
            (function walk(c) {
                if (found) {
                    return;
                }
                if (c.name === 'StatusLine') {
                    found = c;
                    return;
                }
                for (const k of c.children ?? []) {
                    walk(k);
                }
            })(window.app.stage);
            return found && found.worldVisible && found.alpha > 0
                ? (found.children[0]?.text ?? '') : '';
        };
        const frame = () => {
            const world = window.displayWorld;
            const now = performance.now() - rec.t0;
            if (world && world !== rec.world) {
                rec.world = world;
                // The event's subject exists only once something emitted
                // it: take the event object from the system that plays it
                // and create the subject now, so the first sound counts.
                const player = (world.systems ?? [])
                    .find(s => s.name === 'UiSoundSystem');
                for (const event of player?.events ?? []) {
                    if (event.name === 'UiSoundEvent') {
                        const subject = world.events.get(event);
                        subject.subscribe(e => rec.sounds.push({
                            t: performance.now() - rec.t0,
                            id: (e.data ?? e).id,
                        }));
                    }
                }
            }
            const line = statusLine();
            if (line !== rec.lastLine) {
                rec.lastLine = line;
                rec.lines.push({ t: now, line });
            }
            const entity = world?.entities.get(gate);
            for (const [c, v] of entity?.components ?? []) {
                if (c.name === 'GateAnimation') {
                    const key = `${v.mode}:${v.frame}`;
                    if (key !== rec.lastAnim) {
                        rec.lastAnim = key;
                        rec.anim.push({ t: now, mode: v.mode, frame: v.frame });
                    }
                }
            }
            requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
    }, gateUuid);
}

/** The local player's ship position and the gate's, from the display world. */
const geometry = gateUuid => page.evaluate(gate => {
    const peerId = window.communicator?.uuid;
    let ship, gatePos;
    for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            ship = byName.MovementState;
        }
        if (uuid === gate) {
            gatePos = byName.MovementState?.position;
        }
    }
    if (!ship || !gatePos) {
        return undefined;
    }
    const dx = gatePos.x - ship.position.x, dy = gatePos.y - ship.position.y;
    return {
        distance: Math.hypot(dx, dy), square: Math.max(Math.abs(dx), Math.abs(dy)),
        speed: Math.hypot(ship.velocity.x, ship.velocity.y),
    };
}, gateUuid);

const recorded = () => page.evaluate(() => {
    const r = window.__gate;
    return { sounds: r.sounds, lines: r.lines, anim: r.anim,
        now: performance.now() - r.t0 };
});

/** Flies with the autopilot until `done(geometry)`, then cancels it and
 * holds Down (brake) until the ship is nearly still. */
async function flyUntil(gateUuid, done, label) {
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), gateUuid);
    const end = Date.now() + 180000;
    for (;;) {
        const g = await geometry(gateUuid);
        if (g && done(g)) {
            break;
        }
        if (Date.now() > end) {
            throw new Error(`${label}: never got there (${JSON.stringify(g)})`);
        }
        if (!await page.evaluate(() => window.novaAutopilot.active)) {
            await page.evaluate(u => window.novaAutopilot.navigateTo(u), gateUuid);
        }
        await wait(30);
    }
    await page.evaluate(() => window.novaAutopilot.cancel());
    await page.keyboard.down('ArrowDown');
    for (let i = 0; i < 100; i++) {
        const g = await geometry(gateUuid);
        if (g && g.speed < 3) {
            break;
        }
        await wait(50);
    }
    await page.keyboard.up('ArrowDown');
    return geometry(gateUuid);
}

// A pilot with ränk nova:147 (hypergate access), Raven, in Alphara.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&ship=${SHIP}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.ranks = [...new Set([...(save.data.ranks ?? []), 'nova:147'])];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));

const gate = await page.evaluate(() => {
    for (const [uuid, entity] of window.displayWorld.entities) {
        for (const [c, v] of entity.components) {
            if (c.name === 'PlanetData' && v.gate?.kind === 'hypergate') {
                return { uuid, id: v.id };
            }
        }
    }
    return undefined;
});
if (!gate) {
    throw new Error(`no hypergate in ${SYSTEM}`);
}
console.log(`gate ${gate.id} ${gate.uuid}`);
await installRecorder(gate.uuid);
await shot('start');

// 1. Out to about 450 px (inside the 500 px selection circle, outside the
//    249 px clearance square), stopped; `l` requests.
let g = await geometry(gate.uuid);
{
    // The pilot starts by the gate, and Alphara's port is about 250 px
    // from it: go out on the FAR side of the gate from every other
    // stellar, so `l` there picks the gate. Steer (by the keys, from the
    // ship's rotation: 0 = up, clockwise) at a point 800 px out that way
    // and thrust until the ship is 750 px from the gate.
    for (let i = 0; i < 400; i++) {
        const error = await page.evaluate(gateUuid => {
            const peerId = window.communicator?.uuid;
            let ship, gatePos;
            const others = [];
            for (const [uuid, entity] of window.displayWorld.entities) {
                const byName = {};
                for (const [c, v] of entity.components) {
                    byName[c.name] = v;
                }
                if (byName.ControlledBy?.peerId === peerId) {
                    ship = byName.MovementState;
                }
                if (uuid === gateUuid) {
                    gatePos = byName.MovementState.position;
                } else if (byName.PlanetData) {
                    others.push(byName.MovementState.position);
                }
            }
            let ax = 0, ay = 0;
            for (const p of others) {
                const d = Math.hypot(gatePos.x - p.x, gatePos.y - p.y) || 1;
                ax += (gatePos.x - p.x) / d;
                ay += (gatePos.y - p.y) / d;
            }
            const n = Math.hypot(ax, ay) || 1;
            const aim = { x: gatePos.x + 800 * ax / n, y: gatePos.y + 800 * ay / n };
            const away = Math.atan2(aim.x - ship.position.x,
                -(aim.y - ship.position.y));
            let d = (away - ship.rotation.angle) % (2 * Math.PI);
            if (d < -Math.PI) {
                d += 2 * Math.PI;
            } else if (d >= Math.PI) {
                d -= 2 * Math.PI;
            }
            return d;
        }, gate.uuid);
        if (Math.abs(error) < 0.15) {
            break;
        }
        const key = error > 0 ? 'ArrowRight' : 'ArrowLeft';
        await page.keyboard.down(key);
        await wait(Math.min(150, Math.abs(error) * 120));
        await page.keyboard.up(key);
        await wait(60);
    }
    await page.keyboard.down('ArrowUp');
    const end = Date.now() + 60000;
    while ((g = await geometry(gate.uuid)).distance < 750) {
        if (Date.now() > end) {
            throw new Error(`never got away from the gate: ${JSON.stringify(g)}`);
        }
        await wait(30);
    }
    await page.keyboard.up('ArrowUp');
    console.log(`out to ${g.distance.toFixed(0)} px`);
}
g = await flyUntil(gate.uuid, x => x.distance < 455, 'request');
console.log(`stopped ${g.distance.toFixed(0)} px out (square ${g.square.toFixed(0)})`);
await wait(9000); // let any earlier line go dark
let r = await recorded();
const beforeRequest = r.now;
await page.keyboard.press('KeyL');
await wait(1500);
r = await recorded();
const requestLines = r.lines.filter(l => l.t >= beforeRequest && l.line);
const requestSounds = r.sounds.filter(s => s.t >= beforeRequest);
check('request line', /^Hypergate is (energized|online)(, .*)?\. Begin initial approach\.$/
    .test(requestLines[0]?.line ?? ''), requestLines[0]?.line);
check('request sound is snd 151 alone', requestSounds.length === 1
    && requestSounds[0].id === 'nova:151', JSON.stringify(requestSounds));
check('gate stays closed on the request',
    !r.anim.some(a => a.t >= beforeRequest && a.mode !== 'closed'));
await shot('requested');

// 2. Fly on with NO press: the ship is cleared on entering the square.
const beforeApproach = (await recorded()).now;
g = await flyUntil(gate.uuid, x => x.square < 240, 'approach');
console.log(`stopped ${g.distance.toFixed(0)} px out (square ${g.square.toFixed(0)})`);
await wait(1500);
r = await recorded();
const clearLines = r.lines.filter(l => l.t >= beforeApproach && l.line);
const clearSounds = r.sounds.filter(s => s.t >= beforeApproach);
check('automatic clearance line', /^Cleared for hypergate entry, .*\.$/
    .test(clearLines[0]?.line ?? ''), clearLines[0]?.line);
check('clearance sound is snd 151 alone', clearSounds.length === 1
    && clearSounds[0].id === 'nova:151', JSON.stringify(clearSounds));
const clearedAt = clearSounds[0]?.t ?? clearLines[0]?.t;
check('gate opens on the clearance', r.anim.some(a => a.t >= beforeApproach
    && a.mode === 'flicker'));
await shot('cleared_open');

// 3. The working loop's order, while it stands open.
await wait(1000);
r = await recorded();
// MEASURED on the original at 60 fps (reference "Hypergate approach
// (gateapproach)"): frames 37, 38, 39, 40, 41 in order, one a 60 Hz tick.
// The headless page draws at a few frames a second, so each sample is
// checked against the time since the one before: the loop advanced
// round(dt / 16.67) frames (mod 5), give or take one.
const loop = r.anim.filter(a => a.mode === 'flicker' && a.t > clearedAt + 900)
    .slice(0, 30);
const offBy = loop.slice(1).map((a, i) => {
    const want = Math.round((a.t - loop[i].t) / (1000 / 60));
    const d = ((a.frame - loop[i].frame - want) % 5 + 5) % 5;
    return Math.min(d, 5 - d);
});
check('working loop runs 37-41 one frame a 60 Hz tick', loop.length > 5
    && loop.every(a => a.frame >= 37 && a.frame <= 41)
    && offBy.every(d => d <= 1),
    loop.map(a => `${a.frame}@${a.t.toFixed(0)}`).join(','));

// 4. Sit beside it: the gate gives up and closes, silently.
await wait(26000);
r = await recorded();
const closing = r.anim.find(a => a.t > clearedAt && a.mode === 'closing');
const lapseMs = closing ? closing.t - clearedAt : undefined;
check('gate closes about 24.4 s after the clearance', lapseMs !== undefined
    && lapseMs > 23500 && lapseMs < 25500, `${lapseMs?.toFixed(0)} ms`);
const linesAfter = r.lines.filter(l => l.t > clearedAt + 9000 && l.line);
const soundsAfter = r.sounds.filter(s => s.t > clearedAt + 500);
check('the give-up is silent', linesAfter.length === 0
    && soundsAfter.length === 0,
    JSON.stringify({ linesAfter, soundsAfter }));
check('gate closed', r.anim.at(-1)?.mode === 'closed', JSON.stringify(r.anim.at(-1)));
await shot('gave_up');

// 5. A later `l` there: a fresh clearance, snd 151, the gate reopens.
const beforeAgain = r.now;
await page.keyboard.press('KeyL');
await wait(1500);
r = await recorded();
const againLines = r.lines.filter(l => l.t >= beforeAgain && l.line);
const againSounds = r.sounds.filter(s => s.t >= beforeAgain);
check('later l clears again', /cleared for hypergate entry/i
    .test(againLines[0]?.line ?? ''), againLines[0]?.line);
check('later clearance sound is snd 151', againSounds.length === 1
    && againSounds[0].id === 'nova:151', JSON.stringify(againSounds));
check('gate reopens', r.anim.some(a => a.t >= beforeAgain && a.mode !== 'closed'));
await shot('cleared_again');

console.log(JSON.stringify({ sounds: r.sounds, lines: r.lines.filter(l => l.line) }));
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
process.exit(Object.values(results).every(Boolean) ? 0 : 1);
