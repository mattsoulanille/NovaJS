/**
 * The switch between the engines (client/engine_switch.ts, docs/rust_engine.md)
 * in a real browser: headless Chrome, made-up data and pilots, servers of its
 * own.
 *
 *   [PORT=8480] [OUT=<dir for pictures>] [SEED=51200] node scripts/rust_switch_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`;
 *   takes PORT and the two after it; CHROME_PATH optional)
 *
 *  1. OFF. A page without the switch asks for nothing of Rust, copies no
 *     pilot and shows nothing.
 *  2. BACK. A core that refuses at a tick of the seed: copied once before,
 *     told in words, the game goes on; a second session is on the standard
 *     engine; the copy is brought back in Open Pilot.
 *     The same with the connection cut meanwhile: it says that it waits for
 *     it, and goes on once it is back.
 *  3. BOTH. The same with the report, which the page saves as a file.
 *  4. NO RUST, each in its own words: none in the build, no tables, a worker
 *     that refuses at the start, a browser without the database, a debug
 *     setting, the player's own files.
 *  5. WIPED. `?reset` clears the pilot at the start of the session: the copy
 *     is of before that.
 *  6. FOUR COPIES of a pilot in the dialog: whole, and nothing moves.
 *     AS A FILE. A copy that this build cannot bring back is saved as a file
 *     and says so; the file of one that it can is imported.
 *  7. AS BUILT. The build's own worker and engine play, alone and compared.
 *     (How they play: rust_driven_browser.mjs.)
 *  8. EARLY. The simulation worker is made while the title is up, goes with the
 *     preferences, and plays the first system; on TypeScript there is none. One that
 *     does not load is not heard of.
 *  9. FAULTY, with FAULTY=<file> (rust_faulty_engine.mjs): compared, an engine
 *     that plays wrong is found out and told of, and the game goes on.
 *
 * Exits 0 when every check passed.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { readEngine } from '../dist/src/server/engine_routes.js';
import {
    checks, engineAnswers, enterShip, hasSaid, inSpace, launch, leaveToTitle, newPilot, noteWords, NOVA, openPage, openTitle, pilots,
    playsOn, records, refuseSoon, serve, testWorker, wait, WORKER, words, workFolder,
} from './lib/rust_switch.mjs';

const PORT = Number(process.env.PORT ?? 8480);
const OUT = process.env.OUT;
const SEED = Number(process.env.SEED ?? 51200);
const work = workFolder('nova-rust-switch-');
const { check, failures } = checks();
const js = body => ({ status: 200, contentType: 'text/javascript', body });
const json = value => ({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
// (Within eight seconds of when the page has seen that it flies.)
const at = 30 + Math.imul(SEED, 2654435761) % 400;
const TICKS = at < 30 ? at + 400 : at;
const REFUSED = `The Rust engine can't play this: a ship here carries "Made-up Gun", `
    + 'which the Rust engine does not know. ';
const BACK = `${REFUSED}You are now on the standard engine. Nothing was lost.`;

const FAULT = 'The Rust engine can\'t play this: the Rust engine did not play this as the standard engine does. '
    + 'You are now on the standard engine. Nothing was lost.';
/** The file that ends in `end` in a folder of downloads, once it is there whole. */
async function downloaded(dir, end) {
    for (let i = 0; i < 100; i++) {
        const name = fs.existsSync(dir) && fs.readdirSync(dir).find(name => name.endsWith(end));
        if (name) { return path.join(dir, name); }
        await wait(100);
    }
    return undefined;
}

const picture = (page, name) => OUT && page.screenshot({ path: path.join(OUT, `switch_${name}.png`) });
const copiesOf = values => Object.keys(values).filter(key => key.includes(':before-rust')).sort();
const rustAsked = page => page.asked.filter(p => p.startsWith('/rust') || p.includes('engineTables'));
const textsOf = (values, key) => ['', ':history', ':discovery'].map(k => values[key + k] ?? null);

