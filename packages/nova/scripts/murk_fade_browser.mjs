/**
 * The original-look murk fade (Smooth fades OFF, display/quantized_fade.ts)
 * in a real browser. Drives headless Chrome (muted, swiftshader) against
 * YOUR OWN server:
 *
 *  1. Alphara (nova:131, murk 20, background #191900): screenshots of the
 *     space view with Smooth fades on and off, and how many graphics carry
 *     the fade filter.
 *  2. The shader against the original, pixel for pixel: SEAL_DIR (the
 *     reference's runs folder, ~/.local/share/novaref/evidence/
 *     20261203-murk/runs) holds lossless captures of the original's probe
 *     moons (rlëD 2022) at known fade levels; the moon from the murk-0
 *     capture is drawn here through the game's own QuantizedFadeFilter at
 *     each probe's level over the run's background, read back, and
 *     compared in 5-bit levels with the original's capture of that probe.
 *  3. Frame time over 5 s in Kipa (nova:288, murk 20, ten asteroids),
 *     smooth vs original look (swiftshader: compare the two, not the
 *     absolute numbers).
 * Screenshots go to OUT. Exit code 1 on a console error, or when a probe
 * over a black background (murk 50 / 100) is not drawn exact to 1.5 %
 * (a crop can catch a star the murk-0 capture had).
 *
 *   PORT=<own server port> OUT=<dir> [SEAL_DIR=<runs>] node scripts/murk_fade_browser.mjs
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-murk-fade-${process.pid}`);
const SEAL_DIR = process.env.SEAL_DIR;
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
    userDataDir: path.join(os.tmpdir(), `nova-murk-fade-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});

async function boot(system) {
    await page.goto(`http://localhost:${PORT}/?mute=1&enter=1&reset=1&ship=nova:128&system=${system}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.displayWorld, { timeout: 180000, polling: 100 });
    await wait(3000);
}

const setSmooth = on => page.evaluate(on => {
    window.novaSettings.enhancements = { enhSmoothFades: on };
}, on);

/** Graphics in the display world: how many carry the fade filter, and
 * the levels they are at. */
const fadeCensus = () => page.evaluate(() => {
    const levels = [];
    let graphics = 0;
    for (const [, entity] of window.displayWorld.entities) {
        for (const [c, v] of entity.components) {
            if (c.name !== 'AnimationGraphic') {
                continue;
            }
            graphics++;
            if (v.fadeFilter && v.container.filters?.includes(v.fadeFilter)) {
                levels.push(v.fadeFilter.uniforms.uLevel);
            }
        }
    }
    return { graphics, filtered: levels.length, partLevels: levels.filter(l => l > 0).sort((a, b) => a - b) };
});

/** Mean frame interval (ms) and the 95th percentile over `ms`. */
const frameTimes = ms => page.evaluate(ms => new Promise(resolve => {
    const times = [];
    let last = performance.now();
    const end = last + ms;
    const tick = now => {
        times.push(now - last);
        last = now;
        if (now < end) {
            requestAnimationFrame(tick);
        } else {
            times.sort((a, b) => a - b);
            resolve({ frames: times.length,
                mean: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2),
                p95: +times[Math.floor(times.length * 0.95)].toFixed(2) });
        }
    };
    requestAnimationFrame(tick);
}), ms);

// 1. Alphara, smooth and original.
await boot('nova:131');
await setSmooth(true);
await wait(1000);
await page.screenshot({ path: path.join(OUT, 'alphara_smooth.png') });
const smoothCensus = await fadeCensus();
await setSmooth(false);
await wait(1000);
await page.screenshot({ path: path.join(OUT, 'alphara_original.png') });
const originalCensus = await fadeCensus();
console.log(JSON.stringify({ alphara: { smooth: smoothCensus, original: originalCensus } }));

