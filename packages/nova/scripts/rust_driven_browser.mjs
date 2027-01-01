/**
 * The same session of the real client on the standard engine, on Rust and on
 * both, in headless Chrome with made-up data (docs/rust_engine.md). The player's
 * inputs come on the same ticks in each (lib/driven.mjs), so every checkpoint's
 * hash and the save at the end have to be the same.
 *
 *   [PORT=17600] [OUT=<dir>] [ENGINES=ts,rust,both]
 *       node scripts/rust_driven_browser.mjs trade|errand|travel|fight|wreck|plunder|bay|mine|cloak|models|gates|veteran|rooms|notice|company|cut|hops|doors|wander
 *   (from packages/nova, after `npm run build` and `npm run build:rust`)
 *
 * An engine in ENGINES can be made to give up on the way, after which the
 * standard one has to go on with the same ship: rust!no@900 says no to playing
 * tick 900, both!trap@captureShip breaks down on the tick of the player's first
 * input of that kind, and rust!no@purchase does it where the scenario says
 * mark('purchase'). @nova:128/addEntity.2+1 is the tick after the second in that
 * system, @nova:128/load_room.2 the second call of that export of the wasm, and
 * @game/load_room the one with a room of all that the game has. SAYS=<the
 * engine's words> are those of a no; more of them between | are for one engine
 * each, in their order (rust1, rust2 and so on). both!faulty has the engine of
 * FAULTY=<file> (rust_faulty_engine.mjs) and has to find by itself that it
 * differs. rust!stale@velocity and rust!stale@disabled (for `models`) have a fault
 * in what the display is told, which no checkpoint knows of: what the ships are
 * drawn from has to differ.
 *
 * DRAWS=15 draws only every 15th frame, for less work: a picture may be older then.
 *
 * EXPORT=<file> saves the first engine's pilot at the end as a file, by the
 * title's Open Pilot. PILOT=<such a file> has all of them import it there and
 * play it from where it is, whatever system and ship the scenario names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, engineAnswers, exportPilot, importPilot, launch, newPilot, openPilot, openTitle, pilots, playsOn, records, wait, words, workFolder } from './lib/rust_switch.mjs';
import { delayProxy } from './lib/delay_proxy.mjs';
import { BIG_GAME, compare, drivenServer, drivenSession, drivenWorker, GRID, hitch, incidents, sameRoom } from './lib/driven.mjs';
import { makeModelData } from './lib/model_data.mjs';
import { makeMoreData } from './lib/more_data.mjs';
import { wander } from './lib/wander.mjs';

const PORT = Number(process.env.PORT ?? 17600);
const OUT = process.env.OUT;
const NAME = process.argv[2] ?? 'trade';
const work = workFolder(`nova-driven-${NAME}-`);
const { check, failures } = checks();

let more;
/** (One folder for all the servers.) */
const moreData = make => more ??= make(path.join(work.dir, 'more'));

/** What the pilot has, as it is saved. */
async function pilotOf(s) {
    await s.page.evaluate(() => window.novaSaveNow());
    return JSON.parse((await records(s.page))['novajs:save']).data;
}
/** Slot by slot until `there`, of what the page shows; whether it came to that. */
async function slots(s, most, there) {
    for (let i = 0; i < most; i++) {
        await s.settle();
        if (await there()) { return true; }
        await s.slot();
    }
    return false;
}
async function hold(s, keys, doing) {
    for (const key of keys) { await s.page.keyboard.down(key); }
    await doing();
    for (const key of keys) { await s.page.keyboard.up(key); }
    await s.slot();
}

async function board(s, wanted) {
    const ships = await s.ships();
    await s.page.evaluate((a, b) => {
        // (Not that what it shot at before was gone.)
        window.seen = window.told.length;
        window.board(a, b);
    }, ships.find(x => x.mine).uuid, ships.find(wanted).uuid);
    await s.after('alongside', 2);
}

async function jump(s, shot, to) {
    const { page } = s;
    await s.press('KeyM');
    await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 10000 });
    await s.slot();
    await page.evaluate(id => window.novaStarmap.systemGraph.onClickSystem(id, false), to);
    await s.slot();
    await shot('map');
    await s.press('Escape');
    await s.slot();
    await s.hold(['ArrowUp'], 2);
    await page.keyboard.down('KeyJ');
    await s.after('addEntity', 2, to);
    await page.keyboard.up('KeyJ');
    await s.slot();
    await shot('arrived');
}

/** A player on no grid, who goes from system to system. */
function traveller(s) {
    const { page } = s;
    const pilot = async () => {
        await page.evaluate(() => window.novaSaveNow());
        const { ship, credits, cargo, outfits, missions, escorts } = JSON.parse((await records(page))['novajs:save']).data;
        return JSON.stringify({ uuid: (await s.ships()).find(x => x.mine)?.uuid, ship, credits, cargo, outfits, missions, escorts: escorts?.length });
    };
    const at = () => page.evaluate(() => { const s = window.novaClientState(); return s.kind === 'inSpace' ? s.system.systemId : s.kind; });
    /** All the way, J held, and pressed anew while it changes; `during(i)`: as the client begins the i-th change. */
    const fly = async (route, during = () => { }) => {
        await page.keyboard.press('KeyM');
        await page.waitForFunction(() => window.novaStarmap?.systemGraph, { timeout: 10000 });
        for (const [i, id] of route.entries()) { await page.evaluate((id, more) => window.novaStarmap.systemGraph.onClickSystem(id, more), id, i > 0); }
        await wait(200);
        await page.keyboard.press('Escape');
        await page.keyboard.down('ArrowUp');
        await wait(1000);
        await page.keyboard.up('ArrowUp');
        let changes = 0, was, down = false;
        for (const from = Date.now(); was !== route.at(-1) && was !== 'title';) {
            if (Date.now() - from > 60000) { throw new Error(`on the way to ${route} at ${was} after a minute`); }
            const now = await at();
            if (now === 'transit' && down) { await page.keyboard.up('KeyJ'); down = false; } else if (!down) { await page.keyboard.down('KeyJ'); down = true; }
            if (now === 'transit' && was !== 'transit') { during(changes++); }
            was = now;
            await wait(15);
        }
        await page.keyboard.up('KeyJ');
        if (was !== 'title') { check(changes === route.length, `${s.name}: ${changes} changes of system to ${route.at(-1)}`); }
    };
    /** Plays on for two seconds, with the room. */
    const on = async what => {
        await wait(1500);
        await s.mark('on');
        const [from, to] = await playsOn(page, 120) ?? [];
        const { resyncFailed, desyncCount } = await page.evaluate(() => window.novaSim.status());
        check(to > from && !resyncFailed && desyncCount === 0, `${s.name}: plays on ${what}, from tick ${from} to ${to}`);
    };
    return { pilot, at, fly, on };
}

