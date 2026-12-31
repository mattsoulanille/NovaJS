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
        frames: window.frames_.splice(0).map(([at]) => at) }));
    await now();
    const load1 = os.loadavg()[0];
    await page.keyboard.down('ArrowUp');
    await page.keyboard.down('Space');
    const from = performance.now();
    await wait(Number(SECONDS) * 1000);
    const { cost, frames } = await now();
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
}

for (const slow of SLOW.split(',')) {
    for (const room of ROOMS.split(',')) {
        for (const engine of ENGINES.split(',')) { await measure(engine, room, Number(slow)); }
    }
}
process.exit(0);
