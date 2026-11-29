// Performance stats are development-only (docs/perf_stats.md): checks one
// running server end to end against the mode it should be in.
//
//   PORT=<port> EXPECT=on|off node scripts/perf_stats_mode_browser.mjs
//     [SYSTEM=nova:130] [WAIT_MS=16000] [OUT=<screenshot dir>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running for
//   EXPECT=on, or `PORT=<port> NODE_ENV=production node dist/server.js`
//   for EXPECT=off)
//
// 1. The served page's `nova-perf-stats` meta says on / off.
// 2. Preferences > Display shows "Send performance stats" only when on,
//    and "Show debug buttons" either way.
// 3. In space for WAIT_MS (past the ~12 s first sample): the sampler
//    exists and POSTs /perf_stats when on; when off there is no
//    `window.novaPerfTelemetry` and not one /perf_stats request.
// 4. A manual POST of a valid sample: 204 when on, 404 when off.
//
// Headless Chrome, muted, SwiftShader. Prints one JSON line; exit 1 on a
// failed check or a console error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { makePerfSample } from '../dist/src/test_support/perf_sample_fixture.js';

const PORT = Number(process.env.PORT ?? '8473');
const EXPECT = process.env.EXPECT ?? 'on';
const ON = EXPECT === 'on';
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const WAIT_MS = Number(process.env.WAIT_MS ?? '16000');
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `nova-perf-mode-${process.pid}`);
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = `http://localhost:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const checks = {};
const failures = [];
function check(name, ok, detail) {
    checks[name] = detail === undefined ? ok : { ok, detail };
    if (!ok) failures.push(name);
}

// 1. The page's meta.
const html = await (await fetch(`${BASE}/`)).text();
const meta = /<meta name="nova-perf-stats" content="([^"]*)">/.exec(html)?.[1];
check('meta', meta === EXPECT, meta);

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 180000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-perf-mode-${process.pid}-${Date.now()}`),
});
const errors = [];
const perfRequests = [];
try {
    const page = await browser.newPage();
    page.on('console', m => {
        if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', e => errors.push(String(e)));
    page.on('request', r => {
        if (new URL(r.url()).pathname === '/perf_stats') {
            perfRequests.push(r.method());
        }
    });

    // 2. Preferences > Display.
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
        await page.waitForSelector('[data-testid="prefs-debug-buttons"]', { timeout: 10000 });
        const rows = await page.evaluate(() => ({
            perfStats: document.querySelector('[data-testid="prefs-perf-stats"]') !== null,
            debugButtons: document.querySelector('[data-testid="prefs-debug-buttons"]') !== null,
        }));
        check('perfStatsRow', rows.perfStats === ON, rows.perfStats);
        check('debugButtonsRow', rows.debugButtons, rows.debugButtons);
        // The debug-buttons box still toggles (and Cancel puts it back).
        const before = await page.$eval('[data-testid="prefs-debug-buttons"]', b => b.checked);
        await page.click('[data-testid="prefs-debug-buttons"]');
        const after = await page.$eval('[data-testid="prefs-debug-buttons"]', b => b.checked);
        check('debugButtonsToggles', after === !before);
        await page.screenshot({ path: path.join(OUT, `prefs_display_${EXPECT}.png`) });
        await page.keyboard.press('Escape');
    }

    // 3. In space past the first sample.
    await page.goto(`${BASE}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 120000, polling: 250 });
    await sleep(WAIT_MS);
    const telemetry = await page.evaluate(() => window.novaPerfTelemetry !== undefined);
    await page.screenshot({ path: path.join(OUT, `in_space_${EXPECT}.png`) });
    check('sampler', telemetry === ON, telemetry);
    check('perfRequests', ON ? perfRequests.length > 0 : perfRequests.length === 0,
        perfRequests.length);
} finally {
    await browser.close();
}

// 4. A manual POST of a valid sample.
const status = (await fetch(`${BASE}/perf_stats`, {
    method: 'POST', body: JSON.stringify(makePerfSample()),
    headers: { 'content-type': 'application/json' },
})).status;
check('manualPost', status === (ON ? 204 : 404), status);
check('consoleErrors', errors.length === 0, errors.slice(0, 5));

console.log(JSON.stringify({ expect: EXPECT, port: PORT, out: OUT, checks, failures }));
process.exit(failures.length ? 1 : 0);