/** In the page: what each ship there is drawn from, and what its speed says of its glow. */
function drawnFrom() {
    const round = x => Math.round(x * 1e4) / 1e4 + 0;
    return [...window.displayWorld.entities].flatMap(([uuid, entity]) => {
        const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
        const graphic = c.get('AnimationGraphic'), at = c.get('MovementState'), physics = c.get('MovementPhysics');
        if (!c.has('Ship') || !graphic?.container.visible || !at) { return []; }
        const disabled = c.has('DisabledComponent'), free = physics?.movementType === 1, speed = Math.hypot(at.velocity.x, at.velocity.y);
        const hull = graphic.model?.hull?.picture;
        return [{
            uuid, ship: c.get('Ship').id, mine: c.get('ControlledBy')?.peerId === window.communicator.uuid, disabled, free,
            at: [round(at.position.x), round(at.position.y)], speed: round(speed), going: round(at.velocity.x || at.velocity.y ? Math.atan2(at.velocity.y, at.velocity.x) : 0), top: physics?.maxVelocity, accelerating: at.accelerating, heading: round(at.rotation.angle),
            glow: round(graphic.motionDisplay?.glow.level ?? 0),
            worth: round(Math.max(Math.min(1, Math.max(0, at.accelerating)), free && !disabled ? Math.min(1, speed / physics.maxVelocity) : 0)),
            model: !!hull && graphic.sprites.get('baseImage').coveredBy !== undefined, pose: hull && { ...hull.pose, heading: round(hull.pose.heading) },
        }];
    }).sort((a, b) => a.uuid < b.uuid ? -1 : 1);
}

/** Whether two sessions draw the same: where they are and how they turn and go to
 * a thousandth, and how they glow. */
function alike(a, b, much = 1e-3) {
    return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < much
        : a && b && typeof a === 'object' ? Object.keys({ ...a, ...b }).every(key => alike(a[key], b[key], much)) : a === b;
}

