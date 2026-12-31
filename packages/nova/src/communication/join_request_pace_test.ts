import 'jasmine';
import { JoinRequestPace } from './rollback_messages.js';

describe('JoinRequestPace', () => {
    let now: number;

    beforeEach(() => {
        now = 10_000;
        spyOn(performance, 'now').and.callFake(() => now);
    });

    /** How many requests go out in `ms`, asked for every 10 ms. */
    function sent(pace: JoinRequestPace, ms: number) {
        let count = 0;
        for (const end = now + ms; now < end; now += 10) {
            if (pace.wait === 0) {
                pace.note();
                count++;
            }
        }
        return count;
    }

    it('lets the first four through at once', () => {
        const pace = new JoinRequestPace();
        for (let i = 0; i < 4; i++) {
            expect(pace.wait).toBe(0);
            pace.note();
        }
        expect(pace.wait).toBe(500);
    });

    it('holds a flapping connection to two a second after that', () => {
        expect(sent(new JoinRequestPace(), 10_000)).toBe(4 + 19);
    });

    it('lets four through at once again after a quiet while', () => {
        const pace = new JoinRequestPace();
        sent(pace, 5_000);
        now += 2_000;
        expect(sent(pace, 10)).toBe(1);
        for (let i = 0; i < 3; i++) {
            expect(pace.wait).toBe(0);
            pace.note();
        }
        expect(pace.wait).toBeGreaterThan(0);
    });
});
