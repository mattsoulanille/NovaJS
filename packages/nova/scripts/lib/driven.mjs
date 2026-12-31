/**
 * A session of the real client that can be played again: what the scripts share
 * that compare the engines in a browser (scripts/rust_driven_browser.mjs).
 *
 * The client, the server and the engines are the build's. Four things that are
 * otherwise of the moment are not:
 *
 *  - The page's and the server's uuids and the page's Math.random come from
 *    counters (`scope()` starts them over).
 *  - The room's seed is the server's setting (NOVA_ROOM_SEED), and it changes
 *    its speed on a multiple of SPEED_GRID.
 *  - What this player does reaches the simulation on GRID ticks only: the
 *    simulation worker holds each input until the next one. So a script that
 *    does the same things in the same second does them on the same ticks,
 *    however long the page took over it.
 *  - The first inputs in a room (the ship itself) wait for its tick FIRST, since
 *    how long an entry takes differs most.
 *
 * The worker tells the page of each record and of each checkpoint's hash, which
 * is what two sessions are compared by (`compare`): records that differ say that
 * the sessions were not the same, which is no word on the engines.
 *
 * It can also make the Rust engine refuse, or break down, at a tick or on the
 * tick of an input: from within its call `step`, as it does itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { inSpace, NOVA, openPage, serve, wait, WORKER } from './rust_switch.mjs';

export const GRID = 60;
export const FIRST = 360;
/** A room's change to twice the speed. */
const SPEED_GRID = 240;

