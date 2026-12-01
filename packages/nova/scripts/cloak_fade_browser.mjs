/**
 * Headless-browser check of the cloak FADE (reference "How a cloak fades
 * (cloakfade)"): the player's ship fades to a 0.22 ghost (with a step half
 * way) over about 1.32 s when it cloaks and back up as long when it
 * decloaks, a decloak mid-fade (past the 730 ms cutoff) turns the fade
 * round from where it was, and one 0.4 s into a cloak is ignored.
 *
 * A fresh pilot (its save given the stock Wraith Cloaking Device, oütf
 * nova:266) enters SYSTEM in flight, then presses `u` and samples the
 * player graphic's cloak alpha (AnimationGraphic.cloakAlpha) and a crop of
 * the screen round the ship every SAMPLE ms. Prints the samples; writes
 * `cloak_fade_<phase>_<ms>.png` crops to OUT.
 *
 *   PORT=<own server port> node scripts/cloak_fade_browser.mjs
 *       [SYSTEM=nova:185] [OUT=<dir>] [SAMPLE=150] [EXPECT=fade|snap]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * EXPECT=fade (default) checks the measured curve; EXPECT=snap only
 * records (for a "before" run on a build without the fade). Exits 0 when
 * every check passed and the page logged no errors.
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const OUT = process.env.OUT ?? os.tmpdir();
const SAMPLE = Number(process.env.SAMPLE ?? 150);
const EXPECT = process.env.EXPECT ?? 'fade';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-cloak-fade-${process.pid}`),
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

/** The local player's ship: cloak state, cloak alpha and screen box. */
const player = () => page.evaluate(() => {
    const peerId = window.communicator?.uuid;
    for (const [, entity] of window.displayWorld?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            const graphic = byName.AnimationGraphic;
            const b = graphic?.container?.getBounds();
            return {
                cloaked: (byName.CloakActive ?? byName.CloakActiveComponent)
                    ?.active === true,
                alpha: graphic?.cloakAlpha,
                box: b ? { x: b.x, y: b.y, w: b.width, h: b.height } : undefined,
            };
        }
    }
    return undefined;
});

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
}

const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

/** Presses `u` (and again after `reverseMs`, if given) and samples. */
async function sampleFade(phase, totalMs, reverseMs) {
    const out = [];
    const t0 = Date.now();
    await page.keyboard.press('KeyU');
    let reversed = reverseMs === undefined;
    while (Date.now() - t0 < totalMs) {
        const ms = Date.now() - t0;
        if (!reversed && ms >= reverseMs) {
            await page.keyboard.press('KeyU');
            reversed = true;
        }
        const p = await player();
        out.push({ ms, alpha: p?.alpha, cloaked: p?.cloaked });
        if (p?.box) {
            const s = 60;
            const cx = p.box.x + p.box.w / 2, cy = p.box.y + p.box.h / 2;
            await page.screenshot({
                path: path.join(OUT, `cloak_fade_${phase}_${String(ms).padStart(4, '0')}.png`),
                clip: { x: Math.max(0, cx - s / 2), y: Math.max(0, cy - s / 2), width: s, height: s },
            });
        }
        const next = t0 + (Math.floor((Date.now() - t0) / SAMPLE) + 1) * SAMPLE;
        await wait(Math.max(0, next - Date.now()));
    }
    console.log(phase, out.map(s => `${s.ms}:${s.alpha?.toFixed(2)}`).join(' '));
    return out;
}

// A fresh pilot with the Wraith Cloaking Device, in flight.
await boot(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
const edited = await page.evaluate(() => {
    window.novaSaveNow();
    const save = JSON.parse(localStorage.getItem('novajs:save'));
    save.data.outfits = [...save.data.outfits.filter(([id]) => id !== 'nova:266'),
        ['nova:266', 1]];
    return JSON.stringify(save);
});
await page.evaluateOnNewDocument(
    s => localStorage.setItem('novajs:save', s), edited);
await boot(`http://localhost:${PORT}/?mute=1&enter=1`);
await page.evaluate(() => localStorage.removeItem('novajs:save-pending'));
await wait(3000);
check('visible before', (await player())?.alpha === 1);

const on = await sampleFade('on', 2400);
const off = await sampleFade('off', 2400);
// The reversing press comes past the 730 ms cutoff (cloakToggleLocked);
// an earlier one is ignored, which the 'early' phase checks.
const rev = await sampleFade('rev', 2600, 900);
const early = await sampleFade('early', 2400, 400);

/** The alpha sampled closest to `ms` after the key. */
const near = (samples, ms) => samples.reduce((a, b) =>
    Math.abs(b.ms - ms) < Math.abs(a.ms - ms) ? b : a).alpha;
if (EXPECT === 'fade') {
    // From 1 to 0.22 over about 1.32 s, with the step half way
    // (key-to-frame latency and sampling allow some slack).
    check('cloaking: still mostly visible at 0.3 s', near(on, 300) > 0.7, near(on, 300));
    check('cloaking: about half way at 0.7 s', near(on, 700) > 0.4 && near(on, 700) < 0.8, near(on, 700));
    check('cloaking: a 0.22 ghost by 1.8 s', Math.abs(near(on, 1800) - 0.22) < 0.02, near(on, 1800));
    check('decloaking: still faint at 0.3 s', near(off, 300) < 0.5, near(off, 300));
    check('decloaking: fully visible by 1.8 s', near(off, 1800) === 1, near(off, 1800));
    const minRev = Math.min(...rev.map(s => s.alpha));
    check('reversed mid-fade without vanishing', minRev > 0.4 && near(rev, 2400) === 1,
        `min ${minRev.toFixed(2)}`);
    check('a press 0.4 s into a cloak is ignored (still a ghost at 1.8 s)',
        Math.abs(near(early, 1800) - 0.22) < 0.02, near(early, 1800));
}

console.log(JSON.stringify({ results, errors }));
await browser.close();
process.exit(Object.values(results).every(Boolean) && errors.length === 0 ? 0 : 1);
