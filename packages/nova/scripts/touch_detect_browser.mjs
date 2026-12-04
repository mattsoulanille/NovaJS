/**
 * Headless-browser check of when the touch controls appear
 * (touch_controls.ts touchControlsMode / TouchControlsPresence).
 *
 *  1. wayland: a mouse-first browser that still reports touch support
 *     (Chrome on Linux/Wayland, touchscreen laptops): `--touch-events`
 *     (ontouchstart), a fine primary pointer, maxTouchPoints forced to 5.
 *     No controls on entering space or after a mouse click; a real touch
 *     brings them up (and still reaches the game view: not swallowed);
 *     the keyboard flying the ship hides them; the next touch shows them.
 *  2. coarse: a tablet emulation (coarse primary pointer): controls at
 *     once on entering space.
 *  3. coarse + ?touch=0: none, even after a touch.
 *  4. desktop + ?touch=1: controls at once.
 *
 *   PORT=<own server port> node scripts/touch_detect_browser.mjs
 *       [OUT=<dir>] [SYSTEM=nova:130] [PARTS=wayland,coarse,off,on]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passed and no page logged an error.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const PARTS = (process.env.PARTS ?? 'wayland,coarse,off,on').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const errors = [];
const check = (label, ok, detail) => {
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
};

async function withPage(name, extraArgs, setup, body) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox',
            '--window-size=1280,800', '--mute-audio', ...extraArgs],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(), `nova-touch-${process.pid}-${name}`),
    });
    try {
        const page = await browser.newPage();
        page.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
        page.on('console', m => {
            if (m.type() === 'error') {
                errors.push(`${name}: ${m.text().slice(0, 300)}`);
            }
        });
        await setup?.(page);
        await body(page);
    } finally {
        await browser.close();
    }
}

async function enterSpace(page, query = '') {
    await page.goto(`${BASE}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}${query}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 120000, polling: 250 });
    await wait(3000);
}

/** 'none' (not installed), 'hidden' or 'shown'. */
const controls = page => page.evaluate(() => {
    const stick = document.querySelector('.nova-joystick');
    const cluster = document.querySelector('.nova-touch-cluster');
    if (!stick || !cluster) {
        return 'none';
    }
    const visible = el => getComputedStyle(el).display !== 'none';
    return visible(stick) && visible(cluster) ? 'shown' : 'hidden';
});

const shot = (page, name) =>
    page.screenshot({ path: path.join(OUT, `touch_${name}.png`) });

async function touchTap(page, x, y) {
    const cdp = await page.createCDPSession();
    await cdp.send('Input.dispatchTouchEvent',
        { type: 'touchStart', touchPoints: [{ x, y }] });
    await wait(60);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await wait(300);
}

if (PARTS.includes('wayland')) {
    await withPage('wayland', ['--touch-events=enabled'], page =>
        page.evaluateOnNewDocument(() => {
            Object.defineProperty(Navigator.prototype, 'maxTouchPoints',
                { get: () => 5, configurable: true });
        }),
    async page => {
        await enterSpace(page);
        const env = await page.evaluate(() => ({
            maxTouchPoints: navigator.maxTouchPoints,
            ontouchstart: 'ontouchstart' in window,
            coarse: matchMedia('(pointer: coarse)').matches,
            fine: matchMedia('(pointer: fine)').matches,
        }));
        check('wayland: the browser reports touch with a fine primary pointer',
            env.maxTouchPoints > 0 && env.ontouchstart && !env.coarse && env.fine, env);
        check('wayland: no controls on entering space', await controls(page) === 'none',
            await controls(page));
        await shot(page, 'wayland_1_entered');

        // Counts the pointerdowns that reach the game view itself.
        await page.evaluate(() => {
            window.touchProbe = [];
            document.querySelector('canvas').addEventListener('pointerdown',
                e => window.touchProbe.push(e.pointerType));
        });
        await page.mouse.click(300, 200);
        await wait(300);
        check('wayland: still none after a mouse click', await controls(page) === 'none',
            await controls(page));

        await touchTap(page, 300, 200);
        check('wayland: a touch brings them up', await controls(page) === 'shown',
            await controls(page));
        const probe = await page.evaluate(() => window.touchProbe);
        check('wayland: that touch still reached the game view',
            probe.includes('touch'), probe);
        await shot(page, 'wayland_2_after_touch');

        await page.keyboard.down('ArrowUp');
        await wait(400);
        await page.keyboard.up('ArrowUp');
        await wait(300);
        check('wayland: flying with the keyboard hides them',
            await controls(page) === 'hidden', await controls(page));
        await shot(page, 'wayland_3_after_keyboard');

        await page.mouse.click(300, 200);
        await wait(300);
        check('wayland: a mouse click leaves them hidden',
            await controls(page) === 'hidden', await controls(page));
        await touchTap(page, 300, 200);
        check('wayland: the next touch shows them again',
            await controls(page) === 'shown', await controls(page));
        await shot(page, 'wayland_4_touch_again');
    });
}

const tablet = async page => {
    await page.setViewport({ width: 1194, height: 834, deviceScaleFactor: 1,
        isMobile: true, hasTouch: true, isLandscape: true });
};

if (PARTS.includes('coarse')) {
    await withPage('coarse', [], tablet, async page => {
        await enterSpace(page);
        const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
        check('coarse: the primary pointer is coarse', coarse);
        check('coarse: controls at once', await controls(page) === 'shown',
            await controls(page));
        await page.keyboard.down('ArrowUp');
        await wait(300);
        await page.keyboard.up('ArrowUp');
        await wait(300);
        check('coarse: the keyboard does not hide them', await controls(page) === 'shown',
            await controls(page));
        await shot(page, 'coarse_entered');
    });
}

if (PARTS.includes('off')) {
    await withPage('off', [], tablet, async page => {
        await enterSpace(page, '&touch=0');
        check('?touch=0 on a tablet: none', await controls(page) === 'none',
            await controls(page));
        await touchTap(page, 300, 200);
        check('?touch=0 on a tablet: still none after a touch',
            await controls(page) === 'none', await controls(page));
        await shot(page, 'touch0_tablet');
    });
}

if (PARTS.includes('on')) {
    await withPage('on', [], undefined, async page => {
        await enterSpace(page, '&touch=1');
        check('?touch=1 on a desktop: controls at once', await controls(page) === 'shown',
            await controls(page));
        await shot(page, 'touch1_desktop');
    });
}

check('no page errors', errors.length === 0, errors.slice(0, 8));
const failed = results.filter(ok => !ok).length;
console.log(`${results.length - failed}/${results.length} checks passed; screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
