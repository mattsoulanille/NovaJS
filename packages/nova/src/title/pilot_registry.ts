/**
 * The multi-pilot registry: named pilot files, each with its own save,
 * control bindings and game settings.
 *
 * The original game keeps one file per pilot in a `Pilots` folder and
 * opens them through the OS file dialog. A browser build has no such
 * folder, so the registry below plays that role in browser storage. The
 * registry itself is in localStorage; every key under `novajs:save` (the
 * saves and what sits beside them) is pilot data, which the pilot store
 * keeps in IndexedDB (client/pilot_store.ts):
 *
 *   novajs:pilots                  the registry (this module)
 *   novajs:save                    the legacy single slot — still the
 *                                  save key of the migrated first pilot
 *   novajs:save:pilot-<id>         every pilot created after migration
 *   <saveKey>:history              that pilot's rewindable checkpoint
 *                                  history (title/pilot_history.ts)
 *
 * Migration is deliberately non-destructive: the pre-existing single
 * save is NOT copied or moved, it is simply adopted as the first pilot's
 * `saveKey`. Nothing rewrites `novajs:save`, so a build without this
 * registry still finds that pilot's game exactly where it left it.
 *
 * This module is client-only UI/config bookkeeping; it never touches sim
 * state. It sits beside save_game.ts, which owns the save payload codec
 * and the quarantine discipline that import validation reuses here.
 */

