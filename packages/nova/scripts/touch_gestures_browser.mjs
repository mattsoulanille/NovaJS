/**
 * Headless-browser check of the touch gestures (enhancement "Touch
 * gestures": tap_targeting.ts tells tap / hold / drag apart,
 * client/touch_gestures.ts maps them to the keys' inputs), driven with
 * REAL touch events (CDP Input.dispatchTouchEvent on a touch-emulating
 * page), never the mouse:
 *
 *   1. tap the radar             -> the star map opens (`m`)
 *   2. tap the secondary weapon  -> the active secondary changes (`w`)
 *   3. hold a stellar            -> it is selected and hailed (`y`)
 *   4. tap the target display    -> a ship is targeted (Tab)
 *   5. hold the target display   -> the target is hailed (`y`: a hulk
 *                                   says "No response.", as the key does)
 *   6. tap a disabled ship       -> it is targeted and `b` pressed: far
 *                                   off, "You're not close enough to board
 *                                   this ship." and it stays targeted;
 *                                   alongside, the plunder session opens
 *
 * plus: a finger held on the stick still steers and is no gesture, a swipe
 * across space does nothing, a hold on a stellar with the other thumb on
 * the stick still hails, and with the toggle off a tap on the radar does
 * nothing and a tap on a hulk only targets it.
 *
 * The on-screen TGT and SEC buttons (touch_controls.ts) show only with
 * the toggle off: at every layout size only the stick and the two fire
 * buttons are on screen; with the toggle off TGT and SEC come back, clear
 * of the bar and of the other controls at 1180x820 and 820x1180, a tap on
 * TGT targets a ship and one on SEC cycles the secondary, and with the
 * toggle on again they go.
 *
 * PARTS (comma list, default all):
 *   gestures  the six gestures in a two-player room: player 1 (a tablet,
 *             touch) does them, player 2 (a desktop browser in the same
 *             system) checks that it sees gesture 3's selection and
 *             gesture 6's target and boarding on player 1's ship.
 *   layout    screenshots and pane hit tests at iPad and foldable sizes,
 *             portrait and landscape; the radar and target-pane taps are
 *             repeated at every size.
 *   off       the toggle off (and the TGT / SEC buttons back).
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in: stock sÿst
 * 128 (Kania, a station at its centre) flies only disabled Enterprises
 * (gövt Flags 0x0800, as in booty_board_browser.mjs). Build it with:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sn <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/touch_gestures_browser.mjs --spec > tg.json
 *   (add "stock": "<canonical Nova_Data>/Nova Files" to tg.json)
 *   node ../../scripts/novaref/novaref.mjs plugin-make tg.json "<dir>/Plug-ins/E Touch Hulks.ndat" --data
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 *   PORT=<own server port> CHROME_PATH=<chrome> node scripts/touch_gestures_browser.mjs
 *       [OUT=<dir>] [PARTS=gestures,layout,off] [SECONDS=240]
 *   (from packages/nova)
 *
 * Exits 0 when every check passed and no page logged an error.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    console.log(JSON.stringify({
        name: 'E Touch Hulks',
        resources: [
            { type: 'gövt', id: 380, name: 'E Derelict', clone: 'gövt:128',
                set: { flags: 0x0800 } },
            { type: 'düde', id: 400, name: 'E Hulk', clone: 'düde:128',
                set: { ai: 1, govt: 380, flags: 0, ships: [139, ...none(15)],
                    probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128',
                override: true,
                set: { dudes: [400, ...none(7)], dudeProbs: [100, ...zero(7)],
                    avgShips: 4 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = 'nova:128';
const STATION = 'planet nova:137';
const HULK_SHIP = 'nova:139';
const SECONDS = Number(process.env.SECONDS ?? 240);
const PARTS = (process.env.PARTS ?? 'gestures,layout,off').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const errors = [];
const check = (label, ok, detail) => {
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`
        + `${detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
};

const browsers = [];
async function openPage(name, viewport) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows'],
        userDataDir: path.join(os.tmpdir(), `nova-tg-${process.pid}-${name}`),
    });
    browsers.push(browser);
    const page = await browser.newPage();
    await page.setViewport(viewport);
    page.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(`${name}: ${m.text().slice(0, 300)}`);
        }
    });
    page.cdp = await page.createCDPSession();
    return page;
}

const tablet = (width, height) => ({
    width, height, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
    isLandscape: width > height,
});

async function enterSpace(page, query = '') {
    await page.goto(`${BASE}/?reset=1&mute=1&system=${encodeURIComponent(SYSTEM)}`
        + `&ship=nova:164${query}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace'
        && window.communicator?.uuid, { timeout: 120000, polling: 250 });
    await wait(4000);
}

const shot = (page, name) =>
    page.screenshot({ path: path.join(OUT, `touch_gestures_${name}.png`) });

// ---------------------------------------------------------------- touch
/** Fingers down now, by id: CDP wants every active point on each event. */
function fingers(page) {
    const down = new Map();
    const points = () => [...down].map(([id, p]) => ({ id, x: p.x, y: p.y,
        radiusX: 10, radiusY: 10, force: 1 }));
    return {
        async down(id, x, y) {
            down.set(id, { x, y });
            await page.cdp.send('Input.dispatchTouchEvent',
                { type: 'touchStart', touchPoints: points() });
        },
        async move(id, x, y) {
            down.set(id, { x, y });
            await page.cdp.send('Input.dispatchTouchEvent',
                { type: 'touchMove', touchPoints: points() });
        },
        async up(id) {
            down.delete(id);
            await page.cdp.send('Input.dispatchTouchEvent',
                { type: 'touchEnd', touchPoints: points() });
        },
    };
}

