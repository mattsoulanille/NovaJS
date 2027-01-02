import 'jasmine';
import { Either, isRight } from 'fp-ts/lib/Either.js';
import { quickStat, Stat, stat } from '../nova_plugin/core/index.js';
import { quickWeaponsState, WeaponsState } from '../nova_plugin/ship/index.js';

const full = { current: 10.125, recharge: 2, max: 30, min: 0 };
const armed = [
    ['nova:128', { count: 2, firing: true, fireGroup: 'primary', reach: 400, lastFired: 1016.5 }],
    ['nova:131', { count: 1, firing: false, target: 'b', turreted: true, ammoOutfits: ['nova:140'] }],
];

describe('the quick decoders', () => {
    const refused = [undefined, null, 3, 'text', {}, [], [1], [[]], [['a']], [['a', {}]], [[1, { count: 1, firing: true }]],
        { ...full, max: '30' }, { current: 1, recharge: 1, max: 1 }, [['a', { count: 1, firing: true, reach: 'far' }]],
        [['a', { count: 1, firing: true, ammoOutfits: [1] }]], [['a', { count: 1 }]],
        Object.assign([], full), [['a', { count: 1, firing: true, ammoOutfits: new Array(1) }]]];

    const cases: [string, { decode(encoded: unknown): Either<unknown, unknown> }, (encoded: unknown) => unknown, unknown[]][] = [
        ['a Stat', stat, quickStat, [full, { ...full, current: NaN, more: 1 }, new Stat(full)]],
        ['the weapons', WeaponsState, quickWeaponsState, [[], armed, [...armed, armed[0]],
            [['a', { count: 0, firing: false, target: undefined, unknown: 1 }, 'more']]]],
    ];
    for (const [name, codec, quick, good] of cases) {
        it(`give what the codec does for ${name}`, () => {
            for (const encoded of good) {
                const decoded = codec.decode(encoded);
                expect(isRight(decoded) && decoded.right).toEqual(quick(encoded));
                expect(quick(encoded)).toBeDefined();
            }
            for (const encoded of refused) {
                // (What one of them leaves to the codec is never wrong.)
                const decoded = codec.decode(encoded), got = quick(encoded);
                if (got === undefined) { continue; }
                expect(isRight(decoded) && decoded.right).withContext(JSON.stringify(encoded)).toEqual(got);
            }
            expect(quick({ count: 1 })).toBeUndefined();
        });
    }
});