const HOST = real => `
    export * from ${JSON.stringify(real)};
    import { SimulationBridgeHost as Host } from ${JSON.stringify(real)};
    const { grid, first } = self.drivenPlan;
    const HELM = 2;
    let rooms = 0;
    const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
    const heading = (x, y) => Math.atan2(x, -y);
    /** The keys to hold to come to rest on \`to\` with the hull along its, and whether it is. */
    function alongside(me, to) {
        const x = to.position.x - me.position.x, y = to.position.y - me.position.y;
        const vx = me.velocity.x - to.velocity.x, vy = me.velocity.y - to.velocity.y;
        const steer = by => Math.abs(by) < 0.1 ? [] : [by > 0 ? 'turnRight' : 'turnLeft'];
        if (Math.max(Math.abs(x), Math.abs(y)) < 12 && Math.hypot(vx, vy) < 6) {
            const same = turn(me.rotation, to.rotation), other = turn(me.rotation, to.rotation + Math.PI);
            const keys = steer(Math.abs(same) < Math.abs(other) ? same : other);
            return { keys, there: keys.length === 0 };
        }
        // The speed that it should have, less what it has: that is where to burn.
        const away = Math.hypot(x, y) || 1, wanted = Math.min(140, away * 0.45) / away;
        const dx = x * wanted - vx, dy = y * wanted - vy;
        const off = turn(me.rotation, heading(dx, dy));
        return { keys: [...steer(off), ...(Math.abs(off) < 0.25 && Math.hypot(dx, dy) > 4 ? ['accelerate'] : [])] };
    }
    export class SimulationBridgeHost extends Host {
        waiting = [];
        room = ++rooms;
        constructor(world, ...rest) {
            super(world, ...rest);
            self.driven.host = this;
        }
        tell(message) { self.driven.tell({ room: this.room, system: this.core.systemId, ...message }); }
        schedule(input) {
            // The display turns a ship on by the time between two frames, and it is
            // the display's that a docked one lifts off with. And one that came from
            // another room has the time there when the page took it out.
            for (const [name, value] of input.kind === 'addEntity' ? input.entity.components : []) {
                if (name === 'MovementState') { value.rotation.angle = Math.round(value.rotation.angle * 1e5) / 1e5; }
                if (name === 'CarriedClock' && value.leftAt !== undefined) { value.leftAt = Math.floor(value.leftAt / 1000) * 1000; }
            }
            if (grid > 0) { this.waiting.push(input); } else { super.schedule(input); }
        }
        /** Flies the ship \`self.driven.helm.ship\` alongside \`.to\`, by what the core says of both, and boards it. */
        steer() {
            const { helm } = self.driven;
            if (!helm.targeted) {
                helm.targeted = true;
                super.schedule({ kind: 'setTarget', target: helm.to });
            }
            const moving = uuid => {
                const state = new Map(this.core.encodedEntity(uuid)?.components).get('MovementState');
                return state && { ...state, rotation: state.rotation.angle ?? state.rotation };
            };
            const me = moving(helm.ship), to = moving(helm.to);
            const { keys, there } = me && to ? alongside(me, to) : { keys: [], there: true };
            const events = [
                ...[...helm.held].filter(key => !keys.includes(key)).map(action => ({ action, state: false })),
                ...keys.filter(key => !helm.held.has(key)).map(action => ({ action, state: 'start' })),
            ];
            helm.held = new Set(keys);
            if (events.length > 0) { super.schedule({ kind: 'control', events }); }
            if (there) {
                self.driven.helm = undefined;
                super.schedule({ kind: 'control', events: [{ action: 'board', state: 'start' }] });
                super.schedule({ kind: 'control', events: [{ action: 'board', state: false }] });
                this.tell({ event: 'alongside', tick: this.rollback.tick });
            }
        }
        earliestStamp(...args) { return grid > 0 ? -Infinity : super.earliestStamp(...args); }
        stepUntimed(count) {
            if (grid === 0) { super.stepUntimed(count); return; }
            for (let left = count; left > 0;) {
                const { tick } = this.rollback;
                const next = Math.max(first, (Math.floor(tick / grid) + 1) * grid);
                const { helm } = self.driven;
                const steered = helm && tick >= helm.from && !this.resyncing && !this.joinInFlight;
                const chunk = Math.min(left, Math.max(1, next - 1 - tick), steered ? HELM - tick % HELM : Infinity);
                if (steered && tick % HELM === 0) { this.steer(); }
                if (tick + 1 === next && this.waiting.length > 0 && !this.resyncing && !this.joinInFlight) {
                    const { waiting } = this;
                    this.waiting = [];
                    waiting.forEach(input => super.schedule(input));
                }
                super.stepUntimed(chunk);
                if (this.rollback.tick !== tick + chunk) { return; }
                left -= chunk;
            }
        }
        publishInputs(record) {
            this.tell({ record: { tick: record.tick, inputs: record.inputs } });
            for (const { kind } of record.inputs) { self.driven.saw(kind, record.tick); }
            return super.publishInputs(record);
        }
        publishStateHashes() {
            const before = new Map(this.checkpointHashes);
            super.publishStateHashes();
            for (const [tick, hash] of before) {
                if (!this.checkpointHashes.has(tick)) { this.tell({ checkpoint: tick, hash }); }
            }
        }
        snapshotUntimed() {
            const frame = super.snapshotUntimed();
            for (const { name, tick } of frame.events) { this.tell({ event: name, tick }); }
            return frame;
        }
        async resync(...args) {
            this.tell({ resync: this.rollback.tick, at: Date.now() });
            const done = await super.resync(...args);
            this.tell({ resynced: this.rollback.tick, done, at: Date.now() });
            return done;
        }
    }`;

const CORES = real => `
    export * from ${JSON.stringify(real)};
    import { engineCore as make } from ${JSON.stringify(real)};
    import { EngineSaysNo } from '../rust_engine/engine_calls.js';
    const { refuse } = self.drivenPlan;
    export async function engineCore(...args) {
        const engine = await make(...args);
        if (!engine.makeCore || !refuse) { return engine; }
        return { makeCore: options => {
            const core = engine.makeCore(options);
            const rust = core.rust ?? core;
            const { calls } = rust, { exports } = calls;
            let fired = false;
            calls.exports = Object.create(exports, { step: { value: () => {
                if (!fired && self.driven.refuseAt !== undefined && rust.tick + 1 >= self.driven.refuseAt) {
                    fired = true;
                    self.driven.tell({ refused: rust.tick, how: refuse.how, at: Date.now() });
                    throw refuse.how === 'trap' ? new WebAssembly.RuntimeError('unreachable (made up)')
                        : new EngineSaysNo('made up for this check');
                }
                return exports.step();
            } } });
            return core;
        } };
    }`;

/** The build's simulation worker, driven as `plan` says: `grid` (0: as the
 * build's), `first`, `refuse` ({ how: 'no' | 'trap', on?: an input's kind, nth?,
 * after?: ticks after it, tick?: or this very tick }). */
