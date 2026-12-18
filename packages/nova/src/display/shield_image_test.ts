import 'jasmine';
import * as PIXI from 'pixi.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { Animation, getDefaultAnimation } from 'novadatainterface/animation';
import { BLEND_MODES } from 'novadatainterface/blend_modes';
import { NovaDataType } from 'novadatainterface/nova_data_interface';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { SimulationGameDataResource } from '../nova_plugin/core/index.js';
import {
    CloakActiveComponent, IsIonizedComponent, ShieldFlashComponent, ShipComponent,
    WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import { overrideEnhancements } from '../enhancements.js';
import { AnimationGraphic } from './animation_graphic.js';
import { AnimationGraphicComponent } from './animation_graphic_plugin.js';
import { ShipAnimationSystem } from './ship_animation_plugin.js';
import { SimulationTimeResource } from './simulation_time.js';

/**
 * Drawing the shän ShieldImage (reference "The shän ShieldImage (wave
 * 55)"). Headless: PIXI display objects only; the sheets are frame lists
 * over one blank texture.
 */

const TURN = 2 * Math.PI;

/** A banking ship's graphic: 36 headings level, left and right, and a
 * shield image of `shieldFrames` frames. */
function shipGraphic(shieldFrames: number): AnimationGraphic {
    const sheets: { [id: string]: number } = { hull: 108, bubble: shieldFrames };
    const frames = {
        normal: { start: 0, length: 36 },
        left: { start: 36, length: 36 },
        right: { start: 72, length: 36 },
    };
    const image = (id: string, blendMode: BLEND_MODES) => ({
        id, blendMode, frames, dataType: NovaDataType.SpriteSheetImage as const,
    });
    const animation: Animation = {
        ...getDefaultAnimation(),
        images: {
            baseImage: image('hull', BLEND_MODES.NORMAL),
            shieldImage: image('bubble', BLEND_MODES.ADD),
        },
    };
    const base = new PIXI.BaseTexture();
    const gotten = Object.fromEntries(Object.entries(sheets).map(
        ([id, count]) => [id, {
            frames: Object.fromEntries(Array.from({ length: count },
                (_, i) => [`${id} ${i}.png`, {
                    frame: { x: 0, y: 0, w: 1, h: 1 }, rotated: false,
                    trimmed: false, sourceSize: { w: 1, h: 1 },
                    spriteSourceSize: { x: 0, y: 0, w: 1, h: 1 },
                }])),
        }]));
    for (const [id, { frames }] of Object.entries(gotten)) {
        for (const name of Object.keys(frames)) {
            if (!PIXI.utils.TextureCache[name]) {
                PIXI.Texture.addToCache(new PIXI.Texture(base), name);
            }
        }
        expect(Object.keys(frames).length).withContext(id).toBe(sheets[id]);
    }
    const displayAssets = {
        data: { SpriteSheetFrames: { gotten } },
    } as unknown as DisplayAssetDataInterface;
    const graphic = new AnimationGraphic({ displayAssets, animation });
    expect(graphic.built).toBeTrue();
    graphic.shipRotation = true;
    return graphic;
}

const bubble = (graphic: AnimationGraphic) =>
    graphic.sprites.get('shieldImage')!;

describe('the shield image\'s frame', () => {
    afterEach(() => overrideEnhancements({ enhSmoothShipRotation: true }));

    it('is the one frame, unturned, at every heading', () => {
        for (const smooth of [true, false]) {
            overrideEnhancements({ enhSmoothShipRotation: smooth });
            const graphic = shipGraphic(1);
            for (const set of ['normal', 'left', 'right']) {
                graphic.setFramesToUse(set);
                for (let i = 0; i < 12; i++) {
                    graphic.rotation = i * TURN / 12 + 0.03;
                    const { frame, pixiSprite } = bubble(graphic);
                    expect(frame).toBe(0);
                    expect(pixiSprite.rotation).toBe(0);
                    expect(pixiSprite.texture)
                        .toBe(bubble(graphic).frameTextures![0]!);
                }
            }
        }
    });

    it('is the heading\'s of a whole turn, banked or not', () => {
        overrideEnhancements({ enhSmoothShipRotation: false });
        const graphic = shipGraphic(36);
        for (const [set, start] of [['normal', 0], ['left', 36],
            ['right', 72]] as const) {
            graphic.setFramesToUse(set);
            graphic.rotation = TURN / 4;
            expect(graphic.sprites.get('baseImage')!.frame)
                .withContext(set).toBe(start + 9);
            expect(bubble(graphic).frame).withContext(set).toBe(9);
            graphic.rotation = 0;
        }
    });
});

describe('the shield image\'s strength on screen', () => {
    function shipWorld(graphic: AnimationGraphic) {
        const world = new World('shield image');
        world.resources.set(TimeResource,
            { time: 1e12, delta_ms: 16, delta_s: 0.016 } as never);
        const simTime = { time: 5000, delta_ms: 16, delta_s: 0.016, frame: 0 };
        world.resources.set(SimulationTimeResource, simTime);
        world.resources.set(SimulationGameDataResource, {
            data: { Weapon: { getCached: () => undefined } },
        } as unknown as SimulationGameDataInterface);
        world.addSystem(ShipAnimationSystem);
        const ship = new Entity('ship')
            .addComponent(ShipComponent, { id: 'nova:128' })
            .addComponent(WeaponsStateComponent, new Map() as never)
            .addComponent(IsIonizedComponent, false)
            .addComponent(AnimationGraphicComponent, graphic);
        world.entities.set('ship', ship);
        return { world, ship, simTime };
    }

    it('is hidden until a hit, then fades on the simulation clock', () => {
        const graphic = shipGraphic(1);
        const { pixiSprite } = bubble(graphic);
        expect(pixiSprite.visible).withContext('as built').toBeFalse();
        const { world, ship, simTime } = shipWorld(graphic);
        world.step();
        expect(pixiSprite.visible).withContext('no hit').toBeFalse();

        ship.components.set(ShieldFlashComponent, { level: 24, since: 5000 });
        world.step();
        expect(pixiSprite.visible).toBeTrue();
        expect(pixiSprite.alpha).toBe(24 / 32);
        expect(pixiSprite.blendMode).toBe(PIXI.BLEND_MODES.ADD);
        // Above the hulls, with the ship's other additive layers.
        expect(pixiSprite.parent).toBe(graphic.addContainer!);

        simTime.time = 5401; // 12 steps of 1/30 s
        world.step();
        expect(pixiSprite.alpha).toBe(12 / 32);
        simTime.time = 5801;
        world.step();
        expect(pixiSprite.visible).withContext('over').toBeFalse();

        ship.components.set(ShieldFlashComponent, { level: 32, since: 5801 });
        world.step();
        expect(pixiSprite.alpha).toBe(1);
        // A correction that takes the hit back takes the bubble back.
        ship.components.delete(ShieldFlashComponent);
        world.step();
        expect(pixiSprite.visible).toBeFalse();
    });

    it('goes with the ship\'s cloak', () => {
        const graphic = shipGraphic(1);
        const { world, ship } = shipWorld(graphic);
        ship.components.set(ShieldFlashComponent, { level: 32, since: 5000 });
        ship.components.set(CloakActiveComponent, { active: true });
        world.step();
        expect(graphic.addContainer!.alpha).toBe(0);
    });

    it('is not left on a pooled graphic', () => {
        const graphic = shipGraphic(1);
        graphic.shieldAlpha = 1;
        graphic.reset();
        expect(bubble(graphic).pixiSprite.visible).toBeFalse();
    });
});
