/**
 * What an evening costs in memory: a pilot who fights, lands, shops, hires and
 * jumps in the real client, on made-up data with a ship that keeps going (or on DATA, see
 * rust_driven_browser.mjs; then the output belongs outside the repository).
 *
 *   [PORT=17800] [ENGINE=rust|both|ts] [WALL=120] [EVERY=10] [STAY=2] [SEED=59011] [DRAWS=15] [FLEET=0] [OUT=<dir>]
 *       node scripts/rust_long_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *   ... node scripts/rust_long_browser.mjs fleet <dir>/fleet_ts.jsonl
 *   ... node scripts/rust_long_browser.mjs grows <dir>/long_rust.jsonl [<dir>/long_ts.jsonl ...]
 *
 * For WALL minutes, at twice the speed while the page keeps up. STAY: minutes of
 * game time in a system before it jumps on. A line every EVERY minutes, in MB:
 *
 *   engine   the wasm's memory, which never gets smaller while a room is played
 *   worker   the JavaScript heap of the simulation's worker, after a collection
 *   workers  how many the page has had, and how many of them there are
 *   page     that of the page, after a collection
 *   process  all that the page's process holds, as the system counts it (Linux)
 *   server   the same of the server's
 *
 * and the time between two frames of the page, in ms, of which only every DRAWSth
 * is drawn: without a graphics card that alone takes several processors. With OUT each line is also
 * in long_<engine>.jsonl, with the length of every list, map and buffer that the
 * worker's host and the page's globals lead to (`grows` says which of them do),
 * and there is a snapshot of the page's heap from the third line and from the end.
 * FLEET: how many escorts it is given wherever it has fewer, and half as many after
 * every third jump for three systems, when it lets go of the rest; without it it has
 * those that it hires, and no more than four. What became of each of them is then in
 * fleet_<engine>.jsonl (`fleet` tells it).
 * A page that loads again, or an engine that gives up, ends it as failed.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BIG_GAME, drivenServer, drivenSession, drivenWorker, incidents, sizesOf } from './lib/driven.mjs';
import { tellFleet, traceFleet } from './lib/fleet_trace.mjs';
import { makeLongData } from './lib/more_data.mjs';
import { launch, wait, words, workFolder } from './lib/rust_switch.mjs';
import { explorer } from './lib/wander.mjs';

if (process.argv[2] === 'grows') {
    for (const file of process.argv.slice(3)) { grows(file); }
    process.exit(0);
}

if (process.argv[2] === 'fleet') {
    console.log(tellFleet(fs.readFileSync(process.argv[3], 'utf8').trim().split('\n').map(line => JSON.parse(line))));
    process.exit(0);
}

/** What is longer in the last third than in the middle one, and there than in
 * the first: each by its least, for what comes and goes with a room. */
function grows(file) {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(line => line.sizes);
    const third = Math.floor(lines.length / 3);
    const least = (from, path) => Math.min(...lines.slice(from, from + third).map(line => line.sizes[path] ?? 0));
    const names = [...new Set(lines.flatMap(line => Object.keys(line.sizes)))];
    console.log(`${path.basename(file)}: ${lines.length} lines, ${names.length} lists`);
    for (const name of names) {
        const [a, b, c] = [0, 1, 2].map(n => least(lines.length - (3 - n) * third, name));
        if (a < b && b < c) { console.log(`  ${name}: ${a} ${b} ${c}`); }
    }
}

const { PORT = '17800', DRAWS = '15', ENGINE = 'rust', WALL = '120', EVERY = '10', STAY = '2', SEED = '59011', DATA, OUT } = process.env;
const TICKS = 3600, FLEET = Number(process.env.FLEET ?? 0);
const work = workFolder('nova-long-');
const server = await drivenServer(work, Number(PORT), Number(SEED), { data: DATA ?? await makeLongData(path.join(work.dir, 'long')), speedGrid: BIG_GAME.speedGrid });
const browser = await launch(work);
const s = await drivenSession(browser, server, { engine: ENGINE === 'ts' ? '' : ENGINE,
    query: `&twice${DATA ? '' : '&ship=nova:130'}`, worker: await drivenWorker({ first: BIG_GAME.first }) });
