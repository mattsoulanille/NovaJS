/**
 * Rewindable pilot history: a chain of labelled CHECKPOINTS of a pilot's
 * save, kept beside the save itself.
 *
 * The original game wrote the pilot file on every departure, and nothing
 * else — a mistake (a bad purchase, an accepted mission you regret) was
 * only undoable by keeping copies of the file. Here every departure, and
 * the cheap-to-catch events in between (mission accept/abort/complete/
 * fail, an outfit or ship bought or sold, a capture), records a checkpoint
 * that the title screen's rollback view can inspect and rewind to.
 *
 * STORAGE. Per pilot, under `<saveKey>:history` (historyKeyFor): the
 * pilot registry's per-pilot save keys are `novajs:save:pilot-<id>` (and
 * the legacy `novajs:save`), so this lands at `novajs:save:pilot-<id>:
 * history`. Deliberately NOT inside the SaveEnvelope: the save stays a
 * snapshot of the player's state that older builds and the sim can read
 * unchanged, and the history treats it as an opaque JSON value.
 *
 * SHAPE. `base` is the full save envelope at the OLDEST checkpoint;
 * `checkpoints[i].patch` is the RFC 6902 patch from checkpoint i-1's state
 * to checkpoint i's (checkpoints[0].patch is always empty). The state at
 * any checkpoint is `base` with the patches up to it folded on
 * (checkpointState). Everything is additive: a pilot without a history is
 * fine, an exported pilot file carries the history in an optional field,
 * and older builds ignore that field.
 *
 * CAPS. At most MAX_CHECKPOINTS checkpoints and MAX_HISTORY_BYTES of
 * serialized history; past either, the oldest checkpoints are squashed
 * into `base` one at a time (their state stays reachable as the new base,
 * only the ability to step between them is lost).
 *
 * REWIND (rewindHistory) is never destructive: the checkpoints after the
 * chosen one are dropped, but the pilot's current save is first recorded
 * as a "Before rewind" checkpoint and the rewound state as a "Rewound to
 * ..." checkpoint, so both ends of the jump remain reachable. The dropped
 * checkpoints a Load Anyway recorded are kept too (isLoadedAnyway): each
 * holds the only copy of what that load left off the pilot (#511). For the
 * same reason the caps fold those last (MAX_LOADED_ANYWAY).
 *
 * DAMAGE. READING a history never writes, moves or deletes anything. One that
 * cannot be read is read as far as it goes (salvageHistory), and only the
 * write that replaces it sets its text aside, in one transaction with the new
 * history (writeHistory).
 *
 * OPEN AT DEPARTURE (rewindToLastDeparture): with the per-browser
 * "Open pilots at their last departure" preference on (the default),
 * Open Pilot takes the same rewind back to the pilot's last departure,
 * since the original only ever saved a pilot there.
 *
 * Client-only bookkeeping; the sim is never involved.
 */

import { isLeft } from 'fp-ts/lib/Either.js';
import * as t from 'io-ts';
import { latestVersion, migrateRaw, Migration } from '../common/migrations.js';
import { openEnum } from '../common/open_enum.js';
import { clientStorage } from '../client/client_storage.js';
import { keepRustMark } from '../client/rust_mark.js';
import { GameDateType } from '../nova_plugin/player/index.js';
import {
    applyPatch, cloneJson, diffJson, JsonPatchOp, jsonEqual, JsonValue,
} from './json_patch.js';
import { storeForSure } from './sure_storage.js';

/**
 * The history's schema version, derived from its migration list the way
 * the save's is (common/migrations.ts, save_migrations.ts): a shape
 * change appends a migration that rewrites the RAW stored object, and
 * PilotHistoryCodec describes only the latest shape. The list is empty
 * today — version 1 is the first and only shape — so the codec's own
 * `t.partial` (nextId, the per-checkpoint meta) still describes the
 * additive growth within it.
 *
 * The SAVE ENVELOPES inside (`base`, and every checkpoint's state) are
 * opaque here and migrate on their own: save_game's decodeSave walks a
 * checkpoint's envelope up from whatever version it was recorded at, so
 * a history never needs rewriting when the save's shape moves.
 */
export const FIRST_PILOT_HISTORY_VERSION = 1;
export const PILOT_HISTORY_MIGRATIONS: readonly Migration<unknown>[] = [];
export const PILOT_HISTORY_VERSION =
    latestVersion(FIRST_PILOT_HISTORY_VERSION, PILOT_HISTORY_MIGRATIONS);

/** Newest checkpoints kept before the oldest are squashed into the base. */
export const MAX_CHECKPOINTS = 300;
/**
 * Serialized-size cap for one pilot's history: 10 MB (Matthew,
 * 2026-11-30, once pilots moved to IndexedDB — client/pilot_store.ts —
 * where the quota is a share of free disk; the old 1.5 MB was sized for
 * localStorage's ~5 MB per origin, and a long-played pilot hit it at 140
 * checkpoints). Histories are stored gzipped, so the disk cost is far
 * smaller. A history that falls back to localStorage (IndexedDB refusing
 * a write) may not fit there; the store keeps such a write until it
 * lands (pilot_store.ts, "stranded").
 */
export const MAX_HISTORY_BYTES = 10_000_000;

/**
 * How many of the newest "Loaded anyway" checkpoints (isLoadedAnyway) the
 * caps keep for longer than the others: such a checkpoint holds the only copy
 * of what that load left off the pilot, wanted when the plug-in comes back,
 * which may be long after. They count towards both caps, and are folded too
 * once nothing else is left to fold.
 */
