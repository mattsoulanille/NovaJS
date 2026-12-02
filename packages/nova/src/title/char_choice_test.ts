import 'jasmine';
import {
    charChoiceShown, charOffered, chooseChar, CharEntry, defaultChar,
    offeredChars,
} from './char_choice.js';

const entry = (id: string, name: string, isDefault = false): CharEntry =>
    ({ id, name, isDefault });

// The stock data's only chär.
const TRADER = entry('nova:128', '.Trader', true);
// Galvenic Pirates v2's chär 140 (Flags 0x0001 too).
const TURBULENCE = entry('galvenic-pirates-v2:140', 'Turbulence', true);
// The charpick kit: .Trader unflagged, Zulu 129 and Alpha 130 flagged.
const KIT = [
    entry('nova:128', '.Trader', false),
    entry('kit:129', 'Zulu Kit', true),
    entry('kit:130', 'Alpha Kit', true),
];

describe('the New Pilot chär choice', () => {
    it('never offers a chär whose name starts with a period', () => {
        expect(charOffered(TRADER)).toBe(false);
        expect(charOffered(TURBULENCE)).toBe(true);
        expect(offeredChars(KIT).map(c => c.name))
            .not.toContain('.Trader');
    });

    it('the stock data alone: no popup, the pilot starts as .Trader', () => {
        expect(charChoiceShown([TRADER])).toBe(false);
        expect(defaultChar([TRADER])).toBe(TRADER);
    });

    it('Galvenic Pirates: no popup, every new pilot is Turbulence', () => {
        // MEASURED: the dialog had no popup and the pilot started in the
        // Turbulent Shuttle with 100,000 credits, 1300 NC.
        expect(charChoiceShown([TRADER, TURBULENCE])).toBe(false);
        expect(defaultChar([TRADER, TURBULENCE])).toBe(TURBULENCE);
    });

    it('the kit: a popup of Zulu and Alpha, defaulting to the lowest flagged id',
        () => {
            expect(charChoiceShown(KIT)).toBe(true);
            expect(offeredChars(KIT).length).toBe(2);
            // MEASURED: Zulu Kit (129) selected, though both are flagged.
            expect(defaultChar(KIT)?.id).toBe('kit:129');
        });

    it('lists by name ignoring case, defaults to the lowest flagged id', () => {
        // MEASURED (charpick run 3): Zulu 129, Alpha 130*, Mike 131*,
        // "beta Kit" 132 (* flagged) list as Alpha, beta, Mike, Zulu with
        // Alpha selected.
        const kit2 = [
            entry('nova:128', '.Trader', false),
            entry('kit:129', 'Zulu Kit', false),
            entry('kit:130', 'Alpha Kit', true),
            entry('kit:131', 'Mike Kit', true),
            entry('kit:132', 'beta Kit', false),
        ];
        expect(offeredChars(kit2).map(c => c.name))
            .toEqual(['Alpha Kit', 'beta Kit', 'Mike Kit', 'Zulu Kit']);
        expect(defaultChar(kit2)?.id).toBe('kit:130');
        expect(offeredChars(KIT).map(c => c.name))
            .toEqual(['Alpha Kit', 'Zulu Kit']);
    });

    it('picks the ?char override, then the profile, then the default', () => {
        expect(chooseChar(KIT, 'kit:130', 'kit:129')?.id).toBe('kit:130');
        expect(chooseChar(KIT, null, 'kit:130')?.id).toBe('kit:130');
        expect(chooseChar(KIT, null, undefined)?.id).toBe('kit:129');
        // A chär the data no longer has (its plug-in removed): the default.
        expect(chooseChar(KIT, null, 'gone:140')?.id).toBe('kit:129');
        // A hidden chär can still be asked for by id.
        expect(chooseChar(KIT, 'nova:128', null)?.id).toBe('nova:128');
    });

    it('without a flagged chär, the menu\'s first entry', () => {
        const unflagged = KIT.map(c => ({ ...c, isDefault: false }));
        expect(defaultChar(unflagged)?.id).toBe(offeredChars(unflagged)[0].id);
    });
});
