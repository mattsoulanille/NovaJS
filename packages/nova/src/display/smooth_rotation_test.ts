import 'jasmine';
import * as PIXI from 'pixi.js';
import { AnimationImage, getDefaultAnimationImage } from 'novadatainterface/animation';
import {
    SMOOTH_ROTATION_BUDGET_BYTES, smoothHeading, SmoothLayerSource,
    SmoothRotationBackend, SmoothRotationScheduler, smoothRotationGroupFor,
    subStepsPerGap,
} from './smooth_rotation.js';
import { GapJob, GapResult } from './smooth_rotation_job.js';

const TWO_PI = 2 * Math.PI;
const DEG = Math.PI / 180;

function image(id: string, framesPer: number): AnimationImage {
    return {
        ...getDefaultAnimationImage(), id,
        frames: { normal: { start: 0, length: framesPer } },
    };
}

function layer(name: string, id: string, framesPer: number, frames = framesPer,
    size = 8, resolution = 1): SmoothLayerSource {
    const textures = [];
    // As the game's sheets: loaded from a URL without @2x, resolution 1;
    // `size` x `size` frames (pixels at resolution 1).
    const px = size * resolution;
    const base = PIXI.BaseTexture.fromBuffer(new Uint8Array(px * px * 4),
        px, px, { resolution });
    for (let i = 0; i < frames; i++) {
        textures.push(new PIXI.Texture(base,
            new PIXI.Rectangle(0, 0, size, size)));
    }
    return { name, image: image(id, framesPer), textures };
}

/** A backend that answers jobs when told to, recording their order. */
class FakeBackend implements SmoothRotationBackend {
    readonly ready = Promise.resolve(true);
    readonly jobs: GapJob[] = [];
    readonly sheets: string[] = [];
    readonly forgotten: string[] = [];
    private pending: Array<() => void> = [];
    async loadSheet(source: SmoothLayerSource) {
        this.sheets.push(source.image.id);
    }
    run(job: GapJob): Promise<GapResult> {
        this.jobs.push(job);
        return new Promise(resolve => this.pending.push(() => resolve({
            layers: job.layers.map(l => ({
                name: l.name,
                entries: l.starts.map(start => ({
                    start, frameWidth: 8, frameHeight: 8,
                    rect: { x: 2, y: 1, width: 3, height: 4 },
                    pixels: new Uint8Array(3 * 4 * 4 * (job.steps - 1)),
                })),
            })),
        })));
    }
    forget(ids: string[]) {
        this.forgotten.push(...ids);
    }
    /** Finishes the job in flight; resolves once the scheduler moved on. */
    async answer() {
        const next = this.pending.shift();
        next?.();
        for (let i = 0; i < 20; i++) {
            await Promise.resolve();
        }
    }
}

async function settle() {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
}

