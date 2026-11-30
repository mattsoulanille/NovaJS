/**
 * Headless-browser check of UNARMED hunters (reference "Unarmed on-sight
 * hostiles (unarmed)"; npc/on_sight.ts isArmed): an AI 3 warship of a
 * government hostile to the player that carries no weapon reads NEUTRAL
 * (yellow corners) and never goes after the player; its armed twin reads
 * hostile (red) and attacks.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in (no stock
 * AI 3 / AI 4 hull is unarmed). Build it with novaref's plugin-make from
 * the spec printed by `node scripts/unarmed_hostile_browser.mjs --spec`:
 * stock sÿst 128 (Kania) gets two düdes of the xenophobic Pirate gövt 137,
 * AI 3, half an UNARMED clone of the Shuttle (shïp / shän 778), half the stock
 * (armed) Shuttle, AvgShips 6:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/unarmed_hostile_browser.mjs --spec > ua.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make ua.json "<dir>/Plug-ins/UA Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Kania in a Shuttle, waits for the traffic, then for
 * SECONDS samples every NPC (its weapons, mode and target) and presses Tab
 * through the ships, reading the target corners' style off the display's
 * TargetCornersResource (the texture the sprites wear) at each stop.
 * Screenshots go to OUT.
 *
 * Exits 0 when at least one unarmed and one armed pirate were Tabbed, every
 * unarmed one read neutral and every armed one hostile (unless attacking,
 * which is red either way), no unarmed pirate was ever seen attacking the
 * player, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/unarmed_hostile_browser.mjs
 *       [SECONDS=40] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    const one = (id, n) => [id, ...none(n - 1)];
    const hundred = n => [100, ...zero(n - 1)];
    console.log(JSON.stringify({
        name: 'UA Browser',
        resources: [
            { type: 'shïp', id: 778, name: 'UA Unarmed Shuttle', clone: 'shïp:128',
                set: { weapons: none(4), weaponCounts: zero(4), weaponAmmo: zero(4) } },
            // Its sprite: the Shuttle's (a hull without a shän draws nothing).
            { type: 'shän', id: 778, name: 'UA Unarmed Shuttle', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'UA Unarmed Pirate', clone: 'düde:128',
                set: { ai: 3, govt: 137, flags: 0, ships: one(778, 16), probs: hundred(16) } },
            { type: 'düde', id: 301, name: 'UA Armed Pirate', clone: 'düde:128',
                set: { ai: 3, govt: 137, flags: 0, ships: one(128, 16), probs: hundred(16) } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, 301, ...none(6)], dudeProbs: [50, 50, ...zero(6)], avgShips: 6 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 40);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-unarmed-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `unarmed_${name}.png`) });

/** The player, its target, the corners' style, and every NPC's weapons,
 * govt, mode and target, from the display world. */
const sample = () => page.evaluate(() => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let player, target;
    const npcs = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            player = uuid;
            target = byName.TargetComponent?.target ?? byName.Target?.target;
        }
        const npc = byName.NpcComponent ?? byName.Npc;
        if (npc) {
            const weapons = byName.WeaponsStateComponent;
            npcs.push({
                uuid, ship: byName.ShipComponent?.id ?? byName.Ship?.id,
                govt: byName.GovtComponent?.id ?? byName.Govt?.id,
                weapons: weapons ? [...weapons.values()].reduce((n, w) => n + w.count, 0) : undefined,
                ai: npc.aiType, mode: npc.mode,
                target: byName.TargetComponent?.target ?? byName.Target?.target,
            });
        }
    }
    let style;
    for (const [resource, value] of world?.resources ?? []) {
        if (resource.name === 'TargetCornersResource' && value?.sprites?.length) {
            for (const [name, texture] of value.textures) {
                if (texture === value.sprites[0].texture) {
                    style = name;
                }
            }
        }
    }
    return { player, target, style, npcs };
});

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(8000);
const first = await sample();
const pirates = s => s.npcs.filter(n => n.govt === 'nova:137' && n.ai === 3);
console.log(`player ${first.player}; ${first.npcs.length} NPCs, pirates: `
    + pirates(first).map(n => `${n.ship}(${n.weapons} guns)`).join(', '));
await shot('start');

const unarmedAttacks = new Set();
const tabbed = new Map();
const deadline = Date.now() + SECONDS * 1000;
let i = 0;
while (Date.now() < deadline) {
    await page.keyboard.down('Tab');
    await wait(80);
    await page.keyboard.up('Tab');
    await wait(700);
    const s = await sample();
    for (const n of pirates(s)) {
        if (n.weapons === 0 && n.mode === 'attack' && n.target === s.player) {
            unarmedAttacks.add(n.uuid);
        }
    }
    const t = s.npcs.find(n => n.uuid === s.target);
    if (process.env.DEBUG) console.log(`    [${i}] target ${t ? `${t.ship}/${t.govt}/ai${t.ai}/${t.weapons}` : s.target} style ${s.style}; pirates ${pirates(s).map(n => n.ship + ":" + n.mode).join(" ")}`);
    if (t && t.govt === 'nova:137' && t.ai === 3 && s.style) {
        const attacking = t.mode === 'attack' && t.target === s.player;
        const key = t.uuid;
        if (!tabbed.has(key)) {
            await shot(`tab_${String(i).padStart(2, '0')}_${t.weapons === 0 ? 'unarmed' : 'armed'}_${s.style}`);
            console.log(`  Tab: ${t.ship} (${t.weapons} guns, mode ${t.mode}${attacking ? ', attacking the player' : ''}): ${s.style}`);
        }
        tabbed.set(key, { weapons: t.weapons, style: s.style, attacking });
    }
    i++;
}
await shot('end');

const rows = [...tabbed.values()];
const unarmed = rows.filter(r => r.weapons === 0);
const armed = rows.filter(r => r.weapons > 0);
const badUnarmed = unarmed.filter(r => r.style !== 'neutral');
const badArmed = armed.filter(r => r.style !== 'hostile');
console.log(`Tabbed pirates: ${unarmed.length} unarmed (${unarmed.map(r => r.style).join(', ')}), `
    + `${armed.length} armed (${armed.map(r => r.style).join(', ')})`);
console.log(`unarmed pirates seen attacking the player: ${unarmedAttacks.size}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(unarmed.length > 0 && armed.length > 0 && badUnarmed.length === 0
    && badArmed.length === 0 && unarmedAttacks.size === 0 && errors.length === 0 ? 0 : 1);