export async function drivenWorker(plan) {
    const wrapped = new Map([['simulation_bridge_host.js', HOST], ['engine_cores.js', CORES]]);
    const built = await esbuild.build({
        entryPoints: [path.join(NOVA, 'dist/src/communication/simulation_bridge_browser_worker_entry.js')],
        bundle: true, minify: true, keepNames: true, write: false, logLevel: 'error', format: 'esm', platform: 'browser',
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'driven', setup(build) {
            build.onLoad({ filter: /[\\/](simulation_bridge_host|engine_cores)\.js$/ }, args => {
                if (args.suffix === '?real') { return undefined; }
                return { contents: wrapped.get(path.basename(args.path))(`./${path.basename(args.path)}?real`),
                    resolveDir: path.dirname(args.path), loader: 'js' };
            });
        } }],
    });
    return `
        self.drivenPlan = ${JSON.stringify({ grid: GRID, first: FIRST, ...plan })};
        {
            const channel = new BroadcastChannel('driven');
            const { refuse } = self.drivenPlan;
            let seen = 0;
            self.driven = {
                refuseAt: refuse?.tick,
                tell: message => channel.postMessage(message),
                saw: (kind, tick) => {
                    if (refuse?.on === kind && ++seen === (refuse.nth ?? 1)) {
                        self.driven.refuseAt = tick + (refuse.after ?? 0);
                    }
                },
            };
            channel.onmessage = ({ data }) => {
                if (data.refuseNow) { self.driven.refuseAt = 0; }
                if (data.helm) {
                    const { grid, first } = self.drivenPlan, { tick } = self.driven.host.rollback;
                    self.driven.helm = { ...data.helm, held: new Set(), from: Math.max(first, (Math.floor(tick / grid) + 1) * grid) };
                }
            };
            let n = 0;
            crypto.randomUUID = () => '00000000-0000-4000-9000-' + (++n).toString(16).padStart(12, '0');
        }
        ${built.outputFiles[0].text}`;
}

