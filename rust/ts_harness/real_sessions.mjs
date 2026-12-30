#!/usr/bin/env node
// Sessions of real clients in headless browsers on the game data that is installed on this machine, for record_rooms.mjs to record at their server (record_real.mjs runs both).
//   node rust/ts_harness/real_sessions.mjs <port> <scratch dir> <finds.json> <session...>
// LOCAL ONLY: what is recorded, the logs and <finds.json> (real_finds.mjs) stay in the git-ignored rust/out. This file names nothing of the data.
//
// Everything is done by the client's own keys, dialogs and star map. What is PREPARED, always for a new pilot of the script's own and by the client's own pilot store:
//   the system it starts in, its hull, outfits and money; which systems its map knows; for `refuse` the control bits of a story it did not play; for `hail` and `tribute` a combat rating;
//   for the gates a rank with whom they belong to; for `bribe` a legal record that closes a port.
// A headless browser has no Caps Lock lamp: the page's getModifierState('CapsLock') is answered by the script (`caps`), all behind it is the client's.
// A step that fails is told and the session goes on: what was recorded is what the clients did, not what they were to do.
import fs from 'node:fs';
import { newPilot, say, wait } from './browser_play.mjs';
import { hunt, launch, missionShips, near, plunder, recall } from './browser_deeds.mjs';
import { editPilotSave } from '../../packages/nova/scripts/lib/pilot_save.mjs';
import { delayProxy } from '../../packages/nova/scripts/lib/delay_proxy.mjs';

const [port, dir, findsFile, ...wanted] = process.argv.slice(2);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1));
if (!wanted.length) { console.error('usage: real_sessions.mjs <port> <scratch dir> <finds.json> <session...>'); process.exit(2); }
const F = JSON.parse(fs.readFileSync(findsFile, 'utf8'));

/** `state` for a pilot, in a new game: { system, ship, outfits: all it has, credits, bits, rating, knows }. */
async function prepare(p, { system, ship, outfits, credits = 5000000, bits = [], rating = 0, ranks = [], records = [], knows = [] }) {
    await p.enter({ system, ship });
    await editPilotSave(p.page, p.origin, save => {
        const d = save.data;
        if (outfits?.length) d.outfits = outfits;
        d.credits = credits;
        // (Bits by the number the simulation has them under, as a save from before the namespaces: the client's own way to read one.)
        if (bits.length) { delete d.controlBits; d.novaControlBits = bits.map(b => [String(b), 1]); }
        if (ranks.length) d.ranks = ranks;
        if (records.length) d.legalRecords = records;
        if (rating) d.combatRatings = [['kills', rating]];
        d.discovery = [...new Map([...d.discovery, ...[system, ...knows].map(s => [s, 1])])];
    });
    await p.enter();
}
async function pilot(name, state, at = port) {
    const p = await newPilot(name, { port: at, dir, seed: process.env.NOVA_RECORD_SEED, size: [800, 600] });
    p.origin = `http://localhost:${at}`;
    await p.page.evaluateOnNewDocument(() => {
        window.capsLock = false;
        for (const { prototype } of [KeyboardEvent, MouseEvent]) {
            const { getModifierState } = prototype;
            prototype.getModifierState = function (key) { return key === 'CapsLock' ? window.capsLock : getModifierState.call(this, key); };
        }
    });
    p.step = async (what, f) => {
        try { const r = await f(); p.say(what, '->', r ?? ''); return r; } catch (e) {
            await p.hold().catch(() => { });
            p.say(`FAILED ${what}: ${String(e).slice(0, 200)}; ${await p.kind().catch(() => '')} ${(await p.names().catch(() => [])).join(' ').slice(0, 300)}`);
            await p.shot(`failed_${what.replace(/\W+/g, '_')}`);
        }
    };
    if (state) await prepare(p, state);
    return p;
}
/** Caps Lock, on or off, and a key so that the client looks. */
const caps = async (p, on) => { await p.page.evaluate(v => { window.capsLock = v; }, on); await p.tap('ShiftRight', 60); };
const isPrey = o => !o.player && !o.escort && F.prey.includes(o.ship);
const mine = async p => { const { me, others } = await p.look(); return others.filter(o => me && o.escort === me.uuid); };
/** The ships of a mission, once they are there. */
const itsShips = async p => { for (let i = 0; i < 15 && !(await p.look()).others.some(o => o.mission !== undefined); i++) await wait(1000); return missionShips(p); };
const steady = async (p, seconds) => { await p.hold(); await wait(seconds * 1000); };