async function tap(page, x, y, ms = 60) {
    const f = fingers(page);
    await f.down(0, x, y);
    await wait(ms);
    await f.up(0);
    await wait(400);
}

async function hold(page, x, y, ms = 800) {
    const f = fingers(page);
    await f.down(0, x, y);
    await wait(ms);
    await f.up(0);
    await wait(400);
}

// ---------------------------------------------------------------- reads
/**
 * The local player's state off the display world (or, with `peerId`,
 * that player's ship as this page sees it).
 */
const readPlayer = (page, peerId) => page.evaluate((peer, hulkShip) => {
    const world = window.displayWorld;
    const me = peer ?? window.communicator?.uuid;
    let space;
    let scale = 1;
    for (const [r, v] of world?.resources ?? []) {
        if (r.name === 'SpaceContainer') {
            space = v.position;
        }
        if (r.name === 'DisplayScale') {
            scale = v.global || 1;
        }
    }
    const out = { hulks: [], planets: {} };
    for (const [uuid, entity] of world?.entities ?? []) {
        const c = {};
        for (const [k, v] of entity.components) {
            c[k.name] = v;
        }
        const m = c.MovementState;
        if (!m) {
            continue;
        }
        const screen = space ? {
            x: (m.position.x + space.x) * scale, y: (m.position.y + space.y) * scale,
        } : undefined;
        if (c.PlanetComponent || c.Planet) {
            out.planets[uuid] = screen;
        }
        if ((c.DisabledComponent || c.Disabled) && c.Ship?.id === hulkShip) {
            out.hulks.push({ uuid, screen, x: m.position.x, y: m.position.y,
                vx: m.velocity.x, vy: m.velocity.y, rotation: m.rotation.angle,
                boardedBy: c.Boarded?.active ? c.Boarded.boarder : undefined });
        }
        if (c.ControlledBy?.peerId === me) {
            out.me = {
                uuid, screen, x: m.position.x, y: m.position.y,
                vx: m.velocity.x, vy: m.velocity.y, rotation: m.rotation.angle,
                target: c.TargetComponent?.target,
                planetTarget: c.PlanetTargetComponent?.target,
                secondary: c.ActiveSecondaryWeapon?.secondary ?? null,
                boarding: c.Boarding ? c.Boarding.target : undefined,
            };
        }
    }
    return out;
}, peerId, HULK_SHIP);

