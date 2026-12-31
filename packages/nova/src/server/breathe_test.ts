import 'jasmine';
import { makeBreather } from './breathe.js';

function busy(ms: number) {
    const until = performance.now() + ms;
    while (performance.now() < until) { /* As a long loop is. */ }
}

describe('a breather', () => {
    it('lets others have their turn in long work, again and again', async () => {
        let turns = 0;
        const other = setInterval(() => { turns++; }, 0);
        try {
            const breathe = makeBreather();
            for (let i = 0; i < 60; i++) {
                busy(1);
                await breathe();
            }
        } finally {
            clearInterval(other);
        }
        // (At most one for each 2 ms; without it none.)
        expect(turns).toBeGreaterThan(5);
    });

    it('costs no turn where little is done', () => {
        const breathe = makeBreather(10_000);
        for (let i = 0; i < 100; i++) {
            expect(breathe()).toBeUndefined();
        }
    });
});
