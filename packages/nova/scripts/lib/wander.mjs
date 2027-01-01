/**
 * A pilot's evening for a game that the script knows nothing of: in every
 * system it shoots at who is there, lands, takes what the mission computer has,
 * buys what it can, trades, and jumps on to the next one.
 *
 * What it does next depends on what it sees, so it looks only where a slot ends
 * and the worker waits for it (`settle`): then every engine shows it the same.
 */

import { records, wait, words } from './rust_switch.mjs';

/** What closes a dialog, the best first. */
const ANSWERS = ['Accept', 'Yes', 'Okay', 'OK', 'Close Channel', 'Done', 'No', 'Cancel'];
const VENUES = /^(MissionBoard-.*|Outfitter|Shipyard|TradeCenter)$/;

/** What a pilot does, one thing at a time. */
export function explorer(s, note = () => { }, seed = 0, hires = false, scoops = false) {
    const { page } = s;
    const names = async pattern => (await s.stage(pattern)).map(node => node.name);
    /** Of the player's ship, or undefined while there is none. */
    const me = async () => (await s.ships()).find(ship => ship.mine);
    const did = what => page.evaluate(what => window.told.some((m, i) => i >= (window.seen ?? 0)
        && m.record?.inputs.some(input => input.kind === what)), what);
    const next = async (slots = 1) => {
        await s.slot(slots);
        await s.settle();
    };

    /** Answers what is asked, if anything is; whether it was. (A shop's own
     * buttons are no answers.) */
    async function answer() {
        for (let i = 0; i < 6; i++) {
            const buttons = (await s.stage('^Button:')).filter(({ on }) => !VENUES.test(on ?? '')).map(({ name }) => name);
            const given = ANSWERS.find(name => buttons.includes(`Button:${name}`));
            if (!given) { return i > 0; }
            await s.click(`Button:${given}`);
            note(`answered ${given}`);
            await next();
        }
        return true;
    }
    /** By the shop's own button: Escape, too much of it, lifts off. */
    async function close() {
        for (let i = 0; i < 6; i++) {
            await answer();
            const [button] = (await s.stage('^Button:(Done|Leave)$')).filter(({ on }) => VENUES.test(on ?? ''));
            if (!button) { return; }
            await page.mouse.click(button.x, button.y);
            await next();
        }
    }

    async function shoot(slots) {
        await s.press('KeyR');
        await next();
        const keys = ['KeyA', 'ArrowUp', 'Space', 'ControlLeft'];
        for (const key of keys) { await page.keyboard.down(key); }
        for (let i = 0; i < slots; i++) {
            await next();
            if (i % 3 === 2) { await s.press('KeyR'); }
        }
        for (const key of keys) { await page.keyboard.up(key); }
        await next();
    }

    /** Whether the helm has said that it is. */
    const there = () => page.evaluate(() => {
        const at = window.told.findIndex((m, i) => i >= (window.seen ?? 0) && m.event === 'alongside');
        if (at >= 0) { window.seen = at + 1; }
        return at >= 0;
    });
    /** The helm to nothing, which is there at once. */
    async function halt() {
        const ship = await me();
        if (!ship) { return; }
        await page.evaluate(ship => window.board(ship, '', 'reach'), ship.uuid);
        await next();
        await there();
    }
    /** Flies to it, and boards it or does `what` else the session's helm knows. */
    const goes = async (to, what, slots = 1) => {
        const ship = await me();
        if (!ship) { return; }
        // (What it shot at before may have been gone at last, which it has said too.)
        while (await there()) { }
        await page.evaluate((ship, to, what) => window.board(ship, to, what), ship.uuid, to, what);
        for (let i = 0; i < 40; i++) {
            await next();
            if (await there()) { return next(slots); }
            await answer();
        }
        // (Too fast for it.)
        note('did not get there');
        await halt();
        await next(slots);
    };
    const near = (list, at) => list.sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y)
        || (a.uuid < b.uuid ? -1 : 1))[0];

    /** Shoots at the nearest until one is disabled, and takes what that has. */
    async function plunder(most = 60) {
        // (A wreck that was there before has nobody aboard, and nothing.)
        const done = new Set((await s.ships()).filter(ship => ship.disabled).map(ship => ship.uuid));
        let prey;
        for (let hulks = 0, i = 0; hulks < 2 && i < most; i++) {
            const at = await me(), others = (await s.ships()).filter(ship => !ship.mine && ship.owner !== at?.owner && !done.has(ship.uuid));
            if (!at || others.length === 0) {
                await next();
                continue;
            }
            const hulk = near(others.filter(ship => ship.disabled), at);
            if (!hulk) {
                const to = near(others, at);
                // (By another ship, should it have lost the one that it had.)
                if (`${at.uuid} ${to.uuid}` !== prey) { await page.evaluate((ship, to) => window.board(ship, to, 'shoot'), at.uuid, to.uuid); }
                prey = `${at.uuid} ${to.uuid}`;
                await next();
                await answer();
                continue;
            }
            prey = undefined;
            hulks++;
            done.add(hulk.uuid);
            note('a hulk');
            await goes(hulk.uuid, 'board');
            const has = async name => (await names(`^Button:${name}$`)).length > 0;
            if (!await has('Abort')) { note(`not aboard: ${(await words(page)).line}`); }
            for (const what of ['Credits', 'Cargo', 'Ammo', 'Energy']) {
                if (!await has('Abort') || !await has(what)) { continue; }
                await s.click(`Button:${what}`);
                note(`asked for ${what}`);
                await next();
            }
            if (await has('Abort')) { await s.click('Button:Abort'); }
            await next();
        }
        await halt();
    }

    /** Sends out the ships of its own bays, whichever weapon that is, and calls
     * them back, and once more. */
    async function fighters() {
        const ours = (await me())?.owner;
        const out = async () => (await s.ships()).filter(ship => !ship.mine && ship.owner === ours).length;
        const before = await out();
        const fire = async () => {
            await s.hold(['ControlLeft'], 2);
            await s.settle();
        };
        for (let i = 0; i < 12 && await out() === before; i++) {
            await s.press('KeyW');
            await next();
            await fire();
        }
        for (let round = 0; round < 2 && await out() > before; round++) {
            note(`${await out() - before} out`);
            await page.keyboard.down('AltLeft');
            await page.keyboard.down('KeyC');
            await next();
            await page.keyboard.up('KeyC');
            await page.keyboard.up('AltLeft');
            for (let i = 0; i < 30 && await out() > before; i++) { await next(); }
            note(`${await out() - before} still out after the recall`);
            await fire();
        }
    }

    /** Breaks the nearest rock and goes for what comes out of it. */
    async function mine(most = 2, enough = Infinity) {
        const rocks = async boxes => {
            const at = await me();
            return at && near((await s.rocks()).filter(({ holds }) => (holds !== undefined) === boxes), at);
        };
        for (let i = 0; i < most; i++) {
            const rock = await rocks(false);
            if (!rock) {
                note('no rock');
                return;
            }
            await goes(rock.uuid, 'shoot');
            const before = await tons();
            for (let n = 0, box; n < 3 && (box = await rocks(true)); n++) {
                note('goes for a box');
                await goes(box.uuid, 'reach');
            }
            if (await tons() > before) {
                note('scooped something up');
                if (--enough <= 0) { return; }
            }
        }
    }

    /** Lands for a scoop, where it has none and there is one, and goes mining with it. */
    async function scoop() {
        if (await land()) { await ashore(); }
        await alive();
        note(await hasScoop(await allScoops()) ? 'has a scoop' : 'has no scoop');
        // (Many a rock holds nothing.)
        await mine(8, 1);
    }

    /** Whether it got down. */
    async function land() {
        const at = await page.evaluate(() => window.where());
        const stellars = await s.stellars();
        const [to] = !at ? [] : stellars.filter(p => p.lands).sort((a, b) =>
            Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y) || (a.uuid < b.uuid ? -1 : 1));
        if (!at || !to) {
            note(at ? 'nowhere to land' : 'no ship to land');
            return false;
        }
        await page.evaluate(uuid => window.novaAutopilot.navigateTo(uuid), to.uuid);
        for (let i = 0; i < 45; i++) {
            await next();
            if (await did('removeEntity')) {
                await s.after('removeEntity', 1);
                await s.settle();
                return true;
            }
            await answer();
        }
        note('did not get down');
        return false;
    }

    /** What the pilot has, as it is saved. */
    async function saved() {
        await page.evaluate(() => window.novaSaveNow());
        const pilot = Object.entries(await records(page)).find(([key]) => /save$/.test(key));
        return pilot && JSON.parse(pilot[1]).data;
    }
    const tons = async () => (await saved())?.cargo.reduce((sum, [, n]) => sum + (n.quantity ?? n), 0) ?? 0;
    /** What of this game scoops up what comes out of a rock: { id, name } each. */
    const allScoops = () => page.evaluate(async () => {
        const { ids, data } = window.simulationGameData, found = [];
        for (const id of (await ids).Outfit) {
            const outfit = await data.Outfit.get(id).catch(() => undefined);
            if (outfit?.miningScoop) { found.push({ id, name: outfit.name }); }
        }
        return found;
    });
    const plainName = name => name.replace(/\s+/g, ' ').trim().toLowerCase();

    const hasScoop = async all => (await saved())?.outfits.some(([id]) => all.some(one => one.id === id));

    /** In the outfitter: looks the whole list through for one, and buys it. */
    async function buyScoop() {
        const wanted = await allScoops();
        if (wanted.length === 0 || await hasScoop(wanted)) { return; }
        for (let screen = 0, before; screen < 60; screen++) {
            // (Each line of a caption is a text of its own.)
            const tiles = (await s.stage('.')).filter(({ on, text }) => on === 'ItemTileCaption' && text), now = tiles.map(({ text }) => text).join();
            if (now === before || tiles.length === 0) { break; }
            before = now;
            const tile = tiles.find(({ text }) => wanted.some(({ name }) => plainName(text) === plainName(name)));
            if (tile) {
                await page.mouse.click(tile.x, tile.y);
                await s.press('KeyB');
                await next();
                await answer();
                note('asked for a scoop');
                return;
            }
            await page.mouse.move(tiles[0].x, tiles[0].y);
            await page.mouse.wheel({ deltaY: 100 });
            await next();
        }
        note('no scoop sold here');
    }

    async function ashore() {
        await answer();
        const facilities = await names('^Button:');
        const visit = async (name, key, what) => {
            if (!facilities.includes(`Button:${name}`)) { return; }
            await s.press(key);
            await next();
            if ((await s.stage(VENUES.source)).length === 0) { return; }
            note(`in ${name}`);
            await what();
            await close();
        };
        await visit('Mission BBS', 'KeyN', async () => {
            for (let i = 0; i < 2; i++) {
                await s.press('KeyA');
                await next();
                await answer();
            }
        });
        if (hires && facilities.includes('Button:Bar')) {
            const on = async name => {
                if ((await names(`^${name}$`)).length === 0) { return; }
                await s.click(name);
                await next();
            };
            await on('Button:Bar');
            await answer();
            // (The first click on it is lost to the bar, on every engine.)
            for (let i = 0; i < 2 && (await s.stage('^ItemTileCaption$')).length === 0; i++) { await on('Button:Hire Escort'); }
            const [tile] = await s.stage('^ItemTileCaption$');
            if (tile) {
                await page.mouse.click(tile.x, tile.y);
                await next();
                await on('Button:Hire Escort');
                note('hired');
            }
            // (It closes on a hire, and stays open if that cannot be paid.)
            if ((await s.stage('^ItemTileCaption$')).length > 0) {
                await s.press('Escape');
                await next();
            }
            const [out] = (await s.stage('^Button:Leave$')).filter(button => button.on === 'Bar');
            if (out) { await page.mouse.click(out.x, out.y); }
            await next();
            await answer();
        }
        await visit('Outfitter', 'KeyO', async () => {
            if (scoops) { await buyScoop(); }
            for (const tile of (await s.stage('^ItemTileCaption$')).slice(0, 6)) {
                await page.mouse.click(tile.x, tile.y);
                await s.press('KeyB');
                await next();
                await answer();
            }
        });
        await visit('Trade Center', 'KeyT', async () => {
            await answer();
            // (Who goes mining needs the hold.)
            await s.press(...scoops ? ['KeyS', 'ArrowDown', 'KeyS'] : ['KeyB', 'ArrowDown', 'KeyB', 'KeyS']);
            await next();
        });
        // (It is not there for who has nothing left.)
        if ((await names('^Button:Recharge$')).length > 0) { await s.click('Button:Recharge'); }
        await next();
        await answer();
        await s.click('Button:Leave');
        // (Somebody may have a last word: an escort without pay.)
        await wait(500);
        if (!await answer()) { await s.asks('addEntity'); }
        await s.after('addEntity', 1);
        await s.settle();
        await answer();
    }

    /** The systems, the one that it was in last at the end. */
    const been = [];
    async function jump() {
        // (Out of the middle of the system, where no ship can jump.)
        await page.keyboard.down('ArrowUp');
        for (let i = 0; i < 40; i++) {
            const at = await page.evaluate(() => window.where());
            if (at && Math.hypot(at.x, at.y) > 1300) { break; }
            await next();
            await answer();
        }
        await page.keyboard.up('ArrowUp');
        await s.press('KeyM');
        // (`!!`: what it returns is held until the page goes, and with the map all of its system.)
        await page.waitForFunction(() => !!window.novaStarmap?.systemGraph, { timeout: 10000 });
        await next();
        const { here, there } = await page.evaluate(() => {
            const graph = window.novaStarmap.systemGraph;
            return { here: graph.currentSystemId, there: [...graph.adjacency.get(graph.currentSystemId) ?? []].map(String) };
        });
        if (!been.includes(here)) { been.push(here); }
        // (To a new one, which by the seed, or to where it was longest ago.)
        const lot = id => [...`${id} ${seed}`].reduce((hash, c) => Math.imul(hash ^ c.charCodeAt(0), 0x1000193) >>> 0, 0x811c9dc5);
        const to = there.sort((a, b) => been.indexOf(a) - been.indexOf(b) || lot(a) - lot(b))[0];
        await page.evaluate(id => window.novaStarmap.systemGraph.onClickSystem(id, false), to);
        await next();
        await s.press('Escape');
        await next();
        await page.keyboard.down('KeyJ');
        await s.after('addEntity', 2, to, 90000);
        await page.keyboard.up('KeyJ');
        await s.settle();
        if (been.includes(to)) { been.splice(been.indexOf(to), 1); }
        been.push(to);
    }
    /** (A new ship comes a while after the last one.) */
    async function alive() {
        for (let i = 0; i < 20 && !await me(); i++) { await next(); }
        await s.settle();
    }
    /** A disabled ship stays so until somebody mends or destroys it: asks all there for help.
     * Where nobody can, some ships of its own class come after twenty slots: they help, or put an end to it. */
    async function mended() {
        for (let i = 0; i < 40; i++) {
            const ships = await s.ships(), mine = ships.find(ship => ship.mine);
            if (mine && !mine.disabled) {
                if (i > 0) { note('is mended or has another ship'); }
                return true;
            }
            if (i === 10 && mine) { await page.evaluate(ships => window.spawn(ships), Array(4).fill(mine.ship)); }
            for (const { uuid } of !mine ? [] : ships.filter(ship => !ship.disabled && ship.owner !== mine.owner)) {
                await page.evaluate(target => window.give({ kind: 'hail', action: { kind: 'requestAssistance', target } }), uuid);
            }
            await next(2);
        }
        note('nobody mended it');
        return false;
    }

    return { answer, shoot, plunder, fighters, mine, scoop, land, ashore, jump, alive, mended, next };
}

export async function wander(s, shot, { systems = 4, fight = 6, seed = 0, hires = false, also = [], note = () => { } } = {}) {
    const pilot = explorer(s, note, seed, hires, also.includes('scoop')), { answer, shoot, land, ashore, jump, alive } = pilot;
    for (let i = 0; i < systems; i++) {
        if (i > 0) { await jump(); }
        note(`system ${i + 1}`);
        await answer();
        await shoot(fight);
        await shot(`system${i + 1}`);
        await alive();
        for (const what of also) {
            await pilot[what]();
            await shot(`${what}${i + 1}`);
            await alive();
            await answer();
        }
        if (await land()) {
            note('landed');
            await shot(`landed${i + 1}`);
            await s.settle();
            await ashore();
            note('left');
        }
    }
}
