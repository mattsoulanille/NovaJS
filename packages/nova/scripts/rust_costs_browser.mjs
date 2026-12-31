/**
 * What the engines cost a player: the real client in headless Chrome with
 * made-up data, one session after another, each with a server and a browser of
 * its own.
 *
 *   [PORT=17700] [ENGINES=ts,rust,both] [ROOMS=ordinary,50,110] [SLOW=1]
 *       [SECONDS=8] node scripts/rust_costs_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * ROOMS: a system with its own traffic, or that many armed ships besides. SLOW:
 * how many times slower all threads of the page are made (lib/slow_renderer.mjs;
 * its drawing, which is done without a graphics card here, is not). A line each:
 *
 *   load     from the address to the ship in space: the server's first visitor,
 *            another new one, and that one again
 *   frames   ms between two of the page's, median, 95% and most
 *   ticks    played a second, of 60
 *   step     ms of the worker's time for one tick, and the longest call
 *
 * With SECONDS=60 or more, `both` has another line: the comparison begins a new
 * part of its history each half minute, and what the page showed at that time.
 *
 * DATA=<the folder of Nova Files and Plug-ins> measures that game (ROOMS=ordinary
 * only, and its output belongs outside the repository).
 *
 * It says how busy the computer was: compare only what was measured together.
 */
import os from 'node:os';
import { drivenServer, drivenSession, drivenWorker } from './lib/driven.mjs';
import { inSpace, launch, wait, workFolder } from './lib/rust_switch.mjs';
import { slowRenderers } from './lib/slow_renderer.mjs';

const { PORT = '17700', ENGINES = 'ts,rust,both', ROOMS = 'ordinary,50,110', SLOW = '1', SECONDS = '8', DATA } = process.env;
/** (An armed one without fighters, which would be more ships.) */
const SHIP = 'nova:129';
const work = workFolder('nova-costs-');
const worker = await drivenWorker({ grid: 0 });
/** ms of the page's frames that are looked at together (aroundParts). */
const WINDOW = 200;
const round = (ms, digits = 0) => Number(ms.toFixed(digits));

async function measure(engine, room, slow) {
    const server = await drivenServer(work, Number(PORT), 59011, { data: DATA });
    const browser = await launch({ dir: `${work.dir}/${engine}${room}${slow}` });
    const load = [];
    let s, quick;
    async function visit() {
        const from = performance.now();
        await s.page.goto(`${s.url}&enter${DATA ? '' : '&system=nova:128&ship=nova:130'}`, { waitUntil: 'domcontentloaded' });
        await inSpace(s.page);
        load.push(round(performance.now() - from));
    }
    for (let i = 0; i < 2; i++) {
        await quick?.();
        await s?.page.browserContext().close();
        s = await drivenSession(browser, server, { engine: engine === 'ts' ? '' : engine, worker });
        // (Its process is there from the first page of this server on.)
        await s.page.goto(`${server.url}/rust/engine.json`);
        quick = await slowRenderers(browser, slow);
        await visit();
    }
    await visit();
    const { page } = s;
    if (room !== 'ordinary') {
        await page.evaluate(ships => window.spawn(ships), Array(Number(room)).fill(SHIP));
    }
    await wait(4000);
    const now = () => page.evaluate(async () => ({ cost: await window.cost(), at: performance.now(),
        shown: window.frames_.splice(0) }));
    await now();
    const load1 = os.loadavg()[0];
    await page.keyboard.down('ArrowUp');
    await page.keyboard.down('Space');
    const from = performance.now();
    await wait(Number(SECONDS) * 1000);
    const { cost, shown } = await now();
    const frames = shown.map(([at]) => at);
    const parts = (await s.told()).filter(m => m.part !== undefined && m.at > frames[0] && m.at < frames.at(-1) - WINDOW);
    const seconds = (performance.now() - from) / 1000;
    const ships = (await s.ships()).length;
    const label = await page.evaluate(() => document.getElementById('nova-engine-label')?.textContent);
    await quick();
    await browser.close();
    await server.stop();
    const gaps = frames.slice(1).map((at, i) => at - frames[i]).sort((a, b) => a - b);
    const of = share => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))];
    console.log(`${engine.padEnd(5)}${room.padEnd(9)} ${slow}x slower  ships ${ships}  load ${load.join(', ')} ms  frames ${
        of(0.5)}, ${of(0.95)}, ${of(1)} ms  ticks ${round(cost.ticks / seconds, 1)}/s  step ${round(cost.ms / cost.ticks, 2)} ms, longest call ${
        round(cost.most)} ms  (${label ?? 'standard'}; the computer's load ${round(load1)} of ${os.cpus().length})`);
    if (parts.length > 0) { console.log(aroundParts(shown, parts)); }
}

/** What the page showed around each new part of the comparison's history, and in
 * all the other windows of that length: the longest time without a frame, and
 * without a later tick on the screen. */
function aroundParts(shown, parts) {
    const from = shown[0][0], windows = new Map();
    for (let i = 1, moved = from, tick = shown[0][1]; i < shown.length; i++) {
        const [at, now] = shown[i];
        const n = Math.floor((at - from) / WINDOW), most = windows.get(n) ?? [0, 0];
        most[0] = Math.max(most[0], at - shown[i - 1][0]);
        most[1] = Math.max(most[1], at - moved);
        if (now > tick) { [moved, tick] = [at, now]; }
        windows.set(n, most);
    }
    // (It is told when it is done, so it may have begun in the window before.)
    const theirs = new Set(parts.flatMap(({ at, ms }) => [at - ms, at, at + 50].map(at => Math.floor((at - from) / WINDOW))));
    const others = [...windows].filter(([n]) => !theirs.has(n)).map(([, most]) => most);
    const line = (name, i) => {
        const usual = others.map(most => most[i]).sort((a, b) => a - b);
        const at = share => round(usual[Math.min(usual.length - 1, Math.floor(usual.length * share))]);
        return `${name} ${parts.map(({ at, ms }) => round(Math.max(...[at - ms, at, at + 50].map(at =>
            windows.get(Math.floor((at - from) / WINDOW))?.[i] ?? 0)))).join(', ')} (elsewhere ${at(0.5)}, ${at(0.95)}, ${at(1)})`;
    };
    return `     ${parts.length} new parts of the history, ${parts.map(({ ms }) => round(ms, 1)).join(', ')} ms; most ms in the ${WINDOW} around: ${
        line('without a frame', 0)}, ${line('without a later tick', 1)}`;
}

for (const slow of SLOW.split(',')) {
    for (const room of ROOMS.split(',')) {
        for (const engine of ENGINES.split(',')) { await measure(engine, room, Number(slow)); }
    }
}
process.exit(0);
