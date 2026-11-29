/**
 * Headless-browser check of the map opened from the mission-info dialog
 * (`i`, then `m`; spaceport/mission_info.ts MissionInfoOpenMap, reference
 * "Mission list -> map (missionmap)"): a fresh pilot starts in Sol, lands
 * on Earth, takes the first jobs on the Mission BBS, and then
 *   - docked: `i`, `m` (the map over the dialog, the selected mission's
 *     green marks), `m` again (back in the dialog, same row), Down, `m`
 *     (the marks follow the selection), the route kept;
 *   - in flight: the same after Leave.
 * Screenshots go to OUT; exits 1 on a failed check or any page error.
 *
 *   PORT=<own server port> node scripts/mission_info_map_browser.mjs [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SOL = 'nova:130';
const EARTH = 'nova:128';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-mission-map-${process.pid}`),
});
const errors = [];
const failures = [];
const check = (ok, what) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
};
const wait = ms => new Promise(r => setTimeout(r, ms));
let shots = 0;
try {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const shot = async label => {
        const file = path.join(OUT,
            `${String(++shots).padStart(2, '0')}-${label}.png`);
        await page.screenshot({ path: file });
        console.log(`     shot ${file}`);
    };
    const key = async code => {
        await page.evaluate(c => document.dispatchEvent(new KeyboardEvent(
            'keydown', { code: c, key: c, bubbles: true })), code);
        await wait(60);
        await page.evaluate(c => document.dispatchEvent(new KeyboardEvent(
            'keyup', { code: c, key: c, bubbles: true })), code);
        await wait(700);
    };
    /** What is up: the dialog, the map (and its marks), the route. */
    const state = () => page.evaluate(() => {
        const find = (node, name) => {
            if (!node) return undefined;
            if (node.name === name) return node;
            for (const child of node.children ?? []) {
                const hit = find(child, name);
                if (hit) return hit;
            }
            return undefined;
        };
        const info = find(window.app.stage, 'MissionInfo');
        const map = window.novaStarmap;
        const dialog = info && /** @type {any} */ (info);
        return {
            info: !!info?.visible,
            map: !!map?.container.visible,
            viewed: (map?.systemGraph?.viewedMarks ?? []).map(m => m.systemId),
            orange: (map?.systemGraph?.missionMarks ?? [])
                .map(m => `${m.systemId}:${m.missionId}`),
            viewedIds: (map?.systemGraph?.viewedMarks ?? []).map(m => m.missionId),
            route: map?.systemGraph?.getEffectiveRoute?.() ?? [],
            client: window.novaClientState?.().kind,
            dialogHasRows: !!dialog,
        };
    });
    const waitFor = async (pred, what, ms = 20000) => {
        const until = Date.now() + ms;
        let s;
        while (Date.now() < until) {
            s = await state();
            if (pred(s)) {
                return s;
            }
            await wait(200);
        }
        check(false, `${what} (timed out: ${JSON.stringify(s)})`);
        return s;
    };

    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SOL}`
        + '&enter=1', { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.novaClientState?.().kind === 'inSpace', { timeout: 180000 });
    await wait(3000);

    // A route to plot before anything else: one hop, kept throughout.
    await key('KeyM');
    await waitFor(s => s.map, 'flight map opens');
    await key('Tab');
    const routeBefore = (await state()).route;
    check(routeBefore.length === 1, `a one-hop route is plotted (${routeBefore})`);
    await key('KeyM');
    await waitFor(s => !s.map, 'flight map closes');

    // Land on Earth.
    const earth = await page.evaluate(id => {
        for (const [uuid, entity] of window.displayWorld.entities) {
            for (const [component, value] of entity.components) {
                if (component.name === 'PlanetData' && value.id === id) {
                    return uuid;
                }
            }
        }
        return undefined;
    }, EARTH);
    check(!!earth, 'Earth is in Sol');
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), earth);
    await page.waitForFunction(() => window.novaClientState?.().kind === 'landed',
        { timeout: 180000 });
    await wait(4000);
    // Landing popups (a fresh pilot's first-landing offer): decline them.
    for (let i = 0; i < 8; i++) {
        if (!await dismissPopup(page)) break;
        await wait(800);
    }
    await shot('landed');

    // The Mission BBS: take the first two jobs that will go.
    await key('KeyN');
    await page.waitForFunction(() => window.novaMissionBoard?.container.visible,
        { timeout: 20000 });
    await wait(1500);
    // m in the BBS: the map over the board, the listing's green (a stock
    // Ferry / Delivery job carries Flags 0x0100), back to the board.
    await key('KeyM');
    let b = await waitFor(st => st.map, 'BBS m opens the map');
    check(b.viewed.length > 0, `BBS map marks the listing: ${b.viewed}`);
    await shot('bbs-map');
    await key('KeyM');
    b = await waitFor(st => !st.map, 'm closes the BBS map');
    check(await page.evaluate(() => window.novaMissionBoard.container.visible),
        'back in the BBS');
    // Take the first two jobs that will go. An accept with a briefing puts
    // it up as a popup over the board, holding the board's keys: `m` must
    // not open the map over it.
    const taken = [];
    let briefings = 0;
    for (let i = 0; i < 8 && taken.length < 2; i++) {
        const accepted = await page.evaluate(async () => {
            const board = window.novaMissionBoard;
            if (!board.container.visible) return { closed: true };
            const before = board.offers.length;
            const row = board.rows[board.selectedIndex];
            board.accept();
            await new Promise(r => setTimeout(r, 1200));
            if (board.offers.length < before && row?.kind === 'offer') {
                return { name: row.offer.data.name };
            }
            board.moveSelection(1);
            return {};
        });
        if (accepted.closed) break;
        if (accepted.name) taken.push(accepted.name);
        const popupUp = () => page.evaluate(() =>
            !!window.novaMissionBoard?.popup?.container.visible);
        if (await popupUp()) {
            briefings++;
            await key('KeyM');
            const st = await state();
            check(!st.map, 'm opens no map over the accept\'s briefing popup');
            await shot(`bbs-briefing-${briefings}`);
            for (let j = 0; j < 4 && await popupUp(); j++) {
                await dismissPopup(page);
                await wait(800);
            }
            check(!(await state()).map, 'still no map once the popup is answered');
        }
    }
    console.log(`     briefing popups seen: ${briefings}`);
    if (briefings === 0) {
        // No job here briefs: put a stand-in briefing up through the
        // board's own accept-popup path (keys held while it is up).
        const shown = page.evaluate(() => window.novaMissionBoard
            .showAcceptPopups([{ text: 'Stand-in briefing.', pict: null }]));
        await wait(800);
        const up = await page.evaluate(() =>
            !!window.novaMissionBoard.popup.container.visible);
        check(up, 'the stand-in briefing popup is up over the board');
        await key('KeyM');
        check(!(await state()).map,
            'm opens no map over the briefing popup');
        await shot('bbs-briefing-standin');
        await dismissPopup(page);
        await shown;
        await wait(800);
        await key('KeyM');
        const after = await waitFor(st => st.map,
            'm opens the map once the popup is answered');
        check(after.map, 'the board\'s m works again');
        await key('KeyM');
        await waitFor(st => !st.map, 'm closes it');
    }
    await page.evaluate(() => {
        const board = window.novaMissionBoard;
        if (board.container.visible) board.done();
    });
    for (let i = 0; i < 8; i++) {
        if (!await dismissPopup(page)) break;
        await wait(800);
    }
    check(taken.length > 0, `accepted BBS jobs: ${JSON.stringify(taken)}`);
    await wait(1500);

    // Docked: i, m.
    await key('KeyI');
    await waitFor(s => s.info, 'docked i opens the mission dialog');
    await shot('docked-info');
    await key('KeyM');
    let s = await waitFor(st => st.map, 'docked m opens the map over the dialog');
    check(s.info, 'the dialog stays up under the docked map');
    check(s.viewed.length > 0, `docked map marks the selection: ${s.viewed}`);
    check(!s.orange.some(o => s.viewedIds.some(id => o.endsWith(`:${id}`))),
        `the selection's own orange is gone (${s.orange})`);
    check(JSON.stringify(s.route) === JSON.stringify(routeBefore),
        `docked map keeps the route (${s.route})`);
    await shot('docked-map-row1');
    const firstMarks = s.viewed;
    await key('KeyM');
    s = await waitFor(st => !st.map, 'm closes the docked map');
    check(s.info, 'closing the map returns to the dialog');
    await key('ArrowDown');
    await key('KeyM');
    s = await waitFor(st => st.map, 'docked m again, second row');
    check(taken.length < 2 || JSON.stringify(s.viewed) !== JSON.stringify(firstMarks),
        `the marks follow the selection: ${firstMarks} -> ${s.viewed}`);
    await shot('docked-map-row2');
    await key('KeyM');
    await waitFor(st => !st.map, 'm closes the docked map again');
    await key('KeyI');
    await waitFor(st => !st.info, 'i closes the dialog');

    // Leave, then the same in flight.
    await key('Enter');
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 120000 });
    await wait(3000);
    await key('KeyI');
    await waitFor(st => st.info, 'flight i opens the mission dialog');
    await key('KeyM');
    s = await waitFor(st => st.map, 'flight m opens the map over the dialog');
    check(s.info, 'the dialog stays up under the flight map');
    check(JSON.stringify(s.viewed) === JSON.stringify(firstMarks),
        `flight map marks the first row: ${s.viewed}`);
    check(JSON.stringify(s.route) === JSON.stringify(routeBefore),
        `flight map keeps the route (${s.route})`);
    await shot('flight-map-row1');
    await key('KeyM');
    s = await waitFor(st => !st.map, 'm closes the flight map');
    check(s.info, 'back in the flight dialog');
    await shot('flight-info-after');
    await key('KeyI');
    s = await waitFor(st => !st.info, 'i closes the flight dialog');
    // A plain m afterwards: no green marks.
    await key('KeyM');
    s = await waitFor(st => st.map, 'plain flight m');
    check(s.viewed.length === 0, `a plain map has no green marks (${s.viewed})`);
    await shot('flight-map-plain');
    await key('KeyM');
} finally {
    await browser.close();
}
console.log(errors.length ? `page errors:\n  ${errors.join('\n  ')}` : 'no page errors');
if (failures.length || errors.length) {
    process.exit(1);
}

