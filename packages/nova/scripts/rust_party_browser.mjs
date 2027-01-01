/**
 * Three and four players in one room, each on an engine of its own, in headless
 * Chrome with made-up data (docs/rust_engine.md). Every checkpoint of the room
 * has to be the same for all who were there, and nobody may have to take the
 * room anew who does not in the same room with the standard engine alone.
 *
 *   [PORT=17640] [OUT=<dir>] [SEED=67041] [ROOMS='ts,ts,ts;ts,rust,both']
 *       node scripts/rust_party_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * A room's engines are in the order of its players: the first has a bad line,
 * the second leaves on the way, the last comes late, and a fourth, the third
 * then, has nothing to it. rust!trap or both!no gives up in the middle, and only
 * that player may notice. The first room is the one that the others are held
 * against, one after another.
 *
 * Nothing is held on a grid here: the inputs come when they come, late ones too,
 * which is what the rooms are for. So two rooms are not the same session.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, launch, wait, words, workFolder } from './lib/rust_switch.mjs';
import { delayProxy } from './lib/delay_proxy.mjs';
import { drivenServer, drivenSession, drivenWorker, incidents, sameRoom } from './lib/driven.mjs';

const PORT = Number(process.env.PORT ?? 17640);
const SEED = Number(process.env.SEED ?? 67041);
const OUT = process.env.OUT;
const ROOMS = (process.env.ROOMS ?? 'ts,ts,ts;ts,rust,both;both,ts,rust;rust,both,ts;ts,ts,ts,ts;rust,both,ts,rust').split(';')
    .map(room => room.split(','));
const LABELS = { ts: undefined, rust: 'Rust engine', both: 'Rust engine, compared with the standard one' };
const ROUNDS = 22, LATE = 2, BREAKS = 11, LEAVES = 18;
const work = workFolder('nova-party-');
const { check, failures } = checks();
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }

/** Which keys each player holds in each round: the same in every room. */
function keysOf(seed) {
    let state = seed >>> 0;
    const random = n => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.floor(state / 2 ** 32 * n);
    };
    const keys = [['ArrowLeft'], ['ArrowRight'], ['ArrowUp'], ['ArrowUp', 'ArrowLeft'], ['KeyR', 'KeyA', 'Space'],
        ['KeyR', 'KeyA', 'ArrowUp', 'Space'], ['ArrowDown'], ['Space'], ['ControlLeft', 'Space']];
    return Array.from({ length: ROUNDS }, () => Array.from({ length: 4 }, () => keys[random(keys.length)]));
}

const browser = await launch(work);

