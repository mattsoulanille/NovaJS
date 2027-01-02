import type { World } from 'nova_ecs/world';
import { DID_NOT_AGREE } from '../communication/convictions.js';
import type { EngineRequest } from '../communication/engine_cores.js';
import { NO_ROOM, NOT_LET_IN } from '../communication/simulation_core.js';
import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { fetchEngine } from '../rust_engine/fetch_engine.js';
import type { PilotRecord } from '../title/pilot_registry.js';
import { clientStorage, installClientStorage } from './client_storage.js';
import type { PilotStore } from './pilot_store.js';
import { KeptWorker } from './kept_worker.js';
import { copyBeforeRust, NoRustCopyError } from './rust_copies.js';
import { markingStorage } from './rust_mark.js';
import type { EngineLeft } from '../communication/simulation_frame.js';

/**
 * ============================================================================
 * Which engine plays (docs/rust_engine.md)
 * ============================================================================
 *
 * `?engine=rust` plays on the Rust engine and `?engine=both` on both, compared
 * tick for tick. Any other page has no EngineSwitch: it fetches nothing of
 * Rust, copies no pilot and shows nothing (ClientRuntime.engine is undefined).
 *
 * The standard engine is always there to fall back on, and the player is told
 * in words each time it takes over: at the start of a session (no engine on the
 * server, no copy of the pilot, no room to join), or in the middle of one, when
 * the simulation host leaves its core (SimulationCore.refusal). After that this
 * page stays on the standard engine until it is loaded again. Only a pilot
 * that could not be copied is asked about anew at its next session.
 */

export type EngineKind = EngineRequest['kind'];

/** What the page's address asks for; undefined: the standard engine. */
export function askedEngine(query: URLSearchParams): EngineKind | undefined {
    const asked = query.get('engine');
    return asked === 'rust' || asked === 'both' ? asked : undefined;
}

export type LoadedEngine = Omit<EngineRequest, 'kind'>;

/** Fetching the engine and the tables ends after this. */
export const ENGINE_LOAD_LIMIT_MS = 60_000;

/** The message line has one message at a time, and a system begins with the
 * one of the arrival (status_message_plugin.ts STATUS_LINE_HOLD_MS). */
const ARRIVAL_LINE_MS = 8_200;

/** Why there is no Rust engine for this page: `message` goes on from "You are
 * on the standard engine: ", without a full stop. */
export class NoEngineError extends Error {
    override readonly name = 'NoEngineError';
}

/** What a page cannot have Rust for, whatever the server has. */
export function engineUnfit(page: {
    /** Plays the player's own game files, or without a server. */
    readonly ownFiles: boolean,
    /** DEBUG_FLAGS.projectileEntities. */
    readonly projectileEntities: boolean,
}): string | undefined {
    if (page.ownFiles) {
        return 'the Rust engine can\'t read game files of your own yet';
    }
    if (page.projectileEntities) {
        return 'the Rust engine can\'t show shots as entities, which a debug setting asks for';
    }
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.compileStreaming !== 'function') {
        return 'this browser can\'t run the Rust engine';
    }
    return undefined;
}

