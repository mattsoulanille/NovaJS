/**
 * Headless-browser check of the space starfield (docs/reference_experiments.md,
 * "Starfield (starfield)"): its density and the Preferences > Display
 * "Star density" slider, its depth range, and the "Fixed starfield"
 * enhancement (world-anchored stars).
 *
 * The original holds about 20 stars at any view size: ~49 per megapixel
 * in its 832x604 window, ~10 fullscreen at 1920x1080. NovaJS defaults to
 * the windowed density (Matthew 2026-11-30), 49.4 per megapixel, and the
 * slider runs from 10 to 150. Every star moves at 0.65-1.0 of the ship.
 *
 *  1. Title > Preferences > Display: the slider is there at 49, its ends
 *     are 10 and 150 (each applied at once), Cancel puts 49 back.
 *     Screenshots the panel at each.
 *  2. In flight in SYSTEM at 1920x1080: stars per megapixel of the play
 *     area (x < 1726) at the default and at the slider's ends (set live
 *     through `novaSettings.starDensity`), and every star's speed.
 *  3. "Fixed starfield" ON (the default): while the ship flies, every
 *     star keeps its place on its parallax plane (sprite + ship * speed
 *     constant); after flying out, drawing the field at the starting
 *     place again gives the very same star pixels (positions and
 *     sprites). Then OFF (the original's wrapping field): the count stays
 *     at the density and the stars still move at 0.65-1.0.
 *
 *   PORT=<own server port> node scripts/starfield_density_browser.mjs
 *       [SYSTEM=nova:130] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passes and the page logged no errors.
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
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1920, H = 1080, PLAY_W = 1726;
const BASE = `http://localhost:${PORT}`;
const DEFAULT = 49.4, MIN = 10, MAX = 150;
const SPEED_MIN = 0.65, SPEED_MAX = 1;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', `--window-size=${W},${H}`,
        '--mute-audio'],
    defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-starfield-${process.pid}`),
});
const failures = [];
const check = (name, ok, detail) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
    if (!ok) {
        failures.push(name);
    }
};
const errors = [];
try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));

    // 1. Preferences > Display > Star density.
    await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const deadline = Date.now() + 90000;
    let prefs = null;
    while (!prefs && Date.now() < deadline) {
        await page.keyboard.press('p');
        prefs = await page.waitForSelector('[data-testid="preferences-dialog-backdrop"]',
            { timeout: 2000 }).catch(() => null);
    }
    check('prefsOpened', prefs !== null);
    if (prefs) {
        const tabs = await page.$$('[data-testid^="prefs-tab-"]');
        await tabs[tabs.length - 1].click();
        await page.waitForSelector('[data-testid="prefs-star-density"]', { timeout: 10000 });
        const slider = () => page.evaluate(() => {
            const input = document.querySelector('[data-testid="prefs-star-density"]');
            return {
                min: Number(input.min), max: Number(input.max),
                value: Number(input.value),
                readout: document.querySelector(
                    '[data-testid="prefs-star-density-value"]').textContent,
                live: window.novaSettings?.starDensity,
            };
        });
        const panel = async (name) => {
            const box = await page.$('[data-testid="preferences-dialog"]')
                ?? await page.$('[data-testid="preferences-dialog-backdrop"]');
            await box.screenshot({ path: path.join(OUT, `${name}.png`) });
        };
        const set = (v) => page.evaluate((value) => {
            const input = document.querySelector('[data-testid="prefs-star-density"]');
            input.value = String(value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }, v);
        const opened = await slider();
        check('sliderDefault', Math.abs(opened.value - DEFAULT) <= 1
            && opened.min === MIN && opened.max === MAX
            && opened.readout === '49 / MP' && opened.live === DEFAULT, opened);
        await panel('prefs_star_density_default');
        await set(MIN);
        const low = await slider();
        check('sliderLowEnd', low.live === MIN && low.readout === '10 / MP', low);
        await panel('prefs_star_density_min');
        await set(MAX);
        const high = await slider();
        check('sliderHighEnd', high.live === MAX && high.readout === '150 / MP', high);
        await panel('prefs_star_density_max');
        await page.keyboard.press('Escape');
        await wait(300);
        const afterCancel = await page.evaluate(() => window.novaSettings?.starDensity);
        check('cancelRestores', afterCancel === DEFAULT, afterCancel);
    }

    // 2. In flight.
    await page.goto(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaSim, { timeout: 90000 });
    await wait(5000);
    // Remember where each draw() put the ship (the starfield's own input).
    await page.evaluate(() => {
        for (const [key, value] of window.displayWorld.resources) {
            if (key.name === 'Starfield') {
                window.__starfield = value;
            }
        }
        const sf = window.__starfield;
        const draw = sf.draw.bind(sf);
        sf.draw = (ship) => {
            window.__ship = { x: ship.x, y: ship.y };
            draw(ship);
        };
    });

    /** The live stars on the play area (screen space); with `at`, after
     * drawing the field at that ship position first (in the same task, so
     * no frame redraws it in between). */
    const sample = (at) => page.evaluate((playW, at) => {
        const sf = window.__starfield;
        if (at) {
            sf.draw(at);
            window.app.renderer.render(window.app.stage);
        }
        const origin = sf.container.getGlobalPosition();
        const screenH = window.app.renderer.height / window.app.renderer.resolution;
        const stars = sf.stars.filter(s => s.sprite.parent === sf.container).map(s => ({
            x: origin.x + s.sprite.position.x,
            y: origin.y + s.sprite.position.y,
            cx: origin.x + s.sprite.position.x + s.sprite.width / 2,
            cy: origin.y + s.sprite.position.y + s.sprite.height / 2,
            speed: 1 - s.factor,
            tex: s.sprite.texture.textureCacheIds?.[0] ?? '',
            // Its place on its parallax plane: constant if anchored.
            ax: s.sprite.position.x + window.__ship.x * (1 - s.factor),
            ay: s.sprite.position.y + window.__ship.y * (1 - s.factor),
        }));
        // The starfield's own pixels (its container rendered alone): a
        // hash, and how many are lit.
        let pixels;
        if (at !== undefined) {
            const tex = window.app.renderer.generateTexture(sf.container);
            const px = window.app.renderer.extract.pixels(tex);
            let hash = 2166136261, lit = 0;
            for (let i = 0; i < px.length; i++) {
                hash = Math.imul(hash ^ px[i], 16777619);
                if ((i & 3) === 3 && px[i] > 0) lit++;
            }
            pixels = { w: tex.width, h: tex.height, lit, hash: hash >>> 0 };
            tex.destroy(true);
        }
        const onPlay = stars.filter(s => s.cx >= 0 && s.cx < playW
            && s.cy >= 0 && s.cy < screenH);
        return {
            anchored: sf.isAnchored, ship: window.__ship, pixels,
            perMp: +(onPlay.length / (playW * screenH / 1e6)).toFixed(1),
            onPlay: onPlay.length, stars,
            minSpeed: Math.min(...stars.map(s => s.speed)),
            maxSpeed: Math.max(...stars.map(s => s.speed)),
        };
    }, PLAY_W, at);
    const report = async (name, want) => {
        // Average over a few frames of flight (the count scatters).
        const samples = [];
        for (let i = 0; i < 4; i++) {
            samples.push(await sample());
            await wait(700);
        }
        await page.screenshot({ path: path.join(OUT, `${name}.png`) });
        const perMp = samples.reduce((a, s) => a + s.perMp, 0) / samples.length;
        const minSpeed = Math.min(...samples.map(s => s.minSpeed));
        const maxSpeed = Math.max(...samples.map(s => s.maxSpeed));
        console.log(JSON.stringify({ name, anchored: samples[0].anchored,
            perMp: +perMp.toFixed(1), counts: samples.map(s => s.onPlay),
            minSpeed: +minSpeed.toFixed(3), maxSpeed: +maxSpeed.toFixed(3) }));
        check(`${name}:density`, Math.abs(perMp - want) <= 0.3 * want + 2,
            { perMp: +perMp.toFixed(1), want });
        check(`${name}:speeds`, minSpeed >= SPEED_MIN - 1e-6
            && maxSpeed <= SPEED_MAX + 1e-6, { minSpeed, maxSpeed });
    };
    // A change re-deals the field at the next draw: give it a few frames.
    const setDensity = async (v) => {
        await page.evaluate((value) => {
            window.novaSettings.starDensity = value;
        }, v);
        await wait(500);
    };

    await page.keyboard.down('ArrowUp');
    await wait(1500);
    await report('fixed_default', DEFAULT);
    await setDensity(MIN);
    await report('fixed_min', MIN);
    await setDensity(MAX);
    await report('fixed_max', MAX);
    await setDensity(undefined);
    await page.keyboard.up('ArrowUp');

    // 3. Fixed starfield: anchored while flying, the same stars out and back.
    const home = await sample(null);
    check('fixed:homeHasStars', home.stars.length > 50, home.stars.length);
    await page.screenshot({ path: path.join(OUT, 'fixed_home.png') });
    await page.keyboard.down('ArrowUp');
    let drift = 0;
    for (let i = 0; i < 12; i++) {
        await wait(600);
        const now = await sample();
        // Every star seen both times kept its place on its plane (to the
        // whole-pixel rounding).
        const homeAt = new Map(home.stars.map(s => [`${s.tex}|${s.speed}`, s]));
        for (const s of now.stars) {
            const h = homeAt.get(`${s.tex}|${s.speed}`);
            if (h) {
                drift = Math.max(drift, Math.abs(s.ax - h.ax), Math.abs(s.ay - h.ay));
            }
        }
    }
    await page.keyboard.up('ArrowUp');
    const away = await sample();
    const flown = Math.hypot(away.ship.x - home.ship.x, away.ship.y - home.ship.y);
    check('fixed:flewAway', flown > 1000, { flown: Math.round(flown) });
    check('fixed:anchoredWhileFlying', drift <= 1, { maxDrift: drift });
    // Back at the starting place: draw there and read the stars.
    const again = await sample(home.ship);
    const key = s => `${s.x},${s.y},${s.tex}`;
    const same = again && home.stars.length > 0
        && JSON.stringify(home.stars.map(key).sort())
        === JSON.stringify(again.stars.map(key).sort());
    check('fixed:sameStarsOutAndBack', same,
        { home: home.stars.length, back: again?.stars.length });
    check('fixed:samePixelsOutAndBack',
        JSON.stringify(home.pixels) === JSON.stringify(again.pixels),
        { home: home.pixels, back: again.pixels });

    // 4. Fixed starfield OFF: the original's wrapping field, same slider.
    await page.evaluate(() => {
        window.novaSettings.enhancements = { enhFixedStarfield: false };
    });
    await wait(500);
    await page.keyboard.down('ArrowUp');
    await wait(500);
    await report('wrapping_default', DEFAULT);
    await setDensity(MIN);
    await report('wrapping_min', MIN);
    await setDensity(undefined);
    await page.keyboard.up('ArrowUp');
    const wrapping = await sample();
    check('wrapping:modeOff', wrapping.anchored === false, wrapping.anchored);
    await page.evaluate(() => { window.novaSettings.enhancements = {}; });

    check('noPageErrors', errors.length === 0, errors);
} finally {
    await browser.close();
}
console.log(failures.length ? `FAIL ${failures.join(', ')}` : 'PASS');
process.exit(failures.length ? 1 : 0);
