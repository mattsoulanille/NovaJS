import 'jasmine';
import { Vector } from 'nova_ecs/datatypes/vector';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { overrideEnhancements } from '../enhancements.js';
import { DisplayAssetDataResource } from '../nova_plugin/core/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { WorldScreenSize } from './screen_size_plugin.js';
import {
    clampStarDensity, DEFAULT_STAR_DENSITY_PER_MP, MAX_STAR_DENSITY_PER_MP,
    MIN_STAR_DENSITY_PER_MP, starDensityPerPixel,
} from './star_density.js';
import {
    onStarDensityChanged, overrideStarDensity, starDensityPerMp,
} from './star_density_setting.js';
import { WorldLayer } from './stage_resource.js';
import {
    STAR_DENSITY, starfield, StarfieldResource, takeStarfield,
} from './starfield_plugin.js';

describe('Star density', () => {
    afterEach(() => {
        overrideStarDensity(undefined);
        overrideEnhancements({});
    });

    it('defaults to the windowed original: 19.0 stars on 637x604', () => {
        expect(DEFAULT_STAR_DENSITY_PER_MP)
            .toBeCloseTo(19.0 / (637 * 604 / 1e6), 1);
        // Node has no storage: the saved value is the default.
        expect(starDensityPerMp()).toBe(DEFAULT_STAR_DENSITY_PER_MP);
        expect(STAR_DENSITY).toBe(DEFAULT_STAR_DENSITY_PER_MP / 1e6);
    });

    it('ranges from the fullscreen original\'s spread to three times the '
        + 'default, and clamps anything else', () => {
        // The fullscreen original: 19.6 stars on 1726x1080.
        expect(MIN_STAR_DENSITY_PER_MP).toBeCloseTo(19.6 / 1.86408, 0);
        expect(MAX_STAR_DENSITY_PER_MP)
            .toBeCloseTo(3 * DEFAULT_STAR_DENSITY_PER_MP, -1);
        expect(clampStarDensity(1)).toBe(MIN_STAR_DENSITY_PER_MP);
        expect(clampStarDensity(1e9)).toBe(MAX_STAR_DENSITY_PER_MP);
        expect(clampStarDensity(NaN)).toBe(DEFAULT_STAR_DENSITY_PER_MP);
        expect(clampStarDensity('80')).toBe(DEFAULT_STAR_DENSITY_PER_MP);
        expect(clampStarDensity(80)).toBe(80);
    });

    it('tells its listeners about a session override, clamped', () => {
        const heard: number[] = [];
        const off = onStarDensityChanged(v => heard.push(v));
        overrideStarDensity(100);
        overrideStarDensity(9999);
        overrideStarDensity(undefined);
        off();
        overrideStarDensity(20);
        expect(heard).toEqual([100, MAX_STAR_DENSITY_PER_MP,
            DEFAULT_STAR_DENSITY_PER_MP]);
    });

    describe('the starfield plugin', () => {
        beforeAll(() => {
            installHeadlessPixi();
            PIXI.Texture.addToCache(PIXI.Texture.WHITE, 'spec star 0.png');
        });

        async function spaceWorld() {
            const world = new World('nova:130');
            world.resources.set(DisplayAssetDataResource, {
                data: {
                    SpriteSheetFrames: {
                        get: async () => ({ frames: { 'spec star 0.png': {} } }),
                    },
                },
            } as never);
            world.resources.set(WorldLayer, new PIXI.Container());
            world.resources.set(WorldScreenSize, { x: 1726, y: 1080 });
            await world.addPlugin(starfield());
            return world.resources.get(StarfieldResource)!;
        }

        it('starts at the live density and mode, and follows both live', async () => {
            overrideStarDensity(20);
            const stars = await spaceWorld();
            expect(stars.starDensity).toBe(starDensityPerPixel(20));
            expect(stars.isAnchored).toBe(true);

            overrideStarDensity(120);
            expect(stars.starDensity).toBe(starDensityPerPixel(120));
            overrideEnhancements({ enhFixedStarfield: false });
            expect(stars.isAnchored).toBe(false);
            overrideEnhancements({});
            expect(stars.isAnchored).toBe(true);
        });

        it('builds with no stars, warning once, when the data set has no rlëD 700', async () => {
            // Matthew's Polycon plug-ins loaded without the stock Nova
            // Files (2026-12-02): "Failed to enter game" over the stars.
            const warn = spyOn(console, 'warn');
            for (const system of ['nova:130', 'nova:131']) {
                const world = new World(system);
                world.resources.set(DisplayAssetDataResource, {
                    data: {
                        SpriteSheetFrames: {
                            get: async () => {
                                throw new Error('SpriteSheetFrames nova:700 is missing');
                            },
                        },
                    },
                } as never);
                const layer = new PIXI.Container();
                world.resources.set(WorldLayer, layer);
                await expectAsync(world.addPlugin(starfield())).toBeResolved();
                expect(world.resources.get(StarfieldResource)).toBeUndefined();
                expect(layer.children.length).toBe(0);
            }
            // Once per page (an earlier spec may already have said it).
            expect(warn.calls.count()).toBeLessThanOrEqual(1);
        });

        it('starts wrapping with "Fixed starfield" off', async () => {
            overrideEnhancements({ enhFixedStarfield: false });
            const stars = await spaceWorld();
            expect(stars.isAnchored).toBe(false);
        });

        it('stops following once a jump takes the stars over', async () => {
            const stars = await spaceWorld();
            // A second system's starfield, taken over by the jump layer.
            const owner = new World('nova:130');
            owner.resources.set(DisplayAssetDataResource, {
                data: {
                    SpriteSheetFrames: {
                        get: async () => ({ frames: { 'spec star 0.png': {} } }),
                    },
                },
            } as never);
            owner.resources.set(WorldLayer, new PIXI.Container());
            owner.resources.set(WorldScreenSize, { x: 800, y: 600 });
            await owner.addPlugin(starfield());
            const taken = takeStarfield(owner)!;
            const density = taken.starDensity;
            overrideStarDensity(140);
            overrideEnhancements({ enhFixedStarfield: false });
            expect(taken.starDensity).toBe(density);
            expect(taken.isAnchored).toBe(true);
            // The other, still-owned starfield keeps following.
            expect(stars.starDensity).toBe(starDensityPerPixel(140));
        });

        for (const fixed of [true, false]) {
            it(`hands its stars to the jump layer, which keeps flying over `
                + `them (Fixed starfield ${fixed ? 'on' : 'off'})`, async () => {
                overrideEnhancements({ enhFixedStarfield: fixed });
                const owner = new World('nova:131');
                owner.resources.set(DisplayAssetDataResource, {
                    data: {
                        SpriteSheetFrames: {
                            get: async () => ({ frames: { 'spec star 0.png': {} } }),
                        },
                    },
                } as never);
                const layer = new PIXI.Container();
                owner.resources.set(WorldLayer, layer);
                owner.resources.set(WorldScreenSize, { x: 1280, y: 800 });
                await owner.addPlugin(starfield());
                const taken = takeStarfield(owner)!;
                expect(taken.isAnchored).toBe(fixed);
                expect(layer.children).not.toContain(taken.container);
                expect(owner.resources.has(StarfieldResource)).toBe(false);
                const positions = () => taken.container.children
                    .map(c => `${c.position.x},${c.position.y}`).join(' ');
                taken.draw(new Vector(1000, 2000));
                const before = positions();
                expect(taken.container.children.length).toBeGreaterThan(20);
                // The jump layer coasts the ship on: the stars scroll.
                taken.draw(new Vector(1300, 2000));
                expect(taken.container.children.length).toBeGreaterThan(20);
                expect(positions()).not.toEqual(before);
            });
        }
    });
});
