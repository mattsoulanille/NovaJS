import 'jasmine';
import {
    encodeSave, SAVE_KEY, SaveData, saveDefaults, setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import { PilotProfile, PrefsStorage } from './client_prefs.js';
import { loadHistory, recordCheckpoint } from './pilot_history.js';
import { runPilotFork } from './pilot_fork.js';
import { createPilot, listPilots, PILOT_REGISTRY_KEY } from './pilot_registry.js';

/** An in-memory PrefsStorage for testing without a browser. */
class MemoryStorage implements PrefsStorage {
    private map = new Map<string, string>();
    full = false;
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) {
        if (this.full && key === PILOT_REGISTRY_KEY) {
            const e = new Error('The quota has been exceeded.');
            e.name = 'QuotaExceededError';
            throw e;
        }
        this.map.set(key, value);
    }
    removeItem(key: string) { this.map.delete(key); }
    raw(key: string) { return this.map.get(key); }
}

function save(credits: number): string {
    const data: SaveData = { ...saveDefaults(), ship: 'nova:128', outfits: [],
        system: 'nova:130', credits };
    return encodeSave(data);
}

const PROFILE: PilotProfile = {
    name: 'Kestrel', nickname: 'K', gender: 'female', strict: false,
};

/** A pilot with checkpoints "Departed Earth" (100 cr) and "Bought
 * Blaster" (50 cr), whose save has since moved on (10 cr). */
function setup() {
    const store = new MemoryStorage();
    const pilot = createPilot(PROFILE, store);
    for (const [credits, label, kind] of [[100, 'Departed Earth', 'depart'],
        [50, 'Bought Blaster', 'purchase']] as const) {
        store.setItem(pilot.saveKey, save(credits));
        recordCheckpoint(pilot.saveKey, JSON.parse(save(credits)),
            { label, kind }, store);
    }
    store.setItem(pilot.saveKey, save(10));
    return { store, pilot };
}

describe('the title pilot fork flow', () => {
    afterEach(() => setActiveSaveKey(SAVE_KEY));

    it('offers "<pilot> (<checkpoint label>)" and forks under the name '
        + 'the player enters', async () => {
            const { store, pilot } = setup();
            const offered: string[] = [];
            const outcome = await runPilotFork(pilot.id, 0, async name => {
                offered.push(name);
                return 'Kestrel Redux';
            }, store);
            expect(offered).toEqual(['Kestrel (Departed Earth)']);
            expect(outcome.message).toBe('Copied as "Kestrel Redux".');
            expect(outcome.pilot?.name).toBe('Kestrel Redux');
            const fork = outcome.pilot!;
            expect(JSON.parse(store.raw(fork.saveKey)!).data.credits).toBe(100);
            expect(loadHistory(fork.saveKey, store)!.checkpoints
                .map(c => c.label)).toEqual(['Departed Earth']);
            // The original is where it was.
            expect(JSON.parse(store.raw(pilot.saveKey)!).data.credits).toBe(10);
            expect(listPilots(store).map(p => p.name))
                .toEqual(['Kestrel', 'Kestrel Redux']);
        });

    it('accepts the offered name as it stands', async () => {
        const { store, pilot } = setup();
        const outcome = await runPilotFork(pilot.id, 1, async name => name,
            store);
        expect(outcome.pilot?.name).toBe('Kestrel (Bought Blaster)');
        expect(outcome.message).toBe('Copied as "Kestrel (Bought Blaster)".');
    });

    it('offers "<pilot> (copy)" for the current state, and copies the '
        + 'save as it stands', async () => {
            const { store, pilot } = setup();
            let offered = '';
            const outcome = await runPilotFork(pilot.id, 'current',
                async name => { offered = name; return name; }, store);
            expect(offered).toBe('Kestrel (copy)');
            expect(JSON.parse(store.raw(outcome.pilot!.saveKey)!).data.credits)
                .toBe(10);
        });

    it('does nothing when the player cancels the prompt', async () => {
        const { store, pilot } = setup();
        const outcome = await runPilotFork(pilot.id, 0, async () => null,
            store);
        expect(outcome).toEqual({ message: '' });
        expect(listPilots(store).length).toBe(1);
    });

    it('says when the entered name was taken and the fork renamed',
        async () => {
            const { store, pilot } = setup();
            const outcome = await runPilotFork(pilot.id, 0,
                async () => 'Kestrel', store);
            expect(outcome.pilot?.name).toBe('Kestrel (2)');
            expect(outcome.message).toBe('Copied as "Kestrel (2)" (a pilot '
                + 'with that name already existed).');
        });

    it('does not prompt for a checkpoint that is gone', async () => {
        const { store, pilot } = setup();
        const prompt = jasmine.createSpy('prompt');
        const outcome = await runPilotFork(pilot.id, 5, prompt, store);
        expect(prompt).not.toHaveBeenCalled();
        expect(outcome.message).toBe('That checkpoint no longer exists.');
        expect(outcome.pilot).toBeUndefined();
    });

    it('reports a full storage and leaves no pilot behind', async () => {
        const { store, pilot } = setup();
        store.full = true;
        const outcome = await runPilotFork(pilot.id, 0, async n => n, store);
        expect(outcome.pilot).toBeUndefined();
        expect(outcome.message).toContain('not enough browser storage');
        store.full = false;
        expect(listPilots(store).length).toBe(1);
    });
});