async function party(names, port) {
    const room = names.join(' ');
    const server = await drivenServer(work, port, SEED);
    const proxy = await delayProxy({ target: port, rttMs: 300, jitterMs: 60, spikes: [{ toMs: 700, everyS: 8 }], seed: SEED });
    const plans = names.map(name => /^([a-z]+)(?:!(no|trap))?$/.exec(name));
    const late = names.length - 1;
    const players = await Promise.all(plans.map(async ([, engine, how], i) => Object.assign(await drivenSession(browser, server, {
        engine: engine === 'ts' ? '' : engine, player: i, port: i === 0 ? proxy.port : undefined,
        // (The second has a bay, and sends its fighters out.)
        query: `&system=nova:128${i === 1 ? '&ship=nova:130' : ''}`,
        worker: await drivenWorker({ grid: 0, refuse: how && { how } }),
    }), { name: `${room}: ${i + 1} (${names[i]})`, label: LABELS[engine], how })));
    const here = new Set();
    const comes = async player => { await player.enter(); here.add(player); };
    const look = async player => {
        const { status, peer } = await player.page.evaluate(async () => ({ status: await window.novaSim.status(), peer: window.communicator.uuid }));
        return Object.assign(player, { status, peer, heard: await player.told(), said: await words(player.page) });
    };
    await Promise.all(players.slice(0, late).map(comes));
    await players[1].press('KeyW');
    const second = await players[1].page.evaluate(() => window.communicator.uuid);
    let coming, fighters = 0;
    for (const [round, keys] of keysOf(SEED).entries()) {
        if (round === LATE) { coming = comes(players[late]); }
        if (round === BREAKS) {
            await coming;
            await Promise.all(players.filter(p => p.how).map(p => p.page.evaluate(() => window.refuseNow())));
        }
        if (round === LEAVES) {
            await look(players[1]);
            here.delete(players[1]);
            await players[1].page.browserContext().close();
        }
        await Promise.all(players.map(async (player, i) => {
            if (!here.has(player)) { return; }
            const { keyboard } = player.page;
            // (Each a little after the one before it.)
            await wait(i * 70);
            for (const key of i === 1 && round % 5 === 0 ? ['ControlLeft'] : keys[i]) { await keyboard.down(key); }
            await wait(900);
            for (const key of ['ControlLeft', ...keys[i]]) { await keyboard.up(key); }
        }));
        await wait(250);
        fighters = Math.max(fighters, (await players[0].ships()).filter(ship => !ship.mine && ship.owner === second).length - 1);
    }
    check(fighters > 0, `${room}: ${fighters} fighters of the second's out, in the sight of the first`);
    // (What is a second old is settled, and its checkpoint told.)
    await wait(3000);
    for (const [i, player] of players.entries()) {
        if (i !== 1) { await look(player); }
        if (i !== 1 && OUT) { await player.page.screenshot({ path: path.join(OUT, `party_${names.join('-')}_${i + 1}.png`) }); }
    }
    const owners = new Set((await players[0].ships()).map(ship => ship.owner));
    check(players.every((p, i) => owners.has(p.peer) === (i !== 1)), `${room}: the first sees all but the one who left`);
    await Promise.all([...here].map(player => player.page.browserContext().close()));
    const found = incidents(server);
    await server.stop();
    proxy.close();
    for (const [i, one] of players.entries()) {
        for (const two of players.slice(i + 1)) {
            const [ok, what] = sameRoom(one.heard, two.heard, 5);
            check(ok, `${one.name} and ${two.name.slice(room.length + 2)}: ${what}`);
        }
    }
    for (const player of players) {
        const { status, said, name, how } = player;
        player.resyncs = player.heard.filter(m => m.resync !== undefined).length;
        player.left = player === players[1];
        check(how ? /^Standard engine/.test(said.label) : said.label === player.label && said.notice === undefined,
            `${name}: ${how ? 'gave up, and the standard engine plays' : 'still on that engine'}${said.notice && !how ? `: ${said.notice}` : ''}`);
        check(player.page.errors.length === 0 && status.desyncCount === 0 && !status.resyncFailed,
            `${name}: no errors, no desync ${player.page.errors.join('; ')}`);
        console.log(name, `${player.resyncs} resyncs, to ${status.rollbackDepth?.max} ticks back,`, JSON.stringify(status.rollbackEvents));
    }
    check(players[0].status.rollbackEvents.rollback > 5, `${room}: late inputs took the first back ${players[0].status.rollbackEvents.rollback} times`);
    check(found.length === 0, `${room}: no incident on the server ${found.slice(0, 3)}`);
    if (OUT) {
        fs.writeFileSync(path.join(OUT, `party_${names.join('-')}.json`), JSON.stringify({ found, log: server.log(),
            players: players.map(({ name, status, said, heard, complaints }) => ({ name, status, said, complaints, heard })) }, null, 1));
    }
    return players;
}

const alone = new Map();
for (const [i, names] of ROOMS.entries()) {
    let players;
    try {
        players = await party(names, PORT + i);
    } catch (e) {
        check(false, `${names.join(' ')}: played to its end: ${String(e.stack ?? e).slice(0, 600)}`);
        continue;
    }
    if (names.every(name => name === 'ts')) { alone.set(names.length, players); continue; }
    const base = alone.get(names.length);
    for (const [n, player] of players.entries()) {
        // (Who gives up takes the room once more for it.)
        const most = (base?.[n].resyncs ?? 0) + (player.how ? 1 : 0);
        check(player.resyncs <= most, `${player.name}: ${player.resyncs} times the room anew, ${most} expected`);
    }
}
await browser.close();
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