describe('smooth_rotation', () => {
    describe('subStepsPerGap', () => {
        it('cuts gaps about 2.5 degrees apart', () => {
            expect(subStepsPerGap(36)).toBe(4);   // 10 deg -> 2.5
            expect(subStepsPerGap(64)).toBe(2);   // 5.6 deg -> 2.8
            expect(subStepsPerGap(72)).toBe(2);
            expect(subStepsPerGap(144)).toBe(1);  // already 2.5 deg
        });

        it('leaves sheets with few frames a turn alone', () => {
            expect(subStepsPerGap(16)).toBe(1);
            expect(subStepsPerGap(1)).toBe(1);
        });
    });

    describe('smoothHeading', () => {
        it('shows a frame on its own heading', () => {
            expect(smoothHeading(0, 36, 4)).toEqual({ gap: 0, sub: 0 });
            expect(smoothHeading(70 * DEG, 36, 4)).toEqual({ gap: 7, sub: 0 });
        });

        it('picks the nearest in-between', () => {
            expect(smoothHeading(72.4 * DEG, 36, 4)).toEqual({ gap: 7, sub: 1 });
            expect(smoothHeading(75 * DEG, 36, 4)).toEqual({ gap: 7, sub: 2 });
            expect(smoothHeading(77.6 * DEG, 36, 4)).toEqual({ gap: 7, sub: 3 });
            // Past the last in-between: the next frame itself.
            expect(smoothHeading(79 * DEG, 36, 4)).toEqual({ gap: 8, sub: 0 });
        });

        it('wraps at a full turn and below zero', () => {
            expect(smoothHeading(TWO_PI - 0.5 * DEG, 36, 4))
                .toEqual({ gap: 0, sub: 0 });
            expect(smoothHeading(-2.5 * DEG, 36, 4))
                .toEqual({ gap: 35, sub: 3 });
            expect(smoothHeading(TWO_PI + 2.5 * DEG, 36, 4))
                .toEqual({ gap: 0, sub: 1 });
        });

        it('agrees with the snap when there are no in-betweens', () => {
            expect(smoothHeading(14 * DEG, 36, 1)).toEqual({ gap: 1, sub: 0 });
            expect(smoothHeading(16 * DEG, 36, 1)).toEqual({ gap: 2, sub: 0 });
        });
    });

    describe('smoothRotationGroupFor', () => {
        it('groups a ship\'s layers on the hull\'s frames', () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const layers = [layer('baseImage', 'b', 36, 108),
                layer('glowImage', 'g', 36, 108, 16)];
            const group = smoothRotationGroupFor(scheduler, layers)!;
            expect(group.framesPer).toBe(36);
            expect(group.steps).toBe(4);
            expect(group.flowLayer).toBe(layers[0]);
            // Shared by every graphic of the same sheets.
            expect(smoothRotationGroupFor(scheduler, layers)).toBe(group);
        });

        it("keeps a cycling ship's 'nearer' in-betweens apart from the "
            + 'blended ones, and tells the backend', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const layers = [layer('baseImage', 'b', 36, 108)];
            const blended = smoothRotationGroupFor(scheduler, layers)!;
            const nearer = smoothRotationGroupFor(scheduler, layers,
                { sources: 'nearer' })!;
            expect(blended.sources).toBe('both');
            expect(nearer.sources).toBe('nearer');
            expect(nearer).not.toBe(blended);
            expect(smoothRotationGroupFor(scheduler, layers,
                { sources: 'nearer' })).toBe(nearer);
            blended.texture('baseImage', 0, 0, 1);
            await settle();
            // A blended group's job is what it always was (no field).
            expect('sources' in backend.jobs[0]).toBe(false);

            const other = new FakeBackend();
            smoothRotationGroupFor(new SmoothRotationScheduler(other, () => 0),
                layers, { sources: 'nearer' })!.texture('baseImage', 0, 0, 1);
            await settle();
            expect(other.jobs[0].sources).toBe('nearer');
        });

        it('refuses layers whose sets disagree, and few-frame sheets', () => {
            const scheduler = new SmoothRotationScheduler(new FakeBackend(),
                () => 0);
            expect(smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 36), layer('glowImage', 'g', 64),
            ])).toBeUndefined();
            expect(smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 36, 50),
            ])).toBeUndefined();
            expect(smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 16),
            ])).toBeUndefined();
        });

        it('refuses a sheet PIXI holds at another resolution than 1', () => {
            const scheduler = new SmoothRotationScheduler(new FakeBackend(),
                () => 0);
            expect(smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 36),
                layer('glowImage', 'g', 36, 36, 8, 2),
            ])).toBeUndefined();
        });
    });

    describe('SmoothRotationGroup + scheduler', () => {
        it('computes the drawn gap first, then the rest nearest first', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const group = smoothRotationGroupFor(scheduler,
                [layer('baseImage', 'b', 36)])!;
            expect(group.texture('baseImage', 0, 10, 2)).toBeUndefined();
            await settle();
            expect(backend.jobs.map(j => j.gap)).toEqual([10]);
            await backend.answer();
            await backend.answer();
            await backend.answer();
            expect(backend.jobs.map(j => j.gap)).toEqual([10, 11, 9, 12]);
        });

        it('lets a newly drawn gap jump the background queue', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const group = smoothRotationGroupFor(scheduler,
                [layer('baseImage', 'b', 36)])!;
            group.texture('baseImage', 0, 0, 1);
            await settle();
            group.texture('baseImage', 0, 20, 1);
            // Asking again while it waits queues nothing more.
            group.texture('baseImage', 0, 20, 1);
            await backend.answer();
            await backend.answer();
            expect(backend.jobs.map(j => j.gap)).toEqual([0, 20, 1]);
            expect(backend.jobs.filter(j => j.gap === 20).length).toBe(1);
        });

        it('hands back trimmed textures for every layer and set of a '
            + 'finished gap at once', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const group = smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 36, 72),
                layer('glowImage', 'g', 36, 72),
            ])!;
            group.texture('baseImage', 0, 5, 1);
            await settle();
            const job = backend.jobs[0];
            expect(job.gap).toBe(5);
            expect(job.steps).toBe(4);
            expect(job.flowSheet).toBe('b');
            expect(job.layers.map(l => [l.name, l.starts])).toEqual([
                ['baseImage', [0, 36]], ['glowImage', [0, 36]],
            ]);
            await backend.answer();
            for (const name of ['baseImage', 'glowImage']) {
                for (const start of [0, 36]) {
                    for (const sub of [1, 2, 3]) {
                        const t = group.texture(name, start, 5, sub)!;
                        expect(t).toBeDefined();
                        expect(t.orig.width).toBe(8);
                        expect(t.trim.x).toBe(2);
                        expect(t.frame.y).toBe((sub - 1) * 4);
                    }
                }
            }
            expect(group.bytes).toBe(4 * 3 * 4 * 4 * 3);
        });

        // browser.ts sets PIXI.settings.RESOLUTION to devicePixelRatio x
        // the global scale; a buffer texture made without its own
        // resolution took it, and every gap failed on a Retina screen.
        for (const resolution of [2, 1.25, 1.5, 2.5]) {
            it(`makes in-betweens the sheet frames' size at a display `
                + `resolution of ${resolution}`, async () => {
                const saved = PIXI.settings.RESOLUTION;
                PIXI.settings.RESOLUTION = resolution;
                try {
                    const backend = new FakeBackend();
                    const scheduler = new SmoothRotationScheduler(backend,
                        () => 0);
                    const sheet = layer('baseImage', 'b', 36);
                    const group = smoothRotationGroupFor(scheduler, [sheet])!;
                    expect(group).toBeDefined();
                    group.texture('baseImage', 0, 3, 1);
                    await settle();
                    await backend.answer();
                    expect(scheduler.stats().jobsDone).toBe(1);
                    for (const sub of [1, 2, 3]) {
                        const t = group.texture('baseImage', 0, 3, sub)!;
                        expect(t).toBeDefined();
                        expect(t.baseTexture.resolution).toBe(1);
                        expect(t.baseTexture.width).toBe(3);
                        expect(t.baseTexture.height).toBe(4 * 3);
                        // Drawn (anchor 0.5) over the same box as a
                        // sheet frame: 8 x 8.
                        expect(sheet.textures[0].width).toBe(8);
                        expect(t.width).toBe(sheet.textures[0].width);
                        expect(t.height).toBe(sheet.textures[0].height);
                        expect(t.trim.width).toBe(3);
                        expect(t.trim.height).toBe(4);
                    }
                } finally {
                    PIXI.settings.RESOLUTION = saved;
                }
            });
        }

        it('takes base set 0\'s flow for a layer set the hull lacks', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const group = smoothRotationGroupFor(scheduler, [
                layer('baseImage', 'b', 64, 64),
                layer('altImage', 'a', 64, 192),
            ])!;
            group.texture('baseImage', 0, 0, 1);
            await settle();
            const alt = backend.jobs[0].layers.find(l => l.name === 'altImage')!;
            expect(alt.starts).toEqual([0, 64, 128]);
            expect(alt.baseStarts).toEqual([0, 0, 0]);
        });

        it('releases an evicted partial sheet after its in-flight job', async () => {
            let now = 0;
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => now);
            const group = smoothRotationGroupFor(scheduler,
                [layer('baseImage', 'old', 36)])!;
            group.texture('baseImage', 0, 0, 1);
            await settle();
            await backend.answer();
            expect(group.bytes).toBeGreaterThan(0);
            now = 60_000;
            scheduler.evict(0);
            expect(group.disposed).toBeTrue();
            expect(backend.forgotten).toEqual([]);
            await backend.answer();
            expect(backend.forgotten).toEqual(['old']);
        });

        it('retains shared sheets until the last pending group releases them', async () => {
            let now = 0;
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => now);
            const base = layer('baseImage', 'shared', 36);
            const first = smoothRotationGroupFor(scheduler, [base,
                layer('altImage', 'unique', 36)])!;
            const second = smoothRotationGroupFor(scheduler, [base])!;
            first.texture('baseImage', 0, 0, 1);
            second.texture('baseImage', 0, 0, 1);
            await settle();
            await backend.answer();
            now = 60_000;
            second.touch();
            scheduler.evict(0);
            expect(backend.forgotten).toEqual(['unique']);
            for (let i = 0; i < 36; i++) {
                await backend.answer();
            }
            expect(backend.forgotten).toEqual(['unique', 'shared']);
        });

        it('drops idle groups over the memory budget, never a drawn one',
            async () => {
                let now = 0;
                const backend = new FakeBackend();
                const scheduler = new SmoothRotationScheduler(backend, () => now);
                const old = smoothRotationGroupFor(scheduler,
                    [layer('baseImage', 'old', 36)])!;
                const fresh = smoothRotationGroupFor(scheduler,
                    [layer('baseImage', 'fresh', 36)])!;
                old.bytes = SMOOTH_ROTATION_BUDGET_BYTES;
                fresh.bytes = 1000;
                now = 60_000;
                fresh.touch();
                scheduler.evict();
                expect(old.disposed).toBeTrue();
                expect(fresh.disposed).toBeFalse();
                expect(scheduler.groups.size).toBe(1);
                // A dropped group is made again when asked for.
                const again = smoothRotationGroupFor(scheduler,
                    [layer('baseImage', 'old', 36)])!;
                expect(again).not.toBe(old);
                expect(again.disposed).toBeFalse();
            });

        it('lets the backend forget a finished group\'s sheets', async () => {
            const backend = new FakeBackend();
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            const group = smoothRotationGroupFor(scheduler,
                [layer('baseImage', 'b', 36)])!;
            group.texture('baseImage', 0, 0, 1);
            for (let i = 0; i < 36; i++) {
                await settle();
                await backend.answer();
            }
            expect(group.complete).toBeTrue();
            expect(group.pending).toBe(0);
            expect(backend.forgotten).toEqual(['b']);
            expect(scheduler.stats().jobsDone).toBe(36);
        });

        it('turns itself off when the backend cannot run', async () => {
            const backend = new FakeBackend();
            (backend as { ready: Promise<boolean> }).ready = Promise.resolve(false);
            const scheduler = new SmoothRotationScheduler(backend, () => 0);
            await settle();
            expect(scheduler.available).toBeFalse();
            expect(smoothRotationGroupFor(scheduler,
                [layer('baseImage', 'b', 36)])).toBeUndefined();
        });
    });
});
