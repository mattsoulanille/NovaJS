// The real client in a headless browser, on the synthetic set: what browser_sessions.mjs plays with.
// Page hooks and flying as packages/nova/scripts/*_browser.mjs use them; those scripts name stock ids.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require_ = createRequire(new URL('../../packages/nova/package.json', import.meta.url));
const puppeteer = (await import(require_.resolve('puppeteer-core'))).default;

export const wait = ms => new Promise(r => setTimeout(r, ms));
const began = performance.now();
export const say = (...a) => console.log(`[${((performance.now() - began) / 1000).toFixed(1)}s]`, ...a);

/** One browser each: a background tab is throttled. */
export async function newPilot(name, { port, dir, seed, size = [640, 480] }) {
    const profile = path.join(dir, `chrome_${name}_${process.pid}`);
    const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/chromium-browser', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        protocolTimeout: 300000, userDataDir: profile, defaultViewport: { width: size[0], height: size[1], deviceScaleFactor: 1 },
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio', `--window-size=${size}`,
            '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    // (A browser left behind goes on playing: it joins the next server on the port, and holds its rooms open.)
    process.on('exit', () => browser.process()?.kill('SIGKILL'));
    const p = new Pilot(name, browser, await browser.newPage(), port, dir);
    // The page's draws (a wormhole's end, an NPC's place) by the seed. Its clock, and with it what a session does when, it cannot fix.
    if (seed !== undefined) await p.page.evaluateOnNewDocument(from => {
        // (Other draws at each load.)
        let loads = 0;
        try { loads = Number(sessionStorage.getItem('loads') ?? 0) + 1; sessionStorage.setItem('loads', String(loads)); } catch { /* about:blank */ }
        let a = (from + Math.imul(loads, 0x9E3779B9)) >>> 0;
        Math.random = () => {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = Math.imul(a ^ (a >>> 15), a | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }, [...name].reduce((h, c) => Math.imul(h, 31) + c.charCodeAt(0) | 0, seed));
    p.page.on('pageerror', e => p.errors.push(String(e).slice(0, 300)));
    p.page.on('console', m => { if (m.type() === 'error') p.errors.push(m.text().slice(0, 300)); });
    p.close = async () => { await browser.close(); fs.rmSync(profile, { recursive: true, force: true }); };
    return p;
}

export class Pilot {
    errors = [];
    held = new Set();
    constructor(name, browser, page, port, dir) { Object.assign(this, { name, browser, page, port, dir }); }
    say(...a) { say(this.name, ...a); }
    shot(what) { return this.page.screenshot({ path: path.join(this.dir, `${this.name}_${what}.png`) }).catch(() => { }); }

    /** `fresh`: a new pilot in `system` with `ship`; else the saved one (after a reload: a reconnect). */
    async enter(fresh) {
        const q = fresh ? `?reset=1&mute=1&enter=1&system=${fresh.system}&ship=${fresh.ship}` : '?mute=1&enter=1';
        await this.page.goto(`http://localhost:${this.port}/${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await this.until(() => window.novaClientState?.().kind === 'inSpace' && window.displayWorld && window.communicator?.uuid, 120);
        await wait(1500);
        this.say('in space in', await this.system());
    }
    until(f, seconds, ...a) { return this.page.waitForFunction(f, { timeout: seconds * 1000, polling: 100 }, ...a); }
    system() { return this.page.evaluate(() => window.novaClientState?.()?.system?.systemId); }
    kind() { return this.page.evaluate(() => window.novaClientState?.()?.kind); }

    /** This ship and the others, off the display world. */
    look() {
        return this.page.evaluate(() => {
            const me = window.communicator?.uuid, all = [];
            for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
                const c = {};
                for (const [component, value] of entity.components) c[component.name] = value ?? true;
                if (!c.MovementState || !c.Ship) continue;
                const m = c.MovementState;
                all.push({ uuid, name: entity.name, mine: c.ControlledBy?.peerId === me, player: !!c.ControlledBy, own: c.MultiplayerData?.owner === me, govt: c.GovtComponent?.id, ship: c.Ship.id, fighter: !!c.BayFighterComponent, escort: c.PlayerEscort?.player, person: c.PersComponent?.id,
                    x: m.position.x, y: m.position.y, vx: m.velocity.x, vy: m.velocity.y, rotation: m.rotation.angle,
                    disabled: c.DisabledComponent !== undefined, secondary: c.ActiveSecondaryWeapon?.secondary, target: c.TargetComponent?.target, boarding: !!c.Boarding,
                    armor: c.Armor?.current, shield: c.Shield?.current, mission: c.MissionShipComponent?.mission, defender: !!c.StellarDefender });
            }
            return { me: all.find(s => s.mine), others: all.filter(s => !s.mine) };
        });
    }

    async hold(...keys) {
        for (const k of [...this.held]) if (!keys.includes(k)) { await this.page.keyboard.up(k); this.held.delete(k); }
        for (const k of keys) if (!this.held.has(k)) { await this.page.keyboard.down(k); this.held.add(k); }
    }
    async tap(key, ms = 80, ...modifiers) {
        for (const m of modifiers) await this.page.keyboard.down(m);
        await this.page.keyboard.down(key);
        await wait(ms);
        await this.page.keyboard.up(key);
        for (const m of modifiers) await this.page.keyboard.up(m);
        await wait(100);
    }

    /** The visible stage nodes' names (buttons and dialogs). */
    names() {
        return this.page.evaluate(() => {
            const out = new Set();
            (function walk(c) { if (c.name && c.worldVisible) out.add(c.name); for (const k of c.children ?? []) if (c.visible !== false) walk(k); })(window.app.stage);
            return [...out].filter(n => /Button|Dialog|Board|Popup|Tile/.test(n));
        });
    }
    /** `within`: of that dialog alone, where another has a button of the same name. */
    async click(name, or = true, within = undefined) {
        const at = await this.page.evaluate((wanted, within) => {
            const find = (root, wanted) => {
                let found;
                (function walk(c) { if (found) return; if (c.name === wanted && c.worldVisible) { found = c; return; } for (const k of c.children ?? []) walk(k); })(root);
                return found;
            };
            const root = within === null ? window.app.stage : find(window.app.stage, within), b = root && find(root, wanted)?.getBounds();
            return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        }, name, within ?? null);
        if (!at) { if (or) return false; throw new Error(`no visible ${name}`); }
        await this.page.mouse.click(at.x, at.y);
        await wait(700);
        return true;
    }

    /** Offers of the port, and tellings, out of the way. `yes`: missions are taken. */
    async offers(yes = false) {
        for (let i = 0; i < 6; i++) {
            let any = false;
            for (const b of [...(yes ? ['Button:Yes', 'Button:Accept'] : []), 'Button:No', 'Button:OK', 'Button:Okay']) any ||= await this.click(b);
            if (!any) return;
        }
    }

    async land(planet, seconds = 60) {
        await this.page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), planet);
        await this.until(() => document.body.classList.contains('nova-docked'), seconds);
        await wait(2000);
        this.say('landed on', planet);
    }
    async depart() {
        for (let i = 0; i < 8 && await this.page.evaluate(() => document.body.classList.contains('nova-docked')); i++) {
            await this.offers();
            while (await this.click('Button:Done'));
            if (!await this.click('Button:Leave')) await this.tap('Escape');
            await wait(800);
        }
        await this.until(() => window.novaClientState?.().kind === 'inSpace', 60);
        await wait(1500);
        this.say('took off in', await this.system());
    }

    /** A course over hyperlinks, by the star map, then out and `j`. */
    async jump(...route) {
        await this.tap('KeyM');
        await this.until(() => !!window.novaStarmap?.systemGraph, 30);
        await wait(500);
        for (const [i, s] of route.entries()) await this.page.evaluate((id, more) => window.novaStarmap.systemGraph.clickSystem(id, more), s, true);
        await wait(300);
        await this.tap('Escape');
        await wait(300);
        return this.hop();
    }
    /** The next system of the course: out of the no-jump radius, and `j` until the ship is off. */
    async hop() {
        const from = await this.system();
        await this.hold('ArrowUp');
        await this.until(() => {
            for (const e of window.displayWorld?.entities.values() ?? []) {
                let mine, m;
                for (const [c, v] of e.components) { if (c.name === 'ControlledBy' && v.peerId === window.communicator.uuid) mine = true; else if (c.name === 'MovementState') m = v; }
                if (mine && m && Math.hypot(m.position.x, m.position.y) > 1300) return true;
            }
            return false;
        }, 90);
        await this.hold();
        for (let i = 0; i < 40 && await this.system() === from; i++) {
            const off = await this.page.evaluate(() => [...window.displayWorld?.entities.values() ?? []].some(e => {
                const c = Object.fromEntries([...e.components].map(([k, v]) => [k.name, v]));
                return c.ControlledBy?.peerId === window.communicator?.uuid && c.JumpSequence;
            }));
            if (off) break;
            await this.tap('KeyJ', 200);
            await wait(800);
        }
        const to = await this.elsewhere(from);
        this.say('jumped', from, '->', to);
        return to;
    }
    async elsewhere(from, seconds = 60) {
        await this.until(f => { const s = window.novaClientState?.(); return s?.kind === 'inSpace' && s.system?.systemId && s.system.systemId !== f; }, seconds, from);
        await wait(1500);
        return this.system();
    }
    async through(planet, map = false) {
        const from = await this.system();
        await this.page.evaluate(p => window.novaAutopilot.navigateTo(`planet ${p}`), planet);
        if (map) {
            await this.until(() => window.novaClientState().kind === 'gateMap' && !!window.novaGateMap?.graph, 120);
            await wait(800);
            await this.tap('Tab');
            await this.tap('Enter');
        }
        const to = await this.elsewhere(from, 180);
        this.say('through', planet, from, '->', to);
        return to;
    }

    /** Tab until `uuid` is the target. */
    async target(uuid) {
        for (let i = 0; i < 30; i++) {
            if ((await this.look()).me?.target === uuid) return true;
            await this.tap('Tab');
        }
        return false;
    }
    /** Flies at the target firing, until it is gone or disabled. `gentle`: below that armor in short bursts, so that arms which destroy only disable. */
    async fight(uuid, seconds = 40, gentle = 0) {
        const began = Date.now(), log = [];
        if (!(await this.look()).me?.secondary) await this.tap('KeyW');
        let turn = 0;
        for (const end = began + seconds * 1000; Date.now() < end; await wait(100)) {
            const { me, others } = await this.look(), it = others.find(o => o.uuid === uuid);
            if (!me || !it || it.disabled) { await this.hold(); return it ? 'disabled' : `gone; armor at a distance: ${log.slice(-12).join(' ')}`; }
            if (Date.now() - began > log.length * 1000) log.push(`${Math.round(it.armor ?? -1)}@${Math.round(Math.hypot(it.x - me.x, it.y - me.y))}`);
            const d = Math.hypot(it.x - me.x, it.y - me.y);
            // (Nose on it; thrust while it closes in slower than the way that is left allows, or the ship flies past again and again.)
            const closing = ((me.vx - it.vx) * (it.x - me.x) + (me.vy - it.vy) * (it.y - me.y)) / (d || 1);
            await this.hold('KeyA', ...(closing < Math.min(160, (d - 100) * 0.4) ? ['ArrowUp'] : []), ...(d < 500 && (it.armor >= gentle || turn++ % 5 === 0) ? ['Space', 'ControlLeft'] : []));
        }
        await this.hold();
        return `still there; ${log.filter((_, i) => i % 5 === 0).join(' ')}`;
    }
    /** To a hulk, to rest on it, and `b` (as booty_board_browser.mjs flies). */
    async board(uuid, seconds = 60) {
        const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from)), heading = (dx, dy) => Math.atan2(dx, -dy);
        if (!await this.target(uuid) && !await this.target(uuid)) return 'not targeted';
        let last = '';
        for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(50)) {
            const { me, others } = await this.look(), hulk = others.find(o => o.uuid === uuid);
            if (!me || !hulk) { await this.hold(); return `${me ? 'gone' : 'dead'}; ${last}`; }
            if (me.boarding) { await this.hold(); return 'boarded'; }
            const dx = hulk.x - me.x, dy = hulk.y - me.y, d = Math.max(Math.abs(dx), Math.abs(dy)), speed = Math.hypot(me.vx - hulk.vx, me.vy - hulk.vy);
            last = `last at ${Math.round(d)}, ${Math.round((end - Date.now()) / 1000)}s left, armor ${Math.round(hulk.armor)}, ${hulk.disabled ? 'disabled' : 'able again'}`;
            const course = heading(me.vx - hulk.vx, me.vy - hulk.vy), facing = Math.abs(turn(me.rotation, heading(dx, dy))), retro = Math.abs(turn(me.rotation, course + Math.PI));
            const brake = () => this.hold(...(retro < 0.3 ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown']));
            // (The reach goes by the two sprites: 12.5 px for a corsair at a skiff, the smallest hull.)
            if (d < 12) {
                if (speed > 3) { await brake(); continue; }
                const same = turn(me.rotation, hulk.rotation), opposite = turn(me.rotation, hulk.rotation + Math.PI), off = Math.abs(same) < Math.abs(opposite) ? same : opposite;
                if (Math.abs(off) > 0.2) await this.hold(off > 0 ? 'ArrowRight' : 'ArrowLeft');
                else { await this.hold(); await this.tap('KeyB'); await wait(400); }
                continue;
            }
            const wanted = Math.min(140, Math.max(10, d * 0.35)), wide = speed > 15 && Math.abs(turn(course, heading(dx, dy))) > 0.5;
            if (speed > wanted + 8 || wide) await brake();
            else if (speed < wanted) await this.hold(...(facing < 0.15 ? ['KeyA', 'ArrowUp'] : ['KeyA']));
            else await this.hold();
        }
        await this.hold();
        return `not reached; ${last}`;
    }
}
