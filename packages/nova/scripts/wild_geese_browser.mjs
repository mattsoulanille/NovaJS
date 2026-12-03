/**
 * Headless-browser check of the Wild Geese fork after mïsn 635 "Take
 * Michaleen to Sol" (OnSuccess `b802 R(b804 b805)`): the landing at Earth
 * that completes 635 offers mïsn 636 "Return Michaleen's body to New
 * Ireland" (b804) or 642 "Return to New Ireland with Michaleen" (b805),
 * both AvailLoc 3 (the main spaceport, on landing) at Earth with
 * AvailRating 5.
 *
 *  seed  The debug-odds check's shortcut: a fresh pilot with 635 seeded
 *        active in the save, landing at Earth. With 0 kill points (what
 *        that shortcut left) the fork is set but neither mission is
 *        offered — AvailRating 5 is "rating must be at least this high"
 *        (EVN Bible), and 635 itself could never have been taken by such a
 *        pilot. With 6 kill points the same landing offers 636 / 642.
 *  real  The chain played from a fresh pilot (a Raven, in Sol): a real kill
 *        for the rating, mïsn 634 "Take Michaleen to New Ireland" from
 *        Earth's bar ("All chances 100%" for its AvailRandom 50), three
 *        jumps to Tuatha, the landing on New Ireland completes it (b800),
 *        635 from New Ireland's bar, three jumps back. In Sol, before the
 *        landing, the game's own save is kept; the landing is then made
 *        once with Fate "first" (b804, 636 offered) and once, from that
 *        save, with Fate "second" (b805, 642 offered).
 *
 *   PORT=<own server port> node scripts/wild_geese_browser.mjs
 *       [PARTS=seed,real] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 *
 * Exits 0 when every check passed and the page logged no errors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {
    editPilotSave, readPilotSave, writePilotSave,
} from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const BASE = `http://localhost:${PORT}`;
const PARTS = (process.env.PARTS ?? 'seed,real').split(',');
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(OUT, { recursive: true });

const SOL = 'nova:130';
const EARTH = 'nova:128';
const NEW_IRELAND = 'nova:139';
const TO_TUATHA = ['nova:133', 'nova:145', 'nova:185'];
const TO_SOL = ['nova:145', 'nova:133', SOL];
const RAVEN = 'nova:164';
const VICTIM = 'nova:167'; // Viper, Strength 30: 6 kill points.

const profile = path.join(os.tmpdir(), `nova-wild-geese-${process.pid}`);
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
let shots = 0;
const shot = name => page.screenshot({
    path: path.join(OUT, `wild_geese_${String(++shots).padStart(2, '0')}_${name}.png`),
});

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
    // Wrapped lines rejoined, so a phrase matches across a line break.
    return { text: texts.join(' ').replace(/\s+/g, ' '), buttons };
});

/**
 * Answers every popup in turn, screenshotting each: `decide(text)` returns
 * 'accept' or 'refuse'. Returns the popups seen ({ text, buttons }).
 */
async function answerPopups(label, decide = () => 'refuse') {
    const seen = [];
    for (let tries = 0; tries < 12; tries++) {
        const open = await popup();
        if (!open) {
            return seen;
        }
        seen.push(open);
        await shot(`${label}_popup${seen.length}`);
        const refuse = open.buttons.find(b => b === 'Button:No')
            ?? open.buttons.find(b => /Refuse|Decline/.test(b));
        const accept = open.buttons.find(b => b !== refuse);
        const pick = decide(open.text) === 'accept' || !refuse
            ? accept : refuse;
        await click(pick);
    }
    return seen;
}

async function boot(url) {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid && window.novaAutopilot,
    { timeout: 120000 });
}

const systemNow = () => page.evaluate(
    () => window.novaClientState?.().system?.systemId);

async function inSpace(system) {
    await page.waitForFunction(id => {
        const s = window.novaClientState?.();
        return s?.kind === 'inSpace' && (!id || s.system?.systemId === id);
    }, { timeout: 240000, polling: 50 }, system);
}

