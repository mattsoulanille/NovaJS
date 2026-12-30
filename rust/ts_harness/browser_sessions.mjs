#!/usr/bin/env node
// Whole sessions of real clients in headless browsers, for record_rooms.mjs to record at their server.
//   node rust/ts_harness/browser_sessions.mjs <port> <scratch dir> <session...>     sessions: SESSIONS below, or all
// The server is one's own, on the synthetic set and with the recorder:
//   (cd packages/nova; PORT=<port> NOVA_DATA_PATH=$PWD/test_fixtures/synthetic NOVA_RECORD_ROOMS=<dir> \
//       node --import ../../rust/ts_harness/record_rooms.mjs dist/server.js)
// `capture`, `offers` and `fate` are for a server with NOVA_RECORD_PATCHES=rust/ts_harness/play_patches.json: a crew that takes hulks, a skiff that is easily made one (a
// wreck of `prize` starts disabled, and such a one can never be captured), no raiders there, a wreck whose offer brings a ship and whose refusal does
// something, both always there, hulls that jump two systems at once.
// NOVA_RECORD_SEED seeds the pages' draws. survey.mjs runs all of this.
// A step that fails is told and the session goes on: what was recorded is what the clients did, not what they were to do.
import { say, wait } from './browser_play.mjs';
import { beginAt, hail, hire, hunt, launch, missions, missionShips, near, recall, talk } from './browser_deeds.mjs';

const [port, dir, ...wanted] = process.argv.slice(2);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1));
if (!wanted.length) { console.error('usage: browser_sessions.mjs <port> <scratch dir> <session...>'); process.exit(2); }
const begin = beginAt(port, dir);

const wreck = o => o.disabled && o.name === 'Hollow Wreck';
/** (Each entry into an empty system rolls its ships anew.) */
const findWreck = async p => { for (let i = 0; i < 25; i++) { if (await near(p, wreck)) return `after ${i}`; await p.enter(); } throw new Error('no wreck'); };
/** The sessions for patched data. (survey.mjs has the list too.) */
const PATCHED = ['capture', 'offers', 'fate'];
/** For nova:129, which has a missile launcher: the blasters of the wings shoot past a small hull. */
const guns = [['nova:128', 6], ['nova:130', 60], ['nova:135', 20]];