const { page } = s;
const events = {}, did = { jumps: 0, landings: 0, released: 0, slips: [] };
const pilot = explorer(s, note => { did[note] = (did[note] ?? 0) + 1; }, Number(SEED), true);
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
const keep = (name, text) => OUT && fs.appendFileSync(path.join(OUT, name), text);

const mb = bytes => +(bytes / 2 ** 20).toFixed(1);
const heap = async client => {
    await client.send('HeapProfiler.collectGarbage');
    return (await client.send('Runtime.getHeapUsage')).usedSize;
};
const pageClient = await page.createCDPSession();
await pageClient.send('Performance.enable');
const { processInfo } = await (await browser.target().createCDPSession()).send('SystemInfo.getProcessInfo');
const resident = id => {
    try { return Number(/^VmRSS:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${id}/status`, 'utf8'))[1]) * 1024; } catch { return 0; }
};
/** Of the process that the page's workers are in, too. */
const held = () => Math.max(...processInfo.filter(({ type }) => type === 'renderer').map(({ id }) => resident(id)));

async function snapshot(name) {
    if (!OUT) { return; }
    const file = fs.createWriteStream(path.join(OUT, name));
    const write = ({ chunk }) => file.write(chunk);
    pageClient.on('HeapProfiler.addHeapSnapshotChunk', write);
    await pageClient.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    pageClient.off('HeapProfiler.addHeapSnapshotChunk', write);
    await new Promise(resolve => file.end(resolve));
}

// (Two that last, one that does not.)
const SHIPS = ['nova:130', 'nova:130', 'nova:128'];
const began = Date.now(), minutes = () => (Date.now() - began) / 60000;
let played = 0, system, rooms = 0, last = 0, since = 0, lines = 0, next = 0, gaps = [];
/** Counts the ticks on, forgets what the page was told, and says the numbers when it is time. */
async function look(now = minutes() >= next) {
    const seen = await page.evaluate(() => {
        const told = window.told.splice(0, window.seen ?? 0);
        window.seen = 0;
        const frames = window.frames_.splice(0, window.frames_.length - 1);
        return { same: window.longRun, workers: [window.simulationWorkers, window.liveWorkers], tick: window.simTick(), system: [...told, ...window.told].findLast(m => m.system)?.system,
            told, gaps: frames.slice(1).map(([at], i) => at - frames[i][0]) };
    });
    if (!seen.same) { throw new Error('the page was loaded again'); }
    gaps.push(...seen.gaps);
    for (const { event, resync } of seen.told) {
        if (event) { events[event] = (events[event] ?? 0) + 1; }
        if (resync !== undefined) { did.resyncs = (did.resyncs ?? 0) + 1; }
    }
    // (With the inputs and a digest of what is in them: where two engines' sessions part,
    // whether it was one that came later or that the page gave otherwise.)
    const digest = what => createHash('md5').update(JSON.stringify(what)).digest('hex').slice(0, 6);
    keep(`long_${ENGINE}.hashes`, seen.told.map(m => m.hash ? `${m.room} ${m.system} ${m.checkpoint} ${m.hash}\n`
        : m.record ? `${m.room} ${m.system} ${m.record.tick} ${m.record.inputs.map(({ kind, events }) =>
            [kind, ...(events ?? []).map(({ action, state }) => `${action}:${state}`)].join('/')).join()} #${digest(m.record.inputs)}\n` : '').join(''));
    if (FLEET) {
        const trace = await page.evaluate(() => window.fleetTrace.splice(0));
        keep(`fleet_${ENGINE}.jsonl`, [...seen.told.filter(m => m.of), ...trace].map(line => `${JSON.stringify(line)}\n`).join(''));
    }
    // (Each system begins at tick 0.)
    if (seen.system !== undefined && seen.system !== system) { system = seen.system; rooms++; last = 0; }
    const more = Math.max(0, seen.tick - last);
    played += more;
    since += more;
    last = seen.tick;
    const { label, notice } = await words(page), status = await page.evaluate(() => window.novaSim.status());
    if ((ENGINE !== 'ts') !== /^Rust engine/.test(label ?? '') || notice) { throw new Error(`no longer on the engine: ${label} ${notice}`); }
    if (status.desyncCount || status.resyncFailed) { throw new Error(`desyncs: ${status.desyncCount}`); }
    if (!now) { return; }
    next += Number(EVERY);
    const workers = page.workers().filter(worker => /simulation/.test(worker.url()));
    const heaps = await Promise.all(workers.map(({ client }) => heap(client)));
    const ships = await s.ships(), mine = ships.find(ship => ship.mine);
    const { metrics } = await pageClient.send('Performance.getMetrics');
    const metric = name => metrics.find(m => m.name === name)?.value;
    const sizes = { ...await page.evaluate(() => window.workerSizes()), ...await page.evaluate(`(${sizesOf})(Object.fromEntries(Object.getOwnPropertyNames(window)
        .filter(name => /^(nova|sim|display|app$|PIXI|communicator|multiRoom|world|myShip|told|frames_)/.test(name)).map(name => [name, window[name]])))`) };
    gaps.sort((a, b) => a - b);
    const part = q => gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))];
    const line = { at: +minutes().toFixed(1), played: +(played / TICKS).toFixed(1), engine: mb(await page.evaluate(() => window.engineMemory())),
        worker: heaps.map(mb), workers: seen.workers, page: mb(await heap(pageClient)), process: mb(held()), server: mb(resident(server.pid)),
        entities: await page.evaluate(() => window.displayWorld.entities.size), ships: ships.length,
        fleet: ships.filter(ship => !ship.mine && mine && ship.owner === mine.owner).length,
        frames: { half: part(0.5), most: part(0.99), worst: gaps.at(-1) }, nodes: metric('Nodes'), listeners: metric('JSEventListeners'),
        room: rooms, tick: seen.tick, rollbacks: status.rollbackEvents };
    gaps = [];
    const { rollbacks, ...short } = line;
    console.log(JSON.stringify(short));
    keep(`long_${ENGINE}.jsonl`, `${JSON.stringify({ ...line, sizes })}\n`);
    if (++lines === 3) { await snapshot(`long_${ENGINE}_early.heapsnapshot`); }
}

