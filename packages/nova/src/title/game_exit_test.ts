import 'jasmine';
import { ExitKeyEvent, GameExitHost, makeGameExit } from './game_exit.js';

/**
 * A stand-in for the title flow around a running game, with a teardown
 * shaped like client/game_session.ts teardownGame: it awaits (the frame
 * in flight, the transitions bailing out) BEFORE it moves the state to
 * `tearingDown`, and that move throws from any state but a game's, as
 * client_state.ts beginTeardown does.
 */
function harness() {
    let state: 'inSpace' | 'tearingDown' | 'title' | 'desynced' = 'inSpace';
    let killPending = false;
    let uiOwnsEscape = false;
    let shipLost = false;
    /** Resolved to let the teardowns' first await settle. */
    let release!: () => void;
    let gate = new Promise<void>(resolve => release = resolve);
    const log = {
        teardownsStarted: 0,
        teardownsFinished: 0,
        teardownErrors: [] as string[],
        titlesShown: 0,
        killed: [] as string[],
        killCancels: 0,
        toldLost: 0,
    };
    let failNextTeardown = false;
    let shipToSave = async () => { };
    const makeTeardown = () => async () => {
        log.teardownsStarted++;
        await gate;
        if (failNextTeardown) {
            failNextTeardown = false;
            throw new Error('teardown failed');
        }
        if (state !== 'inSpace') {
            const error = `IllegalTransitionError: beginTeardown from ${state}`;
            log.teardownErrors.push(error);
            throw new Error(error);
        }
        state = 'tearingDown';
        await Promise.resolve();
        state = 'title';
        log.teardownsFinished++;
    };
    let teardown: (() => Promise<void>) | undefined = makeTeardown();
    const host: GameExitHost = {
        exitAllowed: () => state === 'inSpace',
        teardown: () => teardown,
        shipToSave: () => shipToSave(),
        clearTeardown: () => { teardown = undefined; },
        showTitle: () => { log.titlesShown++; },
        playerKillPending: () => killPending,
        cancelPlayerKill: () => {
            killPending = false;
            log.killCancels++;
        },
        pilotName: () => 'Ace',
        pilotKilled: name => { log.killed.push(name); },
        shipLost: () => shipLost,
        tellShipLost: () => { log.toldLost++; },
        escapeOwnedByUi: () => uiOwnsEscape,
    };
    const exit = makeGameExit(host);
    /** Presses a key; returns whether the game took it. */
    const press = (key = 'Escape', repeat = false) => {
        let taken = false;
        const event: ExitKeyEvent = {
            key, repeat, preventDefault: () => { taken = true; },
        };
        exit.onKeyDown(event);
        return taken;
    };
    /** Lets every pending promise callback run. */
    const settle = async () => {
        for (let i = 0; i < 20; i++) {
            await Promise.resolve();
        }
    };
    return {
        exit, log, press, settle,
        release: () => release(),
        /** Enter Ship: a new session, with a teardown of its own. */
        enterGame: () => {
            state = 'inSpace';
            gate = new Promise<void>(resolve => release = resolve);
            teardown = makeTeardown();
        },
        state: () => state,
        hasTeardown: () => teardown !== undefined,
        setKillPending: (pending: boolean) => { killPending = pending; },
        setUiOwnsEscape: (owns: boolean) => { uiOwnsEscape = owns; },
        /** Holds the next exit for its ship; returns what lets it go. */
        holdForShip: () => {
            let come!: () => void;
            const ship = new Promise<void>(resolve => come = resolve);
            shipToSave = () => ship;
            return come;
        },
        setShipLost: (lost: boolean) => { shipLost = lost; },
        loseSync: () => { state = 'desynced'; },
        failNextTeardown: () => { failNextTeardown = true; },
    };
}

