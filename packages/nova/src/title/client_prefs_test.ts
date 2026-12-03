import 'jasmine';
import {
    ControlsOverride, GameSettingsOverride, loadControlsOverride,
    loadGameSettings, loadPilotProfile, mergeControls, PrefsStorage,
    saveControlsOverride, saveGameSettings, savePilotProfile, clearPilotProfile,
    CONTROLS_OVERRIDE_KEY, PILOT_PROFILE_KEY, SETTINGS_OVERRIDE_KEY,
    DISPLAY_SETTINGS_KEY, loadDisplaySettings, saveDisplaySettings,
    loadPerfStatsEnabled, PERF_STATS_KEY, savePerfStatsEnabled,
    DEBUG_BUTTONS_KEY, loadDebugButtonsShown, saveDebugButtonsShown,
    DEBUG_ODDS_KEY, DebugOdds, loadDebugOdds, saveDebugOdds,
    STAR_DENSITY_KEY, loadStarDensity, saveStarDensity,
    OPEN_AT_DEPARTURE_KEY, loadOpenAtDeparture, saveOpenAtDeparture,
} from './client_prefs.js';

/** An in-memory PrefsStorage for testing without a browser. */
class MemoryStorage implements PrefsStorage {
    private map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
    raw(key: string) { return this.map.get(key); }
}

