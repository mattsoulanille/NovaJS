import 'jasmine';
import { bombExplodedMessage } from './bomb_display_plugin.js';

/** Reference "Paint, bombs, the nonlethal bomb and the IFF scrambler", wave
 * 55, runs bomb and fizz: the two lines as read on the status line. */
describe('bombExplodedMessage', () => {
    const named = (name: string, lcName = '', lcPlural = '') =>
        ({ name, lcName, lcPlural });

    it('prints the measured lines', () => {
        expect(bombExplodedMessage(named('Bomb', 'Bomb', 'Bomb'), 1))
            .toBe('Your Bomb has exploded!');
        expect(bombExplodedMessage(
            named('Fizz Bomb', 'Fizz Bomb', 'Fizz Bomb'), 20))
            .toBe('Your Fizz Bomb have exploded!');
    });

    it('takes the lower-case name or its plural, else the name (GUESS)', () => {
        const reactor = named('Thorium Reactor - bomb', 'thorium reactor',
            'thorium reactors');
        expect(bombExplodedMessage(reactor, 1))
            .toBe('Your thorium reactor has exploded!');
        expect(bombExplodedMessage(reactor, 2))
            .toBe('Your thorium reactors have exploded!');
        expect(bombExplodedMessage(named('Bureau Bomb Outfit; plot'), 1))
            .toBe('Your Bureau Bomb Outfit has exploded!');
    });
});