/** In the page, before anything of the game's. */
function prepare() {
    let scope = 0, uuids = 0, state = 1;
    window.scope = n => { scope = n; uuids = 0; state = n + 1; };
    crypto.randomUUID = () => `${scope.toString(16).padStart(8, '0')}-0000-4000-8000-${
        (++uuids).toString(16).padStart(12, '0')}`;
    Math.random = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const told = window.told = [];
    const channel = new BroadcastChannel('driven');
    channel.onmessage = ({ data }) => told.push(data);
    window.refuseNow = () => channel.postMessage({ refuseNow: true });
    window.board = (ship, to) => channel.postMessage({ helm: { ship, to } });
    window.simTick = () => {
        for (const [resource, value] of window.displayWorld?.resources ?? []) {
            if (/^SimulationTime/.test(resource.name)) { return value?.frame ?? -1; }
        }
        return -1;
    };
    // Caps Lock, which a headless browser does not keep.
    window.capsLock = /[?&]twice/.test(location.search);
    const press = setInterval(() => {
        if (window.capsLock) { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftRight' })); }
        if (window.novaClientState?.().kind === 'inSpace') { clearInterval(press); }
    }, 20);
    for (const Kind of [KeyboardEvent, MouseEvent]) {
        const real = Kind.prototype.getModifierState;
        Kind.prototype.getModifierState = function (key) {
            return key === 'CapsLock' ? window.capsLock : real.call(this, key);
        };
    }
}

/** A server whose uuids are counted and whose rooms all have the seed. */
export async function drivenServer(work, port, seed) {
    const preload = path.join(work.dir, 'counted_uuids.mjs');
    fs.writeFileSync(preload, `
        import crypto from 'node:crypto';
        import { registerHooks, syncBuiltinESMExports } from 'node:module';
        import { isMainThread } from 'node:worker_threads';
        if (isMainThread) {
            let n = 0;
            crypto.randomUUID = () => '5e14e400-0000-4000-8000-' + (++n).toString(16).padStart(12, '0');
            syncBuiltinESMExports();
            registerHooks({ load(url, context, next) {
                const loaded = next(url, context);
                if (!url.endsWith('/communication/rollback_relay.js')) { return loaded; }
                const from = 'const atTick = this.tick + 1;', source = String(loaded.source);
                if (!source.includes(from)) { throw new Error('the relay changes its speed elsewhere now'); }
                return { ...loaded, source: source.replace(from,
                    'const atTick = (Math.floor(this.tick / ${SPEED_GRID}) + 1) * ${SPEED_GRID};') };
            } });
        }`);
    return await serve(work, port, { env: {
        NOVA_ROOM_SEED: String(seed), NODE_OPTIONS: `--import=${preload}`,
    }, data: true });
}

/** One player on a page of its own. `engine`: 'rust', 'both' or ''. */
export async function drivenSession(browser, server, { engine, worker, query = '' }) {
    const page = await openPage(await browser.createBrowserContext(),
        worker ? { [WORKER]: { status: 200, contentType: 'text/javascript', body: worker } } : {});
    const complaints = [];
    page.on('console', message => {
        if (message.type() === 'error' || message.type() === 'warn') {
            complaints.push(`${message.type()}: ${message.text().slice(0, 400)}`);
        }
    });
    await page.evaluateOnNewDocument(prepare);
    const url = `${server.url}/?mute=1&nointro${engine ? `&engine=${engine}` : ''}`;
    const session = {
        page, engine, complaints, url,
        async enter(more = query) {
            await page.goto(`${url}&enter${more}`, { waitUntil: 'domcontentloaded' });
            await session.after('addEntity');
            await inSpace(page);
        },
        tick: () => page.evaluate(() => window.simTick()),
        /** Until the simulation has played `tick` of this room. */
        async until(tick, timeout = 60000) {
            await page.waitForFunction(t => window.simTick() >= t, { timeout, polling: 'raf' }, tick);
        },
        /** The slot (of GRID ticks) that it is by the script. */
        at: 0,
        late: [],
        /** To the beginning of the slot `slots` after the last one. What is done
         * there comes into effect with the next, if it is done in time. */
        async slot(slots = 1) {
            // (At twice the speed there is half the time for each.)
            session.at += slots * (query.includes('twice') ? 2 : 1);
            await session.until(session.at * GRID + 3);
            const now = await session.tick();
            if (now > session.at * GRID + 40) { session.late.push(`${now} for ${session.at * GRID}`); }
        },
        /** Until the worker has told of `what` once more, and then on a slot after its tick. */
        async after(what, slots = 2, timeout = 60000) {
            const tick = await (await page.waitForFunction(what => {
                const found = window.told.findIndex((m, i) => i >= (window.seen ?? 0) && (m.event === what
                    || m.record?.inputs.some(input => input.kind === what)));
                if (found < 0) { return undefined; }
                window.seen = found + 1;
                return String(window.told[found].tick ?? window.told[found].record.tick);
            }, { timeout, polling: 'raf' }, what)).jsonValue();
            session.at = Math.floor(Number(tick) / GRID);
            await session.slot(slots);
            return Number(tick);
        },
        /** The simulation stopped on the first tick of the next slot. */
        async rest() {
            const to = (session.at + 1) * GRID;
            await page.evaluate(() => window.novaSim.pause());
            await wait(300);
            await page.evaluate(to => window.novaSim.step(to - window.simTick()), to);
            await session.until(to);
            await wait(300);
        },
        async press(...keys) {
            for (const key of keys) { await page.keyboard.press(key); }
        },
        async hold(keys, slots) {
            for (const key of keys) { await page.keyboard.down(key); }
            await session.slot(slots);
            for (const key of keys) { await page.keyboard.up(key); }
        },
        /** Every visible named thing on the stage, with its middle. */
        stage: pattern => page.evaluate(source => {
            const found = [], wanted = new RegExp(source);
            (function walk(node) {
                if (!node.visible && node !== window.app.stage) { return; }
                if (wanted.test(node.name ?? '') || (typeof node.text === 'string' && wanted.test(node.text))) {
                    const { x, y, width, height } = node.getBounds();
                    found.push({ name: node.name, text: node.text, x: x + width / 2, y: y + height / 2 });
                }
                node.children?.forEach(walk);
            })(window.app.stage);
            return found;
        }, pattern),
        /** On what is called `name`, or says it. */
        async click(name) {
            for (let i = 0; i < 100; i++) {
                const at = (await session.stage(`^${name.replace(/[()]/g, '\\$&')}$`)).at(-1);
                if (at) {
                    await page.mouse.click(at.x, at.y);
                    return;
                }
                await wait(50);
            }
            throw new Error(`nothing called ${name}`);
        },
        ship: () => page.evaluate(() => {
            for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
                const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
                if (c.get('ControlledBy')?.peerId === window.communicator.uuid) {
                    return { uuid, names: [...c.keys()] };
                }
            }
            return undefined;
        }),
        /** All that fly, with what a script asks of them. */
        ships: () => page.evaluate(() => [...window.displayWorld?.entities ?? []].flatMap(([uuid, entity]) => {
            const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
            const at = c.get('MovementState')?.position;
            return !c.has('Ship') || !at ? [] : [{
                uuid, ship: c.get('Ship').id, name: c.get('PersComponent')?.name, x: at.x, y: at.y,
                mine: c.get('ControlledBy')?.peerId === window.communicator.uuid,
                owner: c.get('MultiplayerData')?.owner, govt: c.get('GovtComponent')?.id ?? c.get('Govt')?.id,
                disabled: c.has('DisabledComponent') || c.has('Disabled'), target: c.get('TargetComponent')?.target,
                shield: c.get('Shield')?.current, armor: c.get('Armor')?.current,
            }];
        })),
        kind: () => page.evaluate(() => window.novaClientState().kind),
        told: () => page.evaluate(() => window.told),
    };
    return session;
}