describe('leaving the game for the title (#343)', () => {
    let errors: jasmine.Spy;
    beforeEach(() => {
        errors = spyOn(console, 'error');
    });

    it('a second Escape while the teardown is still awaiting does not '
        + 'tear the game down twice', async () => {
        const h = harness();
        expect(h.press()).toBeTrue();
        await h.settle();
        // The teardown is waiting for the frame in flight; the state
        // still says the game may be left.
        expect(h.state()).toBe('inSpace');
        expect(h.press()).toBeTrue();
        await h.settle();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.teardownsFinished).toBe(1);
        expect(h.log.teardownErrors).toEqual([]);
        expect(h.log.titlesShown).toBe(1);
        expect(h.log.killed).toEqual([]);
        expect(h.hasTeardown()).toBeFalse();
        expect(errors).not.toHaveBeenCalled();
    });

    it('two presses in the same instant are one exit as well', async () => {
        const h = harness();
        h.press();
        h.press();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.titlesShown).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });

    it('a second exitToTitle joins the exit in flight: both end when the '
        + 'one teardown does', async () => {
        const h = harness();
        const order: string[] = [];
        const first = h.exit.exitToTitle().then(() => order.push('first'));
        await h.settle();
        const second = h.exit.exitToTitle().then(() => order.push('second'));
        await h.settle();
        expect(order).toEqual([]);
        h.release();
        await Promise.all([first, second]);
        expect(order.sort()).toEqual(['first', 'second']);
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.titlesShown).toBe(1);
    });

    it('Escape twice during a death\'s hold unloads the pilot once',
        async () => {
            const h = harness();
            h.setKillPending(true);
            expect(h.press()).toBeTrue();
            await h.settle();
            // The hold was cancelled by the first press, so the second
            // takes the ordinary way out: the same exit.
            expect(h.press()).toBeTrue();
            h.release();
            await h.settle();
            expect(h.log.teardownsStarted).toBe(1);
            expect(h.log.teardownErrors).toEqual([]);
            expect(h.log.killed).toEqual(['Ace']);
            expect(h.log.titlesShown).toBe(1);
            expect(errors).not.toHaveBeenCalled();
        });

    it('a death\'s hold ending while an Escape is being served joins '
        + 'that exit, and the title comes back with the pilot killed',
    async () => {
        const h = harness();
        h.press();
        await h.settle();
        void h.exit.exitKilled();
        await h.settle();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.teardownErrors).toEqual([]);
        expect(h.log.killed).toEqual(['Ace']);
        expect(h.log.titlesShown).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });

    it('an exit that is over does not hold the next session\'s: the '
        + 'guard is the exit in flight, no more', async () => {
        const h = harness();
        h.press();
        h.press();
        h.release();
        await h.settle();
        expect(h.log.titlesShown).toBe(1);
        // Nothing to leave on the title.
        expect(h.press()).toBeFalse();

        h.enterGame();
        h.setKillPending(true);
        h.press();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(2);
        expect(h.log.titlesShown).toBe(2);
        expect(h.log.killed).toEqual(['Ace']);

        // A death's exit does not mark the one after it.
        h.enterGame();
        h.press();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(3);
        expect(h.log.titlesShown).toBe(3);
        expect(h.log.killed).toEqual(['Ace']);
        expect(errors).not.toHaveBeenCalled();
    });

    it('a teardown that throws still shows the title once and frees the '
        + 'guard', async () => {
        const h = harness();
        h.failNextTeardown();
        h.press();
        await h.settle();
        h.press();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.titlesShown).toBe(1);
        expect(h.hasTeardown()).toBeFalse();
        expect(errors).toHaveBeenCalledTimes(1);

        h.enterGame();
        h.press();
        h.release();
        await h.settle();
        expect(h.log.teardownsFinished).toBe(1);
        expect(h.log.titlesShown).toBe(2);
    });

    it('leaves alone what it left alone before: other keys, a key '
        + 'repeat, a dialog that owns Escape, an entry still in flight',
    async () => {
        const h = harness();
        expect(h.press('Enter')).toBeFalse();
        expect(h.press('Escape', true)).toBeFalse();
        h.setUiOwnsEscape(true);
        expect(h.press()).toBeFalse();
        h.setUiOwnsEscape(false);
        await h.settle();
        expect(h.log.teardownsStarted).toBe(0);
        expect(h.log.titlesShown).toBe(0);
        // A game-ending death with no session to leave only drops its
        // hold.
        const none = harness();
        none.exit.exitToTitle();
        none.release();
        await none.settle();
        none.setKillPending(true);
        await none.exit.exitKilled();
        expect(none.log.teardownsStarted).toBe(1);
        expect(none.log.killed).toEqual([]);
        expect(none.log.titlesShown).toBe(1);
    });

    // An Escape in the moment of an arrival (#523).
    it('is kept while the ship it is to save is on its way, and is one exit '
        + 'however often it is pressed', async () => {
        const h = harness();
        const come = h.holdForShip();
        expect(h.press()).toBeTrue();
        await h.settle();
        expect(h.press()).toBeTrue();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(0);
        expect(h.log.titlesShown).toBe(0);
        come();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(1);
        expect(h.log.titlesShown).toBe(1);
        expect(h.state()).toBe('title');
    });

    it('gives way to the lost-sync dialog when sync goes while it waits, '
        + 'and leaves the session to it', async () => {
        const h = harness();
        const come = h.holdForShip();
        h.press();
        await h.settle();
        h.loseSync();
        come();
        h.release();
        await h.settle();
        expect(h.log.teardownsStarted).toBe(0);
        expect(h.log.titlesShown).toBe(0);
        expect(h.hasTeardown()).toBeTrue();
    });

    it('becomes the death\'s exit when the game ends while it waits',
        async () => {
            const h = harness();
            const come = h.holdForShip();
            h.press();
            await h.settle();
            void h.exit.exitKilled();
            come();
            h.release();
            await h.settle();
            expect(h.log.teardownsStarted).toBe(1);
            expect(h.log.killed).toEqual(['Ace']);
            expect(h.log.titlesShown).toBe(1);
        });

    describe('with the player\'s destroyed ship in no world', () => {
        it('the title comes, with what happened, and the pilot stays loaded',
            async () => {
                const h = harness();
                h.setShipLost(true);
                // (The watch says so each frame.)
                void h.exit.exitLost();
                void h.exit.exitLost();
                h.release();
                await h.settle();
                expect(h.log.teardownsStarted).toBe(1);
                expect(h.log.titlesShown).toBe(1);
                expect(h.log.toldLost).toBe(1);
                expect(h.log.killed).toEqual([]);
            });

        it('a ship that is back by then plays on', async () => {
            const h = harness();
            await h.exit.exitLost();
            expect(h.log.teardownsStarted).toBe(0);
            expect(h.state()).toBe('inSpace');
        });

        it('a death that holds the view goes first', async () => {
            const h = harness();
            h.setShipLost(true);
            h.setKillPending(true);
            await h.exit.exitLost();
            expect(h.log.teardownsStarted).toBe(0);
        });

        it('a pilot who was killed hears of that alone', async () => {
            const h = harness();
            h.setShipLost(true);
            h.setKillPending(true);
            void h.exit.exitKilled();
            h.release();
            await h.settle();
            expect(h.log.titlesShown).toBe(1);
            expect(h.log.killed).toEqual(['Ace']);
            expect(h.log.toldLost).toBe(0);
        });

        it('not where the game may not be left', async () => {
            const h = harness();
            h.setShipLost(true);
            h.loseSync();
            await h.exit.exitLost();
            expect(h.log.teardownsStarted).toBe(0);
        });

        for (const comes of [false, true]) {
            it(`an Escape before that is the one exit, and its ship ${comes
                ? 'came' : 'did not come'}`, async () => {
                const h = harness();
                const ship = h.holdForShip();
                h.setShipLost(true);
                h.press();
                void h.exit.exitLost();
                h.setShipLost(!comes);
                ship();
                h.release();
                await h.settle();
                expect(h.log.teardownsStarted).toBe(1);
                expect(h.log.titlesShown).toBe(1);
                expect(h.log.toldLost).toBe(comes ? 0 : 1);
            });
        }
    });
});