/** Everything of these is on slots (GRID ticks each) of the room's own clock. */
const SCENARIOS = {
    /** A new pilot's first hour: flies, shoots, talks, trades, takes a mission
     * and flies it, jumps, and is shot at until the ship is lost. */
    trade: { seed: 59011, query: '&system=nova:128', async play(s, shot) {
        const { page } = s;
        const land = async stellar => {
            await page.evaluate(id => window.novaAutopilot.navigateTo(`planet ${id}`), stellar);
            await s.after('removeEntity', 1);
        };
        const leave = async () => {
            await s.click('Button:Leave');
            await s.asks('addEntity');
            await s.after('addEntity', 1);
        };
        await s.hold(['ArrowUp', 'ArrowLeft'], 1);
        await s.hold(['Space'], 2);
        await s.press('Tab');
        await s.slot();
        await s.press('KeyY');
        await s.slot();
        await shot('hail');
        await s.press('Escape');
        await s.slot();
        await land('nova:128');
        // The mission computer's first: a cargo to the moon.
        await s.press('KeyN');
        await s.slot();
        await shot('missions');
        await s.press('KeyA');
        await s.mark('mission');
        await s.slot();
        await shot('accepted');
        for (const name of ['Button:Okay', 'Button:OK']) {
            if ((await s.stage(`^${name}$`)).length > 0) { await s.click(name); }
        }
        await s.slot();
        if (await s.kind() === 'landed') { await s.press('Escape'); }
        await s.slot();
        await s.press('KeyO');
        await s.slot();
        await s.click('Fuel Tank');
        await s.slot();
        await s.press('KeyB');
        await s.mark('purchase');
        await s.slot();
        await shot('bought');
        await s.press('Escape');
        await s.slot();
        await s.press('KeyT');
        await s.slot();
        await s.click('Button:No');
        await s.slot();
        await s.press('KeyB');
        await s.slot();
        await shot('traded');
        await s.press('Escape');
        await s.slot();
        await leave();
        await land('nova:129');
        await shot('moon');
        await leave();
        await shot('left');
    } },

    /** Flies a mission to its end and is paid, then trades the ship for another
     * and flies that. */
    errand: { seed: 59011, query: '&system=nova:128&ship=nova:130&twice', async play(s, shot) {
        const { page } = s;
        const pilot = async () => {
            await page.evaluate(() => window.novaSaveNow());
            return JSON.parse((await records(page))['novajs:save']).data;
        };
        const land = async stellar => {
            await page.evaluate(id => window.novaAutopilot.navigateTo(`planet ${id}`), stellar);
            await s.after('removeEntity', 1);
        };
        const leave = async () => {
            await s.click('Button:Leave');
            await s.asks('addEntity');
            await s.after('addEntity', 1);
        };
        await land('nova:128');
        await s.press('KeyN');
        await s.slot();
        await s.press('KeyA');
        await s.slot();
        await s.click('Button:Okay');
        await s.slot();
        if (await s.kind() === 'landed') { await s.press('Escape'); }
        await s.slot();
        const before = await pilot();
        await leave();
        await land('nova:129');
        await shot('there');
        await leave();
        await land('nova:128');
        // Its end is told, and the pay is in the pilot's hands.
        await s.mark('pay');
        await shot('paid');
        await s.click('Button:Okay');
        await s.slot();
        const after = await pilot();
        check(before.missions.length === 1 && after.missions.length === 0 && after.credits > before.credits,
            `${s.name}: a mission is done and paid (${before.credits} to ${after.credits})`);
        await s.press('KeyS');
        await s.slot();
        // (The shipwright has a mission to give.)
        await s.click('Button:No');
        await s.slot();
        await s.click('Corsair');
        await s.slot();
        await s.press('KeyB');
        await s.slot();
        await shot('named');
        await s.mark('ship');
        await s.slot();
        await s.press('Enter');
        await s.slot();
        await shot('bought');
        await s.click('Button:Done');
        await s.slot();
        await leave();
        check((await s.ships()).find(x => x.mine).ship === 'nova:129', `${s.name}: flies the ship that it bought`);
        await s.press('KeyR');
        await s.hold(['KeyA', 'ArrowUp', 'Space'], 3);
        await shot('flies');
        await land('nova:128');
        await leave();
    } },

    /** Jumps into the raiders' system at twice the speed, and is shot at there
     * until the ship is lost and the pilot has another. */
    travel: { seed: 59011, query: '&system=nova:128&twice', async play(s, shot) {
        const { page } = s;
        await jump(s, shot, 'nova:129');
        for (let i = 0; i < 30 && !(await s.told()).some(m => /Death|Respawn/.test(m.event)); i++) {
            await s.slot(2);
        }
        await shot('lost');
        await s.slot(6);
        await shot('after');
    } },

    /** A cruiser among raiders: launches its fighters, shoots one raider down to
     * a hulk, plunders and captures it, orders its escorts about, and jumps with
     * all of them. */
    fight: { seed: 59131, query: '&system=nova:130&ship=nova:130', async play(s, shot) {
        const { page } = s, hulk = x => x.ship === 'nova:129' && x.disabled;
        await s.press('KeyR');
        await s.slot();
        for (const key of ['KeyA', 'ArrowUp', 'Space']) { await page.keyboard.down(key); }
        await s.slot();
        await s.press('KeyW');
        await page.keyboard.down('ControlLeft');
        await s.slot(3);
        await page.keyboard.up('ArrowUp');
        for (let i = 0; i < 14 && !(await s.ships()).some(hulk); i++) { await s.slot(); }
        for (const key of ['KeyA', 'Space', 'ControlLeft']) { await page.keyboard.up(key); }
        await shot('fought');
        await s.slot();
        await board(s, hulk);
        await shot('boarded');
        await s.click('Button:Capture Ship');
        await s.slot();
        await shot('captured');
        await s.click('Button:Use As Escort');
        await s.slot();
        // Its escorts hold, and come back into formation.
        await s.press('KeyV');
        await s.slot();
        await s.press('KeyC');
        await s.slot();
        await jump(s, shot, 'nova:128');
        await shot('home');
    } },

    /** Shoots raiders down to hulks: takes some of each thing there is to take,
     * of as many as that needs, and leaves the next as it is. */
    plunder: { seed: 67004, more: makeMoreData, query: '&system=nova:130&ship=nova:130', async play(s, shot) {
        const left = new Set(), hulk = x => x.ship === 'nova:129' && x.disabled && !left.has(x.uuid);
        // (It may be shot to pieces, or plundered by another, before the ship is alongside.)
        const find = async () => {
            let at;
            for (let i = 0; i < 90 && !await open(); i++) {
                const ships = await s.ships(), me = ships.find(x => x.mine), far = x => Math.hypot(x.x - me.x, x.y - me.y);
                const near = list => list.sort((a, b) => far(a) - far(b) || (a.uuid < b.uuid ? -1 : 1))[0];
                const found = near(ships.filter(hulk)), to = near(ships.filter(x => x.ship === 'nova:129' && !x.disabled));
                if (found) {
                    await board(s, x => x.uuid === found.uuid);
                    left.add(found.uuid);
                    at = undefined;
                } else if (to && `${me.uuid} ${to.uuid}` !== at) {
                    await s.page.evaluate((a, b) => window.board(a, b, 'shoot'), me.uuid, to.uuid);
                    at = `${me.uuid} ${to.uuid}`;
                }
                await s.slot();
            }
            check(await open(), `${s.name}: is aboard a hulk`);
        };
        const tons = p => p.cargo.reduce((sum, [, n]) => sum + (n.quantity ?? n), 0);
        const open = async () => {
            await s.settle();
            return (await s.stage('^Button:Abort$')).length > 0;
        };
        const taken = new Set();
        // (Any of it may set off the hulk's self-destruct, and another may be there first.)
        for (let i = 0; i < 4 && ['Credits', 'Cargo', 'Ammo'].some(what => !taken.has(what)); i++) {
            await find();
            await shot(`hulk${i}`);
            for (const what of ['Credits', 'Cargo', 'Ammo', 'Energy']) {
                if (!await open() || taken.has(what)) { continue; }
                const before = await pilotOf(s);
                await s.click(`Button:${what}`);
                if (what === 'Cargo') { await s.mark('plunder'); }
                await s.slot(2);
                const after = await pilotOf(s);
                if (what === 'Energy' || after.credits > before.credits || tons(after) > tons(before)
                    || what === 'Ammo' && JSON.stringify(after.outfits) !== JSON.stringify(before.outfits)) { taken.add(what); }
            }
            await shot(`taken${i}`);
            if (await open()) { await s.click('Button:Abort'); }
            await s.slot();
        }
        check(['Credits', 'Cargo', 'Ammo'].every(what => taken.has(what)), `${s.name}: took ${[...taken].join(', ')}`);
        await find();
        await shot('another');
        // (Not earlier: there is a bounty on those shot on the way.)
        const before = await pilotOf(s);
        await s.click('Button:Abort');
        await s.slot();
        const after = await pilotOf(s);
        check(after.credits === before.credits && tons(after) === tons(before), `${s.name}: gave it up, and has nothing of it`);
        await s.hold(['ArrowUp'], 2);
    } },

    /** Sends its own fighters out and calls them back into the bay, loses one,
     * and lands with what is left outside. */
    bay: { seed: 67012, query: '&system=nova:128&ship=nova:130&twice', async play(s, shot) {
        const out = async () => (await s.ships()).filter(x => !x.mine && x.ship === 'nova:128' && x.owner === me).length;
        const me = await s.page.evaluate(() => window.communicator.uuid);
        const inBay = async () => Object.fromEntries((await pilotOf(s)).outfits)['nova:139'] ?? 0;
        const launch = n => hold(s, ['ControlLeft'], () => slots(s, 8, async () => await out() >= n));
        const recall = async () => {
            await hold(s, ['AltLeft', 'KeyC'], () => s.slot());
            return slots(s, 40, async () => await out() === 0);
        };
        await s.press('KeyW');
        await s.slot();
        await launch(2);
        check(await out() === 2, `${s.name}: both fighters are out`);
        await shot('out');
        check(await recall(), `${s.name}: both came back`);
        await s.mark('back');
        await shot('back');
        await launch(2);
        check(await out() === 2, `${s.name}: and start again`);
        await s.page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:128'));
        await s.after('removeEntity', 1);
        await shot('landed');
        const landed = await inBay();
        await s.click('Button:Leave');
        await s.asks('addEntity');
        await s.after('addEntity', 1);
        await launch(2);
        console.log(`${s.name}: landed with two outside, ${landed} in the bay then, ${await out()} out again after it`);
        await shot('left');
        check(await recall() && await inBay() === 2, `${s.name}: both are in the bay before the jump`);
        await jump(s, shot, 'nova:129');
        await launch(2);
        const before = await out();
        await s.press('KeyR');
        await s.slot();
        await s.press('KeyF');
        const lost = await slots(s, 40, async () => await out() < before);
        check(lost && before > 0, `${s.name}: ${before} fight, and one is lost`);
        await shot('lost');
        await recall();
        console.log(`${s.name}: ${await inBay()} in the bay at last`);
    } },

    /** Breaks rocks, and scoops up what comes out. */
    mine: { seed: 67021, more: makeMoreData, query: '&system=nova:130&ship=nova:130', async play(s, shot) {
        const tons = async () => (await pilotOf(s)).cargo.reduce((sum, [, n]) => sum + (n.quantity ?? n), 0);
        const nearest = async box => {
            const me = (await s.ships()).find(x => x.mine);
            return (await s.rocks()).filter(x => (x.holds !== undefined) === box).sort((a, b) =>
                Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y) || (a.uuid < b.uuid ? -1 : 1))[0];
        };
        const go = async (to, what) => {
            const me = (await s.ships()).find(x => x.mine);
            await s.page.evaluate((a, b, what) => window.board(a, b, what), me.uuid, to.uuid, what);
            await s.after('alongside', 1, undefined, 60000);
            await s.settle();
        };
        // (Raiders may come and take it again.)
        let scooped = 0;
        for (let i = 0; i < 2; i++) {
            await s.settle();
            await go(await nearest(false), 'shoot');
            await s.mark('broken');
            // (Who takes the room anew is then where the room is, which may be slots on.)
            await s.slot(4);
            await shot(`broken${i}`);
            await s.settle();
            for (let n = 0, box; n < 3 && (box = await nearest(true)); n++) {
                const before = await tons();
                await go(box, 'reach');
                scooped += Math.max(0, await tons() - before);
            }
            await shot(`scooped${i}`);
        }
        check(scooped > 0, `${s.name}: ${scooped} tons out of the rocks`);
    } },

    /** Cloaks and uncloaks, in the sight of another player on the standard engine. */
    cloak: { seed: 67031, query: '&system=nova:132&ship=nova:131', async play(s, shot, server) {
        const LATER = 1200;
        const other = await drivenSession(browser, server, { engine: '', player: 1, query: '&system=nova:132',
            worker: await drivenWorker({ first: LATER }) });
        const comes = other.enter();
        await s.hold(['ArrowUp'], 1);
        await s.slot(LATER / GRID + 2 - s.at);
        await comes;
        const both = async (n = 1) => { await Promise.all([s, other].map(x => x.slot(n))); };
        await both(s.at < other.at ? 0 : 1);
        other.at = s.at;
        const seen = async x => {
            await Promise.all([s.settle(), other.settle()]);
            return x.page.evaluate(uuid => {
                const entity = window.displayWorld.entities.get(uuid);
                const c = new Map([...entity?.components ?? []].map(([k, v]) => [k.name, v]));
                return { there: !!entity, cloaked: !!c.get('CloakActiveComponent')?.active };
            }, (await s.ships()).find(x => x.mine)?.uuid);
        };
        for (let i = 0; i < 5; i++) {
            const [mine, others] = [await seen(s), await seen(other)];
            check(mine.cloaked === (i % 2 === 1) && others.cloaked === mine.cloaked && others.there,
                `${s.name}: ${i % 2 ? 'cloaked' : 'in sight'}, for itself and for the other player`);
            if (OUT) { await other.page.screenshot({ path: path.join(OUT, `cloak_${s.name.replace('/', '-')}_other${i}.png`) }); }
            if (i === 4) { break; }
            await s.press('KeyU');
            await both();
            // (Cloaked, and not on the tick of the key, which would be let go later for it.)
            if (i === 2) { await s.mark('cloak'); }
            await both();
            await Promise.all([s.page.keyboard.down('ArrowLeft'), other.page.keyboard.down('ArrowUp')]);
            await both(2);
            await Promise.all([s.page.keyboard.up('ArrowLeft'), other.page.keyboard.up('ArrowUp')]);
            await both(2);
        }
        const [ok, what] = sameRoom(await s.told(), await other.told());
        check(ok, `${s.name}: ${what}`);
        check((await other.page.evaluate(() => window.novaSim.status())).desyncCount === 0 && other.page.errors.length === 0, `${s.name}: no desync for the other`);
        await other.page.evaluate(() => window.gate(Infinity));
        await other.page.browserContext().close();
    } },

    /** A ship without inertia, drawn from a 3D model as the raiders, their
     * missiles and the port are: shoots a raider down to a hulk, takes the room
     * anew, burns, cruises, stops and jumps. What they are drawn from is the
     * same with every engine, and the glow of each is what its speed is worth. */
    models: { seed: 71001, more: makeModelData, size: { width: 640, height: 480 }, query: '&system=nova:130&ship=nova:131', async play(s, shot) {
        const { page } = s, seen = s.seen = {};
        const look = async at => {
            const { tick, what: ships } = await s.exactly(drawnFrom);
            seen[at] = { tick, ships };
            const wrong = ships.filter(x => x.ship !== 'nova:128' && x.ship !== 'nova:130' && !(x.free && x.model && Math.abs(x.glow - x.worth) < 1e-3));
            check(ships.length > 0 && wrong.length === 0, `${s.name}: ${at}: each of ${ships.length} ships is drawn from its model, its glow by its speed${
                wrong.length ? `: ${JSON.stringify(wrong)}` : ''}`);
            // (A look takes long, and the drawing by software all along.)
            await s.slot(3);
            return ships.find(x => x.mine);
        };
        await page.waitForFunction(() => window.novaModels?.()?.stats().loaded.length >= 2, { timeout: 20000 });
        const still = await look('still');
        // (The nearest that is hostile, and the missiles.)
        await s.press('KeyR', 'KeyW');
        await s.slot();
        await page.keyboard.down('ControlLeft');
        const raider = x => x.ship === 'nova:129' && x.disabled;
        for (let i = 0; i < 20 && !(await s.ships()).some(raider); i++) { await s.slot(2); }
        await page.keyboard.up('ControlLeft');
        await s.slot();
        await look('disabled');
        await shot('disabled');
        check(seen.disabled.ships.some(x => x.disabled && x.glow === 0 && x.worth === 0), `${s.name}: a disabled one is dark`);
        // All of the room once more, as one who comes late gets it.
        await s.resync();
        await look('anew');
        await s.hold(['ArrowUp'], 2);
        await s.slot();
        const cruise = await look('cruising');
        await s.hold(['ArrowDown'], 2);
        await s.slot();
        const stopped = await look('stopped');
        // (A velocity that is late is the fault then, and is found in the comparison.)
        check(s.stale === 'velocity' || still?.glow === 0 && cruise?.glow > 0.9 && !cruise.accelerating && stopped?.glow === 0,
            `${s.name}: its own is dark at rest, lit while it cruises and dark again`);
        await jump(s, shot, 'nova:128');
        await s.slot(3);
        await look('there');
        const stats = await page.evaluate(() => window.novaModels().stats());
        check(stats.failedOrLoading.length === 0 && stats.drawn > 0, `${s.name}: models drawn: ${JSON.stringify(stats)}`);
    } },

    /** Hires an escort, and takes it along through a hypergate and a wormhole. */
    gates: { seed: 59011, query: '&system=nova:128&ship=nova:130&twice', async play(s, shot) {
        const to = stellar => s.page.evaluate(id => window.novaAutopilot.navigateTo(`planet ${id}`), stellar);
        await to('nova:128');
        await s.after('removeEntity', 1);
        // (The first click on it is lost to the bar, on every engine.)
        for (const [i, button] of ['Button:Bar', 'Button:Hire Escort', 'Button:Hire Escort', 'Corsair',
            'Button:Hire Escort'].entries()) {
            await s.click(button);
            await s.slot();
            await shot(`bar${i}`);
        }
        await s.press('Escape');
        await s.slot();
        await s.click('Button:Leave');
        await s.asks('addEntity');
        await s.after('addEntity', 1);
        await shot('hired');
        await jump(s, shot, 'nova:129');
        await to('nova:130');
        await s.after('removeEntity', 1);
        await s.press('Tab');
        await s.slot();
        await s.click('Button:Done');
        await s.after('addEntity', 1, 'nova:131');
        await shot('through_the_gate');
        await to('nova:136');
        await s.after('addEntity', 1, 'nova:130');
        await shot('through_the_wormhole');
        await s.slot(3);
    } },

    /** Makes a pilot to export: with a mission, a hired escort and a history. */
    veteran: { seed: 59011, query: '&system=nova:128&ship=nova:130&twice', async play(s, shot) {
        const land = async () => {
            await s.page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:128'));
            await s.after('removeEntity', 1);
        };
        const leave = async () => {
            await s.click('Button:Leave');
            await s.asks('addEntity');
            await s.after('addEntity', 1);
        };
        await land();
        await s.press('KeyN');
        await s.slot();
        await s.press('KeyA');
        await s.slot();
        await s.click('Button:Okay');
        await s.slot();
        if (await s.kind() === 'landed') { await s.press('Escape'); }
        await s.slot();
        // (The first click on it is lost to the bar, on every engine.)
        for (const button of ['Button:Bar', 'Button:Hire Escort', 'Button:Hire Escort', 'Corsair', 'Button:Hire Escort']) {
            await s.click(button);
            await s.slot();
        }
        await s.press('Escape');
        await s.slot();
        await leave();
        await jump(s, shot, 'nova:129');
        await s.slot(2);
    } },

    /** Boards a wreck, which has a mission to give, and takes it in flight. */
    wreck: { seed: 59127, query: '&system=nova:130&ship=nova:130', async play(s, shot) {
        await board(s, x => x.name === 'Hollow Wreck');
        await shot('wreck');
        await s.click('Button:Yes');
        await s.slot();
        await s.click('Button:Okay');
        await s.slot();
        await shot('accepted');
        await s.hold(['ArrowUp', 'Space'], 2);
        // Out of sight, the game goes on.
        const played = await s.hidden(6);
        check(played >= 4, `${s.name}: a hidden page plays on (${played} checkpoints in 6 s)`);
        await shot('seen_again');
    } },

    /** The line is cut in flight, twice; with an engine that breaks down
     * (@cut) it does so while there is none. (On no grid: the sessions are not
     * compared with each other.) */
    cut: { seed: 59011, query: '&system=nova:128&ship=nova:130', grid: 0, proxy: true, async play(s, shot, server, proxy) {
        const { page } = s;
        const pilot = async () => {
            await page.evaluate(() => window.novaSaveNow());
            const { ship, credits, cargo, outfits, missions, escorts } = JSON.parse((await records(page))['novajs:save']).data;
            return JSON.stringify({ uuid: (await s.ships()).find(x => x.mine)?.uuid, ship, credits, cargo, outfits, missions, escorts: escorts?.length });
        };
        const before = await pilot();
        for (let i = 0; i < 2; i++) {
            await page.keyboard.down('ArrowUp');
            await wait(1500);
            proxy.drop();
            await wait(100);
            await s.mark('cut');
            await wait(400);
            await shot(`cut${i}`);
            await page.waitForFunction(i => window.told.filter(m => m.resynced !== undefined).length > i, { timeout: 25000 }, i);
            const [from, to] = await playsOn(page, 120) ?? [];
            check(to > from, `${s.name}: plays on after cut ${i + 1}, from tick ${from} to ${to}`);
            await page.keyboard.up('ArrowUp');
        }
        const after = await pilot();
        check(before === after, `${s.name}: the same ship, credits, cargo, outfits and missions${before === after ? '' : `: ${before} / ${after}`}`);
    } },

    /** Changes of system at their worst: the next jump is asked for, over and
     * over, while one is under way; the room is taken anew as the ship leaves;
     * the line is cut as it arrives, and as it leaves. (On no grid, as `cut`.) */
    hops: { seed: 59011, query: '&system=nova:130&ship=nova:130&twice', grid: 0, proxy: true, async play(s, shot, server, proxy) {
        const { page } = s;
        const { pilot, fly, on } = traveller(s);
        await wait(1000);
        const before = await pilot();
        await fly(['nova:128', 'nova:129', 'nova:131']);
        await on('after three jumps in one go');
        await shot('there');
        // The room anew, in the same call that tells the page of the jump.
        await page.evaluate(() => window.resyncOn('FinishJumpEvent'));
        await fly(['nova:129']);
        const left = (await s.told()).findLast(m => m.system === 'nova:131' && (m.resync !== undefined || m.resynced !== undefined));
        check(left && !left.done, `${s.name}: the room was being taken anew as the ship left it`);
        await on('after it left in the middle of a resync');
        await fly(['nova:128'], () => proxy.drop());
        await on('after the line was cut at the change');
        await fly(['nova:130'], () => { setTimeout(() => proxy.drop(), 150); });
        await on('after the line was cut a little later');
        await shot('back');
        const after = await pilot();
        check(before === after, `${s.name}: the same ship, credits, cargo, outfits and missions${before === after ? '' : `: ${before} / ${after}`}`);
    } },

    /** Out to the title at the worst moments and straight back in, with the same
     * pilot and with another: during a jump and as it ends, and during a
     * wormhole. (On no grid, as `cut`.) */
    doors: { seed: 59011, query: '&system=nova:131&ship=nova:130&twice', grid: 0, async play(s, shot) {
        const { page } = s, { pilot: whole, at, fly, on } = traveller(s), name = s.name;
        // (The ship has another uuid each time it comes from a save.)
        const pilot = async () => JSON.stringify({ ...JSON.parse(await whole()), uuid: undefined });
        const workers = () => page.evaluate(() => window.liveWorkers);
        /** In at once, by `enter`; and the simulation is one worker's. */
        const back = async (what, enter) => {
            const atTitle = await workers();
            await enter();
            await on(what);
            const now = await workers();
            check(atTitle <= (s.engine ? 1 : 0) && now === 1, `${name}: ${atTitle} workers at the title and ${now} in the game, ${what}`);
        };
        // (As soon as the title takes it: it may still be drawn.)
        const enterShip = () => page.evaluate(() => new Promise(resolve => {
            const timer = setInterval(() => {
                const { kind } = window.novaClientState();
                if (kind === 'inSpace') { clearInterval(timer); resolve(); } else if (kind === 'title') { window.novaTitle.action.next('enterShip'); }
            }, 10);
        }));
        const same = async what => {
            const now = await pilot();
            check(now === before, `${name}: the same ship, credits, cargo, outfits and missions ${what}${now === before ? '' : `: ${before} / ${now}`}`);
        };
        // (A page that goes straight into the game has no title to go out to.)
        await page.evaluate(() => window.novaSaveNow());
        await openTitle(page, `${s.url}&twice`);
        await enterShip();
        await wait(1000);
        const before = await pilot();
        // A wormhole may be left for the title while it is passed.
        let seen = page.evaluate(() => window.escapeFrom('transit'));
        await page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:136'));
        seen = await seen;
        check(seen.includes('transit'), `${name}: out of a wormhole: ${seen}`);
        await back('after the title in a wormhole', enterShip);
        await same('after that');
        check(await at() === 'nova:131', `${name}: where it was saved, before it: ${await at()}`);
        // (Through it now: on the other side nobody shoots.)
        await page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:136'));
        for (let i = 0; i < 300 && await at() !== 'nova:130'; i++) { await wait(100); }
        await on('on the other side');
        // A jump may not: the title comes as soon as it is over. (Before the first
        // frame there is no ship to save: the pilot is where it was before the jump
        // then, on every engine.) And a second after it.
        for (const [from, first] of [['jumping', true], ['arrived', false]]) {
            const was = await at(), to = was === 'nova:130' ? 'nova:128' : 'nova:130';
            seen = page.evaluate(from => window.escapeFrom(from), from);
            await fly([to]);
            seen = await seen;
            check(String(seen) === 'inSpace,transit,inSpace,title', `${name}: out of a jump, Escape from ${from} on: ${seen}`);
            await back(`after the title from ${from} on`, enterShip);
            await same('after that');
            check(await at() === to || first && await at() === was, `${name}: from ${was} to ${to}, and now at ${await at()}`);
        }
        await shot('same');
        // And with another pilot, who finds nothing of the first.
        const last = await at() === 'nova:130' ? 'nova:128' : 'nova:130';
        seen = page.evaluate(() => window.escapeFrom('arrived'));
        await fly([last]);
        await seen;
        const [first] = await pilots(page);
        await back('with another pilot', () => newPilot(page));
        const other = (await pilots(page)).find(({ id }) => id !== first.id);
        await page.evaluate(() => window.novaSaveNow());
        const { ship } = JSON.parse((await records(page))[other.saveKey]).data;
        check(ship !== JSON.parse(before).ship && (await s.ships()).filter(x => x.mine).length === 1, `${name}: another pilot flies another ship: ${ship}`);
        await shot('another');
        await page.evaluate(() => window.escapeFrom('inSpace'));
        await back('with the first one again', async () => {
            await openPilot(page, first.id);
            await enterShip();
        });
        await same('after another pilot');
        check(await at() === last, `${name}: where it was, ${last}: ${await at()}`);
    } },

    /** Finds its own way through SYSTEMS systems of any game: with DATA=<the
     * folder of Nova Files and Plug-ins>, of that one. (Its output then tells of
     * that data: OUT and the output belong outside the repository.) HIRES=1: it
     * hires an escort in each bar. ALSO=plunder,fighters,mine: it does that too,
     * in each system (scoop: it mines once it has looked for a scoop to buy), and QUERY=<&ship=…&system=…> has it begin with what it takes
     * (at twice the speed only with &twice). */
    wander: { seed: Number(process.env.SEED ?? 59011), ...BIG_GAME, query: process.env.QUERY ?? '&twice', play: (s, shot) => wander(s, shot, {
        also: process.env.ALSO?.split(',') ?? [],
        systems: Number(process.env.SYSTEMS ?? 4), seed: Number(process.env.SEED ?? 59011), hires: !!process.env.HIRES, note: text => console.log(`${s.name}: ${text}`) }) },

    /** Where a room is made or made anew, for the engine to break down there: at
     * the start, at a resync, at a lift-off and at a jump's arrival. */
    rooms: { seed: 59011, query: '&system=nova:128&ship=nova:130&twice', async play(s, shot) {
        await s.hold(['ArrowUp', 'Space'], 2);
        await s.resync();
        await shot('again');
        await s.press('KeyR');
        await s.hold(['KeyA', 'Space'], 2);
        await s.page.evaluate(() => window.novaAutopilot.navigateTo('planet nova:128'));
        await s.after('removeEntity', 1);
        await s.click('Button:Leave');
        await s.asks('addEntity');
        await s.after('addEntity', 1);
        await s.hold(['ArrowUp', 'Space'], 2);
        await jump(s, shot, 'nova:129');
        await s.hold(['ArrowLeft', 'Space'], 2);
        await s.slot(4);
    } },

    /** No more than it takes to refuse, and what the page says of it. */
    notice: { seed: 59011, query: '&system=nova:128', async play(s, shot) {
        await shot('start');
        await s.hold(['ArrowUp', 'Space'], 2);
        await s.mark('tick');
        await s.slot(2);
        await shot('flying');
        await s.hold(['ArrowLeft', 'Space'], 2);
    } },

    /** Another player in the room, on the standard engine and a bad connection,
     * whose inputs come late: both have the same room at every checkpoint. (On no
     * grid, so that sessions cannot be compared with each other.) */
    company: { seed: 59011, query: '&system=nova:128', grid: 0, async play(s, shot, server) {
        const proxy = await delayProxy({ target: Number(new URL(server.url).port), rttMs: 300, jitterMs: 60 });
        const other = await drivenSession(browser, server, { engine: '', port: proxy.port, player: 1, query: '&system=nova:128',
            worker: await drivenWorker({ grid: 0 }) });
        await other.enter();
        for (const [mine, others] of [['ArrowLeft', 'ArrowUp'], ['ArrowUp', 'ArrowLeft'], ['Space', 'ArrowRight'],
            ['ArrowRight', 'Space'], ['ArrowUp', 'ArrowDown'], ['Space', 'ArrowUp'], ['ArrowLeft', 'Space']]) {
            await Promise.all([s.page.keyboard.down(mine), other.page.keyboard.down(others)]);
            await wait(1200);
            await Promise.all([s.page.keyboard.up(mine), other.page.keyboard.up(others)]);
            await wait(300);
        }
        await shot('company');
        // (What is a second old is settled, and its checkpoint told.)
        await wait(2500);
        const { rollbackDepth, rollbackEvents } = await s.page.evaluate(() => window.novaSim.status());
        check(rollbackEvents.rollback > 5, `${s.name}: ${rollbackEvents.rollback} rollbacks by late inputs, to ${rollbackDepth.max} ticks`);
        const [ok, what] = sameRoom(await s.told(), await other.told());
        check(ok, `${s.name}: ${what}`);
        const seen = async (one, two) => (await one.ships()).some(x => x.owner === two);
        const [me, them] = await Promise.all([s, other].map(x => x.page.evaluate(() => window.communicator.uuid)));
        check(await seen(s, them) && await seen(other, me), `${s.name}: each sees the other`);
        await other.page.browserContext().close();
        proxy.close();
    } },
};

