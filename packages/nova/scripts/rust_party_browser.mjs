/**
 * Three and more players in one room, each on an engine of its own, in headless
 * Chrome with made-up data (docs/rust_engine.md). Every checkpoint of the room
 * has to be the same for all who were there, and nobody may have to take the
 * room anew who does not in the same room with the standard engine alone.
 *
 *   [PORT=17640] [OUT=<dir>] [SEED=67041] [ROOMS='ts,ts,ts;ts,rust,both']
 *       node scripts/rust_party_browser.mjs
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * A room's engines are in the order of its players: the first has a bad line,
 * the second leaves on the way, the last comes late, and those between, if any,
 * have nothing to it. rust!trap or both!no gives up in the middle, and only
 * that player may notice. The first room is the one that the others are held
 * against, one after another.
 *
 * CUTS='11,15': the first's line goes in those rounds, and it comes back under
 * another name. In round 11 whoever is to gives up: `CUTS=11` with a first that does
 * has the line go in the middle of it.
 *
 * Nothing is held on a grid here: the inputs come when they come, late ones too,
 * which is what the rooms are for. So two rooms are not the same session.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, launch, wait, workFolder } from './lib/rust_switch.mjs';
import { delayProxy } from './lib/delay_proxy.mjs';
import { drivenServer, incidents } from './lib/driven.mjs';
import { checkPlayers, checkRooms, keysOf, look, playerOf, playRooms } from './lib/party.mjs';

const PORT = Number(process.env.PORT ?? 17640);
const SEED = Number(process.env.SEED ?? 67041);
const OUT = process.env.OUT;
const ROOMS = (process.env.ROOMS ?? 'ts,ts,ts;ts,rust,both;both,ts,rust;rust,both,ts;ts,ts,ts,ts;rust,both,ts,rust').split(';')
    .map(room => room.split(','));
const CUTS = (process.env.CUTS ?? '').split(',').filter(Boolean).map(Number);
const ROUNDS = 22, LATE = 2, BREAKS = 11, LEAVES = 18;
const work = workFolder('nova-party-');
const { check, failures } = checks();
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }

const browser = await launch(work);

async function party(names, port) {
    const room = names.join(' ');
    const server = await drivenServer(work, port, SEED);
    const proxy = await delayProxy({ target: port, rttMs: 300, jitterMs: 60, spikes: [{ toMs: 700, everyS: 8 }], seed: SEED });
    const late = names.length - 1;
    const players = await Promise.all(names.map((name, i) => playerOf(browser, server, room, name, i, {
        port: i === 0 ? proxy.port : undefined,
        // (The second has a bay, and sends its fighters out.)
        query: `&system=nova:128${i === 1 ? '&ship=nova:130' : ''}`,
    })));
    const here = new Set();
    const comes = async player => {
        await player.enter();
        await player.draws(15);
        here.add(player);
    };
    await Promise.all(players.slice(0, late).map(comes));
    await players[1].press('KeyW');
    const second = await players[1].page.evaluate(() => window.communicator.uuid);
    let coming, fighters = 0;
    for (const [round, keys] of keysOf(SEED, ROUNDS, names.length).entries()) {
        if (round === LATE) { coming = comes(players[late]); }
        if (round === BREAKS) {
            await coming;
            await Promise.all(players.filter(p => p.how).map(p => p.page.evaluate(() => window.refuseNow())));
        }
        if (CUTS.includes(round)) { proxy.drop(); }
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
    if (CUTS.length) {
        const changes = players[0].status.rollbackEvents.identityChanged ?? 0;
        check(changes === CUTS.length, `${room}: the first came back under another name ${changes} times, of ${CUTS.length}`);
    }
    checkRooms(check, players, 5);
    checkPlayers(check, players);
    check(players[0].status.rollbackEvents.rollback > 5, `${room}: late inputs took the first back ${players[0].status.rollbackEvents.rollback} times`);
    check(found.length === 0, `${room}: no incident on the server ${found.slice(0, 3)}`);
    if (OUT) {
        fs.writeFileSync(path.join(OUT, `party_${names.join('-')}.json`), JSON.stringify({ found, log: server.log(),
            players: players.map(({ name, status, said, heard, complaints }) => ({ name, status, said, complaints, heard })) }, null, 1));
    }
    return players;
}

await playRooms(check, ROOMS, (names, i) => party(names, PORT + i));
await browser.close();
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
