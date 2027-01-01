import { Plugin } from "nova_ecs/plugin";
import { Query } from "nova_ecs/query";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import { SingletonComponent } from "nova_ecs/world";
import { PlayerShipSelector } from "../../nova_plugin/player/index.js";
import {
    AnimationGraphicComponent, ObjectDrawSystem, ShipGlowOrderSystem,
    TumbleDrawSystem,
} from "../animation_graphic_plugin.js";
import { ExplosionSystem } from "../explosion_plugin.js";
import { GateAnimationSystem } from "../gate_animation_plugin.js";
import { ProjectileSpinSystem } from "../projectile_spin_plugin.js";
import {
    ShipAnimationSystem, ShipBaseSetAnimationSystem,
} from "../ship_animation_plugin.js";
import { StellarAnimationSystem } from "../stellar_animation_plugin.js";
import { sharedModelLibrary } from "./model_library.js";

/** The graphic that goes first, so that when a frame cannot draw them all
 * the same ones do not wait every time. */
const FirstModelResource = new Resource<{ index: number }>('FirstModel');

const GraphicsQuery = new Query([AnimationGraphicComponent] as const,
    'ModelDrawGraphicsQuery');
const OwnShipQuery = new Query([AnimationGraphicComponent, PlayerShipSelector] as const,
    'ModelDrawOwnShipQuery');

/**
 * Draws the graphics that have a 3D model from it, once every other system
 * has said how they are turned, lit and animated this frame.
 */
export const ModelDrawSystem = new System({
    name: 'ModelDrawSystem',
    args: [GraphicsQuery, OwnShipQuery, FirstModelResource,
        SingletonComponent] as const,
    step(graphics, ownShip, first) {
        const library = sharedModelLibrary();
        if (!library) {
            return;
        }
        library.beginFrame();
        // The player's own ship never waits. It has nothing left to draw when its
        // turn among the others comes.
        for (const [graphic] of ownShip) {
            if (graphic.container.visible) {
                graphic.model?.draw(graphic);
            }
        }
        const count = graphics.length;
        const start = first.index < count ? first.index : 0;
        let waiting: number | undefined;
        for (let i = 0; i < count; i++) {
            const index = (start + i) % count;
            const [graphic] = graphics[index]!;
            if (graphic.model && graphic.container.visible) {
                if (!library.canDraw) {
                    waiting ??= index;
                }
                graphic.model.draw(graphic);
            }
        }
        first.index = waiting ?? 0;
    },
    after: [ObjectDrawSystem, TumbleDrawSystem, ShipAnimationSystem,
        ShipBaseSetAnimationSystem, StellarAnimationSystem,
        GateAnimationSystem, ProjectileSpinSystem, ExplosionSystem,
        ShipGlowOrderSystem],
});

export const ModelDrawPlugin: Plugin = {
    name: 'ModelDrawPlugin',
    build(world) {
        world.resources.set(FirstModelResource, { index: 0 });
        world.addSystem(ModelDrawSystem);
    },
    remove(world) {
        world.removeSystem(ModelDrawSystem);
        world.resources.delete(FirstModelResource);
    },
};