export const MAX_LOADED_ANYWAY = 20;

/**
 * A checkpoint kind, for the rollback view's markers. OPEN in storage
 * (openEnum): the stored field was always a plain string, so a history
 * written by a newer build with a kind this build does not know still
 * loads, and its rows simply take the blank marker (kindMarker's default
 * arm), exactly as they always did.
 *
 * It stays open ON PURPOSE — do not narrow it to a strict `t.keyof`.
 * The whole history goes through one `PilotHistoryCodec.decode`
 * (decodeHistoryValue below), so a strict kind would make a single
 * unknown name from a newer build fail the ENTIRE decode: loadHistory
 * gives only the checkpoints before it, and the pilot loses the rest of
 * their rollback history over a display-only field. The
 * pilot_history spec that keeps an unknown 'teleport' and re-encodes it
 * byte-for-byte pins this (PR #218 review, finding 4).
 */
export const CheckpointKindCodec = openEnum('CheckpointKind', [
    'depart', 'mission', 'purchase', 'capture', 'rewind', 'import', 'other',
] as const);
export type CheckpointKind = t.TypeOf<typeof CheckpointKindCodec>;

const JsonPatchOpCodec = t.intersection([
    t.type({ op: t.string, path: t.string }),
    t.partial({ value: t.unknown }),
]);

export const CheckpointCodec = t.intersection([
    t.type({
        /** Stable within the history (never reused after truncation). */
        id: t.string,
        /** Human-readable, e.g. "Departed Earth", "Bought Blaster ×2". */
        label: t.string,
        /** RFC 6902 patch from the previous checkpoint's state. */
        patch: t.array(JsonPatchOpCodec),
    }),
    t.partial({
        kind: CheckpointKindCodec,
        /** The pilot's calendar date at the checkpoint. */
        date: GameDateType,
        /** System global id where it happened (e.g. 'nova:130'). */
        system: t.string,
        /** Stellar (planet) global id where it happened, if landed. */
        stellar: t.string,
        /** Wall-clock ms when it was recorded (informational). */
        at: t.number,
    }),
]);
export type Checkpoint = t.TypeOf<typeof CheckpointCodec>;

export const PilotHistoryCodec = t.intersection([
    t.type({
        version: t.number,
        /** Full save envelope at checkpoints[0]. */
        base: t.unknown,
        checkpoints: t.array(CheckpointCodec),
    }),
    t.partial({
        /** Next checkpoint id to mint. */
        nextId: t.number,
    }),
]);
export type PilotHistory = t.TypeOf<typeof PilotHistoryCodec>;

/** What a caller knows about the moment a checkpoint records. */
export interface CheckpointMeta {
    label: string;
    kind?: CheckpointKind;
    date?: { day: number, month: number, year: number };
    system?: string;
    stellar?: string;
    at?: number;
}

/** Storage key of the history beside the save at `saveKey`. */
export function historyKeyFor(saveKey: string): string {
    return `${saveKey}:history`;
}

/**
 * Where an unreadable history is set aside (`<historyKey>:quarantine`,
 * the save's discipline; a second one at `...:quarantine:2`, and so on) when
 * another takes its place. Removed with the history, so a deleted pilot leaves
 * no quarantined bytes behind either.
 */
export function historyQuarantineKeyFor(saveKey: string): string {
    return `${historyKeyFor(saveKey)}:quarantine`;
}

/** The key of the `n`th history set aside (1: historyQuarantineKeyFor). */
function nthQuarantineKey(saveKey: string, n: number): string {
    const key = historyQuarantineKeyFor(saveKey);
    return n === 1 ? key : `${key}:${n}`;
}

/**
 * Where to set the stored history text `raw` aside: the first quarantine
 * key that is free or already holds it, so that no earlier one is
 * overwritten.
 */
function freeHistoryQuarantineKey(saveKey: string, raw: string,
    store: HistoryStorage): string {
    for (let n = 1; ; n++) {
        const key = nthQuarantineKey(saveKey, n);
        const held = store.getItem(key);
        if (held == null || held === raw) {
            return key;
        }
    }
}

/** Number of checkpoints in a history (0 for none). */
export function checkpointCount(history: PilotHistory | undefined): number {
    return history?.checkpoints.length ?? 0;
}

/**
 * The wall-clock ms of the newest checkpoint that recorded one (`at` is
 * informational, so an old checkpoint may lack it), or undefined.
 */
export function newestCheckpointAt(history: PilotHistory | undefined):
    number | undefined {
    let newest: number | undefined;
    for (const checkpoint of history?.checkpoints ?? []) {
        const at = checkpoint.at;
        if (at !== undefined && Number.isFinite(at)
            && (newest === undefined || at > newest)) {
            newest = at;
        }
    }
    return newest;
}

/**
 * The full save envelope at checkpoint `index` (0 = oldest): the base
 * with the patches up to and including `index` folded on. Returns a
 * fresh value the caller may mutate.
 */
export function checkpointState(history: PilotHistory, index: number):
    JsonValue {
    if (index < 0 || index >= history.checkpoints.length) {
        throw new RangeError(`No checkpoint ${index} (have `
            + `${history.checkpoints.length})`);
    }
    let state = history.base as JsonValue;
    for (let i = 0; i <= index; i++) {
        state = applyPatch(state,
            history.checkpoints[i].patch as JsonPatchOp[]);
    }
    return cloneJson(state);
}

/** The state at the newest checkpoint, or undefined for an empty history. */
export function latestState(history: PilotHistory | undefined):
    JsonValue | undefined {
    if (!history || history.checkpoints.length === 0) {
        return undefined;
    }
    return checkpointState(history, history.checkpoints.length - 1);
}

