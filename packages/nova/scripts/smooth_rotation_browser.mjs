/**
 * Smooth ship rotation (display/smooth_rotation.ts) in a real browser.
 * Drives headless Chrome (muted, swiftshader) against YOUR OWN server:
 *
 *  1. Flies SHIP (default the Pegasus, nova:132) in an empty system,
 *     waits for its in-betweens (novaSmoothRotation.stats()), then renders
 *     the player's own graphic through the game's renderer at headings
 *     sweeping slowly over two frame steps, three ways: Smooth ship
 *     rotation OFF (the original's snap), the residual rotation NovaJS
 *     used to draw, and Smooth ship rotation ON. Each heading is one PNG
 *     row (snap | residual | smooth) at 1x and 2x; with ffmpeg on PATH
 *     the rows also become GIFs.
 *  2. Holds the turn key for a few seconds with the toggle on and saves
 *     screenshots of the ship turning; then holds it again, recording on
 *     every display frame the heading and the heading the hull is DRAWN
 *     at, and prints the drawn step per frame (in-betweens drawn
 *     unrotated stepped 2.5 degrees and repeated in between; with the
 *     residual rotation the drawn heading is the heading), plus zoomed
 *     mid-turn screenshots (midturn_zoom4x_*.png).
 *  3. Frame-time trace: several ship types the page has not loaded yet
 *     jump in at once; every rAF interval for the next seconds, and when
 *     their in-betweens were done. TRACE_OFF=1 runs the same with the
 *     toggle off for comparison (swiftshader: compare, not absolutes).
 * Exit code 1 on a console error.
 *
 *   PORT=<own server port> OUT=<dir> [SHIP=nova:132] [TRACE_OFF=1]
 *     node scripts/smooth_rotation_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-smooth-rotation-${process.pid}`);
const SHIP = process.env.SHIP ?? 'nova:132';
const SYSTEM = process.env.SYSTEM ?? 'nova:402';
const TRACE_OFF = process.env.TRACE_OFF === '1';
// ALL_LAYERS=1 draws every layer in the sweep, glow and lights at full
// strength (they are hidden by default: the engine glow flickers and the
// lights blink from row to row).
const ALL_LAYERS = process.env.ALL_LAYERS === '1';
const SKIP_TRACE = process.env.SKIP_TRACE === '1';
// TRACE_ONLY=1 skips parts 1 and 2.
const TRACE_ONLY = process.env.TRACE_ONLY === '1';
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
    userDataDir: path.join(os.tmpdir(), `nova-smooth-rotation-${process.pid}`),
});
const errors = [];
async function openPage(ship) {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    await page.goto(`http://localhost:${PORT}/?mute=1&enter=1&reset=1&ship=${ship}&system=${SYSTEM}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld && window.communicator?.uuid, { timeout: 180000, polling: 100 });
    await wait(2000);
    return page;
}

/** In-page: the local player's AnimationGraphic. */
const PLAYER_GRAPHIC = `(() => {
    for (const [, entity] of window.displayWorld.entities) {
        let controlled, graphic;
        for (const [c, v] of entity.components) {
            if (c.name === 'ControlledBy') controlled = v;
            if (c.name === 'AnimationGraphic') graphic = v;
        }
        if (controlled?.peerId === window.communicator.uuid && graphic) return graphic;
    }
})()`;

async function waitForInbetweens(page, timeoutMs) {
    const start = Date.now();
    let stats;
    while (Date.now() - start < timeoutMs) {
        stats = await page.evaluate(() => window.novaSmoothRotation.stats());
        if (stats && stats.groups > 0 && stats.pending === 0) {
            break;
        }
        await wait(250);
    }
    return { ms: Date.now() - start, stats };
}

/**
 * Renders the player's graphic at `angle` through the real renderer and
 * returns a PNG data URL on black, `scale` x. `mode` is 'snap' (toggle
 * off), 'residual' (the old way) or 'smooth' (toggle on).
 */
