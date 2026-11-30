/**
 * Headless-browser check of "a newer order replaces return to ship"
 * (escorts/escort_command_plugin.ts ReturnHomeSupersededSystem; Matthew's
 * playtest 2026-11-29): the player flies a stock Fed Carrier with a hired
 * escort (ESCORT), launches two fighters at a dev enemy, and then
 *   1. Alt+C (fighters turn for home), `c`: they must stay out, back in
 *      formation, not flying home;
 *   2. Alt+C, `f` on the enemy, `c`: the same;
 *   3. Alt+C, `d`, `c`: the same;
 *   4. Alt+C and nothing else: they dock.
 * Samples the display world and takes screenshots into OUT.
 *
 * Exits 0 when every step held and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/return_order_browser.mjs
 *       [SYSTEM=nova:226] [ESCORT=nova:137] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:226';
const ENEMY = process.env.ENEMY ?? 'nova:131';
const ESCORT = process.env.ESCORT ?? 'nova:137';
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-return-order-${process.pid}`),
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
async function tap(code, hold = 80, modifier) {
    if (modifier) {
        await page.keyboard.down(modifier);
    }
    await page.keyboard.down(code);
    await wait(hold);
    await page.keyboard.up(code);
    if (modifier) {
        await page.keyboard.up(modifier);
    }
    await wait(120);
}
const shot = name => page.screenshot({
    path: path.join(OUT, `return_order_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=nova:143`
    + `&system=${SYSTEM}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid && window.novaSpawnEscorts,
{ timeout: 90000 });
await wait(4000);

const texts = () => page.evaluate(() => {
    const out = [];
    (function walk(c) {
        if (typeof c.text === 'string' && c.worldVisible) {
            out.push(c.text);
        }
        for (const k of c.children ?? []) {
            walk(k);
        }
    })(window.app.stage);
    return out;
});

/** The player's own launched fighters and the hired escort's command. */
const sample = () => page.evaluate(() => {
    const me = window.communicator.uuid;
    const all = [...window.displayWorld.entities].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    const player = all.find(([, c]) => c.get('ControlledBy')?.peerId === me)?.[0];
    const fighters = [];
    const escorts = [];
    for (const [uuid, comps] of all) {
        if (comps.has('BayFighterComponent') && comps.get('Source') === player) {
            fighters.push({
                uuid: uuid.slice(-6),
                command: comps.get('EscortCommand')?.command,
                returning: comps.has('ReturnComponent'),
                leader: comps.get('FormationComponent')?.leader === player,
            });
        } else if (uuid !== player && comps.has('EscortCommand')
            && comps.get('FormationComponent')?.leader === player) {
            escorts.push(comps.get('EscortCommand').command);
        }
    }
    return { fighters, escorts };
});

await page.evaluate(ids => window.novaSpawnEscorts(ids), [ESCORT]);
await page.evaluate((shipId) => {
    const world = window.displayWorld;
    for (const [event] of world.events) {
        if (event.name === 'AddEnemyEvent') {
            world.emit(event, { shipId });
        }
    }
}, ENEMY);
await wait(4000);
await tap('Space');
let selected = false;
for (let i = 0; i < 6 && !selected; i++) {
    await tap('KeyW');
    await wait(300);
    selected = (await texts()).some(t => /Bay/.test(t));
}
console.log(`bay selected: ${selected}`);
await tap('ControlLeft', 200);
await wait(2800);
await tap('ControlLeft', 200);
await wait(2000);
const launched = await sample();
console.log('launched', JSON.stringify(launched));
await shot('launched');

let failures = 0;
function check(label, s, expectation) {
    const ok = expectation(s);
    if (!ok) {
        failures++;
    }
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(s)}`);
}
const allOut = n => s => s.fighters.length === n
    && s.fighters.every(f => !f.returning && f.leader
        && f.command !== 'returnToBay');
const n = launched.fighters.length;
if (n < 1) {
    failures++;
    console.log('FAIL no fighters launched');
}

async function recallThen(label, keys) {
    await tap('KeyC', 80, 'AltLeft');
    await wait(400);
    check(`${label}: Alt+C turns them home`, await sample(),
        s => s.fighters.length === n && s.fighters.every(f => f.returning));
    for (const key of keys) {
        await tap(key);
        await wait(300);
    }
    await wait(6000);
    const s = await sample();
    await shot(label);
    check(`${label}: still out, in formation, 6 s later`, s, allOut(n));
}

// 1. Alt+C, then `c`.
await recallThen('formation', ['KeyC']);
// 2. Alt+C, `f` on the enemy (Tab to it), then `c`.
await tap('Tab');
await recallThen('attack_then_formation', ['KeyF', 'KeyC']);
// 3. Alt+C, `d`, then `c`.
await recallThen('defend_then_formation', ['KeyD', 'KeyC']);
// 4. Alt+C alone: home they go and dock.
await tap('KeyC', 80, 'AltLeft');
let docked = false;
for (let i = 0; i < 30 && !docked; i++) {
    await wait(1000);
    docked = (await sample()).fighters.length === 0;
}
await shot('docked');
check('Alt+C alone: all docked within 30 s', await sample(),
    () => docked);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
console.log(failures === 0 ? 'PASS' : 'FAIL');
process.exit(failures === 0 && errors.length === 0 ? 0 : 1);