function mintId(history: PilotHistory): { id: string, nextId: number } {
    const nextId = history.nextId ?? history.checkpoints.length + 1;
    return { id: String(nextId), nextId: nextId + 1 };
}

function metaFields(meta: CheckpointMeta): Omit<Checkpoint, 'id' | 'patch'> {
    return {
        label: meta.label,
        ...(meta.kind ? { kind: meta.kind } : {}),
        ...(meta.date ? { date: { ...meta.date } } : {}),
        ...(meta.system ? { system: meta.system } : {}),
        ...(meta.stellar ? { stellar: meta.stellar } : {}),
        ...(meta.at !== undefined ? { at: meta.at } : {}),
    };
}

/**
 * Appends a checkpoint holding `envelope` (the pilot's save envelope as
 * plain JSON) to `history` (undefined starts a new history with this
 * envelope as its base). Pure: returns a new history; the input is not
 * mutated. Applies the caps.
 */
export function appendCheckpoint(history: PilotHistory | undefined,
    envelope: JsonValue, meta: CheckpointMeta): PilotHistory {
    if (!history || history.checkpoints.length === 0) {
        const fresh: PilotHistory = {
            version: PILOT_HISTORY_VERSION,
            base: cloneJson(envelope),
            checkpoints: [],
            nextId: history?.nextId ?? 1,
        };
        const { id, nextId } = mintId(fresh);
        fresh.checkpoints.push({ id, ...metaFields(meta), patch: [] });
        fresh.nextId = nextId;
        return fresh;
    }
    const previous = latestState(history)!;
    const patch = diffJson(previous, envelope);
    const { id, nextId } = mintId(history);
    const next: PilotHistory = {
        ...history,
        checkpoints: [...history.checkpoints,
            { id, ...metaFields(meta), patch }],
        nextId,
    };
    return enforceCaps(next);
}

/**
 * Squashes the oldest checkpoints until the history is within
 * MAX_CHECKPOINTS and MAX_HISTORY_BYTES (always keeps at least one). Pure.
 */
export function enforceCaps(history: PilotHistory,
    caps: { maxCheckpoints?: number, maxBytes?: number } = {}): PilotHistory {
    const maxCheckpoints = caps.maxCheckpoints ?? MAX_CHECKPOINTS;
    const maxBytes = caps.maxBytes ?? MAX_HISTORY_BYTES;
    let current = history;
    // Squash by count first (cheap: one fold), then by bytes.
    if (current.checkpoints.length > maxCheckpoints) {
        current = squashOldest(current,
            current.checkpoints.length - maxCheckpoints);
    }
    while (current.checkpoints.length > 1
        && JSON.stringify(current).length > maxBytes) {
        current = squashOldest(current, 1);
    }
    return current;
}

/**
 * Folds the oldest `count` checkpoints into what follows them, so the first
 * one kept is the new base (with an empty patch). The newest
 * MAX_LOADED_ANYWAY "Loaded anyway" checkpoints are passed over while there
 * is anything else to fold; the newest checkpoint always stays. Every
 * checkpoint kept keeps its state. Pure.
 */
export function squashOldest(history: PilotHistory, count: number):
    PilotHistory {
    const { checkpoints } = history;
    if (count <= 0 || checkpoints.length <= 1) {
        return history;
    }
    const older = checkpoints.slice(0, -1).map((_, i) => i);
    const spared = new Set(older.filter(i => isLoadedAnyway(checkpoints[i]))
        .slice(-MAX_LOADED_ANYWAY));
    const folded = new Set([
        ...older.filter(i => !spared.has(i)), ...spared,
    ].slice(0, count));
    // The state each patch starts from, up to the last one folded. After it
    // comes the first whose patch may stand on another state than before.
    const last = Math.max(...folded);
    const kept: Checkpoint[] = [];
    let base: JsonValue | undefined;
    let previous: JsonValue | undefined;
    let state = history.base as JsonValue;
    for (let i = 0; i <= last + 1; i++) {
        state = applyPatch(state, checkpoints[i].patch as JsonPatchOp[]);
        if (folded.has(i)) {
            continue;
        }
        base ??= state;
        kept.push({
            ...checkpoints[i],
            patch: previous === undefined ? [] : folded.has(i - 1)
                ? diffJson(previous, state) : checkpoints[i].patch,
        });
        previous = state;
    }
    return {
        ...history,
        base: cloneJson(base!),
        checkpoints: [...kept, ...checkpoints.slice(last + 2)],
    };
}

/** How a Load Anyway labels its checkpoint (pilot_quarantine.ts). */
export const LOADED_ANYWAY_LABEL_PREFIX = 'Loaded anyway without ';

/**
 * Whether `checkpoint` holds a save as it was before a Load Anyway left the
 * missing plug-in's content off it.
 */
export function isLoadedAnyway(checkpoint: Checkpoint): boolean {
    return checkpoint.label.startsWith(LOADED_ANYWAY_LABEL_PREFIX);
}

/**
 * `kept` (the checkpoints of `history` up to `index`) with the Load Anyway
 * checkpoints after `index` appended, so a rewind past them does not take
 * them along. One whose save a kept Load Anyway checkpoint already holds is
 * left out, so opening and loading the same save anyway over and over adds
 * nothing. Pure.
 */