async function renderAt(page, angle, mode, scale) {
    return page.evaluate((graphicSrc, angle, mode, scale, allLayers) => {
        const graphic = eval(graphicSrc);
        const PIXI = window.PIXI;
        const renderer = window.app.renderer;
        window.novaSettings.enhancements = { enhSmoothShipRotation: mode === 'smooth' };
        graphic.shipRotation = mode !== 'residual';
        graphic.rotation = angle;
        const c = graphic.container;
        const w = Math.ceil(graphic.size.x * scale), h = Math.ceil(graphic.size.y * scale);
        const rt = PIXI.RenderTexture.create({ width: w, height: h });
        const saved = {
            x: c.position.x, y: c.position.y, sx: c.scale.x, sy: c.scale.y,
            r: c.rotation, visible: c.visible, alpha: c.alpha, filters: c.filters,
        };
        c.setTransform();
        c.position.set(w / 2, h / 2);
        c.scale.set(scale, scale);
        c.visible = true;
        c.alpha = 1;
        c.filters = null;
        // The flicker and blink layers would differ from row to row.
        const hidden = [];
        const alphas = [];
        for (const [name, sprite] of graphic.sprites) {
            const ps = sprite.pixiSprite;
            if (allLayers) {
                if (name !== 'shieldImage' && name !== 'weapImage') {
                    alphas.push([ps, ps.alpha, ps.visible]);
                    ps.alpha = 1;
                    ps.visible = true;
                }
            } else if (name !== 'baseImage' && ps.visible) {
                hidden.push(ps);
                ps.visible = false;
            }
        }
        try {
            renderer.render(c, { renderTexture: rt });
        } finally {
            c.position.set(saved.x, saved.y);
            c.scale.set(saved.sx, saved.sy);
            c.rotation = saved.r;
            c.visible = saved.visible;
            c.alpha = saved.alpha;
            c.filters = saved.filters;
            for (const s of hidden) s.visible = true;
            for (const [s, a, v] of alphas) { s.alpha = a; s.visible = v; }
            graphic.shipRotation = true;
        }
        const canvas = renderer.extract.canvas(rt);
        rt.destroy(true);
        const out = document.createElement('canvas');
        out.width = w; out.height = h;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(canvas, 0, 0);
        return out.toDataURL('image/png');
    }, PLAYER_GRAPHIC, angle, mode, scale, ALL_LAYERS);
}

function savePng(file, dataUrl) {
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
}