import { isLeft } from 'fp-ts/lib/Either.js';
import * as t from 'io-ts';
import { discoveryKeyFor, isReadableDiscovery } from '../nova_plugin/player/index.js';
import {
    decodeSave, encodeSave, getActiveSaveKey, quarantineKeyFor, RawSaveEnvelope, SAVE_KEY,
    setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import {
    ControlsOverride, GameSettingsOverride, loadControlsOverride,
    loadGameSettings, loadPilotProfile, migrateControlsOverride,
    PilotProfile, PrefsStorage,
    saveControlsOverride, saveGameSettings, savePilotProfile,
} from './client_prefs.js';
import {
    anchorCopyPoint, anchorRestoredSave, BEFORE_RUST_LABEL,
    appendCheckpoint, checkpointState, decodeHistoryValue, historyKeyFor,
    loadHistory, OpenAtDepartureResult, PilotHistory, PilotHistoryCodec,
    removeHistory, rewindToLastDeparture, truncateAfter, writeHistory,
} from './pilot_history.js';
import {
    convertOriginalPilotBytes, OriginalPilotContext,
} from './original_pilot_import.js';
import { invalidateEnhancements } from '../enhancements.js';
import { clientStorage } from '../client/client_storage.js';
import {
    isQuotaError, PilotStore, storageFullReason,
} from '../client/pilot_store.js';
import { COPY_FORMAT, readRustCopy, RustCopy } from '../client/rust_copies.js';

/** localStorage key: the pilot registry (of the server-data scenario). */
export const PILOT_REGISTRY_KEY = 'novajs:pilots';
/** Where an unreadable registry is parked instead of being dropped. */
export const PILOT_REGISTRY_QUARANTINE_KEY = 'novajs:pilots:quarantine';

// ---------------------------------------------------------------------------
// Scenarios (docs/byo_data.md, "Scenario libraries"): each scenario has its
// own pilots.
// ---------------------------------------------------------------------------
//
// A player with their own EV Nova library plays several scenarios (the base
// game with some plug-ins, total conversions...), each with its own pilots
// and their per-pilot preferences, like the original's per-game Pilots
// folders. The REGISTRY is what is scoped: the server-data scenario (and
// every pilot made before scenarios existed) keeps `novajs:pilots` exactly
// as it was; scenario <id> has `novajs:pilots:scenario:<id>`. Pilot SAVE
// keys stay `novajs:save:pilot-<id>` with globally unique ids, so no pilot
// data moves, the pilot store's rules (client/pilot_store.ts) apply
// unchanged, and a pilot belongs to the scenario whose registry lists it.
// The legacy single slot (`novajs:save`) is only ever adopted by the
// server-data scenario, and a scenario with no pilot loaded flies a slot of
// its own, never the legacy one. Display preferences (client_prefs.ts
// DisplaySettings) stay per browser.

let scenarioId: string | undefined;

/**
 * Selects the scenario whose pilots every function here reads and writes:
 * undefined (or '') for the server's data. Call once at page start, before
 * anything reads a pilot (browser.ts).
 */
export function setPilotScenario(id: string | undefined): void {
    scenarioId = id ? id : undefined;
    invalidateEnhancements();
}

/** A short, stable tag of a scenario id (32-bit FNV-1a, base 36). */
function scenarioTag(id: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) {
        hash ^= id.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
}

/** The scenario setPilotScenario selected (undefined: the server's data). */
export function pilotScenario(): string | undefined {
    return scenarioId;
}

/** The registry key of the selected scenario. */
export function pilotRegistryKey(): string {
    return scenarioId === undefined ? PILOT_REGISTRY_KEY
        : `novajs:pilots:scenario:${scenarioId}`;
}

function pilotRegistryQuarantineKey(): string {
    return scenarioId === undefined ? PILOT_REGISTRY_QUARANTINE_KEY
        : `${pilotRegistryKey()}:quarantine`;
}

/**
 * The save key a scenario flies while it has no pilot at all (the server-
 * data scenario flies the legacy slot then, as before scenarios). Under
 * `novajs:save:pilot-`, so it is pilot data like any other pilot's save.
 */
export function scenarioFallbackSaveKey(id: string): string {
    return `novajs:save:pilot-scenario-${encodeURIComponent(id)}`;
}

/** The save key the selected scenario flies while it has no pilot at all. */
function fallbackSaveKey(): string {
    return scenarioId === undefined ? SAVE_KEY
        : scenarioFallbackSaveKey(scenarioId);
}

/**
 * Registry schema version. Bump only on a non-additive change; readable
 * range is [MIN_READABLE_REGISTRY_VERSION, PILOT_REGISTRY_VERSION].
 */
export const PILOT_REGISTRY_VERSION = 1;
export const MIN_READABLE_REGISTRY_VERSION = 1;

/**
 * Save-key prefix for pilots created through the registry. The legacy
 * pilot keeps the bare `novajs:save`. The `pilot-` infix guarantees a
 * generated key can never collide with `novajs:save:quarantine`.
 */
export const PILOT_SAVE_KEY_PREFIX = 'novajs:save:pilot-';

/** Marker + version for the export file format. */
export const PILOT_FILE_FORMAT = 'novajs-pilot';
export const PILOT_FILE_VERSION = 1;

const PilotProfileCodec = t.intersection([
    t.type({
        name: t.string,
        nickname: t.string,
        gender: t.string,
        strict: t.boolean,
    }),
    // `char`: the chär chosen at New Pilot (client_prefs PilotProfile).
    t.partial({ shipNumber: t.number, char: t.string }),
]);

/**
 * A stored control override: action -> the `event.code` it is bound to.
 *
 * The list form exists for displacement (client_prefs.bindControl): when
 * a key is taken from an action that owned several, the survivors are
 * written out, and one of them may be modifier-gated. It mirrors
 * controls.json's own grammar so the two stay interchangeable.
 *
 * Note this is only ever written when an action keeps 2+ keys, or a
 * modifier-gated key, after losing one — which the stock controls.json
 * cannot produce (its one multi-key rebindable action, fireSecondary,
 * has exactly two bare keys, so a single survivor stays a plain string).
 */
const ControlsOverrideCodec = t.record(t.string, t.union([
    t.string,
    t.array(t.union([
        t.string,
        t.intersection([
            t.type({ key: t.string }),
            t.partial({ modifiers: t.array(t.string) }),
        ]),
    ])),
]));

/** One pilot file: identity plus where its save lives. */
export const PilotRecord = t.intersection([
    t.type({
        /** Stable registry id (also used to build `saveKey`). */
        id: t.string,
        /** Display name, unique within the registry. */
        name: t.string,
        /** Storage key holding this pilot's SaveEnvelope. */
        saveKey: t.string,
    }),
    t.partial({
        profile: PilotProfileCodec,
        /** Per-pilot control bindings (action -> event.code). */
        controls: ControlsOverrideCodec,
        /** Per-pilot game settings. */
        settings: t.record(t.string, t.union([t.boolean, t.string])),
        created: t.number,
        /** When the record itself last changed (its controls or settings). */
        updated: t.number,
        /**
         * Wall-clock ms the pilot was last flown: stamped when it is
         * loaded into a game and on every save of that game
         * (touchPilotBySaveKey). The Open Pilot list sorts on it
         * (pilotRecency). ADDITIVE — an older build ignores it, and a
         * record from before it existed falls back to its other
         * timestamps — so the registry version does not move.
         */
        lastUsed: t.number,
        /**
         * Set while the pilot's save names content the installed game
         * data does not define (title/pilot_quarantine.ts): the reason,
         * shown to the player. The save is untouched; the next entry
         * that validates clears this. ADDITIVE — an older build ignores
         * it — so the registry version does not move.
         */
        quarantine: t.type({ reason: t.string }),
    }),
]);
export type PilotRecord = t.TypeOf<typeof PilotRecord>;

export const PilotRegistry = t.type({
    version: t.number,
    activeId: t.union([t.string, t.null]),
    pilots: t.array(PilotRecord),
});
export type PilotRegistry = t.TypeOf<typeof PilotRegistry>;

/** The on-disk shape of an exported pilot file. */
export const PilotFile = t.intersection([
    t.type({
        format: t.literal(PILOT_FILE_FORMAT),
        version: t.number,
        name: t.string,
    }),
    t.partial({
        profile: PilotProfileCodec,
        controls: ControlsOverrideCodec,
        settings: t.record(t.string, t.union([t.boolean, t.string])),
        /**
         * The pilot's save envelope, or null for a pilot that never
         * played. RAW at this level — a version and an unknown payload —
         * because the file may hold any version save_game can still read;
         * importPilot runs it through decodeSave, which migrates and
         * validates it, before anything is written.
         */
        save: t.union([RawSaveEnvelope, t.null]),
        /**
         * The pilot's checkpoint history (pilot_history.ts), added in a
         * later build. ADDITIVE and unvalidated at this level: an older
         * build ignores it, and this build decodes it separately on import
         * (an unreadable history is dropped, never a reason to refuse the
         * pilot).
         */
        history: t.unknown,
    }),
]);
export type PilotFile = t.TypeOf<typeof PilotFile>;

function getStorage(storage?: PrefsStorage): PrefsStorage | undefined {
    // The pilot store in the browser: the registry stays in localStorage,
    // the pilots' saves and histories go to IndexedDB
    // (client/pilot_store.ts).
    return storage ?? clientStorage();
}

function emptyRegistry(): PilotRegistry {
    return { version: PILOT_REGISTRY_VERSION, activeId: null, pilots: [] };
}

/**
 * True when `novajs:save:pilot-<id>`'s slot already holds a save.
 *
 * A registry that was quarantined (or never written, after a failed
 * storage write) leaves saves behind that no record points at. Handing a
 * new pilot one of those ids would silently adopt a stranger's game —
 * and the callers that follow a mint with a reset or an import write
 * would then destroy it.
 */
function saveSlotOccupied(id: string, store?: PrefsStorage): boolean {
    if (!store) {
        return false;
    }
    try {
        return store.getItem(`${PILOT_SAVE_KEY_PREFIX}${id}`) != null;
    } catch {
        return false;
    }
}

/** A registry id that is stable, unique, and safe inside a storage key. */
function makePilotId(existing: readonly PilotRecord[],
    store?: PrefsStorage): string {
    const taken = new Set(existing.map(p => p.id));
    // Deterministic-enough for a client-local registry: time plus a
    // collision-avoiding counter. No Math.random (see determinism rules)
    // even though this never reaches the sim.
    // A scenario's pilots carry its tag: two registries never see each
    // other, so two pilots made in the same millisecond in two scenarios
    // must not share an id (and with it a save key).
    const base = Date.now().toString(36)
        + (scenarioId !== undefined ? `-s${scenarioTag(scenarioId)}` : '');
    let id = base;
    let n = 1;
    while (taken.has(id) || saveSlotOccupied(id, store)) {
        id = `${base}-${n++}`;
    }
    return id;
}

/**
 * Makes `name` unique within `existing` by appending " (2)", " (3)", ...
 * Used by import so a colliding file is disambiguated, never silently
 * overwriting the pilot already in the registry.
 */
export function uniquePilotName(name: string,
    existing: readonly PilotRecord[]): string {
    const trimmed = name.trim() || 'Unnamed Pilot';
    const taken = new Set(existing.map(p => p.name));
    if (!taken.has(trimmed)) {
        return trimmed;
    }
    let n = 2;
    while (taken.has(`${trimmed} (${n})`)) {
        n++;
    }
    return `${trimmed} (${n})`;
}

/**
 * Builds the first-run registry from whatever single-slot data exists.
 *
 * The legacy save stays at `novajs:save`; the legacy controls/settings
 * overrides and pilot profile are folded into that pilot's record so a
 * player's existing bindings follow them rather than being lost.
 * Returns an empty registry when there is nothing to migrate.
 */
export function migrateLegacy(storage?: PrefsStorage): PilotRegistry {
    const store = getStorage(storage);
    const registry = emptyRegistry();
    // Only the server-data scenario adopts the legacy slot: it is where
    // every pilot from before scenarios lives.
    if (!store || scenarioId !== undefined) {
        return registry;
    }
    let legacySave: string | null = null;
    try {
        legacySave = store.getItem(SAVE_KEY);
    } catch {
        legacySave = null;
    }
    const profile = loadPilotProfile(storage);
    if (legacySave == null && !profile) {
        // Nothing to adopt: a genuinely fresh install.
        return registry;
    }
    adoptSave(registry, SAVE_KEY, storage);
    return registry;
}

/**
 * Adds the pilot of the save at `saveKey` to `registry`. The save stays
 * where it is: adopted in place, never moved.
 *
 * The registry's first pilot becomes the active one and takes the
 * browser-wide bindings and settings with it: they are what was in use
 * while there was no pilot, in every scenario (loadPilotControls,
 * loadPilotSettings). The browser-wide profile belongs to the server-data
 * scenario. Beside other pilots none of that is this save's.
 */
function adoptSave(registry: PilotRegistry, saveKey: string,
    storage?: PrefsStorage): void {
    const first = registry.pilots.length === 0;
    const profile = first && scenarioId === undefined
        ? loadPilotProfile(storage) : undefined;
    const controls = first ? loadControlsOverride(storage) : {};
    const settings = first ? loadGameSettings(storage) : {};
    const now = Date.now();
    const record: PilotRecord = {
        id: makePilotId(registry.pilots, getStorage(storage)),
        name: uniquePilotName(profile?.name?.trim() || 'Pilot',
            registry.pilots),
        saveKey,
        ...(profile ? { profile } : {}),
        ...(Object.keys(controls).length ? { controls } : {}),
        ...(Object.keys(settings).length
            ? { settings: settings as Record<string, boolean | string> } : {}),
        created: now,
        updated: now,
    };
    registry.pilots.push(record);
    if (first) {
        registry.activeId = record.id;
    }
}

/**
 * Adopts the game flown without a pilot, if there is one no pilot has: the
 * save in the slot the scenario uses then (fallbackSaveKey). Enter Ship
 * used to fly that slot and now needs a pilot (title_flow.ts), and a deep
 * link (`?system=`) still flies it, so its save must be a pilot's or the
 * player could not reach it from the title.
 */
function adoptFallbackSave(registry: PilotRegistry,
    storage?: PrefsStorage): PilotRegistry {
    const key = fallbackSaveKey();
    if (registry.pilots.some(p => p.saveKey === key)) {
        return registry;
    }
    try {
        if (getStorage(storage)?.getItem(key) == null) {
            return registry;
        }
    } catch {
        return registry;
    }
    adoptSave(registry, key, storage);
    saveRegistry(registry, storage);
    return registry;
}

/**
 * Loads the registry, migrating the legacy single slot on first run and
 * adopting a game flown without a pilot (adoptFallbackSave).
 *
 * An unreadable registry is parked at the quarantine key rather than
 * dropped, matching save_game's discipline, and this build then falls
 * back to migration so the player still reaches their legacy save.
 */
export function loadRegistry(storage?: PrefsStorage): PilotRegistry {
    const store = getStorage(storage);
    const unsaved = unsavedRegistries(store).get(pilotRegistryKey());
    let raw = storedRegistryText(store);
    if (unsaved) {
        if (raw === unsaved.base) {
            raw = unsaved.text;
        } else {
            // Another tab has written the registry since: go on from its
            // registry, with what this page did to the pilots done to it.
            unsavedRegistries(store).delete(pilotRegistryKey());
            const merged = raw == null ? undefined
                : withUnsavedPilots(raw, unsaved);
            if (merged) {
                saveRegistry(merged, storage);
                return adoptFallbackSave(merged, storage);
            }
        }
    }
    if (raw == null && !store) {
        return emptyRegistry();
    }
    if (raw == null) {
        const migrated = migrateLegacy(storage);
        if (migrated.pilots.length > 0) {
            saveRegistry(migrated, storage);
        }
        return adoptFallbackSave(migrated, storage);
    }
    const registry = decodeRegistry(raw);
    return registry ? adoptFallbackSave(registry, storage)
        : quarantineRegistry(raw, store, storage);
}

/** The registry in `text`, or undefined when this build cannot read it. */
function decodeRegistry(text: string): PilotRegistry | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return undefined;
    }
    const decoded = PilotRegistry.decode(parsed);
    if (isLeft(decoded)) {
        return undefined;
    }
    const { version } = decoded.right;
    return version < MIN_READABLE_REGISTRY_VERSION
        || version > PILOT_REGISTRY_VERSION ? undefined : decoded.right;
}