function carryLoadedAnyway(kept: PilotHistory, history: PilotHistory,
    index: number): PilotHistory {
    const states = (of: PilotHistory, from: number) => {
        const found: { checkpoint: Checkpoint, state: JsonValue }[] = [];
        for (let i = from; i < of.checkpoints.length; i++) {
            const checkpoint = of.checkpoints[i];
            if (!isLoadedAnyway(checkpoint)) {
                continue;
            }
            try {
                found.push({ checkpoint, state: checkpointState(of, i) });
            } catch (e) {
                // Its patches no longer fold: there is no state to keep,
                // and the rewind to an earlier one must still work.
                console.warn(`Could not keep "${checkpoint.label}" through `
                    + 'the rewind:', e);
            }
        }
        return found;
    };
    const dropped = states(history, index + 1);
    if (dropped.length === 0) {
        return kept;
    }
    const held = states(kept, 0).map(({ state }) => state);
    let next = kept;
    for (const { checkpoint, state } of dropped) {
        if (held.some(other => jsonEqual(other, state))) {
            continue;
        }
        held.push(state);
        const { id: _id, patch: _patch, ...meta } = checkpoint;
        next = appendCheckpoint(next, state, meta);
    }
    return next;
}

/** Drops every checkpoint after `index`. Pure. */
export function truncateAfter(history: PilotHistory, index: number):
    PilotHistory {
    if (index < 0 || index >= history.checkpoints.length) {
        throw new RangeError(`No checkpoint ${index}`);
    }
    return { ...history, checkpoints: history.checkpoints.slice(0, index + 1) };
}

/** Where a checkpoint's meta comes from when only a save is at hand. */
export function metaFromEnvelope(envelope: JsonValue | undefined):
    Pick<CheckpointMeta, 'date' | 'system'> {
    const data = (envelope as { data?: { date?: unknown, system?: unknown } }
        | undefined)?.data;
    const date = data?.date as CheckpointMeta['date'] | undefined;
    const system = data?.system;
    return {
        ...(date && typeof date === 'object' ? { date: { ...date } } : {}),
        ...(typeof system === 'string' ? { system } : {}),
    };
}

/** How rewindHistory labels the checkpoint it lands on ("Rewound to: X"). */
export const REWOUND_LABEL_PREFIX = 'Rewound to: ';

/**
 * How anchorCopyPoint labels the checkpoint it adds to a COPY of a pilot
 * taken at a checkpoint ("Copied at: X": a fork, or the history view's
 * Export copy). Kind 'rewind', like "Rewound to:", and an open-time anchor
 * for the same reason (isDepartureAnchor, issue #450).
 */
export const COPIED_LABEL_PREFIX = 'Copied at: ';

/**
 * The label of the checkpoint anchorRestoredSave adds when the Open Pilot
 * dialog's Restore copy... gives a pilot its set-aside copy (issue #450).
 */
export const RESTORED_COPY_LABEL = 'Restored the copy set aside';

/**
 * The same for a copy from before the Rust engine, brought back as a pilot of
 * its own. It begins like a fork's, so that every build takes it for an
 * open-time anchor, those too that know nothing of that engine.
 */
export const BEFORE_RUST_LABEL = `${COPIED_LABEL_PREFIX}before the Rust engine`;

/**
 * Anchors a copy of a pilot taken at its newest checkpoint (`history`
 * already truncated there, its save that checkpoint's state): when that
 * checkpoint is not an open-time anchor itself (isDepartureAnchor), a
 * "Copied at: <label>" checkpoint holding the same state is appended, so
 * opening the copy with "Open pilots at their last departure" on opens it
 * where it was copied instead of rewinding it to the departure before
 * (issue #450). A copy at a departure, or at a rewind's landing, is
 * returned as it is. Pure.
 */
export function anchorCopyPoint(history: PilotHistory, at?: number):
    PilotHistory {
    const newest = history.checkpoints[history.checkpoints.length - 1];
    if (!newest || isDepartureAnchor(newest)) {
        return history;
    }
    return appendCheckpoint(history, latestState(history)!, {
        label: `${COPIED_LABEL_PREFIX}${newest.label}`,
        kind: 'rewind',
        ...(newest.date ? { date: { ...newest.date } } : {}),
        ...(newest.system ? { system: newest.system } : {}),
        ...(newest.stellar ? { stellar: newest.stellar } : {}),
        ...(at !== undefined ? { at } : {}),
    });
}

/**
 * Rewinds to checkpoint `index`: the checkpoints after it are dropped
 * (but for a Load Anyway's, see carryLoadedAnyway), a
 * "Before rewind" checkpoint holding `currentEnvelope` (the pilot's save
 * as it stands right now, which may be ahead of the newest checkpoint)
 * is appended so nothing is lost, and then a "Rewound to ..." checkpoint
 * holding the target state, so the newest checkpoint again matches the
 * pilot's save. Returns the new history and the envelope to install as
 * the pilot's save. Pure.
 */
export function rewindHistory(history: PilotHistory, index: number,
    currentEnvelope: JsonValue | undefined, at?: number):
    { history: PilotHistory, envelope: JsonValue } {
    const target = history.checkpoints[index];
    if (!target) {
        throw new RangeError(`No checkpoint ${index}`);
    }
    const envelope = checkpointState(history, index);
    let next = carryLoadedAnyway(truncateAfter(history, index), history,
        index);
    if (currentEnvelope !== undefined) {
        next = appendCheckpoint(next, currentEnvelope, {
            label: 'Before rewind',
            kind: 'rewind',
            ...metaFromEnvelope(currentEnvelope),
            ...(at !== undefined ? { at } : {}),
        });
    }
    next = appendCheckpoint(next, envelope, {
        label: `${REWOUND_LABEL_PREFIX}${target.label}`,
        kind: 'rewind',
        ...(target.date ? { date: { ...target.date } } : {}),
        ...(target.system ? { system: target.system } : {}),
        ...(target.stellar ? { stellar: target.stellar } : {}),
        ...(at !== undefined ? { at } : {}),
    });
    return { history: next, envelope };
}

