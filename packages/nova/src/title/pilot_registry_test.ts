import 'jasmine';
import { discoveryKeyFor } from '../nova_plugin/player/index.js';
import {
    encodeSave, getActiveSaveKey, quarantineKeyFor, resetSave, SAVE_KEY, SaveData,
    setActiveSaveKey, saveDefaults,
} from '../nova_plugin/pilot/index.js';
import {
    CONTROLS_OVERRIDE_KEY, PILOT_PROFILE_KEY, PilotProfile, PrefsStorage,
} from './client_prefs.js';
import {
    checkpointState, historyKeyFor, historyQuarantineKeyFor, loadHistory,
    MAX_CHECKPOINTS, newestCheckpointAt, recordCheckpoint, rewindPilotSave,
} from './pilot_history.js';
import { onEnhancementsChanged } from '../enhancements.js';
import {
    applyActivePilot, createPilot, deletePilot, exportCheckpointFile,
    exportFileName, exportPilot, forkDefaultName, forkPilot, getActivePilot,
    importPilot, listPilots, loadPilotControls, loadRegistry,
    NO_PILOT_SAVE_KEY, noPilotLoaded, openPilot, unloadActivePilot,
    PILOT_REGISTRY_KEY, PILOT_REGISTRY_QUARANTINE_KEY, PILOT_SAVE_KEY_PREFIX,
    pilotRecency, pilotToFly, savePilotControls, selectPilot, sortByRecency,
    touchPilotBySaveKey, uniquePilotName, updatePilot,
} from './pilot_registry.js';

/** An in-memory PrefsStorage for testing without a browser. */
class MemoryStorage implements PrefsStorage {
    private map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
    raw(key: string) { return this.map.get(key); }
    has(key: string) { return this.map.has(key); }
    keys() { return [...this.map.keys()]; }
}

const SAMPLE_SAVE: SaveData = {
    ...saveDefaults(),
    ship: 'nova:128',
    outfits: [['nova:200', 2]],
    system: 'nova:130',
    credits: 12345,
};

/** A second, distinguishable save payload. */
const OTHER_SAVE: SaveData = {
    ...saveDefaults(),
    ship: 'nova:129',
    outfits: [],
    system: 'nova:131',
    credits: 999,
};

/** A save that has moved on past a pilot's newest checkpoint. */
const LATEST_SAVE: SaveData = {
    ...saveDefaults(),
    ship: 'nova:130',
    outfits: [],
    system: 'nova:132',
    credits: 424242,
};

function profile(name: string): PilotProfile {
    return { name, nickname: 'Ace', gender: 'male', strict: false };
}

