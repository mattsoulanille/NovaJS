/**
 * Headless-browser check of stray fire (reference "Stray shots and
 * hostility (strayshot)"; npc/stray_fire.ts): a player's shot that hits an
 * NPC he is NOT targeting starts a clock on the NPC (NpcComponent
 * `strayFrom` / `strayStart` / `strayLast`), and only stray fire kept up
 * for strayProvokeMs (3.7 s for an AI 3; 6.5 s for AI 1, 2 and 4) provokes it.
 *
 * A fresh pilot in SHIP (default the Shuttle, nova:128: a forward Light
 * Blaster) enters SYSTEM, targets nothing and sprays: Space and Left held
 * for SPRAY_S seconds, so the bolts sweep the traffic around the start.
 * Every 500 ms the display world is read: each NPC's stray clock, its
 * aggressor and mode. Screenshots go to OUT.
 *
 * Prints, per NPC the spray touched, the longest stray run seen and
 * whether (and how far into its run) it turned on the player. Exits 0 when
 * at least one NPC was seen with a stray clock running while it had not
 * recorded the player as its aggressor, no NPC that had been neutral at
 * the start turned on the player before its run had lasted about 3 s
 * (allowing a sample's slack), and the page logged no errors. (Traffic is
 * random: rerun, or pick a busier SYSTEM, when no bolt found a ship.)
 *
 *   PORT=<own server port> node scripts/stray_shot_browser.mjs
 *       [SYSTEM=nova:128] [SHIP=nova:128] [SPRAY_S=20] [OUT=<dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SYSTEM = process.env.SYSTEM ?? 'nova:128';
const SHIP = process.env.SHIP ?? 'nova:128';
const SPRAY_S = Number(process.env.SPRAY_S ?? 20);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-stray-shot-${process.pid}`),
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
const shot = name => page.screenshot({ path: path.join(OUT, `stray_shot_${name}.png`) });

/** The player's uuid and target, and every NPC's stray clock, aggressor,
 * mode and target, from the display world. */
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
            npcs.push({ uuid, strayFrom: npc.strayFrom, strayStart: npc.strayStart,
                strayLast: npc.strayLast, aggressor: npc.aggressor, mode: npc.mode,
                target: byName.TargetComponent?.target ?? byName.Target?.target });
        }
    }
    return { player, target, npcs };
});

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=${SYSTEM}`
    + `&ship=${SHIP}&enter=1`, { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(6000);
const start = await sample();
console.log(`player ${start.player}, target ${start.target ?? 'none'}, `
    + `${start.npcs.length} NPCs`);
// NPCs already after the player before a shot was fired (hostile traffic).
const hostileAtStart = new Set(start.npcs.filter(n => n.aggressor === start.player
    || (n.mode === 'attack' && n.target === start.player)).map(n => n.uuid));
await shot('before');

/** Per NPC: the longest stray run (ms) seen from the player, the run it
 * was last seen with, and that run when it first recorded the player as
 * its aggressor (undefined: never). */
const seen = new Map();
await page.keyboard.down('ArrowLeft');
await page.keyboard.down('Space');
const ticks = Math.round(SPRAY_S * 2);
for (let i = 0; i < ticks; i++) {
    await wait(500);
    const s = await sample();
    if (s.target) {
        console.log(`  note: a target was selected (${s.target}); the spray is no longer stray`);
    }
    for (const n of s.npcs) {
        const row = seen.get(n.uuid) ?? { maxRun: undefined, lastRun: undefined, provokedAfter: undefined };
        if (n.strayFrom === s.player && n.strayStart !== undefined) {
            const run = n.strayLast - n.strayStart;
            row.maxRun = Math.max(row.maxRun ?? 0, run);
            row.lastRun = run;
        }
        if (n.aggressor === s.player && row.provokedAfter === undefined
            && !hostileAtStart.has(n.uuid)) {
            row.provokedAfter = row.lastRun ?? -1;
            console.log(`  t=${(i + 1) / 2}s ${n.uuid}: provoked, its stray run last seen at `
                + `${row.lastRun ?? 'none'} ms, mode ${n.mode}`);
        }
        seen.set(n.uuid, row);
    }
    if (i === Math.round(ticks / 2)) {
        await shot('spraying');
    }
}
await page.keyboard.up('Space');
await page.keyboard.up('ArrowLeft');
await wait(1500);
await shot('after');

const touched = [...seen].filter(([, r]) => r.maxRun !== undefined);
for (const [uuid, r] of touched) {
    console.log(`  ${uuid}: stray run up to ${r.maxRun} ms`
        + (r.provokedAfter === undefined ? ', never provoked'
            : `, provoked (run last seen ${r.provokedAfter} ms)`));
}
// A provocation the sampler caught while the run it last saw was short is
// fine when the run went on past 3.7 s between samples (500 ms apart):
// allow one sample's slack below 3 s. One with no run ever seen was not a
// stray provocation (an aimed hit, a ship that turned for another reason).
const early = [...seen].filter(([, r]) => r.provokedAfter !== undefined
    && r.provokedAfter >= 0 && r.provokedAfter < 2500);
const strayWithoutProvoking = touched.some(([, r]) => r.provokedAfter === undefined
    || r.provokedAfter >= 1000);
console.log(`NPCs hostile at the start: ${hostileAtStart.size}; NPCs the spray touched: `
    + `${touched.length}; provoked under 2.5 s of stray fire: ${early.length}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(touched.length > 0 && strayWithoutProvoking && early.length === 0
    && errors.length === 0 ? 0 : 1);