/** The registry as the storage has it, or null. */
function storedRegistryText(store: PrefsStorage | undefined): string | null {
    try {
        return store?.getItem(pilotRegistryKey()) ?? null;
    } catch {
        return null;
    }
}

function quarantineRegistry(raw: string, store: PrefsStorage | undefined,
    storage?: PrefsStorage): PilotRegistry {
    unsavedRegistries(store).delete(pilotRegistryKey());
    try {
        if (!store) {
            return emptyRegistry();
        }
        store.setItem(pilotRegistryQuarantineKey(), raw);
        store.removeItem(pilotRegistryKey());
    } catch {
        // Best effort.
    }
    console.warn('Ignoring an unreadable pilot registry (moved to '
        + `'${pilotRegistryQuarantineKey()}').`);
    const migrated = migrateLegacy(storage);
    if (migrated.pilots.length > 0) {
        saveRegistry(migrated, storage);
    }
    return adoptFallbackSave(migrated, storage);
}

/**
 * Writes the registry to `store`, THROWING what the storage throws (a
 * quota error, above all). For the callers that must roll their other
 * writes back when it fails (commitNewPilot); everything else wants
 * saveRegistry.
 */
function writeRegistry(registry: PilotRegistry, store: PrefsStorage): void {
    store.setItem(pilotRegistryKey(),
        JSON.stringify(PilotRegistry.encode(registry)));
    unsavedRegistries(store).delete(pilotRegistryKey());
}

/** A registry the storage would not take. */
interface UnsavedRegistry {
    /** The registry, encoded. */
    readonly text: string;
    /** What the storage held instead. Once it holds something else, another
     * tab has written it, and `text` no longer stands for the whole. */
    readonly base: string | null;
}

/**
 * Registries their storage would not take (full, or the browser blocks
 * it), by registry key: this page goes on with them, so the pilot just
 * made is still there for Enter Ship. The next write that works stores
 * the registry and ends it.
 */
const unsavedByStore = new WeakMap<object, Map<string, UnsavedRegistry>>();
/** Stands for "no storage at all" in unsavedByStore. */
const NO_STORE = {};

function unsavedRegistries(store: PrefsStorage | undefined):
    Map<string, UnsavedRegistry> {
    let unsaved = unsavedByStore.get(store ?? NO_STORE);
    if (!unsaved) {
        unsaved = new Map();
        unsavedByStore.set(store ?? NO_STORE, unsaved);
    }
    return unsaved;
}

/**
 * The stored registry with the pilots this page added to its unsaved copy
 * added, and the ones it deleted there deleted. Undefined when the stored
 * one cannot be read.
 */
function withUnsavedPilots(stored: string, unsaved: UnsavedRegistry):
    PilotRegistry | undefined {
    const registry = decodeRegistry(stored);
    const mine = decodeRegistry(unsaved.text);
    if (!registry || !mine) {
        return registry;
    }
    const base = (unsaved.base != null && decodeRegistry(unsaved.base))
        || emptyRegistry();
    const has = (pilots: readonly PilotRecord[], id: string | null) =>
        pilots.some(p => p.id === id);
    const deleted = base.pilots.filter(p => !has(mine.pilots, p.id));
    // Not a save the other tab adopted as well (adoptFallbackSave): two
    // records of one save would go together when either is deleted.
    const added = mine.pilots.filter(p => !has(base.pilots, p.id)
        && !registry.pilots.some(q => q.id === p.id
            || q.saveKey === p.saveKey));
    const pilots = [...registry.pilots.filter(p => !has(deleted, p.id)),
        ...added];
    // The pilot made here is the one this page has loaded.
    const activeId = has(added, mine.activeId) ? mine.activeId
        : has(pilots, registry.activeId) ? registry.activeId : null;
    return { ...registry, pilots, activeId };
}