function haveTool(name) {
    try {
        execFileSync(name, ['-version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

// ---- 1. the sweep -------------------------------------------------------
if (!TRACE_ONLY) {
const page = await openPage(SHIP);
const framesPer = await page.evaluate(src => {
    const g = eval(src);
    return g.sprites.get('baseImage').frameRange.length;
}, PLAYER_GRAPHIC);
// Ask for every gap now: draw the ship once per gap with the toggle on.
await page.evaluate((src, framesPer) => {
    const g = eval(src);
    window.novaSettings.enhancements = { enhSmoothShipRotation: true };
    for (let i = 0; i < framesPer; i++) {
        g.rotation = (i + 0.5) * 2 * Math.PI / framesPer;
    }
}, PLAYER_GRAPHIC, framesPer);
const ready = await waitForInbetweens(page, 120000);
console.log(`in-betweens for ${SHIP} (${framesPer} frames): ${ready.ms} ms`, JSON.stringify(ready.stats));

const SUB = 24;
const START = 3;
const step = 2 * Math.PI / framesPer;
const haveMagick = haveTool('magick');
for (const scale of [1, 2]) {
    const dir = path.join(OUT, `sweep_${scale}x`);
    fs.mkdirSync(dir, { recursive: true });
    for (let k = 0; k <= 2 * SUB; k++) {
        const angle = (START + k / SUB) * step;
        const names = [];
        for (const mode of ['snap', 'residual', 'smooth']) {
            const file = path.join(dir, `${mode}_${String(k).padStart(3, '0')}.png`);
            savePng(file, await renderAt(page, angle, mode, scale));
            names.push(file);
        }
        if (haveMagick) {
            execFileSync('magick', [...names, '-background', 'black', '-splice', '8x0',
                '+append', path.join(dir, `row_${String(k).padStart(3, '0')}.png`)]);
        }
    }
    if (haveMagick && haveTool('ffmpeg')) {
        // Forward then back, so the loop is seamless.
        const seq = path.join(dir, 'seq');
        fs.mkdirSync(seq, { recursive: true });
        let n = 0;
        const order = [...Array(2 * SUB + 1).keys(), ...[...Array(2 * SUB - 1).keys()].map(i => 2 * SUB - 1 - i)];
        for (const k of order) {
            fs.copyFileSync(path.join(dir, `row_${String(k).padStart(3, '0')}.png`),
                path.join(seq, `f${String(n++).padStart(3, '0')}.png`));
        }
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '20',
            '-i', path.join(seq, 'f%03d.png'),
            '-vf', 'split[a][b];[a]palettegen=max_colors=255[p];[b][p]paletteuse=dither=none',
            path.join(OUT, `sweep_${scale}x.gif`)]);
    }
}
console.log('sweep written to', OUT);

// ---- 2. a real turn -----------------------------------------------------
await page.evaluate(() => {
    window.novaSettings.enhancements = { enhSmoothShipRotation: true };
});
await page.keyboard.down('ArrowLeft');
for (let i = 0; i < 8; i++) {
    await wait(200);
    await page.screenshot({
        path: path.join(OUT, `turn_${i}.png`),
        clip: { x: 640 - 120, y: 400 - 160, width: 240, height: 240 },
    });
}
await page.keyboard.up('ArrowLeft');
const turnFrames = await page.evaluate(src => {
    const g = eval(src);
    const sprite = g.sprites.get('baseImage');
    return {
        rotation: g.rotation,
        textureIsSheetFrame: sprite.frameTextures.includes(sprite.pixiSprite.texture),
        spriteRotation: sprite.pixiSprite.rotation,
    };
}, PLAYER_GRAPHIC);
console.log('after the turn:', JSON.stringify(turnFrames));

// ---- 2b. the drawn rotation per display frame during a held turn ------
// Every rAF: the heading, and the heading the hull is DRAWN at (the angle
// its texture stands for, a sheet frame or an in-between, plus the
// sprite's own rotation). In-betweens alone step about 2.5 degrees and
// repeat between steps; the residual rotation on top makes the steps even.
await wait(500);
await page.evaluate(src => {
    const g = eval(src);
    const sprite = g.sprites.get('baseImage');
    const samples = window.__turnSamples = [];
    const TWO_PI = 2 * Math.PI;
    const framesPer = sprite.frameRange.length;
    const textureAngle = texture => {
        const range = sprite.frameRange;
        const i = sprite.frameTextures.indexOf(texture);
        if (i >= 0) {
            return [(i - range.start) * TWO_PI / framesPer, false];
        }
        const group = sprite.smoothLink?.group();
        // (SmoothRotationGroup.textures: gap -> layer -> set -> subs.)
        for (const [gap, byLayer] of group?.textures ?? []) {
            const subs = byLayer.get('baseImage')?.get(range.start) ?? [];
            const k = subs.indexOf(texture);
            if (k >= 0) {
                return [(gap + (k + 1) / group.steps) * TWO_PI / framesPer, true];
            }
        }
        return [NaN, false];
    };
    window.__turnStop = false;
    const tick = now => {
        const ps = sprite.pixiSprite;
        const [angle, inbetween] = textureAngle(ps.texture);
        samples.push([now, g.rotation, angle + ps.rotation, ps.rotation, inbetween]);
        if (!window.__turnStop) {
            requestAnimationFrame(tick);
        }
    };
    requestAnimationFrame(tick);
}, PLAYER_GRAPHIC);
await page.keyboard.down('ArrowLeft');
await wait(700);
// Zoomed, a few frames apart: the hull, its lights and its glow should
// stay together.
for (let i = 0; i < 4; i++) {
    const at = await page.evaluate(src => {
        const g = eval(src).container.getGlobalPosition();
        return { x: g.x, y: g.y };
    }, PLAYER_GRAPHIC);
    await page.screenshot({
        path: path.join(OUT, `midturn_zoom4x_${i}.png`),
        clip: { x: at.x - 50, y: at.y - 50, width: 100, height: 100, scale: 4 },
    });
    await wait(150);
}
await wait(1700);
await page.keyboard.up('ArrowLeft');
const samples = await page.evaluate(() => {
    window.__turnStop = true;
    return window.__turnSamples;
});
fs.writeFileSync(path.join(OUT, 'turn_samples.json'), JSON.stringify(samples));
{
    const DEG = 180 / Math.PI;
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    // Only the frames in which the heading moved (the key held).
    const steps = [];
    let unknown = 0;
    for (let i = 1; i < samples.length; i++) {
        const [, h0, d0] = samples[i - 1];
        const [, h1, d1] = samples[i];
        if (Math.abs(wrap(h1 - h0)) < 1e-6) {
            continue;
        }
        if (!Number.isFinite(d0) || !Number.isFinite(d1)) {
            unknown++;
            continue;
        }
        steps.push([Math.abs(wrap(h1 - h0)) * DEG, Math.abs(wrap(d1 - d0)) * DEG,
            Math.abs(wrap(d1 - h1)) * DEG]);
    }
    const q = (values, f) => {
        const s = [...values].sort((x, y) => x - y);
        return +s[Math.min(s.length - 1, Math.floor(s.length * f))].toFixed(3);
    };
    const drawn = steps.map(s => s[1]);
    const histogram = {};
    for (const d of drawn) {
        const bin = d < 0.05 ? 'repeat' : (Math.round(d * 4) / 4).toFixed(2);
        histogram[bin] = (histogram[bin] ?? 0) + 1;
    }
    const dt = samples.slice(1).map((s, i) => s[0] - samples[i][0]);
    console.log('held turn, drawn rotation per frame:', JSON.stringify({
        frames: steps.length, unknownTexture: unknown,
        rafMedianMs: q(dt, 0.5),
        headingStepDeg: { median: q(steps.map(s => s[0]), 0.5), max: q(steps.map(s => s[0]), 1) },
        drawnStepDeg: { min: q(drawn, 0), median: q(drawn, 0.5), p95: q(drawn, 0.95), max: q(drawn, 1) },
        repeats: drawn.filter(d => d < 0.05).length,
        drawnVsHeadingDegMax: q(steps.map(s => s[2]), 1),
        inbetweenFrames: samples.filter(s => s[4]).length,
        histogram,
    }));
}
await page.close();
}

// ---- 3. frame-time trace ------------------------------------------------
const NEWCOMERS = ['nova:131', 'nova:164', 'nova:146', 'nova:380', 'nova:141', 'nova:136'];
async function trace(smooth) {
    const p = await openPage('nova:128');
    await p.evaluate(on => {
        window.novaSettings.enhancements = { enhSmoothShipRotation: on };
        const deltas = window.__frameDeltas = [];
        const longTasks = window.__longTasks = [];
        new PerformanceObserver(list => {
            for (const e of list.getEntries()) longTasks.push([e.startTime, e.duration]);
        }).observe({ type: 'longtask' });
        let last = performance.now();
        const tick = now => { deltas.push([now, now - last]); last = now; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
    }, smooth);
    await wait(2000);
    const t0 = await p.evaluate(ids => {
        const world = window.displayWorld;
        let addEnemy;
        for (const [k] of world.events) {
            if (k.name === 'AddEnemyEvent') addEnemy = k;
        }
        for (const id of ids) world.emit(addEnemy, { shipId: id });
        return performance.now();
    }, NEWCOMERS);
    let done;
    const doneBy = Date.now() + 120000;
    while (Date.now() < doneBy) {
        await wait(500);
        const s = await p.evaluate(() => window.novaSmoothRotation.stats());
        if (!smooth || (s.groups >= NEWCOMERS.length && s.pending === 0)) {
            done = { at: await p.evaluate(() => performance.now()), stats: s };
            break;
        }
    }
    await wait(smooth ? 1000 : 8000);
    const deltas = await p.evaluate(() => window.__frameDeltas);
    const longTasks = (await p.evaluate(() => window.__longTasks))
        .filter(([t]) => t >= t0 && t <= t0 + 10000);
    await p.close();
    const after = deltas.filter(([t]) => t >= t0 - 1000).map(([t, d]) => [+(t - t0).toFixed(1), +d.toFixed(1)]);
    const window10s = after.filter(([t]) => t >= 0 && t <= 10000).map(([, d]) => d).sort((a, b) => a - b);
    const summary = {
        smooth, frames: window10s.length,
        median: window10s[Math.floor(window10s.length / 2)],
        p95: window10s[Math.floor(window10s.length * 0.95)],
        max: window10s[window10s.length - 1],
        over50ms: window10s.filter(d => d > 50).length,
        longTasks: longTasks.length,
        longTaskMs: +longTasks.reduce((sum, [, d]) => sum + d, 0).toFixed(0),
        longestTaskMs: +Math.max(0, ...longTasks.map(([, d]) => d)).toFixed(0),
        inbetweensDoneMs: done ? +(done.at - t0).toFixed(0) : undefined,
        stats: done?.stats,
    };
    fs.writeFileSync(path.join(OUT, `trace_${smooth ? 'on' : 'off'}.json`),
        JSON.stringify({ summary, deltas: after }, null, 1));
    return summary;
}
if (!SKIP_TRACE) {
    console.log('trace', JSON.stringify(await trace(true)));
}
if (TRACE_OFF && !SKIP_TRACE) {
    console.log('trace', JSON.stringify(await trace(false)));
}

await browser.close();
if (errors.length) {
    console.log('CONSOLE ERRORS:\n' + errors.join('\n'));
    process.exit(1);
}
console.log('no console errors');
