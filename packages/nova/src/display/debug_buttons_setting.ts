/**
 * "Show debug buttons": whether the status bar shows its NovaJS debug
 * cheats ("Add Enemy", "Give 1M Credits", "Clear Legal Record", "Add 25
 * Enemies";
 * display/status_bar.ts). OFF by default (Matthew 2026-11-28: "Let's have
 * a setting that shows / hides these and default them to hidden").
 *
 * A display setting only. Hidden buttons are not drawn and take no
 * pointer events (PIXI skips an invisible object when it hit-tests), and
 * the venue shields stop carving a hole for them (modal_shield.ts skips a
 * pass-through that is not worldVisible). The cheats themselves are
 * unchanged: a pressed button still rides an input record (status_bar.ts,
 * DebugCheatSystem), so whether a peer shows the buttons never reaches
 * the simulation.
 *
 * Two writers:
 *  - Preferences > Display "Show debug buttons" saves it for this browser
 *    (client_prefs.ts DEBUG_BUTTONS_KEY), machine-local like the display
 *    scales and "Send performance stats".
 *  - `novaSettings.debugButtons = true` in the console (browser.ts), and
 *    the specs, set a session-only override that is never persisted.
 *
 * The status bar reads it live and hears every change, so either one
 * applies at once, in flight or docked.
 */
import {
    loadDebugButtonsShown, saveDebugButtonsShown,
} from '../title/client_prefs.js';

/** The saved value, read once (node and the worker have no storage:
 * there it is the default, OFF). */
let stored: boolean | undefined;
/** The session-only override, if one is set. */
let override: boolean | undefined;

const listeners = new Set<(shown: boolean) => void>();

function notify() {
    const shown = debugButtonsShown();
    for (const listener of [...listeners]) {
        try {
            listener(shown);
        } catch (e) {
            console.error('Debug buttons listener failed:', e);
        }
    }
}

/** Whether the status bar's debug buttons are shown right now. */
export function debugButtonsShown(): boolean {
    if (override !== undefined) {
        return override;
    }
    stored ??= loadDebugButtonsShown();
    return stored;
}

/**
 * Saves "Show debug buttons" for this browser and applies it. Drops any
 * session override, so the saved value is what shows.
 */
export function saveDebugButtonsSetting(shown: boolean): void {
    saveDebugButtonsShown(shown);
    stored = shown;
    override = undefined;
    notify();
}

/**
 * Overrides the saved value for this session only (the console, the
 * headless harness, the specs); `undefined` drops the override. Specs
 * that set one restore it in afterEach.
 */
export function overrideDebugButtonsShown(shown: boolean | undefined): void {
    override = shown;
    notify();
}

/**
 * Calls `listener` with the live value whenever it may have changed.
 * Returns the unsubscribe.
 */
export function onDebugButtonsShownChanged(
    listener: (shown: boolean) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