/** The bar's pilots for hire: `n` of them, the dear ones first, or the cheap ones. */
async function hire(p, n, cheap = false) {
    await p.offers();
    await p.click('Button:Bar', false);
    await p.offers();
    const took = [];
    // (Each one hired closes the list.)
    for (let i = 0; i < n; i++) {
        await p.click('Button:Hire Escort', false);
        await wait(i ? 1000 : 2500);
        const tiles = await p.page.evaluate(() => {
            let root;
            const out = [];
            (function find(c) { if (c.name === 'HireEscortDialog' && c.worldVisible) root = c; for (const k of c.children ?? []) find(k); })(window.app.stage);
            if (root) (function walk(c) { if (!c.worldVisible) return; if (c.name === 'ItemTileCaption') { const b = c.getBounds(); out.push({ x: b.x + b.width / 2, y: b.y - 10, name: c.children.map(t => t.text).join(' ') }); return; } for (const k of c.children ?? []) walk(k); })(root);
            return out;
        });
        if (!i) await p.shot('hire');
        const t = (cheap ? tiles.reverse() : tiles)[i % tiles.length];
        if (!t) break;
        await p.page.mouse.click(t.x, t.y);
        await wait(400);
        if (await p.click('Button:Hire Escort', true, 'HireEscortDialog')) took.push(t.name);
        await p.click('Button:Done', true, 'HireEscortDialog');
    }
    await p.tap('Escape');
    await wait(500);
    if (!took.length) throw new Error('nobody for hire');
    return took.join(', ');
}
const ORDERS = [['attack', 'KeyF'], ['defend', 'KeyD'], ['formation', 'KeyC'], ['hold', 'KeyV']];
/** Each order, some seconds of it, with somebody as the target. */
async function orders(p, seconds = 4, attack = true) {
    for (const [order, key] of ORDERS) {
        if (order === 'attack' && !attack) continue;
        const it = await near(p, o => !o.player && !o.escort);
        if (it) await p.target(it.uuid);
        await p.tap(key);
        await wait(seconds * 1000);
    }
    await p.tap('KeyC');
    return `${(await mine(p)).length} escorts`;
}