/**
 * Persists the registry, or keeps it for this page when the storage will
 * not (unsavedRegistries). Never throws.
 */
export function saveRegistry(registry: PilotRegistry,
    storage?: PrefsStorage): void {
    const store = getStorage(storage);
    try {
        if (!store) {
            throw new Error('This browser gives the page no storage.');
        }
        writeRegistry(registry, store);
    } catch (e) {
        console.warn('Failed to write the pilot registry', e);
        unsavedRegistries(store).set(pilotRegistryKey(), {
            text: JSON.stringify(PilotRegistry.encode(registry)),
            base: storedRegistryText(store),
        });
    }
    // The active pilot, or its settings, may have changed: the live
    // NovaJS Enhancements values are re-read on their next use.
    invalidateEnhancements();
}

/** Every pilot in the registry, in creation order. */
export function listPilots(storage?: PrefsStorage): PilotRecord[] {
    return loadRegistry(storage).pilots;
}

// ---------------------------------------------------------------------------
// Recency: the Open Pilot list's order.
// ---------------------------------------------------------------------------

function finiteTimes(times: readonly (number | undefined)[]): number[] {
    return times.filter((at): at is number =>
        typeof at === 'number' && Number.isFinite(at));
}

/**
 * When pilot `pilot` was last used, as wall-clock ms, or undefined when
 * nothing about it says.
 *
 * `lastUsed` (stamped on every load and save) is the real answer, but a
 * pilot from before it existed has none, so this is the LATEST of every
 * time the pilot was touched: lastUsed, the record's created / updated,
 * and `newestCheckpointAt` — the `at` of its newest history checkpoint,
 * which a caller holding the history passes (checkpoints are recorded on
 * every departure, so for an old pilot it is the last time it flew).
 */
export function pilotRecency(pilot: Pick<PilotRecord,
    'lastUsed' | 'created' | 'updated'>, newestCheckpointAt?: number):
    number | undefined {
    const times = finiteTimes([pilot.lastUsed, pilot.created, pilot.updated,
        newestCheckpointAt]);
    return times.length > 0 ? Math.max(...times) : undefined;
}

/**
 * `items` sorted most recently used first (a new array; the input is not
 * touched). `recency` says when each was last used; items it has no time
 * for go after every timed one. Ties, and the untimed, fall back to name
 * order (case-insensitive, numbers in numeric order), then `id`, so the
 * order is total and stable across reloads.
 */
export function sortByRecency<T extends { id: string, name: string }>(
    items: readonly T[], recency: (item: T) => number | undefined): T[] {
    const keyed = items.map(item => ({ item, at: recency(item) }));
    keyed.sort((a, b) => {
        if (a.at !== b.at) {
            if (a.at === undefined) { return 1; }
            if (b.at === undefined) { return -1; }
            return b.at - a.at;
        }
        const byName = a.item.name.localeCompare(b.item.name, undefined,
            { sensitivity: 'base', numeric: true });
        if (byName !== 0) {
            return byName;
        }
        return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    });
    return keyed.map(k => k.item);
}

/**
 * Stamps the pilot whose save lives at `saveKey` as used at `now`: the
 * game client calls it when the pilot is loaded and on every save, so the
 * Open Pilot list puts the pilot being flown first. Keyed by SAVE key —
 * the key the save layer is actually writing — rather than the registry's
 * activeId, which another tab could have moved meanwhile. No-op for a
 * key no pilot owns (a deep-link session before any pilot exists).
 *
 * Bookkeeping only: `updated` does not move, and NovaJS Enhancements are
 * not invalidated (no setting changed). Never throws.
 */
export function touchPilotBySaveKey(saveKey: string, storage?: PrefsStorage,
    now: number = Date.now()): void {
    const store = getStorage(storage);
    if (!store) {
        return;
    }
    // Only an existing, readable registry is stamped: a missing or broken
    // one is loadRegistry's to migrate or quarantine, never a save's. One
    // the storage refused counts, so every save tries to store it again.
    if (storedRegistryText(store) == null
        && !unsavedRegistries(store).has(pilotRegistryKey())) {
        return;
    }
    const registry = loadRegistry(storage);
    const index = registry.pilots.findIndex(p => p.saveKey === saveKey);
    if (index < 0) {
        return;
    }
    registry.pilots[index] = { ...registry.pilots[index], lastUsed: now };
    try {
        writeRegistry(registry, store);
    } catch (e) {
        console.warn('Failed to stamp the pilot as used', e);
    }
}

/** The active pilot, or undefined when none is selected. */
export function getActivePilot(storage?: PrefsStorage):
    PilotRecord | undefined {
    const registry = loadRegistry(storage);
    return registry.pilots.find(p => p.id === registry.activeId);
}

/**
 * Selects a pilot and points the save layer at its key. Returns the
 * selected record, or undefined when the id is unknown.
 */
export function selectPilot(id: string, storage?: PrefsStorage):
    PilotRecord | undefined {
    const registry = loadRegistry(storage);
    const found = registry.pilots.find(p => p.id === id);
    if (!found) {
        return undefined;
    }
    registry.activeId = id;
    saveRegistry(registry, storage);
    setActiveSaveKey(found.saveKey);
    return found;
}

/** What openPilot did. */
export interface OpenedPilot {
    /** The pilot, now the active one. */
    readonly pilot: PilotRecord;
    /** The last-departure decision and whether it rewound; undefined when
     * "Open pilots at their last departure" is off. */
    readonly departure?: OpenAtDepartureResult;
}

/**
 * Open Pilot's choice (title/title_flow.ts): makes pilot `id` active
 * (selectPilot), mirrors its profile into the legacy profile slot the
 * title readout falls back on, and, when `atLastDeparture` (the browser's
 * "Open pilots at their last departure", on by default), puts it back at
 * its last departure through pilot_history.ts rewindToLastDeparture.
 * Starts nothing: the title stays on its menu showing the pilot. Undefined
 * (nothing changed) for an unknown id.
 */
export async function openPilot(id: string,
    options: { readonly atLastDeparture: boolean },
    storage?: PrefsStorage, at?: number): Promise<OpenedPilot | undefined> {
    const pilot = selectPilot(id, storage);
    if (!pilot) {
        return undefined;
    }
    if (pilot.profile) {
        savePilotProfile(pilot.profile, storage);
    }
    if (!options.atLastDeparture) {
        return { pilot };
    }
    return {
        pilot,
        departure: await rewindToLastDeparture(pilot.saveKey, storage, at),
    };
}

/**
 * Where the save layer points while NO pilot is loaded: a key no pilot
 * ever has, so nothing reads or writes a pilot's save then. (The legacy
 * slot will not do: the migrated first pilot keeps its save there.)
 */
export const NO_PILOT_SAVE_KEY = 'novajs:save:no-pilot';

/**
 * Whether the registry has pilots but none of them is loaded: the title
 * after a death with "Respawn after death" off (unloadActivePilot), until
 * Open Pilot or New Pilot loads one. A fresh install (no pilot at all) is
 * not this state: its save layer points at the fallback slot, which a deep
 * link (`?system=`) flies. The title asks getActivePilot instead: Enter
 * Ship needs a pilot in both.
 */
