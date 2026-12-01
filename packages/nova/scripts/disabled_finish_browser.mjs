/**
 * Headless-browser check that a warship FINISHES the ship it disabled
 * (reference "Disabled targets: jammers, finishing, boarding (distarget)";
 * npc/npc_decision.ts finishesDisabledTarget): an armed AI 3 keeps its
 * target through the disable and shoots it until it is destroyed.
 *
 * Needs a data folder whose Plug-ins hold the check's plug-in. Build it
 * with novaref's plugin-make from the spec printed by
 * `node scripts/disabled_finish_browser.mjs --spec`: stock sÿst 128
 * (Kania) flies AI 3 Federation (gövt 128) warships in the stock
 * Shuttle (armed, shïp 128) and AI 1 traders of the Pirate gövt 137 (a
 * Federation enemy) in shïp 778, an unarmed, immobile clone of the
 * Shuttle with Shield 0 and Armor 3000 (so the disable lasts a while), AvgShips 6:
 *
 *   mkdir -p <dir>/Plug-ins && ln -sh <canonical Nova_Data>/"Nova Files" <dir>/
 *   node scripts/disabled_finish_browser.mjs --spec > df.json
 *   node ../../scripts/novaref/novaref.mjs plugin-make df.json "<dir>/Plug-ins/DF Browser"
 *   NOVA_DATA_PATH=<dir> PORT=<own port> node dist/server.js
 *
 * The player enters Kania and, for SECONDS, samples every Federation
 * warship's mode and target and every trader's state (disabled, gone)
 * every 250 ms. Screenshots go to OUT.
 *
 * Exits 0 when at least one trader was disabled while a warship attacked
 * it, every such warship kept it as its target until it was gone, and the
 * page logged no errors.
 *
 *   PORT=<own server port> node scripts/disabled_finish_browser.mjs
 *       [SECONDS=120] [OUT=<dir>]
 *   (from packages/nova, with the server above running)
 */
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const none = n => Array(n).fill(-1);
const zero = n => Array(n).fill(0);
if (process.argv.includes('--spec')) {
    const one = (id, n) => [id, ...none(n - 1)];
    console.log(JSON.stringify({
        name: 'DF Browser',
        resources: [
            { type: 'shïp', id: 778, name: 'DF Trader', clone: 'shïp:128',
                set: { speed: 0, accel: 0, turn: 30, weapons: none(4), weaponCounts: zero(4),
                    weaponAmmo: zero(4), strength: 1, shield: 0, armor: 3000 } },
            { type: 'shän', id: 778, name: 'DF Trader', clone: 'shän:128' },
            { type: 'düde', id: 300, name: 'DF Fed Warship', clone: 'düde:128',
                set: { ai: 3, govt: 128, flags: 0, ships: one(128, 16), probs: [100, ...zero(15)] } },
            { type: 'düde', id: 301, name: 'DF Pirate Trader', clone: 'düde:128',
                set: { ai: 1, govt: 137, flags: 0, ships: one(778, 16), probs: [100, ...zero(15)] } },
            { type: 'sÿst', id: 128, name: 'Kania', clone: 'sÿst:128', override: true,
                set: { dudes: [300, 301, ...none(6)], dudeProbs: [30, 70, ...zero(6)], avgShips: 6 } },
        ],
    }, null, 1));
    process.exit(0);
}

const PORT = process.env.PORT;
if (!PORT) {
    throw new Error('Set PORT to your own server\'s port');
}
const SECONDS = Number(process.env.SECONDS ?? 120);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wait = ms => new Promise(r => setTimeout(r, ms));