// 2. The shader against the original's captures.
const shaderReport = [];
if (SEAL_DIR) {
    const shot = run => {
        const dir = fs.readdirSync(path.join(SEAL_DIR, run)).filter(d => /^\d{8}-/.test(d)).sort().at(-1);
        return PNG.sync.read(fs.readFileSync(path.join(SEAL_DIR, run, dir, '01-rest0.png')));
    };
    const base = shot('m0');
    // The moon probes (rlëD 2022, 48x48): top-left corners in the window
    // captures (the player at 319, 302), and their offsets.
    const probes = [[60, 0], [110, 0], [160, 0], [210, 0], [260, 0], [0, 70], [0, 130], [0, 190], [0, 250]];
    const crop = (img, ox, oy) => {
        const out = new PNG({ width: 48, height: 48 });
        for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
            const s = ((oy + y) * img.width + ox + x) * 4, d = (y * 48 + x) * 4;
            out.data[d] = img.data[s]; out.data[d + 1] = img.data[s + 1];
            out.data[d + 2] = img.data[s + 2]; out.data[d + 3] = 255;
        }
        return out;
    };
    // The moon's own pixels: those of the murk-0 crop that are not black
    // (the moon is opaque where the rlëD is; its outline pixels are dark
    // but not black in rlëD 2022).
    const runs = [['m50', 50, 0x000000], ['m100', 100, 0x000000], ['m20bg', 20, 0x191900],
        ['m20g15', 20, 0x7b7b7b], ['m20mix', 20, 0x602040], ['m20r', 20, 0xf80000]];
    // Per run, a strip: the original's probe captures (top row) over the
    // same moons drawn by the shader (bottom row): east 60-260 px, then
    // south 70-250 px.
    for (const [run, murk, bg] of runs) {
        const img = shot(run);
        const strip = new PNG({ width: 48 * probes.length, height: 96 });
        for (const [k, [dx, dy]] of probes.entries()) {
            const ox = 319 + dx - 24, oy = 302 + dy - 24;
            const src = crop(base, ox, oy);
            const level = Math.max(0, 32 - Math.floor(murk * (dx * dx + dy * dy) / 82944));
            // Mask: the moon's opaque pixels (alpha from the m0 crop: not black).
            for (let i = 0; i < src.data.length; i += 4) {
                if (src.data[i] + src.data[i + 1] + src.data[i + 2] === 0) {
                    src.data[i + 3] = 0;
                }
            }
            const dataUrl = 'data:image/png;base64,' + PNG.sync.write(src).toString('base64');
            const drawn = await page.evaluate(async (dataUrl, level, bg) => {
                const PIXI = window.PIXI;
                let Filter;
                for (const [, entity] of window.displayWorld.entities) {
                    for (const [c, v] of entity.components) {
                        if (c.name === 'AnimationGraphic' && v.fadeFilter) {
                            Filter = v.fadeFilter.constructor;
                        }
                    }
                }
                if (!Filter) {
                    return undefined;
                }
                const texture = await PIXI.Texture.fromURL(dataUrl);
                texture.baseTexture.scaleMode = PIXI.SCALE_MODES.NEAREST;
                const container = new PIXI.Container();
                const sprite = new PIXI.Sprite(texture);
                container.addChild(sprite);
                const filter = new Filter();
                filter.set(level, bg);
                container.filters = [filter];
                const renderer = window.app.renderer;
                const target = PIXI.RenderTexture.create({ width: 48, height: 48, resolution: 1 });
                const backdrop = new PIXI.Graphics().beginFill(bg).drawRect(0, 0, 48, 48).endFill();
                const stage = new PIXI.Container();
                stage.addChild(backdrop, container);
                renderer.render(stage, { renderTexture: target, clear: true });
                const pixels = renderer.extract.pixels(target);
                stage.destroy({ children: true });
                target.destroy(true);
                return Array.from(pixels);
            }, dataUrl, level, bg);
            if (!drawn) {
                shaderReport.push({ run, dx, dy, error: 'no fade filter in the world' });
                continue;
            }
            let n = 0, exact = 0, worst = 0;
            for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
                const i = (y * 48 + x) * 4;
                const s = ((oy + y) * img.width + ox + x) * 4;
                const top = (y * strip.width + k * 48 + x) * 4;
                const bottom = ((y + 48) * strip.width + k * 48 + x) * 4;
                for (let c = 0; c < 3; c++) {
                    strip.data[top + c] = img.data[s + c];
                    strip.data[bottom + c] = src.data[i + 3] ? drawn[i + c] : img.data[s + c];
                }
                strip.data[top + 3] = strip.data[bottom + 3] = 255;
                if (src.data[i + 3] === 0) {
                    continue;
                }
                let all = true;
                for (let c = 0; c < 3; c++) {
                    const e = Math.abs((drawn[i + c] >> 3) - (img.data[s + c] >> 3));
                    worst = Math.max(worst, e);
                    if (e) {
                        all = false;
                    }
                }
                n++;
                if (all) {
                    exact++;
                }
            }
            shaderReport.push({ run, dx, dy, level, pixels: n, exact: +(exact / n * 100).toFixed(2), worst });
        }
        fs.writeFileSync(path.join(OUT, `probes_${run}.png`), PNG.sync.write(strip));
    }
    for (const r of shaderReport) {
        console.log(JSON.stringify({ shader: r }));
    }
}

// 3. Frame time, smooth vs original, in Kipa.
// Settle first (the first seconds after a boot are slow either way), then
// alternate so a drift in the machine's load shows.
await boot('nova:288');
await wait(5000);
const kipa = [];
for (const smooth of [true, false, true, false]) {
    await setSmooth(smooth);
    await wait(1500);
    kipa.push({ smooth, ...(await frameTimes(5000)), census: smooth ? undefined
        : (({ graphics, filtered }) => ({ graphics, filtered }))(await fadeCensus()) });
    await page.screenshot({ path: path.join(OUT, `kipa_${smooth ? 'smooth' : 'original'}.png`) });
}
console.log(JSON.stringify({ kipa }));

await browser.close();
const pixels = shaderReport.reduce((a, r) => a + (r.pixels ?? 0), 0);
const exact = shaderReport.reduce((a, r) => a + (r.pixels ?? 0) * (r.exact ?? 0) / 100, 0);
if (pixels) {
    console.log(JSON.stringify({ shaderTotal: { pixels, exact: +(exact / pixels * 100).toFixed(2) } }));
}
console.log(JSON.stringify({ consoleErrors: errors }));
// Over black the model is exact (the original's floor scaling); over a
// coloured background its background term is a fit (88-100 % exact).
const blackMiss = shaderReport.some(r => (r.run === 'm50' || r.run === 'm100')
    && !(r.exact >= 98.5));
const bad = errors.length > 0 || blackMiss;
process.exit(bad ? 1 : 0);