// ---------------------------------------------------------------------------
// Storage.
// ---------------------------------------------------------------------------

/** The minimal storage surface (localStorage satisfies it). */
export interface HistoryStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    /**
     * Writes `key` together with its old value `old` at `aside`, never the
     * one without the other (the pilot store, client/pilot_store.ts).
     */
    replaceKeeping?(key: string, value: string, aside: string, old: string):
        void;
}

function getStorage(storage?: HistoryStorage): HistoryStorage | undefined {
    // The pilot store (IndexedDB) in the browser, else localStorage
    // (client/client_storage.ts).
    return storage ?? clientStorage();
}

/**
 * Decodes a history from its JSON text. Undefined for anything this build
 * cannot read (malformed, wrong shape, unknown version). Never throws.
 */
export function decodeHistory(raw: string | null | undefined):
    PilotHistory | undefined {
    if (raw == null) {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return undefined;
    }
    return decodeHistoryValue(parsed);
}

/** What reading a stored history produced. */
export type HistoryDecodeResult =
    | { readonly ok: true; readonly history: PilotHistory }
    | { readonly ok: false; readonly reason: string };

/**
 * decodeHistory over an already-parsed value (an import file's field),
 * saying why when it cannot: the version is read first, the migrations
 * run on the raw object, and only then does the codec see it — the same
 * order as save_game's decodeSaveDetailed.
 */
export function decodeHistoryDetailed(parsed: unknown): HistoryDecodeResult {
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
        || typeof (parsed as { version?: unknown }).version !== 'number') {
        return {
            ok: false,
            reason: 'The pilot history is not a versioned record.',
        };
    }
    const migrated = migrateRaw('pilot history', FIRST_PILOT_HISTORY_VERSION,
        PILOT_HISTORY_MIGRATIONS, (parsed as { version: number }).version,
        parsed);
    if (!migrated.ok) {
        return migrated;
    }
    const decoded = PilotHistoryCodec.decode(migrated.raw);
    if (isLeft(decoded)) {
        return {
            ok: false,
            reason: 'The pilot history does not match this build\'s shape.',
        };
    }
    const history = decoded.right;
    if (history.base === undefined || history.base === null) {
        return { ok: false, reason: 'The pilot history has no base save.' };
    }
    return { ok: true, history };
}

/** decodeHistoryDetailed without the reason. */
export function decodeHistoryValue(parsed: unknown): PilotHistory | undefined {
    const result = decodeHistoryDetailed(parsed);
    return result.ok ? result.history : undefined;
}

/**
 * How the marker checkpoint is labelled that salvageHistory puts after what
 * it could still read. Opening a pilot never goes back past it
 * (openAtDepartureDecision): the departures after it are not in the history.
 */
export const SALVAGED_LABEL = 'The history after this could not be read';

/** Whether `checkpoint` is salvageHistory's marker. */
export function isSalvageMarker(checkpoint: Checkpoint | undefined): boolean {
    return checkpoint?.label === SALVAGED_LABEL;
}

/**
 * The JSON text of a history that is not valid JSON, read up to the last
 * checkpoint that is whole. Undefined when not even that can be found.
 */
function parseCutShort(raw: string): Record<string, unknown> | undefined {
    const list = /"checkpoints":\[/g;
    for (let found = list.exec(raw); found; found = list.exec(raw)) {
        let head: unknown;
        try {
            head = JSON.parse(`${raw.slice(0, list.lastIndex)}]}`);
        } catch {
            continue; // Not the history's own list, but one inside the save.
        }
        const checkpoints: unknown[] = [];
        let from = list.lastIndex;
        let depth = 0;
        let inString = false;
        for (let i = from; i < raw.length; i++) {
            const c = raw[i];
            if (inString) {
                if (c === '\\') {
                    i++;
                } else if (c === '"') {
                    inString = false;
                }
            } else if (c === '"') {
                inString = true;
            } else if (c === '{' || c === '[') {
                depth++;
            } else if (c === '}' || c === ']') {
                depth--;
                if (depth < 0) {
                    break;
                }
                if (depth === 0) {
                    try {
                        checkpoints.push(JSON.parse(raw.slice(from, i + 1)));
                    } catch {
                        break;
                    }
                    from = i + 2; // Past the comma.
                }
            }
        }
        return { ...head as Record<string, unknown>, checkpoints };
    }
    return undefined;
}

/**
 * What can still be read of the stored history text `raw`, which as a whole
 * cannot: its checkpoints up to the first that is damaged or whose patch no
 * longer applies, and then a marker (SALVAGED_LABEL) with the state of the
 * last of them. Undefined when nothing can. Pure.
 */
function salvageHistory(raw: string): PilotHistory | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        parsed = parseCutShort(raw);
    }
    const stored = parsed as Record<string, unknown> | null | undefined;
    const list = stored?.checkpoints;
    if (!stored || !Array.isArray(list)) {
        return undefined;
    }
    const { nextId, ...rest } = stored;
    const firstOf = (length: number) => decodeHistoryValue(
        { ...rest, checkpoints: list.slice(0, length) });
    // The longest first part that decodes.
    let readable = 0;
    for (let beyond = list.length + 1; beyond - readable > 1;) {
        const middle = (readable + beyond) >> 1;
        if (firstOf(middle)) {
            readable = middle;
        } else {
            beyond = middle;
        }
    }
    const history = firstOf(readable);
    if (!history) {
        return undefined;
    }
    const checkpoints = history.checkpoints.slice(0, applyingUpTo(history));
    if (checkpoints.length === 0) {
        return undefined;
    }
    const ids = [...checkpoints.map(({ id }) => Number(id)), Number(nextId) - 1]
        .filter(Number.isSafeInteger);
    const id = Math.max(checkpoints.length, ...ids) + 1;
    const last = checkpoints[checkpoints.length - 1];
    return {
        ...history,
        checkpoints: [...checkpoints, {
            id: String(id), label: SALVAGED_LABEL, kind: 'other', patch: [],
            ...(last.date ? { date: last.date } : {}),
            ...(last.system ? { system: last.system } : {}),
        }],
        nextId: id + 1,
    };
}

