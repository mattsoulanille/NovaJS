import 'jasmine';
import { DEFAULT_SLICE_BUDGET_MS, FrameBudget, nextFrame } from './frame_slice.js';

describe('FrameBudget', () => {
    it('stays within budget without yielding until elapsed >= budgetMs', async () => {
        let clock = 100;
        let frameYields = 0;
        const budget = new FrameBudget(6, {
            now: () => clock,
            yieldFrame: async () => {
                frameYields++;
                clock += 16;
            },
        });

        expect(budget.budgetMs).toBe(6);
        expect(budget.elapsed()).toBe(0);
        expect(budget.overBudget()).toBeFalse();

        clock += 5.9;
        expect(await budget.yieldIfOver()).toBeFalse();
        expect(frameYields).toBe(0);
        expect(budget.yields).toBe(0);

        clock += 0.2; // elapsed = 6.1 >= 6
        expect(budget.overBudget()).toBeTrue();
        expect(await budget.yieldIfOver()).toBeTrue();
        expect(frameYields).toBe(1);
        expect(budget.yields).toBe(1);
        // Slice timer resets after resuming from the yield.
        expect(budget.elapsed()).toBe(0);

        clock += 3;
        expect(await budget.yieldIfOver()).toBeFalse();
        expect(frameYields).toBe(1);

        clock += 3;
        expect(await budget.yieldIfOver()).toBeTrue();
        expect(frameYields).toBe(2);
    });

    it('reset() restarts the slice clock without yielding', async () => {
        let clock = 0;
        let frameYields = 0;
        const budget = new FrameBudget(5, {
            now: () => clock,
            yieldFrame: async () => { frameYields++; },
        });

        clock = 10;
        expect(budget.overBudget()).toBeTrue();
        budget.reset();
        expect(budget.elapsed()).toBe(0);
        expect(await budget.yieldIfOver()).toBeFalse();
        expect(frameYields).toBe(0);
    });

    it('invokes onResume after each yield and propagates aborts', async () => {
        let clock = 0;
        let alive = true;
        let resumes = 0;
        const budget = new FrameBudget(4, {
            now: () => clock,
            yieldFrame: async () => { clock += 16; },
            onResume: () => {
                resumes++;
                if (!alive) {
                    throw new Error('session ended');
                }
            },
        });

        clock += 5;
        expect(await budget.yieldIfOver()).toBeTrue();
        expect(resumes).toBe(1);

        alive = false;
        clock += 5;
        await expectAsync(budget.yieldIfOver()).toBeRejectedWithError('session ended');
        expect(resumes).toBe(2);
    });

    it('yieldNow() yields unconditionally and calls onResume', async () => {
        let clock = 0;
        let yields = 0;
        const budget = new FrameBudget(100, {
            now: () => clock,
            yieldFrame: async () => {
                yields++;
                clock += 16;
            },
        });

        await budget.yieldNow();
        expect(yields).toBe(1);
        expect(budget.yields).toBe(1);
        expect(budget.elapsed()).toBe(0);
    });

    it('uses a sensible positive default budget and nextFrame resolves in Node', async () => {
        expect(DEFAULT_SLICE_BUDGET_MS).toBeGreaterThan(0);
        expect(DEFAULT_SLICE_BUDGET_MS).toBeLessThan(16);
        await expectAsync(nextFrame()).toBeResolved();
    });
});
