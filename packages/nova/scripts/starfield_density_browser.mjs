/**
 * Headless-browser check of the space starfield's density and depth range
 * against the original (docs/reference_experiments.md, "Starfield
 * (starfield)"): at 1920x1080 the original shows about 20 stars in its
 * 1726x1080 play area (~10 per megapixel), each moving at 0.65-1.0 of the
 * ship's screen speed. Before that measurement NovaJS showed about 40 per
 * megapixel at 0.5-1.0.
 *
 * A fresh pilot enters SYSTEM in flight; the script screenshots the view at
 * rest and again after coasting, and reads the live Starfield: how many
 * stars are on the play area (x < the status bar's left edge, 1726) and
 * their screen-speed factors (1 - parallax factor). It then holds thrust
 * for a while and checks that the on-screen count stays in range (the
 * stars that leave are replaced by new ones coming in).
 *
 *   PORT=<own server port> node scripts/starfield_density_browser.mjs
 *       [SYSTEM=nova:130] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every sample has 8-16 stars per megapixel of play area
 * (the original: 9-11, so a seeded sample scatters around that), every
 * star's screen-speed factor lies within [MIN, MAX] (0.65-1.0), and the
 * page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const OUT = process.env.OUT ?? os.tmpdir();
const MIN = Number(process.env.MIN ?? 0.65);
const MAX = Number(process.env.MAX ?? 1);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1920, H = 1080, PLAY_W = 1726;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', `--window-size=${W},${H}`,
        '--mute-audio'],
    defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-starfield-${process.pid}`),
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

    /** The live starfield's on-screen stars (container-relative -> screen). */
    const sample = () => page.evaluate((playW) => {
        let starfield;
        for (const [key, value] of window.displayWorld.resources) {
            if (key.name === 'Starfield') {
                starfield = value;
            }
        }
        if (!starfield) {
            return { error: 'no Starfield resource' };
        }
        const origin = starfield.container.getGlobalPosition();
        const res = window.app.renderer.resolution;
        const screenW = window.app.renderer.width / res;
        const screenH = window.app.renderer.height / res;
        // The star sprite's centre (its frames are 5x5, drawn from the
        // top-left corner).
        const stars = starfield.stars.map(s => ({
            x: origin.x + s.sprite.position.x + s.sprite.width / 2,
            y: origin.y + s.sprite.position.y + s.sprite.height / 2,
            speed: 1 - s.factor,
        })).filter(s => s.x >= 0 && s.x < playW && s.y >= 0 && s.y < screenH);
        return {
            screen: [screenW, screenH],
            total: starfield.stars.length,
            onPlayArea: stars.length,
            speeds: stars.map(s => +s.speed.toFixed(3)).sort((a, b) => a - b),
        };
    }, PLAY_W);

    const samples = [];
    const take = async (name) => {
        const s = await sample();
        await page.screenshot({ path: path.join(OUT, `${name}.png`) });
        const area = PLAY_W * (s.screen?.[1] ?? H) / 1e6;
        const perMp = +(s.onPlayArea / area).toFixed(1);
        samples.push({ name, ...s, perMp });
        console.log(JSON.stringify({ name, screen: s.screen, total: s.total,
            onPlayArea: s.onPlayArea, perMp,
            minSpeed: s.speeds?.[0], maxSpeed: s.speeds?.[s.speeds.length - 1] }));
    };

    await take('starfield_rest');
    // Thrust, then sample while flying: the count stays put as stars
    // leave one edge and new ones come in.
    await page.keyboard.down('ArrowUp');
    for (let i = 0; i < 4; i++) {
        await wait(2500);
        await take(`starfield_fly_${i}`);
    }
    await page.keyboard.up('ArrowUp');

    const bad = [];
    for (const s of samples) {
        if (s.error) {
            bad.push(`${s.name}: ${s.error}`);
            continue;
        }
        if (s.perMp < 8 || s.perMp > 16) {
            bad.push(`${s.name}: ${s.perMp} stars per megapixel`);
        }
        const out = s.speeds.filter(v => v < MIN - 1e-6 || v > MAX + 1e-6);
        if (out.length) {
            bad.push(`${s.name}: ${out.length} stars outside [${MIN}, ${MAX}]`);
        }
    }
    if (errors.length) {
        bad.push(`page errors: ${errors.join(' | ')}`);
    }
    console.log(bad.length ? `FAIL ${bad.join('; ')}` : 'PASS');
    exitCode = bad.length ? 1 : 0;
} finally {
    await browser.close();
}
process.exit(exitCode);
