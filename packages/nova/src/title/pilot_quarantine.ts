/**
 * The title screen's answer to a save that names an uninstalled
 * plug-in's content (issue #131).
 *
 * The player start refuses such a save before applying any of it
 * (client/player_start.ts, nova_plugin/pilot/save_content.ts), so Enter
 * Ship rejects and the session unwinds back to the title. Here that
 * rejection becomes a QUARANTINE of the pilot in the registry
 * (pilot_registry.ts quarantinePilot): the reason — naming the missing
 * plug-in and ids — is recorded on the pilot and shown to the player,
 * the save is left exactly where it is, and the player is free to open
 * another pilot or create a new one. The next entry of this pilot that
 * validates (the plug-in came back) lifts the quarantine.
 *
 * LOAD ANYWAY (Matthew's ruling on #131, 2026-11-23: quarantine with a
 * message naming the missing plug-in, "but allow loading anyway if they
 * really want to, and keep that load as a history event in the history
 * log"). The notice offers a second button; choosing it re-enters with
 * the player start told to fly the save without the missing content
 * (client/player_start.ts): a missing ship is replaced by the chär's
 * starting ship, as before #131, missing outfits are left off (the
 * escorts' too), and hires and escorts whose ship is missing are let go. Before
 * any of that, the save AS IT WAS is recorded as a checkpoint in the
 * pilot's history (recordLoadAnyway), labelled with what was missing — so
 * the load is in the history log, and rewinding to that checkpoint after
 * reinstalling the plug-in gets it all back. A load whose checkpoint could
 * not be stored is refused (LoadAnywayNotRecordedError): the first save
 * after it would be the only copy, without what was left off.
 *
 * Pure registry bookkeeping, no PIXI and no DOM, so the title flow's
 * handling is testable under node.
 */
import { currentPilotStore } from '../client/pilot_store.js';
import { clientStorage } from '../client/client_storage.js';
import {
    describeMissingSaveContent, encodeSave, isMissingSaveContentError,
    MissingSaveContent, namesRenamedPlugin, pluginOfId, SaveData,
    withoutEscortHulls, withoutEscortOutfits,
} from '../nova_plugin/pilot/index.js';
import type { PrefsStorage } from './client_prefs.js';
import { jsonEqual, type JsonValue } from './json_patch.js';
import {
    appendCheckpoint, encodeHistory, freeHistoryQuarantineKey, historyKeyFor,
    HistoryStorage, latestState, LOADED_ANYWAY_LABEL_PREFIX, loadHistory,
    metaFromEnvelope,
} from './pilot_history.js';
import {
    getActivePilot, PilotRecord, quarantinePilot, releasePilotQuarantine,
} from './pilot_registry.js';

/**
 * Handles a rejected game entry. When the rejection is a save naming
 * missing content, quarantines the active pilot and returns the message
 * to show the player; any other rejection returns undefined (the title
 * just comes back, as before). Never throws.
 */
export function quarantineOnEntryFailure(error: unknown,
    storage?: PrefsStorage): string | undefined {
    if (!isMissingSaveContentError(error)) {
        return undefined;
    }
    const pilot = getActivePilot(storage);
    const who = pilot ? `${pilot.name}'s saved game` : 'This saved game';
    const reason = `${who} ${describeMissingSaveContent(error.missing)}.`;
    if (pilot) {
        quarantinePilot(pilot.id, reason, storage);
    }
    // A plug-in that is installed under a new name (issue #310) is not
    // brought back by reinstalling it, so do not advise that.
    const advice = namesRenamedPlugin(error.missing)
        ? `${reason} The save has been kept as it is, but this `
            + 'version of the game cannot read it under the plug-in\'s new '
            + 'name: open another pilot or create a new one.'
        : `${reason} The save has been kept as it is: reinstall the `
            + `plug-in to fly ${pilot ? pilot.name : 'this pilot'} again, or `
            + 'open another pilot or create a new one.';
    return `${advice}\n\n${loadAnywayExplanation(error.missing)}`;
}

