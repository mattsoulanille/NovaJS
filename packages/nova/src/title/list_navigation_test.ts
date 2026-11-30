import 'jasmine';
import { isListNavKey, listNavTarget } from './list_navigation.js';

describe('listNavTarget', () => {
    it('moves one row with the arrows, clamped at both ends', () => {
        expect(listNavTarget('ArrowDown', 0, 40, 10)).toBe(1);
        expect(listNavTarget('ArrowUp', 5, 40, 10)).toBe(4);
        expect(listNavTarget('ArrowUp', 0, 40, 10)).toBe(0);
        expect(listNavTarget('ArrowDown', 39, 40, 10)).toBe(39);
    });

    it('jumps to the ends with Home and End', () => {
        expect(listNavTarget('Home', 17, 40, 10)).toBe(0);
        expect(listNavTarget('End', 17, 40, 10)).toBe(39);
        expect(listNavTarget('End', undefined, 40, 10)).toBe(39);
    });

    it('moves a visible page with Page Up / Page Down', () => {
        expect(listNavTarget('PageDown', 3, 40, 10)).toBe(13);
        expect(listNavTarget('PageDown', 35, 40, 10)).toBe(39);
        expect(listNavTarget('PageUp', 13, 40, 10)).toBe(3);
        expect(listNavTarget('PageUp', 4, 40, 10)).toBe(0);
        // A list too short to show a whole row still pages by one.
        expect(listNavTarget('PageDown', 3, 40, 0)).toBe(4);
    });

    it('selects the first row when nothing is selected', () => {
        expect(listNavTarget('ArrowDown', undefined, 40, 10)).toBe(0);
        expect(listNavTarget('ArrowUp', undefined, 40, 10)).toBe(0);
        expect(listNavTarget('ArrowDown', 99, 40, 10)).toBe(0);
    });

    it('does nothing for an empty list or another key', () => {
        expect(listNavTarget('ArrowDown', undefined, 0, 10)).toBeUndefined();
        expect(listNavTarget('Enter', 3, 40, 10)).toBeUndefined();
        expect(listNavTarget('a', 3, 40, 10)).toBeUndefined();
    });
});

describe('isListNavKey', () => {
    it('knows the navigation keys', () => {
        for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp',
            'PageDown']) {
            expect(isListNavKey(key)).toBe(true);
        }
        expect(isListNavKey('ArrowLeft')).toBe(false);
        expect(isListNavKey('Escape')).toBe(false);
    });
});
