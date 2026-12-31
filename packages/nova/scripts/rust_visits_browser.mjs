/**
 * Where the Rust engine says no, in a game that the script knows nothing of: the
 * real client visits VISITS of its systems, drawn by SEED, each time in another
 * of its ships, with all weapons firing, and counts by reason how often the
 * standard engine had to take over.
 *
 *   [DATA=<the folder of Nova Files and Plug-ins>] [PORT=17900] [ENGINE=rust]
 *       [VISITS=24] [SECONDS=12] [PAGES=3] [SEED=1] node scripts/rust_visits_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * The seconds are at twice the speed. With DATA the output tells of that data:
 * it belongs outside the repository.
 */
import { drivenServer, drivenSession, drivenWorker, incidents } from './lib/driven.mjs';
import { inSpace, launch, wait, words, workFolder } from './lib/rust_switch.mjs';

const { DATA, PORT = '17900', ENGINE = 'rust', VISITS = '24', SECONDS = '12', PAGES = '3', SEED = '1' } = process.env;
const work = workFolder('nova-visits-');
const server = await drivenServer(work, Number(PORT), 59000 + Number(SEED), { data: DATA });
const browser = await launch(work);
const worker = await drivenWorker({ grid: 0 });
const ids = await (await fetch(`${server.url}/gameData/ids.json`)).json();

let drawn = Number(SEED);
const draw = list => {
    drawn = (Math.imul(drawn, 1664525) + 1013904223) >>> 0;
    return list[Math.floor(drawn / 2 ** 32 * list.length)];
};
const visits = Array.from({ length: Number(VISITS) }, () => ({ system: draw(ids.System), ship: draw(ids.Ship) }));
const reasons = new Map(), troubles = [];
let ticks = 0, there = 0;

async function visitor() {
    const s = await drivenSession(browser, server, { engine: ENGINE, worker });
    const { page } = s;
    for (let visit; (visit = visits.shift());) {
        const at = `${visit.system} in ${visit.ship}`;
        try {
            await page.goto(`${s.url}&enter&twice&system=${visit.system}&ship=${visit.ship}`, { waitUntil: 'domcontentloaded' });
            await inSpace(page);
            there++;
            const keys = ['KeyA', 'ArrowUp', 'Space', 'ControlLeft'];
            await s.press('KeyR');
            for (const key of keys) { await page.keyboard.down(key); }
            for (let i = 0; i < Number(SECONDS); i++) {
                await wait(1000);
                await s.press(i % 4 === 3 ? 'KeyR' : 'KeyW');
            }
            for (const key of keys) { await page.keyboard.up(key); }
            ticks += Math.max(0, await s.tick());
        } catch (e) { troubles.push(`${at}: ${String(e).slice(0, 200)}`); }
        const { label, notice } = await words(page);
        const why = notice ?? (/^Rust/.test(label ?? '') ? undefined : `no notice, but: ${label}`);
        if (why) { reasons.set(why, [...reasons.get(why) ?? [], at]); }
        troubles.push(...page.errors.splice(0).map(error => `${at}: ${error}`));
    }
    await page.browserContext().close();
}
await Promise.all(Array.from({ length: Number(PAGES) }, visitor));
console.log(`${there} visits, ${ticks} ticks, ${[...reasons.values()].flat().length} refused`);
for (const [why, where] of reasons) { console.log(`${where.length} x ${why}\n    ${where.join('; ')}`); }
troubles.push(...incidents(server));
if (troubles.length) { console.log(`TROUBLES ${troubles.length}\n${troubles.join('\n')}`); }
await browser.close();
await server.stop();
process.exit(reasons.size || troubles.length ? 1 : 0);
