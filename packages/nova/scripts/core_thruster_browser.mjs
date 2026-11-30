// An ARPIA hull's middle core thruster in a real browser (reference "Core
// thruster: shän 0x0002 beats 0x0004 (corethruster)", 2026-11-29). The
// Illyana / Sylvatha shäns (arpia:415 / arpia:416) set Flags 0x0046 and
// carry a 2-set engine glow: set 0 holds the core plume, set 1 only the
// outer thrusters. The original burns the outer thrusters in flight and
// the core only while the ship jumps.
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server: a
// fresh pilot in SYSTEM flying SHIP thrusts, turns, then pins one hop and
// jumps. A requestAnimationFrame sampler records, every drawn frame, the
// player's glow sprite set (frame / FramesPer), whether the glow is drawn
// (visible and alpha > 0) and the jump stage. It prints, per phase
// (flight / each jump stage), how many drawn frames showed the glow on
// set 0 and on set 1, and saves screenshots (thrusting, turning, jump
// stages) to OUT. Exit code 1 on a console error, or with EXPECT=core
// when a lit flight frame shows set 0 or no lit jump frame does.
//
//   PORT=<server port> node scripts/core_thruster_browser.mjs
//     [SHIP=arpia:416] [SYSTEM=nova:130] [OUT=<dir>] [EXPECT=core]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SHIP = process.env.SHIP ?? 'arpia:416';
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const EXPECT = process.env.EXPECT ?? '';
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-core-thruster-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Page side: one sample per drawn frame of the player's glow layer. */
function installSampler() {
    const rec = window.__ct = { frames: [], phase: 'start' };
    const player = () => {
        for (const entity of window.displayWorld?.entities.values() ?? []) {
            let isPlayer = false, graphic, jump, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ShipControl') isPlayer = true;
                else if (c.name === 'AnimationGraphic') graphic = v;
                else if (c.name === 'JumpSequence') jump = v;
                else if (c.name === 'MovementState') movement = v;
            }
            if (isPlayer) return { graphic, jump, movement };
        }
        return undefined;
    };
    const tick = () => {
        const p = player();
        const glow = p?.graphic?.sprites?.get('glowImage');
        const framesPer = glow?.frameRange?.length;
        rec.frames.push({
            t: performance.now(),
            phase: rec.phase,
            stage: p?.jump?.stage ?? null,
            glowFrame: glow?.frame,
            glowSet: glow && framesPer ? Math.floor(glow.frame / framesPer) : null,
            lit: !!glow && glow.pixiSprite.visible && glow.pixiSprite.alpha > 0.01
                && p.graphic.container.visible !== false,
            alpha: glow?.pixiSprite.alpha ?? 0,
            r: p?.movement ? Math.hypot(p.movement.position.x, p.movement.position.y) : null,
        });
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

const phase = (page, name) => page.evaluate(n => { window.__ct.phase = n; }, name);
/** The player's ship sits at the screen centre: crop around it. */
async function shot(page, name) {
    const vp = page.viewport();
    const size = 320;
    await page.screenshot({
        path: path.join(OUT, `${name}.png`),
        clip: { x: vp.width / 2 - 90 - size / 2, y: vp.height / 2 - size / 2, width: size, height: size },
    });
}

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-core-thruster-${process.pid}-${Date.now()}`),
});
const errors = [];
let frames = [];
try {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(installSampler);
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=${encodeURIComponent(SHIP)}`
        + `&system=${encodeURIComponent(SYSTEM)}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(id => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && s.system?.systemId === id;
    }, { timeout: 180000, polling: 50 }, SYSTEM);
    await sleep(2500);

    // Flight: thrust, turn while thrusting, coast.
    await phase(page, 'flight');
    await page.keyboard.down('ArrowUp');
    await sleep(900);
    await shot(page, 'flight_thrusting');
    await page.keyboard.down('ArrowLeft');
    await sleep(700);
    await shot(page, 'flight_turning');
    await page.keyboard.up('ArrowLeft');
    await page.keyboard.up('ArrowUp');
    await sleep(800);

    // Pin one hop on the star map, fly out of the no-jump zone, jump.
    const hop = await page.evaluate(async start =>
        (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
    await tap(page, 'KeyM', 80);
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 30000 });
    await sleep(800);
    await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true), hop);
    await sleep(300);
    await tap(page, 'Escape', 80);
    await sleep(800);
    await page.keyboard.down('ArrowUp');
    await page.waitForFunction(() => (window.__ct.frames.at(-1)?.r ?? 0) > 1300,
        { timeout: 40000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await sleep(300);
    await phase(page, 'jump');
    await tap(page, 'KeyJ', 200);
    // One shot per jump stage, on a frame with the glow well lit (it
    // flickers), until the jump is over.
    const shotStages = new Set();
    let sawJump = false;
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline) {
        const last = await page.evaluate(() => window.__ct.frames.at(-1));
        sawJump ||= !!last?.stage;
        if (last?.stage && last.lit && last.alpha > 0.7 && !shotStages.has(last.stage)) {
            shotStages.add(last.stage);
            await shot(page, `jump_${last.stage}`);
        }
        const s = await page.evaluate(() => window.novaClientState?.());
        if (sawJump && !last?.stage && s?.kind === 'inSpace'
            && s.system?.systemId !== SYSTEM) {
            break;
        }
        await sleep(30);
    }
    await sleep(1000);
    await phase(page, 'after');
    await page.keyboard.down('ArrowUp');
    await sleep(900);
    await shot(page, 'after_arrival_thrusting');
    await page.keyboard.up('ArrowUp');
    frames = await page.evaluate(() => window.__ct.frames);
    await page.close();
} finally {
    await browser.close();
}

// Per phase/stage: drawn frames with the glow lit, by set.
const table = {};
for (const f of frames) {
    if (!f.lit || f.glowSet === null) continue;
    const key = f.stage ? `${f.phase}:${f.stage}` : f.phase;
    table[key] ??= { set0: 0, set1: 0 };
    table[key][f.glowSet === 0 ? 'set0' : 'set1'] += 1;
}
console.log(JSON.stringify({ ship: SHIP, litGlowFramesBySet: table }));
console.log(JSON.stringify({ out: OUT, consoleErrors: errors.length, errors: errors.slice(0, 10) }));
let ok = errors.length === 0;
if (EXPECT === 'core') {
    const flightCore = Object.entries(table)
        .filter(([k]) => !k.includes(':')).reduce((n, [, v]) => n + v.set0, 0);
    const jumpCore = Object.entries(table)
        .filter(([k]) => k.includes(':')).reduce((n, [, v]) => n + v.set0, 0);
    ok = ok && flightCore === 0 && jumpCore > 0;
    console.log(JSON.stringify({ flightCoreFrames: flightCore, jumpCoreFrames: jumpCore, ok }));
}
process.exit(ok ? 0 : 1);