/** Whether those that fly are in the pilot's save, as it would be written now. */
async function savedFleet() {
    const save = (await pilot.saved()).escorts?.map(({ uuid }) => uuid) ?? [];
    const ships = await s.ships(), mine = ships.find(ship => ship.mine);
    const fly = ships.filter(ship => !ship.mine && mine && ship.owner === mine.owner).map(({ uuid }) => uuid);
    await page.evaluate(line => window.fleetTrace.push({ tick: window.simTick(), system: window.told.findLast(m => m.system)?.system,
        kind: window.novaClientState().kind, ...line }), { save, flying: fly.length, missing: fly.filter(uuid => !save.includes(uuid)) });
}

/** Lets go of those that are too many, and with FLEET gets those that it has too few. */
async function sizeFleet() {
    const ships = await s.ships(), mine = ships.find(ship => ship.mine);
    if (!mine) { return; }
    if (FLEET) { await savedFleet(); }
    const most = !FLEET ? 4 : Math.floor(did.jumps / 3) % 2 ? Math.floor(FLEET / 2) : FLEET;
    const fleet = ships.filter(ship => !ship.mine && ship.owner === mine.owner);
    // (What it had, and what it is to have.)
    if (FLEET) { (did.fleets ??= []).push(`${fleet.length}>${most}`); }
    if (FLEET && fleet.length < most) {
        const more = Array.from({ length: most - fleet.length }, (_, i) => SHIPS[i % SHIPS.length]);
        await page.evaluate(ships => window.novaSpawnEscorts(ships), more);
        did.given = (did.given ?? 0) + more.length;
    }
    for (const { uuid } of fleet.slice(most)) {
        await page.evaluate(target => window.give({ kind: 'escortAction', action: { kind: 'releaseEscort', target } }), uuid);
        did.released++;
    }
    if (FLEET && fleet.length > most) {
        await page.evaluate(released => window.fleetTrace.push({ tick: window.simTick(), released }), fleet.slice(most).map(({ uuid }) => uuid));
    }
    await pilot.next();
    if (FLEET) {
        const now = (await s.ships()).filter(ship => !ship.mine && ship.owner === mine.owner).length;
        did.mostFleet = Math.max(did.mostFleet ?? 0, now);
    }
}

