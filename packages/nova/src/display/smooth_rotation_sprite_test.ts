import 'jasmine';
import * as PIXI from 'pixi.js';
import { AnimationImage, getDefaultAnimationImage } from 'novadatainterface/animation';
import { SpriteSheetFramesData } from 'novadatainterface/sprite_sheet_data';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { overrideEnhancements } from '../enhancements.js';
import {
    setSharedSmoothRotationScheduler, SmoothRotationBackend,
    SmoothRotationScheduler,
} from './smooth_rotation.js';
import { SmoothRotationLink } from './smooth_rotation_link.js';
import { GapJob, GapResult } from './smooth_rotation_job.js';
import { SpriteSheetSprite } from './sprite_sheet_sprite.js';

const DEG = Math.PI / 180;

/** A 36-frame sheet whose frames are registered in PIXI's cache. */
function makeSprite(id: string): SpriteSheetSprite {
    const base = PIXI.BaseTexture.fromBuffer(new Uint8Array(36 * 4), 36, 1);
    const frames: SpriteSheetFramesData['frames'] = {};
    for (let i = 0; i < 36; i++) {
        const name = `${id} ${i}.png`;
        PIXI.Texture.addToCache(new PIXI.Texture(base,
            new PIXI.Rectangle(i, 0, 1, 1)), name);
        frames[name] = {
            frame: { x: i, y: 0, w: 1, h: 1 }, rotated: false, trimmed: false,
            sourceSize: { w: 36, h: 1 },
        };
    }
    const displayAssets = {
        data: {
            SpriteSheetFrames: {
                gotten: { [id]: { frames } },
                get: async () => ({ frames }),
            },
        },
    } as unknown as DisplayAssetDataInterface;
    const image: AnimationImage = {
        ...getDefaultAnimationImage(), id,
        frames: { normal: { start: 0, length: 36 } },
    };
    return new SpriteSheetSprite({ displayAssets, image });
}

/** Answers each job at once with blank in-betweens. */
class InstantBackend implements SmoothRotationBackend {
    readonly ready = Promise.resolve(true);
    hold = false;
    private held: Array<() => void> = [];
    async loadSheet() { /* nothing to send */ }
    run(job: GapJob): Promise<GapResult> {
        return new Promise(resolve => {
            const answer = () => resolve({
                layers: job.layers.map(l => ({
                    name: l.name,
                    entries: l.starts.map(start => ({
                        start, frameWidth: 1, frameHeight: 1,
                        rect: { x: 0, y: 0, width: 1, height: 1 },
                        pixels: new Uint8Array(4 * (job.steps - 1)).fill(255),
                    })),
                })),
            });
            if (this.hold) {
                this.held.push(answer);
            } else {
                answer();
            }
        });
    }
    release() {
        this.held.splice(0).forEach(a => a());
    }
    forget() { /* nothing kept */ }
}

async function settle() {
    for (let i = 0; i < 30; i++) {
        await Promise.resolve();
    }
}

