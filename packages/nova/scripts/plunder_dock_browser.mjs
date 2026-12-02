/**
 * Headless-browser check that a plundering pirate comes to rest ON the
 * disabled player before it robs him (reference "NPC boarding approach
 * (npcboard)"; npc/npc_plunder.ts npcBoardArrived / npcBoardDocked,
 * npc/npc_steering.ts steerBoard): it flies in, stops dead on top of him,
 * sits there velocity-matched for the dock, and only then takes the cash.
 * Before the fix a stock Manticore took it in passing, 158 px out and
 * still moving.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/plunder_dock_browser.mjs --spec`: stock sÿst 128 (Kania)
 * flies AI 3 Manticores (stock shïp 146) of the xenophobic, plundering
 * Pirate gövt 137 (AvgShips 3) and nothing else:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/plunder_dock_browser.mjs --spec > pd.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make pd.json "<dir>/Plug-ins/PD Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Kania in a Shuttle and never touches the controls.
 * Every 100 ms the check samples the player (credits, disabled) and each
 * pirate (mode, dock, offset and relative velocity to the player) off the
 * display world, until the credits drop or SECONDS pass. Screenshots go to
 * OUT (the disable, the dock, the take).
 *
 * Exits 0 when the player was robbed, the robber sat within
 * NPC_BOARD_HOLD_REACH (16 px) of him, below 5 px/s relative, through every
 * sample of its dock (after the first) and at the take, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/plunder_dock_browser.mjs
 *       [SECONDS=300] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    console.log(JSON.stringify({
        name: 'PD Browser',
        resources: [
            { type: 'düde', id: 300, name: 'PD Pirate Manticore', clone: 'düde:128',
                set: { ai: 3, govt: 137, flags: 0, ships: [146, ...none(15)], probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 3 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 300);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HOLD_REACH = 16;
const STILL = 5;

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-plunderdock-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `plunderdock_${name}.png`) });

/** The player (credits, disabled) and every Pirate-govt NPC against him. */
const sample = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    const all = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        all.push([uuid, byName]);
    }
    const me = all.find(([, c]) => c.ControlledBy?.peerId === peerId && c.MovementState);
    if (!me) {
        return undefined;
    }
    const [, mine] = me;
    const p = mine.MovementState;
    const pirates = [];
    for (const [uuid, c] of all) {
        const npc = c.NpcComponent ?? c.Npc;
        const govt = (c.GovtComponent ?? c.Govt)?.id;
        if (!npc || govt !== 'nova:137' || !c.MovementState) {
            continue;
        }
        const m = c.MovementState;
        pirates.push({
            uuid, mode: npc.mode, docked: npc.boardUntil !== undefined,
            boardTarget: npc.boardTarget, target: (c.TargetComponent ?? c.Target)?.target, me: me[0],
            distance: Math.hypot(m.position.x - p.position.x, m.position.y - p.position.y),
            speed: Math.hypot(m.velocity.x - p.velocity.x, m.velocity.y - p.velocity.y),
        });
    }
    return {
        credits: (mine.CreditsComponent ?? mine.Credits)?.credits,
        disabled: Boolean(mine.DisabledComponent ?? mine.Disabled),
        playerSpeed: Math.hypot(p.velocity.x, p.velocity.y),
        pirates,
    };
});

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(3000);
await shot('start');

const start = Date.now();
let first;
let disabledAt;
let dockShots = 0;
const dockSamples = [];
let take;
let last;
while (Date.now() - start < SECONDS * 1000) {
    const s = await sample();
    if (!s) {
        await wait(100);
        continue;
    }
    const t = ((Date.now() - start) / 1000).toFixed(1);
    first ??= s;
    if (s.disabled && disabledAt === undefined) {
        disabledAt = t;
        console.log(`${t} s: player disabled (credits ${s.credits})`);
        await shot('disabled');
    }
    const boarder = s.pirates.find(x => x.mode === 'board' && x.docked)
        ?? s.pirates.find(x => x.mode === 'board');
    if (boarder?.docked) {
        dockSamples.push(boarder);
        if (dockShots === 0 || dockShots === 1 && dockSamples.length > 25) {
            console.log(`${t} s: docked, ${boarder.distance.toFixed(1)} px off,`
                + ` ${boarder.speed.toFixed(1)} px/s relative`);
            await shot(`dock_${dockShots++}`);
        }
    } else if (boarder && boarder.distance < 300
        && Math.round(Number(t) * 10) % 10 === 0) {
        // The last stretch in, once a second.
        console.log(`${t} s: boarding, ${boarder.distance.toFixed(1)} px off,`
            + ` ${boarder.speed.toFixed(1)} px/s relative`);
    } else if (process.env.DEBUG && Math.round(Number(t) * 10) % 20 === 0) {
        console.log(`${t} s: ${JSON.stringify(s.pirates.map(x => [x.mode,
            Math.round(x.distance), Math.round(x.speed),
            x.target === x.me ? 'player' : x.target]))} credits ${s.credits}`);
    }
    if (last && s.credits < last.credits) {
        // The take: where was the robber on the tick before, and now?
        const robber = last.pirates.find(x => x.mode === 'board' && x.docked)
            ?? last.pirates.sort((a, b) => a.distance - b.distance)[0];
        const now = s.pirates.find(x => x.uuid === robber?.uuid);
        take = { t, before: robber, after: now, credits: [last.credits, s.credits] };
        console.log(`${t} s: credits ${last.credits} -> ${s.credits}; the robber just before:`
            + ` ${robber?.distance.toFixed(1)} px off, ${robber?.speed.toFixed(1)} px/s,`
            + ` mode ${robber?.mode}, docked ${robber?.docked}`);
        await shot('take');
        break;
    }
    last = s;
    await wait(100);
}
await shot('end');

// From the second sample of the dock: the first can catch the arrival
// tick itself, when the boarder is still coming in (up to 40 px/s).
const settled = dockSamples.slice(1);
const worstD = Math.max(0, ...settled.map(x => x.distance));
const worstV = Math.max(0, ...settled.map(x => x.speed));
console.log(`pirates at the start: ${first?.pirates.length ?? 0}; disabled at ${disabledAt ?? 'never'} s; `
    + `dock samples ${dockSamples.length}, worst ${worstD.toFixed(1)} px / ${worstV.toFixed(1)} px/s`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
const ok = take !== undefined && take.before !== undefined
    && take.before.distance <= HOLD_REACH && take.before.speed < STILL
    && settled.length > 0 && worstD <= HOLD_REACH && worstV < STILL
    && errors.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
