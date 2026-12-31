import 'jasmine';
import { keptPromise } from './kept_promise.js';

describe('a kept promise', () => {
    it('is made at the first asking, once', async () => {
        let times = 0;
        const get = keptPromise(async () => ++times);
        expect(times).toBe(0);
        expect(await Promise.all([get(), get()])).toEqual([1, 1]);
        expect(await get()).toBe(1);
    });

    it('is made anew after a failure, which all who waited are told', async () => {
        let times = 0;
        const get = keptPromise(async () => {
            if (++times === 1) {
                throw new Error('not now');
            }
            return times;
        });
        const [one, two] = [get(), get()];
        await expectAsync(one).toBeRejectedWithError('not now');
        await expectAsync(two).toBeRejectedWithError('not now');
        expect(await get()).toBe(2);
    });
});
