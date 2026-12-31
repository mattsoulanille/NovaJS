/**
 * What an evening costs in memory: a pilot who fights, lands, shops and jumps
 * for MINUTES of game time in the real client, on made-up data (or on DATA, see
 * rust_driven_browser.mjs; then the output belongs outside the repository).
 *
 *   [PORT=17800] [ENGINE=rust|both|ts] [MINUTES=30] [STAY=5] [SEED=59011]
 *       node scripts/rust_long_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * At twice the speed, so in about half the time and a little. STAY: minutes in a
 * system before it jumps on. A line for each minute, in MB:
 *
 *   engine   the wasm's memory, which never gets smaller while a room is played
 *   worker   the JavaScript heap of the simulation's worker, after a collection
 *   page     that of the page, after a collection
 *   process  all that the page's process holds, as the system counts it (Linux)
 */
import fs from 'node:fs';
import { BIG_GAME, drivenServer, drivenSession, drivenWorker, incidents } from './lib/driven.mjs';
import { launch, wait, words, workFolder } from './lib/rust_switch.mjs';
import { explorer } from './lib/wander.mjs';

const { PORT = '17800', ENGINE = 'rust', MINUTES = '30', STAY = '5', SEED = '59011', DATA } = process.env;
const TICKS = 3600;
const work = workFolder('nova-long-');
const server = await drivenServer(work, Number(PORT), Number(SEED), { data: DATA, speedGrid: BIG_GAME.speedGrid });
const browser = await launch(work);
const s = await drivenSession(browser, server, { engine: ENGINE === 'ts' ? '' : ENGINE,
    query: `&twice${DATA ? '' : '&ship=nova:130'}`, worker: await drivenWorker({ first: BIG_GAME.first }) });
const { page } = s;
const events = {};
const pilot = explorer(s, undefined, Number(SEED));

const mb = bytes => (bytes / 2 ** 20).toFixed(1).padStart(7);
const heap = async client => {
    await client.send('HeapProfiler.collectGarbage');
    return (await client.send('Runtime.getHeapUsage')).usedSize;
};
const pageClient = await page.createCDPSession();
const { processInfo } = await (await browser.target().createCDPSession()).send('SystemInfo.getProcessInfo');
/** Of the process that the page's workers are in, too. */
function held() {
    return processInfo.filter(({ type }) => type === 'renderer').map(({ id }) => {
        try { return Number(/^VmRSS:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${id}/status`, 'utf8'))[1]) * 1024; } catch { return 0; }
    }).reduce((a, b) => Math.max(a, b), 0);
}

let played = 0, system, rooms = 0, last = 0, minute = 0, since = 0;
/** Counts the ticks on, forgets what the page was told, and says the numbers once a minute. */
async function look() {
    const now = await page.evaluate(() => {
        const told = window.told.splice(0, window.seen ?? 0);
        window.seen = 0;
        window.frames_.splice(0);
        return { tick: window.simTick(), system: [...told, ...window.told].findLast(m => m.system)?.system,
            events: told.map(m => m.event).filter(Boolean) };
    });
    for (const event of now.events) { events[event] = (events[event] ?? 0) + 1; }
    // (Each system has a worker of its own, and an engine.)
    if (now.system !== undefined && now.system !== system) { system = now.system; rooms++; last = 0; }
    const more = Math.max(0, now.tick - last);
    played += more;
    since += more;
    last = now.tick;
    if (played < minute * TICKS) { return; }
    minute = Math.floor(played / TICKS) + 1;
    const workers = page.workers().filter(worker => /simulation/.test(worker.url()));
    const engine = await page.evaluate(() => window.engineMemory());
    const heaps = await Promise.all(workers.map(({ client }) => heap(client)));
    const status = await page.evaluate(() => window.novaSim.status());
    console.log(`${String(Math.floor(played / TICKS)).padStart(3)} min  engine ${mb(engine)}  worker ${heaps.map(mb).join(' +')}  page ${
        mb(await heap(pageClient))}  process ${mb(held())}  ships ${(await s.ships()).length}  room ${rooms} at ${now.tick}  ${
        status.desyncCount ? `DESYNCS ${status.desyncCount}  ` : ''}${(await words(page)).label ?? 'standard engine'}`);
}

let failed;
try {
    await s.enter();
    await s.settle();
    while (played < Number(MINUTES) * TICKS) {
        await pilot.shoot(12);
        await pilot.alive();
        await look();
        if (await pilot.land()) { await pilot.ashore(); }
        await look();
        if (since >= Number(STAY) * TICKS) {
            await pilot.alive();
            await look();
            await pilot.jump();
            since = 0;
            await look();
        }
    }
} catch (e) {
    failed = String(e.stack ?? e).slice(0, 500);
    await page.screenshot({ path: `${work.dir}/../long_failed_${ENGINE}.png` });
}
const said = await words(page);
console.log(JSON.stringify({ engine: ENGINE, minutes: +(played / TICKS).toFixed(1), rooms, said, failed,
    errors: page.errors, incidents: incidents(server).slice(0, 3), events }));
await wait(200);
await browser.close();
await server.stop();
process.exit(failed || page.errors.length || (ENGINE !== 'ts' && !/^Rust engine/.test(said.label ?? '')) ? 1 : 0);
