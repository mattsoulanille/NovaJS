/**
 * A player on the Rust engine whom the room finds to have something else, in
 * headless Chrome with made-up data, in a room that the server keeps a state of:
 *
 *   FAULTY=<file> [PORT=18300] [OUT=<dir>] node scripts/rust_convicted_browser.mjs [lasting] [once] [standard]
 *   (from packages/nova, after `npm run build` and `npm run build:rust`; the file is
 *   rust_faulty_engine.mjs's)
 *
 *   lasting   an engine that plays wrong from tick 1200 on: it is rebuilt once, and
 *             left at the second time, with the same ship, money and escort
 *   once      a sound engine with one wrong state: it is rebuilt, and stays
 *   standard  the same wrong state, for a page on TypeScript
 *
 * The other player is on TypeScript, and may notice nothing. The server writes of
 * each conviction, as ever.
 */
import fs from 'node:fs';
import path from 'node:path';
import { drivenServer, drivenSession, drivenWorker, incidents } from './lib/driven.mjs';
import { checks, engineAnswers, inSpace, launch, noteWords, records, wait, words, workFolder } from './lib/rust_switch.mjs';

const { PORT = '18300', OUT, FAULTY } = process.env;
const work = workFolder('nova-convicted-');
const { check, failures } = checks();
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
const AGAIN = 'The Rust engine can\'t play this: the Rust engine twice came to something else than the rest of the room. '
    + 'You are now on the standard engine. Nothing was lost.';

