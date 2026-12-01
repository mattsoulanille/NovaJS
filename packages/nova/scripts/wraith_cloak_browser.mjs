/**
 * Headless-browser check of NPC cloaking in stock Wraith space (reference
 * "Wraith and NPC cloaking (wraithcloak)"; npc/npc_cloak.ts): a fresh
 * pilot enters SYSTEM (default nova:510 Hel'A'Forius, the "nasty" AI 4
 * Wraith of düde 144) and the NPCs are sampled from the display world
 * every 500 ms for WATCH_S seconds: hull, AI type, mode, whether cloaked,
 * and the distance from the player. With PROVOKE=1 the player (given two
 * Heavy Blaster Turrets) Tab-targets a Wraith, holds fire FIRE_S seconds
 * and the sampling goes on for another WATCH_S: the Wraith fight back,
 * hiding through each burst reload of their beams (Flags2 0x0100).
 *
 * Prints one line per sample of each Wraith and a per-hull summary (the
 * share of samples cloaked, while fighting and otherwise). Exits 0 when
 * some Adult or Youth Wraith was seen, every Adult / Youth that was just
 * flying around (not fighting, fleeing, under attack, or on / sitting by a
 * ship it buzzes) was cloaked in at least 90% of its samples (after
 * its first 5 s, the cloak fade), no Child was ever cloaked, and the page
 * logged no errors. Screenshots go to OUT.
 *
 *   PORT=<own server port> node scripts/wraith_cloak_browser.mjs
 *       [SYSTEM=nova:510] [WATCH_S=40] [PROVOKE=0] [FIRE_S=4] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { editPilotSave } from './lib/pilot_save.mjs';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:510';
const WATCH_S = Number(process.env.WATCH_S ?? 40);
const PROVOKE = process.env.PROVOKE === '1';
const FIRE_S = Number(process.env.FIRE_S ?? 4);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-wraith-cloak-${process.pid}`),
});
let exitCode = 1;
try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 300));
        }
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const shot = name => page.screenshot({ path: path.join(OUT, `wraith_cloak_${name}.png`) });

    /** Every NPC ship in the display world, with the player's position. */
    const sample = () => page.evaluate(() => {
        const world = window.displayWorld;
        const peerId = window.communicator?.uuid;
        let me;
        const npcs = [];
        for (const [uuid, entity] of world?.entities ?? []) {
            const c = {};
            for (const [component, value] of entity.components) {
                c[component.name] = value;
            }
            if (!c.MovementState) {
                continue;
            }
            if (c.ControlledBy?.peerId === peerId) {
                me = c.MovementState.position;
            } else if (c.NpcComponent && c.ShipData) {
                npcs.push({
                    uuid: uuid.slice(-6), name: c.ShipData.name,
                    ai: c.NpcComponent.aiType, mode: c.NpcComponent.mode ?? '-',
                    aggressor: c.NpcComponent.aggressor !== undefined,
                    sitting: c.NpcComponent.scanSatOn !== undefined
                        && c.NpcComponent.scanSatOn
                            === c.NpcComponent.scanTarget,
                    cloaked: c.CloakActiveComponent?.active === true,
                    x: c.MovementState.position.x, y: c.MovementState.position.y,
                });
            }
        }
        return me ? { me: [me.x, me.y], npcs } : undefined;
    });

    await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}&enter=1`,
        { waitUntil: 'networkidle2', timeout: 90000 });
    await page.waitForFunction(() => window.displayWorld && window.app
        && window.communicator?.uuid, { timeout: 90000 });
    await wait(4000);
    if (PROVOKE) {
        // Something to provoke with: two Heavy Blaster Turrets (oütf 132).
        await editPilotSave(page, `http://localhost:${PORT}`, save => {
            save.data.outfits = [...save.data.outfits, ['nova:132', 2]];
        });
        await page.goto(`http://localhost:${PORT}/?mute=1&system=${SYSTEM}&enter=1`,
            { waitUntil: 'networkidle2', timeout: 90000 });
        await page.waitForFunction(() => window.displayWorld && window.app
            && window.communicator?.uuid, { timeout: 90000 });
        await wait(4000);
    }
    await shot('entered');

    const log = [];
    // Wall-clock seconds each NPC was first sampled: its first 5 s (a
    // fade, a fresh arrival) are not scored.
    const firstSeen = new Map();
    const start = Date.now();
    const record = async (label, seconds) => {
        const t0 = Date.now();
        while (Date.now() - t0 < seconds * 1000) {
            const s = await sample();
            const now = (Date.now() - start) / 1000;
            for (const n of s?.npcs ?? []) {
                if (!firstSeen.has(n.uuid)) {
                    firstSeen.set(n.uuid, now);
                }
                log.push({ label, t: (Date.now() - t0) / 1000, ...n,
                    settled: now - firstSeen.get(n.uuid) > 5,
                    distance: Math.hypot(n.x - s.me[0], n.y - s.me[1]) });
            }
            await wait(500);
        }
    };
    await record('watch', WATCH_S);
    await shot('watched');

    if (PROVOKE) {
        // Target an uncloaked Wraith with Tab (cloaked ships are
        // skipped), then fire.
        await page.keyboard.press('Tab');
        await wait(300);
        await page.keyboard.down('Space');
        await wait(FIRE_S * 1000);
        await page.keyboard.up('Space');
        await shot('fired');
        await record('provoked', WATCH_S);
        await shot('after');
    }

    for (const e of log) {
        if (/wraith/i.test(e.name) && Math.round(e.t * 2) % 4 === 0) {
            console.log(e.label.padEnd(8), e.t.toFixed(1).padStart(5), e.uuid,
                e.name.padEnd(16), `ai ${e.ai}`, e.mode.padEnd(7),
                `cloaked ${String(e.cloaked).padEnd(5)}`,
                `dist ${e.distance.toFixed(0).padStart(5)}`, e.aggressor ? 'attacked' : '');
        }
    }
    // Busy: fighting, running, under attack, or on / sitting by the ship
    // it buzzes (npc_cloak.ts shows it there; the buzzed ship is taken to
    // be the player, so its distance stands in).
    const busy = e => e.mode === 'attack' || e.mode === 'flee' || e.aggressor
        || (e.mode === 'scan' && (e.sitting || e.distance <= 40));
    const summary = {};
    for (const e of log.filter(x => /wraith/i.test(x.name) && x.settled)) {
        const s = summary[e.name] ??= { idle: 0, idleCloaked: 0, busy: 0, busyCloaked: 0 };
        if (busy(e)) {
            s.busy++;
            s.busyCloaked += e.cloaked ? 1 : 0;
        } else {
            s.idle++;
            s.idleCloaked += e.cloaked ? 1 : 0;
        }
    }
    console.log(JSON.stringify(summary));
    console.log(`all NPC hulls seen: ${[...new Set(log.map(e => `${e.name} (AI ${e.ai})`))].join(', ')}`);
    const grown = Object.entries(summary).filter(([n]) => /adult|youth/i.test(n));
    const children = Object.entries(summary).filter(([n]) => /child/i.test(n));
    const idleCloaked = grown.length > 0 && grown.every(([, s]) =>
        s.idle === 0 || s.idleCloaked / s.idle >= 0.9);
    const childrenVisible = children.every(([, s]) => s.idleCloaked + s.busyCloaked === 0);
    console.log(`adults/youths seen: ${grown.length > 0}; idle ones cloaked: ${idleCloaked}; `
        + `children never cloaked: ${childrenVisible}; page errors: ${errors.length}`);
    for (const e of errors) {
        console.log(`  page error: ${e}`);
    }
    exitCode = idleCloaked && childrenVisible && errors.length === 0 ? 0 : 1;
} finally {
    await browser.close();
}
process.exit(exitCode);
