/**
 * Headless-Chrome check for loopburst (2026-12-02): a loop-flagged GUN
 * never loops its sound, and nothing rings through its burst reload.
 *
 * On the original, the Hail Chaingun's loop flag (wëap 155, Flags 0x0010,
 * snd 205 = 0.467 s, BurstCount 10, BurstReload 0.5 s) means "no stacked
 * copies": a shot plays the sound unless a copy is still playing, each
 * play runs to its end, and the burst reload is silent. Before loopburst
 * NovaJS held ONE looping instance for the whole held trigger, its window
 * spanning the burst reload, so it rang straight through every reload.
 *
 * Audio cannot be heard headless, so this instruments @pixi/sound the way
 * looping_sound_repro.mjs does (the display's Sound gettable) and samples,
 * every ~30 ms while Space is held in the stock Firebird (nova:155, two
 * Hail Chainguns and nothing else): how many instances of snd 205 are
 * live, whether any of them loops, and how many distinct instances were
 * started. Then it releases and checks that what plays ends by itself.
 *
 *   PORT=8361 node dist/server.js &          (from packages/nova)
 *   PORT=8361 SHOTS=/some/dir node scripts/loop_burst_browser.mjs
 * Exit code 0 = as the original (no looping instance, several starts, a
 * silent stretch inside the hold, nothing left after release).
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT ?? '8361';
const SHIP = process.env.SHIP ?? 'nova:155';
const SYSTEM = process.env.SYSTEM ?? 'nova:226';
const SOUND = 'nova:205';
const SHOTS = process.env.SHOTS ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--window-size=1280,800',
        '--autoplay-policy=no-user-gesture-required'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-loop-burst-${process.pid}`),
});

let failed = false;
const consoleErrors = [];
try {
    const page = await browser.newPage();
    page.on('pageerror', e => consoleErrors.push(String(e).slice(0, 200)));
    page.on('console', m => {
        if (m.type() === 'error') {
            consoleErrors.push(m.text().slice(0, 200));
        }
    });
    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=${SHIP}`
        + `&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(
        () => window.displayWorld && window.app && window.communicator?.uuid,
        { timeout: 90000 });
    await sleep(4000);

    await page.evaluate((sound) => {
        const gettable = window.displayAssetData.data.Sound;
        const seen = window.__loopBurst = { sound: undefined, ids: new WeakMap(), next: 0 };
        const getCached = gettable.getCached.bind(gettable);
        gettable.getCached = (id) => {
            const s = getCached(id);
            if (s && id === sound) {
                seen.sound = s;
            }
            return s;
        };
        seen.sample = () => {
            const list = seen.sound?.instances ?? [];
            return list.map(i => {
                if (!seen.ids.has(i)) {
                    // A pooled instance re-used for a new play counts anew
                    // once its progress has gone back to the start.
                    seen.ids.set(i, { n: seen.next++, progress: 0 });
                }
                const rec = seen.ids.get(i);
                if (i.progress + 0.05 < rec.progress) {
                    rec.n = seen.next++;
                }
                rec.progress = i.progress;
                return { n: rec.n, loop: i.loop, paused: i.paused };
            });
        };
    }, SOUND);
    const key = (type, code) => page.evaluate((t, c) => {
        document.dispatchEvent(new KeyboardEvent(t,
            { code: c, key: c, bubbles: true }));
    }, type, code);

    await key('keydown', 'Space');
    const samples = [];
    const start = Date.now();
    let shot = false;
    while (Date.now() - start < 4000) {
        samples.push({ t: Date.now() - start,
            live: await page.evaluate(() => window.__loopBurst.sample()) });
        if (!shot && Date.now() - start > 1500) {
            await page.screenshot({ path: path.join(SHOTS, 'loop_burst_firing.png') });
            shot = true;
        }
        await sleep(30);
    }
    await key('keyup', 'Space');
    await sleep(1500);
    const after = await page.evaluate(() => window.__loopBurst.sample());
    await page.screenshot({ path: path.join(SHOTS, 'loop_burst_after.png') });

    const looping = samples.filter(s => s.live.some(i => i.loop && !i.paused));
    const starts = new Set(samples.flatMap(s => s.live.map(i => i.n)));
    const firstLive = samples.findIndex(s => s.live.length > 0);
    const silentInHold = samples.slice(Math.max(firstLive, 0))
        .filter(s => s.live.length === 0).length;
    const timeline = samples.map(s => s.live.length
        ? s.live.map(i => `${i.n}${i.loop ? 'L' : ''}`).join('+') : '.').join(' ');
    console.log('timeline (instance numbers, L = looping, . = silent):');
    console.log(timeline);
    const result = {
        samples: samples.length, samplesWithALoopingInstance: looping.length,
        distinctPlays: starts.size, silentSamplesInHold: silentInHold,
        liveAfterRelease: after.length, consoleErrors,
    };
    console.log(JSON.stringify(result));
    failed = firstLive < 0 || looping.length > 0 || starts.size < 2
        || silentInHold === 0 || after.length > 0;
    console.log(failed ? 'FAIL' : 'OK: no loop, a play per shot run, silent burst reloads');
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);
