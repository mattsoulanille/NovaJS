/**
 * Headless-browser check of the debug odds (Forgejo #388;
 * spaceport/debug_odds_setting.ts): Preferences > Display "All chances
 * 100%" and "Fate".
 *
 *  1. Preferences > Display shows both rows; "Fate" set to "Always the
 *     second" and OK'd survives a reload (novaSettings.fate reads it back),
 *     and is then put back to Random.
 *  2. Shops on one day (a fresh pilot landing on PLANET, so the same game
 *     day both times): with "All chances 100%" off the shipyard and the
 *     outfitter show a subset; on, everything (a superset, larger).
 *  3. A mission with AvailRandom < 100: the Cunjo hunt (mïsn 834,
 *     AvailRandom 25, offered in Federation bars) is missing from PLANET's
 *     bar on most fresh visits with the setting off and always there with
 *     it on.
 *  4. Fate steering a real fork, twice:
 *     a. the Cunjo hunt: "first" offers (and accepting takes) mïsn 834,
 *        "second" mïsn 906, the hunt that makes a "Cunjo Hunter";
 *     b. the Wild Geese R(b804 b805): a pilot with mïsn 635 "Take
 *        Michaleen to Sol" active (seeded in the save) lands on its return
 *        stellar, Earth; "first" sets b804 (Michaleen is killed, which
 *        opens 636 "Return Michaleen's body to New Ireland"), "second"
 *        b805 (642, "Return to New Ireland with Michaleen").
 *
 *   PORT=<own server port> node scripts/debug_odds_browser.mjs [OUT=<dir>]
 *       [SYSTEM=nova:130] [PLANET=nova:128] [OFF_VISITS=3]
 *       [PARTS=prefs,shops,cunjo,geese]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passed and the page logged no errors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const PLANET = process.env.PLANET ?? 'nova:128';
const OFF_VISITS = Number(process.env.OFF_VISITS ?? 3);
/** Which parts to run (all by default): prefs,shops,cunjo,geese. */
const PARTS = (process.env.PARTS ?? 'prefs,shops,cunjo,geese').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const profile = path.join(os.tmpdir(), `nova-debug-odds-${process.pid}`);
const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: profile,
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
const shot = name => page.screenshot(
    { path: path.join(OUT, `debug_odds_${name}.png`) });

