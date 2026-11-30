/**
 * Headless-browser check that the radar refreshes 4 times per REAL second
 * at 1x AND at 2x speed (Matthew, 2026-11-29, on the original: "the radar
 * update frequency stays constant between 1x and 2x speed").
 *
 * A fresh pilot enters SYSTEM in flight and holds thrust (so the blips
 * move every refresh); the script then samples the radar after every
 * rendered frame for WINDOW real ms, first at 1x and then at 2x (Caps
 * Lock, the speed vote), and counts how often it changed: once hashing the
 * radar graphics' drawn shapes (and logging RadarPane.drawRadar calls),
 * once hashing its pixels (renderer.extract, which slows the page). It also
 * measures how fast the display world's clock ran against real time, to
 * show 2x was in force. Writes radar crops and full screenshots to OUT.
 *
 *   PORT=<own server port> node scripts/radar_rate_browser.mjs
 *       [SYSTEM=nova:128] [OUT=<dir>] [WINDOW=3000]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when, at both speeds, the median interval between redraws and
 * between shape changes is 250 +/- 40 ms of real time and nothing changes
 * more than 4.5 times per real second, the display clock ran at ~1x and
 * ~2x, and the page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const OUT = process.env.OUT ?? os.tmpdir();
const WINDOW = Number(process.env.WINDOW ?? 3000);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-radar-rate-${process.pid}`),
});
let exitCode = 1;
try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));

    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSim, { timeout: 90000 });
    await wait(5000);

    // Thrust (and keep thrusting) so the blips shift every refresh; far
    // enough out, the centre arrow blinks on alternate refreshes too.
    await page.keyboard.down('ArrowUp');
    await wait(6000);

    /**
     * Samples the radar for `ms` real ms. After every rendered frame it
     * hashes the radar graphics' drawn shapes (cheap) and, with `pixels`,
     * the radar's pixels (renderer.extract: costly, it slows the page); it
     * also logs every RadarPane.drawRadar call, and the display clock's
     * advance against performance.now.
     */
    const sample = (ms, pixels) => page.evaluate(async (windowMs, withPixels) => {
        let statusBar;
        let timeRes;
        for (const [key, value] of window.displayWorld.resources) {
            if (key.name === 'StatusBar') {
                statusBar = value;
            } else if (key.name === 'time') {
                timeRes = value;
            }
        }
        const radar = statusBar.radar;
        const graphics = radar.graphics;
        const renderer = window.app.renderer;
        const fnv = (h, n) => Math.imul(h ^ (n & 0xff), 16777619);
        const pixelHash = () => {
            const px = renderer.extract.pixels(graphics);
            let h = 2166136261;
            for (let i = 0; i < px.length; i++) {
                h = fnv(h, px[i]);
            }
            return h >>> 0;
        };
        const shapeHash = () => {
            let h = 2166136261;
            for (const d of graphics.geometry.graphicsData) {
                const s = d.shape;
                for (const n of [s.x, s.y, s.width, s.height, s.radius,
                    d.fillStyle?.color, d.fillStyle?.visible ? 1 : 0]) {
                    const v = Math.round((n ?? -1) * 4);
                    h = fnv(fnv(fnv(h, v), v >> 8), v >> 16);
                }
            }
            return (h ^ graphics.geometry.graphicsData.length) >>> 0;
        };
        if (withPixels) {
            pixelHash(); // Warm up the readback (its first call stalls).
        }
        const t0 = performance.now();
        const d0 = timeRes.time;
        const draws = [];
        const original = radar.drawRadar;
        radar.drawRadar = function (...args) {
            draws.push(Math.round(performance.now() - t0));
            return original.apply(this, args);
        };
        let lastShape = shapeHash();
        let lastPixels = withPixels ? pixelHash() : 0;
        let frames = 0;
        const shapeChanges = [];
        const pixelChanges = [];
        await new Promise(resolve => {
            const tick = () => {
                const now = performance.now() - t0;
                if (now >= windowMs) {
                    window.app.ticker.remove(tick);
                    resolve();
                    return;
                }
                frames++;
                const s = shapeHash();
                if (s !== lastShape) {
                    shapeChanges.push(Math.round(now));
                    lastShape = s;
                }
                if (withPixels) {
                    const p = pixelHash();
                    if (p !== lastPixels) {
                        pixelChanges.push(Math.round(now));
                        lastPixels = p;
                    }
                }
            };
            // After the stage's own render (LOW): sees this frame's draw.
            window.app.ticker.add(tick, undefined, -50);
        });
        delete radar.drawRadar;
        const realMs = performance.now() - t0;
        // The radar's whole ïntf data area, on screen.
        const area = radar.data.dataAreas.radar;
        const parent = graphics.parent;
        const topLeft = parent.toGlobal({ x: area.position[0], y: area.position[1] });
        const bottomRight = parent.toGlobal({
            x: area.position[0] + area.size[0], y: area.position[1] + area.size[1],
        });
        return {
            realMs, frames, draws, shapeChanges, pixelChanges,
            displayRate: (timeRes.time - d0) / realMs,
            speed: window.novaSim.pacing?.speed,
            interference: radar.systemInterference - radar.interferenceReduction,
            box: {
                x: topLeft.x, y: topLeft.y,
                w: bottomRight.x - topLeft.x, h: bottomRight.y - topLeft.y,
            },
        };
    }, ms, pixels);

    const results = [];
    const check = (label, ok, detail) => {
        results.push(ok);
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
    };
    const shoot = async (name, box) => {
        await page.screenshot({ path: path.join(OUT, `${name}_full.png`) });
        if (box && box.w > 0) {
            // Two crops one refresh apart: the centre arrow's blink.
            const pad = 4;
            for (const half of ['a', 'b']) {
                await page.screenshot({
                    path: path.join(OUT, `${name}_radar_${half}.png`),
                    clip: {
                        x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad),
                        width: box.w + 2 * pad, height: box.h + 2 * pad,
                    },
                });
                await wait(250);
            }
        }
    };
    const rate = (n, s) => n / (s.realMs / 1000);
    const intervals = times => times.slice(1).map((t, i) => t - times[i]);
    const median = xs => {
        const sorted = [...xs].sort((a, b) => a - b);
        return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
    };
    const report = async (label, wantRate) => {
        const s = await sample(WINDOW, false);
        const p = await sample(WINDOW, true);
        for (const [pass, r] of [['shapes', s], ['pixels', p]]) {
            console.log(`${label} ${pass} pass: speed=${r.speed} interference=${r.interference} `
                + `displayClock=${r.displayRate.toFixed(2)}x frames=${r.frames} `
                + `realMs=${Math.round(r.realMs)} `
                + `drawRadar=${r.draws.length} (${rate(r.draws.length, r).toFixed(2)}/real s) at [${r.draws.join(', ')}] `
                + `shapeChanges=${r.shapeChanges.length} (${rate(r.shapeChanges.length, r).toFixed(2)}/real s) `
                + (pass === 'pixels'
                    ? `pixelChanges=${r.pixelChanges.length} (${rate(r.pixelChanges.length, r).toFixed(2)}/real s) at [${r.pixelChanges.join(', ')}]`
                    : `at [${r.shapeChanges.join(', ')}]`));
        }
        check(`${label}: display clock at ${wantRate}x`,
            Math.abs(s.displayRate - wantRate) < 0.15,
            s.displayRate.toFixed(2));
        // Judged by the MEDIAN interval between redraws (250 ms real at any
        // speed; the old display-clock radar gave 125 ms at 2x) and a rate
        // ceiling: a headless page can stall for most of a second, which
        // drops refreshes but never adds any, so a raw count undercounts.
        check(`${label}: median interval between radar redraws 250 +/- 40 ms`,
            Math.abs(median(intervals(s.draws)) - 250) <= 40,
            `${median(intervals(s.draws))} ms`);
        check(`${label}: median interval between radar shape changes 250 +/- 40 ms`,
            Math.abs(median(intervals(s.shapeChanges)) - 250) <= 40,
            `${median(intervals(s.shapeChanges))} ms`);
        for (const [pass, r] of [['redraws', s.draws], ['shape changes', s.shapeChanges],
            ['pixel changes', p.pixelChanges]]) {
            const which = pass === 'pixel changes' ? p : s;
            check(`${label}: radar ${pass} at most 4.5 per real second`,
                rate(r.length, which) <= 4.5, rate(r.length, which).toFixed(2));
        }
        return p;
    };

    const at1x = await report('1x', 1);
    await shoot('radar_1x', at1x.box);

    // Caps Lock on: the 2x speed vote (as scripts/entry_control_lag.mjs).
    await page.evaluate(() => {
        for (const Event of [KeyboardEvent, MouseEvent]) {
            const original = Event.prototype.getModifierState;
            Event.prototype.getModifierState = function (key) {
                return key === 'CapsLock' || original.call(this, key);
            };
        }
        window.dispatchEvent(new KeyboardEvent('keydown',
            { key: 'Shift', code: 'ShiftLeft' }));
    });
    await page.waitForFunction(() => window.novaSim?.pacing?.speed === 2,
        { timeout: 10000 });
    await wait(1000);
    const at2x = await report('2x', 2);
    await shoot('radar_2x', at2x.box);
    await page.keyboard.up('ArrowUp');

    check('no page errors', errors.length === 0, errors.join(' | '));
    exitCode = results.every(Boolean) ? 0 : 1;
} finally {
    await browser.close();
}
process.exit(exitCode);
