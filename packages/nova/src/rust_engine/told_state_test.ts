import 'jasmine';
import type { EntityFrame } from '../communication/simulation_frame.js';
import { ToldState } from './told_state.js';

const none: Pick<EntityFrame, 'added' | 'changed' | 'removed'> = { added: [], changed: [], removed: [] };
const entity = (components: Record<string, unknown>, name?: string) =>
    ({ ...name === undefined ? {} : { name }, components: Object.entries(components) });

describe('what the display has been told', () => {
    let told: ToldState;
    beforeEach(() => {
        told = new ToldState();
        told.note({ ...none, added: [
            ['a', entity({ Armor: { current: 5, max: 9 }, Cargo: [], Target: { target: undefined } }, 'Wren')],
            ['b', entity({ Armor: { current: 1, max: 1 } })]] });
    });

    it('follows the changes', () => {
        told.note({ added: [['c', entity({})]], removed: ['b'], changed: [
            ['a', { name: 'Gannet', changed: [['Cargo', [['food', 3]]]], removed: ['Armor'] }]] });
        expect(told.uuids()).toEqual(['a', 'c']);
        expect(told.changesTo([
            ['a', entity({ Cargo: [['food', 3]], Target: {} }, 'Gannet')], ['c', entity({})]])).toEqual(none);
    });

    it('is no place for a change of what is not there', () => {
        expect(() => told.note({ ...none, changed: [['x', { changed: [], removed: [] }]] })).toThrowError(/x/);
    });

    it('makes changes of a state that is told anew', () => {
        const all: [string, ReturnType<typeof entity>][] = [
            ['c', entity({ Cargo: [] })],
            // (undefined and left out, 0 and -0 are the same in JSON.)
            ['a', entity({ Armor: { current: 4, max: 9 }, Target: {}, Fuel: -0 }, 'Wren')]];
        expect(told.changesTo(all)).toEqual({
            added: [all[0]!], removed: ['b'],
            changed: [['a', { changed: [['Armor', { current: 4, max: 9 }], ['Fuel', -0]], removed: ['Cargo'] }]],
        });
        expect(told.changesTo([all[0]!, ['a', entity({ Armor: { max: 9, current: 4 }, Target: {}, Fuel: 0 }, 'Wren')]]))
            .toEqual(none);
    });

    it('leaves out what a frame repeats', () => {
        expect(told.unlike({ added: [], removed: ['b'], changed: [
            ['a', { name: 'Wren', changed: [['Armor', { current: 5, max: 9 }], ['Cargo', [['food', 1]]]], removed: [] }],
            ['b', { changed: [['Armor', { current: 1, max: 1 }]], removed: [] }]] }))
            .toEqual({ added: [], removed: ['b'], changed: [['a', { changed: [['Cargo', [['food', 1]]]], removed: [] }]] });
    });

    it('is empty for a display that starts over', () => {
        told.clear();
        expect(told.uuids()).toEqual([]);
        expect(told.changesTo([['b', entity({})]])).toEqual({ ...none, added: [['b', entity({})]] });
    });
});