const sample = () => {
    const world = window.displayWorld;
    const all = [...(world?.entities ?? [])].map(([uuid, entity]) =>
        [uuid, new Map([...entity.components].map(([c, v]) => [c.name, v]))]);
    const hunters = [];
    const traders = {};
    for (const [uuid, c] of all) {
        const npc = c.get('NpcComponent') ?? c.get('Npc');
        const govt = (c.get('GovtComponent') ?? c.get('Govt'))?.id;
        if (!npc) {
            continue;
        }
        if (govt === 'nova:128' && npc.aiType === 3) {
            hunters.push({ uuid, mode: npc.mode, npc: JSON.stringify(npc),
                target: (c.get('TargetComponent') ?? c.get('Target'))?.target });
        }
        // A trader in its death sequence (ExplodingComponent) counts as
        // gone: DropExplodingTargetSystem clears the lock at once.
        if (govt === 'nova:137' && npc.aiType === 1
            && !c.has('ShipExplodingComponent')) {
            traders[uuid] = { disabled: c.has('DisabledComponent') || c.has('Disabled') };
        }
    }
    return { hunters, traders };
};

const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio', '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(os.tmpdir(), `nova-disfinish-${process.pid}`),
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
page.on('console', m => {
    if (m.type() === 'error') {
        errors.push(m.text().slice(0, 300));
    }
});
const shot = name => page.screenshot({ path: path.join(OUT, `disfinish_${name}.png`) });

await page.goto(`http://localhost:${PORT}/?reset=1&mute=1&system=nova:128`
    + '&ship=nova:128&enter=1', { waitUntil: 'networkidle2', timeout: 90000 });
await page.waitForFunction(() => window.displayWorld && window.app
    && window.communicator?.uuid, { timeout: 90000 });
await wait(5000);
await shot('start');

// hunter|trader -> {disabledSeen, dropped, gone}
const pairs = new Map();
const deadline = Date.now() + SECONDS * 1000;
let shots = 0;
while (Date.now() < deadline) {
    const s = await page.evaluate(sample);
    for (const h of s.hunters) {
        const t = h.target && s.traders[h.target];
        if (t?.disabled && h.mode === 'attack') {
            const key = `${h.uuid}|${h.target}`;
            if (!pairs.has(key)) {
                pairs.set(key, { dropped: false, gone: false });
                if (shots < 4) {
                    await shot(`disabled_${shots++}`);
                }
            }
        }
    }
    for (const [key, rec] of pairs) {
        const [hunterId, traderId] = key.split('|');
        const h = s.hunters.find(x => x.uuid === hunterId);
        if (rec.gone || rec.dropped) {
            continue;
        }
        if (!s.traders[traderId]) {
            rec.gone = true;
        } else if (h && (h.mode !== 'attack' || h.target !== traderId)) {
            // The display world can drop a lock a moment before it shows
            // the death (its entity, or the death sequence's component):
            // a drop counts only if the trader is still there 3 s later.
            rec.lostAt ??= Date.now();
            if (Date.now() - rec.lostAt > 3000) {
                rec.dropped = true;
                console.log(`  dropped: hunter ${hunterId} now ${h.mode} on ${h.target}`
                    + ` (its trader ${traderId} ${s.traders[traderId].disabled ? 'still disabled' : 'repaired'})`
                    + (process.env.DEBUG ? ` npc ${h.npc}` : ''));
            }
        } else if (!h) {
            rec.gone = true;
            console.log(`  hunter ${hunterId} itself left`);
        }
    }
    if (process.env.DEBUG) {
        console.log(`  hunters ${s.hunters.map(h => `${h.mode}:${h.target?.slice(0, 4)}`).join(' ')}; `
            + `traders ${Object.entries(s.traders).map(([u, t]) => `${u.slice(0, 4)}${t.disabled ? '(D)' : ''}`).join(' ')}`);
    }
    await wait(250);
}
await shot('end');
const rows = [...pairs.values()];
console.log(`warships attacking a disabled trader: ${rows.length}; `
    + `kept it until it was gone: ${rows.filter(r => r.gone).length}; `
    + `dropped it: ${rows.filter(r => r.dropped).length}; `
    + `still on it at the end: ${rows.filter(r => !r.gone && !r.dropped).length}`);
console.log(`errors: ${errors.length ? errors.join('\n  ') : 'none'}`);
await browser.close();
process.exit(rows.length > 0 && rows.every(r => !r.dropped) && rows.some(r => r.gone)
    && errors.length === 0 ? 0 : 1);