let browser, folder;
try {
    if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
    const [server, own, refusing, atStart, soon] = await Promise.all([
        serve(work, PORT), serve(work, PORT + 1, { env: { NOVA_BYO_ONLY: '1' } }),
        testWorker(TICKS, { told: true }), testWorker(0), testWorker(200, { told: true }),
    ]);
    // (It listens before it has looked.)
    for (let i = 0; i < 200 && !/Rust engine: /.test(server.log()); i++) { await wait(100); }
    check(/Rust engine: \S+\.wasm/.test(server.log()), 'the server says at its start that it has the Rust engine');
    browser = await launch(work);
    const fresh = () => browser.createBrowserContext();
    const errorsOf = (page, what) => check(page.errors.length === 0,
        `${what}: no errors on the page${page.errors.length ? `: ${page.errors.join('; ')}` : ''}`);

    async function off() {
        const page = await openPage(await fresh());
        await openTitle(page, `${server.url}/?mute=1&nointro`);
        await newPilot(page);
        await wait(1500);
        await leaveToTitle(page);
        const values = await records(page);
        check(rustAsked(page).length === 0, `off: nothing of Rust is asked for (of ${page.asked.length} requests)`);
        check(!Object.keys(values).some(key => key.includes('rust')) && Object.keys(values).length > 0,
            'off: a saved pilot, no copy and no mark');
        const { label, notice } = await words(page);
        check(label === undefined && notice === undefined, 'off: nothing is shown');
        await picture(page, 'off_title');
        errorsOf(page, 'off');
    }

    async function early() {
        const made = page => page.evaluate(() => window.simulationWorkers.map(w => w.ended ? 'ended' : 'there').join());
        const at = async (query, answers) => {
            const page = await openPage(await fresh(), answers);
            await page.evaluateOnNewDocument(() => {
                const { Worker } = window, all = window.simulationWorkers = [];
                window.Worker = class extends Worker {
                    constructor(url, ...rest) {
                        super(url, ...rest);
                        if (String(url).includes('simulation_bridge')) { all.push(this); }
                    }
                    terminate() { this.ended = true; super.terminate(); }
                };
            });
            await openTitle(page, `${server.url}/?mute=1&nointro${query}`);
            return page;
        };
        const soon = (page, wanted) => page.waitForFunction(wanted => window.simulationWorkers.map(w => w.ended ? 'ended' : 'there').join() === wanted,
            { timeout: 20000, polling: 50 }, wanted).catch(() => { });
        for (const kind of ['rust', 'both']) {
            const page = await at(`&engine=${kind}`);
            await soon(page, 'there');
            check(await made(page) === 'there', `early, ${kind}: a worker at the title (${await made(page)})`);
            await page.keyboard.press('p');
            await soon(page, 'ended');
            check(await made(page) === 'ended', `early, ${kind}: none while the preferences are open (${await made(page)})`);
            await page.keyboard.press('Escape');
            await soon(page, 'ended,there');
            check(await made(page) === 'ended,there', `early, ${kind}: another after them (${await made(page)})`);
            await newPilot(page);
            await playsOn(page);
            check(await made(page) === 'ended,there' && /^Rust engine/.test((await words(page)).label), `early, ${kind}: which plays the first system (${await made(page)})`);
            await leaveToTitle(page);
            await soon(page, 'ended,ended,there');
            check(await made(page) === 'ended,ended,there', `early, ${kind}: it goes with the session, and the title has the next (${await made(page)})`);
            errorsOf(page, `early, ${kind}`);
        }
        const standard = await at('');
        await wait(1500);
        check(await made(standard) === '', 'early: none on the standard engine');
        // (Empty, it would stop all requests.)
        const answers = { [WORKER]: { status: 404, body: '' }, '/none': { status: 404, body: '' } }, page = await at('&engine=rust', answers);
        await soon(page, 'ended');
        check(await made(page) === 'ended' && (await words(page)).notice === undefined, `early: one that does not load is not heard of (${await made(page)})`);
        delete answers[WORKER];
        await newPilot(page);
        check(await made(page) === 'ended,there' && (await words(page)).label === 'Rust engine', `early: and the entry has another (${await made(page)})`);
    }

    async function back(kind) {
        const context = await fresh();
        // A pilot of the standard engine's.
        const first = await openPage(context);
        await openTitle(first, `${server.url}/?mute=1&nointro`);
        await newPilot(first);
        await wait(1000);
        await leaveToTitle(first);
        await first.close();

        const page = await openPage(context, { [WORKER]: js(refusing) });
        await noteWords(page);
        const downloads = path.join(work.dir, `downloads-${kind}`);
        await (await page.createCDPSession()).send('Browser.setDownloadBehavior',
            { behavior: 'allow', downloadPath: downloads, browserContextId: context.id });
        await openTitle(page, `${server.url}/?mute=1&nointro&engine=${kind}`);
        await page.waitForFunction(() => /^Rust engine(,|$)/.test(
            document.getElementById('nova-engine-label')?.textContent), { timeout: 30000 });
        const before = await records(page);
        const [pilot] = await pilots(page);
        check(copiesOf(before).length === 0, `${kind}: no copy while nobody plays`);
        await page.evaluate(() => window.novaTitle.action.next('enterShip'));
        await inSpace(page);
        const flying = await words(page);
        check(/^Rust engine/.test(flying.label) && flying.notice === undefined,
            `${kind}: flying, the label says "${flying.label}"`);
        await picture(page, `${kind}_flying`);
        // The way back: first that it is under way, if it is seen at all.
        await refuseSoon(page);
        await page.waitForSelector('#nova-engine-notice', { timeout: 60000 });
        await picture(page, `${kind}_leaving`);
        await hasSaid(page, 'notice', BACK);
        const told = await words(page);
        check(told.notice === BACK, `${kind}: the notice after ${TICKS} ticks: ${told.notice}`);
        // (The next message may have taken its place there by now.)
        check(await hasSaid(page, 'line', BACK), `${kind}: the same in the game's message line`);
        check(told.label === 'Standard engine (why?)', `${kind}: and the label: ${told.label}`);
        await wait(300);
        await picture(page, `${kind}_back`);
        const played = await playsOn(page);
        check(played, `${kind}: the game goes on (tick ${played?.join(' to ')})`);
        const values = await records(page);
        const copies = copiesOf(values);
        const copy = JSON.parse(values[copies[0]] ?? '{}');
        check(copies.length === 1 && copies[0] === `${pilot.saveKey}:backup:before-rust`
            && JSON.stringify([copy.save, copy.history, copy.discovery])
                === JSON.stringify(textsOf(before, pilot.saveKey)),
        `${kind}: one copy, letter for letter what the pilot was before`);
        if (kind === 'both') {
            await page.click('#nova-engine-report');
            const file = await downloaded(downloads, '.json'), name = path.basename(file ?? '');
            check(/^engines-\d+\.json$/.test(name) && JSON.parse(fs.readFileSync(file, 'utf8')).madeUp,
                `both: the report is saved as a file (${name})`);
            errorsOf(page, kind);
            return;
        }
        // The notice closes, and comes back by the label.
        await page.click('#nova-engine-close');
        const closed = await words(page);
        await page.click('#nova-engine-label');
        check(closed.notice === undefined && (await words(page)).notice === BACK,
            'rust: the notice closes, and the label brings it back');
        await page.click('#nova-engine-close');

        // A second session: standard, no new copy, not said again.
        await leaveToTitle(page);
        const asked = rustAsked(page).length;
        await enterShip(page);
        await wait(1000);
        const again = await words(page);
        check(again.notice === undefined && again.label === 'Standard engine (why?)',
            'rust: a second session is on the standard engine, and it is not said again');
        await leaveToTitle(page);
        const later = await records(page);
        check(rustAsked(page).length === asked && copiesOf(later).length === 1
            && later[copies[0]] === values[copies[0]], 'rust: nothing is fetched for it, and the copy is the same');
        errorsOf(page, 'rust');

        // Brought back, on a page without the switch.
        const plain = await openPage(context);
        await openTitle(plain, `${server.url}/?mute=1&nointro`);
        await plain.evaluate(() => window.novaTitle.action.next('openPilot'));
        await plain.waitForSelector('[data-testid=open-pilot-bring-back]', { visible: true, timeout: 10000 });
        await picture(plain, 'open_pilot');
        await plain.click('[data-testid=open-pilot-bring-back]');
        await plain.waitForFunction(() => document.querySelector('[data-testid=open-pilot-status]')
            ?.textContent, { timeout: 10000 });
        await wait(200);
        await picture(plain, 'brought_back');
        const listed = await pilots(plain), stored = await records(plain);
        const returned = listed.find(p => p.id !== pilot.id);
        check(listed.length === 2 && /\(copy of \d{4}-\d\d-\d\d\)$/.test(returned?.name),
            `rust: brought back as "${returned?.name}"`);
        check(stored[returned?.saveKey] === copy.save && stored[pilot.saveKey] === later[pilot.saveKey]
            && stored[copies[0]] === values[copies[0]], 'rust: with its game; the played pilot and the copy stay');
        let question;
        plain.once('dialog', dialog => { question = dialog.message(); void dialog.dismiss(); });
        await plain.click(`[data-testid=open-pilot-entry-${pilot.id}]`);
        await plain.click('[data-testid=open-pilot-delete]');
        check(/copies from before sessions on the Rust engine are deleted with it/.test(question),
            `rust: before a deletion it says: ${question}`);
        await plain.click(`[data-testid=open-pilot-entry-${returned.id}]`);
        await plain.click('[data-testid=open-pilot-open]');
        await wait(500);
        await enterShip(plain);
        check(true, 'rust: and it flies');
        errorsOf(plain, 'brought back');
    }

    /** One start on the standard engine, with its sentence. */
    async function without(name, why, { answers = {}, prepare, setting, copied = 0 } = {}) {
        const page = await openPage(await fresh(), answers);
        if (prepare) { await page.evaluateOnNewDocument(prepare); }
        if (setting) {
            await openTitle(page, `${server.url}/?mute=1&nointro&engine=rust`);
            await page.evaluate(setting);
            await newPilot(page);
        } else {
            await page.goto(`${server.url}/?mute=1&nointro&enter&engine=rust`, { waitUntil: 'domcontentloaded' });
            await inSpace(page);
        }
        await page.waitForSelector('#nova-engine-notice', { timeout: 30000 });
        const { notice, label } = await words(page);
        check(notice === `You are on the standard engine: ${why}.`, `${name}: ${notice}`);
        check(label === 'Standard engine (why?)', `${name}: the label says "${label}"`);
        const line = await page.waitForFunction(text => {
            let found;
            const find = node => {
                if (node?.name === 'StatusLine') { found = node.children[0]?.text === text; }
                node?.children?.forEach(find);
            };
            find(window.app.stage);
            return found;
        }, { timeout: 20000, polling: 100 }, notice).then(() => true, () => false);
        check(line, `${name}: and in the game's message line after the arrival's`);
        await picture(page, name.replace(/\W+/g, '_'));
        if (!prepare) {
            check(copiesOf(await records(page)).length === copied, `${name}: ${copied} copies`);
        }
        errorsOf(page, name);
    }

    async function ownFiles() {
        folder = http.createServer((req, res) => {
            res.setHeader('Access-Control-Allow-Origin', '*');
            fs.createReadStream(path.join(NOVA, 'test_fixtures/synthetic/Nova Files/Synthetic Data.ndat')).pipe(res);
        });
        await new Promise(resolve => folder.listen(0, '127.0.0.1', resolve));
        const page = await openPage(await fresh(), {}, { serviceWorker: true });
        await page.goto(`${own.url}/?mute=1&nointro&byoTestHook&enter&engine=rust`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.novaByoTest?.waiting(), { timeout: 60000, polling: 50 });
        await page.evaluate(url => window.novaByoTest.provideFolder('My Nova',
            [{ path: 'Nova Files/Synthetic Data.ndat', url }]), `http://127.0.0.1:${folder.address().port}/`);
        await page.waitForSelector('#nova-engine-notice', { timeout: 60000 });
        const { notice } = await words(page);
        check(notice === 'You are on the standard engine: the Rust engine can\'t read game files of your own yet.',
            `own files: ${notice}`);
        await inSpace(page);
        check(rustAsked(page).length === 0, 'own files: nothing of Rust is asked for');
        await picture(page, 'own_files');
        errorsOf(page, 'own files');
    }

    async function cut() {
        const page = await openPage(await fresh(), { [WORKER]: js(soon) });
        await noteWords(page);
        await page.evaluateOnNewDocument(() => {
            const Real = WebSocket, open = new Set();
            let down = false;
            window.WebSocket = class extends Real {
                constructor(url, ...rest) {
                    super(down ? 'ws://127.0.0.1:1/' : url, ...rest);
                    open.add(this);
                }
            };
            window.connection = up => {
                down = !up;
                if (down) { open.forEach(socket => socket.close()); }
            };
        });
        await page.goto(`${server.url}/?mute=1&nointro&enter&engine=rust`, { waitUntil: 'domcontentloaded' });
        await inSpace(page);
        await page.evaluate(() => window.connection(false));
        await refuseSoon(page);
        const going = `${REFUSED}Going back to the standard engine... `;
        const waits = `${going}The connection to the server is down: the game waits for it, and goes on when it is back.`;
        await hasSaid(page, 'notice', waits);
        // (And it stays: longer than it takes to come back into the room.)
        await wait(3000);
        check((await words(page)).notice === waits, `cut: ${(await words(page)).notice}`);
        await picture(page, 'cut');
        await page.evaluate(() => window.connection(true));
        await hasSaid(page, 'notice', BACK, 40000);
        const told = await page.evaluate(() => window.seenWords.notice);
        check(told.at(-1) === BACK, `cut: with the connection back: ${told.at(-1)}`);
        check(told.slice(0, -1).every(text => text === waits
            || text === `${going}The game waits for the server's state of this system.`),
        `cut: in between, ${told.length - 2} more: ${told.slice(1, -1).map(text => text.slice(going.length)).join(' | ')}`);
        const played = await playsOn(page);
        check(played, `cut: and the game goes on (tick ${played?.join(' to ')})`);
        errorsOf(page, 'cut');
    }

    /** The start of a session itself can change the pilot. */
    async function wiped() {
        const context = await fresh();
        const first = await openPage(context);
        await openTitle(first, `${server.url}/?mute=1&nointro`);
        await newPilot(first);
        await wait(1000);
        await leaveToTitle(first);
        const before = await records(first);
        const [{ saveKey }] = await pilots(first);
        await first.close();
        const page = await openPage(context, { [WORKER]: js(atStart) });
        await page.goto(`${server.url}/?mute=1&nointro&enter&reset&engine=rust`, { waitUntil: 'domcontentloaded' });
        await inSpace(page);
        const values = await records(page);
        const copies = copiesOf(values);
        const copy = JSON.parse(values[copies[0]] ?? '{}');
        check(before[saveKey] && values[saveKey] !== before[saveKey], 'wiped: ?reset has cleared the pilot');
        check(copies.length === 1 && JSON.stringify([copy.save, copy.history, copy.discovery])
            === JSON.stringify(textsOf(before, saveKey)), 'wiped: and the copy is of before that');
        errorsOf(page, 'wiped');
    }

    async function asFile() {
        const context = await fresh();
        const page = await openPage(context);
        const downloads = path.join(work.dir, 'downloads-copy');
        await (await page.createCDPSession()).send('Browser.setDownloadBehavior',
            { behavior: 'allow', downloadPath: downloads, browserContextId: context.id });
        await openTitle(page, `${server.url}/?mute=1&nointro`);
        await newPilot(page);
        await wait(1000);
        await leaveToTitle(page);
        const values = await records(page);
        const [pilot] = await pilots(page);
        const [save, history, discovery] = textsOf(values, pilot.saveKey);
        const whole = { format: 'novajs-pilot-before-rust', version: 1, at: Date.now(), build: 'x', pilot,
            save, history, discovery };
        const later = JSON.stringify({ ...whole, save: JSON.stringify({ ...JSON.parse(save), version: 9999 }) });
        const first = `${pilot.saveKey}:backup:before-rust`;
        const put = rows => page.evaluate(rows => new Promise((resolve, reject) => {
            const request = indexedDB.open('novajs');
            request.onsuccess = () => {
                const tx = request.result.transaction('pilotData', 'readwrite');
                rows.forEach(row => tx.objectStore('pilotData').put(row));
                tx.oncomplete = () => { request.result.close(); resolve(); };
                tx.onabort = () => reject(tx.error);
            };
        }), rows);
        const button = '[data-testid=open-pilot-bring-back]';
        // Where the dialog's Open is, in every frame that it is there.
        const openDialog = () => page.evaluate(() => {
            window.openAt = new Set();
            window.looked = 0;
            const look = () => {
                const open = document.querySelector('[data-testid=open-pilot-open]');
                if (open) {
                    window.looked += document.querySelector('[data-testid=open-pilot-bring-back]') ? 1 : 0;
                    window.openAt.add(Math.round(open.getBoundingClientRect().y)); }
                requestAnimationFrame(look);
            };
            look();
            window.novaTitle.action.next('openPilot');
        }).then(() => page.waitForSelector(button, { visible: true, timeout: 10000 }))
            .then(() => page.waitForFunction(() => window.looked >= 5, { timeout: 20000, polling: 50 }));
        // All there can be: the first and three, each with a label of one line that is whole.
        const row = (seq, data) => ({ key: seq === 1 ? first : `${first}:${seq}`, seq, enc: 'plain', data });
        await put([row(1, later), ...[1000, 2000, 3000].map((seq, i) => row(seq, JSON.stringify(
            { ...whole, at: new Date(2026, 11, 28 + i, 22, 58, 58).getTime(), save: `${save}${' '.repeat(i)}` })))]);
        await openTitle(page, `${server.url}/?mute=1&nointro`);
        await openDialog();
        const labels = await page.$$eval(button, all => all.map(b => {
            const text = document.createRange();
            text.selectNodeContents(b);
            const box = b.getBoundingClientRect(), frame = b.parentElement.getBoundingClientRect();
            return { text: b.textContent, lines: text.getClientRects().length,
                fits: box.left >= frame.left && box.right <= frame.right && box.bottom <= innerHeight };
        }));
        const still = await page.evaluate(() => [...window.openAt]);
        await picture(page, 'four_copies');
        check(labels.length === 4 && labels.every(l => l.lines === 1 && l.fits) && still.length === 1,
            `four copies: each whole on one line, and no button moves (${still}): ${JSON.stringify(labels)}`);
        // The first has a later build's save. Of the two later ones the newest cannot be read.
        await put([row(2000, 'damaged'), { ...row(3000), enc: 'deleted' }]);
        await openTitle(page, `${server.url}/?mute=1&nointro`);
        await openDialog();
        const status = () => page.$eval('[data-testid=open-pilot-status]', e => e.textContent);
        const offered = await page.$$(button);
        check(offered.length === 2, `as a file: of three copies ${offered.length} are offered`);
        const places = await page.evaluate(() => [...window.openAt]);
        check(places.length === 1, `as a file: no button moves when the copies have been read (${places})`);
        await offered[0].click();
        await page.waitForSelector('[data-testid=open-pilot-copy-file]', { visible: true, timeout: 10000 });
        check(/could not be read by this build.*save the copy as a file/.test(await status()),
            `as a file: ${await status()}`);
        await picture(page, 'as_a_file');
        const [bring, beside] = await page.evaluate((...ids) => ids.map(id =>
            document.querySelector(id).getBoundingClientRect().toJSON()), button, '[data-testid=open-pilot-copy-file]');
        check(beside.y === bring.y && beside.x >= bring.right, 'as a file: the button for it stands beside the copy\'s');
        await page.click('[data-testid=open-pilot-copy-file]');
        const saved = await downloaded(downloads, '.plt');
        check(saved && fs.readFileSync(saved, 'utf8') === later,
            `as a file: the copy letter for letter; it says: ${await status()}`);
        // Taken in again: refused in words by this build; a whole one is a new pilot.
        const file = path.join(work.dir, 'whole.plt');
        fs.writeFileSync(file, JSON.stringify(whole));
        for (const [name, expected] of [[saved, /could not be read by this build/],
            [file, /^Imported ".* \(copy of \d/]]) {
            await (await page.$('[data-testid=open-pilot-file]')).uploadFile(name);
            await page.waitForFunction(source => new RegExp(source).test(
                document.querySelector('[data-testid=open-pilot-status]').textContent),
            { timeout: 10000 }, expected.source).catch(() => { });
            check(expected.test(await status()), `as a file, imported: ${await status()}`);
        }
        const listed = await pilots(page), after = await records(page);
        const added = listed.find(p => p.id !== pilot.id);
        check(listed.length === 2 && after[added.saveKey] === save && after[pilot.saveKey] === save
            && after[first] === later, 'as a file: one new pilot, with its game; everything else is as it was');
        errorsOf(page, 'as a file');
    }

    async function asBuilt(kind, label) {
        const page = await openPage(await fresh());
        await page.goto(`${server.url}/?mute=1&nointro&enter&engine=${kind}`, { waitUntil: 'domcontentloaded' });
        await inSpace(page);
        const played = await playsOn(page, 300);
        const said = await words(page);
        check(played && said.label === label && said.notice === undefined,
            `as built: "${said.label}" from tick ${played?.join(' to ')}${said.notice ? `: ${said.notice}` : ''}`);
        errorsOf(page, `as built, ${kind}`);
    }

    /** Both, with a Rust engine that turns a ship a little too far from tick 1200 on. On a
     * server of its own: behind other scenarios the room may be past that tick already, and
     * the difference is then found as the page joins, which is said in other words. */
    async function faulty() {
        if (!process.env.FAULTY) {
            console.log('SKIPPED faulty: no FAULTY=<file> (scripts/rust_faulty_engine.mjs makes one)');
            return;
        }
        const young = await serve(work, PORT + 2);
        const context = await fresh();
        const page = await openPage(context, engineAnswers(process.env.FAULTY));
        await noteWords(page);
        const downloads = path.join(work.dir, 'downloads-faulty');
        await (await page.createCDPSession()).send('Browser.setDownloadBehavior',
            { behavior: 'allow', downloadPath: downloads, browserContextId: context.id });
        await page.goto(`${young.url}/?mute=1&nointro&enter&engine=both`, { waitUntil: 'domcontentloaded' });
        await inSpace(page);
        const { label } = await words(page);
        await page.keyboard.down('ArrowLeft');
        await page.waitForSelector('#nova-engine-notice', { timeout: 60000 });
        await page.waitForFunction(() => /Nothing was lost/.test(window.seenWords.notice.at(-1)), { timeout: 30000, polling: 50 });
        await page.keyboard.up('ArrowLeft');
        const { notice, label: after } = await words(page);
        check(/^Rust engine, compared/.test(label) && after === 'Standard engine (why?)', `faulty: the label: "${label}", then "${after}"`);
        check(notice === FAULT, `faulty: the difference is found, and told: ${notice}`);
        await picture(page, 'faulty');
        await page.click('#nova-engine-report');
        const file = await downloaded(downloads, '.json');
        const report = file && JSON.parse(fs.readFileSync(file, 'utf8'));
        check(report, `faulty: the report is saved as a file (${path.basename(file ?? '')}: ${Object.keys(report ?? {})})`);
        if (OUT && file) { fs.copyFileSync(file, path.join(OUT, 'faulty_report.json')); }
        const played = await playsOn(page, 120);
        check(played, `faulty: the game goes on (tick ${played?.join(' to ')})`);
        check(!/desync/i.test(young.log()), 'faulty: the server noticed nothing');
        errorsOf(page, 'faulty');
    }

    const none = await readEngine(work.dir, {});
    const scenarios = [
        off, early, () => back('rust'), () => back('both'), ownFiles, wiped, asFile, cut,
        () => asBuilt('rust', 'Rust engine'), () => asBuilt('both', 'Rust engine, compared with the standard one'), faulty,
        () => without('no Rust in the build', none.reason, { answers: { '/rust/engine.json': json(none) } }),
        () => without('no tables', 'the server did not give the game\'s data for the Rust engine',
            { answers: { '/gameData/engineTables.json': { status: 404, body: '' } } }),
        () => without('refused at the start',
            'a ship here carries "Made-up Gun", which the Rust engine does not know',
            { answers: { [WORKER]: js(atStart) }, copied: 1 }),
        () => without('no database', 'the Rust engine plays only a pilot that is copied first, and that failed: '
            + 'this browser does not let the game use its database',
        { prepare: () => Object.defineProperty(window, 'indexedDB', { value: undefined }) }),
        () => without('shots as entities',
            'the Rust engine can\'t show shots as entities, which a debug setting asks for',
            { setting: () => { window.debugFlags.projectileEntities = true; } }),
    ];
    // Four at a time: each draws without a graphics card.
    await Promise.all(Array.from({ length: 4 }, async () => {
        for (let next; (next = scenarios.shift());) {
            await next().catch(e => check(false, `ended early: ${e.stack ?? e}`));
        }
    }));
} finally {
    folder?.close();
    await browser?.close();
}
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
