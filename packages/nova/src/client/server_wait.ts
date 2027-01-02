/**
 * ============================================================================
 * Waiting for the server (#536)
 * ============================================================================
 *
 * Enter Ship needs this page's peer id, which the server's first message
 * brings. While that message does not come (a slow line, a server that is
 * just starting) there is nothing to enter, and the entry waits for as long
 * as it takes. The title is hidden by then, so the wait used to be a black
 * screen that answered to nothing, however long it lasted.
 *
 * Now the wait says what it is for once it has lasted SERVER_WAIT_NOTICE_MS,
 * and Escape (or the box's Cancel) leads back to the title. It is the FIRST
 * thing an entry does (client/game_session.ts enterSession): no world is
 * built, no session is open and nothing of the pilot has been read, so there
 * is nothing to undo when the player leaves, and nothing to save.
 *
 * ONE OUTCOME. The id and the Escape are two events of the page, and the
 * first of them settles the wait, except that an Escape in the moment after
 * the id still counts (SERVER_WAIT_LEAVE_GRACE_MS): the player pressed it at
 * a text that was on the screen. Whichever it is, the other then does
 * nothing.
 *
 * The same text covers a journey between systems whose line has dropped
 * ({@link watchTransitWait}), where there is no leaving: the ship is in no
 * world, so there would be nothing to save, and a hyperspace jump drops
 * Escape in any case (client_state.ts canExitToTitle).
 *
 * Client-local: nothing here touches simulation state or the wire.
 */
import type { Observable } from 'rxjs';
import type { CommunicatorClient } from '../communication/communicator_client.js';
import type { ClientStateSlot } from './client_state.js';

/** How long a wait lasts before it says what it is for. */
export const SERVER_WAIT_NOTICE_MS = 2000;

/**
 * How long after the id an Escape still leads back to the title, when the
 * text was up: about the time a person takes to see it go. An entry that
 * never showed the text does not wait for this.
 */
export const SERVER_WAIT_LEAVE_GRACE_MS = 250;

/** The player left the entry while it waited for the server. */
export class EntryLeftError extends Error {
    constructor() {
        super('The player went back to the title while the game waited for '
            + 'the server');
        this.name = 'EntryLeftError';
    }
}

/** Whether `e` is an {@link EntryLeftError}: nothing failed. */
export function isEntryLeft(e: unknown): e is EntryLeftError {
    return e instanceof EntryLeftError;
}

/** The text on the screen (client/server_wait_notice.ts). */
export interface ShownServerWait {
    /** Takes the text down. Escape is still heard. */
    hide(): void;
    /** The wait is over: takes everything down. */
    close(): void;
}

/** What an entry's wait needs of the page. */
export interface ServerWaitHost {
    /** Puts the text up. `leave` is undefined where Escape leads nowhere. */
    show(leave: (() => void) | undefined): ShownServerWait;
    /** Whether there is a title to go back to. */
    readonly canLeave: boolean;
}

/**
 * Resolves once the server has given this page its peer id; rejects with
 * {@link EntryLeftError} if the player goes back to the title first.
 */
export async function waitForServer(
    communicator: Pick<CommunicatorClient, 'uuid' | 'identity'>,
    host: ServerWaitHost,
    { noticeMs = SERVER_WAIT_NOTICE_MS,
        graceMs = SERVER_WAIT_LEAVE_GRACE_MS } = {}): Promise<void> {
    if (communicator.uuid) {
        return;
    }
    let shown: ShownServerWait | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => { };
    try {
        await new Promise<void>((resolve, reject) => {
            const leave = host.canLeave
                ? () => reject(new EntryLeftError()) : undefined;
            timer = setTimeout(() => {
                try {
                    shown = host.show(leave);
                } catch (e) {
                    // The wait goes on without its text.
                    console.warn('Failed to show the wait for the server:', e);
                }
            }, noticeMs);
            const subscription = communicator.identity.subscribe(uuid => {
                if (!uuid) {
                    return;
                }
                clearTimeout(timer);
                if (!shown || !leave) {
                    resolve();
                    return;
                }
                shown.hide();
                timer = setTimeout(resolve, graceMs);
            });
            unsubscribe = () => subscription.unsubscribe();
        });
    } finally {
        clearTimeout(timer);
        unsubscribe();
        shown?.close();
    }
}

/**
 * Shows the text, and no more than the text, while the player is between
 * systems and the connection is down for longer than `noticeMs`. For the
 * lifetime of the page; returns the way to stop it.
 */
export function watchTransitWait(
    state: Pick<ClientStateSlot, 'state' | 'subscribe'>,
    connected: Observable<boolean>, show: ServerWaitHost['show'],
    noticeMs = SERVER_WAIT_NOTICE_MS): () => void {
    let up = true;
    let waiting = false;
    let shown: ShownServerWait | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
        const wait = !up && state.state.kind === 'transit';
        if (wait === waiting) {
            return;
        }
        waiting = wait;
        clearTimeout(timer);
        shown?.close();
        shown = undefined;
        if (wait) {
            timer = setTimeout(() => { shown = show(undefined); }, noticeMs);
        }
    };
    const subscription = connected.subscribe(now => {
        up = now;
        settle();
    });
    const unsubscribe = state.subscribe(settle);
    return () => {
        subscription.unsubscribe();
        unsubscribe();
        clearTimeout(timer);
        shown?.close();
        shown = undefined;
    };
}