let failed;
try {
    await s.enter();
    await s.settle();
    await page.evaluate(() => { window.longRun = true; });
    if (FLEET) { await page.evaluate(traceFleet); }
    await s.draws(Number(DRAWS));
    while (minutes() < Number(WALL)) {
        try {
            // (It may have got down just after `land` gave up on it.)
            if (await page.evaluate(() => window.novaClientState().kind === 'landed')) { await pilot.ashore(); did.landings++; }
            await pilot.shoot(12);
            await pilot.alive();
            await pilot.mended();
            await look();
            if (did.landings % 3 === 2) { await pilot.fighters(); }
            await sizeFleet();
            if (await pilot.land()) {
                if (FLEET) { await savedFleet(); }
                await pilot.ashore();
                did.landings++;
                if (FLEET) { await savedFleet(); }
            }
            await look();
            if (since >= Number(STAY) * TICKS) {
                await pilot.alive();
                await pilot.mended();
                await look();
                await pilot.jump();
                did.jumps++;
                since = 0;
                await look();
            }
        } catch (e) {
            // (The script's own: a dialog that it did not expect. What ends the run, `look` says.)
            await look(false);
            did.slips.push(`${minutes().toFixed(1)}: ${String(e.message ?? e).slice(0, 150)}`);
            const state = await page.evaluate(() => JSON.stringify(window.novaClientState(), (key, v) => key && typeof v === 'object' ? undefined : v));
            console.log(`slip ${did.slips.at(-1)} ${state} ${JSON.stringify(await words(page))} ${JSON.stringify((await s.stage('^Button:')).map(({ name, on }) => `${name} ${on}`))}`);
            if (OUT) { await page.screenshot({ path: path.join(OUT, `long_slip_${ENGINE}_${did.slips.length}.png`) }); }
            if (did.slips.length > 40) { throw e; }
            for (const key of ['ArrowUp', 'KeyJ', 'Space', 'ControlLeft', 'KeyA']) { await page.keyboard.up(key); }
            await pilot.alive();
            await pilot.answer();
        }
    }
    await look(true);
} catch (e) {
    failed = String(e.stack ?? e).slice(0, 500);
    await page.screenshot({ path: path.join(OUT ?? work.dir, `long_failed_${ENGINE}.png`) }).catch(() => { });
}
await snapshot(`long_${ENGINE}_late.heapsnapshot`).catch(e => console.log(`no snapshot: ${e.message}`));
const said = await words(page);
const noticed = incidents(server).slice(0, 3);
console.log(JSON.stringify({ engine: ENGINE, wall: +minutes().toFixed(1), minutes: +(played / TICKS).toFixed(1), rooms, said, failed, did,
    errors: page.errors, incidents: noticed, events }));
await wait(200);
await browser.close();
await server.stop();
const bad = failed || page.errors.length || noticed.length;
console.log(bad ? 'FAILED' : 'ALL PASSED');
process.exit(bad ? 1 : 0);
