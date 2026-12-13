import 'jasmine';
import {
    convertSpriteSheetJob, SpriteSheetJob, SpriteSheetPixels,
} from 'novaparse/parsers/sprite_sheet_multi_parse';
import { encodeRled } from 'novaparse/synthetic/rled';
import { makeSheetPool, serveSheetJobs, sheetWorkerCount } from './sheet_pool.js';

// The parse worker's pool of sprite sheet workers (sheet_pool.ts): jobs
// queue for a few workers, one job each at a time, the answers are the
// same as converting in place, and a worker that fails hands its job back
// to the parse worker instead of losing the sheet.

/** A web Worker stand-in: serveSheetJobs over a structured-clone hop. */
class FakeWorker {
    static instances: FakeWorker[] = [];
    static failNext = 0;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminated = false;
    inFlight = 0;
    maxInFlight = 0;
    private readonly inside: {
        onmessage: ((event: MessageEvent<SpriteSheetJob>) => void) | null,
        postMessage(message: unknown, transfer: Transferable[]): void,
    };

    constructor(readonly url: string, readonly options: WorkerOptions) {
        FakeWorker.instances.push(this);
        const fail = FakeWorker.failNext > 0;
        if (fail) {
            FakeWorker.failNext--;
        }
        this.inside = {
            onmessage: null,
            postMessage: (message, transfer) => {
                const copy = structuredClone(message, { transfer });
                setTimeout(() => {
                    this.inFlight--;
                    this.onmessage?.({ data: copy } as MessageEvent);
                }, 0);
            },
        };
        serveSheetJobs(this.inside);
        if (fail) {
            this.inside.onmessage = () => setTimeout(() => this.onerror?.(
                { message: 'out of memory', preventDefault() { } } as ErrorEvent), 0);
        }
    }

    postMessage(job: SpriteSheetJob) {
        this.inFlight++;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        const copy = structuredClone(job);
        setTimeout(() => this.inside.onmessage?.({ data: copy } as MessageEvent), 0);
    }

    terminate() {
        this.terminated = true;
    }
}

function job(index: number, want = { hulls: true, image: true }): SpriteSheetJob {
    // A 3x2 frame pair with a different solid colour per job.
    const colour = 0x0400 * (index % 31 + 1);
    const frame = { width: 3, height: 2, pixels: [colour, colour, -1, -1, colour, colour] };
    const bytes = new Uint8Array(encodeRled([frame, frame]));
    return { globalID: `test:${index}`, rled: bytes.buffer, want };
}

describe('the sprite sheet worker pool', () => {
    const realWorker = (globalThis as { Worker?: unknown }).Worker;

    beforeEach(() => {
        FakeWorker.instances = [];
        FakeWorker.failNext = 0;
        (globalThis as { Worker?: unknown }).Worker = FakeWorker;
        spyOn(console, 'warn');
    });

    afterEach(() => {
        (globalThis as { Worker?: unknown }).Worker = realWorker;
    });

    it('converts on at most `size` workers, one job each, as in place', async () => {
        const pool = makeSheetPool('/byo_data_worker_bundle.js?sheets', 3)!;
        const jobs = Array.from({ length: 10 }, (_, i) => job(i));
        const results = await Promise.all(jobs.map(j => pool(j)));
        expect(FakeWorker.instances.length).toBe(3);
        expect(FakeWorker.instances.every(w => w.maxInFlight === 1)).toBeTrue();
        expect(FakeWorker.instances[0].url).toBe('/byo_data_worker_bundle.js?sheets');
        expect(FakeWorker.instances[0].options).toEqual({ type: 'module' });
        for (let i = 0; i < jobs.length; i++) {
            const expected: SpriteSheetPixels = await convertSpriteSheetJob(job(i));
            expect(results[i].hulls).withContext(String(i)).toEqual(expected.hulls);
            expect(results[i].frames).withContext(String(i)).toEqual(expected.frames);
            expect(new Uint8Array(results[i].image!)).withContext(String(i))
                .toEqual(new Uint8Array(expected.image!));
        }
    });

    it('answers a hulls-only job without an image (none encoded, none transferred)', async () => {
        const pool = makeSheetPool('/w.js?sheets', 1)!;
        const result = await pool(job(2, { hulls: true, image: false }));
        expect(result.image).toBeUndefined();
        expect(result.hulls).toEqual((await convertSpriteSheetJob(job(2))).hulls);
        expect(result.frames).toEqual((await convertSpriteSheetJob(job(2))).frames);
    });

    it('starts no worker until a sheet is asked for', () => {
        makeSheetPool('/w.js?sheets', 4);
        expect(FakeWorker.instances.length).toBe(0);
    });

    it('converts a failed worker\'s job in place, and shrinks', async () => {
        FakeWorker.failNext = 1;
        const pool = makeSheetPool('/w.js?sheets', 2)!;
        const results = await Promise.all([0, 1, 2, 3].map(i => pool(job(i))));
        const expected = await convertSpriteSheetJob(job(0));
        expect(results[0].hulls).toEqual(expected.hulls);
        expect(results.every(r => r.image!.byteLength > 0)).toBeTrue();
        expect(FakeWorker.instances.filter(w => w.terminated).length).toBe(1);
        expect(console.warn).toHaveBeenCalled();
    });

    it('converts everything in place when no worker can start', async () => {
        (globalThis as { Worker?: unknown }).Worker = class {
            constructor() {
                throw new Error('no nested workers');
            }
        };
        const pool = makeSheetPool('/w.js?sheets', 2)!;
        const result = await pool(job(5));
        expect(result.hulls).toEqual((await convertSpriteSheetJob(job(5))).hulls);
    });

    it('is undefined where there are no workers', () => {
        (globalThis as { Worker?: unknown }).Worker = undefined;
        expect(makeSheetPool('/w.js?sheets', 2)).toBeUndefined();
    });

    it('leaves cores for the game', () => {
        expect(sheetWorkerCount(undefined)).toBe(1);
        expect(sheetWorkerCount(4)).toBe(2);
        expect(sheetWorkerCount(8)).toBe(4);
        expect(sheetWorkerCount(16)).toBe(4);
    });
});