describe('SpriteSheetSprite heading styles', () => {
    let backend: InstantBackend;
    let n = 0;
    let sprite: SpriteSheetSprite;

    beforeEach(() => {
        backend = new InstantBackend();
        setSharedSmoothRotationScheduler(
            new SmoothRotationScheduler(backend, () => 0));
        sprite = makeSprite(`smooth sprite spec ${n++}`);
        overrideEnhancements({});
    });

    afterEach(() => {
        setSharedSmoothRotationScheduler(undefined);
        overrideEnhancements({});
    });

    function shipStyle() {
        sprite.rotationStyle = 'ship';
        sprite.layerName = 'baseImage';
        sprite.smoothLink = new SmoothRotationLink([{
            name: 'baseImage', image: sprite.animationImage,
            textures: sprite.frameTextures!,
        }]);
    }

    it('rotates the nearer frame by the remainder for shots and rocks', () => {
        sprite.rotation = 13 * DEG;
        expect(sprite.frame).toBe(1);
        expect(sprite.pixiSprite.rotation).toBeCloseTo(3 * DEG, 6);
    });

    it('snaps a ship to the nearest frame with Smooth ship rotation off', () => {
        overrideEnhancements({ enhSmoothShipRotation: false });
        shipStyle();
        sprite.rotation = 13 * DEG;
        expect(sprite.frame).toBe(1);
        expect(sprite.pixiSprite.rotation).toBe(0);
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![1]);
    });

    it('draws a ship\'s in-between, rotated by what is left over, once it '
        + 'is made, and the residual rotation until then', async () => {
        backend.hold = true;
        shipStyle();
        sprite.rotation = 12.4 * DEG; // gap 1, first in-between (12.5)
        expect(sprite.pixiSprite.rotation).toBeCloseTo(2.4 * DEG, 6);
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![1]);
        await settle();
        backend.release();
        await settle();
        // Same heading again: the in-between has arrived and is used.
        sprite.rotation = 12.4 * DEG;
        expect(sprite.pixiSprite.rotation).toBeCloseTo(-0.1 * DEG, 9);
        expect(sprite.frameTextures).not.toContain(sprite.pixiSprite.texture);
        expect(sprite.pixiSprite.texture.orig.width).toBe(1);
        expect(sprite.frame).toBe(1);
        // A frame's own heading shows the sheet frame.
        sprite.rotation = 20 * DEG;
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![2]);
        expect(sprite.pixiSprite.rotation).toBeCloseTo(0, 9);
        sprite.rotation = 21 * DEG;
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![2]);
        expect(sprite.pixiSprite.rotation).toBeCloseTo(1 * DEG, 9);
        // Toggling off snaps at once, on the next draw.
        sprite.rotation = 17.6 * DEG;
        expect(sprite.frameTextures).not.toContain(sprite.pixiSprite.texture);
        overrideEnhancements({ enhSmoothShipRotation: false });
        sprite.rotation = 17.6 * DEG;
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![2]);
        expect(sprite.pixiSprite.rotation).toBe(0);
    });

    /** The heading `sprite` is drawn at: the heading its texture stands
     * for (a sheet frame or an in-between) plus its own rotation. */
    function drawnHeading(): number {
        const texture = sprite.pixiSprite.texture;
        const frame = sprite.frameTextures!.indexOf(texture);
        let at: number;
        if (frame >= 0) {
            at = frame * 10 * DEG;
        } else {
            const group = sprite.smoothLink!.group()!;
            at = NaN;
            for (let gap = 0; gap < 36; gap++) {
                for (let sub = 1; sub < group.steps; sub++) {
                    if (group.texture('baseImage', 0, gap, sub) === texture) {
                        at = (gap + sub / group.steps) * 10 * DEG;
                    }
                }
            }
        }
        return at + sprite.pixiSprite.rotation;
    }

    it('turns a ship continuously: across a position boundary the drawn '
        + 'heading moves no more than the heading, and the rotation on top '
        + 'stays within half a position', async () => {
        shipStyle();
        // Every gap's in-betweens, then a slow full turn (both ways
        // round), with each position boundary (k x 2.5 degrees + 1.25)
        // stepped across closely.
        for (let gap = 0; gap < 36; gap++) {
            sprite.rotation = (gap + 0.25) * 10 * DEG;
            await settle();
        }
        const HALF = 1.25 * DEG;
        const eps = 1e-7;
        for (let k = -2; k <= 145; k++) {
            const boundary = (k * 2.5 + 1.25) * DEG;
            for (const [a, b] of [[boundary - eps, boundary + eps],
                [boundary + eps, boundary - eps]]) {
                sprite.rotation = a;
                const before = drawnHeading();
                expect(Math.abs(sprite.pixiSprite.rotation))
                    .toBeLessThanOrEqual(HALF + 1e-9);
                sprite.rotation = b;
                const after = drawnHeading();
                expect(Math.abs(sprite.pixiSprite.rotation))
                    .toBeLessThanOrEqual(HALF + 1e-9);
                // Mod a turn: 0 and 360 are the same heading.
                const d = Math.abs(Math.atan2(Math.sin(after - before),
                    Math.cos(after - before)));
                expect(d).toBeLessThan(1e-6);
            }
        }
        // And it is drawn where it points, anywhere.
        for (let deg = -7.3; deg < 370; deg += 0.37) {
            sprite.rotation = deg * DEG;
            const d = drawnHeading() - deg * DEG;
            expect(Math.abs(Math.atan2(Math.sin(d), Math.cos(d))))
                .toBeLessThan(1e-9);
        }
    });

    it('joins up a sheet frame\'s position with the residual fallback of '
        + 'a gap whose in-betweens are not made yet', () => {
        backend.hold = true;
        shipStyle();
        // 11.2 degrees: frame 1 + 1.2, the sheet frame's own position.
        sprite.rotation = 11.2 * DEG;
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![1]);
        expect(sprite.pixiSprite.rotation).toBeCloseTo(1.2 * DEG, 9);
        // 11.3: the first in-between's position, not made: the fallback,
        // the same frame turned by the remainder, so no jump.
        sprite.rotation = 11.3 * DEG;
        expect(sprite.pixiSprite.texture).toBe(sprite.frameTextures![1]);
        expect(sprite.pixiSprite.rotation).toBeCloseTo(1.3 * DEG, 9);
    });

    it('keeps a ship held at one heading marked as drawn, so its '
        + 'in-betweens are not evicted while it is on screen', async () => {
        let now = 0;
        setSharedSmoothRotationScheduler(
            new SmoothRotationScheduler(backend, () => now));
        shipStyle();
        sprite.rotation = 12.4 * DEG;
        await settle();
        const group = sprite.smoothLink!.group()!;
        expect(group).toBeDefined();
        sprite.rotation = 12.4 * DEG; // the in-between is in use now
        now = 60_000;
        // Same heading, same frame: the early-out path must still touch.
        sprite.rotation = 12.4 * DEG;
        expect(group.lastUsed).toBe(60_000);
    });

    it('keeps the residual rotation where there are no workers', () => {
        setSharedSmoothRotationScheduler(undefined);
        shipStyle();
        sprite.rotation = 12.4 * DEG;
        expect(sprite.pixiSprite.rotation).toBeCloseTo(2.4 * DEG, 6);
    });
});
