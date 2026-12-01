import 'jasmine';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import {
    ESCORT_ORDER_LINE_HOLD_MS, ESCORT_ORDER_STRING_TABLE, ESCORT_ORDER_STRINGS,
    EscortOrderEntry, escortOrderChanges, escortOrderMessage,
    escortOrderStrings,
} from './escort_order_message.js';

// Reference "Escort order status lines, escortorders" (2026-11-29): every
// line below was read off the original's status line.
const S = ESCORT_ORDER_STRINGS;

describe('escortOrderMessage', () => {
    it('words each order to every category ("All ships")', () => {
        const all = (command: Parameters<typeof escortOrderMessage>[1]['command'],
            target?: string) => escortOrderMessage(S, { command, target });
        expect(all('attack')).toBe(
            'New escort orders assigned:  All ships will attack.');
        expect(all('attack', 'victim')).toBe(
            'New escort orders assigned:  All ships attacking target.');
        expect(all('defend')).toBe(
            'New escort orders assigned:  All ships defending.');
        expect(all('holdPosition')).toBe(
            'New escort orders assigned:  All ships holding position.');
        expect(all('formation')).toBe(
            'New escort orders assigned:  All ships returning to formation.');
        // NovaJS's own Return To Bay (Alt+C), from the original's unused
        // STR# 2002 154 (GUESS: the original was never seen to print it).
        expect(all('returnToBay')).toBe(
            'New escort orders assigned:  All ships returning to hangar.');
    });

    it('names a panel row\'s category', () => {
        expect(escortOrderMessage(S, { command: 'attack', category: 'medium' }))
            .toBe('New escort orders assigned:  Medium ships will attack.');
        expect(escortOrderMessage(S, { command: 'defend', category: 'medium' }))
            .toBe('New escort orders assigned:  Medium ships defending.');
        expect(escortOrderMessage(S,
            { command: 'holdPosition', category: 'warship' }))
            .toBe('New escort orders assigned:  Warships holding position.');
        expect(escortOrderMessage(S,
            { command: 'formation', category: 'warship' }))
            .toBe('New escort orders assigned:  Warships returning to formation.');
        expect(escortOrderMessage(S,
            { command: 'holdPosition', category: 'fighter' }))
            .toBe('New escort orders assigned:  Fighters holding position.');
        expect(escortOrderMessage(S,
            { command: 'formation', category: 'fighter' }))
            .toBe('New escort orders assigned:  Fighters returning to formation.');
        expect(escortOrderMessage(S,
            { command: 'defend', category: 'freighter' }))
            .toBe('New escort orders assigned:  Freighters defending.');
    });

    it('stays about 4.5 s, not the 8 s of the other lines', () => {
        expect(ESCORT_ORDER_LINE_HOLD_MS).toBe(4500);
    });
});

describe('escortOrderChanges', () => {
    const medium = (command: EscortOrderEntry['command'], target?: string):
        EscortOrderEntry => ({ category: 'medium', command, target });
    const warship = (command: EscortOrderEntry['command']):
        EscortOrderEntry => ({ category: 'warship', command });

    it('is false with no escorts at all', () => {
        expect(escortOrderChanges([], { command: 'defend' })).toBeFalse();
    });

    it('is false for the order everyone is already on', () => {
        // `c` with every escort in Formation printed nothing.
        expect(escortOrderChanges([medium('formation'), warship('formation')],
            { command: 'formation' })).toBeFalse();
    });

    it('is true when any escort it reaches changes', () => {
        expect(escortOrderChanges([medium('formation'), warship('defend')],
            { command: 'formation' })).toBeTrue();
    });

    it('looks only at the panel row\'s category', () => {
        const entries = [medium('defend'), warship('formation')];
        expect(escortOrderChanges(entries,
            { command: 'formation', category: 'warship' })).toBeFalse();
        expect(escortOrderChanges(entries,
            { command: 'formation', category: 'medium' })).toBeTrue();
    });

    it('is false for an attack on the victim they already attack', () => {
        // `e 3 f` on the target the Medium ships were attacking: no line.
        expect(escortOrderChanges([medium('attack', 'disc')],
            { command: 'attack', category: 'medium', target: 'disc' }))
            .toBeFalse();
        expect(escortOrderChanges([medium('attack')],
            { command: 'attack' })).toBeFalse();
    });

    it('is true for an attack on another victim (GUESS)', () => {
        expect(escortOrderChanges([medium('attack', 'disc')],
            { command: 'attack', target: 'other' })).toBeTrue();
        expect(escortOrderChanges([medium('attack')],
            { command: 'attack', target: 'disc' })).toBeTrue();
    });

    it('is false for `f` with nothing targeted while they attack '
        + '(reference fnotarget: no line, they kept their victim)', () => {
        expect(escortOrderChanges([medium('attack', 'disc')],
            { command: 'attack' })).toBeFalse();
        expect(escortOrderChanges(
            [{ category: 'medium', command: 'attack', target: 'disc',
                untargeted: true }], { command: 'attack' })).toBeFalse();
        expect(escortOrderChanges([medium('formation')],
            { command: 'attack' })).toBeTrue();
    });

    it('is false for `f` again on the victim a targeted attack named, '
        + 'also after its disable (reference "Repeated targeted f, '
        + 'refsound": no line, finishing it or moved on)', () => {
            // Finishing the disabled victim.
            expect(escortOrderChanges(
                [{ category: 'medium', command: 'attack', target: 'red',
                    untargeted: true, named: 'red' }],
                { command: 'attack', target: 'red' })).toBeFalse();
            // Moved on to another hostile.
            const movedOn = [{ category: 'medium' as const,
                command: 'attack' as const, target: 'yellow',
                untargeted: true as const, named: 'red' }];
            expect(escortOrderChanges(movedOn,
                { command: 'attack', target: 'red' })).toBeFalse();
            // A new target (refsound: the line) is a change.
            expect(escortOrderChanges(movedOn,
                { command: 'attack', target: 'yellow' })).toBeTrue();
        });

    it('is true for `f` on the ship an untargeted attack is engaging '
        + '(GUESS: a target given is a new order)', () => {
        expect(escortOrderChanges(
            [{ category: 'medium', command: 'attack', target: 'disc',
                untargeted: true }],
            { command: 'attack', target: 'disc' })).toBeTrue();
    });
});

describe('escortOrderStrings', () => {
    it('keeps the stock words for a missing table', () => {
        expect(escortOrderStrings(undefined)).toEqual(S);
    });

    it('reads a plug-in\'s words by index, the lead untrimmed', () => {
        const table: string[] = [];
        table[133] = 'Orders:  ';
        table[135] = 'Gunboats';
        table[157] = 'guarding.';
        table[153] = 'will strike.';
        const strings = escortOrderStrings(table);
        expect(escortOrderMessage(strings,
            { command: 'defend', category: 'medium' }))
            .toBe('Orders:  Gunboats guarding.');
        expect(escortOrderMessage(strings, { command: 'attack' }))
            .toBe('Orders:  All ships will strike.');
    });

    it('matches the stock STR# 2002 (real Nova data)', async () => {
        const gameData = await getIntegrationGameData();
        const table = await gameData.data.StringTable.get(
            ESCORT_ORDER_STRING_TABLE);
        expect(escortOrderStrings(table.strings)).toEqual(S);
    });
});