/** The notice's second button (see the module doc). */
export const LOAD_ANYWAY_BUTTON = 'Load Anyway';

/** What the notice says Load Anyway will do. */
function loadAnywayExplanation(missing: readonly MissingSaveContent[]):
    string {
    const outfits = missing.some(m => m.kind === 'outfit');
    const escortOutfits = missing.some(m => m.kind === 'escortOutfit');
    const losses = [
        ...missing.some(m => m.kind === 'ship')
            ? ['the ship is replaced by the starting ship'] : [],
        ...outfits
            ? [`the missing outfits are left off${escortOutfits
                ? ', the escorts\' too' : ''}`]
            : escortOutfits
                ? ['the missing outfits are left off the escorts'] : [],
        ...missing.some(m => m.kind === 'hire')
            ? ['the hired escorts that had not yet lifted off and whose '
                + 'ships are missing are let go'] : [],
        ...missing.some(m => m.kind === 'escort')
            ? ['the escorts whose ships are missing are let go, with their '
                + 'cargo and any fighters of theirs'] : [],
    ];
    return `${LOAD_ANYWAY_BUTTON} flies the pilot without it (`
        + `${losses.join('; ')}) and notes the load in the pilot's `
        + 'history, where the save as it was can be rewound to.';
}

/**
 * The history label for a load without missing content, naming each
 * missing plug-in (or, for a stock-prefixed id, the id), e.g.
 * `Loaded anyway without "missing-plugin"`.
 */
export function loadAnywayLabel(missing: readonly MissingSaveContent[]):
    string {
    const names = [...new Set(missing.map(({ id }) => {
        const plugin = pluginOfId(id);
        return plugin === undefined ? id : `"${plugin}"`;
    }))];
    return `${LOADED_ANYWAY_LABEL_PREFIX}${names.join(', ')}`;
}

/**
 * A Load Anyway was refused because the save as it was could not be kept in
 * the pilot's history. Nothing of the save has been applied or changed.
 */
export class LoadAnywayNotRecordedError extends Error {
    constructor(cause: unknown) {
        super('The save as it was could not be kept in the pilot\'s history.');
        this.name = 'LoadAnywayNotRecordedError';
        this.cause = cause;
    }
}

/**
 * What the title tells the player when the load was refused that way. The
 * reload is needed: on a full disk Chrome can close the database under the
 * page, and it stays closed however much room is made.
 */
export const LOAD_ANYWAY_NOT_RECORDED_NOTICE = 'The game could not keep the '
    + 'saved game as it was in the pilot\'s history, so the pilot was not '
    + 'entered. Nothing has been changed. The browser\'s storage may be full, '
    + 'or not answering: export the pilot from Open Pilot to be safe, make '
    + 'some room, then reload the page and try again.';

/**
 * How long a Load Anyway waits for the browser's storage, in ms, before it
 * is refused. Nothing is on screen meanwhile.
 */
export const RECORD_TIME_LIMIT_MS = 10_000;

/**
 * Records the history event of a Load Anyway: a checkpoint of `save` (the
 * pilot's save as it stands, before the player start leaves anything off)
 * under the pilot's save key, labelled by loadAnywayLabel. Loading the same
 * save anyway again (the entry failed further on, or the page was reloaded
 * before the first save) adds no second one.
 *
 * Resolves once the checkpoint is STORED, and rejects with
 * {@link LoadAnywayNotRecordedError} when it cannot be. It used to be only
 * logged, but the session's first save overwrites the stored one, so
 * without the checkpoint what was left off is gone for good, and the notice
 * has just promised the player the opposite. With the browser's pilot store
 * in use, stored means committed to IndexedDB (PilotStore.commit), and a
 * store that does not answer within `timeLimitMs` counts as a refusal; an
 * entry that lands after that is one more checkpoint, which the next try
 * finds there.
 *
 * A history that cannot be read, or no longer folds, cannot be added to. Its text is
 * set aside under its quarantine key first, and a new history is started.
 */
