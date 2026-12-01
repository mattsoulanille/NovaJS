import "jasmine";
import { findKey, findSystemByName } from "./system_graph_data.js";

/**
 * The map's Find, name by name (reference "Star map pan, Space and Find
 * sounds (mappan)", stock data, every system explored but Kon and
 * Wittor): a name the text begins, case and punctuation ignored, the
 * shortest of several.
 */
describe('the map\'s Find matching (mappan)', () => {
    const explored = [
        { id: 'nova:129', name: 'Tichel' },
        { id: 'nova:128', name: 'Kania' },
        { id: 'nova:326', name: 'Uroa' },
        { id: 'nova:178', name: 'Sanddown' },
        { id: 'nova:321', name: 'Sale' },
        { id: 'nova:217', name: 'K\'onl' },
        { id: 'nova:285', name: 'Kontik' },
        { id: 'nova:325', name: 'SPC-050' },
    ];
    const find = (typed: string) => findSystemByName(typed, explored);

    it('finds a whole name, in any case', () => {
        expect(find('Tichel')).toBe('nova:129');
        expect(find('kania')).toBe('nova:128');
    });

    it('finds the start of a name, not its middle', () => {
        expect(find('Uro')).toBe('nova:326');
        expect(find('ania')).toBeUndefined();
        expect(find('Zzzq')).toBeUndefined();
    });

    it('takes the shortest of several', () => {
        expect(find('Sa')).toBe('nova:321');
        // "Kon" (unexplored, so not a candidate) found K'onl, not Kontik.
        expect(find('Kon')).toBe('nova:217');
        // Not the alphabetically first: Allia over Aldebaran, Hepen over
        // Hel'A'Forius and Heraan.
        const more = [...explored,
            { id: 'nova:141', name: 'Aldebaran' },
            { id: 'nova:131', name: 'Alphara' },
            { id: 'nova:135', name: 'Altair' },
            { id: 'nova:431', name: 'Allia' },
            { id: 'nova:510', name: 'Hel\'A\'Forius' },
            { id: 'nova:344', name: 'Heraan' },
            { id: 'nova:341', name: 'Hepen' },
        ];
        expect(findSystemByName('Al', more)).toBe('nova:431');
        expect(findSystemByName('He', more)).toBe('nova:341');
        expect(findSystemByName('Hera', more)).toBe('nova:344');
    });

    it('ignores punctuation in the name and the text', () => {
        expect(findKey('K\'onl')).toBe('konl');
        expect(find('Konl')).toBe('nova:217');
        expect(find('SPC-050')).toBe('nova:325');
        expect(find('spc0')).toBe('nova:325');
    });

    it('finds nothing for empty text', () => {
        expect(find('')).toBeUndefined();
        expect(find(' \'- ')).toBeUndefined();
    });
});