/** The engine and the game's tables, from the server. */
export async function loadEngine(fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<LoadedEngine> {
    const [engine, tables] = await Promise.all([
        fetchEngine('', fetchImpl),
        fetchImpl('/gameData/engineTables.json').then(async response => {
            if (!response.ok) {
                throw new NoEngineError('the server did not give the game\'s data for the Rust engine');
            }
            return new Uint8Array(await response.arrayBuffer());
        }),
    ]);
    if (!engine.module) {
        throw new NoEngineError(engine.reason);
    }
    return { module: engine.module, tables };
}

/** What the player sees of it (engine_notice.ts). */
export interface EngineView {
    /** The small label. */
    label(text: string): void;
    /** Stays until it is clicked away, and comes back by the label. `closed`:
     * only by the label. */
    notice(text: string, report?: CoreDifference, closed?: boolean): void;
}

export interface EngineSwitchDeps {
    /** Why this page cannot have Rust, if it cannot (engineUnfit). */
    readonly unfit: () => string | undefined;
    readonly load: () => Promise<LoadedEngine>;
    readonly view: EngineView;
    readonly store: () => PilotStore | undefined;
    /** A simulation worker. */
    readonly makeWorker: () => Worker;
    /** Shows `text` in the game's own message line, if `world` is on the
     * screen. */
    readonly showLine: (world: World, text: string) => void;
    readonly loadLimitMs?: number;
    readonly arrivalLineMs?: number;
}

/** A reason within a sentence: no capital at its start but that of the engine's
 * name, the one name that any begins with, and no full stop. */
export function within(reason: string): string {
    return reason.trim().replace(/[.\s]+$/, '')
        .replace(/^(?!Rust )[A-Z](?=[a-z]* )/, letter => letter.toLowerCase());
}

/** Why Rust was left, in a sentence. That two don't agree says nothing of what
 * the engine can play. */
function why(reason: string): string {
    return reason === DID_NOT_AGREE ? `${reason}.` : `The Rust engine can't play this: ${within(reason)}.`;
}

/** Reasons that say nothing of what the engine can play. */
const NO_FAULT: ReadonlySet<string> = new Set([NO_ROOM, NOT_LET_IN]);

function onStandard(reason: string): string {
    return `You are on the standard engine: ${within(reason)}.`;
}

const LABELS: Record<EngineKind, string> = {
    rust: 'Rust engine', both: 'Rust engine, compared with the standard one',
};
/** What is said while there is no engine to play on. The picture stands still
 * for as long, and without a connection that has no end. */
const WAITING = {
    connection: 'The connection to the server is down: the game waits for it, and goes on when it is back.',
    room: 'The game waits for the server\'s state of this system.',
};
const STANDARD_LABEL = 'Standard engine (why?)';

export class EngineSwitch {
    /** Plays the systems that forEntry has an engine for. */
    readonly worker: KeptWorker;
    private loaded?: LoadedEngine;
    private readonly loading: Promise<void>;
    /** This page is on the standard engine until it is loaded again. */
    private standard = false;
    /** This session is on Rust. */
    private playing = false;
    /** Rust has played a system on this page. */
    private hasPlayed = false;
    /** Why, while the host is on its way back to the standard engine. */
    private leaving?: string;
    /** What the player was told that it waits for. */
    private waitingFor?: EngineLeft['waitingFor'];
    /** For the message line, once there is a world to show it in. */
    private line?: string;
    private lineTimer?: ReturnType<typeof setTimeout>;
    private report?: CoreDifference;
    private notice?: string;
    private unmark?: () => void;

    constructor(readonly kind: EngineKind, private readonly deps: EngineSwitchDeps) {
        this.worker = new KeptWorker(deps.makeWorker);
        this.loading = this.load();
    }

    private async load(): Promise<void> {
        if (this.isUnfit()) {
            return;
        }
        this.deps.view.label(`${LABELS[this.kind]} (loading)`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            this.loaded = await Promise.race([this.deps.load(), new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new NoEngineError(
                    'the Rust engine did not arrive in time')),
                    this.deps.loadLimitMs ?? ENGINE_LOAD_LIMIT_MS);
            })]);
            this.deps.view.label(LABELS[this.kind]);
        } catch (e) {
            console.warn('No Rust engine:', e);
            this.stayOnStandard(e instanceof NoEngineError ? e.message
                : 'the Rust engine could not be loaded');
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * The first thing of a session, before anything of the pilot at `saveKey`
     * is read or written: if Rust can play, the pilot is copied. Never rejects,
     * and ends in time: then the session is on the standard engine.
     */
    async beginSession(saveKey: string, pilot?: PilotRecord): Promise<void> {
        this.titleUp = false;
        this.leaveSession();
        await this.loading;
        if (this.standard || this.isUnfit()) {
            return;
        }
        try {
            const texts = await copyBeforeRust(this.deps.store(), saveKey, pilot ? { pilot } : {});
            const storage = clientStorage()!;
            installClientStorage(markingStorage(storage, saveKey, texts));
            this.unmark = () => installClientStorage(storage);
            this.playing = true;
            this.deps.view.label(LABELS[this.kind]);
        } catch (e) {
            console.warn('No copy of the pilot:', e);
            this.say('You are on the standard engine: the Rust engine plays only a pilot that is '
                + 'copied first, and that failed: '
                + (e instanceof NoRustCopyError ? within(e.message)
                    : 'something went wrong in this page') + '.');
        }
    }

    /**
     * The title is drawn (`up`), or is not the place to enter the game from
     * (the preferences are open): the first system's worker is made while the
     * player reads it, if Rust is to play. Should it fail, nothing is said:
     * the first entry makes another.
     */
    async atTitle(up: boolean): Promise<void> {
        this.titleUp = up;
        if (!up) {
            this.worker.end();
            return;
        }
        await this.loading;
        if (this.titleUp && !this.standard && this.loaded && this.deps.unfit() === undefined) {
            this.worker.prepare(this.loaded);
        }
    }
    private titleUp = false;

    /** After the session's last save. */
    endSession(): void {
        this.leaveSession();
        this.worker.end();
        clearTimeout(this.lineTimer);
        this.line = undefined;
    }

    private leaveSession(): void {
        this.unmark?.();
        this.unmark = undefined;
        this.playing = false;
    }

    /** For the worker of the system that is entered; undefined: the standard
     * engine plays it. */
    forEntry(): EngineRequest | undefined {
        if (this.playing && !this.standard && !this.isUnfit() && this.loaded) {
            return { kind: this.kind, ...this.loaded };
        }
        // (The standard engine has a new worker for each system.)
        this.worker.end();
        return undefined;
    }

    /** (A debug setting can change at any time.) */
    private isUnfit(): boolean {
        const unfit = this.deps.unfit();
        if (unfit !== undefined) {
            this.stayOnStandard(unfit);
        }
        return unfit !== undefined;
    }

    /** That worker is in its room: on Rust, or not, and why. With
     * `alongside` the page has a notice of its own to show about this entry:
     * it takes what is said here along, which is returned, so that the player
     * has one notice to read. */
    entered(refusal: string | undefined, alongside = false): string | undefined {
        if (refusal === undefined) {
            this.hasPlayed = true;
            return undefined;
        }
        if (this.hasPlayed) {
            this.back(refusal, alongside);
        } else {
            this.stayOnStandard(refusal, alongside);
        }
        return this.notice;
    }

    /** The host left Rust in the middle of a system (a frame says so). */
    coreLeft({ reason, back, waitingFor }: EngineLeft, world: World): void {
        if (back) {
            if (!this.standard || this.leaving !== undefined) {
                this.back(reason);
                this.showLine(world);
            }
        } else if (!this.standard || (this.leaving !== undefined
            && waitingFor !== undefined && waitingFor !== this.waitingFor)) {
            this.toStandard();
            this.leaving = reason;
            this.waitingFor = waitingFor;
            this.show(`${why(reason)} `
                + 'Going back to the standard engine...'
                + (waitingFor ? ` ${WAITING[waitingFor]}` : ''));
        }
    }

    /** The host could not get back into the room at all: the lost-sync dialog
     * says what now (resync_failure.ts), and this why. */
    lost(): void {
        if (this.leaving !== undefined) {
            this.show(why(this.leaving));
            this.leaving = undefined;
        }
    }

    /** `world` is the one on the screen from now on. */
    live(world: World): void {
        if (this.leaving !== undefined) {
            // The system that Rust left was itself left before the host was
            // back: this one is on the standard engine from the start.
            this.back(this.leaving);
        }
        if (this.line !== undefined) {
            clearTimeout(this.lineTimer);
            this.lineTimer = setTimeout(() => this.showLine(world),
                this.deps.arrivalLineMs ?? ARRIVAL_LINE_MS);
        }
    }

    private showLine(world: World): void {
        if (this.line !== undefined) {
            this.deps.showLine(world, this.line);
            this.line = undefined;
        }
    }

    /** `both`, and the engines differed; or the room convicted this page twice
     * (communication/convictions.ts). The refusal says so to the player. */
    difference(difference: CoreDifference): void {
        this.report = difference;
        if (this.notice !== undefined) {
            this.deps.view.notice(this.notice, difference);
        }
    }

    private back(reason: string, closed = false): void {
        this.toStandard();
        this.leaving = undefined;
        this.say(NO_FAULT.has(reason) ? `${onStandard(reason)} Nothing was lost.`
            : `${why(reason)} You are now on the standard engine. Nothing was lost.`, closed);
    }

    private stayOnStandard(reason: string, closed = false): void {
        this.toStandard();
        this.say(onStandard(reason), closed);
    }

    private toStandard(): void {
        this.standard = true;
        this.loaded = undefined;
        // What is saved from here on is the standard engine's.
        this.unmark?.();
        this.unmark = undefined;
    }

    private say(text: string, closed = false): void {
        this.line = text;
        this.show(text, closed);
    }

    private show(text: string, closed = false): void {
        console.info(text);
        this.notice = text;
        this.deps.view.label(STANDARD_LABEL);
        this.deps.view.notice(text, this.report, closed);
    }
}
