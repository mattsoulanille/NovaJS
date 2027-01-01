/**
 * Several players who jump together, each on an engine of its own, in headless
 * Chrome with made-up data (docs/rust_engine.md): to one system, with fleets,
 * where somebody is already. Every checkpoint of each system has to be the same
 * for all who were there, and nobody may have to take a room anew who does not
 * with the standard engine alone.
 *
 *   [PORT=17660] [OUT=<dir>] [SEED=67061] [ROOMS='ts,ts,ts;ts,rust,both']
 *       node scripts/rust_jumps_browser.mjs jump|gate
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * A room's engines are in the order of its players: the first is there already,
 * the second has a bad line, and the last leaves some ticks after the others,
 * who leave on the same one. rust!trap breaks down a tick after its ship has
 * come, and rust!trap@load_room as it takes the room in. The first room of each
 * size is the one that the others are held against.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, launch, wait, workFolder } from './lib/rust_switch.mjs';
import { delayProxy } from './lib/delay_proxy.mjs';
import { drivenServer, incidents } from './lib/driven.mjs';
import { makeCalmData } from './lib/more_data.mjs';
import { checkPlayers, checkRooms, keysOf, look, playerOf, playRooms } from './lib/party.mjs';

const HOW = process.argv[2] ?? 'jump';
const PORT = Number(process.env.PORT ?? 17660);
const SEED = Number(process.env.SEED ?? 67061);
const OUT = process.env.OUT;
const ROOMS = (process.env.ROOMS ?? 'ts,ts,ts;ts,rust,both;both,ts,rust;ts,ts,ts,ts;rust,both,ts,rust;ts,rust,rust!trap,both').split(';')
    .map(room => room.split(','));
const [FROM, TO] = HOW === 'gate' ? ['nova:129', 'nova:131'] : ['nova:128', 'nova:129'];
const GATE = 'nova:130';
const LATER = 7, ROUNDS = 10;
const work = workFolder('nova-jumps-');
const { check, failures } = checks();
if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
const data = await makeCalmData(path.join(work.dir, 'calm'));
const browser = await launch(work);

/** Out of the middle of the system, where no ship can jump, and to rest there. */
async function out(player) {
    const { keyboard } = player.page;
    await keyboard.down('ArrowUp');
    await player.page.waitForFunction(async () => {
        const at = await window.where();
        return at && Math.hypot(at.x, at.y) > 1500;
    }, { timeout: 40000, polling: 200 });
    await keyboard.up('ArrowUp');
    await keyboard.down('ArrowDown');
    await wait(6000);
    await keyboard.up('ArrowDown');
    // (A ship leaves later the further it has to turn.)
    const off = () => player.page.evaluate(async (from, to) => {
        const { System } = window.simulationGameData.data;
        const [a, b] = (await Promise.all([from, to].map(id => System.get(id)))).map(({ position }) => position);
        const by = Math.atan2(b[0] - a[0], a[1] - b[1]) - ((await window.where())?.heading ?? 0);
        return Math.atan2(Math.sin(by), Math.cos(by));
    }, FROM, TO);
    for (let i = 0, by; i < 40 && Math.abs(by = await off()) > 0.1; i++) {
        const key = by > 0 ? 'ArrowRight' : 'ArrowLeft';
        await keyboard.down(key);
        await wait(Math.min(400, Math.abs(by) * 200));
        await keyboard.up(key);
        await wait(250);
    }
    await keyboard.press('KeyM');
    await player.page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 10000 });
    await wait(300);
    await player.page.evaluate(id => window.novaStarmap.systemGraph.onClickSystem(id, false), TO);
    await wait(300);
    await keyboard.press('Escape');
}

/** All of them press it in the same moment, and it is done on one tick, or LATER for the last. */
async function jump(travellers) {
    const on = Math.max(...await Promise.all(travellers.map(player => player.tick()))) + 120;
    await Promise.all(travellers.map(async (player, i) => {
        const last = i === travellers.length - 1;
        await player.page.evaluate(tick => window.release(tick), on + (last ? LATER : 0));
        await player.page.keyboard.down('KeyJ');
    }));
    await arrived(travellers);
    await Promise.all(travellers.map(player => player.page.keyboard.up('KeyJ')));
}

/** Lands on the gate, and all of them go through once all have. */
async function gate(travellers) {
    await Promise.all(travellers.map(player => player.page.evaluate(id => window.novaAutopilot.navigateTo(`planet ${id}`), GATE)));
    await Promise.all(travellers.map(player => told(player, 'removeEntity', FROM)));
    // (Before the gate's map is up, the key goes nowhere, and who then says Done is back where it was.)
    await Promise.all(travellers.map(async player => {
        await player.page.waitForFunction(() => window.novaGateMap?.container.visible, { timeout: 30000 });
        await player.page.keyboard.press('Tab');
    }));
    await wait(500);
    await Promise.all(travellers.map(player => player.click('Button:Done')));
    await arrived(travellers);
}

