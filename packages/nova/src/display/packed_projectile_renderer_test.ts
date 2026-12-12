import 'jasmine';
import { BOUNDARY } from 'nova_ecs/datatypes/position';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { getDefaultAnimation, getDefaultAnimationImage } from 'novadatainterface/animation';
import { BLEND_MODES } from 'novadatainterface/blend_modes';
import { SpriteSheetFramesData } from 'novadatainterface/sprite_sheet_data';
import { getDefaultProjectileWeaponData, ProjectileWeaponData } from 'novadatainterface/weapon_data';
import * as PIXI from 'pixi.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    PACKED_PROJECTILE_STRIDE, ProjectileRenderStore, ProjectileRenderStoreResource,
} from '../communication/packed_render_frame.js';
import { DisplayAssetDataResource, SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { GpuParticleSystem, ParticleRing, ParticleSpawn } from './gpu_particles.js';
import {
    PackedProjectilePlugin, PackedProjectileRenderer,
    PackedProjectileRendererResource, PROJECTILE_INSTANCE_FLOATS,
    QUANTIZED_MODE_BASE, TrailStateTable,
} from './packed_projectile_renderer.js';
import { WorldScreenSize } from './screen_size_plugin.js';
import { SimulationTimeResource } from './simulation_time.js';
import { CameraFocus, createSpaceLayers, Space } from './space_resource.js';

function makeSheet(sheetId: string, base: PIXI.BaseTexture, frameCount = 4): SpriteSheetFramesData {
    const frames: SpriteSheetFramesData['frames'] = {};
    for (let i = 0; i < frameCount; i++) {
        const name = `${sheetId}_${i}.png`;
        PIXI.Texture.addToCache(
            new PIXI.Texture(base, new PIXI.Rectangle(i * 16, 0, 16, 16)),
            name,
        );
        frames[name] = {
            frame: { x: i * 16, y: 0, w: 16, h: 16 },
            rotated: false,
            trimmed: false,
            sourceSize: { w: 16, h: 16 },
        };
    }
    return { frames } as unknown as SpriteSheetFramesData;
}

function makeWeapon(id: string, sheetId: string, over: Partial<ProjectileWeaponData> = {},
    blendMode: BLEND_MODES = BLEND_MODES.NORMAL): ProjectileWeaponData {
    const anim = getDefaultAnimation();
    anim.id = id;
    anim.images = {
        baseImage: {
            ...getDefaultAnimationImage(),
            id: sheetId,
            blendMode,
            frames: { normal: { start: 0, length: 4 } },
        },
    };
    return {
        ...getDefaultProjectileWeaponData(),
        id,
        animation: anim,
        shotDuration: 2000,
        falloff: 0,
        spinFrameInterval: 0,
        ...over,
    };
}

function makeMockAssets(
    weapons: Record<string, ProjectileWeaponData>,
    sheets: Record<string, SpriteSheetFramesData>,
) {
    const gameData = {
        data: {
            Weapon: {
                getCached: (id: string) => weapons[id],
                get: async (id: string) => weapons[id],
            },
        },
    } as unknown as SimulationGameDataInterface;
    const displayAssets = {
        data: {
            SpriteSheetFrames: {
                gotten: sheets,
                get: async (id: string) => sheets[id],
            },
        },
    } as unknown as DisplayAssetDataInterface;
    return { gameData, displayAssets };
}

describe('PackedProjectileRenderer', () => {
    let sheetCounter = 0;

    function createBaseTexture(): PIXI.BaseTexture {
        return PIXI.BaseTexture.fromBuffer(new Uint8Array(64 * 16 * 4), 64, 16, {
            resolution: 1,
        });
    }

    it('extrapolates, wraps across seam, frustum-culls, and batches NORMAL+ADD sharing one BaseTexture', () => {
        const id = ++sheetCounter;
        const base = createBaseTexture();
        const sheetId = `packed_sheet_${id}`;
        const sheet = makeSheet(sheetId, base, 4);
        const wNormal = makeWeapon('w:normal', sheetId, {}, BLEND_MODES.NORMAL);
        const wAdd = makeWeapon('w:add', sheetId, {
            falloff: 1,
            shotDuration: 2000,
        }, BLEND_MODES.ADD);
        const { gameData, displayAssets } = makeMockAssets(
            { 'w:normal': wNormal, 'w:add': wAdd },
            { [sheetId]: sheet },
        );

        const store = new ProjectileRenderStore();
        const data = new Float32Array(3 * PACKED_PROJECTILE_STRIDE);
        // 0: visible normal shot at (100, 50) moving (+200, 0) px/s, angle 0
        data.set([100, 50, 200, 0, 0, 100, 0, 101], 0);
        // 1: offscreen shot far away -> culled
        data.set([4000, 4000, 0, 0, 0, 100, 0, 102], PACKED_PROJECTILE_STRIDE);
        // 2: visible additive shot just across toroidal seam from camera at (0, 0)
        //    Wait: test camera at (BOUNDARY - 50, 0) and shot at (-BOUNDARY + 50, 0)
        data.set([10, -20, 0, -100, Math.PI / 2, 1500, 1, 103], 2 * PACKED_PROJECTILE_STRIDE);
        store.update({
            count: 3,
            simTimeMs: 1000,
            data,
            weaponIds: ['w:normal', 'w:add'],
            missileCount: 0,
        });

        const renderer = new PackedProjectileRenderer();
        // First frame right when snapshot lands (extrap = 0).
        renderer.updateFromStore(
            store, gameData, displayAssets,
            { x: 0, y: 0 }, 1000, 800,
            1000, 8.33, 0.00833, true, 100,
            0, 0, 0, undefined,
        );
        expect(renderer.renderedCount).toBe(2);
        expect(renderer.batches.length).toBe(1);
        const batch = renderer.batches[0]!;
        expect(batch.count).toBe(2);
        // Instance 0: (100, 50), alpha 1, additive 0
        expect(batch.data[0]).toBeCloseTo(100, 4);
        expect(batch.data[1]).toBeCloseTo(50, 4);
        expect(batch.data[6]).toBeCloseTo(1, 4);
        expect(batch.data[7]).toBe(0);
        // Instance 1: (10, -20), faded (1500ms of 2000ms with falloff 1), additive 1
        const o1 = PROJECTILE_INSTANCE_FLOATS;
        expect(batch.data[o1]).toBeCloseTo(10, 4);
        expect(batch.data[o1 + 1]).toBeCloseTo(-20, 4);
        expect(batch.data[o1 + 6]).toBeGreaterThan(0);
        expect(batch.data[o1 + 6]).toBeLessThan(1);
        expect(batch.data[o1 + 7]).toBe(1);

        // Next 120 Hz frame with NO new snapshot (same store.version, delta = 50ms):
        // Shot 0 moves +200 * 0.05 = +10 px along X!
        renderer.updateFromStore(
            store, gameData, displayAssets,
            { x: 0, y: 0 }, 1000, 800,
            1000, 50, 0.05, true, 100,
            0, 0, 0, undefined,
        );
        expect(batch.data[0]).toBeCloseTo(110, 4);
        expect(batch.data[o1 + 1]).toBeCloseTo(-25, 4);

        // Toroidal seam wrap: camera at (BOUNDARY - 50, 0), shot at (-BOUNDARY + 50, 0).
        const seamData = new Float32Array(PACKED_PROJECTILE_STRIDE);
        seamData.set([-BOUNDARY + 50, 0, 0, 0, 0, 0, 0, 200], 0);
        store.update({
            count: 1, simTimeMs: 2000, data: seamData,
            weaponIds: ['w:normal'], missileCount: 0,
        });
        renderer.updateFromStore(
            store, gameData, displayAssets,
            { x: BOUNDARY - 50, y: 0 }, 1000, 800,
            2000, 8.33, 0.00833, true, 100,
            0, 0, 0, undefined,
        );
        expect(renderer.renderedCount).toBe(1);
        expect(batch.data[0]).toBeCloseTo(BOUNDARY + 50, 4);
        renderer.destroy();
    });

    it('draws a fresh packet as far past its snapshot as the synced ships '
        + '(syncedLeadMs), so shots keep pace with them across uneven snapshots', () => {
        const id = ++sheetCounter;
        const base = createBaseTexture();
        const sheetId = `packed_lead_${id}`;
        const sheet = makeSheet(sheetId, base, 4);
        const w = makeWeapon('w:normal', sheetId, {}, BLEND_MODES.NORMAL);
        const { gameData, displayAssets } = makeMockAssets(
            { 'w:normal': w }, { [sheetId]: sheet });
        const store = new ProjectileRenderStore();
        const renderer = new PackedProjectileRenderer();
        // A shot moving +1000 px/s, at x = simTime (ms) in every snapshot.
        const land = (simTimeMs: number) => {
            const data = new Float32Array(PACKED_PROJECTILE_STRIDE);
            data.set([simTimeMs, 0, 1000, 0, 0, 0, 0, 7], 0);
            store.update({ count: 1, simTimeMs, data,
                weaponIds: ['w:normal'], missileCount: 0 });
        };
        const frame = (simTimeMs: number, deltaMs: number, lead: number) => {
            renderer.updateFromStore(store, gameData, displayAssets,
                { x: 0, y: 0 }, 4000, 800, simTimeMs, deltaMs, deltaMs / 1000,
                true, 100, 0, 0, 0, undefined, 0, true, 0, lead);
            return renderer.batches[0]!.data[0]!;
        };
        // The display clock runs at 1000/60 ms a frame; snapshots land
        // unevenly (one, none, two) and the display clock's lead over each
        // is what the ships are advanced by. The shot must sit on the
        // display clock every frame.
        const F = 1000 / 60;
        land(1000);
        expect(frame(1000, F, 5)).toBeCloseTo(1005, 3);
        // No packet: advances by the frame.
        expect(frame(1000, F, 0)).toBeCloseTo(1005 + F, 3);
        // Two ticks land at once (only the newest is seen).
        land(1000 + 2 * F);
        expect(frame(1000 + 2 * F, F, 5)).toBeCloseTo(1005 + 2 * F, 3);
        expect(renderer.batches[0]!.data[0]).toBeCloseTo(store.drawnExtrapMs + 1000 + 2 * F, 3);
        // The lead is capped by the per-frame clamp, as the ships' is.
        land(2000);
        expect(frame(2000, F, 250)).toBeCloseTo(2100, 3);
        // Prediction off (paused, resync hold): drawn at the snapshot.
        land(3000);
        renderer.updateFromStore(store, gameData, displayAssets,
            { x: 0, y: 0 }, 8000, 800, 3000, F, F / 1000,
            false, 100, 0, 0, 0, undefined, 0, true, 0, 12);
        expect(renderer.batches[0]!.data[0]).toBeCloseTo(3000, 3);
        renderer.destroy();
    });

    it('emits trail particles ONLY for visible projectiles and tracks them without allocations', () => {
        const id = ++sheetCounter;
        const base = createBaseTexture();
        const sheetId = `packed_trail_${id}`;
        const sheet = makeSheet(sheetId, base, 4);
        const wTrail = makeWeapon('w:missile', sheetId, {
            trailParticles: { count: 2, velocity: 20, lifeMin: 10, lifeMax: 10, color: 0xffaa00 },
        });
        const { gameData, displayAssets } = makeMockAssets(
            { 'w:missile': wTrail },
            { [sheetId]: sheet },
        );

        const ring = new ParticleRing(128);
        const fakeParticles = {
            spawn: (p: ParticleSpawn) => ring.spawn(p, 0),
        } as unknown as GpuParticleSystem;

        const store = new ProjectileRenderStore();
        const data = new Float32Array(2 * PACKED_PROJECTILE_STRIDE);
        // Visible missile
        data.set([0, 0, 100, 0, 0, 0, 0, 501], 0);
        // Offscreen missile -> must NOT emit particles
        data.set([5000, 5000, 100, 0, 0, 0, 0, 502], PACKED_PROJECTILE_STRIDE);
        store.update({
            count: 2, simTimeMs: 0, data, weaponIds: ['w:missile'], missileCount: 2,
        });

        const renderer = new PackedProjectileRenderer();
        // Frame 1: initializes trail tracking for visible missile (0 emitted on very first sight).
        renderer.updateFromStore(
            store, gameData, displayAssets,
            { x: 0, y: 0 }, 1000, 800,
            0, 50, 0.05, true, 100, 0, 0, 0, fakeParticles,
        );
        expect(ring.totalSpawned).toBe(0);

        // Frame 2 (50ms later): rate = 2 * 30 = 60/s * 0.05s = 3 particles for visible missile ONLY.
        renderer.updateFromStore(
            store, gameData, displayAssets,
            { x: 0, y: 0 }, 1000, 800,
            0, 50, 0.05, true, 100, 0, 0, 0, fakeParticles,
        );
        expect(ring.totalSpawned).toBe(3);
        renderer.destroy();
    });

    it('keeps emitting the trail of a missile just off screen, within the '
        + 'player\'s top speed x the trail\'s mean particle life', () => {
        const id = ++sheetCounter;
        const base = createBaseTexture();
        const sheetId = `packed_trail_pad_${id}`;
        const sheet = makeSheet(sheetId, base, 4);
        // Trail particles live 10-20 frames: mean 0.5 s.
        const wTrail = makeWeapon('w:missile', sheetId, {
            trailParticles: { count: 2, velocity: 20, lifeMin: 10, lifeMax: 20, color: 0xffaa00 },
        });
        const { gameData, displayAssets } = makeMockAssets(
            { 'w:missile': wTrail }, { [sheetId]: sheet });
        const run = (topSpeed: number) => {
            const ring = new ParticleRing(128);
            const fakeParticles = {
                spawn: (p: ParticleSpawn) => ring.spawn(p, 0),
            } as unknown as GpuParticleSystem;
            const store = new ProjectileRenderStore();
            const data = new Float32Array(PACKED_PROJECTILE_STRIDE);
            // 500 px half-view + 256 px cull padding + 150 px: its sprite
            // is culled whatever the pad; its trail only with a pad.
            data.set([906, 0, -100, 0, 0, 0, 0, 601], 0);
            store.update({
                count: 1, simTimeMs: 0, data, weaponIds: ['w:missile'],
                missileCount: 1,
            });
            const renderer = new PackedProjectileRenderer();
            for (let frame = 0; frame < 2; frame++) {
                renderer.updateFromStore(store, gameData, displayAssets,
                    { x: 0, y: 0 }, 1000, 800, 0, 50, 0.05, false, 100,
                    0, 0, 0, fakeParticles, topSpeed);
            }
            const out = { spawned: ring.totalSpawned, drawn: renderer.renderedCount };
            renderer.destroy();
            return out;
        };
        // No pad (top speed 0): nothing.
        expect(run(0)).toEqual({ spawned: 0, drawn: 0 });
        // Top speed 400 px/s x 0.5 s = 200 px of pad: the trail is laid.
        expect(run(400)).toEqual({ spawned: 3, drawn: 0 });
        // 200 px/s x 0.5 s = 100 px: still short of it.
        expect(run(200)).toEqual({ spawned: 0, drawn: 0 });
    });

    it('fades shots in murk smoothly with Smooth fades on, and at the '
        + 'original\'s 32 levels with it off', () => {
        const id = ++sheetCounter;
        const base = createBaseTexture();
        const sheetId = `packed_murk_${id}`;
        const sheet = makeSheet(sheetId, base, 4);
        const wAdd = makeWeapon('w:rail', sheetId, {}, BLEND_MODES.ADD);
        const { gameData, displayAssets } = makeMockAssets(
            { 'w:rail': wAdd }, { [sheetId]: sheet });
        const store = new ProjectileRenderStore();
        const data = new Float32Array(3 * PACKED_PROJECTILE_STRIDE);
        // Murk 100 around (0, 0): 100 px -> 1 - 100 * 100^2 / (82944 * 32)
        // = 0.6232 (level 20); 0 px -> untouched; 170 px -> gone.
        data.set([100, 0, 0, 0, 0, 0, 0, 1], 0);
        data.set([0, 0, 0, 0, 0, 0, 0, 2], PACKED_PROJECTILE_STRIDE);
        data.set([170, 0, 0, 0, 0, 0, 0, 3], 2 * PACKED_PROJECTILE_STRIDE);
        store.update({
            count: 3, simTimeMs: 0, data, weaponIds: ['w:rail'],
            missileCount: 0,
        });
        const renderer = new PackedProjectileRenderer();
        const draw = (smooth: boolean, background: number) => {
            renderer.updateFromStore(store, gameData, displayAssets,
                { x: 0, y: 0 }, 1000, 800, 0, 0, 0, false, 100,
                100, 0, 0, undefined, 0, smooth, background);
            const batch = renderer.batches[0]!;
            const rows = [];
            for (let i = 0; i < batch.count; i++) {
                const o = i * PROJECTILE_INSTANCE_FLOATS;
                rows.push([batch.data[o]!, +batch.data[o + 6]!.toFixed(4),
                    batch.data[o + 7]!]);
            }
            return rows;
        };
        const visible = 1 - 100 * 100 * 100 / (82944 * 32);
        expect(draw(true, 0)).toEqual([
            [100, +visible.toFixed(4), 1], [0, 1, 1]]);
        // Off: full alpha, mode = QUANTIZED_MODE_BASE + level (ADD becomes
        // the filter's NORMAL composite); the faded-out one is hidden over
        // a dark background...
        expect(draw(false, 0)).toEqual([
            [100, 1, QUANTIZED_MODE_BASE + 20], [0, 1, 1]]);
        // ...and drawn as a level-0 silhouette over a bright one.
        expect(draw(false, 0xff0000)).toEqual([
            [100, 1, QUANTIZED_MODE_BASE + 20], [0, 1, 1],
            [170, 1, QUANTIZED_MODE_BASE]]);
        renderer.destroy();
    });

    it('attaches to the projectile static layer via PackedProjectilePlugin and cleans up on remove', async () => {
        const world = new World('packed projectile plugin test');
        const space = new PIXI.Container();
        const layers = createSpaceLayers(space);
        const { gameData, displayAssets } = makeMockAssets({}, {});
        world.resources.set(Space, space);
        world.resources.set(CameraFocus, { x: 0, y: 0 });
        world.resources.set(WorldScreenSize, { x: 1000, y: 800 });
        world.resources.set(TimeResource, { time: 0, delta_ms: 8.33, delta_s: 0.00833, frame: 1 });
        world.resources.set(SimulationGameDataResource, gameData);
        world.resources.set(DisplayAssetDataResource, displayAssets);
        world.resources.set(ProjectileRenderStoreResource, new ProjectileRenderStore());

        await world.addPlugin(PackedProjectilePlugin);
        const renderer = world.resources.get(PackedProjectileRendererResource)!;
        expect(renderer.parent).toBe(layers.projectile);
        world.step();
        expect(renderer.visible).toBeFalse();

        await world.removePlugin(PackedProjectilePlugin);
        expect(renderer.parent).toBeNull();
        expect(world.resources.has(PackedProjectileRendererResource)).toBeFalse();
    });

    it('TrailStateTable evicts stale entries automatically across frames', () => {
        const table = new TrailStateTable(16);
        const ring = new ParticleRing(64);
        const fakeParticles = {
            spawn: (p: ParticleSpawn) => ring.spawn(p, 0),
        } as unknown as GpuParticleSystem;
        const burst = {
            count: 1, speed: 10, speedRatio: 1, lifeMin: 1, lifeMax: 1,
            color: 0xffffff, alpha: 1, size0: 1, size1: 1, additive: true,
            radius: 0, speedJitterMin: 1, sizeJitterMin: 1,
        };
        table.beginFrame();
        table.stepAndEmit(42, 0, 0, 60, 0.05, burst, fakeParticles);
        expect(ring.totalSpawned).toBe(0);
        // Skip a frame so idKey 42 goes stale (went offscreen).
        table.beginFrame();
        // Re-appear on frame 3: should re-seed rather than streaking from old position.
        table.beginFrame();
        table.stepAndEmit(42, 500, 500, 60, 0.05, burst, fakeParticles);
        expect(ring.totalSpawned).toBe(0);
        // Consecutive frame 4: emits normally.
        table.beginFrame();
        table.stepAndEmit(42, 510, 500, 60, 0.05, burst, fakeParticles);
        expect(ring.totalSpawned).toBe(3);
    });
});
