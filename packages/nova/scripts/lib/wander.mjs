/**
 * A pilot's evening for a game that the script knows nothing of: in every
 * system it shoots at who is there, lands, takes what the mission computer has,
 * buys what it can, trades, and jumps on to the next one.
 *
 * What it does next depends on what it sees, so it looks only where a slot ends
 * and the worker waits for it (`settle`): then every engine shows it the same.
 */

import { wait } from './rust_switch.mjs';

/** What closes a dialog, the best first. */
const ANSWERS = ['Accept', 'Yes', 'Okay', 'OK', 'Close Channel', 'Done', 'No', 'Cancel'];
const VENUES = /^(MissionBoard-.*|Outfitter|Shipyard|TradeCenter)$/;

/** What a pilot does, one thing at a time. */
export function explorer(s, note = () => { }, seed = 0, hires = false) {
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
            for (const tile of (await s.stage('^ItemTileCaption$')).slice(0, 6)) {
                await page.mouse.click(tile.x, tile.y);
                await s.press('KeyB');
                await next();
                await answer();
            }
        });
        await visit('Trade Center', 'KeyT', async () => {
            await answer();
            await s.press('KeyB', 'ArrowDown', 'KeyB', 'KeyS');
            await next();
        });
        if (facilities.includes('Button:Recharge')) { await s.click('Button:Recharge'); }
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
        await page.waitForFunction(() => window.novaStarmap?.systemGraph, { timeout: 10000 });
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

    return { answer, shoot, land, ashore, jump, alive, next };
}

export async function wander(s, shot, { systems = 4, fight = 6, seed = 0, hires = false, note = () => { } } = {}) {
    const { answer, shoot, land, ashore, jump, alive } = explorer(s, note, seed, hires);
    for (let i = 0; i < systems; i++) {
        if (i > 0) { await jump(); }
        note(`system ${i + 1}`);
        await answer();
        await shoot(fight);
        await shot(`system${i + 1}`);
        await alive();
        if (await land()) {
            note('landed');
            await shot(`landed${i + 1}`);
            await s.settle();
            await ashore();
            note('left');
        }
    }
}