export async function recordLoadAnyway(saveKey: string, save: SaveData,
    missing: readonly MissingSaveContent[], storage?: HistoryStorage,
    at: number = Date.now(), timeLimitMs = RECORD_TIME_LIMIT_MS):
    Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(
            `The storage did not answer within ${timeLimitMs} ms.`)),
            timeLimitMs);
    });
    late.catch(() => { /* Raced below; it may also fire after the race. */ });
    try {
        const store = storage ?? clientStorage();
        if (!store) {
            throw new Error('There is no storage to keep it in.');
        }
        const envelope = JSON.parse(encodeSave(save)) as JsonValue;
        const label = loadAnywayLabel(missing);
        const key = historyKeyFor(saveKey);
        const pilotStore = currentPilotStore();
        const put = async (to: string, text: string) => {
            if (store === pilotStore) {
                await Promise.race([pilotStore.commit(to, text), late]);
            } else {
                store.setItem(to, text);
            }
            if (store.getItem(to) !== text) {
                throw new Error(`'${to}' does not read back.`);
            }
        };
        const raw = store.getItem(key);
        let history = loadHistory(saveKey, store);
        try {
            latestState(history);
        } catch (e) {
            console.warn('The pilot history no longer applies; it is set aside '
                + 'and a new one is started:', e);
            history = undefined;
        }
        if (raw != null && history === undefined) {
            // One that does not even decode was moved there by loadHistory;
            // either way it is safe there before anything takes its place.
            await put(freeHistoryQuarantineKey(saveKey, raw, store), raw);
        }
        const newest = history?.checkpoints[history.checkpoints.length - 1];
        const recorded = history !== undefined && newest?.label === label
            && jsonEqual(latestState(history)!, envelope);
        // Written again even when it is there: it may only be in memory, or
        // in localStorage, from an earlier attempt.
        await put(key, encodeHistory(recorded ? history!
            : appendCheckpoint(history, envelope, {
                label,
                kind: 'other',
                ...metaFromEnvelope(envelope),
                at,
            })));
    } catch (e) {
        throw new LoadAnywayNotRecordedError(e);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * `save` without the outfits, pending hires and escorts `missing` names, for
 * a Load Anyway: a missing outfit cannot be built, a hire's or an escort's
 * missing hull cannot be loaded, and kept in the save any of them would
 * refuse the pilot again at the next entry. A missing outfit is left off
 * the escort that carries it; an escort whose hull is missing is let go
 * (saved_escort_content.ts). (A missing ship needs nothing here: the player
 * start already falls back to the chär's ship for an id the data does not
 * define, and drops the saved outfits with it.)
 */
export function withoutMissingContent(save: SaveData,
    missing: readonly MissingSaveContent[]): SaveData {
    const ids = (kind: MissingSaveContent['kind']) => new Set(
        missing.filter(m => m.kind === kind).map(m => m.id));
    const outfits = ids('outfit');
    const hires = ids('hire');
    const hulls = ids('escort');
    const escortOutfits = ids('escortOutfit');
    const kept = { ...save };
    if (outfits.size > 0) {
        kept.outfits = save.outfits.filter(([id]) => !outfits.has(id));
    }
    if (hires.size > 0 && save.pendingHires) {
        const left = save.pendingHires.filter(({ ship }) => !hires.has(ship));
        if (left.length > 0) {
            kept.pendingHires = left;
        } else {
            delete kept.pendingHires;
        }
    }
    if (hulls.size > 0 || escortOutfits.size > 0) {
        kept.escorts = withoutEscortHulls(save.escorts, hulls)
            .map(escort => withoutEscortOutfits(escort, escortOutfits));
    }
    return kept;
}

/** A successful entry: the active pilot's save validated. */
export function releaseActivePilotQuarantine(storage?: PrefsStorage): void {
    const pilot = getActivePilot(storage);
    if (pilot?.quarantine) {
        releasePilotQuarantine(pilot.id, storage);
    }
}

/** The Open Pilot dialog's note for a quarantined pilot, if it is one. */
export function pilotQuarantineNote(pilot: PilotRecord): string | undefined {
    return pilot.quarantine ? '· needs a plug-in that is not installed'
        : undefined;
}