/** What the server noticed: its incident folders, and what it said of any. */
export function incidents(server) {
    const dir = path.join(server.cwd, 'desyncs');
    return [
        ...(fs.existsSync(dir) ? fs.readdirSync(dir) : []),
        ...server.log().split('\n').filter(line => /desync|diverged/i.test(line)).map(line => line.slice(0, 200)),
    ];
}

/** JSON with the keys, and an entity's components, in one order: the engines
 * give them in different ones. */
const plain = (value, left = []) => JSON.stringify(value, (name, v) => left.includes(name) ? undefined
    : name === 'components' && Array.isArray(v) ? [...v].sort(([a], [b]) => a < b ? -1 : 1)
        : v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

/** A session by its rooms: the records and the checkpoints' hashes of each. */
function rooms({ told }) {
    const rooms = [];
    for (const { system, record, checkpoint, hash } of told) {
        if (system === undefined) { continue; }
        if (rooms.at(-1)?.system !== system) { rooms.push({ system, records: [], hashes: new Map() }); }
        if (record) { rooms.at(-1).records.push(plain(record)); }
        if (checkpoint !== undefined) { rooms.at(-1).hashes.set(checkpoint, hash); }
    }
    return rooms;
}

/** The pilot's save without what tells the time of day. */
function plainSaves({ saved }) {
    return Object.fromEntries(Object.entries(saved).filter(([key]) => /^novajs:save[^:]*(:discovery)?$/.test(key))
        .map(([key, text]) => [key, plain(JSON.parse(text), ['at', 'savedAt', 'build'])]));
}

/** Whether two sessions were the same: [ok, what] for each thing. */
export function compare(first, second) {
    const found = [], a = rooms(first), b = rooms(second);
    found.push([a.map(r => r.system).join() === b.map(r => r.system).join(),
        `the same systems (${b.map(r => r.system).join(', ')})`]);
    a.forEach((room, i) => {
        const other = b[i];
        if (!other) { return; }
        const at = room.records.findIndex((text, n) => text !== other.records[n]);
        found.push([at < 0 && room.records.length === other.records.length,
            `${room.system}: the same ${room.records.length} records of the player's${at < 0 ? '' : `, until ${
                room.records[at].slice(0, 200)} / ${other.records[at]?.slice(0, 200)}`}`]);
        const both = [...room.hashes.keys()].filter(tick => other.hashes.has(tick));
        const differs = both.filter(tick => room.hashes.get(tick) !== other.hashes.get(tick));
        found.push([both.length > 3 && differs.length === 0, `${room.system}: ${both.length} checkpoints to tick ${
            both.at(-1)} alike${differs.length ? `, but not ${differs.slice(0, 5)}` : ''}`]);
    });
    const saves = [plainSaves(first), plainSaves(second)];
    const keys = Object.keys(saves[0]);
    const other = keys.filter(key => saves[0][key] !== saves[1][key]);
    found.push([keys.length > 0 && other.length === 0,
        `the same save (${keys.join(', ')})${other.length ? `, but not ${other}` : ''}`]);
    return found;
}
