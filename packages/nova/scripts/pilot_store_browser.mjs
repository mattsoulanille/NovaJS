/**
 * Headless-browser check of the pilot store (client/pilot_store.ts):
 * pilots in IndexedDB instead of localStorage.
 *
 *  1. MIGRATION. A fresh browser profile gets an "old build" localStorage:
 *     the pilot file PILOT laid out as the registry + save + history keys
 *     the pre-store builds wrote, as many copies as localStorage takes,
 *     and the rest of localStorage filled up. The page then loads: every
 *     pilot key must be gone from localStorage and be in IndexedDB with
 *     exactly the text that was there.
 *  2. EXPORT. The first pilot is exported through the Open Pilot dialog;
 *     the download must be byte-for-byte the PILOT file it was made from.
 *  3. ROOM. The pilot is forked through the dialog until there are COUNT
 *     pilots (each ~3 MB as a file), then the page reloads (and a second
 *     tab opens): all must still be listed with their checkpoints.
 *  3b. OLD-BUILD TAB. localStorage pilot keys are written behind the
 *     store's back (a stale first-day save, a one-checkpoint history),
 *     then the page reloads: the real pilot must win and the stale
 *     copies be kept as backups in IndexedDB.
 *  4. PLAY. The newest fork is opened and flown: land at the nearest
 *     planet, depart (a checkpoint), save; after a reload the pilot has
 *     the new checkpoint and the save it left with.
 *
 * Exits 0 when every check passed and the page logged no errors.
 *
 *   PORT=<own server port> PILOT=<a NovaJS .plt export> \
 *       node scripts/pilot_store_browser.mjs [COUNT=12] [OUT=<screenshot dir>]
 *   (from packages/nova, with `PORT=<port> node dist/server.js` running)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT;
const PILOT = process.env.PILOT;
if (!PORT || !PILOT) {
    throw new Error('Set PORT (your own server) and PILOT (a .plt export)');
}
const COUNT = Number(process.env.COUNT ?? 12);
const OUT = process.env.OUT ?? os.tmpdir();
const CHROME = process.env.CHROME_PATH
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = `http://localhost:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

const fileText = fs.readFileSync(PILOT, 'utf8');
const file = JSON.parse(fileText);
const saveText = JSON.stringify(file.save);
const historyText = JSON.stringify(file.history);

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pilot-store-'));
const downloads = path.join(profileDir, 'downloads');
fs.mkdirSync(downloads);
const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, protocolTimeout: 300000,
    args: ['--use-gl=angle', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1280,800',
        '--mute-audio'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    userDataDir: path.join(profileDir, 'profile'),
});
const errors = [];
const failures = [];
function check(ok, what) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
    if (!ok) {
        failures.push(what);
    }
}
async function newPage() {
    const page = await browser.newPage();
    page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
    page.on('console', m => {
        const text = m.text();
        if (m.type() === 'error') {
            errors.push(text.slice(0, 300));
        }
        if (/Pilot store/.test(text)) {
            console.log(`  [page ${m.type()}] ${text.slice(0, 200)}`);
        }
    });
    return page;
}

/** In the page: every live IndexedDB pilot record, decoded. */
async function idbContents(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const r = indexedDB.open('novajs');
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        });
        const rows = await new Promise((resolve, reject) => {
            const r = db.transaction('pilotData').objectStore('pilotData').getAll();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        });
        db.close();
        const values = {};
        let storedBytes = 0;
        for (const row of rows) {
            if (row.enc === 'deleted') {
                continue;
            }
            storedBytes += row.enc === 'plain' ? row.data.length : row.data.byteLength;
            values[row.key] = row.enc === 'plain' ? row.data
                : await new Response(new Blob([row.data]).stream()
                    .pipeThrough(new DecompressionStream('gzip'))).text();
        }
        return { values, storedBytes };
    });
}

async function openTitle(page) {
    await page.goto(`${BASE}/?mute=1&nointro`, { waitUntil: 'networkidle2', timeout: 180000 });
    await page.waitForFunction(() => window.novaTitle && window.novaPilotStore,
        { timeout: 180000 });
    await page.evaluate(() => window.novaTitle.buildPromise);
    await wait(500);
}

