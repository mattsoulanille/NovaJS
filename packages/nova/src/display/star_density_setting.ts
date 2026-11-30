/**
 * "Star density": how many stars the space starfield shows, in stars per
 * megapixel of the view (display/star_density.ts has the numbers: the
 * windowed original's 49.4 by default, Matthew 2026-11-30).
 *
 * A per-player DISPLAY preference, never a room rule: it only changes how
 * many star sprites this player's screen draws, nothing the simulation
 * sees, so two peers with different densities stay in lock step.
 *
 * Two writers, like "Show debug buttons" (debug_buttons_setting.ts):
 *  - Preferences > Display "Star density" saves it for this browser
 *    (client_prefs.ts STAR_DENSITY_KEY), machine-local like the display
 *    scales: how busy the sky should look is a property of the screen.
 *  - `novaSettings.starDensity = 80` in the console (browser.ts), and the
 *    specs, set a session-only override that is never persisted.
 *
 * The starfield (starfield_plugin.ts) reads it when a system is built and
 * hears every change, so either one applies at once.
 */
import { loadStarDensity, saveStarDensity } from '../title/client_prefs.js';
import { clampStarDensity } from './star_density.js';

/** The saved value, read once (node and the worker have no storage:
 * there it is the default). */
let stored: number | undefined;
/** The session-only override, if one is set. */
let override: number | undefined;

const listeners = new Set<(perMp: number) => void>();

function notify() {
    const perMp = starDensityPerMp();
    for (const listener of [...listeners]) {
        try {
            listener(perMp);
        } catch (e) {
            console.error('Star density listener failed:', e);
        }
    }
}

/** The live star density, in stars per megapixel. */
export function starDensityPerMp(): number {
    if (override !== undefined) {
        return override;
    }
    stored ??= loadStarDensity();
    return stored;
}

/**
 * Saves "Star density" for this browser (clamped) and applies it. Drops
 * any session override, so the saved value is what shows. Returns the
 * value saved.
 */
export function saveStarDensitySetting(perMp: number): number {
    const value = clampStarDensity(perMp);
    saveStarDensity(value);
    stored = value;
    override = undefined;
    notify();
    return value;
}

/**
 * Overrides the saved value for this session only (the console, the
 * headless harness, the specs); `undefined` drops the override. Clamped
 * like the slider. Specs that set one restore it in afterEach.
 */
export function overrideStarDensity(perMp: number | undefined): void {
    override = perMp === undefined ? undefined : clampStarDensity(perMp);
    notify();
}

/**
 * Calls `listener` with the live value whenever it may have changed.
 * Returns the unsubscribe.
 */
export function onStarDensityChanged(
    listener: (perMp: number) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** Forgets the cached saved value (specs that swap the storage). */
export function resetStarDensityCacheForTests(): void {
    stored = undefined;
}