export function noPilotLoaded(storage?: PrefsStorage): boolean {
    const registry = loadRegistry(storage);
    return registry.pilots.length > 0
        && !registry.pilots.some(p => p.id === registry.activeId);
}

/**
 * Unloads the active pilot (a death with "Respawn after death" off: the
 * original's title then has no pilot loaded, reference "The player's
 * death (death)"). The pilot and its save are untouched; Open Pilot
 * loads it again. Persisted, so a reload keeps the title empty.
 */
export function unloadActivePilot(storage?: PrefsStorage): void {
    const registry = loadRegistry(storage);
    if (registry.pilots.length === 0) {
        return;
    }
    registry.activeId = null;
    saveRegistry(registry, storage);
    setActiveSaveKey(NO_PILOT_SAVE_KEY);
}

/**
 * Points the save layer at whichever pilot is active. Call once at
 * startup, before anything reads the save.
 */
export function applyActivePilot(storage?: PrefsStorage):
    PilotRecord | undefined {
    const active = getActivePilot(storage);
    setActiveSaveKey(active ? active.saveKey
        : noPilotLoaded(storage) ? NO_PILOT_SAVE_KEY : fallbackSaveKey());
    return active;
}

/**
 * The pilot Enter Ship flies: the active one, or undefined when none is
 * loaded. The registry is shared by every tab, the save key is this tab's:
 * when another tab loaded the pilot, this one may still point at a slot no
 * pilot has, so it is brought into step rather than flying that slot.
 */
export function pilotToFly(storage?: PrefsStorage): PilotRecord | undefined {
    const active = getActivePilot(storage);
    if (active && !listPilots(storage)
        .some(p => p.saveKey === getActiveSaveKey())) {
        applyActivePilot(storage);
    }
    return active;
}

/**
 * Creates a pilot from a New Pilot profile and makes it active. Its name
 * is disambiguated against the existing pilots. A fresh pilot carries no
 * `controls`, so it starts from the served controls.json defaults.
 */
export function createPilot(profile: PilotProfile, storage?: PrefsStorage):
    PilotRecord {
    const registry = loadRegistry(storage);
    const id = makePilotId(registry.pilots, getStorage(storage));
    const now = Date.now();
    const record: PilotRecord = {
        id,
        name: uniquePilotName(profile.name, registry.pilots),
        saveKey: `${PILOT_SAVE_KEY_PREFIX}${id}`,
        profile,
        created: now,
        updated: now,
        // A new pilot is flown straight away (title_flow enters the game).
        lastUsed: now,
    };
    registry.pilots.push(record);
    registry.activeId = id;
    saveRegistry(registry, storage);
    setActiveSaveKey(record.saveKey);
    return record;
}

/**
 * Deletes a pilot and its save data. If it was active, the first
 * remaining pilot becomes active (or none).
 *
 * "Its save data" is every key derived from the pilot's save key: the
 * save itself, its checkpoint history (and an unreadable one parked at
 * `<saveKey>:history:quarantine`, which removeHistory covers), its
 * discovery record (`<saveKey>:discovery`, discovery_store.ts) and any
 * quarantined unreadable save (`<saveKey>:quarantine`, save_game.ts). Pilot ids are
 * time+random, so a later pilot never inherits an orphan — but the
 * discovery record is a whole explored-galaxy map per pilot, and a stale
 * quarantine entry reads as a ghost in the "quarantined save" diagnostics
 * (review finding #77).
 */
export function deletePilot(id: string, storage?: PrefsStorage): void {
    const store = getStorage(storage);
    const registry = loadRegistry(storage);
    const found = registry.pilots.find(p => p.id === id);
    if (!found) {
        return;
    }
    registry.pilots = registry.pilots.filter(p => p.id !== id);
    if (registry.activeId === id) {
        registry.activeId = registry.pilots[0]?.id ?? null;
    }
    // The save goes before the registry is written: writing it re-reads the
    // registry (invalidateEnhancements' listeners), and a pilot's save
    // still in the fallback slot would be adopted again as a new pilot.
    if (store) {
        for (const key of [found.saveKey, discoveryKeyFor(found.saveKey),
            quarantineKeyFor(found.saveKey)]) {
            try {
                store.removeItem(key);
            } catch {
                // Best effort.
            }
        }
        removeHistory(found.saveKey, store);
        if (store instanceof PilotStore) {
            // Everything else under the save key: backups, set-aside
            // records, whatever a later build adds (pilot_store.ts).
            void store.removeFamily(found.saveKey);
        }
    }
    saveRegistry(registry, storage);
    applyActivePilot(storage);
}

/** Applies a patch to one pilot record. */
export function updatePilot(id: string, patch: Partial<PilotRecord>,
    storage?: PrefsStorage): void {
    const registry = loadRegistry(storage);
    const index = registry.pilots.findIndex(p => p.id === id);
    if (index < 0) {
        return;
    }
    registry.pilots[index] = {
        ...registry.pilots[index], ...patch, updated: Date.now(),
    };
    saveRegistry(registry, storage);
}

/**
 * Quarantines a pilot whose save cannot be flown with the installed game
 * data: records `reason` on the pilot and nothing else. Unlike an
 * unreadable save (loadSave parks those at `<saveKey>:quarantine`), the
 * save here is perfectly readable and becomes loadable again the moment
 * the missing plug-in is reinstalled, so it stays where it is — moving
 * it would make the pilot look brand new and its next game would be
 * written over nothing the player could get back. The pilot stays in
 * the registry (and exportable, and deletable).
 */
export function quarantinePilot(id: string, reason: string,
    storage?: PrefsStorage): void {
    const registry = loadRegistry(storage);
    const index = registry.pilots.findIndex(p => p.id === id);
    if (index < 0) {
        return;
    }
    registry.pilots[index] = { ...registry.pilots[index], quarantine: { reason } };
    saveRegistry(registry, storage);
}

/** Lifts a pilot's quarantine (its save validated). No-op if none. */
export function releasePilotQuarantine(id: string,
    storage?: PrefsStorage): void {
    const registry = loadRegistry(storage);
    const index = registry.pilots.findIndex(p => p.id === id);
    if (index < 0 || !registry.pilots[index].quarantine) {
        return;
    }
    const { quarantine: _released, ...rest } = registry.pilots[index];
    registry.pilots[index] = rest;
    saveRegistry(registry, storage);
}

// ---------------------------------------------------------------------------
// Per-pilot controls and settings.
// ---------------------------------------------------------------------------

/**
 * The active pilot's control overrides. Falls back to the legacy global
 * key when no pilot is selected yet, so the Preferences dialog still
 * works before a pilot exists.
 */
export function loadPilotControls(storage?: PrefsStorage): ControlsOverride {
    const active = getActivePilot(storage);
    if (!active) {
        return loadControlsOverride(storage);
    }
    // An old default the record still holds (client_prefs
    // migrateControlsOverride) gives way to today's; the next
    // Preferences OK writes the migrated map back.
    return { ...migrateControlsOverride(active.controls ?? {}) };
}

