import 'jasmine';
import * as PIXI from 'pixi.js';
import { BehaviorSubject } from 'rxjs';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { ClientState, ClientStateSlot } from './client_state.js';
import type { DisplayAssetDataInterface } from './gamedata/display_asset_data.js';
import { SessionHost, startGame } from './game_session.js';
import type { ClientRuntime } from './runtime.js';
import {
    isEntryLeft, SERVER_WAIT_LEAVE_GRACE_MS,
    SERVER_WAIT_NOTICE_MS, waitForServer, watchTransitWait,
} from './server_wait.js';
import { SERVER_WAIT_TEXT, showServerWait } from './server_wait_notice.js';
import { SessionTransitions } from './session_transitions.js';

/**
 * The wait for the server's first message (#536): it says what it is for,
 * Escape leads back to the title, and whichever comes first, the id or the
 * Escape, there is one outcome. Headless: what the box holds and which keys
 * it takes, not what it looks like.
 */
describe('waiting for the server', () => {
    beforeAll(() => installHeadlessPixi());
    beforeEach(() => { jasmine.clock().install(); });
    afterEach(() => {
        jasmine.clock().uninstall();
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    const texts = (container: PIXI.Container): string[] =>
        container.children.flatMap(child => [
            ...(child instanceof PIXI.Text ? [child.text] : []),
            ...(child instanceof PIXI.Container ? texts(child) : []),
        ]);

    /** Lets everything that is only waiting for its turn run. */
    const settle = async () => {
        for (let i = 0; i < 50; i++) {
            await Promise.resolve();
        }
    };

    /** The page: its stage and its keys. */
    function makePage() {
        const stage = new PIXI.Container();
        const listeners = new Set<(event: unknown) => void>();
        const layouts = new Set<() => void>();
        const show = (leave: (() => void) | undefined) => showServerWait({
            displayAssets: displayAssets(), stage,
            layout: () => ({ width: 801, height: 600, scale: 2 }),
            onDisplayScale: listener => {
                layouts.add(listener);
                return () => { layouts.delete(listener); };
            },
            keys: {
                addEventListener: (_: string, l: any) => { listeners.add(l); },
                removeEventListener: (_: string, l: any) => {
                    listeners.delete(l);
                },
            } as Pick<Document, 'addEventListener' | 'removeEventListener'>,
        }, leave);
        const press = (key: string) => {
            for (const listener of [...listeners]) {
                listener({ key, preventDefault: () => { } });
            }
        };
        return {
            stage, show, press,
            waiting: () => texts(stage).includes(SERVER_WAIT_TEXT),
            /** Whether the wait has left nothing behind. */
            clean: () => stage.children.length === 0 && listeners.size === 0
                && layouts.size === 0 && MenuControls.focused === undefined,
        };
    }

    function makeCommunicator() {
        const identity = new BehaviorSubject<string | undefined>(undefined);
        const communicator = {
            uuid: undefined as string | undefined, identity,
        };
        const answer = () => {
            communicator.uuid = 'me';
            identity.next('me');
        };
        return { communicator, answer };
    }

    describe('the wait', () => {
        function start(canLeave = true) {
            const page = makePage();
            const { communicator, answer } = makeCommunicator();
            let outcome = 'waiting';
            const done = waitForServer(communicator,
                { show: page.show, canLeave }).then(
                () => { outcome = 'entered'; },
                e => { outcome = isEntryLeft(e) ? 'left' : `failed: ${e}`; });
            return {
                ...page, answer, done, outcome: () => outcome,
                clean: () => page.clean() && !communicator.identity.observed,
            };
        }

        it('is none at all when the id is there', async () => {
            const { communicator, answer } = makeCommunicator();
            answer();
            const show = jasmine.createSpy('show');
            await waitForServer(communicator, { show, canLeave: true });
            jasmine.clock().tick(SERVER_WAIT_NOTICE_MS * 2);
            expect(show).not.toHaveBeenCalled();
        });

        it('says so after two seconds, and not when the id comes before',
            async () => {
                const quick = start();
                jasmine.clock().tick(SERVER_WAIT_NOTICE_MS - 1);
                expect(quick.waiting()).toBeFalse();
                quick.answer();
                await settle();
                // ...and it does not wait for an Escape nobody had reason
                // to press.
                expect(quick.outcome()).toBe('entered');
                jasmine.clock().tick(SERVER_WAIT_NOTICE_MS);
                expect(quick.clean()).toBeTrue();

                const slow = start();
                jasmine.clock().tick(SERVER_WAIT_NOTICE_MS);
                expect(slow.waiting()).toBeTrue();
                expect(slow.outcome()).toBe('waiting');
            });

        it('takes the text down as the id comes, and goes on', async () => {
            const wait = start();
            jasmine.clock().tick(30_000);
            expect(wait.waiting()).toBeTrue();
            wait.answer();
            await settle();
            expect(wait.waiting()).toBeFalse();
            jasmine.clock().tick(SERVER_WAIT_LEAVE_GRACE_MS);
            await settle();
            expect(wait.outcome()).toBe('entered');
            expect(wait.clean()).toBeTrue();
        });

        it('is left by Escape', async () => {
            const wait = start();
            jasmine.clock().tick(5000);
            wait.press('Escape');
            await settle();
            expect(wait.outcome()).toBe('left');
            expect(wait.clean()).toBeTrue();
        });

        it('is left by Return, which presses the box\'s Cancel', async () => {
            const wait = start();
            jasmine.clock().tick(5000);
            wait.press('Enter');
            await settle();
            expect(wait.outcome()).toBe('left');
            expect(wait.clean()).toBeTrue();
        });

        for (const turn of ['in the same moment', 'a moment apart']) {
            const between = async () => {
                if (turn === 'a moment apart') {
                    await settle();
                    jasmine.clock().tick(SERVER_WAIT_LEAVE_GRACE_MS - 1);
                    await settle();
                }
            };

            it(`is left when the Escape comes before the id, ${turn}`,
                async () => {
                    const wait = start();
                    jasmine.clock().tick(5000);
                    wait.press('Escape');
                    await between();
                    wait.answer();
                    jasmine.clock().tick(10_000);
                    await settle();
                    expect(wait.outcome()).toBe('left');
                    expect(wait.clean()).toBeTrue();
                });

            it(`is left when the Escape comes after the id, ${turn}`,
                async () => {
                    const wait = start();
                    jasmine.clock().tick(5000);
                    wait.answer();
                    await between();
                    wait.press('Escape');
                    jasmine.clock().tick(10_000);
                    await settle();
                    expect(wait.outcome()).toBe('left');
                    expect(wait.clean()).toBeTrue();
                });
        }

        it('only tells where there is no title to go back to', async () => {
            const wait = start(false);
            jasmine.clock().tick(5000);
            expect(texts(wait.stage)).toEqual([SERVER_WAIT_TEXT]);
            wait.press('Escape');
            wait.press('Enter');
            await settle();
            expect(wait.outcome()).toBe('waiting');
            wait.answer();
            await settle();
            expect(wait.outcome()).toBe('entered');
            expect(wait.clean()).toBeTrue();
        });

        it('goes on without its text when that cannot be drawn', async () => {
            spyOn(console, 'warn');
            const { communicator, answer } = makeCommunicator();
            let entered = false;
            void waitForServer(communicator, {
                show: () => { throw new Error('no picture'); }, canLeave: true,
            }).then(() => { entered = true; });
            jasmine.clock().tick(5000);
            await settle();
            expect(entered).toBeFalse();
            answer();
            await settle();
            expect(entered).toBeTrue();
        });
    });

    describe('an entry', () => {
        const globals = globalThis as unknown as { window?: unknown };
        let hadWindow: unknown;
        beforeEach(() => {
            hadWindow = globals.window;
            globals.window = { location: { search: '' } };
        });
        afterEach(() => { globals.window = hadWindow; });

        /**
         * startGame as far as the player's own preparation, which is where
         * a pilot is first read: `ids` stands for it, and refuses.
         */
        function makeSession() {
            const page = makePage();
            const { communicator, answer } = makeCommunicator();
            const state = new ClientStateSlot();
            const transitions = new SessionTransitions();
            const begin = spyOn(transitions, 'begin').and.callThrough();
            let prepared = 0;
            const gameData = {
                get ids() {
                    prepared++;
                    return Promise.reject(new Error('as far as this goes'));
                },
            };
            const resumeSaving = jasmine.createSpy('resumeSaving');
            // (Of a page on `?engine=rust`: it copies the pilot and marks
            // what is saved, so it is part of what must not begin yet.)
            const beginEngine = jasmine.createSpy('beginSession')
                .and.callFake(async () => { expect(prepared).toBe(0); });
            const runtime = {
                engine: { beginSession: beginEngine, endSession: () => { } },
                communicator, state, transitions, gameData, multiRoom: {},
                fleet: { reset: () => { } }, saves: { resumeSaving },
            } as unknown as ClientRuntime;
            const enter = () => {
                let outcome = 'entering';
                void startGame(runtime, {
                    serverWait: { show: page.show, canLeave: true },
                } as unknown as SessionHost).catch(e => {
                    outcome = isEntryLeft(e) ? 'left' : String(e);
                });
                return () => outcome;
            };
            return {
                ...page, answer, state, transitions, begin, beginEngine, enter,
                resumeSaving, prepared: () => prepared,
                world: () => (globals.window as { world?: unknown }).world,
            };
        }

        /** World building goes through real promises, many of them. */
        const reaches = async (what: () => boolean) => {
            for (let i = 0; i < 100_000 && !what(); i++) {
                await Promise.resolve();
            }
            expect(what()).toBeTrue();
        };

        it('builds no world and reads no pilot before the id is there',
            async () => {
                const session = makeSession();
                const outcome = session.enter();
                jasmine.clock().tick(60_000);
                await settle();
                expect(session.state.state.kind).toBe('entering');
                expect(session.world()).toBeUndefined();
                expect(session.begin).not.toHaveBeenCalled();
                expect(session.beginEngine).not.toHaveBeenCalled();
                expect(session.prepared()).toBe(0);

                session.answer();
                jasmine.clock().tick(SERVER_WAIT_LEAVE_GRACE_MS);
                await reaches(() => outcome() !== 'entering');
                expect(session.world()).toBeDefined();
                expect(session.prepared()).toBe(1);
                expect(session.beginEngine).toHaveBeenCalledTimes(1);
                // This entry fails further on, and the text is gone.
                expect(outcome()).toContain('as far as this goes');
                expect(session.clean()).toBeTrue();
                expect(session.state.state.kind).toBe('title');
            });

        for (const order of ['Escape, id', 'id, Escape']) {
            it(`is left for the title (${order}), with nothing behind it, `
                + 'and the next one enters once', async () => {
                    const session = makeSession();
                    const left = session.enter();
                    jasmine.clock().tick(5000);
                    if (order === 'Escape, id') {
                        session.press('Escape');
                        session.answer();
                    } else {
                        session.answer();
                        session.press('Escape');
                    }
                    jasmine.clock().tick(10_000);
                    await settle();
                    expect(left()).toBe('left');
                    expect(session.state.state).toEqual({ kind: 'title' });
                    expect(session.begin).not.toHaveBeenCalled();
                    expect(session.beginEngine).not.toHaveBeenCalled();
                    expect(session.transitions.isOpen).toBeFalse();
                    expect(session.world()).toBeUndefined();
                    expect(session.resumeSaving).not.toHaveBeenCalled();
                    expect(session.prepared()).toBe(0);
                    expect(session.clean()).toBeTrue();

                    const again = session.enter();
                    await reaches(() => again() !== 'entering');
                    expect(again()).toContain('as far as this goes');
                    expect(session.begin).toHaveBeenCalledTimes(1);
                    expect(session.prepared()).toBe(1);
                });
        }

        it('is left while the id still does not come, and waits again',
            async () => {
                const session = makeSession();
                const left = session.enter();
                jasmine.clock().tick(5000);
                session.press('Escape');
                await settle();
                expect(left()).toBe('left');

                const again = session.enter();
                jasmine.clock().tick(5000);
                expect(session.waiting()).toBeTrue();
                session.answer();
                jasmine.clock().tick(SERVER_WAIT_LEAVE_GRACE_MS);
                await reaches(() => again() !== 'entering');
                // The first entry did not wake up with it.
                expect(session.prepared()).toBe(1);
                expect(session.begin).toHaveBeenCalledTimes(1);
            });
    });

    describe('between systems', () => {
        function start() {
            const page = makePage();
            const connected = new BehaviorSubject(true);
            const slot = new ClientStateSlot();
            const go = (kind: ClientState['kind']) =>
                slot.apply(() => ({ kind }) as ClientState);
            const stop = watchTransitWait(slot, connected, page.show);
            go('inSpace');
            return { ...page, connected, go, stop };
        }

        it('says so while the connection is down, and takes no key',
            async () => {
                const page = start();
                page.go('transit');
                jasmine.clock().tick(10_000);
                expect(page.waiting()).toBeFalse();
                page.connected.next(false);
                jasmine.clock().tick(SERVER_WAIT_NOTICE_MS - 1);
                expect(page.waiting()).toBeFalse();
                jasmine.clock().tick(1);
                expect(texts(page.stage)).toEqual([SERVER_WAIT_TEXT]);
                expect(MenuControls.focused).toBeUndefined();
                page.connected.next(true);
                expect(page.clean()).toBeTrue();
            });

        it('takes the text down when the journey ends any other way', () => {
            for (const end of ['inSpace', 'stranded', 'tearingDown'] as const) {
                const page = start();
                page.connected.next(false);
                page.go('transit');
                jasmine.clock().tick(5000);
                expect(page.waiting()).toBeTrue();
                page.go(end);
                expect(page.clean()).withContext(end).toBeTrue();
                jasmine.clock().tick(5000);
                expect(page.clean()).withContext(end).toBeTrue();
            }
        });

        it('says nothing in a system, or for a line that is soon back', () => {
            const page = start();
            page.connected.next(false);
            jasmine.clock().tick(60_000);
            expect(page.clean()).toBeTrue();
            page.go('transit');
            jasmine.clock().tick(SERVER_WAIT_NOTICE_MS - 1);
            page.connected.next(true);
            jasmine.clock().tick(5000);
            expect(page.clean()).toBeTrue();
        });
    });
});