const results = [];
const check = (label, ok, detail) => {
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

/** The centre of the first visible stage node named `name`. */
const find = name => page.evaluate(wanted => {
    let found;
    (function walk(c) {
        if (found || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        if (c.name === wanted) {
            found = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    if (!found) {
        return undefined;
    }
    const b = found.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}, name);

async function click(name, pause = 1200) {
    const at = await find(name);
    if (!at) {
        throw new Error(`no visible ${name}`);
    }
    await page.mouse.click(at.x, at.y);
    await wait(pause);
}

/** The open offer popup: its text and its button names, or null. */
const popup = () => page.evaluate(() => {
    let root;
    (function walk(c) {
        if (root || (c !== window.app.stage && !c.worldVisible)) {
            return;
        }
        if (c.name === 'OfferPopup') {
            root = c;
            return;
        }
        (c.children ?? []).forEach(walk);
    })(window.app.stage);
    if (!root) {
        return null;
    }
    const texts = [];
    const buttons = [];
    (function walk(c) {
        if (!c.worldVisible) {
            return;
        }
        if (typeof c.name === 'string' && c.name.startsWith('Button:')) {
            buttons.push(c.name);
        }
        if (typeof c.text === 'string' && c.text.trim()) {
            texts.push(c.text);
        }
        (c.children ?? []).forEach(walk);
    })(root);
    return { text: texts.join(' '), buttons };
});

/**
 * Answers every popup in turn: `decide(text)` returns 'accept' or
 * 'refuse'. Returns the texts seen.
 */
async function answerPopups(decide = () => 'refuse') {
    const seen = [];
    for (let tries = 0; tries < 12; tries++) {
        const open = await popup();
        if (!open) {
            return seen;
        }
        seen.push(open.text);
        const refuse = open.buttons.find(b => b === 'Button:No')
            ?? open.buttons.find(b => /Refuse|Decline/.test(b));
        const accept = open.buttons.find(b => b !== refuse);
        const pick = decide(open.text) === 'accept' || !refuse
            ? accept : refuse;
        await click(pick);
    }
    return seen;
}

/** Every caption in the named shop's grid, paging through it. */
async function shopCaptions(dialog) {
    const captions = new Set();
    const read = () => page.evaluate(name => {
        let root;
        (function walk(c) {
            if (root) {
                return;
            }
            if (c.name === name && c.worldVisible) {
                root = c;
                return;
            }
            (c.children ?? []).forEach(walk);
        })(window.app.stage);
        const out = [];
        (function walk(c) {
            if (!c.worldVisible) {
                return;
            }
            if (c.name === 'ItemTileCaption') {
                out.push(c.children.map(t => t.text).join(' '));
                return;
            }
            (c.children ?? []).forEach(walk);
        })(root ?? { worldVisible: false });
        return root ? out : null;
    }, dialog);
    const first = await read();
    if (!first) {
        throw new Error(`${dialog} is not open`);
    }
    first.forEach(c => captions.add(c));
    for (let step = 0; step < 40; step++) {
        await page.keyboard.press('ArrowDown');
        await wait(60);
        (await read() ?? []).forEach(c => captions.add(c));
    }
    return [...captions].sort();
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaAutopilot,
    { timeout: 120000 });
}

async function inSpace() {
    await page.waitForFunction(
        () => window.novaClientState?.().kind === 'inSpace',
        { timeout: 180000, polling: 50 });
}

async function land(planet) {
    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        planet);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 240000 });
    await wait(4000);
}

/**
 * Leaves the spaceport (Escape out of any venue, then Leave) and waits to
 * be in space: a landing's changes reach the flying ship at take-off.
 */
async function takeOff() {
    await page.keyboard.press('Escape');
    await wait(1200);
    await answerPopups();
    if (await page.evaluate(
        () => document.body.classList.contains('nova-docked'))
        && await find('Button:Leave')) {
        await click('Button:Leave', 500);
    }
    await inSpace();
    await wait(2000);
}

/** A fresh pilot in `system` with the given session-only debug odds. */
async function freshPilot(system, odds) {
    await boot(`${BASE}/?reset=1&mute=1&system=${system}&enter=1`);
    await inSpace();
    await page.evaluate(o => {
        window.novaSettings.allChances = o.allChances;
        window.novaSettings.fate = o.fate;
    }, odds);
    await wait(2000);
}

/** The local player's control bits and active mission ids. */
const playerState = () => page.evaluate(() => {
    const out = { bits: [], missions: [] };
    for (const [key, value] of window.myShip?.components ?? []) {
        if (key.name === 'ControlBitsComponent') {
            out.bits = [...value];
        } else if (key.name === 'Missions') {
            out.missions = [...value.keys()];
        } else if (key.name === 'CombatRating') {
            out.kills = value.kills;
        }
    }
    return out;
});

const CUNJO = /Charengo/;

// ---------------------------------------------------------------- 1. prefs
if (PARTS.includes('prefs')) {
    await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded',
        timeout: 120000 });
    let prefs = null;
    for (const deadline = Date.now() + 90000; !prefs && Date.now() < deadline;) {
        await page.keyboard.press('p');
        prefs = await page.waitForSelector(
            '[data-testid="preferences-dialog-backdrop"]', { timeout: 2000 })
            .catch(() => null);
    }
    check('preferences open', prefs !== null);
    const tabs = await page.$$('[data-testid^="prefs-tab-"]');
    await tabs[tabs.length - 1].click();
    await page.waitForSelector('[data-testid="prefs-fate"]', { timeout: 10000 });
    const rows = await page.evaluate(() => ({
        allChances: document.querySelector('[data-testid="prefs-all-chances"]')
            ?.checked,
        fate: document.querySelector('[data-testid="prefs-fate"]')?.value,
    }));
    check('Display tab: "All chances 100%" off, "Fate" Random by default',
        rows.allChances === false && rows.fate === 'random', JSON.stringify(rows));
    await page.select('[data-testid="prefs-fate"]', 'second');
    await page.$eval('[data-testid="prefs-fate"]',
        s => s.scrollIntoView({ block: 'center' }));
    await shot('1_prefs_display');
    await page.click('[data-testid="prefs-ok"]');
    await wait(500);
    await page.goto(`${BASE}/?mute=1`, { waitUntil: 'domcontentloaded',
        timeout: 120000 });
    await page.waitForFunction(() => window.novaSettings?.fate !== undefined,
        { timeout: 60000 });
    const persisted = await page.evaluate(() => window.novaSettings.fate);
    check('"Fate" saved by OK survives a reload', persisted === 'second',
        persisted);
    // Back to Random through the same dialog.
    prefs = null;
    for (const deadline = Date.now() + 60000; !prefs && Date.now() < deadline;) {
        await page.keyboard.press('p');
        prefs = await page.waitForSelector(
            '[data-testid="preferences-dialog-backdrop"]', { timeout: 2000 })
            .catch(() => null);
    }
    const tabs2 = await page.$$('[data-testid^="prefs-tab-"]');
    await tabs2[tabs2.length - 1].click();
    await page.waitForSelector('[data-testid="prefs-fate"]', { timeout: 10000 });
    await page.select('[data-testid="prefs-fate"]', 'random');
    await page.click('[data-testid="prefs-ok"]');
    await wait(500);
}