/** Persists control overrides onto the active pilot. */
export function savePilotControls(controls: ControlsOverride,
    storage?: PrefsStorage): void {
    const active = getActivePilot(storage);
    if (!active) {
        // No pilot yet: keep the legacy global slot so the choice is not
        // lost; the next created/migrated pilot picks it up.
        saveControlsOverride(controls, storage);
        return;
    }
    updatePilot(active.id, { controls: { ...controls } }, storage);
}

/** The active pilot's game settings, falling back to the legacy slot. */
export function loadPilotSettings(storage?: PrefsStorage):
    GameSettingsOverride {
    const active = getActivePilot(storage);
    if (!active) {
        return loadGameSettings(storage);
    }
    return { ...(active.settings ?? {}) } as GameSettingsOverride;
}

/** Persists game settings onto the active pilot. */
export function savePilotSettings(settings: GameSettingsOverride,
    storage?: PrefsStorage): void {
    const active = getActivePilot(storage);
    if (!active) {
        saveGameSettings(settings, storage);
        return;
    }
    updatePilot(active.id,
        { settings: { ...settings } as Record<string, boolean | string> },
        storage);
}

// ---------------------------------------------------------------------------
// Import / export.
// ---------------------------------------------------------------------------

/** The settings fields a pilot file carries over from its record. */
function recordPrefs(record: PilotRecord):
    Pick<PilotFile, 'profile' | 'controls' | 'settings'> {
    return {
        ...(record.profile ? { profile: record.profile } : {}),
        ...(record.controls ? { controls: record.controls } : {}),
        ...(record.settings ? { settings: record.settings } : {}),
    };
}

/**
 * The export-file shape of a whole pilot (exportPilot), or undefined for
 * an unknown id. `saveUnreadable` says the pilot HAS a save whose text is
 * not JSON, which the file then leaves out.
 */
function pilotFile(id: string, storage?: PrefsStorage):
    { file: PilotFile, saveUnreadable: boolean } | undefined {
    const store = getStorage(storage);
    const registry = loadRegistry(storage);
    const record = registry.pilots.find(p => p.id === id);
    if (!record) {
        return undefined;
    }
    let save: unknown = null;
    let saveUnreadable = false;
    if (store) {
        let raw: string | null = null;
        try {
            raw = store.getItem(record.saveKey);
        } catch {
            raw = null;
        }
        if (raw != null) {
            try {
                save = JSON.parse(raw);
            } catch {
                save = null;
                saveUnreadable = true;
            }
        }
    }
    // The history rides along verbatim (as parsed JSON) so a round trip
    // preserves every checkpoint; a pilot with none simply has no field.
    const history = store ? loadHistory(record.saveKey, store) : undefined;
    const file: PilotFile = {
        format: PILOT_FILE_FORMAT,
        version: PILOT_FILE_VERSION,
        name: record.name,
        ...recordPrefs(record),
        ...(save ? { save: save as PilotFile['save'] } : {}),
        ...(history ? { history: PilotHistoryCodec.encode(history) } : {}),
    };
    return { file, saveUnreadable };
}

/**
 * Serializes a pilot to the JSON text of an export file. Returns
 * undefined for an unknown id. The save envelope rides along verbatim —
 * escort blobs included — so a round trip is byte-identical.
 */
export function exportPilot(id: string, storage?: PrefsStorage):
    string | undefined {
    const built = pilotFile(id, storage);
    return built && JSON.stringify(built.file, null, 2);
}

/**
 * The name a copy of a pilot taken at a checkpoint goes by unless the
 * player picks another: "<pilot> (<checkpoint label>)".
 */
export function checkpointCopyName(pilotName: string, label: string): string {
    return `${pilotName} (${label})`;
}

/**
 * The export-file shape of ONE CHECKPOINT of a pilot
 * (exportCheckpointFile), or undefined for an unknown pilot or checkpoint.
 */
function checkpointPilotFile(id: string, checkpointIndex: number,
    storage?: PrefsStorage): { file: PilotFile, name: string } | undefined {
    const store = getStorage(storage);
    const registry = loadRegistry(storage);
    const record = registry.pilots.find(p => p.id === id);
    if (!record || !store) {
        return undefined;
    }
    const history = loadHistory(record.saveKey, store);
    if (!history || checkpointIndex < 0
        || checkpointIndex >= history.checkpoints.length) {
        return undefined;
    }
    const checkpoint = history.checkpoints[checkpointIndex];
    const save = checkpointState(history, checkpointIndex);
    // A detached copy: truncateAfter shares the live history's base and
    // checkpoint objects, and the export must not alias them. (A history
    // is plain JSON — it came out of JSON.parse — so a structured clone
    // is the same deep copy cloneJson makes, without pretending its
    // `unknown`-typed base and patch values are known to be JsonValue.)
    // A copy at a checkpoint that is not a departure is anchored there
    // ("Copied at: ..."), or opening it at its last departure would rewind
    // it to the departure before (issue #450).
    const truncated = anchorCopyPoint(
        structuredClone(truncateAfter(history, checkpointIndex)));
    const name = checkpointCopyName(record.name, checkpoint.label);
    const file: PilotFile = {
        format: PILOT_FILE_FORMAT,
        version: PILOT_FILE_VERSION,
        name,
        ...recordPrefs(record),
        save: save as PilotFile['save'],
        history: PilotHistoryCodec.encode(truncated),
    };
    return { file, name };
}

/**
 * Serializes ONE CHECKPOINT of a pilot as its own export file: the same
 * shape as exportPilot, with the checkpoint's state as the save and the
 * history truncated at that checkpoint (so the copy can itself be
 * rewound within its own past). Undefined for an unknown pilot or
 * checkpoint. The name gets the checkpoint's label appended so an
 * import lands beside, not on top of, the live pilot.
 */
export function exportCheckpointFile(id: string, checkpointIndex: number,
    storage?: PrefsStorage): { text: string, name: string } | undefined {
    const built = checkpointPilotFile(id, checkpointIndex, storage);
    return built && {
        text: JSON.stringify(built.file, null, 2), name: built.name,
    };
}

/** A filesystem-safe filename for an exported pilot. */
export function exportFileName(name: string): string {
    const safe = name.trim().replace(/[^A-Za-z0-9 _-]+/g, '').trim()
        .replace(/\s+/g, '_');
    // The original game's pilot-file extension; the payload is JSON, and
    // import validates by CONTENT, so older .novapilot.json exports keep
    // importing (the picker accepts both).
    return `${safe || 'pilot'}.plt`;
}

export type ImportResult =
    | { ok: true; pilot: PilotRecord; renamed: boolean; notes?: string[] }
    | { ok: false; reason: string };

/**
 * Writes a NEW pilot all or nothing: its save (when it has one), its
 * history (when it has one), then the registry with `record` appended.
 * The registry goes LAST, so until it lands no record points at the new
 * keys; if any write throws (a full storage, above all) the keys
 * already written are removed again and the registry is left as it was —
 * never a pilot without the save or history it was made with, never a
 * save no record points at. Returns undefined on success, else the
 * reason to show. `what` names the pilot in that reason ("imported
 * pilot", "copy").
 */