describe('client_prefs', () => {
    describe('mergeControls', () => {
        it('overrides a single-key binding', () => {
            const base = { accelerate: 'ArrowUp', turnLeft: 'ArrowLeft' };
            const override: ControlsOverride = { accelerate: 'KeyW' };
            const merged = mergeControls(base, override);
            expect(merged['accelerate']).toBe('KeyW');
            expect(merged['turnLeft']).toBe('ArrowLeft');
        });

        it('replaces an array binding with the single override key', () => {
            const base = { fireSecondary: ['ControlLeft', 'ShiftLeft'] };
            const merged = mergeControls(base,
                { fireSecondary: 'KeyQ' } as ControlsOverride);
            expect(merged['fireSecondary']).toBe('KeyQ');
        });

        it('leaves untouched actions at their served default', () => {
            const base = { accelerate: 'ArrowUp', land: 'KeyL' };
            const merged = mergeControls(base, {});
            expect(merged).toEqual(base);
        });

        it('does not mutate the base object', () => {
            const base = { accelerate: 'ArrowUp' };
            mergeControls(base, { accelerate: 'KeyW' } as ControlsOverride);
            expect(base['accelerate']).toBe('ArrowUp');
        });

        it('treats an empty override value as explicitly unbound', () => {
            // '' is written when the player moves an action's key onto
            // another action; the served default must NOT come back, or
            // the displaced action would keep firing on the stolen key.
            const base = { accelerate: 'ArrowUp' };
            const merged = mergeControls(base,
                { accelerate: '' } as ControlsOverride);
            expect(merged['accelerate']).toEqual([]);
        });
    });

    describe('control override persistence', () => {
        it('round-trips through storage', () => {
            const store = new MemoryStorage();
            saveControlsOverride({ accelerate: 'KeyW', land: 'KeyP' }, store);
            expect(loadControlsOverride(store))
                .toEqual({ accelerate: 'KeyW', land: 'KeyP' });
            expect(store.raw(CONTROLS_OVERRIDE_KEY)).toBeDefined();
        });

        it('returns an empty object when nothing is stored', () => {
            expect(loadControlsOverride(new MemoryStorage())).toEqual({});
        });

        it('tolerates corrupt stored JSON', () => {
            const store = new MemoryStorage();
            store.setItem(CONTROLS_OVERRIDE_KEY, '{not json');
            expect(loadControlsOverride(store)).toEqual({});
        });
    });

    describe('game settings persistence', () => {
        it('round-trips through storage', () => {
            const store = new MemoryStorage();
            const settings: GameSettingsOverride = {
                shipAnimations: false, soundVolume: 'quiet',
            };
            saveGameSettings(settings, store);
            expect(loadGameSettings(store)).toEqual(settings);
            expect(store.raw(SETTINGS_OVERRIDE_KEY)).toBeDefined();
        });

        it('returns an empty object when nothing is stored', () => {
            expect(loadGameSettings(new MemoryStorage())).toEqual({});
        });
    });

    describe('pilot profile persistence', () => {
        it('round-trips and clears', () => {
            const store = new MemoryStorage();
            savePilotProfile({
                name: 'Ada Vega', nickname: 'Comet', gender: 'female',
                strict: true, shipNumber: 244,
            }, store);
            expect(loadPilotProfile(store)?.name).toBe('Ada Vega');
            expect(store.raw(PILOT_PROFILE_KEY)).toBeDefined();
            clearPilotProfile(store);
            expect(loadPilotProfile(store)).toBeUndefined();
        });

        it('returns undefined when no profile exists', () => {
            expect(loadPilotProfile(new MemoryStorage())).toBeUndefined();
        });
    });

    /**
     * The display scales are MACHINE-local: how big the HUD should be is
     * a property of the screen you are sitting in front of, not of the
     * character you are playing, so they live under their own key and
     * never enter the pilot save.
     */
    describe('display settings persistence', () => {
        it('defaults to 1x when nothing is stored', () => {
            expect(loadDisplaySettings(new MemoryStorage()))
                .toEqual({ uiScale: 1, globalScale: 1 });
        });

        it('round-trips both scales', () => {
            const store = new MemoryStorage();
            saveDisplaySettings({ uiScale: 1.5, globalScale: 1.25 }, store);
            expect(loadDisplaySettings(store))
                .toEqual({ uiScale: 1.5, globalScale: 1.25 });
        });

        it('writes to its own key, not the pilot settings', () => {
            const store = new MemoryStorage();
            saveDisplaySettings({ uiScale: 2, globalScale: 1 }, store);
            expect(store.raw(DISPLAY_SETTINGS_KEY)).toBeDefined();
            expect(store.raw(SETTINGS_OVERRIDE_KEY)).toBeUndefined();
        });

        it('clamps on the way out and on the way back in', () => {
            const store = new MemoryStorage();
            saveDisplaySettings({ uiScale: 99, globalScale: 0.01 }, store);
            expect(loadDisplaySettings(store))
                .toEqual({ uiScale: 3, globalScale: 0.5 });
        });

        it('falls back to 1x on a corrupt value', () => {
            // A hand-edited or half-written entry must not leave the
            // player with a window they cannot navigate to fix it.
            const store = new MemoryStorage();
            store.setItem(DISPLAY_SETTINGS_KEY,
                '{"uiScale":"huge","globalScale":null}');
            expect(loadDisplaySettings(store))
                .toEqual({ uiScale: 1, globalScale: 1 });
        });

        it('falls back to 1x on unparseable JSON', () => {
            const store = new MemoryStorage();
            store.setItem(DISPLAY_SETTINGS_KEY, 'not json');
            expect(loadDisplaySettings(store))
                .toEqual({ uiScale: 1, globalScale: 1 });
        });
    });

    describe('"Send performance stats"', () => {
        it('is on until switched off, and on for anything unreadable', () => {
            expect(loadPerfStatsEnabled(new MemoryStorage())).toBeTrue();
            const store = new MemoryStorage();
            store.setItem(PERF_STATS_KEY, '{not json');
            expect(loadPerfStatsEnabled(store)).toBeTrue();
            store.setItem(PERF_STATS_KEY, JSON.stringify({ enabled: 'no' }));
            expect(loadPerfStatsEnabled(store)).toBeTrue();
        });

        it('round-trips off and on', () => {
            const store = new MemoryStorage();
            savePerfStatsEnabled(false, store);
            expect(loadPerfStatsEnabled(store)).toBeFalse();
            savePerfStatsEnabled(true, store);
            expect(loadPerfStatsEnabled(store)).toBeTrue();
        });
    });

    describe('"Open pilots at their last departure"', () => {
        it('is on until switched off, and on for anything unreadable', () => {
            expect(loadOpenAtDeparture(new MemoryStorage())).toBeTrue();
            const store = new MemoryStorage();
            store.setItem(OPEN_AT_DEPARTURE_KEY, '{not json');
            expect(loadOpenAtDeparture(store)).toBeTrue();
            store.setItem(OPEN_AT_DEPARTURE_KEY,
                JSON.stringify({ enabled: 0 }));
            expect(loadOpenAtDeparture(store)).toBeTrue();
        });

        it('round-trips off and on, in its own browser-local key', () => {
            const store = new MemoryStorage();
            saveOpenAtDeparture(false, store);
            expect(loadOpenAtDeparture(store)).toBeFalse();
            expect(store.getItem(OPEN_AT_DEPARTURE_KEY))
                .toBe('{"enabled":false}');
            saveOpenAtDeparture(true, store);
            expect(loadOpenAtDeparture(store)).toBeTrue();
        });
    });

    describe('"Show debug buttons"', () => {
        it('is off until switched on, and off for anything unreadable', () => {
            expect(loadDebugButtonsShown(new MemoryStorage())).toBeFalse();
            const store = new MemoryStorage();
            store.setItem(DEBUG_BUTTONS_KEY, '{not json');
            expect(loadDebugButtonsShown(store)).toBeFalse();
            store.setItem(DEBUG_BUTTONS_KEY, JSON.stringify({ shown: 'yes' }));
            expect(loadDebugButtonsShown(store)).toBeFalse();
        });

        it('round-trips on and off', () => {
            const store = new MemoryStorage();
            saveDebugButtonsShown(true, store);
            expect(loadDebugButtonsShown(store)).toBeTrue();
            saveDebugButtonsShown(false, store);
            expect(loadDebugButtonsShown(store)).toBeFalse();
        });
    });

    describe('the debug odds ("All chances 100%", "Fate")', () => {
        it('are off until switched on, and off for anything unreadable', () => {
            const off: DebugOdds = { allChances: false, fate: 'random' };
            expect(loadDebugOdds(new MemoryStorage())).toEqual(off);
            const store = new MemoryStorage();
            store.setItem(DEBUG_ODDS_KEY, '{not json');
            expect(loadDebugOdds(store)).toEqual(off);
            store.setItem(DEBUG_ODDS_KEY,
                JSON.stringify({ allChances: 'yes', fate: 'third' }));
            expect(loadDebugOdds(store)).toEqual(off);
        });

        it('round-trips', () => {
            const store = new MemoryStorage();
            saveDebugOdds({ allChances: true, fate: 'second' }, store);
            expect(loadDebugOdds(store))
                .toEqual({ allChances: true, fate: 'second' });
            saveDebugOdds({ allChances: false, fate: 'first' }, store);
            expect(loadDebugOdds(store))
                .toEqual({ allChances: false, fate: 'first' });
        });
    });

    describe('"Star density"', () => {
        it('is the windowed original\'s 49.4 per megapixel until set, and '
            + 'for anything unreadable', () => {
            expect(loadStarDensity(new MemoryStorage())).toBe(49.4);
            const store = new MemoryStorage();
            store.setItem(STAR_DENSITY_KEY, '{not json');
            expect(loadStarDensity(store)).toBe(49.4);
            store.setItem(STAR_DENSITY_KEY, JSON.stringify({ perMp: 'lots' }));
            expect(loadStarDensity(store)).toBe(49.4);
            store.setItem(STAR_DENSITY_KEY, JSON.stringify({ perMp: null }));
            expect(loadStarDensity(store)).toBe(49.4);
        });

        it('round-trips, clamped to the slider\'s 10-150', () => {
            const store = new MemoryStorage();
            saveStarDensity(80, store);
            expect(loadStarDensity(store)).toBe(80);
            saveStarDensity(5000, store);
            expect(loadStarDensity(store)).toBe(150);
            store.setItem(STAR_DENSITY_KEY, JSON.stringify({ perMp: 1 }));
            expect(loadStarDensity(store)).toBe(10);
        });
    });
});
