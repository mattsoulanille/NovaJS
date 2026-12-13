/**
 * The bring-your-own-data parse worker's helpers for sprite sheets
 * (docs/byo_data.md, "Load time").
 *
 * A sprite sheet's pixel work — decode the rlëD, pack the sheet, write the
 * PNG, trace a collision hull per frame — is most of what entering a
 * system costs on a cold load, and a scenario like SuperNova Graphics has
 * sheets of up to 1296 frames (96 MB of pixels). The parse worker hands
 * that work (novaparse SpriteSheetJob: the rlëD's bytes, and whether the
 * hulls, the PNG or both are wanted: novaparse sprite_sheet_views.ts) to a
 * few workers running this same bundle with `?sheets`, so a system's ships
 * convert in parallel. The work is a pure function of the bytes (the hulls are
 * simulation state, and come out identical on any thread: novaparse
 * sprite_sheet_job_test.ts).
 *
 * Workers start on the first sheet (a warm load answered from the
 * response cache starts none), one job at a time each. A job whose worker
 * fails is done in the parse worker itself, so a sheet never goes missing
 * for it.
 */
import {
    convertSpriteSheetJob, SpriteSheetConverter, SpriteSheetJob, SpriteSheetPixels,
} from 'novaparse/parsers/sprite_sheet_multi_parse';

/** The query that makes the parse worker's bundle a sheet worker. */
export const SHEET_WORKER_QUERY = 'sheets';

interface Task {
    readonly job: SpriteSheetJob;
    readonly resolve: (pixels: SpriteSheetPixels) => void;
    readonly reject: (error: unknown) => void;
}

type SheetReply = { result: SpriteSheetPixels } | { error: string };

/** How many sheet workers: a few, leaving cores for the game itself. */
export function sheetWorkerCount(hardwareConcurrency: number | undefined): number {
    return Math.max(1, Math.min(4, (hardwareConcurrency || 2) - 2));
}

/**
 * A converter that runs jobs on up to `size` workers loaded from
 * `workerUrl`, or undefined where a worker cannot start workers.
 */
export function makeSheetPool(workerUrl: string, size: number):
    SpriteSheetConverter | undefined {
    if (typeof Worker === 'undefined' || size < 1) {
        return undefined;
    }
    const idle: Worker[] = [];
    const busy = new Map<Worker, Task>();
    const queue: Task[] = [];
    let started = 0;

    const inPlace = (task: Task) => {
        convertSpriteSheetJob(task.job).then(task.resolve, task.reject);
    };
    const retire = (worker: Worker, why: unknown) => {
        const task = busy.get(worker);
        busy.delete(worker);
        worker.terminate();
        started--;
        // A failing pool shrinks (down to none: everything in place).
        size--;
        console.warn('A sprite sheet worker failed; converting here instead:', why);
        if (task) {
            inPlace(task);
        }
        pump();
    };
    const start = (): Worker => {
        const worker = new Worker(workerUrl, { type: 'module' });
        started++;
        worker.onmessage = (event: MessageEvent<SheetReply>) => {
            const task = busy.get(worker);
            busy.delete(worker);
            idle.push(worker);
            if (task) {
                const reply = event.data;
                if ('result' in reply) {
                    task.resolve(reply.result);
                } else {
                    task.reject(new Error(reply.error));
                }
            }
            pump();
        };
        worker.onerror = event => {
            event.preventDefault();
            retire(worker, event.message);
        };
        worker.onmessageerror = () => retire(worker, 'unreadable reply');
        return worker;
    };
    const pump = () => {
        while (queue.length > 0) {
            const worker = idle.pop() ?? (started < size ? startSafely() : undefined);
            if (!worker) {
                if (started === 0) {
                    // No worker at all (none could start, or all failed).
                    for (const task of queue.splice(0)) {
                        inPlace(task);
                    }
                }
                return;
            }
            const task = queue.shift()!;
            busy.set(worker, task);
            // Copied, not transferred: the job stays whole for inPlace.
            worker.postMessage(task.job);
        }
    };
    const startSafely = (): Worker | undefined => {
        try {
            return start();
        } catch (e) {
            console.warn('Could not start a sprite sheet worker:', e);
            size = started;
            return undefined;
        }
    };
    return job => new Promise<SpriteSheetPixels>((resolve, reject) => {
        queue.push({ job, resolve, reject });
        pump();
    });
}

/** A sheet worker's message loop (data_worker_entry.ts under `?sheets`). */
export function serveSheetJobs(scope: {
    onmessage: ((event: MessageEvent<SpriteSheetJob>) => void) | null,
    postMessage(message: SheetReply, transfer: Transferable[]): void,
}) {
    scope.onmessage = event => {
        convertSpriteSheetJob(event.data).then(
            result => scope.postMessage({ result }, result.image ? [result.image] : []),
            e => scope.postMessage({ error: e instanceof Error ? e.message : String(e) }, []));
    };
}
