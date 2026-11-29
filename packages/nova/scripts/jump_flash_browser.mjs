// The jump white-out in a real browser (reference "The hyperspace white
// flash, 2026-11-28": the original draws ONE white frame over the space
// view, a hard cut both ways, for a hyperspace jump and a hypergate
// transit, and none for a wormhole; the status bar is never whitened).
//
// Drives headless Chrome (muted, swiftshader) against YOUR OWN server: a
// fresh pilot in SYSTEM pins one hop on the star map, flies out of the
// no-jump zone and presses j. (No hypergate run: every stock gate refuses
// a fresh pilot, MinStatus 32767 without the network's rank.)
// A requestAnimationFrame sampler records the overlay every drawn frame
// (alpha, visible, the hole it leaves for the status bar) and the client
// state. Per transit it prints: drawn frames white from the departure to
// the destination's first frame (the load), the frames with a PARTIAL
// alpha after the destination appears (must be 0: a hard cut), and
// whether the white ever covered the bar. Screenshots (the white, the
// first clear frame) go to OUT. Exit code 1 on a partial frame, a
// whitened bar, a transit with no white, or a console error.
//
//   PORT=<server port> node scripts/jump_flash_browser.mjs
//     [SYSTEM=nova:130] [OUT=<dir>]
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
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-jump-flash-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** Page side: one sample per drawn frame. */
function installSampler() {
    const rec = window.__jf = { frames: [] };
    const tick = () => {
        const overlay = window.app?.stage?.getChildByName?.('JumpFadeOverlay');
        const state = window.novaClientState?.();
        rec.frames.push({
            t: performance.now(),
            kind: state?.kind,
            system: state?.system?.systemId,
            alpha: overlay ? (overlay.visible ? overlay.alpha : 0) : 0,
            hole: overlay?.hole ? { ...overlay.hole } : undefined,
            screenW: window.app?.screen?.width,
        });
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

async function waitInSpace(page, systemId, timeout = 180000) {
    await page.waitForFunction(id => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && (!id || s.system?.systemId === id);
    }, { timeout, polling: 20 }, systemId);
}

async function tap(page, code, ms = 100) {
    await page.keyboard.down(code);
    await sleep(ms);
    await page.keyboard.up(code);
}

/** Screenshots: one while the white is up, one on the first clear frame. */
async function shoot(page, name) {
    let white = false;
    for (let i = 0; i < 2000 && !white; i++) {
        white = await page.evaluate(() => (window.__jf.frames.at(-1)?.alpha ?? 0) > 0);
        if (!white) await sleep(5);
    }
    if (white) await page.screenshot({ path: path.join(OUT, `${name}_white.png`) });
    await page.waitForFunction(() => {
        const f = window.__jf.frames.at(-1);
        return f?.kind === 'inSpace' && f.alpha === 0;
    }, { timeout: 120000, polling: 'raf' });
    await page.screenshot({ path: path.join(OUT, `${name}_arrived.png`) });
}

function summarize(name, frames, from) {
    const after = frames.filter(f => f.t >= from);
    const first = after.findIndex(f => f.alpha > 0);
    if (first < 0) {
        return { name, ok: false, error: 'the white never came up' };
    }
    const clear = after.findIndex((f, i) => i > first && f.alpha === 0);
    const whiteFrames = after.slice(first, clear < 0 ? undefined : clear);
    const partial = whiteFrames.filter(f => f.alpha < 1).length;
    const bar = whiteFrames.filter(f => f.hole && f.hole.x + f.hole.width
        >= f.screenW - 0.5 && f.hole.width >= 150);
    const withoutHole = whiteFrames.length - bar.length;
    const ms = clear < 0 ? null : Math.round(after[clear].t - after[first].t);
    return {
        name, ok: partial === 0 && withoutHole === 0 && clear >= 0,
        whiteDrawnFrames: whiteFrames.length, whiteMs: ms,
        partialAlphaFrames: partial,
        framesWithoutBarHole: withoutHole,
        clearedOn: clear < 0 ? null : `${after[clear].kind}:${after[clear].system}`,
        hole: whiteFrames[0]?.hole, screenW: whiteFrames[0]?.screenW,
    };
}

async function newPage(browser, system, errors) {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(installSampler);
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${encodeURIComponent(system)}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await waitInSpace(page);
    await sleep(2500);
    return page;
}

async function jump(browser, errors) {
    const page = await newPage(browser, SYSTEM, errors);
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
    await page.waitForFunction(() => {
        const world = window.displayWorld;
        for (const entity of world?.entities.values() ?? []) {
            let player = false, movement;
            for (const [c, v] of entity.components) {
                if (c.name === 'ShipControl') player = true;
                else if (c.name === 'MovementState') movement = v;
            }
            if (player && movement) {
                return Math.hypot(movement.position.x, movement.position.y) > 1300;
            }
        }
        return false;
    }, { timeout: 30000, polling: 20 });
    await page.keyboard.up('ArrowUp');
    await sleep(300);
    const from = await page.evaluate(() => performance.now());
    await tap(page, 'KeyJ', 200);
    await shoot(page, 'jump');
    await sleep(1500);
    const frames = await page.evaluate(() => window.__jf.frames);
    await page.close();
    return summarize(`jump ${SYSTEM} -> ${hop}`, frames, from);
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
    userDataDir: path.join(os.tmpdir(), `nova-jump-flash-${process.pid}-${Date.now()}`),
});
const errors = [];
const results = [];
const attempt = async (name, run) => {
    try {
        results.push(await run(browser, errors));
    } catch (e) {
        results.push({ name, ok: false, error: String(e).slice(0, 300) });
    }
};
try {
    await attempt('jump', jump);
} finally {
    await browser.close();
}
for (const r of results) console.log(JSON.stringify(r));
console.log(JSON.stringify({ out: OUT, consoleErrors: errors.length, errors: errors.slice(0, 10) }));
process.exit(results.every(r => r.ok) && errors.length === 0 ? 0 : 1);
