/**
 * Keyboard movement through a one-column selectable list (the Open Pilot
 * dialog's pilot list): which row a navigation key selects. DOM-free so
 * it can be specified on its own; the dialog keeps that row in view.
 */

/** The keys that move a list selection. */
const LIST_NAV_KEYS = new Set([
    'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
]);

/** Whether `key` (a KeyboardEvent.key) moves a list selection. */
export function isListNavKey(key: string): boolean {
    return LIST_NAV_KEYS.has(key);
}

/**
 * The row `key` selects in a list of `count` rows whose selection is at
 * `index` (undefined: nothing selected), `pageSize` rows to a visible
 * page. Clamped at both ends — the list does not wrap. Undefined when
 * the key is not a navigation key or the list is empty. With nothing
 * selected, any movement selects the first row (End the last).
 */
export function listNavTarget(key: string, index: number | undefined,
    count: number, pageSize: number): number | undefined {
    if (count <= 0 || !isListNavKey(key)) {
        return undefined;
    }
    const last = count - 1;
    if (key === 'Home') {
        return 0;
    }
    if (key === 'End') {
        return last;
    }
    if (index === undefined || index < 0 || index > last) {
        return 0;
    }
    const page = Math.max(1, Math.floor(pageSize));
    const step = key === 'ArrowUp' ? -1
        : key === 'ArrowDown' ? 1
            : key === 'PageUp' ? -page : page;
    return Math.min(last, Math.max(0, index + step));
}
