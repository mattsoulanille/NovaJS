import 'jasmine';
import {
    encodeSave, getActiveSaveKey, SAVE_KEY, saveDefaults, setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import { PILOT_PROFILE_KEY, PilotProfile, PrefsStorage } from './client_prefs.js';
import {
    applyActivePilot, createPilot, getActivePilot, listPilots,
    loadPilotSettings, PILOT_REGISTRY_KEY, pilotRegistryKey, savePilotSettings,
    scenarioFallbackSaveKey, selectPilot, setPilotScenario,
} from './pilot_registry.js';

// Per-scenario pilots (pilot_registry.ts, docs/byo_data.md "Scenario
// libraries"): each scenario has its own registry; the server-data scenario
// keeps the original `novajs:pilots` and the legacy single slot, so every
// pilot made before scenarios is still there, untouched.

class MemoryStorage implements PrefsStorage {
    private map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
    keys() { return [...this.map.keys()]; }
}

function profile(name: string): PilotProfile {
    return { name, nickname: 'Ace', gender: 'male', strict: false };
}

describe('per-scenario pilots', () => {
    afterEach(() => {
        setPilotScenario(undefined);
        setActiveSaveKey(SAVE_KEY);
    });

    it('keeps the pre-scenario pilots (and the legacy slot) in the server-data scenario', () => {
        const store = new MemoryStorage();
        // A player from before scenarios: a legacy single-slot save and
        // profile, then a registry with a second pilot.
        store.setItem(SAVE_KEY, encodeSave({ ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:128' }));
        store.setItem(PILOT_PROFILE_KEY, JSON.stringify(profile('Old Timer')));
        const legacy = listPilots(store)[0];
        expect(legacy.saveKey).toBe(SAVE_KEY);
        const second = createPilot(profile('Second'), store);
        const before = store.getItem(PILOT_REGISTRY_KEY);

        // A scenario sees none of them, and does not adopt the legacy slot.
        setPilotScenario('EV Override for Nova');
        expect(pilotRegistryKey()).toBe('novajs:pilots:scenario:EV Override for Nova');
        expect(listPilots(store)).toEqual([]);
        expect(applyActivePilot(store)).toBeUndefined();
        expect(getActiveSaveKey()).toBe(scenarioFallbackSaveKey('EV Override for Nova'));
        expect(getActiveSaveKey()).not.toBe(SAVE_KEY);

        // Back on the server's data: exactly as before, byte for byte.
        setPilotScenario(undefined);
        expect(store.getItem(PILOT_REGISTRY_KEY)).toBe(before);
        expect(listPilots(store).map(p => p.name)).toEqual(['Old Timer', 'Second']);
        expect(getActivePilot(store)?.id).toBe(second.id);
        expect(store.getItem(SAVE_KEY)).not.toBeNull();
    });

    it('adopts the game a scenario was flown with before it had a pilot', () => {
        const store = new MemoryStorage();
        store.setItem(PILOT_PROFILE_KEY, JSON.stringify(profile('Old Timer')));
        setPilotScenario('White Dwarf');
        expect(getActivePilot(store)).toBeUndefined();
        const key = scenarioFallbackSaveKey('White Dwarf');
        const save = encodeSave({ ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:128' });
        store.setItem(key, save);
        // Set with no pilot: in use in that game, so they stay with it.
        savePilotSettings({ enhRespawn: false } as never, store);
        const adopted = applyActivePilot(store);
        expect(adopted?.saveKey).toBe(key);
        // Not the server-data pilot's profile.
        expect(adopted?.name).toBe('Pilot');
        expect(adopted?.profile).toBeUndefined();
        expect(loadPilotSettings(store)).toEqual({ enhRespawn: false } as never);
        expect(getActiveSaveKey()).toBe(key);
        expect(store.getItem(key)).toBe(save);
        // Another scenario has no part in it.
        setPilotScenario('Advanced Launchers');
        expect(listPilots(store)).toEqual([]);
    });

    it('gives each scenario its own pilots, and switching shows that scenario\'s', () => {
        const store = new MemoryStorage();
        setPilotScenario('Advanced Launchers');
        const launcher = createPilot(profile('Launcher Pilot'), store);
        savePilotSettings({ enhRespawn: false } as never, store);
        setPilotScenario('White Dwarf');
        const dwarf = createPilot(profile('Dwarf Pilot'), store);
        expect(listPilots(store).map(p => p.name)).toEqual(['Dwarf Pilot']);
        expect(loadPilotSettings(store)).toEqual({});

        setPilotScenario('Advanced Launchers');
        expect(listPilots(store).map(p => p.name)).toEqual(['Launcher Pilot']);
        expect(applyActivePilot(store)?.id).toBe(launcher.id);
        expect(getActiveSaveKey()).toBe(launcher.saveKey);
        // Per-pilot gameplay preferences travel with the scenario's pilot.
        expect(loadPilotSettings(store)).toEqual({ enhRespawn: false } as never);
        // Saves never collide: ids are unique across scenarios.
        expect(launcher.saveKey).not.toBe(dwarf.saveKey);
        // A scenario cannot select another scenario's pilot.
        expect(selectPilot(dwarf.id, store)).toBeUndefined();
        // And the server-data scenario has none of them.
        setPilotScenario(undefined);
        expect(listPilots(store)).toEqual([]);
        expect(store.keys()).toContain('novajs:pilots:scenario:Advanced Launchers');
        expect(store.keys()).toContain('novajs:pilots:scenario:White Dwarf');
    });
});
