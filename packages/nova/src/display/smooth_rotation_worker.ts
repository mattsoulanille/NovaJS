/**
 * The smooth-rotation worker (bundled as smooth_rotation_worker_bundle.js,
 * served beside the browser bundle): keeps the sprite sheets it is sent
 * and computes heading gaps (smooth_rotation_job.ts) one at a time, so
 * the optical flow never runs on the main thread.
 *
 * Messages in (smooth_rotation.ts SmoothRotationWorkerClient):
 *  - {kind: 'sheet', id, bitmap, rects}: an ImageBitmap of a sheet and
 *    its frame rects; read back to pixels once.
 *  - {kind: 'job', id, job}: compute; answered {kind: 'done', id, result}
 *    (pixel buffers transferred) or {kind: 'failed', id, error}.
 *  - {kind: 'forget', ids}: drop sheets no queued work needs.
 * On start it posts {kind: 'ready', supported}: false when this browser's
 * workers cannot read pixels (no OffscreenCanvas).
 */
import { computeGapJob, GapJob, SheetPixels } from "./smooth_rotation_job.js";
import { PixelRect } from "./rotation_flow.js";

interface WorkerScope {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    onmessage: ((event: MessageEvent) => void) | null;
}
const scope = self as unknown as WorkerScope;

const sheets = new Map<string, SheetPixels>();
const supported = typeof OffscreenCanvas !== 'undefined';

function readBitmap(bitmap: ImageBitmap): Uint8ClampedArray {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
        throw new Error('no 2d context');
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

scope.onmessage = (event: MessageEvent) => {
    const message = event.data as
        | { kind: 'sheet', id: string, bitmap: ImageBitmap, rects: PixelRect[] }
        | { kind: 'job', id: number, job: GapJob }
        | { kind: 'forget', ids: string[] };
    if (message.kind === 'sheet') {
        try {
            const { width, height } = message.bitmap;
            sheets.set(message.id, {
                image: { width, height, data: readBitmap(message.bitmap) },
                rects: message.rects,
            });
        } catch (e) {
            console.warn(`smooth rotation: could not read sheet ${message.id}`, e);
        }
    } else if (message.kind === 'job') {
        try {
            const result = computeGapJob(message.job, sheets);
            const transfer: Transferable[] = [];
            for (const layer of result.layers) {
                for (const entry of layer.entries) {
                    transfer.push(entry.pixels.buffer);
                }
            }
            scope.postMessage({ kind: 'done', id: message.id, result },
                transfer);
        } catch (e) {
            scope.postMessage({
                kind: 'failed', id: message.id, error: String(e),
            });
        }
    } else if (message.kind === 'forget') {
        for (const id of message.ids) {
            sheets.delete(id);
        }
    }
};

scope.postMessage({ kind: 'ready', supported });
