import { GetWorld } from 'nova_ecs/arg_types';
import { wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { DeleteEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { SingletonComponent, World } from 'nova_ecs/world';
import { Animation } from 'novadatainterface/animation';
import * as PIXI from 'pixi.js';
import {
    AnimationComponent, DisplayAssetDataResource, SimulationGameDataResource,
} from '../nova_plugin/core/index.js';
import { GATE_SILHOUETTE_MS, NpcComponent } from '../nova_plugin/npc/index.js';
import { NpcSpawnerComponent } from '../nova_plugin/spawn/index.js';
import { AnimationGraphic } from './animation_graphic.js';
import { ObjectDrawSystem } from './animation_graphic_plugin.js';
import { gateEntered } from './gate_animation_plugin.js';
import { defaultSimulationTime, SimulationTimeResource } from './simulation_time.js';
import { CameraFocus, layerForZIndex, Space } from './space_resource.js';
import { ZIndex } from './z_index.js';

/**
 * The flat grey silhouette of a hull at a hypergate's centre (display-only,
 * every peer alike). MEASURED (reference "NPC hypergate traffic, wave 60",
 * `f25_3.png`, `emerge_zoom.png`): an NPC coming OUT of a gate shows first
 * as a flat grey silhouette of its hull at the gate's centre, facing the
 * way it will fly, fading in over 0.3-0.4 s, and then appears there in
 * colour; one flying IN turns into the same grey silhouette at the centre
 * and fades out within about 0.3 s.
 *
 * - ARRIVAL: the sim stages the arrival (NpcSpawner `gateArrivals`,
 *   spawn/npc_spawn_plugin.ts) GATE_ARRIVAL_LEAD_MS ahead; from
 *   GATE_SILHOUETTE_MS before its `emergeAt` (the mirrored sim clock) the
 *   silhouette of its hull (a fleet's lead) fades in over the gate, and it
 *   goes the moment the arrival leaves the pending list (the ship is out,
 *   drawn in colour on the same frame).
 * - DEPARTURE: an NPC that went into a gate (gate_animation_plugin.ts
 *   gateEntered) leaves its silhouette where it was last drawn, fading out
 *   over GATE_SILHOUETTE_MS of the display clock (the gate holds open as
 *   long: GateDepartureHoldResource).
 *
 * The silhouette is the hull's base layer only (no engine glow, lights or
 * weapon overlay), every pixel the same grey (SILHOUETTE_GREY), its
 * coverage the sprite's own alpha; the fade is the container's alpha.
 */

/** The silhouette's grey, 0-1 (wave 60's `emerge_zoom.png`: about 0x8c at
 * full strength over the open gate). */
export const SILHOUETTE_GREY = 0x8c / 255;

/** An arrival's silhouette strength at sim time `simNow`: 0 until
 * GATE_SILHOUETTE_MS before the ship comes out at `emergeAt`, rising
 * linearly to 1 as it does. */
export function arrivalSilhouetteAlpha(simNow: number, emergeAt: number) {
    return Math.min(1, Math.max(0,
        (simNow - (emergeAt - GATE_SILHOUETTE_MS)) / GATE_SILHOUETTE_MS));
}

/** A departure's silhouette strength `elapsed` ms (display clock) after
 * the ship went into the gate: 1 falling linearly to 0 over
 * GATE_SILHOUETTE_MS. */
export function departureSilhouetteAlpha(elapsed: number) {
    return Math.min(1, Math.max(0, 1 - elapsed / GATE_SILHOUETTE_MS));
}

interface Silhouette {
    graphic?: AnimationGraphic;
    /** Whether the graphic's build is still in flight. */
    loading: boolean;
    /** Arrival: the gate's entity uuid. Departure: undefined. */
    gate?: string;
    /** Arrival: sim time the ship comes out. */
    emergeAt?: number;
    /** Departure: display-clock time the fade-out started, and where. */
    fadeStart?: number;
    position?: { x: number, y: number };
    heading: number;
    /** Set when the silhouette is done; its graphic is destroyed. */
    gone: boolean;
}

/** Every silhouette this world is drawing or loading, by key. */
export const GateSilhouettesResource =
    new Resource<Map<string, Silhouette>>('GateSilhouettes');

function makeGrey(): PIXI.ColorMatrixFilter {
    const filter = new PIXI.ColorMatrixFilter();
    const g = SILHOUETTE_GREY;
    // Every channel replaced by the one grey; alpha kept.
    filter.matrix = [
        0, 0, 0, 0, g,
        0, 0, 0, 0, g,
        0, 0, 0, 0, g,
        0, 0, 0, 1, 0,
    ];
    return filter;
}

/** Builds `silhouette`'s graphic of `animation` (sync when its sheets are
 * loaded), base layer only, grey, hidden until the draw step shows it. */
function buildSilhouette(silhouette: Silhouette, animation: Animation,
    world: World) {
    const displayAssets = world.resources.get(DisplayAssetDataResource);
    const space = world.resources.get(Space);
    if (!displayAssets || !space) {
        silhouette.loading = false;
        return;
    }
    const graphic = new AnimationGraphic({ displayAssets, animation });
    const finish = () => {
        silhouette.loading = false;
        if (silhouette.gone) {
            graphic.container.destroy({ children: true });
            return;
        }
        for (const [name, sprite] of graphic.sprites) {
            sprite.pixiSprite.visible = name === 'baseImage';
        }
        graphic.container.filters = [makeGrey()];
        graphic.container.zIndex = ZIndex.SHIP;
        graphic.container.visible = false;
        // A ship's silhouette: its heading the ship way (smooth_rotation.ts).
        graphic.shipRotation = true;
        graphic.rotation = silhouette.heading;
        silhouette.graphic = graphic;
        layerForZIndex(space, ZIndex.SHIP).addChild(graphic.container);
    };
    if (graphic.built) {
        finish();
    } else {
        graphic.buildPromise.then(finish, e => {
            silhouette.loading = false;
            console.warn('Gate silhouette failed to build:', e);
        });
    }
}

function drop(silhouettes: Map<string, Silhouette>, key: string) {
    const silhouette = silhouettes.get(key);
    silhouettes.delete(key);
    if (!silhouette) {
        return;
    }
    silhouette.gone = true;
    silhouette.graphic?.container.destroy({ children: true });
    silhouette.graphic = undefined;
}

/** Leaves the silhouette of an NPC that has just gone into a gate. */
const GateDepartureSilhouetteSystem = new System({
    name: 'GateDepartureSilhouetteSystem',
    events: [DeleteEvent],
    args: [NpcComponent, MovementStateComponent, AnimationComponent,
        GateSilhouettesResource, TimeResource, GetWorld] as const,
    step(npc, movement, animation, silhouettes, time, world) {
        const gate = gateEntered(npc, movement.position, world);
        if (!gate) {
            return;
        }
        const silhouette: Silhouette = {
            loading: true, gone: false, fadeStart: time.time,
            position: { x: movement.position.x, y: movement.position.y },
            heading: movement.rotation.angle,
        };
        silhouettes.set(`out:${gate}:${time.time}:${silhouettes.size}`,
            silhouette);
        buildSilhouette(silhouette, animation, world);
    },
});

const GateSilhouetteSystem = new System({
    name: 'GateSilhouetteSystem',
    args: [GateSilhouettesResource, TimeResource, CameraFocus, GetWorld,
        SingletonComponent] as const,
    step(silhouettes, time, camera, world) {
        const simNow = world.resources.get(SimulationTimeResource)?.time ?? 0;
        const pending = world.entities.get('npc spawner')?.components
            .get(NpcSpawnerComponent)?.gateArrivals ?? [];
        // Start loading a silhouette for every staged arrival as soon as
        // it is seen (it shows only for its last GATE_SILHOUETTE_MS).
        const live = new Set<string>();
        for (const arrival of pending) {
            const key = `in:${arrival.gate}:${arrival.emergeAt}`;
            live.add(key);
            if (silhouettes.has(key)) {
                continue;
            }
            const silhouette: Silhouette = {
                loading: true, gone: false, gate: arrival.gate,
                emergeAt: arrival.emergeAt, heading: arrival.heading,
            };
            silhouettes.set(key, silhouette);
            const gameData = world.resources.get(SimulationGameDataResource);
            if (!gameData) {
                silhouette.loading = false;
                continue;
            }
            gameData.data.Ship.get(arrival.ship).then(ship => {
                if (!silhouette.gone) {
                    buildSilhouette(silhouette, ship.animation, world);
                } else {
                    silhouette.loading = false;
                }
            }, e => {
                silhouette.loading = false;
                console.warn('Gate silhouette: no ship', arrival.ship, e);
            });
        }
        for (const [key, silhouette] of [...silhouettes]) {
            let alpha: number;
            let at: { x: number, y: number } | undefined;
            if (silhouette.gate !== undefined) {
                // An arrival: gone once the ship is out (off the list).
                if (!live.has(key)) {
                    drop(silhouettes, key);
                    continue;
                }
                alpha = arrivalSilhouetteAlpha(simNow, silhouette.emergeAt!);
                at = world.entities.get(silhouette.gate)?.components
                    .get(MovementStateComponent)?.position;
            } else {
                alpha = departureSilhouetteAlpha(
                    time.time - silhouette.fadeStart!);
                if (alpha <= 0) {
                    drop(silhouettes, key);
                    continue;
                }
                at = silhouette.position;
            }
            const graphic = silhouette.graphic;
            if (!graphic) {
                continue;
            }
            if (alpha <= 0 || !at) {
                graphic.container.visible = false;
                continue;
            }
            graphic.container.visible = true;
            graphic.container.alpha = alpha;
            graphic.container.position.set(
                camera.x + wrapNearestDelta(at.x - camera.x),
                camera.y + wrapNearestDelta(at.y - camera.y));
        }
    },
    // Placed against the camera ObjectDrawSystem placed everything else by.
    after: [ObjectDrawSystem],
});

/** For the headless frame recorder (scripts/npc_gate_arrival_frames.mjs):
 * the alphas of the silhouettes a display world shows. */
function exposeForRecorder() {
    if (typeof window === 'undefined') {
        return;
    }
    (window as unknown as Record<string, unknown>).novaGateSilhouettes =
        (world: World) =>
            [...world.resources.get(GateSilhouettesResource)?.values() ?? []]
                .filter(s => s.graphic?.container.visible)
                .map(s => s.graphic!.container.alpha);
}

export const GateSilhouettePlugin: Plugin = {
    name: 'GateSilhouettePlugin',
    build(world) {
        world.resources.set(GateSilhouettesResource, new Map());
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(GateDepartureSilhouetteSystem);
        world.addSystem(GateSilhouetteSystem);
        exposeForRecorder();
    },
    remove(world) {
        world.removeSystem(GateSilhouetteSystem);
        world.removeSystem(GateDepartureSilhouetteSystem);
        const silhouettes = world.resources.get(GateSilhouettesResource);
        for (const key of [...silhouettes?.keys() ?? []]) {
            drop(silhouettes!, key);
        }
        world.resources.delete(GateSilhouettesResource);
    },
};