describe('pilot registry', () => {
    // The active save key is module-level state in save_game; keep each
    // spec independent of the order jasmine happens to run them in.
    afterEach(() => setActiveSaveKey(SAVE_KEY));

    describe('creation and selection', () => {
        it('starts empty when there is nothing to migrate', () => {
            const store = new MemoryStorage();
            expect(listPilots(store)).toEqual([]);
            expect(getActivePilot(store)).toBeUndefined();
        });

        it('creates a pilot, makes it active, and gives it its own key', () => {
            const store = new MemoryStorage();
            const pilot = createPilot(profile('Shane Merrol'), store);
            expect(pilot.name).toBe('Shane Merrol');
            expect(pilot.saveKey).toBe(`${PILOT_SAVE_KEY_PREFIX}${pilot.id}`);
            expect(getActivePilot(store)?.id).toBe(pilot.id);
            expect(getActiveSaveKey()).toBe(pilot.saveKey);
        });

        it('never mints a save key whose slot already holds a save', () => {
            // A quarantined (or never-written) registry leaves saves behind
            // that no record points at. Minting that id again would hand
            // the new pilot a stranger's game — and the new-pilot path
            // clears the slot it is given.
            jasmine.clock().install();
            try {
                const now = 1_700_000_000_000;
                jasmine.clock().mockDate(new Date(now));
                const store = new MemoryStorage();
                const orphanKey =
                    `${PILOT_SAVE_KEY_PREFIX}${now.toString(36)}`;
                store.setItem(orphanKey, encodeSave(SAMPLE_SAVE));

                const pilot = createPilot(profile('New Guy'), store);

                expect(pilot.saveKey).not.toBe(orphanKey);
                expect(store.raw(orphanKey)).toBe(encodeSave(SAMPLE_SAVE));
            } finally {
                jasmine.clock().uninstall();
            }
        });

        it('does not import a pilot onto an occupied save slot', () => {
            jasmine.clock().install();
            try {
                const now = 1_700_000_000_001;
                jasmine.clock().mockDate(new Date(now));
                const store = new MemoryStorage();
                const orphanKey =
                    `${PILOT_SAVE_KEY_PREFIX}${now.toString(36)}`;
                store.setItem(orphanKey, encodeSave(SAMPLE_SAVE));

                const source = new MemoryStorage();
                const other = createPilot(profile('Imported'), source);
                source.setItem(other.saveKey, encodeSave(OTHER_SAVE));
                const text = exportPilot(other.id, source)!;
                const result = importPilot(text, store);

                expect(result.ok).toBe(true);
                expect(store.raw(orphanKey)).toBe(encodeSave(SAMPLE_SAVE));
            } finally {
                jasmine.clock().uninstall();
            }
        });

        it('keeps each pilot on a separate save key', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            const b = createPilot(profile('Beta'), store);
            expect(a.saveKey).not.toBe(b.saveKey);
            expect(listPilots(store).length).toBe(2);
        });

        it('switches the active save key when a pilot is selected', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            const b = createPilot(profile('Beta'), store);
            expect(getActiveSaveKey()).toBe(b.saveKey);
            selectPilot(a.id, store);
            expect(getActiveSaveKey()).toBe(a.saveKey);
            expect(getActivePilot(store)?.name).toBe('Alpha');
        });

        it('returns undefined when selecting an unknown pilot', () => {
            const store = new MemoryStorage();
            expect(selectPilot('nope', store)).toBeUndefined();
        });

        describe('openPilot (Open Pilot\'s choice)', () => {
            /** Pilot `name` departed with SAMPLE_SAVE, then flew on to
             * LATEST_SAVE; another pilot is active. */
            function flownPilot(store: MemoryStorage, name: string) {
                const pilot = createPilot(profile(name), store);
                store.setItem(pilot.saveKey, encodeSave(SAMPLE_SAVE));
                recordCheckpoint(pilot.saveKey,
                    JSON.parse(encodeSave(SAMPLE_SAVE)),
                    { label: 'Departed Earth', kind: 'depart' }, store);
                store.setItem(pilot.saveKey, encodeSave(LATEST_SAVE));
                createPilot(profile('Someone Else'), store);
                return pilot;
            }

            it('makes the pilot active and mirrors its profile, starting '
                + 'nothing', async () => {
                    const store = new MemoryStorage();
                    const a = flownPilot(store, 'Alpha');
                    const opened = await openPilot(a.id,
                        { atLastDeparture: false }, store);
                    expect(opened?.pilot.id).toBe(a.id);
                    expect(opened?.departure).toBeUndefined();
                    expect(getActivePilot(store)?.id).toBe(a.id);
                    expect(getActiveSaveKey()).toBe(a.saveKey);
                    expect(JSON.parse(store.raw(PILOT_PROFILE_KEY)!).name)
                        .toBe('Alpha');
                    // Off: the save is opened exactly as it stands.
                    expect(store.raw(a.saveKey)).toBe(encodeSave(LATEST_SAVE));
                    expect(loadHistory(a.saveKey, store)!.checkpoints.length)
                        .toBe(1);
                });

            it('with the setting on, puts a pilot that flew on back at its '
                + 'last departure', async () => {
                    const store = new MemoryStorage();
                    const a = flownPilot(store, 'Alpha');
                    const opened = await openPilot(a.id,
                        { atLastDeparture: true }, store, 7);
                    expect(opened?.departure).toEqual({
                        rewind: true, index: 0, label: 'Departed Earth',
                        rewound: true,
                    });
                    expect(store.raw(a.saveKey))
                        .toBe(JSON.stringify(JSON.parse(encodeSave(SAMPLE_SAVE))));
                    expect(loadHistory(a.saveKey, store)!.checkpoints
                        .map(c => c.label)).toEqual(['Departed Earth',
                        'Before rewind', 'Rewound to: Departed Earth']);
                    // Opening it again changes nothing.
                    const again = await openPilot(a.id,
                        { atLastDeparture: true }, store, 8);
                    expect(again?.departure?.rewound).toBeFalse();
                    expect(loadHistory(a.saveKey, store)!.checkpoints.length)
                        .toBe(3);
                });

            it('changes nothing for an unknown pilot', async () => {
                const store = new MemoryStorage();
                const a = flownPilot(store, 'Alpha');
                const active = getActivePilot(store)?.id;
                expect(await openPilot('nope', { atLastDeparture: true }, store))
                    .toBeUndefined();
                expect(getActivePilot(store)?.id).toBe(active);
                expect(store.raw(a.saveKey)).toBe(encodeSave(LATEST_SAVE));
            });
        });

        // A death with "Respawn after death" off leaves the title with no
        // pilot loaded (reference "The player's death (death)").
        describe('no pilot loaded (unloadActivePilot)', () => {
            it('unloads the pilot, keeping it and its save', () => {
                const store = new MemoryStorage();
                const a = createPilot(profile('Alpha'), store);
                store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));
                expect(noPilotLoaded(store)).toBeFalse();
                unloadActivePilot(store);
                expect(noPilotLoaded(store)).toBeTrue();
                expect(getActivePilot(store)).toBeUndefined();
                expect(listPilots(store).map(p => p.id)).toEqual([a.id]);
                expect(store.raw(a.saveKey)).toBe(encodeSave(SAMPLE_SAVE));
                // Nothing reads or writes a pilot's save meanwhile, the
                // migrated legacy slot's included.
                expect(getActiveSaveKey()).toBe(NO_PILOT_SAVE_KEY);
                setActiveSaveKey(SAVE_KEY);
                applyActivePilot(store);
                expect(getActiveSaveKey()).toBe(NO_PILOT_SAVE_KEY);
            });

            it('is over once Open Pilot loads one (that one or another)',
                async () => {
                    const store = new MemoryStorage();
                    const a = createPilot(profile('Alpha'), store);
                    unloadActivePilot(store);
                    await openPilot(a.id, { atLastDeparture: false }, store);
                    expect(noPilotLoaded(store)).toBeFalse();
                    expect(getActiveSaveKey()).toBe(a.saveKey);
                });

            it('is over once New Pilot makes one', () => {
                const store = new MemoryStorage();
                createPilot(profile('Alpha'), store);
                unloadActivePilot(store);
                const b = createPilot(profile('Beta'), store);
                expect(noPilotLoaded(store)).toBeFalse();
                expect(getActivePilot(store)?.id).toBe(b.id);
            });

            it('is not a fresh install (no pilots: the legacy slot)', () => {
                const store = new MemoryStorage();
                unloadActivePilot(store);
                expect(noPilotLoaded(store)).toBeFalse();
                applyActivePilot(store);
                expect(getActiveSaveKey()).toBe(SAVE_KEY);
                // Looking makes no pilot, so Enter Ship has none to fly.
                expect(getActivePilot(store)).toBeUndefined();
                expect(listPilots(store)).toEqual([]);
            });
        });

        // Enter Ship needs a pilot, so a game flown without one (a deep
        // link, or Enter Ship before that rule) becomes a pilot's.
        describe('a game flown with no pilot', () => {
            it('is adopted in place once every pilot was deleted', () => {
                const store = new MemoryStorage();
                const a = createPilot(profile('Alpha'), store);
                store.setItem(a.saveKey, encodeSave(OTHER_SAVE));
                deletePilot(a.id, store);
                expect(getActivePilot(store)).toBeUndefined();
                expect(getActiveSaveKey()).toBe(SAVE_KEY);
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                const adopted = getActivePilot(store);
                expect(adopted?.saveKey).toBe(SAVE_KEY);
                expect(store.raw(SAVE_KEY)).toBe(encodeSave(SAMPLE_SAVE));
                // Once: it is in the registry now.
                expect(listPilots(store).map(p => p.id)).toEqual([adopted!.id]);
            });

            it('is gone for good once that pilot is deleted', () => {
                const store = new MemoryStorage();
                store.setItem(PILOT_REGISTRY_KEY, JSON.stringify(
                    { version: 1, activeId: null, pilots: [] }));
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                // The game session re-reads the registry whenever it is
                // written (turret aim); that must not adopt the save of
                // the pilot being deleted.
                const stop = onEnhancementsChanged(
                    () => { loadRegistry(store); });
                try {
                    deletePilot(getActivePilot(store)!.id, store);
                } finally {
                    stop();
                }
                expect(store.has(SAVE_KEY)).toBeFalse();
                expect(listPilots(store)).toEqual([]);
            });

            it('joins the pilots made since, without taking their place', () => {
                const store = new MemoryStorage();
                const a = createPilot(profile('Pilot'), store);
                store.setItem(PILOT_PROFILE_KEY, JSON.stringify(profile('Pilot')));
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                expect(getActivePilot(store)?.id).toBe(a.id);
                const [, adopted, ...rest] = listPilots(store);
                expect(rest).toEqual([]);
                expect(adopted.saveKey).toBe(SAVE_KEY);
                expect(adopted.name).toBe('Pilot (2)');
                expect(adopted.profile).toBeUndefined();
                // With none loaded it does not load itself either.
                unloadActivePilot(store);
                expect(getActivePilot(store)).toBeUndefined();
                expect(noPilotLoaded(store)).toBeTrue();
            });
        });

        describe('pilotToFly (Enter Ship)', () => {
            it('is the active pilot, or none', () => {
                const store = new MemoryStorage();
                expect(pilotToFly(store)).toBeUndefined();
                const a = createPilot(profile('Alpha'), store);
                expect(pilotToFly(store)?.id).toBe(a.id);
                unloadActivePilot(store);
                expect(pilotToFly(store)).toBeUndefined();
            });

            it('flies that pilot\'s save when another tab loaded it', () => {
                const store = new MemoryStorage();
                const a = createPilot(profile('Alpha'), store);
                for (const key of [SAVE_KEY, NO_PILOT_SAVE_KEY]) {
                    setActiveSaveKey(key);
                    expect(pilotToFly(store)?.id).toBe(a.id);
                    expect(getActiveSaveKey()).toBe(a.saveKey);
                }
            });
        });

        describe('a registry the storage refuses (full)', () => {
            class FullStorage extends MemoryStorage {
                full = true;
                override setItem(key: string, value: string) {
                    if (this.full && key === PILOT_REGISTRY_KEY) {
                        throw new Error('full');
                    }
                    super.setItem(key, value);
                }
            }
            const names = (store: PrefsStorage) =>
                listPilots(store).map(p => p.name);
            /** What another tab, which shares the storage alone, does. */
            const otherTab = (store: FullStorage,
                act: (store: PrefsStorage) => void) => {
                act({
                    getItem: key => store.getItem(key),
                    setItem: (key, value) => store.setItem(key, value),
                    removeItem: key => store.removeItem(key),
                });
            };
            beforeEach(() => { spyOn(console, 'warn'); });

            it('is kept for the page, and stored once there is room', () => {
                const store = new FullStorage();
                const a = createPilot(profile('Alpha'), store);
                expect(store.has(PILOT_REGISTRY_KEY)).toBeFalse();
                expect(pilotToFly(store)?.id).toBe(a.id);
                // A save in the fallback slot is adopted once, not for ever.
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                expect(listPilots(store).length).toBe(2);
                expect(listPilots(store).length).toBe(2);
                // Room again: the next autosave's stamp stores them all.
                store.full = false;
                touchPilotBySaveKey(a.saveKey, store);
                const stored = JSON.parse(store.raw(PILOT_REGISTRY_KEY)!);
                expect(stored.pilots.length).toBe(2);
                expect(stored.activeId).toBe(a.id);
            });

            it('joins what another tab stored meanwhile', () => {
                const store = new FullStorage();
                store.full = false;
                const a = createPilot(profile('Alpha'), store);
                const b = createPilot(profile('Beta'), store);
                store.full = true;
                const c = createPilot(profile('Here'), store);
                // Its save is stored (IndexedDB has room), which also keeps
                // the other tab from minting the same id this millisecond.
                store.setItem(c.saveKey, encodeSave(SAMPLE_SAVE));
                expect(names(store)).toEqual(['Alpha', 'Beta', 'Here']);
                store.full = false;
                otherTab(store, tab => {
                    deletePilot(a.id, tab);
                    createPilot(profile('There'), tab);
                });
                // This tab's next autosave: the other tab's new pilot is
                // kept, its deleted one stays deleted, and this tab's is in.
                touchPilotBySaveKey(c.saveKey, store);
                expect(names(store)).toEqual(['Beta', 'There', 'Here']);
                expect(getActivePilot(store)?.id).toBe(c.id);
                otherTab(store, tab =>
                    expect(names(tab)).toEqual(['Beta', 'There', 'Here']));
                expect(b.id).toBe(listPilots(store)[0].id);
            });

            it('lists a save both tabs adopted once', () => {
                const store = new FullStorage();
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                // Two adoptions, so two ids.
                const now = spyOn(Date, 'now').and.returnValue(1000);
                expect(getActivePilot(store)?.saveKey).toBe(SAVE_KEY);
                store.full = false;
                now.and.returnValue(2000);
                let theirs: string | undefined;
                otherTab(store, tab => { theirs = getActivePilot(tab)?.id; });
                expect(listPilots(store).map(p => p.id)).toEqual([theirs!]);
                expect(getActivePilot(store)?.id).toBe(theirs);
            });

            it('keeps a deletion made here when another tab stored since', () => {
                const store = new FullStorage();
                store.full = false;
                const a = createPilot(profile('Alpha'), store);
                createPilot(profile('Beta'), store);
                store.full = true;
                deletePilot(a.id, store);
                store.full = false;
                otherTab(store, tab => createPilot(profile('There'), tab));
                expect(names(store)).toEqual(['Beta', 'There']);
            });
        });

        it('deletes a pilot and its save data', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            const b = createPilot(profile('Beta'), store);
            store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));
            recordCheckpoint(a.saveKey, JSON.parse(encodeSave(SAMPLE_SAVE)),
                { label: 'x' }, store);
            // The pilot's other per-save keys: the discovery record and a
            // quarantined unreadable save. Both used to be orphaned
            // (review finding #77).
            store.setItem(discoveryKeyFor(a.saveKey),
                JSON.stringify([['nova:130', 2]]));
            store.setItem(quarantineKeyFor(a.saveKey), 'not a save');
            // Another pilot's keys are not touched.
            store.setItem(discoveryKeyFor(b.saveKey),
                JSON.stringify([['nova:131', 1]]));
            deletePilot(a.id, store);
            expect(listPilots(store).map(p => p.name)).toEqual(['Beta']);
            expect(store.has(a.saveKey)).toBeFalse();
            expect(store.has(historyKeyFor(a.saveKey))).toBeFalse();
            expect(store.has(discoveryKeyFor(a.saveKey))).toBeFalse();
            expect(store.has(quarantineKeyFor(a.saveKey))).toBeFalse();
            expect(store.has(discoveryKeyFor(b.saveKey))).toBeTrue();
            // Deleting the active pilot falls back to a remaining one.
            expect(getActivePilot(store)?.id).toBe(b.id);
        });

        it('deletes a pilot\'s quarantined history too', () => {
            // The next checkpoint parks an unreadable history at
            // <saveKey>:history:quarantine; a deleted pilot's bytes must
            // not survive there (PR #239 review finding F2).
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            store.setItem(historyKeyFor(a.saveKey), '{not json');
            spyOn(console, 'warn');
            recordCheckpoint(a.saveKey, { version: 1 }, { label: 'x' }, store);
            expect(store.has(historyQuarantineKeyFor(a.saveKey))).toBeTrue();
            deletePilot(a.id, store);
            expect(store.has(historyQuarantineKeyFor(a.saveKey))).toBeFalse();
            expect(store.keys().filter(k => k.startsWith(a.saveKey))).toEqual([]);
        });

        it('disambiguates duplicate names', () => {
            expect(uniquePilotName('Ace', [])).toBe('Ace');
            const store = new MemoryStorage();
            createPilot(profile('Ace'), store);
            const second = createPilot(profile('Ace'), store);
            expect(second.name).toBe('Ace (2)');
        });
    });

    describe('legacy migration', () => {
        it('adopts an existing single save as the first pilot', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            store.setItem(PILOT_PROFILE_KEY,
                JSON.stringify(profile('Old Timer')));
            const pilots = listPilots(store);
            expect(pilots.length).toBe(1);
            expect(pilots[0].name).toBe('Old Timer');
            // The whole point: the legacy save is adopted IN PLACE.
            expect(pilots[0].saveKey).toBe(SAVE_KEY);
            expect(store.raw(SAVE_KEY)).toBe(encodeSave(SAMPLE_SAVE));
        });

        it('carries the legacy control overrides onto that pilot', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            store.setItem(CONTROLS_OVERRIDE_KEY,
                JSON.stringify({ accelerate: 'KeyW' }));
            const pilots = listPilots(store);
            expect(pilots[0].controls).toEqual({ accelerate: 'KeyW' });
        });

        it('migrates a profile even with no save yet', () => {
            const store = new MemoryStorage();
            store.setItem(PILOT_PROFILE_KEY, JSON.stringify(profile('Rookie')));
            expect(listPilots(store).map(p => p.name)).toEqual(['Rookie']);
        });

        it('migrates only once', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            listPilots(store);
            const second = createPilot(profile('New One'), store);
            expect(listPilots(store).length).toBe(2);
            expect(second.saveKey).not.toBe(SAVE_KEY);
        });

        it('names the migrated pilot when no profile exists', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            expect(listPilots(store)[0].name).toBe('Pilot');
        });

        it('leaves the adopted legacy save alone on the new-pilot path',
            () => {
                // The browser's "New Pilot" button runs createPilot and
                // then clears the fresh pilot's slot. That clear must never
                // reach the legacy save the migration just adopted in
                // place, so pin what makes it safe: the new pilot is a
                // SEPARATE record on its own key, and it — not the legacy
                // pilot — is what the save layer is pointed at.
                const store = new MemoryStorage();
                store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
                store.setItem(PILOT_PROFILE_KEY,
                    JSON.stringify(profile('Old Timer')));

                const created = createPilot(profile('New Guy'), store);

                expect(created.saveKey).not.toBe(SAVE_KEY);
                expect(getActiveSaveKey()).toBe(created.saveKey);
                expect(listPilots(store).map(p => p.saveKey))
                    .toEqual([SAVE_KEY, created.saveKey]);
                // Clearing the active (new) pilot's save is a no-op here,
                // and Old Timer's game is still on disk.
                resetSave(store);
                expect(store.raw(SAVE_KEY)).toBe(encodeSave(SAMPLE_SAVE));
            });

        it('applyActivePilot points the save layer at the legacy key', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            const active = applyActivePilot(store);
            expect(active?.saveKey).toBe(SAVE_KEY);
            expect(getActiveSaveKey()).toBe(SAVE_KEY);
        });
    });

    describe('unreadable registry', () => {
        it('quarantines rather than dropping it, then re-migrates', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            store.setItem(PILOT_REGISTRY_KEY, '{not json');
            const pilots = listPilots(store);
            expect(store.raw(PILOT_REGISTRY_QUARANTINE_KEY)).toBe('{not json');
            // The legacy save is still reachable afterwards.
            expect(pilots.length).toBe(1);
            expect(pilots[0].saveKey).toBe(SAVE_KEY);
        });

        it('quarantines a registry from a future version', () => {
            const store = new MemoryStorage();
            const future = JSON.stringify(
                { version: 99, activeId: null, pilots: [] });
            store.setItem(PILOT_REGISTRY_KEY, future);
            loadRegistry(store);
            expect(store.raw(PILOT_REGISTRY_QUARANTINE_KEY)).toBe(future);
        });
    });

    describe('per-pilot controls', () => {
        it('a fresh pilot has no overrides (controls.json defaults)', () => {
            const store = new MemoryStorage();
            createPilot(profile('Fresh'), store);
            expect(loadPilotControls(store)).toEqual({});
        });

        it('persists overrides onto the active pilot only', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            savePilotControls({ accelerate: 'KeyW' }, store);
            const b = createPilot(profile('Beta'), store);
            expect(loadPilotControls(store)).toEqual({});
            selectPilot(a.id, store);
            expect(loadPilotControls(store)).toEqual({ accelerate: 'KeyW' });
            selectPilot(b.id, store);
            expect(loadPilotControls(store)).toEqual({});
        });

        it('switching pilots switches bindings', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            savePilotControls({ turnLeft: 'KeyA' }, store);
            const b = createPilot(profile('Beta'), store);
            savePilotControls({ turnLeft: 'KeyZ' }, store);
            selectPilot(a.id, store);
            expect(loadPilotControls(store).turnLeft).toBe('KeyA');
            selectPilot(b.id, store);
            expect(loadPilotControls(store).turnLeft).toBe('KeyZ');
        });

        it('falls back to the legacy slot when no pilot exists', () => {
            const store = new MemoryStorage();
            savePilotControls({ land: 'KeyL' }, store);
            expect(store.raw(CONTROLS_OVERRIDE_KEY))
                .toBe(JSON.stringify({ land: 'KeyL' }));
            expect(loadPilotControls(store)).toEqual({ land: 'KeyL' });
        });
    });

    describe('export / import', () => {
        it('imports a pilot whose save carries a Map-coded field (a mission '
            + 'with special ships) — the shipped regression', () => {
            // ActiveMission.shipObjective.live is a `map(...)` codec: the
            // io-ts DECODED file.save held a live Map, and JSON.stringify of
            // a Map is "{}", so re-validating the decoded object rejected
            // every pilot who had ever taken a special-ship mission.
            const store = new MemoryStorage();
            const a = createPilot(profile('Hunter'), store);
            const withMission: SaveData = {
                ...SAMPLE_SAVE,
                missions: [['nova:257', {
                    id: 'nova:257', acceptedDay: 1, acceptedAt: 'nova:134',
                    travelPlanet: null, returnPlanet: 'nova:128',
                    cargoType: -1, cargoQty: 0, cargoLoaded: false,
                    travelDone: false, deadlineDay: null,
                    shipObjective: {
                        goal: 0, systemId: 'nova:532', shipStart: 1,
                        behavior: 0, dudeId: 'nova:251', total: 1,
                        satisfied: 0, complete: false, failed: false,
                        shipDonePending: false, live: new Map(),
                    },
                }]],
            };
            store.setItem(a.saveKey, encodeSave(withMission));
            const text = exportPilot(a.id, store)!;

            const fresh = new MemoryStorage();
            const result = importPilot(text, fresh);
            expect(result.ok).withContext(JSON.stringify(result)).toBeTrue();
            if (!result.ok) { return; }
            expect(fresh.raw(result.pilot.saveKey))
                .toBe(JSON.stringify(JSON.parse(encodeSave(withMission))));
        });

        it('round-trips a pilot with its save intact', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Traveller'), store);
            savePilotControls({ accelerate: 'KeyW' }, store);
            store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));

            const text = exportPilot(a.id, store)!;
            expect(text).toBeDefined();

            const fresh = new MemoryStorage();
            const result = importPilot(text, fresh);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            expect(result.pilot.name).toBe('Traveller');
            expect(result.pilot.controls).toEqual({ accelerate: 'KeyW' });
            expect(result.pilot.profile?.nickname).toBe('Ace');
            // The save payload rides along verbatim.
            expect(fresh.raw(result.pilot.saveKey))
                .toBe(JSON.stringify(JSON.parse(encodeSave(SAMPLE_SAVE))));
        });

        it('carries the checkpoint history through export and import', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Historian'), store);
            store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));
            recordCheckpoint(a.saveKey, JSON.parse(encodeSave(SAMPLE_SAVE)),
                { label: 'Departed Earth', kind: 'depart' }, store);
            store.setItem(a.saveKey, encodeSave(OTHER_SAVE));
            recordCheckpoint(a.saveKey, JSON.parse(encodeSave(OTHER_SAVE)),
                { label: 'Bought Blaster ×1', kind: 'purchase' }, store);

            const text = exportPilot(a.id, store)!;
            expect(JSON.parse(text).history.checkpoints.length).toBe(2);

            const fresh = new MemoryStorage();
            const result = importPilot(text, fresh);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            const history = loadHistory(result.pilot.saveKey, fresh)!;
            expect(history.checkpoints.map(c => c.label))
                .toEqual(['Departed Earth', 'Bought Blaster ×1']);
            expect(JSON.stringify(checkpointState(history, 0)))
                .toBe(JSON.stringify(JSON.parse(encodeSave(SAMPLE_SAVE))));
        });

        it('imports a pilot whose history is unreadable, without it', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Amnesiac'), store);
            store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));
            const file = JSON.parse(exportPilot(a.id, store)!);
            file.history = { version: 99, nonsense: true };
            const fresh = new MemoryStorage();
            const result = importPilot(JSON.stringify(file), fresh);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            expect(fresh.has(historyKeyFor(result.pilot.saveKey))).toBeFalse();
            expect(fresh.has(result.pilot.saveKey)).toBeTrue();
        });

        it('exports one checkpoint as its own pilot file, history truncated '
            + 'at that point', () => {
                const store = new MemoryStorage();
                const a = createPilot(profile('Forker'), store);
                for (const [save, label] of [[SAMPLE_SAVE, 'one'],
                [OTHER_SAVE, 'two'], [SAMPLE_SAVE, 'three']] as const) {
                    store.setItem(a.saveKey, encodeSave(save));
                    recordCheckpoint(a.saveKey, JSON.parse(encodeSave(save)),
                        { label }, store);
                }
                const copy = exportCheckpointFile(a.id, 1, store)!;
                expect(copy.name).toBe('Forker (two)');
                const parsed = JSON.parse(copy.text);
                expect(parsed.name).toBe('Forker (two)');
                expect(parsed.save.data.credits).toBe(OTHER_SAVE.credits);
                // Anchored where it was copied ("two" is not a departure,
                // issue #450).
                expect(parsed.history.checkpoints.map((c: { label: string }) =>
                    c.label)).toEqual(['one', 'two', 'Copied at: two']);
                // And it imports as a separate pilot.
                const result = importPilot(copy.text, store);
                expect(result.ok).toBeTrue();
                if (!result.ok) { return; }
                expect(result.pilot.name).toBe('Forker (two)');
                expect(loadHistory(result.pilot.saveKey, store)!.checkpoints
                    .length).toBe(3);
                expect(exportCheckpointFile(a.id, 7, store)).toBeUndefined();
            });

        it('exports a pilot that has never played (no save)', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Greenhorn'), store);
            const text = exportPilot(a.id, store)!;
            const fresh = new MemoryStorage();
            const result = importPilot(text, fresh);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            expect(fresh.has(result.pilot.saveKey)).toBeFalse();
        });

        it('returns undefined exporting an unknown pilot', () => {
            expect(exportPilot('nope', new MemoryStorage())).toBeUndefined();
        });

        it('refuses a file that is not JSON', () => {
            const store = new MemoryStorage();
            const result = importPilot('<<not json>>', store);
            expect(result.ok).toBeFalse();
            expect(listPilots(store)).toEqual([]);
        });

        it('refuses a JSON file that is not a pilot file', () => {
            const store = new MemoryStorage();
            const result = importPilot('{"hello":"world"}', store);
            expect(result.ok).toBeFalse();
            expect(listPilots(store)).toEqual([]);
        });

        it('REFUSES an undecodable save and writes nothing', () => {
            const store = new MemoryStorage();
            // A well-formed pilot file whose save envelope names a version
            // this build cannot read.
            const bad = JSON.stringify({
                format: 'novajs-pilot', version: 1, name: 'Corrupt',
                save: { version: 9999, data: SAMPLE_SAVE },
            });
            const result = importPilot(bad, store);
            expect(result.ok).toBeFalse();
            if (result.ok) { return; }
            expect(result.reason).toContain('could not be read');
            // Nothing was written: not the registry, not a save key.
            expect(listPilots(store)).toEqual([]);
            expect(store.keys().some(k => k.startsWith(PILOT_SAVE_KEY_PREFIX)))
                .toBeFalse();
        });

        it('refuses a save whose payload does not match the codec', () => {
            const store = new MemoryStorage();
            const bad = JSON.stringify({
                format: 'novajs-pilot', version: 1, name: 'Broken',
                save: { version: 2, data: { ship: 42 } },
            });
            expect(importPilot(bad, store).ok).toBeFalse();
            expect(listPilots(store)).toEqual([]);
        });

        it('refuses a pilot file from a future format version', () => {
            const store = new MemoryStorage();
            const future = JSON.stringify({
                format: 'novajs-pilot', version: 99, name: 'Future',
            });
            expect(importPilot(future, store).ok).toBeFalse();
        });

        it('disambiguates a colliding name instead of overwriting', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Twin'), store);
            store.setItem(a.saveKey, encodeSave(SAMPLE_SAVE));
            const text = exportPilot(a.id, store)!;

            const result = importPilot(text, store);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            expect(result.renamed).toBeTrue();
            expect(result.pilot.name).toBe('Twin (2)');
            // The original is untouched and both now exist.
            expect(listPilots(store).map(p => p.name))
                .toEqual(['Twin', 'Twin (2)']);
            expect(store.raw(a.saveKey)).toBe(encodeSave(SAMPLE_SAVE));
        });

        it('does not make an imported pilot active', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Alpha'), store);
            const text = exportPilot(a.id, store)!;
            importPilot(text, store);
            expect(getActivePilot(store)?.id).toBe(a.id);
        });
    });

    describe('forking', () => {
        /** A pilot with three checkpoints (one, two, three), then a save
         * that has moved on past the newest. */
        function pilotWithHistory(store: MemoryStorage, name = 'Forker') {
            const a = createPilot(profile(name), store);
            savePilotControls({ accelerate: 'KeyW' }, store);
            updatePilot(a.id, { settings: { enhShopSearch: false } }, store);
            for (const [save, label] of [[SAMPLE_SAVE, 'one'],
            [OTHER_SAVE, 'two'], [SAMPLE_SAVE, 'three']] as const) {
                store.setItem(a.saveKey, encodeSave(save));
                recordCheckpoint(a.saveKey, JSON.parse(encodeSave(save)),
                    { label }, store);
            }
            store.setItem(a.saveKey, encodeSave(LATEST_SAVE));
            return listPilots(store).find(p => p.id === a.id)!;
        }

        /** A storage whose setItem throws the browser's quota error for
         * the keys `full` picks. */
        class FullStorage extends MemoryStorage {
            full: (key: string) => boolean = () => false;
            error = () => {
                const e = new Error('The quota has been exceeded.');
                e.name = 'QuotaExceededError';
                return e;
            };
            override setItem(key: string, value: string) {
                if (this.full(key)) {
                    throw this.error();
                }
                super.setItem(key, value);
            }
        }

        it('forks a middle checkpoint into a new pilot under a new name, '
            + 'leaving the original untouched', () => {
                const store = new MemoryStorage();
                const a = pilotWithHistory(store);
                const before = new Map(store.keys().map(k => [k, store.raw(k)]));
                const registryBefore = loadRegistry(store).pilots
                    .find(p => p.id === a.id);

                const result = forkPilot(a.id, 1, 'Second Chance', store);
                expect(result.ok).withContext(JSON.stringify(result)).toBeTrue();
                if (!result.ok) { return; }
                const fork = result.pilot;
                expect(fork.name).toBe('Second Chance');
                expect(result.renamed).toBeFalse();
                expect(fork.id).not.toBe(a.id);
                expect(fork.saveKey).toBe(`${PILOT_SAVE_KEY_PREFIX}${fork.id}`);
                // Its save is the checkpoint's state...
                expect(store.raw(fork.saveKey))
                    .toBe(JSON.stringify(JSON.parse(encodeSave(OTHER_SAVE))));
                // ...its history stops there, anchored at the fork point
                // ("two" is not a departure, issue #450)...
                const history = loadHistory(fork.saveKey, store)!;
                expect(history.checkpoints.map(c => c.label))
                    .toEqual(['one', 'two', 'Copied at: two']);
                // ...and it carries the original's profile, controls and
                // settings.
                expect(fork.profile).toEqual(a.profile);
                expect(fork.controls).toEqual({ accelerate: 'KeyW' });
                expect(fork.settings).toEqual({ enhShopSearch: false });
                // Not made active: the player picks it with Open.
                expect(getActivePilot(store)?.id).toBe(a.id);
                // Every one of the original's keys is byte-identical, and
                // its record is unchanged.
                for (const [key, value] of before) {
                    if (key === PILOT_REGISTRY_KEY) { continue; }
                    expect(store.raw(key)).withContext(key).toBe(value);
                }
                expect(loadRegistry(store).pilots.find(p => p.id === a.id))
                    .toEqual(registryBefore);
                expect(listPilots(store).map(p => p.name))
                    .toEqual(['Forker', 'Second Chance']);
            });

        it('gives the fork a past of its own to rewind within', async () => {
            const store = new MemoryStorage();
            const a = pilotWithHistory(store);
            const originalHistory = store.raw(historyKeyFor(a.saveKey));
            const result = forkPilot(a.id, 2, 'Branch', store);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            expect(await rewindPilotSave(result.pilot.saveKey, 0, store, 1))
                .toBeTrue();
            expect(store.raw(result.pilot.saveKey))
                .toBe(JSON.stringify(JSON.parse(encodeSave(SAMPLE_SAVE))));
            expect(loadHistory(result.pilot.saveKey, store)!.checkpoints
                .map(c => c.label))
                .toEqual(['one', 'Before rewind', 'Rewound to: one']);
            // The original's own history and save never moved.
            expect(store.raw(historyKeyFor(a.saveKey))).toBe(originalHistory);
            expect(store.raw(a.saveKey)).toBe(encodeSave(LATEST_SAVE));
        });

        it('forks the CURRENT state: the save as it stands and the whole '
            + 'history', () => {
                const store = new MemoryStorage();
                const a = pilotWithHistory(store);
                const result = forkPilot(a.id, 'current', 'Twin', store);
                expect(result.ok).toBeTrue();
                if (!result.ok) { return; }
                // Ahead of the newest checkpoint: the live save.
                expect(store.raw(result.pilot.saveKey))
                    .toBe(JSON.stringify(JSON.parse(encodeSave(LATEST_SAVE))));
                expect(loadHistory(result.pilot.saveKey, store)!.checkpoints
                    .map(c => c.label)).toEqual(['one', 'two', 'three']);
            });

        it('names an empty fork as New Pilot and import do, and '
            + 'disambiguates a taken name', () => {
                const store = new MemoryStorage();
                const a = pilotWithHistory(store);
                const unnamed = forkPilot(a.id, 0, '   ', store);
                expect(unnamed.ok).toBeTrue();
                if (!unnamed.ok) { return; }
                expect(unnamed.pilot.name).toBe('Unnamed Pilot');
                const taken = forkPilot(a.id, 0, 'Forker', store);
                expect(taken.ok).toBeTrue();
                if (!taken.ok) { return; }
                expect(taken.pilot.name).toBe('Forker (2)');
                expect(taken.renamed).toBeTrue();
                // The pilot already called that is not overwritten.
                expect(store.raw(a.saveKey)).toBe(encodeSave(LATEST_SAVE));
            });

        it('offers "<pilot> (<checkpoint label>)", or "(copy)" for the '
            + 'current state, unique in the registry', () => {
                const store = new MemoryStorage();
                const a = pilotWithHistory(store);
                expect(forkDefaultName(a.id, 1, store)).toBe('Forker (two)');
                expect(forkDefaultName(a.id, 'current', store))
                    .toBe('Forker (copy)');
                // The same name as exportCheckpointFile gives the copy.
                expect(exportCheckpointFile(a.id, 1, store)!.name)
                    .toBe('Forker (two)');
                expect(forkPilot(a.id, 1, 'Forker (two)', store).ok).toBeTrue();
                expect(forkDefaultName(a.id, 1, store))
                    .toBe('Forker (two) (2)');
                expect(forkDefaultName(a.id, 9, store)).toBeUndefined();
                expect(forkDefaultName('nope', 'current', store))
                    .toBeUndefined();
            });

        it('refuses an unknown pilot or checkpoint and writes nothing', () => {
            const store = new MemoryStorage();
            const a = pilotWithHistory(store);
            const keys = store.keys().sort();
            const registry = store.raw(PILOT_REGISTRY_KEY);
            expect(forkPilot(a.id, 3, 'X', store).ok).toBeFalse();
            expect(forkPilot(a.id, -1, 'X', store).ok).toBeFalse();
            expect(forkPilot('nope', 'current', 'X', store).ok).toBeFalse();
            expect(store.keys().sort()).toEqual(keys);
            expect(store.raw(PILOT_REGISTRY_KEY)).toBe(registry);
        });

        it('refuses to copy a current save that is not JSON (it would '
            + 'make a pilot that never played)', () => {
                const store = new MemoryStorage();
                const a = pilotWithHistory(store);
                store.setItem(a.saveKey, '{{ torn');
                const result = forkPilot(a.id, 'current', 'X', store);
                expect(result.ok).toBeFalse();
                expect(listPilots(store).length).toBe(1);
            });

        for (const [what, failing] of [
            ['the save', (key: string) => key.startsWith(PILOT_SAVE_KEY_PREFIX)
                && !key.endsWith(':history')],
            ['the history', (key: string) => key.endsWith(':history')],
            ['the registry', (key: string) => key === PILOT_REGISTRY_KEY],
        ] as const) {
            it(`fails cleanly when the storage is full writing ${what}: `
                + 'no half-written pilot', () => {
                    const store = new FullStorage();
                    const a = pilotWithHistory(store);
                    const before = new Map(
                        store.keys().map(k => [k, store.raw(k)]));
                    // Only the NEW pilot's writes fail (and the
                    // registry). Exact keys: a pilot minted in the same
                    // millisecond is "<id>-1", whose keys START with the
                    // original's save key.
                    const original = new Set([a.saveKey,
                        historyKeyFor(a.saveKey)]);
                    store.full = key => failing(key) && !original.has(key);
                    const result = forkPilot(a.id, 1, 'Doomed', store);
                    expect(result.ok).toBeFalse();
                    if (result.ok) { return; }
                    expect(result.reason)
                        .toContain('not enough browser storage');
                    // Storage is exactly as it was: no save, no history,
                    // no record for the fork.
                    expect(new Map(store.keys().map(k => [k, store.raw(k)])))
                        .toEqual(before);
                    expect(listPilots(store).map(p => p.name))
                        .toEqual(['Forker']);
                });
        }

        it('says so plainly for a storage failure that is not the quota',
            () => {
                const store = new FullStorage();
                const a = pilotWithHistory(store);
                store.full = key => key === PILOT_REGISTRY_KEY;
                store.error = () => new Error('disk on fire');
                const result = forkPilot(a.id, 0, 'Doomed', store);
                expect(result.ok).toBeFalse();
                if (result.ok) { return; }
                expect(result.reason).toBe('Could not write the copy.');
                expect(listPilots(store).length).toBe(1);
            });

        it('forks the middle of a very long history', () => {
            const store = new MemoryStorage();
            const a = createPilot(profile('Veteran'), store);
            for (let i = 0; i < MAX_CHECKPOINTS; i++) {
                const save = encodeSave({ ...SAMPLE_SAVE, credits: i });
                store.setItem(a.saveKey, save);
                recordCheckpoint(a.saveKey, JSON.parse(save),
                    { label: `day ${i}` }, store);
            }
            const result = forkPilot(a.id, 150, 'Halfway', store);
            expect(result.ok).toBeTrue();
            if (!result.ok) { return; }
            const history = loadHistory(result.pilot.saveKey, store)!;
            expect(history.checkpoints.length).toBe(152);
            expect(history.checkpoints[150].label).toBe('day 150');
            expect(history.checkpoints[151].label)
                .toBe('Copied at: day 150');
            expect(JSON.parse(store.raw(result.pilot.saveKey)!).data.credits)
                .toBe(150);
            // Every checkpoint of the fork still holds what it held.
            expect((checkpointState(history, 99) as unknown as { data: SaveData })
                .data.credits).toBe(99);
            expect(loadHistory(a.saveKey, store)!.checkpoints.length)
                .toBe(MAX_CHECKPOINTS);
        });

        it('makes import all or nothing too: a full registry leaves no '
            + 'orphaned save', () => {
                const store = new FullStorage();
                const a = pilotWithHistory(store);
                const text = exportPilot(a.id, store)!;
                const fresh = new FullStorage();
                fresh.full = key => key === PILOT_REGISTRY_KEY;
                const result = importPilot(text, fresh);
                expect(result.ok).toBeFalse();
                expect(fresh.keys()).toEqual([]);
            });
    });

    describe('recency (the Open Pilot order)', () => {
        afterEach(() => jasmine.clock().uninstall());

        /** Creates pilots at the given wall-clock times, in order. */
        function createAt(store: MemoryStorage,
            pilots: [string, number][]) {
            jasmine.clock().install();
            const made = pilots.map(([name, at]) => {
                jasmine.clock().mockDate(new Date(at));
                return createPilot(profile(name), store);
            });
            jasmine.clock().uninstall();
            return made;
        }

        /** The registry's pilots, most recently used first, by name. */
        function namesByRecency(store: MemoryStorage): string[] {
            return sortByRecency(listPilots(store), p => pilotRecency(p))
                .map(p => p.name);
        }

        it('stamps a new pilot as used when it is created', () => {
            const store = new MemoryStorage();
            const [pilot] = createAt(store, [['Shane', 1_000]]);
            expect(pilot.lastUsed).toBe(1_000);
            expect(listPilots(store)[0].lastUsed).toBe(1_000);
        });

        it('sorts the most recently used pilot first', () => {
            const store = new MemoryStorage();
            createAt(store, [['Alpha', 1_000], ['Bravo', 2_000],
                ['Charlie', 3_000]]);
            expect(namesByRecency(store)).toEqual(['Charlie', 'Bravo', 'Alpha']);
            // Flying Alpha (a load, or any save of its game) puts it first.
            const alpha = listPilots(store).find(p => p.name === 'Alpha')!;
            touchPilotBySaveKey(alpha.saveKey, store, 5_000);
            expect(namesByRecency(store)).toEqual(['Alpha', 'Charlie', 'Bravo']);
            // listPilots itself stays in creation order.
            expect(listPilots(store).map(p => p.name))
                .toEqual(['Alpha', 'Bravo', 'Charlie']);
        });

        it('stamps only the pilot owning the save key, and not its updated', () => {
            const store = new MemoryStorage();
            const [alpha, bravo] = createAt(store,
                [['Alpha', 1_000], ['Bravo', 2_000]]);
            touchPilotBySaveKey(alpha.saveKey, store, 9_000);
            const after = listPilots(store);
            expect(after.find(p => p.id === alpha.id)?.lastUsed).toBe(9_000);
            expect(after.find(p => p.id === alpha.id)?.updated).toBe(1_000);
            expect(after.find(p => p.id === bravo.id)?.lastUsed).toBe(2_000);
            // The active pilot is untouched: a stamp is bookkeeping.
            expect(getActivePilot(store)?.id).toBe(bravo.id);
        });

        it('ignores a save key no pilot owns', () => {
            const store = new MemoryStorage();
            createAt(store, [['Alpha', 1_000]]);
            const before = store.raw(PILOT_REGISTRY_KEY);
            touchPilotBySaveKey('novajs:save:pilot-nobody', store, 9_000);
            expect(store.raw(PILOT_REGISTRY_KEY)).toBe(before);
        });

        it('never creates a registry (that is loadRegistry\'s migration)', () => {
            const store = new MemoryStorage();
            store.setItem(SAVE_KEY, encodeSave(SAMPLE_SAVE));
            touchPilotBySaveKey(SAVE_KEY, store, 9_000);
            expect(store.has(PILOT_REGISTRY_KEY)).toBe(false);
        });

        it('never throws on a failing storage', () => {
            const store = new MemoryStorage();
            createAt(store, [['Alpha', 1_000]]);
            const alpha = listPilots(store)[0];
            spyOn(store, 'setItem').and.throwError('QuotaExceededError');
            spyOn(console, 'warn');
            expect(() => touchPilotBySaveKey(alpha.saveKey, store, 9_000))
                .not.toThrow();
        });

        it('reads a pilot from before lastUsed by its other timestamps', () => {
            expect(pilotRecency({ created: 1_000, updated: 4_000 })).toBe(4_000);
            expect(pilotRecency({ created: 1_000, updated: 1_000 }, 7_000))
                .toBe(7_000);
            expect(pilotRecency({ lastUsed: 8_000, created: 1_000,
                updated: 4_000 }, 7_000)).toBe(8_000);
            expect(pilotRecency({})).toBeUndefined();
            expect(pilotRecency({}, 3_000)).toBe(3_000);
        });

        it('migrates a registry written before lastUsed: no timestamps go last, by name', () => {
            const store = new MemoryStorage();
            // An older build's registry: created/updated on two records,
            // nothing at all on two more (hand-edited, or older still).
            store.setItem(PILOT_REGISTRY_KEY, JSON.stringify({
                version: 1, activeId: 'a',
                pilots: [
                    { id: 'a', name: 'Old Timer', saveKey: 'novajs:save:pilot-a',
                        created: 1_000, updated: 1_000 },
                    { id: 'b', name: 'pilot 10', saveKey: 'novajs:save:pilot-b' },
                    { id: 'c', name: 'Recent', saveKey: 'novajs:save:pilot-c',
                        created: 2_000, updated: 6_000 },
                    { id: 'd', name: 'Pilot 9', saveKey: 'novajs:save:pilot-d' },
                ],
            }));
            expect(namesByRecency(store))
                .toEqual(['Recent', 'Old Timer', 'Pilot 9', 'pilot 10']);
            // The first stamp lands on the old record without disturbing it.
            touchPilotBySaveKey('novajs:save:pilot-b', store, 9_000);
            expect(namesByRecency(store))
                .toEqual(['pilot 10', 'Recent', 'Old Timer', 'Pilot 9']);
            expect(loadRegistry(store).version).toBe(1);
        });

        it('lets the newest checkpoint stand in for an old pilot\'s last flight', () => {
            const store = new MemoryStorage();
            const [alpha] = createAt(store,
                [['Alpha', 1_000], ['Bravo', 2_000]]);
            const envelope = JSON.parse(encodeSave(SAMPLE_SAVE));
            recordCheckpoint(alpha.saveKey, envelope,
                { label: 'Departed Earth', at: 5_000 }, store);
            recordCheckpoint(alpha.saveKey, envelope,
                { label: 'Departed Mars' }, store);
            const history = loadHistory(alpha.saveKey, store);
            expect(newestCheckpointAt(history)).toBe(5_000);
            expect(newestCheckpointAt(undefined)).toBeUndefined();
            const sorted = sortByRecency(listPilots(store), p => pilotRecency(p,
                newestCheckpointAt(loadHistory(p.saveKey, store))));
            expect(sorted.map(p => p.name)).toEqual(['Alpha', 'Bravo']);
        });

        it('breaks ties by name, then id, and leaves its input alone', () => {
            const items = [
                { id: '2', name: 'Same', at: 5 },
                { id: '1', name: 'same', at: 5 },
                { id: '3', name: 'Abel', at: 5 },
                { id: '4', name: 'Zed', at: 9 },
                { id: '5', name: 'Untimed', at: undefined },
            ];
            const copy = items.map(i => ({ ...i }));
            expect(sortByRecency(items, i => i.at).map(i => i.id))
                .toEqual(['4', '3', '1', '2', '5']);
            expect(items).toEqual(copy);
        });
    });

    describe('export filenames', () => {
        it('builds a safe filename from the pilot name', () => {
            expect(exportFileName('Shane Merrol'))
                .toBe('Shane_Merrol.plt');
        });

        it('strips path separators and other unsafe characters', () => {
            expect(exportFileName('../../etc/passwd'))
                .toBe('etcpasswd.plt');
        });

        it('falls back when the name has nothing usable', () => {
            expect(exportFileName('///')).toBe('pilot.plt');
        });
    });
});
