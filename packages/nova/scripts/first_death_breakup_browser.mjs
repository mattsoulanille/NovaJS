/**
 * Headless-browser check that the FIRST ship to die in a session shows its
 * breakup explosions (#416; display/explosion_plugin.ts
 * BreakupAwaitingExplosionSystem).
 *
 * A fresh profile and a new pilot, so nothing has loaded the ship's
 * Explode1 bööm yet; the ship self-destructs as soon as it is in space.
 * A sampler in the page then records, every animation frame until the
 * ship is back at full armor, each explosion entity in the display world
 * by bööm id, and whether the bööm was in the cache when the armor
 * reached zero. Before the fix a cold bööm meant no breakup explosion at
 * all; now they start as soon as it has loaded.
 *
 * Exits 0 when the bööm was cold at zero armor (the case under test; a
 * warm one proves nothing and fails the run) and at least one breakup
 * explosion appeared before the final one, with no page errors.
 *
 *   PORT=<own server port> node scripts/first_death_breakup_browser.mjs [OUT=<screenshot dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT (your own server)');
}
const OUT = process.argv[2] ?? process.env.OUT ?? os.tmpdir();
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));
const BASE = `http://localhost:${PORT}`;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox',
        '--window-size=1280,800', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nova-first-death-')),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
const shot = name => page.screenshot({
    path: path.join(OUT, `first_death_${name}.png`) });

/**
 * Starts the in-page sampler. It finds the local ship, and from then on
 * notes every frame: the ship's armor, and each explosion entity not seen
 * before (uuid, bööm id, ms since the armor first read zero).
 */
function startSampler() {
    const log = {
        shipExplosions: null, zeroAt: null, coldAtZero: null,
        explosions: [], restoredAt: null,
    };
    window.__breakup = log;
    const seen = new Set();
    const components = entity => {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        return byName;
    };
    const frame = () => {
        const now = performance.now();
        for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
            const c = components(entity);
            if ('ShipControl' in c && c.ShipData && c.Armor) {
                log.shipExplosions ??= {
                    initial: c.ShipData.initialExplosion,
                    final: c.ShipData.finalExplosion,
                    deathDelay: c.ShipData.deathDelay,
                };
                if (log.zeroAt === null && c.Armor.current <= 0) {
                    log.zeroAt = now;
                } else if (log.zeroAt !== null && log.restoredAt === null
                    && c.Armor.current >= c.Armor.max) {
                    log.restoredAt = now - log.zeroAt;
                }
            }
            if (c.ExplosionData && !seen.has(uuid)) {
                seen.add(uuid);
                log.explosions.push({
                    id: c.ExplosionData.id,
                    at: log.zeroAt === null ? null
                        : Math.round(now - log.zeroAt),
                });
            }
        }
        if (log.restoredAt === null) {
            requestAnimationFrame(frame);
        }
    };
    requestAnimationFrame(frame);
}

try {
    await page.goto(`${BASE}/?mute=1&nointro`,
        { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.novaTitle && window.app,
        { timeout: 120000 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await page.waitForFunction(
        () => window.novaClientState?.().kind === 'title',
        { timeout: 180000, polling: 50 });
    await wait(1500);
    await page.keyboard.press('n');
    await page.waitForFunction(
        () => window.novaClientState?.().dialog === 'newPilot',
        { timeout: 10000, polling: 50 });
    await wait(500);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
        () => window.novaClientState?.().kind === 'inSpace',
        { timeout: 180000, polling: 50 });
    await wait(4000);

    await page.evaluate(startSampler);
    await wait(300);
    const ship = await page.evaluate(() => window.__breakup.shipExplosions);
    console.log('ship', JSON.stringify(ship));
    // Whether the display has the Explode1 bööm yet, asked without
    // starting a load (getCached would start one).
    const cold = await page.evaluate(id => {
        const assets = [...window.displayWorld.resources]
            .find(([resource]) => resource.name === 'DisplayAssetData'
                || resource.name === 'GameData')?.[1];
        const gotten = assets?.data?.Explosion?.gotten;
        return gotten ? !(id in gotten) : null;
    }, ship.initial);
    console.log('Explode1 bööm cold before the death:', cold);
    check(cold === true, 'the ship\'s Explode1 bööm is not loaded before '
        + 'its death (the case under test)');

    // Alt-Shift-minus: self-destruct.
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Minus');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');

    // A few frames through the breakup.
    const delayMs = Math.max(300, ship.deathDelay * 1000);
    for (const [index, fraction] of [0.35, 0.6, 0.85].entries()) {
        await wait(delayMs * (index === 0 ? fraction : 0.25));
        await shot(`breakup_${index + 1}`);
    }
    await page.waitForFunction(() => window.__breakup.restoredAt !== null,
        { timeout: 60000, polling: 100 });
    await shot('after');
    const log = await page.evaluate(() => window.__breakup);
    console.log('explosions', JSON.stringify(log.explosions));
    console.log('armor back to full after', Math.round(log.restoredAt), 'ms');
    const finalAt = log.explosions.find(e => e.id === ship.final)?.at
        ?? Infinity;
    const breakup = log.explosions.filter(e => e.id === ship.initial
        && e.at !== null && e.at <= finalAt);
    console.log(`breakup explosions (bööm ${ship.initial}): ${breakup.length}`
        + `, first ${breakup[0]?.at ?? '-'} ms after zero armor;`
        + ` final explosion at ${finalAt} ms`);
    check(breakup.length >= 1,
        'the first death of the session shows breakup explosions');
} finally {
    console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}`
        : 'no page errors');
    await browser.close();
}
if (failures.length || errors.length) {
    console.log(`FAILED: ${failures.join('; ')}`);
    process.exit(1);
}
console.log('OK');
