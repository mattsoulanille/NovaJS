import 'jasmine';
import { encodeSave, saveDefaults, SaveData } from '../nova_plugin/pilot/index.js';
import { PilotProfile, PrefsStorage } from './client_prefs.js';
import {
    isDepartureAnchor, loadHistory, recordCheckpoint, rewindPilotSave,
} from './pilot_history.js';
import {
    createPilot, exportCheckpointFile, forkPilot, importPilot, openPilot,
    restoreSetAsideCopy,
} from './pilot_registry.js';

/** An in-memory PrefsStorage for testing without a browser. */
class MemoryStorage implements PrefsStorage {
    private readonly map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
}

const PROFILE: PilotProfile = {
    name: 'Kestrel', nickname: 'K', gender: 'female', strict: false,
};

function save(credits: number, outfits: [string, number][] = []): string {
    const data: SaveData = {
        ...saveDefaults(), ship: 'nova:128', outfits, system: 'nova:130',
        credits,
    };
    return encodeSave(data);
}

const creditsOf = (store: MemoryStorage, key: string) =>
    (JSON.parse(store.getItem(key)!) as { data: { credits: number } })
        .data.credits;
const labels = (store: MemoryStorage, key: string) =>
    loadHistory(key, store)!.checkpoints.map(c => c.label);

/**
 * A pilot that departed Earth (10000 cr), bought a Light Blaster in flight
 * (4000 cr, a checkpoint that is not a departure), and flew on (3000 cr).
 */
function pilot(store: MemoryStorage) {
    const a = createPilot(PROFILE, store);
    for (const [text, label, kind] of [
        [save(10000), 'Departed Earth', 'depart'],
        [save(4000, [['nova:200', 1]]), 'Bought Light Blaster', 'purchase'],
    ] as const) {
        store.setItem(a.saveKey, text);
        recordCheckpoint(a.saveKey, JSON.parse(text), { label, kind }, store);
    }
    store.setItem(a.saveKey, save(3000, [['nova:200', 1]]));
    return a;
}

/**
 * Issue #450: a pilot put in a state ON PURPOSE (a fork at a checkpoint,
 * an imported checkpoint copy, a restored set-aside copy) opens in that
 * state with "Open pilots at their last departure" on, as a rewind in the
 * history view already did; a pilot whose save really moved on after a
 * departure is still put back there.
 */
describe('opening a copy at its last departure (#450)', () => {
    it('opens a fork made at a non-departure checkpoint at the fork point',
        async () => {
            const store = new MemoryStorage();
            const a = pilot(store);
            const fork = forkPilot(a.id, 1, 'Copy', store);
            expect(fork.ok).toBeTrue();
            if (!fork.ok) { return; }
            const forkSave = store.getItem(fork.pilot.saveKey);
            expect(labels(store, fork.pilot.saveKey)).toEqual([
                'Departed Earth', 'Bought Light Blaster',
                'Copied at: Bought Light Blaster']);
            const opened = await openPilot(fork.pilot.id,
                { atLastDeparture: true }, store, 5);
            expect(opened?.departure).toEqual(jasmine.objectContaining(
                { rewind: false, reason: 'atDeparture' }));
            expect(store.getItem(fork.pilot.saveKey)).toBe(forkSave);
            expect(creditsOf(store, fork.pilot.saveKey)).toBe(4000);
            // ...and, flown on from there, it goes back to the fork point.
            store.setItem(fork.pilot.saveKey, save(10));
            expect((await openPilot(fork.pilot.id, { atLastDeparture: true }, store,
                6))
                ?.departure?.rewound).toBeTrue();
            expect(creditsOf(store, fork.pilot.saveKey)).toBe(4000);
        });

    it('adds nothing to a fork made at a departure, which already opens '
        + 'where it was made', async () => {
            const store = new MemoryStorage();
            const a = pilot(store);
            const fork = forkPilot(a.id, 0, 'Copy', store);
            if (!fork.ok) { fail(); return; }
            expect(labels(store, fork.pilot.saveKey)).toEqual(['Departed Earth']);
            expect((await openPilot(fork.pilot.id, { atLastDeparture: true }, store))
                ?.departure?.rewind).toBeFalse();
            expect(creditsOf(store, fork.pilot.saveKey)).toBe(10000);
        });

    it('opens an Export copy, imported again, where it was copied', async () => {
        const store = new MemoryStorage();
        const a = pilot(store);
        const file = exportCheckpointFile(a.id, 1, store)!;
        const imported = importPilot(file.text, store);
        if (!imported.ok) { fail(imported.reason); return; }
        expect((await openPilot(imported.pilot.id, { atLastDeparture: true }, store))
                ?.departure?.rewind).toBeFalse();
        expect(creditsOf(store, imported.pilot.saveKey)).toBe(4000);
    });

    it('opens a pilot given its set-aside copy with that copy', async () => {
        const store = new MemoryStorage();
        const a = pilot(store);
        // The set-aside copy (a tied move to IndexedDB): a game at 50000 cr.
        const backupKey = `${a.saveKey}:backup:7:contested`;
        const copies = {
            contestedBackups: () => [{ key: backupKey }],
            // The one write PilotStore.restoreBackup makes to the save key.
            restoreBackup: async () => {
                store.setItem(a.saveKey, save(50000));
                return true;
            },
        };
        expect((await restoreSetAsideCopy(a.id, copies, store, 9))?.id)
            .toBe(a.id);
        expect(labels(store, a.saveKey)).toEqual(['Departed Earth',
            'Bought Light Blaster', 'Restored the copy set aside']);
        const history = loadHistory(a.saveKey, store)!;
        expect(isDepartureAnchor(history.checkpoints[2])).toBeTrue();
        expect((await openPilot(a.id, { atLastDeparture: true }, store))
                ?.departure?.rewind).toBeFalse();
        expect(creditsOf(store, a.saveKey)).toBe(50000);
    });

    it('changes nothing when the set-aside copy is gone', async () => {
        const store = new MemoryStorage();
        const a = pilot(store);
        const before = [store.getItem(a.saveKey), labels(store, a.saveKey)];
        expect(await restoreSetAsideCopy(a.id, {
            contestedBackups: () => [{ key: 'gone' }],
            restoreBackup: async () => false,
        }, store)).toBeUndefined();
        expect(await restoreSetAsideCopy(a.id, {
            contestedBackups: () => [],
            restoreBackup: async () => true,
        }, store)).toBeUndefined();
        expect([store.getItem(a.saveKey), labels(store, a.saveKey)])
            .toEqual(before);
    });

    it('still puts a pilot whose save moved on after a departure back '
        + 'there', async () => {
            const store = new MemoryStorage();
            const a = pilot(store);
            const opened = await openPilot(a.id, { atLastDeparture: true }, store, 5);
            expect(opened?.departure).toEqual(jasmine.objectContaining(
                { rewind: true, label: 'Departed Earth', rewound: true }));
            expect(creditsOf(store, a.saveKey)).toBe(10000);
        });

    it('keeps a pilot rewound in the history view to a purchase there, as '
        + 'before', async () => {
            const store = new MemoryStorage();
            const a = pilot(store);
            expect(await rewindPilotSave(a.saveKey, 1, store, 3)).toBeTrue();
            expect((await openPilot(a.id, { atLastDeparture: true }, store))
                ?.departure?.rewind).toBeFalse();
            expect(creditsOf(store, a.saveKey)).toBe(4000);
        });
});