/** The status line's text while it shows ('' when dark). */
const statusLine = page => page.evaluate(() => {
    let found;
    (function walk(c) {
        if (found) {
            return;
        }
        if (c.name === 'StatusLine') {
            found = c;
            return;
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    return found && found.worldVisible && found.alpha > 0
        ? (found.children[0]?.text ?? '') : '';
});

/** Which overlays are open. */
const overlays = page => page.evaluate(() => {
    let starmap = false;
    for (const [r, v] of window.displayWorld?.resources ?? []) {
        if (r.name === 'Starmap') {
            starmap = !!(v.container?.worldVisible ?? v.visible);
        }
    }
    return {
        starmap,
        hail: !!window.novaHailDialog?.container?.worldVisible,
    };
});

/**
 * The client rect of each status-bar pane (CSS px): the bar's container
 * bounds plus its ïntf data areas, over the global scale.
 */
const paneRects = page => page.evaluate(() => {
    let bar;
    let global = 1;
    for (const [r, v] of window.displayWorld?.resources ?? []) {
        if (r.name === 'StatusBar') {
            bar = v;
        }
        if (r.name === 'DisplayScale') {
            global = v.global || 1;
        }
    }
    if (!bar) {
        return undefined;
    }
    // Bar-local -> the renderer root's logical units -> CSS px.
    const rect = (x, y, w, h) => {
        const tl = bar.container.toGlobal({ x, y });
        const br = bar.container.toGlobal({ x: x + w, y: y + h });
        return { x: tl.x * global, y: tl.y * global,
            w: (br.x - tl.x) * global, h: (br.y - tl.y) * global };
    };
    const area = a => rect(a.position[0], a.position[1], a.size[0], a.size[1]);
    const areas = bar.statusBarData.dataAreas;
    return {
        bar: rect(0, 0, bar.width, bar.container.height),
        radar: area(areas.radar), weapons: area(areas.weapons),
        targeting: area(areas.targeting),
    };
});
const centre = r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

const domRects = page => page.evaluate(() => {
    // Only what is on screen: a hidden button (display: none) has no box.
    const rect = sel => [...document.querySelectorAll(sel)]
        .filter(el => el.getClientRects().length > 0).map(el => {
            const b = el.getBoundingClientRect();
            return { x: b.x, y: b.y, w: b.width, h: b.height,
                label: el.textContent };
        });
    return { stick: rect('.nova-joystick')[0], buttons: rect('.nova-touch-button') };
});
const labels = dom => dom.buttons.map(b => b.label).join(' ');
const FIRE_ONLY = '✹ ◆';
const ALL_BUTTONS = 'TGT SEC ✹ ◆';

/** The stick and buttons all on screen, clear of the bar and each other:
 * the clashes (empty when the layout is good). */
function layoutClashes(dom, panes, width, height) {
    const controls = [dom.stick, ...dom.buttons];
    const onScreen = r => r.x >= 0 && r.y >= 0 && r.x + r.w <= width + 0.5
        && r.y + r.h <= height + 0.5;
    return controls.filter(c => !onScreen(c) || overlap(c, panes.bar)
        || controls.some(d => d !== c && overlap(c, d)));
}
const overlap = (a, b) => a && b && a.x < b.x + b.w && b.x < a.x + a.w
    && a.y < b.y + b.h && b.y < a.y + a.h;

async function closeOverlays(page) {
    for (let i = 0; i < 4; i++) {
        const o = await overlays(page);
        if (!o.starmap && !o.hail) {
            return;
        }
        await page.keyboard.press(o.starmap ? 'KeyM' : 'Escape');
        await wait(700);
    }
}

async function waitFor(fn, ms = 4000, step = 100) {
    const end = Date.now() + ms;
    let value;
    while (Date.now() < end) {
        value = await fn();
        if (value) {
            return value;
        }
        await wait(step);
    }
    return value;
}

// ---------------------------------------------------------------- flying
/** The smallest signed turn from heading `from` to heading `to`. */
const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const heading = (dx, dy) => Math.atan2(dx, -dy);

/**
 * Flies player 1 onto `hulkUuid` with the keyboard (booty_board's loop):
 * at rest on it, hull lined up with the hulk's axis. Returns whether it
 * got there. The keys only park the ship; the board itself is a tap.
 */
async function parkOnHulk(page, hulkUuid) {
    const held = new Set();
    const holdKeys = async (...keys) => {
        for (const key of [...held]) {
            if (!keys.includes(key)) {
                await page.keyboard.up(key);
                held.delete(key);
            }
        }
        for (const key of keys) {
            if (!held.has(key)) {
                await page.keyboard.down(key);
                held.add(key);
            }
        }
    };
    const start = Date.now();
    try {
        while (Date.now() - start < SECONDS * 1000) {
            const s = await readPlayer(page);
            const hulk = s.hulks.find(h => h.uuid === hulkUuid);
            if (!s.me || !hulk) {
                await wait(100);
                continue;
            }
            const dx = hulk.x - s.me.x;
            const dy = hulk.y - s.me.y;
            const d = Math.max(Math.abs(dx), Math.abs(dy));
            const speed = Math.hypot(s.me.vx - hulk.vx, s.me.vy - hulk.vy);
            const bearing = heading(dx, dy);
            const course = heading(s.me.vx - hulk.vx, s.me.vy - hulk.vy);
            const facing = Math.abs(turn(s.me.rotation, bearing));
            const retro = Math.abs(turn(s.me.rotation, course + Math.PI));
            if (d < 20) {
                if (speed > 3) {
                    await holdKeys(...(retro < 0.3 ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown']));
                } else {
                    const same = turn(s.me.rotation, hulk.rotation);
                    const opposite = turn(s.me.rotation, hulk.rotation + Math.PI);
                    const off = Math.abs(same) < Math.abs(opposite) ? same : opposite;
                    if (Math.abs(off) > 0.15) {
                        await holdKeys(off > 0 ? 'ArrowRight' : 'ArrowLeft');
                    } else {
                        await holdKeys();
                        return true;
                    }
                }
            } else {
                const wanted = Math.min(140, Math.max(10, d * 0.35));
                const wide = speed > 15 && Math.abs(turn(course, bearing)) > 0.5;
                if (speed > wanted + 8 || wide) {
                    await holdKeys(...(retro < 0.3 ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown']));
                } else if (speed < wanted) {
                    await holdKeys(...(facing < 0.15 ? ['KeyA', 'ArrowUp'] : ['KeyA']));
                } else {
                    await holdKeys();
                }
            }
            await wait(50);
        }
        return false;
    } finally {
        await holdKeys();
    }
}

/** Brings player 1 to rest with the keys (Down turns retrograde). */
async function stopShip(page) {
    for (let i = 0; i < 200; i++) {
        const s = await readPlayer(page);
        const speed = Math.hypot(s.me.vx, s.me.vy);
        if (speed < 2) {
            break;
        }
        const retro = Math.abs(turn(s.me.rotation, heading(s.me.vx, s.me.vy) + Math.PI));
        await page.keyboard.down('ArrowDown');
        if (retro < 0.3) {
            await page.keyboard.down('ArrowUp');
        }
        await wait(50);
        await page.keyboard.up('ArrowUp');
        await page.keyboard.up('ArrowDown');
    }
}

// ================================================================ parts
if (PARTS.includes('gestures')) {
    const p1 = await openPage('p1', tablet(1180, 820));
    await enterSpace(p1);
    const p2 = await openPage('p2', { width: 1280, height: 800, deviceScaleFactor: 1 });
    await enterSpace(p2, '&touch=0');
    const p1Peer = await p1.evaluate(() => window.communicator.uuid);
    // The observer has to see player 1 before anything is judged.
    const seen = await waitFor(async () => (await readPlayer(p2, p1Peer)).me, 30000, 500);
    check('mp: player 2 sees player 1\'s ship', !!seen);
    await shot(p1, 'p1_entered');

    const panes = await paneRects(p1);
    check('the status bar\'s panes are found', !!panes, panes);

    // 1. Radar -> map.
    await tap(p1, centre(panes.radar).x, centre(panes.radar).y);
    const map = await waitFor(async () => (await overlays(p1)).starmap);
    check('1. a tap on the radar opens the star map', map);
    await shot(p1, '1_radar_map');
    await closeOverlays(p1);

    // 2. Secondary weapon -> nextSecondary.
    const before2 = (await readPlayer(p1)).me.secondary;
    const wy = centre(panes.weapons).y;
    // The line is 15 px; a finger 12 px above its centre still hits it.
    await tap(p1, centre(panes.weapons).x, wy - 12);
    const after2 = await waitFor(async () => {
        const s = (await readPlayer(p1)).me.secondary;
        return s !== before2 ? s : undefined;
    });
    check('2. a tap on the secondary weapon cycles it', after2 !== undefined
        && after2 !== before2, { before: before2, after: after2 ?? null });
    await shot(p1, '2_secondary');

    // 3. Hold a stellar -> select + hail, seen by player 2.
    let s = await readPlayer(p1);
    const station = s.planets[STATION];
    await hold(p1, station.x, station.y, 800);
    const hailed = await waitFor(async () => (await overlays(p1)).hail, 5000);
    s = await readPlayer(p1);
    check('3. a hold on the station opens its hail', hailed);
    check('3. ...and selects it', s.me.planetTarget === STATION, s.me.planetTarget);
    await shot(p1, '3_hold_station_hail');
    const seen3 = await waitFor(async () =>
        (await readPlayer(p2, p1Peer)).me?.planetTarget === STATION, 8000);
    check('3. mp: player 2 sees player 1\'s stellar selection', seen3,
        (await readPlayer(p2, p1Peer)).me?.planetTarget);
    await closeOverlays(p1);

    // 4. Target display -> nextTarget.
    await tap(p1, centre(panes.targeting).x, centre(panes.targeting).y);
    const target4 = await waitFor(async () => (await readPlayer(p1)).me.target);
    check('4. a tap on the target display targets a ship', !!target4, target4);
    await tap(p1, centre(panes.targeting).x, centre(panes.targeting).y);
    const target4b = await waitFor(async () => {
        const t = (await readPlayer(p1)).me.target;
        return t !== target4 ? (t ?? 'none') : undefined;
    });
    check('4. ...and a second tap cycles to the next', !!target4b, target4b);
    await shot(p1, '4_target_cycle');

    // 5. Hold the target display -> hail the target (a hulk: "No response.").
    if (!(await readPlayer(p1)).me.target) {
        await tap(p1, centre(panes.targeting).x, centre(panes.targeting).y);
    }
    await hold(p1, centre(panes.targeting).x, centre(panes.targeting).y, 800);
    const said5 = await waitFor(async () => {
        const line = await statusLine(p1);
        const o = await overlays(p1);
        return o.hail ? 'dialog' : /No response/.test(line) ? line : undefined;
    }, 4000);
    check('5. a hold on the target display hails the target', !!said5, said5);
    await shot(p1, '5_hold_target_hail');
    await closeOverlays(p1);

    // Not a gesture: a finger held on the stick steers (and hails nothing).
    const stick = (await domRects(p1)).stick;
    s = await readPlayer(p1);
    const v0 = Math.hypot(s.me.vx, s.me.vy);
    const f = fingers(p1);
    const cx = stick.x + stick.w / 2;
    const cy = stick.y + stick.h / 2;
    await f.down(0, cx, cy);
    await f.move(0, cx, cy - stick.h / 2);
    await wait(900);
    s = await readPlayer(p1);
    await f.up(0);
    await wait(400);
    const o0 = await overlays(p1);
    check('a finger held on the stick still steers and thrusts',
        Math.hypot(s.me.vx, s.me.vy) > v0 + 20, { from: v0, to: Math.hypot(s.me.vx, s.me.vy) });
    check('...and is no gesture (no hail, no map)', !o0.hail && !o0.starmap, o0);

    // Not a gesture: a swipe across space.
    const targetBeforeSwipe = (await readPlayer(p1)).me.target;
    s = await readPlayer(p1);
    const st = s.planets[STATION];
    await f.down(0, st.x - 60, st.y);
    for (let i = 1; i <= 6; i++) {
        await f.move(0, st.x - 60 + i * 20, st.y);
        await wait(40);
    }
    await wait(700);
    await f.up(0);
    await wait(500);
    const o1 = await overlays(p1);
    check('a swipe across the station is neither a tap nor a hold',
        !o1.hail && (await readPlayer(p1)).me.target === targetBeforeSwipe
        && !(await p1.evaluate(() => window.novaAutopilot?.active)), o1);

    // Both thumbs: the stick held while the other finger holds the station.
    s = await readPlayer(p1);
    const st2 = s.planets[STATION];
    await f.down(0, cx, cy);
    await f.move(0, cx + 30, cy);
    await f.down(1, st2.x, st2.y);
    await wait(800);
    await f.up(1);
    await f.up(0);
    const hailed2 = await waitFor(async () => (await overlays(p1)).hail, 4000);
    check('a hold on the station with the other thumb on the stick hails it',
        hailed2);
    await shot(p1, '3b_hold_with_stick');
    await closeOverlays(p1);

    // 6. Tap a disabled ship: far off, the key's refusal and a target.
    s = await readPlayer(p1);
    const onScreen = h => h.screen && h.screen.x > 40 && h.screen.y > 40
        && h.screen.x < panes.bar.x - 40 && h.screen.y < 780;
    let hulk = s.hulks.find(onScreen);
    if (!hulk) {
        // None in view: fly toward the nearest until one is.
        const nearest = [...s.hulks].sort((a, b) =>
            Math.hypot(a.x - s.me.x, a.y - s.me.y)
            - Math.hypot(b.x - s.me.x, b.y - s.me.y))[0];
        for (let i = 0; i < 40 && !hulk; i++) {
            s = await readPlayer(p1);
            if (!s.me.target || s.me.target !== nearest.uuid) {
                await tap(p1, centre(panes.targeting).x, centre(panes.targeting).y);
            }
            await p1.keyboard.down('KeyA');
            await p1.keyboard.down('ArrowUp');
            await wait(250);
            await p1.keyboard.up('ArrowUp');
            await p1.keyboard.up('KeyA');
            await wait(400);
            s = await readPlayer(p1);
            hulk = s.hulks.find(h => onScreen(h)
                && Math.hypot(h.x - s.me.x, h.y - s.me.y) > 200);
        }
    }
    check('6. a hulk is on screen to tap', !!hulk, hulk?.uuid);
    if (hulk) {
        // At rest, so the refusal is the range one (moving, b says "too
        // fast" first, which the tap says just the same).
        await stopShip(p1);
        s = await readPlayer(p1);
        hulk = s.hulks.find(h => h.uuid === hulk.uuid);
        await tap(p1, hulk.screen.x, hulk.screen.y);
        const said6 = await waitFor(async () => {
            const line = await statusLine(p1);
            return /not close enough|too fast/.test(line) ? line : undefined;
        }, 4000);
        s = await readPlayer(p1);
        check('6. a tap on a far hulk says what b says', !!said6, said6
            ?? await statusLine(p1));
        check('6. ...and leaves it targeted', s.me.target === hulk.uuid,
            { target: s.me.target, hulk: hulk.uuid });
        check('6. ...and opens no session', s.me.boarding === undefined);
        await shot(p1, '6a_far_hulk');
        const seen6 = await waitFor(async () =>
            (await readPlayer(p2, p1Peer)).me?.target === hulk.uuid, 8000);
        check('6. mp: player 2 sees player 1 target the hulk', seen6,
            (await readPlayer(p2, p1Peer)).me?.target);

        // Alongside: the same tap boards.
        const parked = await parkOnHulk(p1, hulk.uuid);
        check('6. (parked alongside the hulk with the keys)', parked);
        let boarded;
        for (let i = 0; i < 6 && parked && !boarded; i++) {
            s = await readPlayer(p1);
            const h = s.hulks.find(x => x.uuid === hulk.uuid);
            await tap(p1, h.screen.x, h.screen.y);
            boarded = await waitFor(async () =>
                (await readPlayer(p1)).me.boarding, 2500);
            if (!boarded) {
                console.log(`  (board tap ${i + 1}: "${await statusLine(p1)}"; re-parking)`);
                await parkOnHulk(p1, hulk.uuid);
            }
        }
        check('6. a tap on the hulk alongside boards it (plunder session)',
            boarded === hulk.uuid, boarded);
        await wait(1200);
        await shot(p1, '6b_boarded');
        const seen6b = await waitFor(async () => {
            const view = await readPlayer(p2, p1Peer);
            return view.me?.boarding === hulk.uuid
                || view.hulks.find(x => x.uuid === hulk.uuid)?.boardedBy
                === view.me?.uuid;
        }, 8000);
        check('6. mp: player 2 sees player 1 board the hulk', seen6b,
            (await readPlayer(p2, p1Peer)).me);
        await shot(p2, '6c_observer');
    }
    await Promise.all([p1, p2].map(p => p.browser().close()));
}

if (PARTS.includes('layout')) {
    const sizes = [
        ['ipad_1024x768', 1024, 768], ['ipad_768x1024', 768, 1024],
        ['ipad_1180x820', 1180, 820], ['ipad_820x1180', 820, 1180],
        ['ipad_1366x1024', 1366, 1024], ['ipad_1024x1366', 1024, 1366],
        ['fold_884x1104', 884, 1104], ['fold_1104x884', 1104, 884],
    ];
    const page = await openPage('layout', tablet(sizes[0][1], sizes[0][2]));
    await enterSpace(page);
    for (const [name, width, height] of sizes) {
        await page.setViewport(tablet(width, height));
        await wait(1500);
        await shot(page, `layout_${name}`);
        const panes = await paneRects(page);
        const dom = await domRects(page);
        const onScreen = r => r.x >= 0 && r.y >= 0 && r.x + r.w <= width + 0.5
            && r.y + r.h <= height + 0.5;
        const clash = layoutClashes(dom, panes, width, height);
        check(`${name}: the radar, weapon and target panes are on screen`,
            [panes.radar, panes.weapons, panes.targeting].every(onScreen),
            { bar: panes.bar });
        check(`${name}: only the fire buttons, no TGT / SEC (gestures on)`,
            labels(dom) === FIRE_ONLY, labels(dom));
        check(`${name}: the stick and buttons are on screen, clear of the bar `
            + 'and of each other', clash.length === 0, clash);
        // Space left for flying, beside the bar.
        console.log(`     ${name}: bar ${panes.bar.w.toFixed(0)}x${panes.bar.h.toFixed(0)}`
            + ` at x ${panes.bar.x.toFixed(0)}, space ${(panes.bar.x).toFixed(0)} px wide;`
            + ` stick ${JSON.stringify(dom.stick)}`);
        await tap(page, centre(panes.radar).x, centre(panes.radar).y);
        const map = await waitFor(async () => (await overlays(page)).starmap, 3000);
        check(`${name}: a tap on the radar opens the map`, map);
        await closeOverlays(page);
        const t0 = (await readPlayer(page)).me.target;
        await tap(page, centre(panes.targeting).x, centre(panes.targeting).y);
        const t1 = await waitFor(async () => {
            const t = (await readPlayer(page)).me.target;
            return t !== t0 ? (t ?? 'none') : undefined;
        }, 3000);
        check(`${name}: a tap on the target display cycles the target`, !!t1);
    }
    await page.browser().close();
}

if (PARTS.includes('off')) {
    const page = await openPage('off', tablet(1180, 820));
    await enterSpace(page);
    await page.evaluate(() => {
        window.novaSettings.enhancements = { enhTouchGestures: false };
    });
    await wait(300);
    const panes = await paneRects(page);
    // The TGT and SEC buttons are back, laid out clear of everything at
    // both test sizes, and they work.
    for (const [width, height] of [[820, 1180], [1180, 820]]) {
        await page.setViewport(tablet(width, height));
        await wait(1500);
        const dom = await domRects(page);
        const sizePanes = await paneRects(page);
        check(`off ${width}x${height}: TGT and SEC are back`,
            labels(dom) === ALL_BUTTONS, labels(dom));
        const clash = layoutClashes(dom, sizePanes, width, height);
        check(`off ${width}x${height}: the stick and buttons are on screen, `
            + 'clear of the bar and of each other', clash.length === 0, clash);
        await shot(page, `off_buttons_${width}x${height}`);
    }
    await tap(page, centre(panes.radar).x, centre(panes.radar).y);
    check('off: a tap on the radar does nothing', !(await overlays(page)).starmap);
    await tap(page, centre(panes.targeting).x, centre(panes.targeting).y);
    check('off: a tap on the target display does nothing',
        !(await readPlayer(page)).me.target);
    let s = await readPlayer(page);
    await hold(page, s.planets[STATION].x, s.planets[STATION].y, 800);
    s = await readPlayer(page);
    check('off: a hold on the station does nothing',
        !(await overlays(page)).hail && !s.me.planetTarget);
    const hulk = s.hulks.find(h => h.screen && h.screen.x > 40 && h.screen.y > 40
        && h.screen.x < panes.bar.x - 40 && h.screen.y < 780);
    if (hulk) {
        await tap(page, hulk.screen.x, hulk.screen.y);
        s = await readPlayer(page);
        const line = await statusLine(page);
        check('off: a tap on a hulk only targets it', s.me.target === hulk.uuid
            && !/close enough|too fast/.test(line), { target: s.me.target, line });
    } else {
        console.log('     off: no hulk on screen; the hulk tap was not tried');
    }
    await shot(page, 'off');
    const button = async label =>
        (await domRects(page)).buttons.find(b => b.label === label);
    {
        const tgt = await button('TGT');
        const t0 = (await readPlayer(page)).me.target;
        await tap(page, centre(tgt).x, centre(tgt).y);
        const t1 = await waitFor(async () => {
            const t = (await readPlayer(page)).me.target;
            return t !== t0 ? (t ?? 'none') : undefined;
        }, 3000);
        check('off: a tap on TGT cycles the target', !!t1, t1);
        const sec = await button('SEC');
        const before = (await readPlayer(page)).me.secondary;
        await tap(page, centre(sec).x, centre(sec).y);
        const after = await waitFor(async () => {
            const id = (await readPlayer(page)).me.secondary;
            return id !== before ? (id ?? 'none') : undefined;
        }, 3000);
        check('off: a tap on SEC cycles the secondary', !!after,
            { before, after });
    }
    await page.evaluate(() => {
        window.novaSettings.enhancements = { enhTouchGestures: true };
    });
    await wait(300);
    const dom = await domRects(page);
    check('on again: TGT and SEC go', labels(dom) === FIRE_ONLY, labels(dom));
    await shot(page, 'on_again');
    await page.browser().close();
}

for (const browser of browsers) {
    await browser.close().catch(() => {});
}
console.log(`errors: ${errors.length ? `\n  ${errors.join('\n  ')}` : 'none'}`);
const ok = results.length > 0 && results.every(Boolean) && errors.length === 0;
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
