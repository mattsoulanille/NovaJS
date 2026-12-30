// What a pilot does in a session, by the client's own keys and dialogs: browser_sessions.mjs and real_sessions.mjs are made of it. (`hire` alone is a lever of the page's.)
import { newPilot, wait } from './browser_play.mjs';
import { editPilotSave } from '../../packages/nova/scripts/lib/pilot_save.mjs';

/** A new pilot, with outfits and money of its own (as a pilot that has played a while). */
export const beginAt = (port, dir) => async function begin(name, system, ship, outfits = [], credits = 500000) {
    const p = await newPilot(name, { port, dir, seed: process.env.NOVA_RECORD_SEED });
    await p.enter({ system, ship });
    if (outfits.length) {
        await editPilotSave(p.page, `http://localhost:${port}`, save => {
            const mine = new Map(save.data.outfits);
            for (const [id, n] of outfits) mine.set(id, (mine.get(id) ?? 0) + n);
            save.data.outfits = [...mine];
            save.data.credits = credits;
        });
        await p.enter();
    }
    p.step = async (what, f) => {
        try { const r = await f(); p.say(what, r ?? ''); return r; } catch (e) {
            await p.hold().catch(() => { });
            p.say(`FAILED ${what}: ${String(e).slice(0, 200)}; ${await p.kind().catch(() => '')} ${(await p.names().catch(() => [])).join(' ').slice(0, 300)}`);
            await p.shot(`failed_${what.replace(/\W+/g, '_')}`);
        }
    };
    return p;
};

export const near = async (p, test) => {
    const { me, others } = await p.look();
    return me && others.filter(o => (!o.own || o.mission !== undefined) && test(o)).sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y))[0];
};
/** What a comm dialog has to press, each: demands and pleas first (a price opens a page of its own, with a lower one asked for, then paid). */
export const talk = async (p, only = /./) => {
    const pressed = [], open = async () => (await p.names()).filter(n => n.startsWith('Button:') && !/Close|Done|Cancel|Leave/.test(n));
    await p.tap('KeyY');
    await wait(700);
    for (const b of (await open()).filter(b => only.test(b)).sort((x, y) => /Bribe|Mercy/.test(x) - /Bribe|Mercy/.test(y)).slice(0, 5)) {
        if (!await p.click(b)) continue;
        pressed.push(b);
        for (const more of ['Button:Lower Price', 'Button:Accept Price']) if (await p.click(more)) pressed.push(more);
        const pay = (await open()).find(n => n.startsWith('Button:Pay '));
        if (pay && await p.click(pay)) pressed.push(pay);
    }
    await p.tap('Escape');
    await p.tap('Escape');
    return pressed.join(' ');
};
/** Says something to a ship. */
export const hail = async (p, test = () => true) => {
    const it = await near(p, o => !o.disabled && test(o));
    if (!it || !await p.target(it.uuid)) return 'nobody';
    return `${it.name}: ${await talk(p)}`;
};
export const hire = (p, ...ships) => p.page.evaluate(s => window.novaSpawnEscorts(s), ships);
/** Each venue's missions, and the board's first one. */
export const missions = async p => {
    const took = [];
    for (const venue of ['Button:Bar', 'Button:Mission BBS']) {
        await p.click(venue);
        for (let i = 0; i < 4; i++) {
            const b = (await p.click('Button:Yes')) ? 'Yes' : (await p.click('Button:Accept')) ? 'Accept' : (await p.click('Button:OK')) ? 'OK' : undefined;
            if (!b) break;
            took.push(b);
        }
        await p.offers();
        await p.tap('Escape');
        await wait(400);
    }
    return took.join(' ');
};
/** Takes what a boarded ship has, then tries to take the ship. */
export const plunder = async (p, capture) => {
    // (What fate offers aboard comes first: a mission, taken in flight.)
    await wait(800);
    const offer = (await p.names()).filter(n => n.startsWith('Button:') || /offer|popup/i.test(n));
    p.say('aboard', offer.join(' '));
    // A taken one is all there is of the boarding; behind a refused one the ship can be boarded again.
    for (let i = 0; i < 4 && await p.click(capture ? 'Button:No' : 'Button:Yes'); i++);
    await p.offers();
    await wait(1000);
    // (An offer that nothing remembers the refusal of comes again with each `b`: then the ship is not to be had.)
    for (let i = 0; capture && i < 3 && !(await p.names()).includes('Button:Capture Ship'); i++) { await p.tap('KeyB'); await wait(700); await p.offers(); }
    const buttons = (await p.names()).filter(n => n.startsWith('Button:'));
    // (Each thing taken may set the hulk to blow up: who wants the ship asks for it first.)
    if (typeof capture !== 'string') for (const b of buttons) if (/Cargo|Credits|Ammo|Energy/.test(b)) await p.click(b);
    if (capture) for (let i = 0; i < 6 && (await p.look()).me?.boarding; i++) {
        if (!await p.click('Button:Capture Ship')) break;
        await p.click(capture === 'ship' ? 'Button:Use As My Ship' : 'Button:Use As Escort');
        // (Its new name: OK takes the one proposed. Escape would let the prize go.)
        if (capture === 'ship') { await p.click('Button:OK'); await wait(500); }
    }
    const after = await p.names();
    await p.offers();
    for (const b of ['Button:Abort', 'Button:Done']) await p.click(b);
    await p.tap('Escape');
    return `${buttons.join(' ')} -> ${after.join(' ')}`;
};
export const missionShips = async p => {
    const s = (await p.look()).others.filter(o => o.mission !== undefined);
    if (!s.length) throw new Error('no ship of a mission');
    return s.map(o => o.name).join(', ');
};
export const hunt = async (p, test, capture = false) => {
    let it = await near(p, o => o.disabled && test(o));
    if (!it) {
        it = await near(p, o => !o.player && test(o));
        if (!it || !await p.target(it.uuid)) return 'nobody to hunt';
        const end = await p.fight(it.uuid, 60);
        if (end !== 'disabled') return `${it.name} ${end}`;
    }
    const r = await p.board(it.uuid);
    return `${it.name}: ${r}${r === 'boarded' ? ` ${await plunder(p, capture)}` : ''}`;
};
/** Launches a fighter: its uuid. (The bay is one of the secondary wëaps.) */
export const launch = async p => {
    const own = async () => (await p.look()).others.filter(o => o.own && !o.player).map(o => o.uuid), before = new Set(await own());
    for (let i = 0; i < 8; i++) {
        await p.tap('KeyW');
        await p.tap('ControlLeft', 500);
        await wait(500);
        const [out] = (await own()).filter(u => !before.has(u) && u.includes(':bay:'));
        if (out) return out;
    }
    throw new Error('no fighter comes out');
};
/** All home: until that fighter is aboard. */
export const recall = async (p, fighter) => {
    await p.tap('KeyC', 80, 'AltLeft');
    for (let i = 0; i < 100; i++) { if (!(await p.look()).others.some(o => o.uuid === fighter)) return 'aboard'; await wait(300); }
    throw new Error('still out');
};