const SESSIONS = {
    // Jumps and rounds through gate and wormhole with a fleet; a second pilot in the same rooms.
    async tour() {
        const [a, b] = await Promise.all([begin('anna', 'nova:128', 'nova:130', [['nova:137', 3], ['nova:135', 10]]), begin('bert', 'nova:128', 'nova:129', guns)]);
        await Promise.all([(async () => {
            await a.step('hail', () => hail(a));
            await a.step('land', () => a.land('nova:128'));
            await a.step('missions', () => missions(a));
            await a.step('depart', () => a.depart());
            await a.step('hire', () => hire(a, 'nova:128', 'nova:129'));
            await a.step('fight', async () => { const o = await near(a, x => !x.player); return o && await a.target(o.uuid) && a.fight(o.uuid, 15); });
            await a.step('orders', async () => {
                const fighter = await launch(a);
                for (const k of ['KeyF', 'KeyD', 'KeyC', 'KeyV']) { await a.tap(k); await wait(900); }
                return recall(a, fighter);
            });
            await a.step('jump', () => a.jump('nova:129'));
            await a.step('gate', () => a.through('nova:130', true));
            await a.step('wormhole', () => a.through('nova:136'));
            await a.step('a bribe', async () => { await a.tap('Digit1'); return talk(a, /Bribe/); });
            await a.step('land', () => a.land('nova:132'));
            await a.step('depart', () => a.depart());
            await a.step('jump home', () => a.jump('nova:128'));
            await wait(4000);
        })(), (async () => {
            await b.step('land', () => b.land('nova:129'));
            await b.step('depart', () => b.depart());
            await b.step('hail a pilot', async () => { for (let i = 0; i < 25 && !await near(b, o => o.player); i++) await wait(1000); return hail(b, o => o.player); });
            await b.step('jump', () => b.jump('nova:129'));
            await b.step('raider', () => hunt(b, o => o.govt === 'nova:129'));
            await b.step('jump on', () => b.jump('nova:131'));
            await b.step('gate', () => b.through('nova:131', true));
            await b.step('jump back', () => b.jump('nova:128'));
            await wait(3000);
        })()]);
        return [a, b];
    },
    // Fights, hulks, plunder and capture, and connections that end: a reload in a fight.
    async raid() {
        const [a, b] = await Promise.all([begin('cora', 'nova:130', 'nova:129', guns), begin('dirk', 'nova:130', 'nova:130', [['nova:137', 4], ['nova:135', 30]])]);
        await Promise.all([(async () => {
            for (let i = 0; i < 3; i++) await a.step('hunt', () => hunt(a, () => true, true));
            await a.step('reconnect', () => a.enter());
            await a.step('jump', () => a.jump('nova:128'));
            for (let i = 0; i < 2; i++) await a.step('hunt', () => hunt(a, () => true, true));
            await a.step('land', () => a.land('nova:129'));
            await a.step('depart', () => a.depart());
            await wait(3000);
        })(), (async () => {
            await b.step('hire', () => hire(b, 'nova:129'));
            await b.step('hail', () => hail(b));
            await b.step('hunt', () => hunt(b, () => true, 'ship'));
            await b.step('wormhole', () => b.through('nova:135'));
            await b.step('hunt', () => hunt(b, () => true));
            await b.step('back', () => b.through('nova:136'));
            await b.step('reconnect', () => b.enter());
            await wait(3000);
        })()]);
        return [a, b];
    },
    // Missions of the port, with special ships, over several systems; a course of two hops with the key held.
    async work() {
        const [a, b] = await Promise.all([begin('emma', 'nova:128', 'nova:130', [['nova:128', 4], ['nova:135', 20]]), begin('finn', 'nova:128', 'nova:128', [['nova:137', 1]])]);
        await Promise.all([(async () => {
            for (const port of ['nova:128', 'nova:129', 'nova:128']) {
                await a.step(`land ${port}`, () => a.land(port));
                await a.step('missions', () => missions(a));
                await a.step('depart', () => a.depart());
            }
            await a.step('hunt', () => hunt(a, o => o.mission !== undefined));
            await a.step('hunt', () => hunt(a, () => true, 'ship'));
            await a.step('two hops', () => a.jump('nova:129', 'nova:131'));
            await a.step('next hop', () => a.hop());
            await wait(3000);
        })(), (async () => {
            await b.step('land', () => b.land('nova:129'));
            await b.step('missions', () => missions(b));
            await b.step('depart', () => b.depart());
            await b.step('hire', () => hire(b, 'nova:130'));
            await b.step('land with a fleet', () => b.land('nova:128'));
            await b.step('depart', () => b.depart());
            await b.step('jump', () => b.jump('nova:130'));
            await b.step('wormhole', () => b.through('nova:135'));
            await b.step('gate', () => b.through('nova:131', true));
            await wait(3000);
        })()]);
        return [a, b];
    },
    // The disabled wreck of nova:130, boarded over and over (it is a derelict: capture is grey); a stellar asked for tribute; what fate offers.
    async prize() {
        const p = await begin('gina', 'nova:130', 'nova:130', [['nova:128', 4], ['nova:135', 40]]);
        await p.step('tribute', async () => { await p.tap('Digit1'); return talk(p); });
        for (const as of [false, 'escort']) {
            await p.enter();
            await p.step('a hulk', () => findWreck(p));
            await p.step(`take it, ${as}`, () => hunt(p, wreck, as));
            await p.shot(`took_${as}`);
        }
        await p.step('jump with it', () => p.jump('nova:128'));
        await p.step('take a ship and move over', () => hunt(p, () => true, 'ship'));
        await p.step('land with the prize', () => p.land('nova:128'));
        await p.step('missions', () => missions(p));
        await p.step('depart', () => p.depart());
        await p.step('mission ships', () => hunt(p, o => o.mission !== undefined));
        await wait(2000);
        return [p];
    },
    // On patched data (above). What a session is for is tried until it has happened: at most three in four attempts at a hulk succeed.
    async capture() {
        // (A person taken is gone for good for the pilot who took them: a pilot for each way.)
        const pilots = [];
        let along = false;
        for (const [name, as] of [['maud', 'ship'], ['hana', 'escort'], ['hedy', 'escort'], ['hugo', 'escort']]) {
            if (along) break;
            const a = await begin(name, 'nova:130', 'nova:129', guns);
            pilots.push(a);
            await a.step(`capture as ${as}`, async () => {
                for (let i = 1; i <= 12; i++) {
                    if (i > 1) await a.enter();
                    const before = await a.look();
                    a.say(await hunt(a, o => o.name === 'Old Pell', as));
                    await wait(1500);
                    const after = await a.look();
                    if (as === 'ship' ? after.me && after.me.ship !== before.me.ship : after.others.filter(o => o.own).length > before.others.filter(o => o.own).length) return `at attempt ${i}`;
                }
                throw new Error('never');
            });
            await a.shot(`captured_${as}`);
            // (The prize itself is slow by the patch: with speed 5 it does not get out of the no-jump radius.)
            // Gone, so that the room ends: the next pilot needs a new one, with a new person.
            if (as === 'ship') { await a.close(); pilots.pop(); continue; }
            await a.step('jump with the prize', () => a.jump('nova:128'));
            // (One shot at on the way is disabled, and such a one stays behind: then the next pilot tries.)
            along = (await a.look()).others.some(o => o.own);
            a.say(along ? 'the prize came along' : 'the prize did not come along');
            await a.step('land with the prize', () => a.land('nova:128'));
            await a.step('depart', () => a.depart());
            await wait(2000);
        }
        return pilots;
    },
    // The bounty is the only job here; its two raiders are at nova:129. Then two systems in one jump.
    async offers() {
        const b = await begin('ivan', 'nova:128', 'nova:129', guns);
        await b.step('land', () => b.land('nova:128'));
        await b.step('missions', () => missions(b));
        await b.step('depart', () => b.depart());
        await b.step('jump to the raiders', () => b.jump('nova:129'));
        await b.step('mission ships', () => missionShips(b));
        await b.step('a raider', () => hunt(b, o => o.mission !== undefined));
        // (Whoever sees a ship off must stay: with its last pilot gone, a room ends before the jump is done.)
        const w = await begin('kurt', 'nova:128', 'nova:128');
        await b.step('home', () => b.jump('nova:128'));
        await b.step('refuel', async () => { await b.land('nova:128'); await b.depart(); });
        await b.step('two systems at once', async () => { const to = await b.jump('nova:129', 'nova:131'); if (to !== 'nova:131') throw new Error(`it went to ${to}`); return to; });
        await wait(3000);
        await w.close();
        return [b];
    },
    // The mission that the wreck of nova:130 offers who boards it: taken, with a ship that comes along from the next system on; and refused.
    async fate() {
        const c = await begin('jana', 'nova:130', 'nova:129', guns);
        await c.step('a mission taken in flight', async () => { await findWreck(c); return hunt(c, wreck); });
        await c.step('jump with its ship', () => c.jump('nova:128'));
        await c.step('mission ships', () => missionShips(c));
        await wait(2000);
        await c.close();
        // Refused, it is offered to this pilot no more.
        const d = await begin('lena', 'nova:130', 'nova:129', guns);
        await d.step('a mission refused in flight', async () => { await findWreck(d); return hunt(d, wreck, 'escort'); });
        await wait(2000);
        return [d];
    },
};

for (const name of wanted[0] === 'all' ? Object.keys(SESSIONS).filter(s => !PATCHED.includes(s)) : wanted) {
    say(`== ${name}`);
    const pilots = await SESSIONS[name]();
    for (const p of pilots) { if (p.errors.some(e => !/404/.test(e))) p.say('errors', [...new Set(p.errors.filter(e => !/404/.test(e)))].slice(0, 5)); await p.close(); }
}
say('done');
process.exit(0);
