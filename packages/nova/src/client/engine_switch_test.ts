import 'jasmine';
import { World } from 'nova_ecs/world';
import { encodeSave, saveDefaults } from '../nova_plugin/pilot/index.js';
import { DID_NOT_AGREE } from '../communication/convictions.js';
import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { clientStorage, installClientStorage } from './client_storage.js';
import {
    askedEngine, EngineSwitch, EngineSwitchDeps, engineUnfit, loadEngine, LoadedEngine, NoEngineError,
} from './engine_switch.js';
import { PilotStore } from './pilot_store.js';
import { MemoryBackend, MemoryLocalStorage } from './pilot_store_memory.js';
import { rustCopies } from './rust_copies.js';
import { pilotTexts, rustMarkFits, rustMarkKey } from './rust_mark.js';

const KEY = 'novajs:save:pilot-kestrel';
const ENGINE = { module: {}, tables: new Uint8Array([1]) } as unknown as LoadedEngine;
const save = (credits: number) => encodeSave({
    ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:130', credits,
});

describe('the switch between the engines', () => {
    let store: PilotStore, backend: MemoryBackend;
    let labels: string[], notices: string[], lines: string[], reports: (CoreDifference | undefined)[],
        closed: boolean[];
    const world = new World();

    function make(kind: 'rust' | 'both' = 'rust', deps: Partial<EngineSwitchDeps> = {}) {
        return new EngineSwitch(kind, {
            unfit: () => undefined, load: async () => ENGINE, store: () => store,
            makeWorker: () => { throw new Error('no system is entered here'); },
            view: {
                label: text => labels.push(text),
                notice: (text, report, isClosed) => {
                    notices.push(text); reports.push(report); closed.push(!!isClosed);
                },
            },
            showLine: (_, text) => lines.push(text), arrivalLineMs: 0, ...deps,
        });
    }
    const tick = () => new Promise(resolve => setTimeout(resolve, 5));

    beforeEach(async () => {
        spyOn(console, 'warn');
        spyOn(console, 'info');
        [labels, notices, lines, reports, closed] = [[], [], [], [], []];
        backend = new MemoryBackend();
        store = await PilotStore.open({
            local: new MemoryLocalStorage(), backend, tabId: 'switch',
            log: { info() { }, warn() { }, error() { } },
        });
        installClientStorage(store);
        store.setItem(KEY, save(100));
    });
    afterEach(() => installClientStorage(undefined));

    it('ends its worker with the session, and where the standard engine plays on', async () => {
        const engine = make(), end = spyOn(engine.worker, 'end').and.callThrough();
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeDefined();
        engine.entered(undefined);
        expect(end).not.toHaveBeenCalled();
        engine.endSession();
        expect(end).toHaveBeenCalledTimes(1);
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeDefined();
        engine.entered('made up');
        expect(engine.forEntry()).toBeUndefined();
        expect(end).toHaveBeenCalledTimes(2);
    });

    describe('at the title', () => {
        let prepare: jasmine.Spy, end: jasmine.Spy;
        const atTitle = (engine: EngineSwitch) => {
            prepare = spyOn(engine.worker, 'prepare');
            end = spyOn(engine.worker, 'end').and.callThrough();
            return engine.atTitle(true);
        };

        it('has its worker made, and ended while the preferences are open', async () => {
            const engine = make();
            await atTitle(engine);
            expect(prepare).toHaveBeenCalledOnceWith(ENGINE);
            await engine.atTitle(false);
            expect(end).toHaveBeenCalledTimes(1);
            await engine.atTitle(true);
            expect(prepare).toHaveBeenCalledTimes(2);
        });

        it('has none made for the standard engine', async () => {
            await atTitle(make('rust', { unfit: () => 'made up' }));
            expect(prepare).not.toHaveBeenCalled();
            await atTitle(make('rust', { load: () => Promise.reject(new Error('made up')) }));
            expect(prepare).not.toHaveBeenCalled();
            let unfit: string | undefined;
            const engine = make('rust', { unfit: () => unfit });
            await atTitle(engine);
            expect(prepare).toHaveBeenCalledTimes(1);
            // (A debug setting. The entry ends it then.)
            unfit = 'made up';
            await engine.beginSession(KEY);
            expect(engine.forEntry()).toBeUndefined();
            expect(end).toHaveBeenCalledTimes(1);
        });

        it('has none made if the engine comes when the player is no longer there', async () => {
            let load: (engine: LoadedEngine) => void = () => { };
            const engine = make('rust', { load: () => new Promise(resolve => { load = resolve; }) });
            const title = atTitle(engine);
            await engine.atTitle(false);
            load(ENGINE);
            await title;
            expect(prepare).not.toHaveBeenCalled();
        });

        it('has none made if the engine comes when the player has gone in', async () => {
            let load: (engine: LoadedEngine) => void = () => { };
            const engine = make('rust', { load: () => new Promise(resolve => { load = resolve; }) });
            const title = atTitle(engine), session = engine.beginSession(KEY);
            load(ENGINE);
            await Promise.all([title, session]);
            expect(prepare).not.toHaveBeenCalled();
            expect(engine.forEntry()).toBeDefined();
        });
    });

    it('is asked for by two words of the address, and by nothing else', () => {
        const asked = (query: string) => askedEngine(new URLSearchParams(query));
        expect(asked('?engine=rust')).toBe('rust');
        expect(asked('?a=1&engine=both')).toBe('both');
        for (const query of ['', '?engine', '?engine=', '?engine=Rust', '?engine=typescript', '?rust']) {
            expect(asked(query)).withContext(query).toBeUndefined();
        }
    });

    it('copies the pilot before a session on Rust, and marks what is saved in it as Rust\'s', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        expect((await rustCopies(store, KEY)).length).toBe(1);
        expect(engine.forEntry()).toEqual({ kind: 'rust', ...ENGINE });
        engine.entered(undefined);
        engine.live(world);
        clientStorage()!.setItem(KEY, save(200));
        expect(rustMarkFits(store.getItem(rustMarkKey(KEY)), pilotTexts(KEY, store))).toBeTrue();
        engine.endSession();
        expect(clientStorage()).toBe(store);
        clientStorage()!.setItem(KEY, save(300));
        expect(rustMarkFits(store.getItem(rustMarkKey(KEY)), pilotTexts(KEY, store))).toBeFalse();
        expect(engine.forEntry()).toBeUndefined();
        await tick();
        expect(notices).toEqual([]);
        expect(lines).toEqual([]);
        expect(labels.at(-1)).toBe('Rust engine');
        await engine.beginSession(KEY);
        expect((await rustCopies(store, KEY)).length).toBe(2);
    });

    it('says in one sentence why it starts on the standard engine, and copies nothing then', async () => {
        const cases: [Partial<EngineSwitchDeps>, string][] = [
            [{ unfit: () => engineUnfit({ ownFiles: true, projectileEntities: false }) },
                'the Rust engine can\'t read game files of your own yet'],
            [{ unfit: () => engineUnfit({ ownFiles: false, projectileEntities: true }) },
                'the Rust engine can\'t show shots as entities, which a debug setting asks for'],
            [{ load: () => Promise.reject(new NoEngineError('this server was built without the Rust engine')) },
                'this server was built without the Rust engine'],
            [{ load: () => Promise.reject(new TypeError('Failed to fetch')) },
                'the Rust engine could not be loaded'],
            [{ load: () => new Promise(() => { }), loadLimitMs: 5 },
                'the Rust engine did not arrive in time'],
        ];
        for (const [deps, why] of cases) {
            [notices, lines] = [[], []];
            const engine = make('rust', deps);
            await engine.beginSession(KEY);
            expect(engine.forEntry()).toBeUndefined();
            engine.live(world);
            await tick();
            expect(notices).toEqual([`You are on the standard engine: ${why}.`]);
            expect(lines).toEqual(notices);
            expect(labels.at(-1)).toBe('Standard engine (why?)');
            expect((await rustCopies(store, KEY))).toEqual([]);
            expect(clientStorage()).toBe(store);
        }
    });

    it('starts on the standard engine without a copy, and asks again at the next session', async () => {
        const engine = make();
        backend.hold = false;
        backend.failAll = true;
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeUndefined();
        expect(notices.length).toBe(1);
        expect(notices[0]).toMatch(/^You are on the standard engine: .* copied first, and that failed: .*[^.]\.$/);
        backend.failAll = false;
        engine.endSession();
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeDefined();
        expect(labels.at(-1)).toBe('Rust engine');
    });

    it('stays on the standard engine when the worker does not get Rust going', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        engine.forEntry();
        engine.entered('The Rust engine is not connected yet');
        engine.live(world);
        await tick();
        expect(notices).toEqual(['You are on the standard engine: the Rust engine is not connected yet.']);
        expect(lines).toEqual(notices);
        expect(clientStorage()).toBe(store);
        // (What the frame says again.)
        engine.coreLeft({ reason: 'The Rust engine is not connected yet', back: true }, world);
        expect(notices.length).toBe(1);
        engine.endSession();
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeUndefined();
    });

    it('leaves its words to the page\'s own notice when that has something to say too', async () => {
        for (const played of [false, true]) {
            [notices, lines, closed] = [[], [], []];
            const engine = make();
            await engine.beginSession(KEY);
            if (played) {
                expect(engine.entered(undefined, true)).toBeUndefined();
            }
            const said = engine.entered('The room did not let you in', true);
            expect(said).toBe('You are on the standard engine: the room did not let you in.'
                + (played ? ' Nothing was lost.' : ''));
            // (The label brings it up.)
            expect(notices).toEqual([said!]);
            expect(closed).toEqual([true]);
            engine.live(world);
            await tick();
            expect(lines).toEqual([said!]);
            // What the frame says again.
            engine.coreLeft({ reason: 'The room did not let you in', back: true }, world);
            expect(notices.length).toBe(1);
            engine.endSession();
        }
    });

    it('goes on on Rust at the next load after a room that did not let it in, and says nothing of it', async () => {
        const first = make();
        await first.beginSession(KEY);
        first.entered('The room did not let you in', true);
        for (const saved of [false, true]) {
            // (The standard engine plays on, and saves or does not. The mark is
            // still there: of what the pilot was as the session began.)
            if (saved) { clientStorage()!.setItem(KEY, save(200)); }
            expect(rustMarkFits(store.getItem(rustMarkKey(KEY)), pilotTexts(KEY, store))).toBe(!saved);
            first.endSession();
            [notices, lines] = [[], []];
            const next = make();
            await next.beginSession(KEY);
            expect(next.forEntry()).toBeDefined();
            next.entered(undefined);
            next.live(world);
            await tick();
            expect(notices).toEqual([]);
            expect(lines).toEqual([]);
            expect(labels.at(-1)).toBe('Rust engine');
            // What the standard engine saved is copied before Rust plays it.
            expect((await rustCopies(store, KEY)).map(({ copy }) => copy!.save))
                .toEqual(saved ? [save(100), save(200)] : [save(100)]);
            next.endSession();
        }
    });

    it('leaves nothing behind of an entry that was left before the session began', async () => {
        const engine = make();
        const prepare = spyOn(engine.worker, 'prepare');
        await engine.atTitle(true);
        // (abandonEntry, and the title again.)
        engine.endSession();
        await engine.atTitle(true);
        expect(prepare).toHaveBeenCalledTimes(2);
        expect(clientStorage()).toBe(store);
        expect((await rustCopies(store, KEY))).toEqual([]);
        expect(store.getItem(rustMarkKey(KEY))).toBeNull();
        expect(notices).toEqual([]);
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeDefined();
    });

    it('tells of the way back, first that it goes and then that it is there, and stays', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        engine.forEntry();
        engine.entered(undefined);
        const reason = 'A ship here carries "Name", which it does not know.';
        for (const back of [false, false, true]) {
            engine.coreLeft({ reason, back }, world);
        }
        const why = 'The Rust engine can\'t play this: a ship here carries "Name", which it does not know. ';
        expect(notices).toEqual([`${why}Going back to the standard engine...`,
            `${why}You are now on the standard engine. Nothing was lost.`]);
        expect(lines).toEqual([notices[1]]);
        expect(labels.at(-1)).toBe('Standard engine (why?)');
        expect(engine.forEntry()).toBeUndefined();
        // What is saved from now on is not Rust's.
        clientStorage()!.setItem(KEY, save(400));
        expect(rustMarkFits(store.getItem(rustMarkKey(KEY)), pilotTexts(KEY, store))).toBeFalse();
        engine.endSession();
        await engine.beginSession(KEY);
        expect(engine.forEntry()).toBeUndefined();
        expect(notices.length).toBe(2);
        expect((await rustCopies(store, KEY)).length).toBe(1);
    });

    it('does not say that Rust can\'t play it when two did not agree', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        engine.entered(undefined);
        engine.coreLeft({ reason: DID_NOT_AGREE, back: false }, world);
        engine.coreLeft({ reason: DID_NOT_AGREE, back: true }, world);
        const said = 'Twice the Rust engine did not agree with the others in this room, or with the server\'s copy of it. ';
        expect(notices).toEqual([`${said}Going back to the standard engine...`,
            `${said}You are now on the standard engine. Nothing was lost.`]);
    });

    it('says what the way back waits for, each time that changes', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        engine.entered(undefined);
        for (const waitingFor of ['room', 'connection', 'connection', 'room', 'room'] as const) {
            engine.coreLeft({ reason: 'There is x', back: false, waitingFor }, world);
        }
        const going = 'The Rust engine can\'t play this: there is x. Going back to the standard engine... ';
        const room = `${going}The game waits for the server's state of this system.`;
        expect(notices).toEqual([room, `${going}The connection to the server is down: `
            + 'the game waits for it, and goes on when it is back.', room]);
        engine.coreLeft({ reason: 'There is x', back: true }, world);
        // (A frame that is late.)
        engine.coreLeft({ reason: 'There is x', back: false, waitingFor: 'connection' }, world);
        expect(notices.length).toBe(4);
        expect(lines).toEqual([notices[3]]);
    });

    it('tells it too when the next system refuses, or when the player is gone before it is back', async () => {
        for (const left of [false, true]) {
            [notices, lines] = [[], []];
            const engine = make();
            await engine.beginSession(KEY);
            engine.forEntry();
            engine.entered(undefined);
            engine.live(world);
            if (left) {
                engine.coreLeft({ reason: 'There is x', back: false }, world);
            } else {
                engine.forEntry();
                engine.entered('There is x');
            }
            engine.live(new World());
            await tick();
            expect(lines).toEqual(['The Rust engine can\'t play this: there is x. '
                + 'You are now on the standard engine. Nothing was lost.']);
            expect(notices.at(-1)).toBe(lines[0]);
            engine.endSession();
        }
    });

    it('does not say that nothing was lost when the room is', async () => {
        const engine = make();
        await engine.beginSession(KEY);
        engine.entered(undefined);
        engine.coreLeft({ reason: 'x', back: false }, world);
        engine.lost();
        expect(notices.at(-1)).toBe('The Rust engine can\'t play this: x.');
        expect(lines).toEqual([]);
    });

    it('has the report of a difference beside the words, whichever comes first', async () => {
        const difference: CoreDifference = { tick: 300, fileName: 'a.json', report: '{}' };
        for (const first of [true, false]) {
            reports = [];
            const engine = make('both');
            await engine.beginSession(KEY);
            expect(engine.forEntry()!.kind).toBe('both');
            engine.entered(undefined);
            if (first) { engine.difference(difference); }
            engine.coreLeft({ reason: 'they differ', back: true }, world);
            if (!first) { engine.difference(difference); }
            expect(reports.at(-1)).toBe(difference);
            engine.endSession();
        }
    });

    it('asks the server for the engine and the tables, and names what is missing', async () => {
        const answers: Record<string, () => Response> = {
            '/rust/engine.json': () => Response.json({ engine: null, reason: 'none here' }),
            '/gameData/engineTables.json': () => new Response('{}'),
        };
        const asked: string[] = [];
        const fetchImpl = (async (path: string) => {
            asked.push(path);
            return Object.entries(answers).find(([name]) => path.endsWith(name.split('/').at(-1)!))![1]();
        }) as typeof fetch;
        await expectAsync(loadEngine(fetchImpl)).toBeRejectedWithError(NoEngineError, 'none here');
        expect(asked.length).toBe(2);
        answers['/gameData/engineTables.json'] = () => new Response('', { status: 404 });
        await expectAsync(loadEngine(fetchImpl)).toBeRejectedWithError(NoEngineError, /none here|did not give/);
    });
});
