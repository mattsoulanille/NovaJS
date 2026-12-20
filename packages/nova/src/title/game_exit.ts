/**
 * Leaving the game for the title screen: Escape while flying
 * (`exitToTitle`) and the end of a game-ending death's hold
 * (`exitKilled`). Kept apart from title_flow.ts so that it can be driven
 * without a browser.
 *
 * ONE EXIT AT A TIME (#343). The teardown (client/game_session.ts
 * teardownGame) awaits the frame in flight and every transition that is
 * bailing out before it moves the client state to `tearingDown`, and
 * until then the state still says the game may be left. A second request
 * in that window (a quick double Escape, or a death's hold ending while
 * an Escape is being served) used to run the teardown a second time,
 * concurrently: the second run got ahead of the first, which then failed
 * against the title state, showed the title again (a second ticker, so
 * the title ran at double speed) and, if the player had already pressed
 * Enter Ship, tore down the NEW session. Both ways out therefore share
 * one in-flight exit: a request made while it runs joins it.
 */

/** What the exit needs of the title flow. */
export interface GameExitHost {
    /** Whether the client state lets the game be left right now. */
    exitAllowed(): boolean;
    /**
     * The running session's teardown; undefined while no game is up
     * (and while an entry is still in flight and owns the session).
     */
    teardown(): (() => Promise<void>) | undefined;
    /** The session is gone: forget its teardown. */
    clearTeardown(): void;
    showTitle(): void;
    /** Whether a game-ending death is holding the view (player_death). */
    playerKillPending(): boolean;
    cancelPlayerKill(): void;
    /** The name for "<pilot> has been killed". */
    pilotName(): string;
    /** Unloads the killed pilot and sets the title's line about it. */
    pilotKilled(name: string): void;
    /** A menu, dialog or text field owns Escape. */
    escapeOwnedByUi(): boolean;
}

/** The part of a keydown event the Escape handler reads. */
export interface ExitKeyEvent {
    readonly key: string;
    readonly repeat: boolean;
    preventDefault(): void;
}

export interface GameExit {
    /**
     * Escape while flying: save, remove the player's ship for every
     * peer, tear the session down and show the title again.
     */
    exitToTitle(): Promise<void>;
    /**
     * A death with "Respawn after death" off, once the view has held:
     * leave WITHOUT a save (the session's saves stopped at the hit, so
     * the pilot stays at its last save), unload the pilot and show the
     * title with no pilot loaded and "<pilot> has been killed"
     * (reference "The player's death (death)").
     */
    exitKilled(): Promise<void>;
    /** The document's keydown listener. */
    onKeyDown(event: ExitKeyEvent): void;
}

export function makeGameExit(host: GameExitHost): GameExit {
    /** The exit in flight, if any: every request joins it. */
    let exiting: Promise<void> | undefined;
    /**
     * Set when the exit in flight is (or has become) a death's: the
     * title then comes back with the pilot unloaded. A death that ends
     * its hold while an Escape's exit is tearing down does not start a
     * second teardown; it turns that exit into its own.
     */
    let killedPilot: string | undefined;

    const exit = (teardown: () => Promise<void>): Promise<void> => {
        exiting ??= (async () => {
            try {
                await teardown();
            } catch (e) {
                console.error(killedPilot === undefined
                    ? 'Failed to exit to title:'
                    : 'Failed to exit to title after a death:', e);
            }
            host.clearTeardown();
            if (killedPilot !== undefined) {
                host.pilotKilled(killedPilot);
            }
            host.showTitle();
        })().finally(() => {
            exiting = undefined;
            killedPilot = undefined;
        });
        return exiting;
    };

    const exitToTitle = async (): Promise<void> => {
        if (exiting) {
            return exiting;
        }
        // No teardown yet means startGame has not resolved: the entry is
        // still in flight and owns the session. Showing the title now
        // would leave it to mount the space view over the title art.
        const teardown = host.teardown();
        if (!host.exitAllowed() || teardown === undefined) {
            return;
        }
        return exit(teardown);
    };

    const exitKilled = async (): Promise<void> => {
        host.cancelPlayerKill();
        const teardown = host.teardown();
        if (teardown === undefined) {
            return;
        }
        killedPilot ??= host.pilotName();
        return exit(teardown);
    };

    // Escape returns to the title, but ONLY while actually flying: a
    // landed menu / dialog / text field owns (or reserves) Escape, so
    // stand down whenever one is up. During a hyperspace jump the key is
    // simply dropped (exitAllowed), not held for the arrival. The state
    // machine knows the spaceport dock; starmap/gate map/player
    // info/hail/boarding set MenuControls.focused; text inputs are caught
    // by isTextEntryActive.
    //
    // A key REPEAT never quits. In fullscreen Escape reaches the game
    // (client/fullscreen.ts installEscapeKeyLock), and holding it is how
    // Chrome leaves fullscreen: a hold that began in the spaceport (its
    // first press lifts off) or over a dialog (its first press closes it)
    // must not go on to quit the game once the ship is flying.
    //
    // A second press while the exit is in flight is the game's too (it
    // is not passed on to the browser), and joins that exit.
    const onKeyDown = (event: ExitKeyEvent): void => {
        if (event.key !== 'Escape' || event.repeat
            || !host.exitAllowed()
            || host.teardown() === undefined) {
            return;
        }
        if (host.escapeOwnedByUi()) {
            return;
        }
        event.preventDefault();
        // During a game-ending death's hold, Escape cuts the hold short:
        // the title still comes back with no pilot loaded.
        void (host.playerKillPending() ? exitKilled() : exitToTitle());
    };

    return { exitToTitle, exitKilled, onKeyDown };
}