async function land(planet) {
    await page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`),
        planet);
    await page.waitForFunction(
        () => document.body.classList.contains('nova-docked'),
        { timeout: 240000 });
    await wait(4000);
}

/** Leaves the spaceport (Escape out of any venue, then Leave). */
async function takeOff() {
    await page.keyboard.press('Escape');
    await wait(1200);
    await answerPopups('takeoff');
    if (await page.evaluate(
        () => document.body.classList.contains('nova-docked'))
        && await find('Button:Leave')) {
        await click('Button:Leave', 500);
    }
    await inSpace();
    await wait(2000);
}

/** The local player's control bits, active missions and kill points. */
const playerState = () => page.evaluate(() => {
    const out = { bits: [], missions: [], kills: undefined };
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
const has = (state, bit) => state.bits.includes(bit);

const MICHALEEN_BODY = /Michaleen\.\s+He lies slumped/; // 636's offer
const MICHALEEN_SAFE = /covered in blood but smiling still/; // 642's offer

/** Lands at Earth and reads what the landing put up. */
async function landAtEarth(label) {
    await land(EARTH);
    const landing = await answerPopups(label, () => 'accept');
    await takeOff();
    return { landing, after: await playerState() };
}

function reportLanding(label, { landing, after }, want) {
    const texts = landing.map(p => p.text);
    console.log(`${label}: popups [${texts.map(t => JSON.stringify(t.slice(0, 70)))
        .join(', ')}]; missions ${after.missions.join(',') || '-'}; kills ${after.kills}`);
    const body = texts.some(t => MICHALEEN_BODY.test(t));
    const safe = texts.some(t => MICHALEEN_SAFE.test(t));
    if (want === 'none') {
        check(`${label}: neither 636 nor 642 offered`, !body && !safe
            && !after.missions.includes('nova:636')
            && !after.missions.includes('nova:642'));
    } else if (want === 'first') {
        check(`${label}: b804 set, 636 offered on the completing landing and taken`,
            has(after, 804) && !has(after, 805) && body && !safe
            && after.missions.includes('nova:636'));
    } else {
        check(`${label}: b805 set, 642 offered on the completing landing and taken`,
            has(after, 805) && !has(after, 804) && safe && !body
            && after.missions.includes('nova:642'));
    }
}

// ------------------------------------------------------------ seed
if (PARTS.includes('seed')) {
    async function seeded(fate, kills) {
        await boot(`${BASE}/?reset=1&mute=1&system=${SOL}&enter=1`);
        await inSpace();
        await editPilotSave(page, BASE, save => {
            save.data.novaControlBits = [...(save.data.novaControlBits ?? []),
                ['800', 1]];
            save.data.combatRatings = [['kills', kills]];
            save.data.missions = [['nova:635', {
                id: 'nova:635', acceptedDay: 0, acceptedAt: NEW_IRELAND,
                travelPlanet: null, returnPlanet: EARTH,
                cargoType: -1, cargoQty: 0, cargoLoaded: false,
                travelDone: false, deadlineDay: null,
            }]];
        });
        await boot(`${BASE}/?mute=1&enter=1`);
        await inSpace();
        await page.evaluate(f => { window.novaSettings.fate = f; }, fate);
        await wait(2000);
        const before = await playerState();
        const result = await landAtEarth(`seed_${fate}_${kills}kills`);
        check(`seed (${fate}, ${kills} kill points): 635 active before, `
            + 'completed on landing (b802)',
        before.missions.includes('nova:635') && before.kills === kills
            && !result.after.missions.includes('nova:635')
            && has(result.after, 802), `kills before ${before.kills}`);
        return result;
    }
    reportLanding('seed, 0 kill points', await seeded('first', 0), 'none');
    reportLanding('seed, 6 kill points, Fate first',
        await seeded('first', 6), 'first');
    reportLanding('seed, 6 kill points, Fate second',
        await seeded('second', 6), 'second');
}

// ------------------------------------------------------------ real
/** Pins `hops` on the star map and holds `j` until the last is reached. */
async function jumpRoute(hops) {
    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
        { timeout: 30000 });
    await wait(800);
    await page.evaluate(route => {
        for (const hop of route) {
            window.novaStarmap.systemGraph.clickSystem(hop, true);
        }
    }, hops);
    await wait(300);
    await shot(`route_to_${hops.at(-1).replace(':', '')}`);
    await page.keyboard.press('Escape');
    await wait(800);
    for (const hop of hops) {
        // Out of the no-jump zone, then `j` until the hop is reached.
        await page.keyboard.down('ArrowUp');
        await page.waitForFunction(() => {
            for (const entity of window.displayWorld?.entities.values() ?? []) {
                let player = false, movement;
                for (const [c, v] of entity.components) {
                    if (c.name === 'ControlledBy'
                        && v.peerId === window.communicator.uuid) {
                        player = true;
                    } else if (c.name === 'MovementState') {
                        movement = v;
                    }
                }
                if (player && movement) {
                    return Math.hypot(movement.position.x,
                        movement.position.y) > 1300;
                }
            }
            return false;
        }, { timeout: 60000, polling: 20 });
        await page.keyboard.up('ArrowUp');
        await wait(300);
        let held = true;
        const repeat = (async () => {
            await page.keyboard.down('KeyJ');
            await wait(300);
            while (held) {
                await page.keyboard.down('KeyJ'); // auto-repeat
                await wait(60);
            }
            await page.keyboard.up('KeyJ');
        })();
        try {
            await inSpace(hop);
        } finally {
            held = false;
            await repeat;
        }
        await wait(2500);
        console.log(`arrived in ${await systemNow()}`);
    }
}

/**
 * Kills a spawned Viper with the Raven for real kill points, spawning
 * another when one is lost to someone else's guns or leaves.
 */
async function earnKillPoints() {
    let kills = 0;
    for (let attempt = 1; attempt <= 6 && kills < 5; attempt++) {
        kills = await killOne();
        console.log(`kill attempt ${attempt}: ${kills} kill points`);
    }
    await shot('kill');
    return kills;
}

async function killOne() {
    const known = await page.evaluate(() => [...window.displayWorld.entities.keys()]);
    await page.evaluate(id => {
        const event = [...window.displayWorld.events.keys()]
            .find(e => e.name === 'AddEnemyEvent');
        window.displayWorld.emit(event, { shipId: id });
    }, VICTIM);
    const victim = await page.waitForFunction((before, id) => {
        for (const [uuid, entity] of window.displayWorld.entities) {
            if (before.includes(uuid)) {
                continue;
            }
            for (const [component, value] of entity.components) {
                if (component.name === 'Ship' && value.id === id) {
                    return uuid;
                }
            }
        }
        return false;
    }, { timeout: 30000, polling: 100 }, known, VICTIM).then(h => h.jsonValue());
    const playerTarget = () => page.evaluate(() => {
        for (const entity of window.displayWorld.entities.values()) {
            let mine = false, target;
            for (const [component, value] of entity.components) {
                if (component.name === 'ControlledBy'
                    && value.peerId === window.communicator.uuid) {
                    mine = true;
                } else if (component.name === 'TargetComponent') {
                    target = value.target;
                }
            }
            if (mine) {
                return target ?? null;
            }
        }
        return null;
    });
    const alive = () => page.evaluate(
        uuid => window.displayWorld.entities.has(uuid), victim);
    const start = Date.now();
    let kills = 0;
    while (Date.now() - start < 60000 && await alive()) {
        if (await playerTarget() !== victim) {
            await page.keyboard.up('Space');
            for (let i = 0; i < 40 && await alive()
                && await playerTarget() !== victim; i++) {
                await page.keyboard.press('Tab');
                await wait(60);
            }
        }
        await page.keyboard.down('KeyA');
        await page.keyboard.down('Space');
        await wait(500);
    }
    await page.keyboard.up('Space');
    await page.keyboard.up('KeyA');
    // Read from the game's own save: the player entity's CombatRating copy
    // in the display world (window.myShip) is not refreshed in flight.
    for (let i = 0; i < 10 && kills < 5; i++) {
        await wait(500);
        kills = await savedKills();
    }
    return kills;
}

/** The kill points in the game's save, written now. */
async function savedKills() {
    const save = await readPilotSave(page);
    return new Map(save.data.combatRatings ?? []).get('kills') ?? 0;
}

/**
 * A bar answer policy: take every offer up to and including the one whose
 * text matches `wanted`, refuse the rest. Refusing is not neutral: Earth's
 * bar puts mïsn 504 "United Shipping Intro" (OnRefuse `b8444 b6666`) ahead
 * of 634, whose AvailBits want `!b6666`, and an answer withdraws at once
 * what no longer qualifies (mission_offers.ts landingOffers) — so a refusal
 * there takes 634 off the bar.
 */
function until(wanted) {
    let taken = false;
    return text => {
        if (taken) {
            return 'refuse';
        }
        taken = wanted.test(text);
        return 'accept';
    };
}

if (PARTS.includes('real')) {
    await boot(`${BASE}/?reset=1&mute=1&system=${SOL}&ship=${RAVEN}&enter=1`);
    await inSpace(SOL);
    // 634 is AvailRandom 50: "All chances 100%" takes the coin out.
    await page.evaluate(() => {
        window.novaSettings.allChances = true;
        window.novaSettings.fate = 'random';
    });
    await wait(3000);
    const kills = await earnKillPoints();
    check('a real kill gives the 5 kill points AvailRating 5 asks for',
        kills >= 5, `${kills}`);

    await land(EARTH);
    await answerPopups('earth1');
    await click('Button:Bar');
    await wait(1500);
    const bar1 = await answerPopups('earth_bar', until(/barely entered the bar/));
    await takeOff();
    let state = await playerState();
    check('Earth\'s bar offers 634 "Take Michaleen to New Ireland", taken',
        state.missions.includes('nova:634') && has(state, 511),
        `${bar1.length} bar popups; missions ${state.missions.join(',')}`);

    await jumpRoute(TO_TUATHA);
    await land(NEW_IRELAND);
    const ni = await answerPopups('new_ireland');
    await click('Button:Bar');
    await wait(1500);
    const bar2 = await answerPopups('new_ireland_bar',
        until(/Wild Geese, the best mercenary/));
    await takeOff();
    state = await playerState();
    check('New Ireland completes 634 (b800) and its bar offers 635, taken',
        has(state, 800) && !state.missions.includes('nova:634')
        && state.missions.includes('nova:635'),
        `${ni.length} landing popups, ${bar2.length} bar popups; `
        + `missions ${state.missions.join(',')}`);

    await jumpRoute(TO_SOL);
    // The game's own save, in Sol with 635 active: both forks land from it.
    const inSol = await readPilotSave(page);
    fs.writeFileSync(path.join(OUT, 'wild_geese_in_sol_635_active.json'),
        JSON.stringify(inSol));
    for (const fate of ['first', 'second']) {
        if (fate === 'second') {
            await writePilotSave(page, BASE, inSol);
            await boot(`${BASE}/?mute=1&enter=1`);
            await inSpace(SOL);
        }
        await page.evaluate(f => {
            window.novaSettings.allChances = false;
            window.novaSettings.fate = f;
        }, fate);
        await wait(2000);
        const before = await playerState();
        const result = await landAtEarth(`real_${fate}`);
        check(`real (${fate}): 635 active before the landing, completed by it`,
            before.missions.includes('nova:635')
            && !result.after.missions.includes('nova:635')
            && has(result.after, 802));
        reportLanding(`real, Fate ${fate}`, result, fate);
    }
}

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
fs.rmSync(profile, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