/** Clicks the first button (Decline/No/Okay first) on a visible
 * OfferPopup or NewsDialog, returning its label, or undefined when none
 * is up (landing_round_trips.mjs). */
async function dismissPopup(page) {
    const target = await page.evaluate(() => {
        const find = (node, pred, out = []) => {
            if (!node || !node.visible) return out;
            if (pred(node)) out.push(node);
            for (const child of node.children ?? []) find(child, pred, out);
            return out;
        };
        const popups = find(window.app.stage,
            n => (n.name === 'OfferPopup' || n.name === 'NewsDialog') && n.worldVisible);
        if (popups.length === 0) return undefined;
        const buttons = find(popups[popups.length - 1],
            n => typeof n.name === 'string' && n.name.startsWith('Button:'));
        const order = ['Decline', 'Refuse', 'No', 'Okay', 'OK', 'Done', 'Leave', 'Accept'];
        buttons.sort((a, b) => {
            const ia = order.indexOf(a.name.slice(7));
            const ib = order.indexOf(b.name.slice(7));
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        });
        const button = buttons[0];
        if (!button) return undefined;
        const bounds = button.getBounds();
        return { label: button.name, x: bounds.x + bounds.width / 2,
            y: bounds.y + bounds.height / 2 };
    });
    if (!target) return undefined;
    await page.mouse.click(target.x, target.y);
    return target.label;
}