/** Tries at whoever may be taken here, until one is: a new entry, which throws for the system's ships anew, when there is nobody. */
async function seize(p, as, tries = 8) {
    for (let i = 1; i <= tries; i++) {
        let it;
        for (let w = 0; w < 10 && !(it = await near(p, isPrey)); w++) await wait(1000);
        if (!it) { await p.enter(); continue; }
        const before = await p.look(), had = before.others.filter(o => o.escort === before.me.uuid).length;
        p.say(await hunt(p, o => o.uuid === it.uuid, as));
        await wait(1500);
        const after = await p.look();
        if (!after.me) { p.say('dead'); await wait(8000); await p.enter(); continue; }
        if (as === 'ship' ? after.me.ship !== before.me.ship : after.others.filter(o => o.escort === after.me.uuid).length > had) return `at try ${i}`;
    }
    throw new Error('never');
}
/** Enters again until one of these persons is there. */
async function meet(p, persons, test = () => true, tries = 25) {
    const who = persons.map(x => x.person);
    for (let i = 0; i < tries; i++) {
        const it = await near(p, o => who.includes(o.person) && test(o));
        if (it) return it;
        await p.enter();
    }
    throw new Error(`nobody of ${who} in ${tries} entries`);
}
const hunter = (at, more = {}) => ({ system: at.system, knows: at.next, ...F.hunter, ...more });
const landed = async (p, planet) => { await p.land(planet, 150); await wait(1500); await p.depart(); };
/** The same pilot, forgiven, and where `system` says, with whoever is with them. (Who takes ships may land nowhere near.) */
async function pardon(p, system, knows = []) {
    await editPilotSave(p.page, p.origin, ({ data }) => {
        data.legalRecords = [];
        if (system) data.system = system;
        data.discovery = [...new Map([...data.discovery, ...[data.system, ...knows].map(s => [s, 1])])];
    });
    await p.enter();
}
/** To a hulk or whom it makes one, and one of `buttons` pressed for what is offered aboard. Nothing else is taken. */
async function answer(p, uuid, ...buttons) {
    let it = (await p.look()).others.find(o => o.uuid === uuid);
    for (let i = 0; i < 8 && it && !it.disabled; i++) {
        if (!await p.target(uuid)) return 'not targeted';
        const end = await p.fight(uuid, 60);
        if (!/disabled|still/.test(end)) return end;
        it = (await p.look()).others.find(o => o.uuid === uuid);
    }
    const r = await p.board(uuid, 90);
    if (r !== 'boarded') return r;
    await wait(1500);
    await p.shot('offer');
    const there = (await p.names()).join(' '), button = buttons.find(b => there.includes(b)) ?? buttons[0], pressed = await p.click(button);
    for (let i = 0; pressed && i < 3; i++) if (!await p.click('Button:OK') && !await p.click('Button:Okay')) break;
    await p.click('Button:Abort');
    return pressed ? `${button} of ${there}` : `no ${button} in ${there}`;
}
/** The stellar chosen by its number, with no ship as the target (a hail goes to the ship). */
async function select(p, planet) {
    for (let n = 1; n <= 9; n++) {
        await p.tap(`Digit${n}`);
        await wait(300);
        const is = await p.page.evaluate(planet => {
            const all = [...window.displayWorld.entities.values()].map(e => Object.fromEntries([...e.components].map(([k, v]) => [k.name, v])));
            const target = all.find(c => c.ControlledBy?.peerId === window.communicator?.uuid)?.PlanetTargetComponent?.target;
            return Object.fromEntries([...window.displayWorld.entities.get(target)?.components ?? []].map(([k, v]) => [k.name, v])).Planet?.id === planet;
        }, planet);
        if (is) return true;
    }
    throw new Error(`${planet} cannot be chosen`);
}
/** An open channel, and these of its buttons one after the other, each if it is there. What it had in the end comes back too. */
async function channel(p, what, ...buttons) {
    await p.tap('KeyY');
    await wait(1200);
    const pressed = [];
    for (const b of buttons) if (await p.click(`Button:${b}`)) { pressed.push(b); await wait(300); }
    await p.shot(what);
    const there = (await p.names()).filter(n => n.startsWith('Button:')).map(n => n.slice(7));
    await p.tap('Escape');
    await p.tap('Escape');
    return { pressed, there, toString: () => `${pressed.join(', ')} of [${there.join(', ')}]` };
}
/** One's own escort as the target. */
async function flagged(p, uuid) {
    for (let i = 0; i < 14; i++) {
        if ((await p.look()).me?.target === uuid) return true;
        await p.tap('Tab', 80, 'AltLeft');
    }
    return false;
}
/** To each escort (`n` of them), one of these buttons. */
async function deal(p, n, ...buttons) {
    const said = [];
    for (const e of (await mine(p)).filter(o => !o.fighter)) {
        if (said.length >= n) break;
        if (!await flagged(p, e.uuid)) continue;
        const r = await channel(p, `deal_${buttons.at(-1).replace(/ /g, '_')}`, ...buttons);
        if (r.pressed.length) said.push(`${e.ship}: ${r}`);
    }
    if (!said.length) throw new Error(`no ${buttons} for any of ${(await mine(p)).length}`);
    return said.join('; ');
}
/** Through the first gate or wormhole here, wherever it leads, `n` times one after the other. */
async function pass(p, kind, n = 2) {
    const at = [];
    for (let i = 0; i < n; i++) {
        const here = await p.system(), [planet] = F.passages[kind][here] ?? [];
        if (!planet) throw new Error(`no way on from ${here}; ${at}`);
        at.push(await p.through(planet, kind === 'gates'));
        await steady(p, 2);
        at.push(`${(await mine(p)).length} escorts`);
    }
    return at.join(' ');
}
/** Some pilots hired, who then go where their pilot goes. */
async function company(p, n, more = {}) {
    const at = F.port;
    await prepare(p, { system: at.system, knows: at.next, ...F.fighter, ...more });
    await p.land(at.planet, 150);
    const who = await hire(p, n);
    await p.depart();
    return who;
}
const RANK = { ranks: F.passages?.rank ? [F.passages.rank] : [] };
/** One proxy for all that are late: 200 ms and more, and it stalls. */
let proxy;
const late = async () => (proxy ??= await delayProxy({ target: Number(port), rttMs: 200, jitterMs: 60, spikes: [{ toMs: 600, everyS: 8 }], seed: 5 })).port;