const told = (player, kind, system) => player.page.waitForFunction((kind, system) => window.told.some(m => m.system === system
    && m.record?.inputs.some(input => input.kind === kind)), { timeout: 90000, polling: 50 }, kind, system);
const arrived = travellers => Promise.all(travellers.map(player => told(player, 'addEntity', TO)));
/** The ticks on which its own ship left the one system, or landed on its gate, and came into the other. */
const ticks = ({ heard }) => [heard.find(m => m.system === FROM && (m.event === 'FinishJumpEvent' && m.own
    || m.record?.inputs.some(input => input.kind === 'removeEntity'))),
    heard.find(m => m.system === TO && m.record?.inputs.some(input => input.kind === 'addEntity'))].map(m => m?.tick ?? m?.record.tick);

async function together(names, port) {
    const room = names.join(' ');
    const server = await drivenServer(work, port, SEED, { data });
    const proxy = await delayProxy({ target: port, rttMs: 300, jitterMs: 60, seed: SEED });
    const players = await Promise.all(names.map((name, i) => playerOf(browser, server, room, name, i, {
        port: i === 1 ? proxy.port : undefined,
        query: `&system=${i === 0 ? TO : FROM}&ship=nova:130`,
        refuse: call => call ? { call, system: TO } : { on: 'addEntity', system: TO, after: 1 },
    })));
    await Promise.all(players.map(async player => {
        await player.enter();
        await player.draws(15);
    }));
    const [first, ...travellers] = players;
    for (const [i, player] of travellers.entries()) {
        await player.page.evaluate(ships => window.novaSpawnEscorts(ships), i % 2 ? ['nova:129'] : ['nova:128', 'nova:128']);
    }
    await wait(1500);
    if (HOW === 'jump') { await Promise.all(travellers.map(out)); }
    const fleet = async (seer, player) => {
        const peer = await player.page.evaluate(() => window.communicator.uuid);
        return (await seer.ships()).filter(ship => ship.owner === peer).length;
    };
    const had = await Promise.all(travellers.map(player => fleet(player, player)));
    try {
        await (HOW === 'gate' ? gate : jump)(travellers);
    } catch (e) {
        for (const [i, player] of players.entries()) {
            if (!OUT) { break; }
            await player.page.screenshot({ path: path.join(OUT, `${HOW}_${names.join('-')}_${i + 1}_failed.png`) });
            fs.writeFileSync(path.join(OUT, `${HOW}_${names.join('-')}_${i + 1}_failed.json`), JSON.stringify(await look(player).then(({ status, said, heard, complaints }) => ({ status, said, heard, complaints }))));
        }
        throw e;
    }
    await wait(2500);
    const has = await Promise.all(travellers.map(player => fleet(first, player)));
    check(has.every((n, i) => n > 1 && n === had[i]), `${room}: all there with their fleets, as the first sees it: ${has} ships, ${had} before`);
    for (const keys of keysOf(SEED, ROUNDS, players.length)) {
        await Promise.all(players.map(async (player, i) => {
            await wait(i * 70);
            for (const key of keys[i]) { await player.page.keyboard.down(key); }
            await wait(900);
            for (const key of keys[i]) { await player.page.keyboard.up(key); }
        }));
        await wait(250);
    }
    await wait(3000);
    for (const [i, player] of players.entries()) {
        await look(player);
        if (OUT) { await player.page.screenshot({ path: path.join(OUT, `${HOW}_${names.join('-')}_${i + 1}.png`) }); }
    }
    await Promise.all(players.map(player => player.page.browserContext().close()));
    const found = incidents(server);
    await server.stop();
    proxy.close();
    const went = travellers.map(ticks);
    console.log(`${room}: left on ${went.map(([left]) => left)}, came on ${went.map(([, came]) => came)}`);
    if (HOW === 'jump') {
        const [left, ...more] = went.map(([tick]) => tick), later = more.pop();
        check(left > 0 && more.every(tick => tick === left) && later > left && later < left + 60, `${room}: they left on one tick, and the last ${later - left} after it`);
    }
    checkRooms(check, players, 5, (one, two, system) => system === TO || one !== first);
    checkPlayers(check, players);
    check(found.length === 0, `${room}: no incident on the server ${found.slice(0, 3)}`);
    if (OUT) {
        fs.writeFileSync(path.join(OUT, `${HOW}_${names.join('-')}.json`), JSON.stringify({ found, log: server.log(),
            players: players.map(({ name, status, said, heard, complaints }) => ({ name, status, said, complaints, heard })) }, null, 1));
    }
    return players;
}

await playRooms(check, ROOMS, (names, i) => together(names, PORT + i));
await browser.close();
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