/** How many of the checkpoints apply, one on the other, from the first. */
function applyingUpTo(history: PilotHistory): number {
    let state = history.base as JsonValue;
    for (const [i, { patch }] of history.checkpoints.entries()) {
        try {
            state = applyPatch(state, patch as JsonPatchOp[]);
        } catch {
            return i;
        }
    }
    return history.checkpoints.length;
}

/** What is stored as a pilot's history. */
export interface StoredHistory {
    /** The history, or the readable first part of a damaged one. */
    readonly history?: PilotHistory;
    /** The stored text, when it is damaged: writeHistory keeps it. */
    readonly damaged?: string;
}

/** The history beside `saveKey`, as it is stored. Never throws. */
function readHistory(saveKey: string, store: HistoryStorage): StoredHistory {
    let raw: string | null;
    try {
        raw = store.getItem(historyKeyFor(saveKey));
    } catch {
        return {};
    }
    if (raw == null) {
        return {};
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        parsed = undefined;
    }
    const result = parsed === undefined
        ? { ok: false as const, reason: 'The pilot history is not valid JSON.' }
        : decodeHistoryDetailed(parsed);
    if (result.ok) {
        return { history: result.history };
    }
    const history = salvageHistory(raw);
    console.warn(`A damaged pilot history at '${historyKeyFor(saveKey)}' (`
        + `${history ? history.checkpoints.length - 1 : 0} checkpoint(s) can `
        + `still be read): ${result.reason}`);
    return { ...(history ? { history } : {}), damaged: raw };
}

/**
 * The history beside `saveKey` with what `add` makes of it (undefined: no
 * history), for a caller that then writes it. A history whose patches no
 * longer apply decodes, but is as damaged as one that does not: when `add`
 * cannot work on it, it is given what can still be read.
 */
export function extendHistory<T extends PilotHistory | undefined>(
    saveKey: string, store: HistoryStorage,
    add: (history: PilotHistory | undefined) => T):
    { readonly history: T, readonly damaged?: string } {
    const { history, damaged } = readHistory(saveKey, store);
    try {
        return { history: add(history),
            ...(damaged === undefined ? {} : { damaged }) };
    } catch (e) {
        if (!history || damaged !== undefined
            || applyingUpTo(history) === history.checkpoints.length) {
            throw e;
        }
    }
    const raw = store.getItem(historyKeyFor(saveKey))!;
    console.warn(`The pilot history at '${historyKeyFor(saveKey)}' no longer `
        + 'applies from some checkpoint on.');
    return { history: add(salvageHistory(raw)), damaged: raw };
}

/**
 * Loads the history beside `saveKey`: undefined for none, and for one of
 * which nothing can be read. Of a damaged one, the part that can be read
 * (salvageHistory). Changes nothing in the storage.
 */
export function loadHistory(saveKey: string, storage?: HistoryStorage):
    PilotHistory | undefined {
    const store = getStorage(storage);
    return store && readHistory(saveKey, store).history;
}

/**
 * Writes `history` beside `saveKey` in `store`, THROWING what the storage
 * throws (a quota error, above all). For a caller that must not leave a
 * half-written pilot behind (pilot_registry's import and fork); everything
 * else wants saveHistory. `damaged` is the stored text it replaces, if that
 * is damaged: it is set aside with it, or nothing is written.
 */
export function writeHistory(saveKey: string, history: PilotHistory,
    store: HistoryStorage, damaged?: string): void {
    const key = historyKeyFor(saveKey);
    const text = encodeHistory(history);
    if (damaged === undefined) {
        store.setItem(key, text);
        return;
    }
    const aside = freeHistoryQuarantineKey(saveKey, damaged, store);
    if (store.replaceKeeping) {
        store.replaceKeeping(key, text, aside, damaged);
    } else {
        store.setItem(aside, damaged);
        store.setItem(key, text);
    }
}

/**
 * What to store for writeHistory's result, for a caller that needs it stored
 * for sure (sure_storage.ts storeForSure).
 */
export function historyEntries(saveKey: string, history: PilotHistory,
    store: HistoryStorage, damaged?: string): Map<string, string> {
    return new Map([
        ...(damaged === undefined ? [] : [
            [freeHistoryQuarantineKey(saveKey, damaged, store), damaged],
        ] as const),
        [historyKeyFor(saveKey), encodeHistory(history)],
    ]);
}

/** The JSON text writeHistory stores, always at the current version. */
export function encodeHistory(history: PilotHistory): string {
    return JSON.stringify(PilotHistoryCodec.encode(
        { ...history, version: PILOT_HISTORY_VERSION }));
}

