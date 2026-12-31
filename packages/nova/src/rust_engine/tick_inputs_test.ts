import 'jasmine';
import { Random } from 'nova_ecs/plugins/random_plugin';
import { wireSnapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { World } from 'nova_ecs/world';
import type { InputRecord } from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { TickInputs } from './tick_inputs.js';

const CAPACITY = 8;

/** The standard core and, beside it, what an engine's wrapper keeps of the
 * same calls. */
class Both {
    readonly kept = new TickInputs();
    constructor(readonly core: TypeScriptCore, private readonly world: World) { }

    private get inputs() {
        const rollback: object = Reflect.get(this.core, 'rollback');
        return Reflect.get(rollback, 'inputs') as Map<number, InputRecord[]>;
    }

    /** As RollbackSimulation.futureInputs has it (#506). */
    private standard() {
        return [...this.inputs].filter(([tick]) => tick > this.core.tick)
            .sort(([a], [b]) => a - b).map(([, inputs]) => inputs);
    }

    /** Both have the very same arrays; which. */
    compare(what: string) {
        const ours = this.kept.futureInputs(this.core.tick), standard = this.standard();
        expect(ours).withContext(what).toEqual(standard);
        expect(ours.every((list, i) => list === standard[i])).withContext(what).toBeTrue();
        const ticks = [...this.inputs.keys()];
        for (let tick = 0; tick <= Math.max(this.core.tick, ...ticks) + 1; tick++) {
            expect(this.kept.get(tick)).withContext(`${what}: tick ${tick}`)
                .toBe(this.core.getInputs(tick));
        }
        return ours;
    }

    set(tick: number, records: InputRecord[]) {
        this.core.setInputs(tick, records);
        this.kept.set(tick, records);
    }

    step(count = 1) {
        for (let i = 0; i < count; i++) {
            this.core.step();
            this.kept.ringFrom(this.core.earliestTick);
        }
    }

    rollbackTo(tick: number) {
        const steps = this.core.tick - tick;
        try {
            const done = this.core.rollbackTo(tick);
            // (To the present tick, it plays nothing and keeps no state.)
            if (done && steps > 0) {
                this.kept.ringFrom(this.core.earliestTick);
            }
            return done;
        } catch (refusal) {
            if (this.core.tick > tick) {
                this.kept.ringFrom(this.core.earliestTick);
            }
            throw refusal;
        }
    }

    rewindTo(tick: number) {
        const done = this.core.rewindTo(tick);
        if (done) {
            this.kept.rewoundTo(tick);
        }
        return done;
    }

    /** The latest state that the standard core keeps. */
    private get latestState() {
        const rollback: object = Reflect.get(this.core, 'rollback');
        return (Reflect.get(rollback, 'snapshots') as { tick: number }[]).at(-1)?.tick;
    }

    /** `meanwhile`: what the host does each time that it lets other work in. */
    async fastForward(tick: number, yieldEvery?: number, meanwhile?: () => void) {
        let told = this.latestState;
        const tell = () => {
            if (this.latestState !== told) {
                told = this.latestState;
                this.kept.ringFrom(this.core.earliestTick);
            }
        };
        const { setTimeout } = globalThis;
        globalThis.setTimeout = ((resolve: () => void) => {
            tell();
            meanwhile?.();
            setImmediate(resolve);
        }) as unknown as typeof setTimeout;
        try {
            await this.core.fastForward(tick, yieldEvery);
        } finally {
            globalThis.setTimeout = setTimeout;
        }
        tell();
    }

    restoreGenesis() {
        this.core.restoreGenesis();
        this.kept.clear();
    }

    /** From the state that it is in, as a server's would come. */
    restoreBaseline() {
        this.core.restoreBaseline(wireSnapshotWorld(this.world));
        this.kept.clear();
    }
}

async function makeBoth() {
    const gameData = await getSyntheticGameData();
    const world = await makeSystem('nova:128', gameData, 'worker');
    return new Both(new TypeScriptCore(world, gameData, {
        capacity: CAPACITY, packProjectiles: true,
        listener: { wantsEvents: () => false, event() { }, died() { }, checkpoint() { } },
    }), world);
}

let seq = 0;
const record = (tick: number, peerId = 'a'): InputRecord =>
    ({ peerId, tick, seq: seq++, inputs: [] });

describe('TickInputs', () => {
    it('gives the inputs of several ticks to come in their order, a list for each', async () => {
        const both = await makeBoth();
        both.step(5);
        const seven = [record(7), record(7, 'b')], nine = [record(9)], twenty = [record(20)];
        both.set(20, twenty);
        both.set(7, seven);
        both.set(9, nine);
        expect(both.compare('three ticks')).toEqual([seven, nine, twenty]);
        both.step(2);
        expect(both.compare('one of them played')).toEqual([nine, twenty]);
        // (What the host leaves when it takes a record out.)
        both.set(9, []);
        expect(both.compare('emptied')).toEqual([[], twenty]);
    });

    it('is as the standard core after an input that comes late, and the rollback for it', async () => {
        const both = await makeBoth();
        both.step(10);
        const next = [record(12)], late = [record(8)];
        both.set(12, next);
        both.set(8, late);
        expect(both.compare('late')).toEqual([next]);
        expect(both.rollbackTo(7)).toBeTrue();
        expect(both.compare('rolled back')).toEqual([next]);
        expect(both.kept.get(8)).toBe(late);
        // Too late for any state: it is there until the next is kept.
        both.set(2, [record(2)]);
        both.compare('too late');
        expect(both.rollbackTo(1)).toBeFalse();
        both.compare('refused');
        both.step(CAPACITY);
        expect(both.compare('all played')).toEqual([]);
        expect(both.kept.get(8)).toBeUndefined();
    });

    it('has what comes after a resync alone', async () => {
        const both = await makeBoth();
        both.step(10);
        both.set(12, [record(12)]);
        both.restoreGenesis();
        expect(both.compare('genesis')).toEqual([]);
        const log = [3, 9, 30].map(tick => [record(tick)]);
        log.forEach(records => both.set(records[0].tick, records));
        await both.fastForward(20);
        expect(both.compare('caught up')).toEqual([log[2]]);
        both.restoreBaseline();
        expect(both.compare('baseline')).toEqual([]);
        both.set(25, log[0]);
        both.set(23, log[1]);
        both.step();
        expect(both.compare('after it')).toEqual([log[1], log[0]]);
        expect(both.rewindTo(20)).toBeTrue();
        expect(both.compare('gone back for good')).toEqual([]);
    });

    it('is as the standard core whenever a fast forward lets the host look', async () => {
        const both = await makeBoth();
        both.step(10);
        for (let tick = 1; tick <= 50; tick++) {
            both.set(tick, [record(tick)]);
        }
        const lengths: number[] = [];
        await both.fastForward(40, 2, () => {
            const { tick } = both.core;
            lengths.push(both.compare(`at ${tick}`).length);
            // One that comes too late, and one that is in time.
            both.set(tick - CAPACITY, [record(tick - CAPACITY)]);
            both.set(tick + 1, [record(tick + 1), record(tick + 1, 'b')]);
            both.compare(`at ${tick}, with two more`);
        });
        expect(lengths.length).toBe(15);
        expect(lengths[0]).toBe(38);
        both.compare('done');
    });

    it('keeps all after the tick at which a refused rollback stays', async () => {
        // (The standard core refuses nothing. One that throws as it applies a
        // record stays likewise, at the tick before.)
        for (const from of [13, 15, 17]) {
            const both = await makeBoth();
            let refuse = false;
            const refused: InputRecord = {
                ...record(16), get inputs() {
                    if (refuse) {
                        throw new Error('refused');
                    }
                    return [];
                },
            };
            const lists = [[record(14)], [refused], [record(18)], [record(20)], [record(23)]];
            lists.forEach(records => both.set(records[0].tick, records));
            both.step(20);
            expect(both.compare('played')).toEqual([lists[4]]);
            refuse = true;
            if (from === 17) {
                // (It is not played again, so nothing is refused.)
                expect(both.rollbackTo(from)).toBeTrue();
                refuse = false;
                expect(both.compare('not refused')).toEqual([lists[4]]);
                continue;
            }
            expect(() => both.rollbackTo(from)).toThrowError('refused');
            refuse = false;
            expect(both.core.tick).toBe(15);
            expect(both.compare('refused')).toEqual(lists.slice(1));
        }
    });

    it('is as the standard core through any order of calls', async () => {
        const both = await makeBoth();
        const random = new Random(506);
        const met = new Map<string, number>();
        for (let i = 0; i < 1500; i++) {
            const { tick } = both.core;
            const what = ['set', 'set', 'set', 'step', 'step', 'step', 'rollbackTo',
                'rollbackTo', 'rewindTo', 'fastForward', 'restore'][random.below(11)];
            if (what === 'set') {
                const at = Math.max(1, tick + random.below(24) - 12);
                both.set(at, random.below(6) === 0 ? []
                    : [...both.core.getInputs(at) ?? [], record(at)]);
            } else if (what === 'step') {
                both.step(1 + random.below(3));
            } else if (what === 'rollbackTo') {
                both.rollbackTo(Math.max(0, tick - random.below(10)));
            } else if (what === 'rewindTo') {
                both.rewindTo(Math.max(0, tick - random.below(10)));
            } else if (what === 'fastForward') {
                await both.fastForward(tick + random.below(12), 1 + random.below(4), () => {
                    const at = Math.max(1, both.core.tick + random.below(24) - 12);
                    both.set(at, [...both.core.getInputs(at) ?? [], record(at)]);
                    both.compare(`call ${i}, in a fast forward`);
                });
            } else if (random.below(6) === 0) {
                random.below(2) ? both.restoreGenesis() : both.restoreBaseline();
            }
            const { length } = both.compare(`call ${i}, ${what}`);
            met.set(what, Math.max(met.get(what) ?? 0, length));
        }
        // (Several ticks to come at once, and after every kind of call.)
        expect([...met.values()].every(most => most > 1)).withContext(JSON.stringify([...met])).toBeTrue();
    }, 60_000);
});
