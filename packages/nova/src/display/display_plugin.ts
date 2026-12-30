import { Optional } from "nova_ecs/optional";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent, MovementSystem } from "nova_ecs/plugins/movement_plugin";
import { System } from "nova_ecs/system";
import * as PIXI from "pixi.js";
import { FrameSliceResource } from "../client/frame_slice.js";
import { AnimationPlugin } from "../nova_plugin/core/index.js";
import {
    defaultDiscoveryStore, DiscoveryStoreResource, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { AnimationGraphicPlugin, ObjectDrawSystem } from "./animation_graphic_plugin.js";
import { AsteroidDisplayPlugin } from "./asteroid_display_plugin.js";
import { BombDisplayPlugin } from "./bomb_display_plugin.js";
import { CargoBoxPlugin } from "./cargo_box_plugin.js";
import { BeamDisplayPlugin } from "./beam_display_plugin.js";
import { CloakSoundPlugin } from "./cloak_sound_plugin.js";
import { CursorPlugin } from "./cursor_plugin.js";
import { ExplosionPlugin } from "./explosion_plugin.js";
import { GateAnimationPlugin } from "./gate_animation_plugin.js";
import { StellarAnimationPlugin } from "./stellar_animation_plugin.js";
import { GateSilhouettePlugin } from "./gate_silhouette_plugin.js";
import { GateMapPlugin } from "./gate_map_plugin.js";
import { JumpFadePlugin } from "./jump_fade_plugin.js";
import { ParticlesPlugin } from "./particles_plugin.js";
import { PackedProjectilePlugin } from "./packed_projectile_renderer.js";
import { PlanetCornersPlugin } from "./planet_corners_plugin.js";
import { ProjectileFadePlugin } from "./projectile_fade_plugin.js";
import { ProjectileSpinPlugin } from "./projectile_spin_plugin.js";
import { ModelDrawPlugin } from "./models/model_draw_plugin.js";
import { MissionInfoPlugin } from "./mission_info_plugin.js";
import { StellarSetStringPlugin } from "./stellar_set_string_plugin.js";
import { MissionSetStringPlugin } from "./mission_set_string_plugin.js";
import { MovementExtrapolationPlugin } from "./movement_extrapolation_plugin.js";
import { HailDialogPlugin } from "./hail_dialog_plugin.js";
import { PlayerInfoPlugin } from "./player_info_plugin.js";
import {
    DisplayScaleResource, ScreenSizePlugin, WorldScreenSize,
} from "./screen_size_plugin.js";
import { ShipAnimationPlugin } from "./ship_animation_plugin.js";
import { ShipPhysicsDisplayPlugin } from "./ship_physics_display_plugin.js";
import { CloakDisplayPlugin } from "./cloak_display_plugin.js";
import { SoundPlugin } from "./sound_plugin.js";
import { SpaceportPlugin } from "./spaceport_plugin.js";
import { BoardingDisplayPlugin } from "./boarding_plugin.js";
import { MissionShipDonePlugin } from "./mission_ship_done_plugin.js";
import { ShipMissionOfferPlugin } from "./ship_mission_offer_plugin.js";
import {
    CameraFocus, createSpaceLayers, destroySpaceLayers, Space, SpaceLayersResource,
} from "./space_resource.js";
import { DisplayRoot, Stage, WorldLayer } from "./stage_resource.js";
import { starfield } from "./starfield_plugin.js";
import { SystemEnvironmentPlugin } from "./system_environment_plugin.js";
import { StarmapPlugin } from "./starmap_plugin.js";
import { StatusBarPlugin } from "./status_bar.js";
import { StatusBarResource } from "./status_bar_resource.js";
import { StatusMessagePlugin } from "./status_message_plugin.js";
import { SpeedIndicatorPlugin } from "./speed_indicator_plugin.js";
import { EscortPanelPlugin } from "./escort_panel_plugin.js";
import { DrawTargetCornersSystem, TargetCornersPlugin } from "./target_corners_plugin.js";
import { UiSoundTriggersPlugin } from "./ui_sound_triggers_plugin.js";


/**
 * Where the world view's origin goes: the centre of the part of the
 * window the status bar does not cover.
 *
 * `statusBarWidth` is a UI-LAYER measurement, so it is multiplied by the
 * UI scale to become a distance in world-layer units — otherwise a
 * scaled-up status bar would shove the camera by the wrong amount.
 * `screen` is the WORLD-logical viewport, which the global scale shrinks.
 */
export function cameraCentre(screen: { x: number, y: number },
    statusBarWidth: number, uiScale: number): { x: number, y: number } {
    return {
        x: (screen.x - statusBarWidth * uiScale) / 2,
        y: screen.y / 2,
    };
}

const CenterShipSystem = new System({
    name: 'CenterShipPlugin',
    args: [Space, CameraFocus, MovementStateComponent, Optional(StatusBarResource),
        WorldScreenSize, DisplayScaleResource, PlayerShipSelector] as const,
    step(space, cameraFocus, movementState, statusBar, screen, scale) {
        const centre = cameraCentre(screen, statusBar?.width ?? 0, scale.ui);
        space.position.x = -movementState.position.x + centre.x;
        space.position.y = -movementState.position.y + centre.y;
        // Publish the camera focus so per-entity draw systems can pick the
        // toroidal copy of each position nearest the player (loop-boundary
        // rendering). Reuse the object to avoid per-frame allocation.
        cameraFocus.x = movementState.position.x;
        cameraFocus.y = movementState.position.y;
    },
    // The camera must read the position MovementExtrapolationPlugin
    // integrated THIS step, or the player ship drifts off-center by one
    // frame of motion.
    // ObjectDrawSystem is a #156 pin (shared: MovementState, CameraFocus).
    after: [MovementSystem, ObjectDrawSystem],
    // #156 pin (shared: *).
    before: [DrawTargetCornersSystem],
});

const starfieldPlugin = starfield();

/**
 * The display world's plugins. Their registration order below does not
 * decide the system order: the World sorts by declared edges and
 * tie-breaks unconstrained pairs by name (#156). The '#156 pins' on
 * the display systems record the order this list gave them while the
 * tie-break was registration order (62 edges, derived mechanically
 * from the pairs whose args share state — see nova_ecs/ambiguities),
 * so the picture is drawn in exactly the order it always was. A pin
 * may go once the pair provably does not interact; the display world
 * has no ambiguity guard of its own yet (it needs a headless build).
 */
export const Display: Plugin = {
    name: 'Display',
    async build(world) {
        // Two layers under one root, so the UI can be scaled on its own
        // (display_scale.ts): the world view never moves with the UI
        // scale, and every UI element keeps adding itself to `Stage`
        // exactly as before.
        const root = new PIXI.Container();
        root.name = 'DisplayRoot';
        const worldLayer = new PIXI.Container();
        worldLayer.name = 'WorldLayer';
        const stage = new PIXI.Container();
        stage.name = 'Stage';
        root.addChild(worldLayer, stage);
        const space = new PIXI.Container();
        space.name = 'Space';
        const spaceLayers = createSpaceLayers(space);
        worldLayer.addChild(space);
        world.resources.set(DisplayRoot, root);
        world.resources.set(WorldLayer, worldLayer);
        world.resources.set(Stage, stage);
        world.resources.set(Space, space);
        world.resources.set(SpaceLayersResource, spaceLayers);
        // Seeded before AnimationGraphicPlugin/StatusBarPlugin add the draw
        // systems that read it; CenterShipSystem refreshes it each frame.
        world.resources.set(CameraFocus, { x: 0, y: 0 });
        // The pilot's discovery record, for the star map, the gate map
        // and the navigation readout (StatusBarPlugin). The client's one
        // store unless whoever built this world already gave it another
        // (a spec's throwaway): the record outlives this world by design
        // (discovery_store.ts), so it is looked up, never made, here.
        if (!world.resources.get(DiscoveryStoreResource)) {
            world.resources.set(DiscoveryStoreResource,
                defaultDiscoveryStore());
        }
        const slice = world.resources.get(FrameSliceResource);
        const add = async (plugin: Plugin) => {
            await world.addPlugin(plugin);
            if (slice) {
                await slice.yieldIfOver();
            }
        };
        await add(ScreenSizePlugin);
        // Before StatusBarPlugin and UiSoundTriggersPlugin: both read the
        // derived ShipPhysicsComponent, which does not cross the bridge.
        await add(ShipPhysicsDisplayPlugin);
        // Same reason, for the radar's cloak visibility and the cloak
        // scanner's on-screen reveal (StatusBarPlugin, ShipAnimationPlugin).
        await add(CloakDisplayPlugin);
        // Keeps motion advancing on wall-clock time between simulation
        // snapshots; every draw system that declares `after:
        // [MovementSystem]` (ObjectDrawSystem, CenterShipSystem) then
        // reads the freshly integrated positions.
        await add(MovementExtrapolationPlugin);
        await add(starfieldPlugin);
        // After the starfield so it can hide it on negative murk.
        await add(SystemEnvironmentPlugin);
        await add(StatusBarPlugin);
        await add(StatusMessagePlugin);
        await add(SpeedIndicatorPlugin);
        // The escort command panel (`e`). Its controller filters in-space
        // key presses (client/game_session.ts emitControlEvents).
        await add(EscortPanelPlugin);
        await add(AnimationPlugin);
        await add(AnimationGraphicPlugin);
        await add(PackedProjectilePlugin);
        world.addSystem(CenterShipSystem);
        await add(TargetCornersPlugin);
        await add(ParticlesPlugin);
        await add(ExplosionPlugin);
        await add(AsteroidDisplayPlugin);
        await add(CargoBoxPlugin);
        await add(BombDisplayPlugin);
        await add(BeamDisplayPlugin);
        await add(PlanetCornersPlugin);
        // Fades projectile sprites over the final 32/falloff frames of
        // their flight (wëap Falloff). After AsteroidDisplayPlugin since
        // both read the mirrored SimulationTimeResource for a sim-clock
        // fade; needs AnimationGraphicPlugin (added above) for the
        // graphic component and ObjectDrawSystem.
        await add(ProjectileFadePlugin);
        // Cycles a spinning shot's sprite frames on the sim clock instead
        // of picking one from its heading (wëap Flags 0x0001, rate from
        // BeamWidth). Same requirements as the fade above: the mirrored
        // SimulationTimeResource, and AnimationGraphicPlugin for the
        // graphic component and ObjectDrawSystem, which it overrides.
        await add(ProjectileSpinPlugin);
        // The starmap, player info and mission info must precede the
        // spaceport: SpaceportProvider consumes their OpenStarmapResource
        // / OpenPlayerInfoResource / OpenMissionInfoResource (the docked
        // 'm', 'p' and 'i' keys).
        await add(StarmapPlugin);
        await add(PlayerInfoPlugin);
        await add(MissionInfoPlugin);
        // Pays the OnDominate / OnRelease the simulation owes the pilot.
        await add(StellarSetStringPlugin);
        // Runs OnShipDone / an in-flight OnFailure the moment the
        // simulation marks them owed.
        await add(MissionSetStringPlugin);
        // Before both of its triggers (the hail key and the boarding
        // dialogs): each of them calls presentShipOffer, which needs the
        // shared offer popup this plugin owns.
        await add(ShipMissionOfferPlugin);
        // Owns the ShipDoneText popup, which BoardingDisplayPlugin below
        // presents through for board/rescue goals — so it must be built
        // first, for the same reason ShipMissionOfferPlugin is.
        await add(MissionShipDonePlugin);
        await add(HailDialogPlugin);
        await add(SpaceportPlugin);
        // BoardingDisplayPlugin builds several PIXI.Text dialogs; start it on
        // a fresh slice when time-slicing so it does not stack on prior work.
        if (slice && slice.elapsed() > 1) {
            await slice.yieldNow();
        }
        // After the spaceport so the plunder/capture dialogs render over
        // the in-flight view; driven by the synced BoardingComponent.
        await add(BoardingDisplayPlugin);
        await add(GateMapPlugin);
        await add(GateAnimationPlugin);
        await add(StellarAnimationPlugin);
        await add(GateSilhouettePlugin);
        await add(SoundPlugin);
        await add(CloakSoundPlugin);
        // After SoundPlugin so UiSoundSystem is present to play what these
        // triggers emit.
        await add(UiSoundTriggersPlugin);
        await add(ShipAnimationPlugin);
        await add(ModelDrawPlugin);
        await add(JumpFadePlugin);
        // Last, so the cursor's container sits on top of the whole view.
        await add(CursorPlugin);
    },
    async remove(world) {
        const slice = world.resources.get(FrameSliceResource);
        const remove = async (plugin: Plugin) => {
            if (world.plugins && !world.plugins.has(plugin)) {
                return;
            }
            await world.removePlugin(plugin);
            if (slice) {
                await slice.yieldIfOver();
            }
        };
        await remove(CursorPlugin);
        await remove(JumpFadePlugin);
        await remove(ModelDrawPlugin);
        await remove(ShipAnimationPlugin);
        await remove(UiSoundTriggersPlugin);
        await remove(CloakSoundPlugin);
        await remove(SoundPlugin);
        await remove(SystemEnvironmentPlugin);
        await remove(GateSilhouettePlugin);
        await remove(StellarAnimationPlugin);
        await remove(GateAnimationPlugin);
        await remove(GateMapPlugin);
        await remove(BoardingDisplayPlugin);
        await remove(SpaceportPlugin);
        await remove(HailDialogPlugin);
        await remove(MissionShipDonePlugin);
        await remove(ShipMissionOfferPlugin);
        await remove(MissionSetStringPlugin);
        await remove(StellarSetStringPlugin);
        await remove(MissionInfoPlugin);
        await remove(PlayerInfoPlugin);
        await remove(StarmapPlugin);
        await remove(PlanetCornersPlugin);
        await remove(BeamDisplayPlugin);
        await remove(ProjectileFadePlugin);
        await remove(ProjectileSpinPlugin);
        await remove(BombDisplayPlugin);
        await remove(CargoBoxPlugin);
        await remove(AsteroidDisplayPlugin);
        await remove(ExplosionPlugin);
        await remove(ParticlesPlugin);
        await remove(TargetCornersPlugin);

        world.removeSystem(CenterShipSystem);

        await remove(PackedProjectilePlugin);
        await remove(AnimationGraphicPlugin);
        await remove(AnimationPlugin);
        await remove(EscortPanelPlugin);
        await remove(StatusBarPlugin);
        await remove(SpeedIndicatorPlugin);
        await remove(StatusMessagePlugin);
        await remove(starfieldPlugin);
        await remove(MovementExtrapolationPlugin);
        await remove(CloakDisplayPlugin);
        await remove(ShipPhysicsDisplayPlugin);
        await remove(ScreenSizePlugin);

        const worldLayer = world.resources.get(WorldLayer);
        const space = world.resources.get(Space);
        if (worldLayer && space) {
            worldLayer.removeChild(space);
        }
        const root = world.resources.get(DisplayRoot);
        root?.removeChildren();
        if (space) {
            destroySpaceLayers(space);
        }
        // The four layer containers are this world's own: destroy them
        // (WITHOUT children — every plugin above has taken its objects
        // down, and anything still parented here is somebody else's, e.g.
        // a pooled sprite, so it is only detached). Review #40.
        for (const layer of [space, world.resources.get(Stage), worldLayer,
            root]) {
            layer?.destroy();
        }

        world.resources.delete(DisplayRoot);
        world.resources.delete(WorldLayer);
        world.resources.delete(Stage);
        world.resources.delete(Space);
        world.resources.delete(SpaceLayersResource);
        world.resources.delete(CameraFocus);
    }
};