function commitNewPilot(registry: PilotRegistry, record: PilotRecord,
    saveText: string | undefined, history: PilotHistory | undefined,
    store: PrefsStorage, what: string, discovery?: string): string | undefined {
    const written: string[] = [];
    try {
        if (saveText !== undefined) {
            written.push(record.saveKey);
            store.setItem(record.saveKey, saveText);
        }
        if (history) {
            written.push(historyKeyFor(record.saveKey));
            writeHistory(record.saveKey, history, store);
        }
        if (discovery !== undefined) {
            written.push(discoveryKeyFor(record.saveKey));
            store.setItem(discoveryKeyFor(record.saveKey), discovery);
        }
        writeRegistry({ ...registry, pilots: [...registry.pilots, record] },
            store);
    } catch (e) {
        for (const key of written) {
            try {
                store.removeItem(key);
            } catch {
                // Best effort: the record was never written, so the key
                // is unreachable either way, and makePilotId never hands
                // an occupied slot out again.
            }
        }
        console.warn(`Failed to write the ${what}`, e);
        // Which storage is full, and how full, when the browser says.
        return isQuotaError(e) ? storageFullReason(what, e)
            : `Could not write the ${what}.`;
    }
    invalidateEnhancements();
    return undefined;
}

/**
 * Imports an ORIGINAL EV Nova pilot file's bytes as a new pilot
 * (title/original_pilot_import.ts maps the parsed file onto a save). The
 * converted save is validated through the live save codec like a NovaJS
 * import, then written with a one-checkpoint history ("Imported from EV
 * Nova pilot") so the rollback view can always return to the import.
 * `ctx` supplies the game-data lookups the mapping needs.
 */
export function importOriginalPilot(bytes: Uint8Array, fileName: string,
    ctx: OriginalPilotContext, storage?: PrefsStorage): ImportResult {
    let converted;
    try {
        converted = convertOriginalPilotBytes(bytes, fileName, ctx);
    } catch (e) {
        return {
            ok: false,
            reason: e instanceof Error ? e.message
                : 'That file is not an EV Nova pilot file.',
        };
    }
    const saveText = encodeSave(converted.save);
    if (decodeSave(saveText) === undefined) {
        return {
            ok: false,
            reason: 'The converted pilot did not pass this build\'s save '
                + 'validation, so it was not imported.',
        };
    }
    const store = getStorage(storage);
    const registry = loadRegistry(storage);
    const id = makePilotId(registry.pilots, store);
    const requested = converted.profile.name;
    const name = uniquePilotName(requested, registry.pilots);
    const now = Date.now();
    const record: PilotRecord = {
        id,
        name,
        saveKey: `${PILOT_SAVE_KEY_PREFIX}${id}`,
        profile: converted.profile,
        created: now,
        updated: now,
    };
    if (store) {
        const history = appendCheckpoint(undefined, JSON.parse(saveText), {
            label: 'Imported from EV Nova pilot',
            kind: 'import',
            date: converted.save.date,
            system: converted.save.system,
            ...(converted.lastStellar ? { stellar: converted.lastStellar } : {}),
            at: now,
        });
        const failed = commitNewPilot(registry, record, saveText, history,
            store, 'imported pilot');
        if (failed !== undefined) {
            return { ok: false, reason: failed };
        }
    } else {
        registry.pilots.push(record);
        saveRegistry(registry, storage);
    }
    return {
        ok: true, pilot: record, renamed: name !== requested,
        notes: converted.notes,
    };
}

/**
 * Validates and adds a pilot file's PARSED JSON as a new pilot: the
 * internals of importPilot, forkPilot and bringBackRustCopy. `what` names
 * the pilot in a failure reason; `discovery` is the text of its discovery
 * record, which a file has none of (the save has it, as of when it was made).
 */
function addPilotFromFile(parsed: unknown, storage: PrefsStorage | undefined,
    what: string, discovery?: string): ImportResult {
    const decoded = PilotFile.decode(parsed);
    if (isLeft(decoded)) {
        return { ok: false, reason: 'That file is not a NovaJS pilot file.' };
    }
    const file = decoded.right;
    if (file.version < 1 || file.version > PILOT_FILE_VERSION) {
        return {
            ok: false,
            reason: `Pilot file version ${file.version} is not supported by `
                + `this build (expected 1 to ${PILOT_FILE_VERSION}).`,
        };
    }
    // Validate the payload through the live save path before writing —
    // from the RAW parsed JSON, not the io-ts-decoded `file.save`: the
    // codec turns Map/Set-typed fields (missions, cargo, control bits)
    // into live Maps, which JSON.stringify to "{}", so re-encoding the
    // decoded object made every pilot that had ever played unreadable.
    let saveText: string | undefined;
    const rawSave = (parsed as { save?: unknown }).save;
    if (file.save && rawSave) {
        saveText = JSON.stringify(rawSave);
        if (decodeSave(saveText) === undefined) {
            return {
                ok: false,
                reason: 'That pilot\'s saved game could not be read by this '
                    + 'build, so it was not imported.',
            };
        }
    }
    // The history is optional and decoded on its own terms: an
    // unreadable one is dropped (the pilot still imports), a readable one
    // is written beside the save. Taken from the RAW parsed JSON for the
    // same Map/Set reason as the save above.
    const rawHistory = (parsed as { history?: unknown }).history;
    let history: PilotHistory | undefined;
    if (rawHistory !== undefined) {
        history = decodeHistoryValue(rawHistory);
        if (!history) {
            console.warn('Imported pilot had an unreadable history; '
                + 'importing without it.');
        }
    }

    const store = getStorage(storage);
    const registry = loadRegistry(storage);
    const id = makePilotId(registry.pilots, store);
    const requested = file.name.trim() || 'Unnamed Pilot';
    const name = uniquePilotName(requested, registry.pilots);
    const now = Date.now();
    const record: PilotRecord = {
        id,
        name,
        saveKey: `${PILOT_SAVE_KEY_PREFIX}${id}`,
        ...(file.profile ? { profile: file.profile } : {}),
        ...(file.controls ? { controls: file.controls } : {}),
        ...(file.settings ? { settings: file.settings } : {}),
        created: now,
        updated: now,
    };
    if (store) {
        const failed = commitNewPilot(registry, record, saveText, history,
            store, what, discovery);
        if (failed !== undefined) {
            return { ok: false, reason: failed };
        }
    } else {
        registry.pilots.push(record);
        saveRegistry(registry, storage);
    }
    return { ok: true, pilot: record, renamed: name !== requested };
}

/**
 * Validates and adds an exported pilot file.
 *
 * The embedded save goes through save_game's own `decodeSave`, so the
 * version range and shape rules are exactly the ones the live save path
 * enforces. An undecodable save is REFUSED — nothing is written — rather
 * than imported and quarantined later. A name that collides with an
 * existing pilot is disambiguated, never overwritten. The writes are all
 * or nothing (commitNewPilot): a full storage refuses the import cleanly.
 *
 * A copy from before a session on the Rust engine that was saved as a file
 * (rustCopyFileName) is taken in as bringing it back would.
 */
export function importPilot(text: string, storage?: PrefsStorage):
    ImportResult {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, reason: 'That file is not valid JSON.' };
    }
    if ((parsed as { format?: unknown } | null)?.format === COPY_FORMAT) {
        const copy = readRustCopy(text);
        if (copy && copy.save === null && copy.history === null && copy.discovery === null) {
            return { ok: false, reason: 'That file is a copy from before a session on the Rust engine, but has no game in it.' };
        }
        return copy ? bringBackRustCopy(copy, storage)
            : { ok: false, reason: 'That file is a copy from before a session on the Rust engine, in a form this build cannot read.' };
    }
    return addPilotFromFile(parsed, storage, 'imported pilot');
}