async function play(what, port) {
    const server = await drivenServer(work, port, 59011);
    const browser = await launch({ dir: path.join(work.dir, what) });
    const players = [];
    for (const [i, engine] of ['', what === 'standard' ? '' : 'rust'].entries()) {
        const s = await drivenSession(browser, server, { engine, player: i, worker: await drivenWorker({ grid: 0 }),
            answers: i === 1 && what === 'lasting' ? engineAnswers(FAULTY) : {} });
        await noteWords(s.page);
        await s.page.goto(`${s.url}&enter&system=nova:128`, { waitUntil: 'domcontentloaded' });
        await inSpace(s.page);
        await s.draws(15);
        players.push(s);
    }
    const [other, mine] = players, { page } = mine;
    // (An escort, as rust_driven_browser.mjs hires one.)
    await hire(mine);
    const status = s => s.page.evaluate(() => window.novaSim.status());
    const has = async s => {
        await s.page.evaluate(() => window.novaSaveNow());
        const { ship, credits, cargo, outfits, missions, escorts } = JSON.parse((await records(s.page))['novajs:save']).data;
        return JSON.stringify({ uuid: (await s.ships()).find(x => x.mine)?.uuid, ship, credits, cargo, outfits, missions, escorts: escorts?.length });
    };
    const before = await Promise.all(players.map(has));
    check(JSON.parse(before[1]).escorts === 1, `${what}: with an escort`);
    if (what !== 'lasting') { await page.evaluate(() => window.astray([{ action: 'turnLeft', state: 'start' }])); }
    const left = async () => (await words(page)).notice === AGAIN, began = Date.now();
    let told = 0;
    while (Date.now() - began < 75_000 && !(what === 'lasting' && await left())) {
        // (It turns left now and then: that is where the engine is wrong.)
        if (what === 'lasting') {
            await page.keyboard.down('ArrowLeft');
            await wait(600);
            await page.keyboard.up('ArrowLeft');
        }
        await wait(400);
        const { rollbackEvents, desyncCount } = await status(mine);
        // Over once it was rebuilt, and has not been again for three times as long as it takes.
        if (what !== 'lasting' && rollbackEvents.resync === 1) { told ||= Date.now(); }
        if (told && Date.now() - told > 40_000) { break; }
        if (desyncCount > 12) { break; }
    }
    const after = await status(mine), { resync = 0, coreRefused = 0 } = after.rollbackEvents;
    const { label, notice } = await words(page);
    const took = ((Date.now() - began) / 1000).toFixed(0);
    if (what === 'lasting') {
        check(notice === AGAIN && label === 'Standard engine (why?)', `lasting: it is left after ${took} s, and told: ${label}: ${notice}`);
        check(resync === 2 && coreRefused === 1, `lasting: rebuilt once, and left by the second resync (${resync}, ${coreRefused})`);
        const downloads = path.join(work.dir, 'downloads');
        await (await page.createCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, browserContextId: page.browserContext().id });
        await page.click('#nova-engine-report');
        const saved = () => fs.existsSync(downloads) ? fs.readdirSync(downloads).filter(name => name.endsWith('.json')) : [];
        for (let i = 0; i < 100 && !saved().length; i++) { await wait(100); }
        const [file] = saved(), report = JSON.parse(fs.readFileSync(path.join(downloads, file), 'utf8'));
        check(/^rust_convicted_/.test(file) && report.convictions.length === 2 && report.convictions.every(({ systemId, tick }) => systemId === 'nova:128' && tick > 1200),
            `lasting: the report says where and when: ${file}, ${report.convictions.map(({ systemId, tick }) => `${systemId} at ${tick}`)}`);
    } else {
        check(resync === 1 && coreRefused === 0 && told, `${what}: rebuilt once in ${took} s (${resync})`);
        check(notice === undefined && label === (what === 'once' ? 'Rust engine' : undefined), `${what}: stays as it was: ${label}, ${notice}`);
    }
    // Long enough for two more, if they were to come.
    const { desyncCount: was } = after;
    await wait(what === 'lasting' ? 25_000 : 0);
    const end = await status(mine);
    check(what !== 'lasting' || end.desyncCount === was && end.rollbackEvents.resync === 2, `${what}: and then there is peace (${was}, ${end.desyncCount})`);
    const now = await Promise.all(players.map(has));
    check(now[1] === before[1], `${what}: the same ship, money, cargo and escort${now[1] === before[1] ? '' : `: ${before[1]} ${now[1]}`}`);
    check(now[0] === before[0] && !(await status(other)).rollbackEvents.resync && !(await words(other.page)).label, `${what}: the other one was left alone`);
    const sums = await Promise.all(players.map(async s => new Map((await s.told()).filter(m => m.checkpoint !== undefined).map(m => [m.checkpoint, m.hash]))));
    const both = [...sums[0].keys()].filter(tick => sums[1].has(tick)).sort((a, b) => a - b).slice(-8);
    check(both.length === 8 && both.every(tick => sums[0].get(tick) === sums[1].get(tick)), `${what}: both are in the same world at the end (ticks ${both[0]} to ${both.at(-1)})`);
    for (const s of players) { check(s.page.errors.length === 0, `${what}: no errors: ${s.page.errors.join('; ').slice(0, 300)}`); }
    console.log(`${what}: the server wrote ${incidents(server).length} lines and folders of it`);
    await browser.close();
    await server.stop();
}

/** (In the bar of the nearest stellar that has one.) */
async function hire(s) {
    const { page } = s;
    const state = kind => page.waitForFunction(kind => window.novaClientState().kind === kind, { timeout: 60000, polling: 50 }, kind);
    await page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:128'));
    await state('landed');
    await wait(1000);
    // (The first click on it is lost to the bar.)
    for (const button of ['Button:Bar', 'Button:Hire Escort', 'Button:Hire Escort', 'Corsair', 'Button:Hire Escort']) {
        await s.click(button);
        await wait(700);
    }
    await s.press('Escape');
    await wait(700);
    await s.click('Button:Leave');
    await state('inSpace');
    await wait(3000);
}

const names = process.argv.slice(2);
await Promise.all((names.length ? names : ['lasting', 'once', 'standard']).map((what, i) =>
    play(what, Number(PORT) + 3 * i).catch(e => check(false, `${what}: ${e.stack ?? e}`))));
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
