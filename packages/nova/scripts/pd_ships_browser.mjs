/**
 * Headless-browser check of an NPC's POINT DEFENSE at the player's own
 * hull (reference "Point defense at ships (pdships)"; hostility.ts
 * isPointDefenseEnemy): a pirate warship whose only weapon is a point
 * defense turret shoots it at a player whose hull carries shïp Flags2
 * 0x0008 (the Shuttle, nova:128), and holds fire at one whose hull does
 * not (the Leviathan, nova:131).
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/pd_ships_browser.mjs --spec`: stock sÿst 128 (Kania) gets
 * one düde of the xenophobic Pirate gövt 137, AI 3, flying a clone of the
 * Shuttle (shïp / shän 778) whose only weapon is the stock Quad Light
 * Blaster Turret (wëap 133, Guidance 9), AvgShips 4:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/pd_ships_browser.mjs --spec > pd.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make pd.json "<dir>/Plug-ins/PD Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * For each player hull, the player enters Kania, waits for the traffic,
 * then for SECONDS samples the display world every 250 ms: every point
 * defense shot a pirate owns, and what it is aimed at. Screenshots go to
 * OUT.
 *
 * Exits 0 when pirate PD shots were seen aimed at the Shuttle player, none
 * at the Leviathan player, and the page logged no errors.
 *
 *   PORT=<own server port> node scripts/pd_ships_browser.mjs
 *       [SECONDS=30] [OUT=<dir>]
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
        name: 'PD Browser',
        resources: [
            { type: 'shïp', id: 778, name: 'PD Pirate Shuttle', clone: 'shïp:128',
                set: { weapons: one(133, 4), weaponCounts: [1, 0, 0, 0], weaponAmmo: zero(4) } },
            // Its sprite: the Shuttle's (a hull without a shän draws nothing).
            { type: 'shän', id: 778, name: 'PD Pirate Shuttle', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'PD Pirate', clone: 'düde:128',
                set: { ai: 3, govt: 137, flags: 0, ships: one(778, 16), probs: hundred(16) } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, ...none(7)], dudeProbs: [100, ...zero(7)], avgShips: 4 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 30);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Every pirate PD shot in the display world, and the player's uuid. */
const sample = () => {
    const world = window.displayWorld;
    const peerId = window.communicator?.uuid;
    let player;
    const pirates = new Set();
    const shots = [];
    for (const [uuid, entity] of world?.entities ?? []) {
        const byName = {};
        for (const [component, value] of entity.components) {
            byName[component.name] = value;
        }
        if (byName.ControlledBy?.peerId === peerId && byName.MovementState) {
            player = uuid;
        }
        if (String(byName.Ship?.id ?? byName.ShipComponent?.id).endsWith(':778')) {
            pirates.add(uuid);
        }
        const data = byName.ProjectileData;
        if (data && (data.guidance === 'pointDefense' || data.guidance === 'pointDefenseBeam')) {
            shots.push({ uuid, owner: byName.Owner?.owner, target: byName.TargetComponent?.target });
        }
    }
    return {
        player, pirates: [...pirates],
        shots: shots.filter(s => pirates.has(s.owner)),
    };
};

async function run(ship, label) {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: true, protocolTimeout: 300000,
        args: ['--use-gl=angle', '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
            '--mute-audio'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
        userDataDir: path.join(os.tmpdir(), `nova-pdships-${process.pid}-${label}`),
    });
    const errors = [];
    try {
        const page = await browser.newPage();
        page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
        page.on('console', m => {
            if (m.type() === 'error') {
                errors.push(m.text().slice(0, 300));
            }
        });
        const shot = name => page.screenshot({ path: path.join(OUT, `pdships_${label}_${name}.png`) });
        // ?projectileEntities: shots reach the display world as
        // entities (owner, target, guidance), not on the packed lane.
        await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
            + `&ship=${ship}&enter=1&projectileEntities`, { waitUntil: 'networkidle2', timeout: 90000 });
        await page.waitForFunction(() => window.displayWorld && window.app
            && window.communicator?.uuid, { timeout: 90000 });
        await wait(8000);
        // Traffic arrives at random: give the pirates up to a minute to
        // show up before the sampling window opens.
        for (let i = 0; i < 60 && (await page.evaluate(sample)).pirates.length === 0; i++) {
            await wait(1000);
        }
        await shot('start');
        const seen = new Map();
        let atPlayer = 0;
        let pirates = 0;
        let shotAtPlayer = false;
        const deadline = Date.now() + SECONDS * 1000;
        while (Date.now() < deadline) {
            const s = await page.evaluate(sample);
            pirates = Math.max(pirates, s.pirates.length);
            for (const pd of s.shots) {
                if (!seen.has(pd.uuid)) {
                    seen.set(pd.uuid, pd);
                    if (pd.target === s.player) {
                        atPlayer++;
                        if (!shotAtPlayer) {
                            shotAtPlayer = true;
                            await shot('pd_at_player');
                        }
                    }
                }
            }
            await wait(250);
        }
        await shot('end');
        const targets = {};
        for (const pd of seen.values()) {
            targets[pd.target ?? 'none'] = (targets[pd.target ?? 'none'] ?? 0) + 1;
        }
        console.log(`${label} (${ship}): ${pirates} PD pirates; ${seen.size} pirate PD shots, `
            + `${atPlayer} aimed at the player; targets ${JSON.stringify(targets)}`);
        console.log(`  errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
        return { pirates, atPlayer, errors };
    } finally {
        await browser.close();
    }
}

const vulnerable = await run('nova:128', 'shuttle');
const tough = await run('nova:131', 'leviathan');
process.exit(vulnerable.pirates > 0 && tough.pirates > 0
    && vulnerable.atPlayer > 0 && tough.atPlayer === 0
    && vulnerable.errors.length === 0 && tough.errors.length === 0 ? 0 : 1);