// ------------------------------------------------- 2 + 3. shops and the bar
if (PARTS.includes('shops')) {
    async function visit(odds, label) {
        await freshPilot(SYSTEM, odds);
        await land(PLANET);
        await answerPopups();
        await click('Button:Shipyard');
        const shipyard = await shopCaptions('Shipyard');
        await shot(`2_${label}_shipyard`);
        await page.keyboard.press('Escape');
        await wait(1200);
        await click('Button:Outfitter');
        const outfitter = await shopCaptions('Outfitter');
        await shot(`2_${label}_outfitter`);
        await page.keyboard.press('Escape');
        await wait(1200);
        await click('Button:Bar');
        await wait(1500);
        const barOffers = await answerPopups();
        const cunjo = barOffers.some(text => CUNJO.test(text));
        await shot(`3_${label}_bar`);
        return { shipyard, outfitter, cunjo, barOffers: barOffers.length };
    }

    const offVisits = [];
    for (let i = 0; i < Math.max(1, OFF_VISITS); i++) {
        offVisits.push(await visit({ allChances: false, fate: 'random' },
            `off${i}`));
    }
    const on = await visit({ allChances: true, fate: 'random' }, 'on');
    const off = offVisits[0];
    console.log(JSON.stringify({
        off: offVisits.map(v => ({ shipyard: v.shipyard.length,
            outfitter: v.outfitter.length, cunjo: v.cunjo })),
        on: { shipyard: on.shipyard.length, outfitter: on.outfitter.length,
            cunjo: on.cunjo },
        hiddenOff: {
            shipyard: on.shipyard.filter(c => !off.shipyard.includes(c)),
            outfitter: on.outfitter.filter(c => !off.outfitter.includes(c)),
        },
    }, null, 1));
    check('shipyard: off is a subset of on',
        off.shipyard.every(c => on.shipyard.includes(c)));
    check('shipyard: on shows more', on.shipyard.length > off.shipyard.length,
        `${off.shipyard.length} -> ${on.shipyard.length}`);
    check('outfitter: off is a subset of on',
        off.outfitter.every(c => on.outfitter.includes(c)));
    check('outfitter: on shows more',
        on.outfitter.length > off.outfitter.length,
        `${off.outfitter.length} -> ${on.outfitter.length}`);
    check('bar: the 25% Cunjo hunt is offered with All chances on', on.cunjo);
    console.log(`Cunjo hunt with the setting off: ${offVisits.filter(v => v.cunjo)
        .length} of ${offVisits.length} visits`);
}