// ---------------------------------------------------------------------------
// Forking.
// ---------------------------------------------------------------------------

/**
 * Where a fork is taken: a checkpoint's index into the pilot's history, or
 * 'current' for the pilot's save as it stands (which may be ahead of the
 * newest checkpoint).
 */
export type ForkPoint = number | 'current';

/**
 * The name a fork is offered under: "<pilot> (<checkpoint label>)" for a
 * checkpoint (exportCheckpointFile's name), "<pilot> (copy)" for the
 * current state, made unique against the registry so the prompt shows
 * the name the pilot will really get. Undefined for an unknown pilot or
 * checkpoint.
 */
export function forkDefaultName(id: string, at: ForkPoint,
    storage?: PrefsStorage): string | undefined {
    const registry = loadRegistry(storage);
    const record = registry.pilots.find(p => p.id === id);
    if (!record) {
        return undefined;
    }
    let name: string;
    if (at === 'current') {
        name = `${record.name} (copy)`;
    } else {
        const store = getStorage(storage);
        const label = store
            ? loadHistory(record.saveKey, store)?.checkpoints[at]?.label
            : undefined;
        if (label === undefined) {
            return undefined;
        }
        name = checkpointCopyName(record.name, label);
    }
    return uniquePilotName(name, registry.pilots);
}

/** The name a pilot goes by that is brought back from a copy of `at`. */
export function rustCopyName(pilotName: string, at: number): string {
    return `${pilotName} (copy of ${dayOf(at)})`;
}

function dayOf(at: number): string {
    const date = new Date(at);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The file that such a copy is saved as, as it is stored. */
export function rustCopyFileName(pilotName: string, at: number | undefined): string {
    return exportFileName(`${pilotName} copy${at === undefined ? '' : ` ${dayOf(at)}`}`);
}

/**
 * Adds a NEW pilot, the one that `copy` has (client/rust_copies.ts: a pilot as
 * it was before a session on the Rust engine), with its save, its whole
 * history and its discoveries, through the validation of an import. The pilot
 * it was made of and the copy stay as they are, and it is not made active.
 */
export function bringBackRustCopy(copy: RustCopy, storage?: PrefsStorage,
    at: number = Date.now()): ImportResult {
    const decoded = PilotRecord.decode(copy.pilot);
    const record = isLeft(decoded) ? undefined : decoded.right;
    const parse = (text: string | null): unknown => {
        try {
            return JSON.parse(text ?? 'null');
        } catch {
            return undefined;
        }
    };
    const save = parse(copy.save), history = parse(copy.history);
    if (save === undefined) {
        return { ok: false, reason: 'The saved game in that copy could not be read.' };
    }
    let discovery = copy.discovery ?? undefined;
    if (discovery !== undefined && !isReadableDiscovery(discovery)) {
        // As with a history. (The save has what was discovered, too.)
        console.warn('The copy had an unreadable discovery record; going on without it.');
        discovery = undefined;
    }
    // (A copy of a pilot that has never flown has none of the three.)
    if ((copy.history !== null || copy.discovery !== null) && save === null
        && discovery === undefined && !decodeHistoryValue(history)) {
        return { ok: false, reason: 'Nothing in that copy could be read.' };
    }
    const result = addPilotFromFile(JSON.parse(JSON.stringify({
        format: PILOT_FILE_FORMAT, version: PILOT_FILE_VERSION,
        name: rustCopyName(record?.name ?? 'Pilot', copy.at),
        ...(record ? recordPrefs(record) : {}),
        save, ...(history === null ? {} : { history: history ?? 'unreadable' }),
    })), storage, 'copy', discovery);
    if (result.ok) {
        // Or opening it at its last departure would go back past the copy.
        anchorRestoredSave(result.pilot.saveKey, storage, at, BEFORE_RUST_LABEL);
    }
    return result;
}

/** The part of the pilot store (client/pilot_store.ts) a restore needs. */
export interface SetAsideCopies {
    contestedBackups(saveKey: string): readonly { key: string }[];
    restoreBackup(backupKey: string): Promise<boolean>;
}

/**
 * The Open Pilot dialog's Restore copy...: gives pilot `id` its newest
 * set-aside copy (`copies`, the pilot store: the save it replaces is set
 * aside in turn), then records the restored save in the pilot's history as
 * an open-time anchor (anchorRestoredSave), so opening it with "Open
 * pilots at their last departure" on keeps the copy instead of rewinding
 * it to the departure the history names (issue #450). Resolves the pilot
 * restored, or undefined when it or its copy is gone (nothing changed).
 */
export async function restoreSetAsideCopy(id: string, copies: SetAsideCopies,
    storage?: PrefsStorage, at: number = Date.now()):
    Promise<PilotRecord | undefined> {
    const pilot = loadRegistry(storage).pilots.find(p => p.id === id);
    const [setAside] = pilot ? copies.contestedBackups(pilot.saveKey) : [];
    if (!pilot || !setAside || !await copies.restoreBackup(setAside.key)) {
        return undefined;
    }
    anchorRestoredSave(pilot.saveKey, storage, at);
    return pilot;
}

/**
 * FORKS a pilot: adds a NEW pilot made from pilot `id` at `at`, leaving
 * the original untouched. The fork is exactly what exporting that point
 * (exportCheckpointFile, or exportPilot for 'current') and importing the
 * file would make — the same file shape and the same validation — so it
 * gets its own save key, the profile, controls and settings of the
 * original, and a history truncated at the fork point (a 'current' fork
 * keeps the whole history), so it can rewind within its own past. It is
 * not made active.
 *
 * `name` is the new pilot's name: empty becomes "Unnamed Pilot" and a
 * taken name is disambiguated (" (2)"), as import does (`renamed` says
 * so). The writes are all or nothing (commitNewPilot): a full storage
 * fails with a reason and leaves no partial pilot.
 *
 * Title-only, as rewinding is: the caller is the title's pilot dialogs,
 * so the original is never in flight while its save is read.
 */
export function forkPilot(id: string, at: ForkPoint, name: string,
    storage?: PrefsStorage): ImportResult {
    let file: PilotFile;
    if (at === 'current') {
        const built = pilotFile(id, storage);
        if (!built) {
            return { ok: false, reason: 'That pilot no longer exists.' };
        }
        if (built.saveUnreadable) {
            // Forking would silently make a pilot that never played.
            return {
                ok: false,
                reason: 'That pilot\'s save could not be read, so it was '
                    + 'not copied.',
            };
        }
        file = built.file;
    } else {
        const built = checkpointPilotFile(id, at, storage);
        if (!built) {
            return { ok: false, reason: 'That checkpoint no longer exists.' };
        }
        file = built.file;
    }
    // Through JSON, as an export file reaches import: the save and the
    // history are then plain RAW JSON, which is what addPilotFromFile
    // validates and writes (it never re-encodes a decoded value).
    const parsed: unknown = JSON.parse(JSON.stringify({ ...file, name }));
    return addPilotFromFile(parsed, storage, 'copy');
}
