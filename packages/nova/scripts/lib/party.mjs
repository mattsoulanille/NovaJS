/**
 * Several players in one room, each on a page and on an engine of its own, and
 * what has to hold for them (scripts/rust_party_browser.mjs, rust_jumps_browser.mjs).
 */
import { words } from './rust_switch.mjs';
import { drivenSession, drivenWorker, sameRoom } from './driven.mjs';

const LABELS = { ts: undefined, rust: 'Rust engine', both: 'Rust engine, compared with the standard one' };
const KEYS = [['ArrowLeft'], ['ArrowRight'], ['ArrowUp'], ['ArrowUp', 'ArrowLeft'], ['KeyR', 'KeyA', 'Space'],
    ['KeyR', 'KeyA', 'ArrowUp', 'Space'], ['ArrowDown'], ['Space'], ['ControlLeft', 'Space']];

/** Which keys each of `players` holds in each round: the same for the same seed. */
export function keysOf(seed, rounds, players) {
    let state = seed >>> 0;
    const random = n => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.floor(state / 2 ** 32 * n);
    };
    return Array.from({ length: rounds }, () => Array.from({ length: players }, () => KEYS[random(KEYS.length)]));
}

/** The page of the `i`th player, whose engine is `name`: ts, rust, both, and for
 * one that gives up rust!trap, both!no and so on, of which `refuse` says when. */
export async function playerOf(browser, server, room, name, i, { port, query, refuse }) {
    const [, engine, how, at] = /^([a-z]+)(?:!(no|trap)(?:@(.*))?)?$/.exec(name);
    const session = await drivenSession(browser, server, { engine: engine === 'ts' ? '' : engine, player: i, port, query,
        worker: await drivenWorker({ grid: 0, refuse: how && { how, ...refuse?.(at) } }) });
    return Object.assign(session, { name: `${room}: ${i + 1} (${name})`, short: `${i + 1} (${name})`, label: LABELS[engine], how });
}

/** What is to be known of a player at the end. */
export async function look(player) {
    const { status, peer } = await player.page.evaluate(async () => ({ status: await window.novaSim.status(), peer: window.communicator.uuid }));
    return Object.assign(player, { status, peer, heard: await player.told(), said: await words(player.page) });
}

/** Every checkpoint that two of them have of one system, at least `least`. `met`: whether the two did. */
export function checkRooms(check, players, least, met = () => true) {
    for (const [i, one] of players.entries()) {
        for (const two of players.slice(i + 1)) {
            for (const system of new Set(one.heard.map(m => m.system).filter(Boolean))) {
                if (!met(one, two, system)) { continue; }
                const of = player => player.heard.filter(m => m.system === system);
                const [ok, what] = sameRoom(of(one), of(two), least);
                check(ok, `${one.name} and ${two.short}: ${system}: ${what}`);
            }
        }
    }
}

/** Each by itself: on its engine, without errors; `resyncs` is how often it took the room anew. */
export function checkPlayers(check, players) {
    for (const player of players) {
        const { status, said, name, how, page } = player;
        player.resyncs = player.heard.filter(m => m.resync !== undefined).length;
        check(how ? /^Standard engine/.test(said.label) : said.label === player.label && said.notice === undefined,
            `${name}: ${how ? 'gave up, and the standard engine plays' : 'still on that engine'}${said.notice && !how ? `: ${said.notice}` : ''}`);
        check(page.errors.length === 0 && status.desyncCount === 0 && !status.resyncFailed,
            `${name}: no errors, no desync ${page.errors.join('; ')}`);
        console.log(name, `${player.resyncs} resyncs, to ${status.rollbackDepth?.max} ticks back,`, JSON.stringify(status.rollbackEvents));
    }
}

/** Plays `rooms` one after another: no player may take the room anew more often
 * than the one in that place in the room with the standard engine alone, which comes first. */
export async function playRooms(check, rooms, play) {
    const alone = new Map();
    for (const [i, names] of rooms.entries()) {
        let players;
        try {
            players = await play(names, i);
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
}
