/**
 * Headless-browser check of bay fighters across a hyperjump (reference
 * "Fighters across a jump (fighterjump)"): the player flies a carrier
 * (SHIP, default the stock Fed Carrier), launches LAUNCH fighters from the
 * bay whose name matches BAY, jumps to the start system's first link with
 * them out, and in the new system orders them home (`c`, which recalls
 * launched fighters). Samples the bay's ammo count and the player's
 * fighters before the launch, after it, after the jump and after the
 * recall, with screenshots into OUT.
 *
 * Exits 0 when the bay count after the recall is back to what it was
 * before the launch, no fighter of the player's is left in the new system,
 * and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/fighter_jump_browser.mjs
 *       [SHIP=nova:143] [BAY=Viper] [LAUNCH=2] [SYSTEM=nova:129]
 *       [RECALL=KeyC] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SHIP = process.env.SHIP ?? 'nova:143';
const BAY = new RegExp(process.env.BAY ?? 'Viper');
const LAUNCH = Number(process.env.LAUNCH ?? 2);
const SYSTEM = process.env.SYSTEM ?? 'nova:129';
const RECALL = process.env.RECALL ?? 'Alt+KeyC';
const HOLD = process.env.HOLD === '1';
const PRE_RECALL = process.env.PRE_RECALL === '1';
/** Seconds to wait in the new system before the recall. */
const SETTLE_S = Number(process.env.SETTLE_S ?? 0);
/** How far from the centre (px) the player flies before the jump. */
const FLY_OUT = Number(process.env.FLY_OUT ?? 1300);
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
    userDataDir: path.join(os.tmpdir(), `nova-fighter-jump-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
    if (/fighter|refund/i.test(m.text())) {
        console.log(`[page] ${m.text().slice(0, 300)}`);
    }
});
const wait = ms => new Promise(r => setTimeout(r, ms));
/** Taps `code`, which may carry modifiers ("Alt+KeyC"). */
async function tap(code, hold = 80) {
    const keys = code.split('+');
    for (const key of keys) {
        await page.keyboard.down(key);
    }
    await wait(hold);
    for (const key of keys.reverse()) {
        await page.keyboard.up(key);
    }
    await wait(120);
}
const shot = name => page.screenshot({
    path: path.join(OUT, `fighter_jump_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&ship=${encodeURIComponent(SHIP)}`
    + `&system=${SYSTEM}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(4000);

/** Every text on the pixi stage (to find the secondary weapon's name). */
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

/** The player's outfit counts and its fighters (by Source). */
const sample = () => page.evaluate(() => {
    const me = window.communicator.uuid;
    let player;
    let outfits;
    const all = [...window.displayWorld.entities].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    for (const [uuid, comps] of all) {
        if (comps.get('ControlledBy')?.peerId === me) {
            player = uuid;
            outfits = Object.fromEntries([...comps.get('OutfitsStateComponent')
                ?? []].map(([id, o]) => [id, o.count]));
        }
    }
    const fighters = [];
    for (const [uuid, comps] of all) {
        if (comps.has('BayFighterComponent')
            && (comps.get('PlayerEscort')?.player === player
                || comps.get('Source') === player)) {
            const at = comps.get('MovementState')?.position;
            fighters.push({
                uuid, source: comps.get('Source') === player ? 'player'
                    : comps.get('Source'),
                marked: comps.get('PlayerEscort')?.player === player,
                bay: comps.get('BayFighterComponent').bayWeaponId,
                command: comps.get('EscortCommand')?.command,
                jumping: comps.has('JumpComponent') || comps.has('Jump'),
                at: at ? [Math.round(at.x), Math.round(at.y)] : undefined,
            });
        }
    }
    return { system: window.novaClientState?.().system?.systemId, player,
        outfits, fighters };
});

/** The ammo outfit of the selected bay (the one whose count changes). */
function bayCount(before, after) {
    for (const id of Object.keys(before.outfits ?? {})) {
        if (before.outfits[id] !== after.outfits?.[id]) {
            return id;
        }
    }
    return undefined;
}

await tap('Space');
let selected = false;
for (let i = 0; i < 8 && !selected; i++) {
    await tap('KeyW');
    await wait(300);
    selected = (await texts()).some(t => BAY.test(t));
}
console.log(`bay ${BAY} selected: ${selected}`);
const s0 = await sample();
console.log('before launch', JSON.stringify(s0));
for (let i = 0; i < LAUNCH; i++) {
    await tap('ControlLeft', 150);
    await wait(1200);
}
await wait(1500);
const s1 = await sample();
const ammo = bayCount(s0, s1);
console.log(`after launch: ammo ${ammo} ${s0.outfits?.[ammo]} -> `
    + `${s1.outfits?.[ammo]}, fighters ${s1.fighters.length}`);
await shot('launched');
if (HOLD) {
    // Leave the fighters holding position where they launched.
    await tap('KeyV', 120);
    await wait(500);
}

// The jump, with the fighters out.
const hop = await page.evaluate(async start =>
    (await window.simulationGameData.data.System.get(start)).links[0], SYSTEM);
await tap('KeyM', 80);
await page.waitForFunction(() => !!window.novaStarmap?.systemGraph,
    { timeout: 30000 });
await wait(800);
await page.evaluate(id => window.novaStarmap.systemGraph.clickSystem(id, true),
    hop);
await wait(300);
await tap('Escape', 80);
await wait(800);
await page.keyboard.down('ArrowUp');
await page.waitForFunction(flyOut => {
    for (const entity of window.displayWorld?.entities.values() ?? []) {
        let player = false, movement;
        for (const [c, v] of entity.components) {
            if (c.name === 'ControlledBy'
                && v.peerId === window.communicator.uuid) player = true;
            else if (c.name === 'MovementState') movement = v;
        }
        if (player && movement) {
            return Math.hypot(movement.position.x, movement.position.y) > flyOut;
        }
    }
    return false;
}, { timeout: 120000, polling: 20 }, FLY_OUT);
await page.keyboard.up('ArrowUp');
await wait(300);
if (PRE_RECALL) {
    // Order them home just before the jump: they are mid-dock as it goes.
    await tap('Alt+KeyC', 120);
    const mid = await sample();
    console.log('recalled before the jump', JSON.stringify(mid.fighters));
}
const sj = await sample();
console.log('at the jump', JSON.stringify(sj.fighters));
await tap('KeyJ', 200);
// A fighter that cannot make a jump docks at once and says so on the
// status line ("<hull>:  Don't leave without us!" or "... Wait for us!").
let dockLine;
let ammoAtJump;
for (let i = 0; i < 6; i++) {
    await wait(700);
    const sx = await sample();
    ammoAtJump ??= sx.outfits?.[ammo];
    dockLine ??= (await texts()).find(t => /leave without|Wait for/.test(t));
    if (i === 0) {
        await shot('jumping');
    }
    console.log(`jumping +${(i + 1) * 0.7}s: ammo ${sx.outfits?.[ammo]}`,
        JSON.stringify(sx.fighters));
}
console.log(`status line at the jump: ${dockLine ?? '(none)'}`);
await page.waitForFunction(hop => {
    const s = window.novaClientState?.();
    return s?.kind === 'inSpace' && s.system?.systemId === hop;
}, { timeout: 60000, polling: 50 }, hop);
await wait(3000);
const arrivalLine = (await texts()).find(t => /system on/.test(t));
console.log(`arrival line: ${arrivalLine ?? "(none)"}`);
for (let t = 0; t < SETTLE_S; t += 5) {
    await wait(5000);
    const sx = await sample();
    console.log(`in the new system +${t + 5}s: ammo ${sx.outfits?.[ammo]}`,
        JSON.stringify(sx.fighters));
}
const s2 = await sample();
console.log(`after jump to ${hop} (${s2.system}): ammo `
    + `${s2.outfits?.[ammo]}, fighters ${s2.fighters.length}`,
    JSON.stringify(s2.fighters));
await shot('arrived');

// Recall in the new system.
await tap(RECALL, 120);
let s3 = s2;
for (let t = 0; t < 40; t++) {
    await wait(1000);
    s3 = await sample();
    if (s3.fighters.length === 0) {
        break;
    }
}
await wait(1000);
s3 = await sample();
console.log(`after recall: ammo ${s3.outfits?.[ammo]}, fighters `
    + `${s3.fighters.length}`, JSON.stringify(s3.fighters));
await shot('recalled');
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
const ok = selected && ammo !== undefined
    && s3.outfits?.[ammo] === s0.outfits?.[ammo] && s3.fighters.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok && errors.length === 0 ? 0 : 1);