async function openPilotDialog(page) {
    await page.evaluate(() => window.novaTitle.action.next('openPilot'));
    await page.waitForSelector('[data-testid=open-pilot-list]', { timeout: 30000 });
    await wait(300);
}

async function dialogEntries(page) {
    return page.$$eval('[data-testid^=open-pilot-entry-]', rows => rows.map(r => ({
        id: r.dataset.testid.slice('open-pilot-entry-'.length),
        text: r.innerText.replace(/\s+/g, ' ').trim(),
    })));
}

async function status(page) {
    return page.$eval('[data-testid=open-pilot-status]', s => s.textContent);
}

try {
    // ── 1. An old build's localStorage, full ───────────────────────────
    let page = await newPage();
    await page.goto(`${BASE}/version`, { waitUntil: 'load' });
    const seeded = await page.evaluate((saveText, historyText, file) => {
        localStorage.clear();
        const pilots = [];
        const keys = [];
        for (let i = 0; i < 4; i++) {
            const saveKey = i === 0 ? 'novajs:save' : `novajs:save:pilot-legacy${i}`;
            try {
                localStorage.setItem(saveKey, saveText);
                localStorage.setItem(`${saveKey}:history`, historyText);
            } catch {
                localStorage.removeItem(saveKey);
                localStorage.removeItem(`${saveKey}:history`);
                break;
            }
            keys.push(saveKey, `${saveKey}:history`);
            pilots.push({
                id: `legacy${i}`, name: i === 0 ? file.name : `${file.name} ${i + 1}`,
                saveKey,
                ...(file.profile ? { profile: file.profile } : {}),
                ...(file.controls ? { controls: file.controls } : {}),
                ...(file.settings ? { settings: file.settings } : {}),
                created: 1, updated: 1,
            });
        }
        localStorage.setItem('novajs:pilots',
            JSON.stringify({ version: 1, activeId: pilots[0].id, pilots }));
        // Fill whatever is left (a player at the "not enough browser
        // storage" message).
        let filler = 0;
        for (let size = 256 * 1024; size >= 16; size = Math.floor(size / 2)) {
            const chunk = 'f'.repeat(size);
            for (;;) {
                try {
                    localStorage.setItem(`novajs:test-filler-${filler}`, chunk);
                    filler++;
                } catch {
                    break;
                }
            }
        }
        let full = false;
        try {
            localStorage.setItem('novajs:test-probe', 'x'.repeat(64));
            localStorage.removeItem('novajs:test-probe');
        } catch {
            full = true;
        }
        return { pilots: pilots.length, keys, filler, full };
    }, saveText, historyText, file);
    console.log(`seeded ${seeded.pilots} legacy pilot(s) (${seeded.keys.length} keys), `
        + `${seeded.filler} filler keys; localStorage full: ${seeded.full}`);
    check(seeded.pilots >= 1 && seeded.full, 'old-build localStorage seeded and full');

    await openTitle(page);
    const afterMigration = await page.evaluate(() => ({
        status: window.novaPilotStore.status(),
        lsPilotKeys: Object.keys(localStorage).filter(k => k === 'novajs:save'
            || k.startsWith('novajs:save:')),
        registry: localStorage.getItem('novajs:pilots') !== null,
    }));
    console.log('store status after load:', JSON.stringify(afterMigration.status));
    check(afterMigration.lsPilotKeys.length === 0,
        'no pilot keys left in localStorage after migration');
    check(afterMigration.registry, 'registry still in localStorage');
    check(seeded.keys.every(k => afterMigration.status.migrated.includes(k)),
        'every seeded key reported migrated');
    const idb = await idbContents(page);
    check(seeded.keys.every(k => idb.values[k]
        === (k.endsWith(':history') ? historyText : saveText)),
        'IndexedDB holds every migrated key byte for byte');
    console.log(`IndexedDB: ${Object.keys(idb.values).length} keys, `
        + `${(idb.storedBytes / 1048576).toFixed(2)} MB stored (gzip) for `
        + `${(seeded.keys.reduce((n, k) => n + idb.values[k].length, 0) / 1048576).toFixed(2)} M chars`);
    await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) {
            if (k.startsWith('novajs:test-filler-')) {
                localStorage.removeItem(k);
            }
        }
    });
    await page.screenshot({ path: path.join(OUT, 'pilotidb_1_title_after_migration.png') });

    // ── 2. Export is byte-for-byte the file it came from ───────────────
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior',
        { behavior: 'allow', downloadPath: downloads });
    await openPilotDialog(page);
    let entries = await dialogEntries(page);
    await page.click(`[data-testid=open-pilot-entry-${entries[0].id}]`);
    await page.click('[data-testid=open-pilot-export]');
    let exported;
    for (let i = 0; i < 50 && !exported; i++) {
        await wait(200);
        exported = fs.readdirSync(downloads).find(f => f.endsWith('.plt'));
    }
    check(exported && fs.readFileSync(path.join(downloads, exported), 'utf8') === fileText,
        `export of the migrated pilot is byte-for-byte ${path.basename(PILOT)}`);

    // ── 3. Fork until there are COUNT pilots ──────────────────────────
    for (let n = entries.length; n < COUNT; n++) {
        await page.click(`[data-testid=open-pilot-entry-${entries[0].id}]`);
        await page.click('[data-testid=open-pilot-fork]');
        await page.waitForSelector('[data-testid=fork-pilot-ok]', { timeout: 30000 });
        await page.click('[data-testid=fork-pilot-ok]');
        await page.waitForFunction(() => /Copied|storage|Could not/.test(
            document.querySelector('[data-testid=open-pilot-status]')?.textContent ?? ''),
        { timeout: 60000 });
        const message = await status(page);
        if (!/^Copied/.test(message)) {
            check(false, `fork ${n + 1}: ${message}`);
            break;
        }
        await page.$eval('[data-testid=open-pilot-status]', s => { s.textContent = ''; });
    }
    entries = await dialogEntries(page);
    check(entries.length >= COUNT, `${entries.length} pilots after forking`);
    await page.screenshot({ path: path.join(OUT, 'pilotidb_2_many_pilots.png') });
    const usage = await page.evaluate(async () => {
        await window.novaPilotStore.flush();
        const estimate = await navigator.storage.estimate();
        return {
            estimate, persisted: await navigator.storage.persisted(),
            status: window.novaPilotStore.status(),
            lsChars: Object.entries(localStorage).reduce((n, [k, v]) => n + k.length + v.length, 0),
        };
    });
    console.log(`storage: ${(usage.estimate.usage / 1048576).toFixed(1)} MB of `
        + `${(usage.estimate.quota / 1048576).toFixed(0)} MB; persisted ${usage.persisted}; `
        + `localStorage now ${usage.lsChars} chars; store keys ${usage.status.keys}`);

    // ── reload: all still there, checkpoints included ─────────────────
    await openTitle(page);
    await openPilotDialog(page);
    const reloaded = await dialogEntries(page);
    check(reloaded.length === entries.length, `${reloaded.length} pilots after a reload`);
    check(reloaded.every(e => /checkpoints?/.test(e.text)),
        'every reloaded pilot still lists its checkpoints');
    console.log(`  e.g. ${reloaded.at(-1).text}`);
    await page.screenshot({ path: path.join(OUT, 'pilotidb_3_after_reload.png') });

    // A second tab: nothing left to migrate, the same pilots.
    const second = await newPage();
    await openTitle(second);
    const secondStatus = await second.evaluate(() => window.novaPilotStore.status());
    check(secondStatus.migrated.length === 0 && secondStatus.keys === usage.status.keys,
        `second tab: migrated ${secondStatus.migrated.length}, keys ${secondStatus.keys}`);
    await second.close();

    // ── 3b. An old-build tab writes behind the store's back ───────────
    // (a stale save started from the scenario's first day, and a
    // one-checkpoint history rebuilt from nothing): the real pilot must
    // win at the next load, and the stale copies be kept as backups.
    const victim = reloaded[0];
    const victimKey = await page.evaluate(id => JSON.parse(
        localStorage.getItem('novajs:pilots')).pilots.find(p => p.id === id)
        .saveKey, victim.id);
    const realBefore = await idbContents(page);
    const staleSave = JSON.stringify({ ...file.save, data: {
        ...file.save.data, date: { day: 1, month: 1, year: 1177 } } });
    const staleHistory = JSON.stringify({ version: 1, base: file.save,
        checkpoints: [{ id: '1', label: 'Departed Earth', patch: [] }], nextId: 2 });
    await page.evaluate((key, s, h) => {
        localStorage.setItem(key, s);
        localStorage.setItem(`${key}:history`, h);
    }, victimKey, staleSave, staleHistory);
    await openTitle(page);
    const afterStale = await idbContents(page);
    const lsAfterStale = await page.evaluate(() => Object.keys(localStorage)
        .filter(k => k === 'novajs:save' || k.startsWith('novajs:save:')));
    check(afterStale.values[victimKey] === realBefore.values[victimKey]
        && afterStale.values[`${victimKey}:history`]
            === realBefore.values[`${victimKey}:history`],
    'old-build tab: the real save and history won');
    const backups = Object.keys(afterStale.values)
        .filter(k => k.startsWith(`${victimKey}:backup:`)
            || k.startsWith(`${victimKey}:history:backup:`));
    check(backups.some(k => afterStale.values[k] === staleSave)
        && backups.some(k => afterStale.values[k] === staleHistory),
    `old-build tab: the stale copies are kept as backups (${backups.join(', ')})`);
    check(lsAfterStale.length === 0, 'old-build tab: localStorage cleared again');

    // ── 3c. Same-day progress nothing can prove newer: kept aside as a
    // contested copy, which the Open Pilot dialog offers to restore ────
    const sameDay = JSON.stringify({ ...file.save, data: {
        ...file.save.data, credits: (file.save.data.credits ?? 0) + 12345 } });
    await page.evaluate((key, s) => localStorage.setItem(key, s),
        victimKey, sameDay);
    await openTitle(page);
    check((await idbContents(page)).values[victimKey]
        === realBefore.values[victimKey], 'same-day copy: the stored save stays');
    await openPilotDialog(page);
    const noted = (await dialogEntries(page)).find(e => e.id === victim.id);
    check(/another copy set aside/.test(noted?.text ?? ''),
        `same-day copy: the dialog notes it (${noted?.text})`);
    await page.click(`[data-testid=open-pilot-entry-${victim.id}]`);
    page.once('dialog', d => d.accept());
    await page.click('[data-testid=open-pilot-restore]');
    await page.waitForFunction(() => /set aside|no longer/.test(
        document.querySelector('[data-testid=open-pilot-status]')?.textContent ?? ''),
    { timeout: 30000 });
    console.log(`  ${await status(page)}`);
    const restored = await idbContents(page);
    check(restored.values[victimKey] === sameDay,
        'same-day copy: Restore made it the pilot\'s game');
    check(Object.entries(restored.values).some(([k, v]) =>
        k.startsWith(`${victimKey}:backup:`) && k.endsWith(':contested')
        && v === realBefore.values[victimKey]),
    'same-day copy: the game it replaced is kept, restorable');
    const sideCount = await page.evaluate(() => window.novaPilotStore.status().backups);
    console.log(`  side records listed (not loaded): ${sideCount}`);
    await page.screenshot({ path: path.join(OUT, 'pilotidb_3c_restored.png') });
    await page.click('[data-testid=open-pilot-cancel]');
    await wait(500);
    await openTitle(page);
    await openPilotDialog(page);

    // ── 4. Play the newest fork: land, depart, save, reload ───────────
    const target = reloaded.at(-1);
    await page.click(`[data-testid=open-pilot-entry-${target.id}]`);
    await page.click('[data-testid=open-pilot-open]');
    await wait(1000);
    const saveKey = await page.evaluate(id => JSON.parse(localStorage.getItem('novajs:pilots'))
        .pilots.find(p => p.id === id).saveKey, target.id);
    // The newest checkpoint before the flight. (The count is no measure:
    // a full history squashes its oldest checkpoints as new ones land.)
    const before = JSON.parse((await idbContents(page)).values[`${saveKey}:history`])
        .checkpoints.at(-1).id;
    await page.evaluate(() => window.novaTitle.action.next('enterShip'));
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 180000, polling: 100 });
    await wait(5000);
    await page.screenshot({ path: path.join(OUT, 'pilotidb_4_in_space.png') });
    const planet = await page.evaluate(() => {
        const world = window.displayWorld;
        let ship;
        const planets = [];
        for (const [uuid, entity] of world.entities) {
            const byName = {};
            for (const [component, value] of entity.components) {
                byName[component.name] = value;
            }
            if ('ShipControl' in byName && byName.MovementState) {
                ship = byName.MovementState.position;
            }
            if (byName.Planet && byName.PlanetData?.flags?.canLand
                && !byName.PlanetData.gate) {
                planets.push({ uuid, id: byName.PlanetData.id,
                    position: byName.PlanetData.position });
            }
        }
        const dist = p => ship ? Math.hypot(p.position[0] - ship.x,
            p.position[1] - ship.y) : 0;
        planets.sort((a, b) => dist(a) - dist(b));
        return planets[0];
    });
    check(Boolean(planet), `a landable planet in the system (${planet?.id})`);
    await page.evaluate(u => window.novaAutopilot.navigateTo(u), planet.uuid);
    await page.waitForFunction(() => window.novaClientState?.().kind === 'landed',
        { timeout: 240000, polling: 100 });
    await wait(4000);
    await page.screenshot({ path: path.join(OUT, 'pilotidb_5_landed.png') });
    // Close any landing popups (pointer-only), then depart.
    for (let i = 0; i < 10; i++) {
        const at = await page.evaluate(() => {
            const find = (node, pred, out = []) => {
                if (!node || !node.visible) return out;
                if (pred(node)) out.push(node);
                for (const child of node.children ?? []) find(child, pred, out);
                return out;
            };
            const popups = find(window.app.stage, n => (n.name === 'OfferPopup'
                || n.name === 'NewsDialog') && n.worldVisible);
            if (popups.length === 0) return undefined;
            const buttons = find(popups.at(-1),
                n => typeof n.name === 'string' && n.name.startsWith('Button:'));
            const order = ['Decline', 'Refuse', 'No', 'Okay', 'OK', 'Done', 'Leave', 'Accept'];
            buttons.sort((a, b) => ((order.indexOf(a.name.slice(7)) + 100) % 100)
                - ((order.indexOf(b.name.slice(7)) + 100) % 100));
            const b = buttons[0]?.getBounds();
            return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        });
        if (!at) break;
        await page.mouse.click(at.x, at.y);
        await wait(800);
    }
    await page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', bubbles: true }));
    });
    await wait(60);
    await page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', key: 'd', bubbles: true }));
    });
    await page.waitForFunction(() => window.novaClientState?.().kind === 'inSpace',
        { timeout: 120000, polling: 100 });
    await wait(3000);
    const left = await page.evaluate(async key => {
        window.novaSaveNow();
        await window.novaPilotStore.flush();
        return window.novaPilotStore.status().pending;
    }, saveKey);
    const played = await idbContents(page);
    const playedHistory = JSON.parse(played.values[`${saveKey}:history`]);
    const playedSave = played.values[saveKey];
    check(left === 0, 'every write committed after the save');
    const newest = playedHistory.checkpoints.at(-1);
    check(newest.id !== before && /^Departed /.test(newest.label),
        `a new checkpoint: "${newest.label}" (id ${before} -> ${newest.id})`);

    await openTitle(page);
    const afterPlay = await idbContents(page);
    check(afterPlay.values[saveKey] === playedSave,
        'after a reload the save is the one the flight left');
    check(JSON.parse(afterPlay.values[`${saveKey}:history`]).checkpoints.at(-1).id
        === newest.id, 'after a reload the new checkpoint is still there');
    await openPilotDialog(page);
    const final = await dialogEntries(page);
    console.log(`  played pilot: ${final.find(e => e.id === target.id)?.text}`);
    // The list sorts most recently used first (its lastUsed stamp is in
    // the registry; the checkpoint times come from the moved histories).
    check(final[0]?.id === target.id, 'the played pilot heads the Open Pilot list');
    await page.screenshot({ path: path.join(OUT, 'pilotidb_6_after_play_reload.png') });
} catch (e) {
    failures.push(String(e));
    console.error(e);
} finally {
    await browser.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
}

console.log(`console errors: ${errors.length}`);
for (const e of errors) {
    console.log(`  ${e}`);
}
if (failures.length || errors.length) {
    console.log(`FAILED: ${failures.length} check(s)`);
    process.exit(1);
}
console.log('ALL PASSED');
