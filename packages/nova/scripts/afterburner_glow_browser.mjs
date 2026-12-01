/**
 * Headless-browser check of the engine glow under the afterburner
 * (reference "Engine glow under the afterburner (abglow)"): the original
 * draws the thrust glow at about 0.52-0.76 of the glow sprite's own
 * brightness and the afterburner's at 0.75-1.0 (the same image, x 1.44),
 * with a fresh flicker of the same absolute depth every frame, and ramps
 * between them at one thrust level per ~0.4 s.
 *
 * A fresh pilot in SHIP (its save given the stock Afterburner, oütf
 * nova:197) enters SYSTEM in flight and holds its heading through: coast,
 * Up, Up + z, Up (z released), coast, z alone, coast. A
 * requestAnimationFrame sampler records the player's glow-layer alpha
 * every drawn frame; the script prints per phase (the steady part, from
 * 0.6 s after each change) the min / mean / max alpha and the min/max
 * ratio, and the 10%-90% rise / fall times of the transitions. Crops of the
 * screen round the ship go to OUT (`abglow_<phase>_<n>.png`).
 *
 *   PORT=<own server port> node scripts/afterburner_glow_browser.mjs
 *       [SHIP=nova:133] [SYSTEM=nova:185] [OUT=<dir>] [EXPECT=burner|none]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * EXPECT=burner (default) checks the measured ranges; EXPECT=none only
 * records (a "before" run). Exits 0 when every check passed and the page
 * logged no errors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SHIP = process.env.SHIP ?? 'nova:133';
const SYSTEM = process.env.SYSTEM ?? 'nova:185';
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-abglow-${process.pid}`);
const EXPECT = process.env.EXPECT ?? 'burner';
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Page side: one sample per drawn frame of the local player's glow. */
function installSampler() {
    const rec = window.__ab = { frames: [], phase: 'boot' };
    const tick = () => {
        const peerId = window.communicator?.uuid;
        for (const [, entity] of window.displayWorld?.entities ?? []) {
            const byName = {};
            for (const [component, value] of entity.components) {
                byName[component.name] = value;
            }
            if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
                const glow = byName.AnimationGraphic?.sprites?.get('glowImage');
                rec.frames.push({
                    t: performance.now(), phase: rec.phase,
                    alpha: glow?.pixiSprite.alpha ?? null,
                    level: byName.AnimationGraphic?.motionDisplay?.glow.level ?? null,
                    accel: byName.MovementPhysics?.acceleration ?? null,
                    own: byName.ShipPhysicsComponent?.acceleration ?? null,
                    fuel: byName.Fuel?.current ?? null,
                });
                break;
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

const launch = profile => puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-abglow-${process.pid}-${profile}`),
});
const errors = [];
const results = {};
const check = (label, ok, detail) => {
    results[label] = ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? `: ${detail}` : ''}`);
};
let frames = [];
const watch = page => {
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
};
const boot = async (page, url) => {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 120000 });
    await wait(4000);
};
// A fresh pilot in SHIP, saved; its save read back out of the pilot store
// (IndexedDB, client/pilot_store_browser.ts) and given the Afterburner.
let edited;
{
    const browserA = await launch('a');
    try {
        const page = await browserA.newPage();
        watch(page);
        await boot(page, `http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`
            + `&ship=${encodeURIComponent(SHIP)}`);
        edited = await page.evaluate(async () => {
            window.novaSaveNow();
            await window.novaPilotStore.flush();
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('novajs');
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            const records = await new Promise((resolve, reject) => {
                const r = db.transaction('pilotData').objectStore('pilotData').getAll();
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            const rec = records.find(x => /^novajs:save(:pilot-[^:]+)?$/.test(x.key));
            const text = rec.enc === 'plain' ? rec.data : new TextDecoder().decode(
                new Uint8Array(await new Response(new Blob([rec.data]).stream()
                    .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
            const save = JSON.parse(text);
            save.data.outfits = [...save.data.outfits.filter(([id]) => id !== 'nova:197'),
                ['nova:197', 1]];
            return JSON.stringify(save);
        });
    } finally {
        await browserA.close();
    }
}
// A second, empty browser profile with that save in the legacy slot: the
// pilot store adopts it as the first pilot at load.
const browser = await launch('b');
try {
    const page = await browser.newPage();
    watch(page);
    await page.evaluateOnNewDocument(s => {
        if (!sessionStorage.getItem('abglow-seeded')) {
            sessionStorage.setItem('abglow-seeded', '1');
            localStorage.setItem('novajs:save', s);
        }
    }, edited);
    await page.evaluateOnNewDocument(installSampler);
    await boot(page, `http://localhost:${PORT}/?mute=1&enter=1`);
    await wait(2000);
    const outfitted = await page.evaluate(() => {
        for (const [, entity] of window.displayWorld.entities) {
            const byName = {};
            for (const [c, v] of entity.components) byName[c.name] = v;
            if (byName.ControlledBy?.peerId === window.communicator.uuid) {
                return { ship: byName.ShipData?.id, burnerOutfit: byName.OutfitsStateComponent?.has?.('nova:197') };
            }
        }
        return null;
    });
    console.log(JSON.stringify({ outfitted }));

    /** The ship sits at the play area's centre: crop round it. */
    const vp = page.viewport();
    let shotN = 0;
    const shot = async name => {
        const size = 120;
        await page.screenshot({
            path: path.join(OUT, `abglow_${name}_${shotN++}.png`),
            clip: { x: vp.width / 2 - 90 - size / 2, y: vp.height / 2 - size / 2,
                width: size, height: size },
        });
    };
    const phase = async (name, ms, shots = 0) => {
        await page.evaluate(n => { window.__ab.phase = n; }, name);
        const t0 = Date.now();
        for (let i = 0; i < shots; i++) {
            await wait(Math.max(0, 900 + i * 400 - (Date.now() - t0)));
            await shot(name);
        }
        await wait(Math.max(0, ms - (Date.now() - t0)));
    };
    await phase('coast0', 1500, 1);
    await page.keyboard.down('ArrowUp');
    await phase('up', 3000, 3);
    await page.keyboard.down('KeyZ');
    await phase('up_z', 3000, 3);
    await page.keyboard.up('KeyZ');
    await phase('up_after', 2500);
    await page.keyboard.up('ArrowUp');
    await phase('coast1', 2500);
    await page.keyboard.down('KeyZ');
    await phase('z', 3000, 3);
    await page.keyboard.up('KeyZ');
    await phase('coast2', 2500);
    frames = await page.evaluate(() => window.__ab.frames);
    await page.close();
} finally {
    await browser.close();
}

const summary = {};
const byPhase = {};
for (const f of frames) {
    (byPhase[f.phase] ??= []).push(f);
}
for (const [name, fs2] of Object.entries(byPhase)) {
    const t0 = fs2[0].t;
    const steady = fs2.filter(f => f.t - t0 >= 600 && f.alpha !== null);
    if (!steady.length) continue;
    const a = steady.map(f => f.alpha);
    const mean = a.reduce((p, q) => p + q, 0) / a.length;
    summary[name] = {
        n: a.length, min: +Math.min(...a).toFixed(3), mean: +mean.toFixed(3),
        max: +Math.max(...a).toFixed(3),
        minOverMax: +(Math.min(...a) / (Math.max(...a) || 1)).toFixed(3),
        burnRatio: +((steady.at(-1).accel ?? 0) / (steady.at(-1).own || 1)).toFixed(2),
        fuel: steady.at(-1).fuel,
    };
}
/** 10%-90% of a transition, from the smoothed level, in ms from the phase start. */
const ramp = (name) => {
    const fs2 = byPhase[name];
    const prev = Object.keys(byPhase)[Object.keys(byPhase).indexOf(name) - 1];
    if (!fs2 || !prev) return undefined;
    const from = byPhase[prev].at(-1).level, to = fs2.at(-1).level, t0 = fs2[0].t;
    const at = frac => fs2.find(f => (to > from ? f.level >= from + frac * (to - from)
        : f.level <= from + frac * (to - from)));
    const a = at(0.1), b = at(0.9);
    return { from: +from.toFixed(2), to: +to.toFixed(2),
        ms10: a ? Math.round(a.t - t0) : null, ms90: b ? Math.round(b.t - t0) : null };
};
const ramps = Object.fromEntries(['up', 'up_z', 'up_after', 'coast1', 'z', 'coast2']
    .map(n => [n, ramp(n)]));
console.log(JSON.stringify({ ship: SHIP, summary, ramps }, null, 1));

if (EXPECT === 'burner') {
    const up = summary.up, burn = summary.up_z, za = summary.z, after = summary.up_after;
    check('thrust glow at the original\'s 0.52-0.76', up.min >= 0.52 && up.max <= 0.76,
        `${up.min}-${up.max}`);
    check('burner glow at the original\'s 0.75-1.0', burn.min >= 0.75 && burn.max <= 1,
        `${burn.min}-${burn.max}`);
    check('z alone burns as bright', za.min >= 0.75, `${za.min}-${za.max}`);
    check('brighter on the burner (mean x 1.3-1.5)',
        burn.mean / up.mean > 1.3 && burn.mean / up.mean < 1.5,
        (burn.mean / up.mean).toFixed(2));
    check('relatively steadier on the burner (min/max closer to 1)',
        burn.minOverMax > up.minOverMax, `${burn.minOverMax} vs ${up.minOverMax}`);
    check('back to the thrust level after z', after.max <= 0.76, `${after.min}-${after.max}`);
    check('dark when coasting', summary.coast1.max === 0 && summary.coast2.max === 0);
    check('the sim burned fuel and boosted (sanity)', burn.burnRatio > 3,
        `accel x ${burn.burnRatio}`);
}
console.log(JSON.stringify({ out: OUT, consoleErrors: errors.length, errors: errors.slice(0, 10) }));
process.exit(Object.values(results).every(Boolean) && errors.length === 0 ? 0 : 1);
