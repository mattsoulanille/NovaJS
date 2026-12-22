/**
 * Headless-browser check of the Association's plunder behaviour
 * (reference "NPC plunder of disabled ships (npcplunder)" and "NPC boarding
 * of natural hulks (npcboard2)"; npc/npc_plunder.ts npcPlunderEligible /
 * npcPlunderFinishesHulk, npc/npc_plunder_board.ts). On the original the
 * stock Association of Free Traders (gövt 176: 0x1000, at war with the
 * pirate classes only):
 *  - BOARDS a natural (non-mission) disabled trader of a govt it is merely
 *    neutral to, docks about 6 s, and usually CAPTURES it: the hulk turns
 *    Association and flies on, shield from 0 (npcboard2); one it fails to
 *    capture is shot until destroyed, and
 *  - ROBS a disabled player it is neutral to (sits on him, "<N> tons of
 *    cargo and <M> credits stolen!"), after which its warships destroy him.
 *
 * Needs a data folder of the stock Nova Files whose Plug-ins hold ONLY the
 * check's plug-in (no dev plug-ins: see the stock-data recipe). Build it with
 * novaref's plugin-make from the spec printed by
 * `node scripts/assoc_plunder_browser.mjs --spec`: stock sÿst 128 (Kania)
 * flies the stock Association düde 228 (AI 3, gövt 176, its own stock hulls),
 * AI 1 Federation traders in shïp 780 (an unarmed, immobile Shuttle clone,
 * Shield 0, Armor 3000) and AI 3 "AP Ion Raiders" (shïp 779: a Manticore
 * armed only with 4 stock Ion Cannons, wëap 142, which disable but never
 * destroy) of gövt 300 (always attacks the player; at war with the
 * Federation class, neutral to the Association; with MODE=player they
 * also always attack the player, gövt Flags 0x0004), AvgShips 10:
 *
 *   mkdir -p <dir>/Plug-ins && ln -s <canonical Nova_Data>/"Nova Files" <dir>/
 *   MODE=<hulk|player> node scripts/assoc_plunder_browser.mjs --spec > ap.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make ap.json "<dir>/Plug-ins/AP Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Kania in a Shuttle and never flies. Every 250 ms the
 * check samples every Association ship (mode, target, board target, docked),
 * every ship that was ever a Federation trader (govt, disabled, gone) and
 * the player (credits, disabled), off the display world. When an
 * Association ship docks on a trader the check Tabs the player's target onto
 * that trader, so the screenshots' target panel reads "Disabled" during the
 * dock and the new govt after a capture. Screenshots go to OUT.
 *
 * Exits 0 when (MODE=hulk) an Association ship boarded a disabled Federation
 * trader and the trader came back to life as an Association ship (a failed
 * capture is logged, with whether the hulk was then destroyed), or
 * (MODE=player) an Association ship boarded the disabled player and his
 * credits dropped; and the page logged no errors.
 *
 *   MODE=<hulk|player> PORT=<own server port> CHROME_PATH=<chrome> node scripts/assoc_plunder_browser.mjs
 *       [RUN_SECONDS=300] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
// MODE=hulk (default): the ion raiders leave the player alone, so they
// disable the traders; MODE=player: they always attack the player (gövt
// Flags 0x0004), so he is the one disabled.
const MODE = process.env.MODE ?? 'hulk';
if (process.argv.includes('--spec')) {
    const one = (id, n) => [id, ...none(n - 1)];
    console.log(JSON.stringify({
        name: 'AP Browser',
        resources: [
            { type: 'gövt', id: 300, name: 'AP Ion Raiders', clone: 'gövt:128',
                set: { flags: MODE === 'player' ? 0x0004 : 0, flags2: 0, classes: [50, -1, -1, -1], allies: none(4),
                    enemies: [1, -1, -1, -1], maxOdds: 1000, crimeTol: 10 } },
            { type: 'shïp', id: 779, name: 'AP Ion Raider', clone: 'shïp:146',
                set: { weapons: [142, -1, -1, -1], weaponCounts: [4, 0, 0, 0], weaponAmmo: zero(4) } },
            { type: 'shän', id: 779, name: 'AP Ion Raider', clone: 'shän:146' },
            { type: 'shïp', id: 780, name: 'AP Trader', clone: 'shïp:128',
                set: { speed: 0, accel: 0, turn: 30, weapons: none(4), weaponCounts: zero(4),
                    weaponAmmo: zero(4), strength: 1, shield: 0, armor: 3000 } },
            { type: 'shän', id: 780, name: 'AP Trader', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'AP Ion Raider', clone: 'düde:128',
                set: { ai: 3, govt: 300, flags: 0, ships: one(779, 16), probs: [100, ...zero(15)] } },
            { type: 'düde', id: 301, name: 'AP Fed Trader', clone: 'düde:128',
                set: { ai: 1, govt: 128, flags: 0, ships: one(780, 16), probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [228, 300, 301, ...none(5)], dudeProbs: [30, 40, 30, ...zero(5)], avgShips: 10 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.RUN_SECONDS ?? 300);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const sample = () => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    const all = [...(world?.entities ?? [])].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    const assoc = [];
    const traders = {};
    let player;
    for (const [uuid, c] of all) {
        if (c.get('ControlledBy')?.peerId === peerId && c.get('MovementState')) {
            player = { uuid, credits: (c.get('CreditsComponent') ?? c.get('Credits'))?.credits,
                disabled: c.has('DisabledComponent') || c.has('Disabled') };
        }
        const npc = c.get('NpcComponent') ?? c.get('Npc');
        const govt = (c.get('GovtComponent') ?? c.get('Govt'))?.id;
        if (!npc) {
            continue;
        }
        if (govt === 'nova:176' && npc.aiType === 3) {
            assoc.push({ uuid, mode: npc.mode, boardTarget: npc.boardTarget,
                docked: npc.boardUntil !== undefined,
                target: (c.get('TargetComponent') ?? c.get('Target'))?.target });
        }
        // Every AI 1 ship: a trader keeps its AI type when it is captured,
        // so the check follows it by uuid across the change of govt.
        if (npc.aiType === 1 && !c.has('ShipExplodingComponent')) {
            traders[uuid] = { govt,
                disabled: c.has('DisabledComponent') || c.has('Disabled'),
                boarded: (c.get('Boarded') ?? c.get('BoardedComponent'))?.plundered === true };
        }
    }
    const playerTarget = player && all.find(([u]) => u === player.uuid)?.[1]
        .get('TargetComponent')?.target;
    return { assoc, traders, player, playerTarget };
};

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-assocplunder-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const shot = name => page.screenshot({ path: path.join(OUT, `assocplunder_${MODE}_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(3000);
await shot('start');

const start = Date.now();
const elapsed = () => ((Date.now() - start) / 1000).toFixed(1);
// assoc|trader -> { gone }
const finishes = new Map();
let finishShots = 0;
// trader uuid -> { by, docked, captured, spent, gone } for every board of a
// disabled Federation trader.
const boards = new Map();
const fedTraders = new Set();
let captureShots = 0;
// Tabs the player's target onto `uuid` (at most 40 presses).
async function targetShip(uuid) {
    for (let i = 0; i < 40; i++) {
        const t = await page.evaluate(sample);
        if (t.playerTarget === uuid) {
            return true;
        }
        await page.keyboard.press('Tab');
        await wait(120);
    }
    return false;
}
let playerDisabledAt;
let boardedBy;
let robbed;
let playerGoneAt;
let last;
while (Date.now() - start < SECONDS * 1000) {
    const s = await page.evaluate(sample);
    for (const [uuid, t] of Object.entries(s.traders)) {
        if (t.govt === 'nova:128') {
            fedTraders.add(uuid);
        }
    }
    for (const a of s.assoc) {
        const t = a.boardTarget && fedTraders.has(a.boardTarget)
            && s.traders[a.boardTarget];
        if (a.mode === 'board' && t?.disabled) {
            let rec = boards.get(a.boardTarget);
            if (!rec) {
                rec = { by: a.uuid };
                boards.set(a.boardTarget, rec);
                console.log(`${elapsed()} s: Association ${a.uuid.slice(0, 20)} sets out to board `
                    + `the disabled Federation trader ${a.boardTarget.slice(0, 20)}`);
            }
            if (a.docked && !rec.docked) {
                rec.docked = elapsed();
                console.log(`${rec.docked} s: docked on ${a.boardTarget.slice(0, 20)}`);
                if (captureShots < 2) {
                    await targetShip(a.boardTarget);
                    await shot(`dock_${captureShots}`);
                }
            }
        }
    }
    for (const [uuid, rec] of boards) {
        const t = s.traders[uuid];
        if (!rec.captured && !rec.spent && t && !t.disabled
            && t.govt === 'nova:176') {
            rec.captured = elapsed();
            console.log(`${rec.captured} s: CAPTURED: ${uuid.slice(0, 20)} is an Association ship now, flying`);
            if (captureShots < 2) {
                await targetShip(uuid);
                await shot(`captured_${captureShots}`);
                await wait(4000);
                await shot(`captured_${captureShots++}_later`);
            }
        }
        if (!rec.captured && !rec.spent && t?.disabled && t.boarded) {
            rec.spent = elapsed();
            console.log(`${rec.spent} s: boarded, NOT captured: ${uuid.slice(0, 20)} stays disabled (${t.govt})`);
        }
        if (!rec.gone && !t) {
            rec.gone = elapsed();
            console.log(`${rec.gone} s: ${uuid.slice(0, 20)} is gone (destroyed or left)`);
        }
    }
    for (const a of s.assoc) {
        const t = a.target && fedTraders.has(a.target) && s.traders[a.target];
        if (t?.disabled && a.mode === 'attack') {
            const key = `${a.uuid}|${a.target}`;
            if (!finishes.has(key)) {
                finishes.set(key, { gone: false });
                console.log(`${elapsed()} s: Association ${a.uuid.slice(0, 20)} attacks the disabled `
                    + `Federation trader ${a.target.slice(0, 20)}`);
                if (finishShots < 3) {
                    await shot(`finish_${finishShots++}`);
                }
            }
        }
    }
    for (const [key, rec] of finishes) {
        const [, traderId] = key.split('|');
        if (!rec.gone && !s.traders[traderId]) {
            rec.gone = true;
            console.log(`${elapsed()} s: trader ${traderId.slice(0, 20)} destroyed`);
        }
    }
    if (s.player?.disabled && playerDisabledAt === undefined) {
        playerDisabledAt = elapsed();
        console.log(`${playerDisabledAt} s: player disabled (credits ${s.player.credits})`);
        await shot('player_disabled');
    }
    const boarder = s.player && s.assoc.find(a => a.mode === 'board'
        && a.boardTarget === s.player.uuid);
    if (boarder && !boardedBy) {
        boardedBy = boarder.uuid;
        console.log(`${elapsed()} s: Association ${boarder.uuid.slice(0, 20)} sets out to board the player`);
    }
    if (boarder?.docked && !robbed) {
        await shot('dock');
    }
    if (last?.player && s.player && s.player.uuid === last.player.uuid
        && s.player.credits < last.player.credits && !robbed) {
        robbed = { from: last.player.credits, to: s.player.credits, at: elapsed() };
        console.log(`${robbed.at} s: credits ${robbed.from} -> ${robbed.to}`);
        await shot('robbed');
    }
    if (robbed && last?.player && (!s.player || s.player.uuid !== last.player.uuid
        || !s.player.disabled) && playerGoneAt === undefined) {
        playerGoneAt = elapsed();
        console.log(`${playerGoneAt} s: the robbed player is gone (destroyed / respawned)`);
        await shot('player_gone');
    }
    if (process.env.DEBUG) {
        console.log(`  ${elapsed()} assoc ${s.assoc.map(a => `${a.mode}:${a.target?.slice(0, 14)}/${a.boardTarget?.slice(0, 14)}`).join(' ')}; `
            + `traders ${Object.entries(s.traders).map(([u, t]) => `${u.slice(0, 14)}${t.disabled ? '(D)' : ''}`).join(' ')}; `
            + `player ${JSON.stringify(s.player)}`);
    }
    last = s;
    const captured = [...boards.values()].some(r => r.captured);
    if (MODE === 'hulk' ? captured : robbed && playerGoneAt !== undefined) {
        break;
    }
    await wait(250);
}
await shot('end');
const rows = [...finishes.values()];
const boardRows = [...boards.values()];
console.log(`Association boards of disabled Federation traders: ${boardRows.length}; `
    + `docked: ${boardRows.filter(r => r.docked).length}; captured: `
    + `${boardRows.filter(r => r.captured).length}; boarded, not captured: `
    + `${boardRows.filter(r => r.spent).length}`);
console.log(`Association attacks on disabled Federation traders: ${rows.length}; `
    + `ended with the trader destroyed: ${rows.filter(r => r.gone).length}`);
console.log(`player: disabled at ${playerDisabledAt ?? 'never'} s; boarded by Association: `
    + `${boardedBy ? 'yes' : 'no'}; robbed: ${robbed ? `${robbed.from} -> ${robbed.to} at ${robbed.at} s` : 'no'}; `
    + `destroyed after: ${playerGoneAt ?? 'not within the run'}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit((MODE === 'hulk' ? boardRows.some(r => r.captured) : boardedBy && robbed)
    && errors.length === 0 ? 0 : 1);
