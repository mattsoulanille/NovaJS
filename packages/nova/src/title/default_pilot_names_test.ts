import 'jasmine';
import {
    DEFAULT_NAMES_STRING_TABLE, pickDefaultPilotNames,
} from './default_pilot_names.js';

// The shape of stock STR# 128 "Default Names" with made-up entries: three
// full names, three nicknames, three ship-like names.
const TABLE = [
    'Name A', 'Name B', 'Name C',
    'Nick A', 'Nick B', 'Nick C',
    'Ship A', 'Ship B', 'Ship C',
];

/** A random source that returns the given values in turn. */
function sequence(...values: number[]): () => number {
    let i = 0;
    return () => values[i++ % values.length];
}

describe('pickDefaultPilotNames', () => {
    it('reads the stock Default Names table', () => {
        expect(DEFAULT_NAMES_STRING_TABLE).toBe('nova:128');
    });

    it('draws the full name from entries 1-3 and the nickname from 4-6', () => {
        expect(pickDefaultPilotNames(TABLE, sequence(0, 0)))
            .toEqual({ name: 'Name A', nickname: 'Nick A' });
        expect(pickDefaultPilotNames(TABLE, sequence(0.99, 0.99)))
            .toEqual({ name: 'Name C', nickname: 'Nick C' });
    });

    it('draws the two independently (the original showed Shane Merrol '
        + 'with Hawkeye, entries 1 and 5)', () => {
        expect(pickDefaultPilotNames(TABLE, sequence(0, 0.5)))
            .toEqual({ name: 'Name A', nickname: 'Nick B' });
    });

    it('never offers a ship-name entry (7-9)', () => {
        for (let r = 0; r < 1; r += 0.05) {
            const { name, nickname } = pickDefaultPilotNames(TABLE, () => r);
            expect(name).toMatch(/^Name /);
            expect(nickname).toMatch(/^Nick /);
        }
    });

    it('covers every entry of each run over many draws', () => {
        const names = new Set<string>();
        const nicks = new Set<string>();
        for (let r = 0; r < 1; r += 0.01) {
            const picked = pickDefaultPilotNames(TABLE, () => r);
            names.add(picked.name);
            nicks.add(picked.nickname);
        }
        expect([...names].sort()).toEqual(['Name A', 'Name B', 'Name C']);
        expect([...nicks].sort()).toEqual(['Nick A', 'Nick B', 'Nick C']);
    });

    it('skips empty entries and clamps a random() of 1', () => {
        const table = ['', 'Only Name', '', 'Nick A', '', ''];
        expect(pickDefaultPilotNames(table, () => 0.999999))
            .toEqual({ name: 'Only Name', nickname: 'Nick A' });
        expect(pickDefaultPilotNames(TABLE, () => 1))
            .toEqual({ name: 'Name C', nickname: 'Nick C' });
    });

    it('offers empty fields when the table is missing or short', () => {
        expect(pickDefaultPilotNames(undefined))
            .toEqual({ name: '', nickname: '' });
        expect(pickDefaultPilotNames(['Name A'], () => 0))
            .toEqual({ name: 'Name A', nickname: '' });
    });
});