/** Persists `history` beside `saveKey` (see writeHistory). Never throws. */
export function saveHistory(saveKey: string, history: PilotHistory,
    storage?: HistoryStorage, damaged?: string): void {
    const store = getStorage(storage);
    if (!store) {
        return;
    }
    try {
        writeHistory(saveKey, history, store, damaged);
    } catch (e) {
        console.warn('Failed to write the pilot history', e);
    }
}

/**
 * Removes the history beside `saveKey` (a deleted pilot), and any
 * unreadable ones set aside at its quarantine keys: all are the pilot's
 * bytes, and nothing else ever cleans the quarantine up. Never throws.
 */
export function removeHistory(saveKey: string, storage?: HistoryStorage):
    void {
    const store = getStorage(storage);
    if (!store) {
        return;
    }
    try {
        store.removeItem(historyKeyFor(saveKey));
        store.removeItem(historyQuarantineKeyFor(saveKey));
        for (let n = 2; store.getItem(nthQuarantineKey(saveKey, n)) != null;
            n++) {
            store.removeItem(nthQuarantineKey(saveKey, n));
        }
    } catch {
        // Best effort.
    }
}

/**
 * Records a checkpoint of `envelope` for the pilot whose save lives at
 * `saveKey`: loads the history, appends, saves. Returns the new history.
 * The one-call form the game client uses.
 */
export function recordCheckpoint(saveKey: string, envelope: JsonValue,
    meta: CheckpointMeta, storage?: HistoryStorage): PilotHistory {
    const store = getStorage(storage);
    if (!store) {
        return appendCheckpoint(undefined, envelope, meta);
    }
    const { history, damaged } = extendHistory(saveKey, store,
        stored => appendCheckpoint(stored, envelope, meta));
    saveHistory(saveKey, history, storage, damaged);
    return history;
}

/**
 * What the title says when rewindPilotSave could not store the rewind. The
 * reload: see LOAD_ANYWAY_NOT_RECORDED_NOTICE (pilot_quarantine.ts).
 */
export const REWIND_NOT_STORED = 'The rewind could not be stored, so nothing '
    + 'has been changed. The browser\'s storage may be full: make some room, '
    + 'then reload the page and try again.';

/**
 * Rewinds the pilot at `saveKey` to checkpoint `index` in storage: the
 * current save is read (as the "Before rewind" snapshot), the history is
 * rewritten per rewindHistory, and the target envelope is installed as
 * the pilot's save. Resolves true once both are STORED, the save never
 * without the history that holds what it replaces (sure_storage.ts
 * storeForSure). Resolves false when there is no such checkpoint or they
 * could not be stored (nothing is changed then).
 */
export async function rewindPilotSave(saveKey: string, index: number,
    storage?: HistoryStorage, at: number = Date.now(), timeLimitMs?: number):
    Promise<boolean> {
    const store = getStorage(storage);
    if (!store) {
        return false;
    }
    const { history, damaged } = readHistory(saveKey, store);
    if (!history || index < 0 || index >= history.checkpoints.length) {
        return false;
    }
    let currentEnvelope: JsonValue | undefined;
    try {
        const raw = store.getItem(saveKey);
        currentEnvelope = raw == null ? undefined : JSON.parse(raw) as JsonValue;
    } catch {
        currentEnvelope = undefined;
    }
    const markAgain = keepRustMark(saveKey, store);
    try {
        const result = rewindHistory(history, index, currentEnvelope, at);
        // Checkpoints that no longer apply are not carried through a rewind,
        // so the text is kept then too.
        const unread = applyingUpTo(history) < history.checkpoints.length
            ? store.getItem(historyKeyFor(saveKey))! : damaged;
        const entries = historyEntries(saveKey, result.history, store, unread);
        entries.set(saveKey, JSON.stringify(result.envelope));
        await storeForSure(store, entries, timeLimitMs);
        markAgain(entries);
        return true;
    } catch (e) {
        console.warn('Failed to rewind the pilot; nothing was changed:', e);
        return false;
    }
}

// ---------------------------------------------------------------------------
// Opening a pilot at its last departure.
// ---------------------------------------------------------------------------

/**
 * Whether opening a pilot may rewind it to `checkpoint`: a DEPARTURE (the
 * only moment the original ever saved a pilot, so the only state its Open
 * Pilot could ever give back), or the checkpoint a rewind landed on
 * ("Rewound to: ..."). The latter counts because it is a state the player
 * put the pilot in on purpose -- the departure an earlier open went back
 * to, or a checkpoint chosen in the history view -- and flying on from it
 * is flying on from a restore point, as from a departure. Without it, a
 * pilot rewound in the history view to (say) a purchase and then flown
 * would be thrown back past that purchase to the departure before it.
 */
export function isDepartureAnchor(checkpoint: Checkpoint): boolean {
    return checkpoint.kind === 'depart'
        || (checkpoint.kind === 'rewind'
            && (checkpoint.label.startsWith(REWOUND_LABEL_PREFIX)
                || checkpoint.label.startsWith(COPIED_LABEL_PREFIX)
                || checkpoint.label === RESTORED_COPY_LABEL));
}

/**
 * The pilot at `saveKey` has just been given its set-aside copy (the Open
 * Pilot dialog's Restore copy...: the save key alone was swapped): records
 * the restored save as a "Restored the copy set aside" checkpoint (or
 * `label`, for a copy from before the Rust engine), an open-time anchor (isDepartureAnchor), so opening the pilot keeps the
 * copy instead of rewinding to the departure the history's newest
 * checkpoints name (issue #450). Writes nothing when the pilot has no
 * readable history (opening then never rewinds) or no readable save, or
 * when the newest checkpoint is an anchor already holding that save. Returns
 * whether a checkpoint was written. Never throws.
 */