/** 'both!trap@nova:128/addEntity.2+1' or 'rust!trap@nova:129/load_room' as the
 * plan of the worker, and the engine's name. */
function planned(name, says) {
    const [, engine, how, at] = /^([a-z]+)\d?(?:!(no|trap|faulty|stale)(?:@(.*))?)?$/.exec(name);
    if (how === 'stale') { return { engine, stale: at ?? 'velocity' }; }
    if (how === 'faulty') { return { engine, faulty: true }; }
    const [, system, tick, on, nth, after] =
        /^(?:(nova:\d+|game)\/)?(?:(\d+)|([a-zA-Z_]+)(?:\.(\d+))?(?:\+(\d+))?)$/.exec(at ?? '') ?? [];
    if (on && (on.includes('_') || ['restore', 'snapshot', 'digest'].includes(on))) {
        return { engine, refuse: { how, call: on, nth: Number(nth ?? 1), says, ...(system === 'game' ? { part: 'game' } : { system }) } };
    }
    return { engine: engine === 'ts' ? '' : engine, mark: on, refuse: how && (on
        ? { how, on, system, nth: Number(nth ?? 1), after: Number(after ?? 0), says } : { how, system, tick: Number(tick), says }) };
}

async function play(name, port, says) {
    const scenario = SCENARIOS[NAME];
    const { engine, refuse, mark, faulty, stale } = planned(name, says);
    const server = await drivenServer(work, port, Number(process.env.SEED ?? scenario.seed), { data: scenario.more ? await moreData(scenario.more) : process.env.DATA, speedGrid: scenario.speedGrid });
    const proxy = scenario.proxy && await delayProxy({ target: port, rttMs: 60 });
    const s = await drivenSession(browser, server, { engine, query: scenario.query, port: proxy?.port,
        answers: faulty ? engineAnswers(process.env.FAULTY) : {}, worker: await drivenWorker({ refuse, stale, parts: !!process.env.PARTS, ...(scenario.first ? { first: scenario.first } : {}), ...(scenario.grid === 0 ? { grid: 0 } : {}) }) });
    // (A slot of its own: it takes long.)
    const shot = async at => {
        if (OUT) { await s.page.screenshot({ path: path.join(OUT, `${NAME}_${name.replace('/', '-')}_${at}.png`) }); }
        if (scenario.grid !== 0) { await s.slot(2); }
    };
    // (Software draws it: a small one is done in time.)
    if (scenario.size) { await s.page.setViewport(scenario.size); }
    s.name = name;
    s.stale = stale;
    s.mark = async at => {
        if (at === mark) { await s.page.evaluate(() => window.refuseNow()); }
    };
    let error;
    try {
        if (process.env.PILOT) {
            await openTitle(s.page, s.url);
            console.log(`${name}: ${await importPilot(s.page, process.env.PILOT)}`);
            await s.enter(scenario.query.includes('&twice') ? '&twice' : '');
        } else {
            await s.enter();
        }
        if (process.env.DRAWS) { await s.draws(Number(process.env.DRAWS)); }
        await scenario.play(s, shot, server, proxy);
        if (scenario.grid !== 0) { await s.rest(); }
    } catch (e) {
        error = String(e.stack ?? e).slice(0, 600);
        if (OUT) { await s.page.screenshot({ path: path.join(OUT, `${NAME}_${name.replace('/', '-')}_failed.png`) }); }
    }
    const status = await s.page.evaluate(() => window.novaSim.status());
    await s.page.evaluate(() => window.novaSaveNow?.());
    const saved = await records(s.page);
    // (An imported pilot's keys have its id, which is another each time.)
    const mine = await s.page.evaluate(() => {
        const { pilots, activeId } = JSON.parse(localStorage.getItem('novajs:pilots') ?? '{"pilots":[]}');
        return pilots.find(({ id }) => id === activeId)?.saveKey;
    });
    for (const key of Object.keys(saved).filter(key => mine !== 'novajs:save' && key.startsWith(mine))) {
        saved[key.replace(mine, 'novajs:save')] = saved[key];
        delete saved[key];
    }
    const result = { name, refuse: refuse ?? faulty, stale, error, status, saved, seen: s.seen, told: await s.told(), said: await words(s.page), workers: await s.page.evaluate(() => window.simulationWorkers),
        frames: await s.page.evaluate(() => window.frames_),
        errors: s.page.errors, complaints: s.complaints, log: server.log(), incidents: incidents(server) };
    if (process.env.EXPORT && port === PORT) {
        await openTitle(s.page, s.url);
        await exportPilot(s.page, process.env.EXPORT);
    }
    await s.page.browserContext().close();
    proxy?.close();
    await server.stop();
    return result;
}