// ------------------------------------------------- 4a. Fate: the Cunjo hunt
if (PARTS.includes('cunjo')) {
    async function cunjoWithFate(fate) {
        await freshPilot(SYSTEM, { allChances: false, fate });
        await land(PLANET);
        await answerPopups();
        await click('Button:Bar');
        await wait(1500);
        await shot(`4a_cunjo_${fate}_offer`);
        await answerPopups(text => CUNJO.test(text) ? 'accept' : 'refuse');
        await wait(1000);
        await takeOff();
        return (await playerState()).missions;
    }
    const firstHunt = await cunjoWithFate('first');
    const secondHunt = await cunjoWithFate('second');
    console.log(JSON.stringify({ firstHunt, secondHunt }));
    check('Fate first: the bar offers mïsn 834 (and taking it takes 834)',
        firstHunt.includes('nova:834') && !firstHunt.includes('nova:906'),
        firstHunt.join(','));
    check('Fate second: mïsn 906, the "Cunjo Hunter" hunt',
        secondHunt.includes('nova:906') && !secondHunt.includes('nova:834'),
        secondHunt.join(','));
}

// ----------------------------------------- 4b. Fate: the Wild Geese R(...)
if (PARTS.includes('geese')) {
    // mïsn 635 "Take Michaleen to Sol" returns to Earth (no special ships), and
    // its OnSuccess is `b802 R(b804 b805)`.
    async function michaleenWithFate(fate) {
        await freshPilot(SYSTEM, { allChances: false, fate });
        await editPilotSave(page, BASE, save => {
            save.data.controlBits = [...(save.data.controlBits ?? []),
                ['nova', 800]];
            // 635, 636 and 642 are all AvailRating 5: a pilot who could
            // have taken 635 has at least 5 kill points, and without them
            // the landing sets the fork but offers neither follow-up.
            save.data.combatRatings = [['kills', 6]];
            save.data.missions = [['nova:635', {
                id: 'nova:635', acceptedDay: 0, acceptedAt: 'nova:139',
                travelPlanet: null, returnPlanet: PLANET,
                cargoType: -1, cargoQty: 0, cargoLoaded: false,
                travelDone: false, deadlineDay: null,
            }]];
        });
        await boot(`${BASE}/?mute=1&enter=1`);
        await inSpace();
        await page.evaluate(f => { window.novaSettings.fate = f; }, fate);
        await wait(2000);
        const before = await playerState();
        await land(PLANET);
        await shot(`4b_michaleen_${fate}_landing`);
        // 636 / 642 cannot be refused; everything else is.
        const landing = await answerPopups(text =>
            /regain consciousness/.test(text.replace(/\s+/g, ' '))
                ? 'accept' : 'refuse');
        await takeOff();
        const after = await playerState();
        return { before, after, landing };
    }
    const killed = await michaleenWithFate('first');
    const saved = await michaleenWithFate('second');
    const has = (state, bit) => state.bits.includes(bit);
    console.log(JSON.stringify({
        first: { active: killed.before.missions, b804: has(killed.after, 804),
            b805: has(killed.after, 805), landing: killed.landing.map(t => t.slice(0, 120)),
        },
        second: { active: saved.before.missions, b804: has(saved.after, 804),
            b805: has(saved.after, 805), landing: saved.landing.map(t => t.slice(0, 120)),
        },
    }, null, 1));
    check('the seeded save has mïsn 635 active',
        killed.before.missions.includes('nova:635')
        && saved.before.missions.includes('nova:635'));
    check('mïsn 635 completed on landing at Earth',
        !killed.after.missions.includes('nova:635')
        && !saved.after.missions.includes('nova:635')
        && has(killed.after, 802) && has(saved.after, 802));
    check('Fate first: R(b804 b805) set b804 (Michaleen is killed)',
        has(killed.after, 804) && !has(killed.after, 805));
    check('Fate second: it set b805 (Michaleen comes home)',
        has(saved.after, 805) && !has(saved.after, 804));
    check('the same landing offers 636 after b804 and 642 after b805',
        killed.after.missions.includes('nova:636')
        && !killed.after.missions.includes('nova:642')
        && saved.after.missions.includes('nova:642')
        && !saved.after.missions.includes('nova:636'),
        `${killed.after.missions.join(',')} / ${saved.after.missions.join(',')}`);
}

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
fs.rmSync(profile, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