export function anchorRestoredSave(saveKey: string, storage?: HistoryStorage,
    at: number = Date.now(), label: string = RESTORED_COPY_LABEL): boolean {
    const store = getStorage(storage);
    if (!store) {
        return false;
    }
    let envelope: JsonValue | undefined;
    try {
        const raw = store.getItem(saveKey);
        envelope = raw == null ? undefined : JSON.parse(raw) as JsonValue;
    } catch {
        envelope = undefined;
    }
    const saved = envelope;
    if (saved === undefined) {
        return false;
    }
    try {
        const { history, damaged } = extendHistory(saveKey, store, stored => {
            const newest = stored?.checkpoints[stored.checkpoints.length - 1];
            if (!stored || !newest || (isDepartureAnchor(newest)
                && jsonEqual(latestState(stored)!, saved))) {
                return undefined; // Opening already keeps this save as it is.
            }
            return appendCheckpoint(stored, saved, {
                label,
                kind: 'rewind',
                ...metaFromEnvelope(saved),
                at,
            });
        });
        if (!history) {
            return false;
        }
        writeHistory(saveKey, history, store, damaged);
    } catch (e) {
        console.warn('Failed to record the restored copy in the pilot '
            + 'history', e);
        return false;
    }
    return true;
}

/** What opening a pilot with "Open pilots at their last departure" does. */
export type OpenAtDepartureDecision =
    /** Open the save as it stands, and why. */
    | {
        readonly rewind: false;
        readonly reason: 'noHistory' | 'noDeparture' | 'noSave'
            | 'atDeparture';
    }
    /** Rewind to checkpoint `index` (the last departure) first. */
    | { readonly rewind: true; readonly index: number; readonly label: string };

/**
 * The open-time rewind decision (Matthew 2026-11-30: "a setting that makes
 * opening a pilot automatically revert back to the last planet they
 * departed. If that's the most recent checkpoint in their action log, just
 * open as-is"). Pure.
 *
 * - No history, or no departure in it (isDepartureAnchor): as-is. Neither
 *   does one count from before a part that could not be read (SALVAGED_LABEL).
 * - No readable save (`currentEnvelope` undefined): as-is. A rewind would
 *   overwrite whatever unreadable bytes are there before the save layer
 *   could park them; opening leaves that to loadSave's quarantine.
 * - The save still equals the state at the last departure (that is the
 *   newest checkpoint and nothing moved on since, or an earlier open
 *   already went back there): as-is, so no history entry is written.
 * - Otherwise the save has moved on (the in-flight saves every 10 s, a
 *   capture, a mission accepted in flight): rewind to that departure.
 *
 * The comparison is over the whole stored envelope. It carries no ship
 * position, so a pilot that only flew about after departing, changing
 * nothing the save records, is still "at the departure".
 */
export function openAtDepartureDecision(history: PilotHistory | undefined,
    currentEnvelope: JsonValue | undefined): OpenAtDepartureDecision {
    if (!history || history.checkpoints.length === 0) {
        return { rewind: false, reason: 'noHistory' };
    }
    let index = -1;
    for (let i = history.checkpoints.length - 1; i >= 0
        && !isSalvageMarker(history.checkpoints[i]); i--) {
        if (isDepartureAnchor(history.checkpoints[i])) {
            index = i;
            break;
        }
    }
    if (index < 0) {
        return { rewind: false, reason: 'noDeparture' };
    }
    if (currentEnvelope === undefined) {
        return { rewind: false, reason: 'noSave' };
    }
    if (jsonEqual(checkpointState(history, index), currentEnvelope)) {
        return { rewind: false, reason: 'atDeparture' };
    }
    return { rewind: true, index, label: history.checkpoints[index].label };
}

/** What rewindToLastDeparture did. */
export type OpenAtDepartureResult = OpenAtDepartureDecision & {
    /** Whether a rewind was written: false for every as-is, and for a
     * rewind whose write failed (the pilot then opens as it stands). */
    readonly rewound: boolean;
};

/**
 * Puts the pilot at `saveKey` back at its last departure, when
 * openAtDepartureDecision says so, through rewindPilotSave: the history
 * view's own path, so the action log records it the same way ("Before
 * rewind" holding the save as it stood, then "Rewound to: Departed ...")
 * and nothing is lost. Never rejects.
 */
export async function rewindToLastDeparture(saveKey: string,
    storage?: HistoryStorage, at: number = Date.now()):
    Promise<OpenAtDepartureResult> {
    const store = getStorage(storage);
    if (!store) {
        return { rewind: false, reason: 'noHistory', rewound: false };
    }
    let currentEnvelope: JsonValue | undefined;
    try {
        const raw = store.getItem(saveKey);
        currentEnvelope = raw == null ? undefined : JSON.parse(raw) as JsonValue;
    } catch {
        currentEnvelope = undefined;
    }
    let decision: OpenAtDepartureDecision;
    try {
        decision = openAtDepartureDecision(loadHistory(saveKey, storage),
            currentEnvelope);
    } catch (e) {
        // A history whose patches no longer fold (checkpointState): open
        // the pilot as it stands rather than refuse it.
        console.warn('Could not read the last departure:', e);
        return { rewind: false, reason: 'noHistory', rewound: false };
    }
    if (!decision.rewind) {
        return { ...decision, rewound: false };
    }
    return {
        ...decision,
        rewound: await rewindPilotSave(saveKey, decision.index, storage, at),
    };
}