if (OUT) { fs.mkdirSync(OUT, { recursive: true }); }
const browser = await launch(work);
const engines = (process.env.ENGINES ?? 'ts,rust,both').split(',');
const says = process.env.SAYS?.split('|') ?? [undefined];
const results = await Promise.all(engines.map((name, i) =>
    play(name, PORT + i, says[i % says.length])));
await browser.close();
for (const r of results) {
    if (OUT) { fs.writeFileSync(path.join(OUT, `${NAME}_${r.name.replace('/', '-')}.json`), JSON.stringify(r, null, 1)); }
    check(!r.error, `${r.name}: played to its end${r.error ? `: ${r.error}` : ''}`);
    const gated = r.told.reduce((sum, m) => sum + (m.gated ?? 0), 0);
    check(!r.told.some(m => m.retimed), `${r.name}: the server moved no input to a later tick (else this computer was too busy)`);
    if (gated > 0) { console.log(`${r.name}: waited ${gated} ms for the script`); }
    const plays = { ts: undefined, rust: 'Rust engine', both: 'Rust engine, compared with the standard one' }[r.name.replace(/\d?(!stale.*)?$/, '')];
    if (r.refuse) {
        const cost = hitch(r);
        // (Nothing has to be made again of a room that was not there yet.)
        check((cost?.again !== undefined || /^load_/.test(cost?.call)) && /^Standard engine/.test(r.said.label), `${r.name}: gave up, and the standard engine plays`);
        console.log(r.name, 'hitch', cost, r.refuse === true ? r.said.notice : '');
    } else {
        check(r.said.label === plays && r.said.notice === undefined,
            `${r.name}: still on that engine${r.said.notice ? `: ${r.said.notice}` : ''}`);
        // The standard engine has a worker for each system, the other one for all.
        const systems = r.told.filter((m, i, all) => m.system && m.system !== all.findLast((x, j) => j < i && x.system)?.system).length;
        // (Each entry from the title has new ones.)
        if (NAME !== 'doors') { check(r.workers === (plays ? 1 : systems), `${r.name}: ${systems} systems in ${r.workers} workers`); }
    }
    // (What the page was fetching as the line was cut.)
    const errors = r.errors.filter(text => !(SCENARIOS[NAME].proxy && /Failed to fetch$/.test(text)));
    check(errors.length === 0, `${r.name}: no errors on the page: ${errors.join('; ')}`);
    check(r.incidents.length === 0 && r.status.desyncCount === 0, `${r.name}: no incident on the server`);
    console.log(r.name, r.said, r.status.rollbackEvents);
}
for (const r of SCENARIOS[NAME].grid === 0 ? [] : results.slice(1)) {
    for (const [ok, what] of compare(results[0], r)) { check(ok, `${r.name}: ${what}`); }
    const unlike = [];
    for (const [at, { tick, ships }] of Object.entries(results[0].seen ?? {})) {
        const other = r.seen?.[at], one = ships.find((x, i) => !alike(x, other?.ships[i]));
        const same = !one && other?.tick === tick && other.ships.length === ships.length;
        const what = `${at}: the ${ships.length} ships are drawn from the same at tick ${tick}${same ? ''
            : `: ${other?.tick}: ${JSON.stringify(one)} and ${JSON.stringify(other?.ships.find(x => x.uuid === one?.uuid))}`}`;
        if (!same) { unlike.push(what); }
        if (!r.stale) { check(same, `${r.name}: ${what}`); }
    }
    if (r.stale) { check(unlike.length > 0, `${r.name}: the fault is found: ${unlike.join('; ')}`); }
}
console.log(failures.length ? `${failures.length} FAILED` : 'ALL PASSED');
process.exit(failures.length ? 1 : 0);