const SESSIONS = {
    /** The tools' own trial: a fight, a prize, a jump, a landing. */
    async short() {
        const at = F.preserves.find(s => s.ports.length), p = await pilot('ada', hunter(at));
        await p.shot('start');
        await p.step('capture as escort', () => seize(p, 'escort', 5));
        await p.step('orders', () => orders(p, 2));
        await p.step('pardon', () => pardon(p));
        await p.step('landing', () => landed(p, at.ports[0]));
        await p.step('jump', () => p.jump(at.next[0]));
        await steady(p, 3);
        return [p];
    },
    /** Three systems in one jump, there and back, from as many places. (With its last pilot gone a room ends before the jump is done: somebody stays.) */
    async hops() {
        const j = F.jump, a = await pilot('hal', undefined, await late()), w = await pilot('ida');
        for (const way of j.ways.slice(0, 3)) await a.step('there', async () => {
            await prepare(w, { system: way[0], ship: j.ship });
            await prepare(a, { system: way[0], knows: way, ship: j.ship, outfits: j.outfits });
            const to = await a.jump(...way.slice(1));
            if (to !== way.at(-1)) throw new Error(`it went to ${to}`);
            await steady(a, 3);
            return a.jump(...way.slice(0, -1).reverse());
        });
        await steady(a, 3);
        return [a, w];
    },
    /** Ships taken: as escorts, who jump and land with their pilot; and moved over to. */
    async prize() {
        const p = await pilot('jon');
        for (const at of F.preserves.filter(s => s.ports.length).slice(0, 3)) {
            await prepare(p, hunter(at));
            await p.step('capture as escort', () => seize(p, 'escort'));
            await p.step('orders', () => orders(p));
            await p.step('jump with it', () => p.jump(at.next[0]));
            await p.step('back, forgiven', () => pardon(p, at.system, at.next));
            await p.step('landing', () => landed(p, at.ports[0]));
            await p.step('capture and move over', () => seize(p, 'ship'));
            await p.step('jump in it', () => p.jump(at.next[0]));
        }
        await steady(p, 2);
        return [p];
    },
    /** What fate offers in flight, taken: aboard derelicts, over the radio; and ships of a mission's own. */
    async fate(only) {
        const p = await pilot('kim');
        for (const [what, list, times] of [['aboard', F.aboard, 3], ['decoy', F.decoys, 4]].filter(([what]) => !only || what === only)) for (let i = 0; i < times; i++) {
            const at = list[i % Math.min(2, list.length)];
            await p.step(what, async () => { await prepare(p, { ...hunter(at), system: at.system }); return answer(p, (await meet(p, at.persons, o => o.disabled)).uuid, 'Button:Yes', 'Button:Okay'); });
            if (what === 'decoy') { await p.step("a mission's ships", () => itsShips(p)); await p.step('one of them', () => hunt(p, o => o.mission !== undefined)); }
            else await steady(p, 4);
        }
        return [p];
    },
    decoys: () => SESSIONS.fate('decoy'),
    async hail() {
        const p = await pilot('lou');
        for (const at of [...F.hailed].sort((a, b) => a.persons[0].rating - b.persons[0].rating).slice(0, 3)) {
            await p.step('hail', async () => {
                await prepare(p, { ...hunter(at), system: at.system, rating: 5000 });
                for (let i = 0; i < 4; i++) {
                    const it = await meet(p, at.persons, o => !o.disabled);
                    if (await p.target(it.uuid)) {
                        await p.tap('KeyY');
                        await wait(1500);
                        await p.shot('hail');
                        const there = await p.names(), yes = there.find(n => /Button:(Yes|Accept)$/.test(n));
                        if (yes) { await p.click(yes); await p.offers(); await p.tap('Escape'); return `${it.name}: ${there.join(' ')}`; }
                        p.say(it.name, 'has', there.join(' '));
                    }
                    await p.tap('Escape');
                    await p.enter();
                }
                throw new Error('no offer');
            });
            await wait(2000);
            await p.step("a mission's ships", () => itsShips(p));
            await steady(p, 5);
        }
        return [p];
    },
    /** A mission refused: aboard, for that is where the one is offered whose refusal does something. */
    async refuse() {
        if (!F.refusals.length) { say('in these data nobody in flight minds a refusal'); return []; }
        const [r] = F.refusals, a = await pilot('max', undefined, await late()), w = await pilot('nan');
        for (const at of [...r.systems.slice(0, 2), ...r.systems.slice(0, 2)]) await a.step('refuse', async () => {
            // (The one who stands by makes the hulk; the one far away is asked, and refuses.)
            await prepare(w, { system: at.system, ...r.hull, bits: at.bits });
            await prepare(a, { system: at.system, ...r.hull, bits: at.bits });
            let it;
            for (let i = 0; i < 10 && !(it = await near(w, o => o.person === r.person)); i++) { await Promise.all([w.enter(), a.enter()]); await wait(1000); }
            if (!it || !await w.target(it.uuid)) throw new Error('the person is not there');
            const end = await w.fight(it.uuid, 150, r.gentle);
            if (end !== 'disabled') throw new Error(end);
            const said = await answer(a, it.uuid, r.button);
            await steady(a, 6);
            return `${said}; now in ${await a.system()} in a ${(await a.look()).me?.ship}`;
        });
        return [a, w];
    },
    /** The room's speed, by Caps Lock: alone, and by the vote of two. */
    async speed() {
        const a = await pilot('oda', hunter(F.preserves[0])), votes = async (...pilots) => {
            for (const on of [true, false, true, false]) for (const p of pilots) { await caps(p, on); await wait(3500); }
        };
        await a.step('alone', async () => { await votes(a); const it = await near(a, isPrey); await caps(a, true); return it && await a.target(it.uuid) && a.fight(it.uuid, 20); });
        await a.step('a jump at double speed', () => a.jump(F.preserves[0].next[0]));
        await a.step('back to one', async () => { await caps(a, false); await wait(2000); });
        const b = await pilot('pia', { ...hunter(F.preserves[1]), ...F.fighter }, await late());
        await a.step('two', async () => { await prepare(a, hunter(F.preserves[1])); await votes(a, b); });
        await steady(a, 2);
        return [a, b];
    },
    /** Pilots for hire: every order, a jump, landings, a fight in which some are lost. */
    async fleet() {
        const at = F.port, p = await pilot('qin', { system: at.system, knows: at.next, ...F.fighter });
        await p.step('landing', () => p.land(at.planet, 150));
        await p.step('dear ones', () => hire(p, 3));
        await p.step('cheap ones', () => hire(p, 3, true));
        await p.step('take-off', () => p.depart());
        // (An attack on whoever is near a port costs them all: that comes in the frays.)
        await p.step('orders', () => orders(p, 6, false));
        await p.step('jump', () => p.jump(F.second.system));
        await p.step('landing with them', () => landed(p, F.second.planet));
        for (const fray of F.frays.slice(0, 3)) {
            await p.step('into a fray', async () => { await pardon(p, fray.system, fray.next); return `${(await mine(p)).length} escorts`; });
            await p.step('until one is lost', async () => {
                const had = (await mine(p)).length;
                for (let i = 0; i < 12; i++) {
                    const it = await near(p, o => !o.player && !o.escort && !o.disabled);
                    if (it && await p.target(it.uuid)) { await p.tap(i % 3 === 2 ? 'KeyD' : 'KeyF'); p.say(await p.fight(it.uuid, 15)); } else await wait(4000);
                    if (!(await p.look()).me) { await wait(6000); return 'the pilot is dead'; }
                    if ((await mine(p)).length < had) return `${had} -> ${(await mine(p)).length}`;
                }
                return 'none lost';
            });
            await p.step('on', () => p.jump(fray.next[0]));
        }
        return [p];
    },
    /** A carrier: fighters out, every order, home, a jump and a landing with some outside. */
    async wings() {
        const at = F.preserves.find(s => s.ports.length), p = await pilot('rex', { system: at.system, knows: at.next, ...F.carrier });
        for (const place of [at.system, at.next[0]]) {
            await p.step('fighters', async () => { const all = [await launch(p), await launch(p), await launch(p)]; await orders(p, 4, place !== at.system); return recall(p, all[0]); });
            await p.step('out again', async () => { await launch(p); return orders(p, 2, place !== at.system); });
            if (place === at.system) { await p.step('landing with them out', () => landed(p, at.ports[0])); await p.step('and out', () => launch(p)); await p.step('jump with them out', () => p.jump(at.next[0])); }
        }
        await steady(p, 3);
        return [p];
    },
    /** Two pilots in one room, twice; the one who takes ships is far away. */
    async pair() {
        const a = await pilot('sam'), b = await pilot('tom', undefined, await late());
        for (const at of F.preserves.filter(s => s.ports.length).slice(1, 3)) {
            await Promise.all([prepare(a, { system: at.system, knows: at.next, ...F.carrier }), prepare(b, hunter(at))]);
            await Promise.all([(async () => {
                await a.step('fighters', async () => { await launch(a); await launch(a); return orders(a); });
                await a.step('a fight', async () => { const it = await near(a, isPrey); return it && await a.target(it.uuid) && a.fight(it.uuid, 25); });
                await a.step('home', async () => { const [f] = (await mine(a)).filter(o => o.fighter); return f && recall(a, f.uuid); });
            })(), (async () => {
                await b.step('capture as escort', () => seize(b, 'escort', 5));
                await b.step('orders', () => orders(b, 3));
                await b.step('capture and move over', () => seize(b, 'ship', 5));
            })()]);
            await a.step('double speed', async () => { await caps(a, true); await caps(b, true); await wait(4000); await caps(b, false); await caps(a, false); await wait(1500); });
            await b.step('off', () => b.jump(at.next[0]));
            await a.step('and after', () => a.jump(at.next[0]));
            await Promise.all([steady(a, 3), steady(b, 3)]);
        }
        return [a, b];
    },
    /** Two pilots, one at whose side the other works from far away: the near one disables, the far one boards and takes. So a capture's record comes late. */
    async far() {
        const a = await pilot('uma'), b = await pilot('val', undefined, await late());
        for (const at of F.preserves.filter(s => s.ports.length).slice(0, 2)) for (const as of ['escort', 'ship']) await b.step(`capture, ${as}`, async () => {
            await Promise.all([prepare(a, hunter(at)), prepare(b, hunter(at))]);
            for (let n = 1; n <= 8; n++) {
                const it = await near(a, isPrey);
                if (it && await a.target(it.uuid)) {
                    const end = await a.fight(it.uuid, 45), before = await b.look();
                    if (end === 'disabled') {
                        const r = await b.board(it.uuid, 60);
                        a.say(it.name, r, r === 'boarded' ? await plunder(b, as) : '');
                        await wait(2000);
                        const after = await b.look();
                        if (after.me && (as === 'ship' ? after.me.ship !== before.me?.ship : after.others.some(o => o.escort === after.me.uuid))) { await steady(b, 4); await b.jump(at.next[0]); await steady(b, 2); return `at try ${n}`; }
                    } else a.say(it.name, end);
                }
                if (n % 2 === 0 || !(await a.look()).me || !(await b.look()).me) { await wait(4000); await Promise.all([a.enter(), b.enter()]); } else await wait(3000);
            }
            throw new Error('never');
        });
        return [a, b];
    },
    /** Gates and wormholes, there and on, with hired pilots along. */
    async gates(kind = 'gates') {
        const p = await pilot(kind === 'gates' ? 'wes' : 'xan', undefined, F.set === 'stock' ? port : await late());
        await p.step('company', () => company(p, 2, RANK));
        for (const from of F.passages[kind === 'gates' ? 'fromGates' : 'fromHoles'].slice(0, 3)) {
            await p.step('to it', () => pardon(p, from.system));
            await p.step(kind, () => pass(p, kind));
        }
        await steady(p, 2);
        return [p];
    },
    holes: () => SESSIONS.gates('holes'),
    /** The same by two pilots: one goes while the other looks on, then both at once; one of them from far away. */
    async ways() {
        const a = await pilot('yan', undefined, await late()), b = await pilot('zoe');
        for (const [kind, from] of [['gates', F.passages.fromGates[0]], ['holes', F.passages.fromHoles[0]], ['gates', F.passages.fromGates[1]], ['holes', F.passages.fromHoles[1]]]) await a.step(kind, async () => {
            await Promise.all([a, b].map(p => prepare(p, { system: from.system, ...F.fighter, ...RANK })));
            const first = await pass(a, kind, 1);
            await steady(b, 2);
            await a.step('back', () => pass(a, kind, 1));
            await pardon(a, from.system);
            return `${first}; both: ${(await Promise.all([a, b].map(p => pass(p, kind)))).join(' and ')}`;
        });
        return [a, b];
    },
    /** Tribute: asked for by one who is laughed at, by one who is not; the fleet beaten where there is one; and let go again. */
    async tribute() {
        const p = await pilot('abe', undefined, F.set === 'stock' ? port : await late()), all = [...F.tributes.meek, ...F.tributes.guarded];
        for (const [i, at] of all.slice(0, 4).entries()) await p.step('tribute', async () => {
            if (i === 0) { await prepare(p, { system: at.system, ...F.fighter }); await select(p, at.planet); p.say('laughed at:', String(await channel(p, 'laugh', 'Demand Tribute'))); await steady(p, 4); }
            await prepare(p, { system: at.system, ...F.bulwark, rating: 20000 });
            await select(p, at.planet);
            const asked = String(await channel(p, 'tribute', 'Demand Tribute'));
            // (Six at a time come out, until all have: whoever leaves the system before that has to begin anew.)
            for (let n = 0, quiet = 0; n < 20 && quiet < 8; n++) {
                const { me } = await p.look();
                if (!me || me.disabled) return `${asked}; ${me ? 'disabled' : 'dead'}`;
                const foe = await near(p, o => o.defender);
                if (!foe) { quiet++; await wait(2500); continue; }
                quiet = 0;
                if (await p.target(foe.uuid)) p.say('a defender:', (await p.fight(foe.uuid, 40)).slice(0, 40));
            }
            await p.enter();
            await select(p, at.planet);
            const freed = String(await channel(p, 'release', 'Release'));
            // (The end of a room that its last pilot leaves is not in its recording: the server has not come to it.)
            await steady(p, 4);
            return `${asked}; let go: ${freed}`;
        });
        return [p];
    },
    /** A port that lets one in for money: at its price, or a lower one asked for first; then the landing that was paid for. */
    async bribe() {
        const p = await pilot('bea', undefined, F.set === 'stock' ? port : await late());
        // (One port in four takes no money; and who asks for less may get nothing.)
        for (let i = 0, paid = 0; i < 9 && paid < 4; i++) await p.step('bribe', async () => {
            const at = F.bribed[i % F.bribed.length];
            await prepare(p, { system: at.system, ...F.fighter, records: [[at.system, at.record]] });
            await select(p, at.planet);
            const r = await channel(p, 'bribe', 'Offer Bribe', ...(i % 3 === 1 ? ['Lower Price'] : []), 'Accept Price');
            if (r.pressed.includes('Accept Price')) { paid++; await p.step('the landing paid for', () => landed(p, at.planet)); } else await steady(p, 4);
            return String(r);
        });
        return [p];
    },
    /** Who attacks is asked for mercy, at a price. */
    async mercy() {
        const p = await pilot('cal', undefined, F.set === 'stock' ? port : await late());
        let done = 0;
        for (const at of F.mercies) for (let n = 0; n < 3 && done < 4; n++) await p.step('mercy', async () => {
            if (n) await p.enter(); else await prepare(p, { system: at.system, ...F.fighter });
            let it;
            for (let i = 0; i < 20 && !(it = await near(p, o => !o.player && !o.disabled && at.govts.includes(o.govt))); i++) await wait(1000);
            if (!it || !await p.target(it.uuid)) throw new Error('nobody to beg');
            const r = await channel(p, 'mercy', 'Beg For Mercy', ...(done % 2 ? ['Lower Price'] : []), 'Accept Price');
            if (r.pressed.includes('Accept Price')) done++;
            await steady(p, 6);
            return String(r);
        });
        return [p];
    },
    /** What an escort is told over the radio: to be sold, to become a better ship, to go. Each settled by a landing, as far as it needs one. */
    async deals() {
        const p = await pilot('dov', undefined, F.set === 'stock' ? port : await late());
        for (const at of F.upgrades.slice(0, 2)) {
            await p.step('for hire', async () => { await prepare(p, { system: at.system, ...F.fighter }); await p.land(at.planet, 150); const who = await hire(p, 4); await p.depart(); return who; });
            await p.step('upgrade', () => deal(p, 4, 'Upgrade Escort'));
            await p.step('not after all', () => deal(p, 1, 'Cancel Upgrade'));
            await p.step('the landing', () => landed(p, at.planet));
            await p.step('go', () => deal(p, 3, 'Release'));
            await steady(p, 4);
        }
        for (const at of F.preserves.filter(s => s.ports.length).slice(0, 3)) {
            await prepare(p, hunter(at));
            await p.step('capture as escort', () => seize(p, 'escort'));
            await p.step('sale', () => deal(p, 2, 'Sell Escort'));
            await p.step('forgiven', () => pardon(p, at.system, at.next));
            await p.step('the landing', () => landed(p, at.ports[0]));
            p.say(`${(await mine(p)).length} escorts`);
        }
        return [p];
    },
};

for (const name of wanted) {
    say(`== ${name}`);
    if (!SESSIONS[name]) { say('no such session'); process.exit(2); }
    const pilots = await SESSIONS[name]();
    for (const p of pilots) { if (p.errors.some(e => !/404/.test(e))) p.say('errors', [...new Set(p.errors.filter(e => !/404/.test(e)))].slice(0, 5)); await p.close(); }
}
say('done');
process.exit(0);
