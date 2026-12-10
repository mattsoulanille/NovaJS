import { Position, wrapNearestDelta } from "nova_ecs/datatypes/position";
import { Optional } from "nova_ecs/optional";
import { Plugin } from "nova_ecs/plugin";
import { MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { Query } from "nova_ecs/query";
import { Resource } from "nova_ecs/resource";
import { System } from "nova_ecs/system";
import type { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import { SimulationGameDataResource, SystemIdResource } from '../nova_plugin/core/index.js';
import { OutfitsState, OutfitsStateComponent, sumOutfitField } from "../nova_plugin/ship/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { AnimationGraphicComponent, ObjectDrawSystem } from "./animation_graphic_plugin.js";
import { ShipAnimationSystem, ShipBaseSetAnimationSystem } from "./ship_animation_plugin.js";
import { PixiAppResource } from "./pixi_app_resource.js";
import { StarfieldResource, StarfieldSystem } from "./starfield_plugin.js";
import { DisplayRoot, WorldLayer } from "./stage_resource.js";
import {
    applyGraphicFade, FADE_LEVELS, MURK_DISTANCE_UNIT_SQ, murkVisibility,
} from "./quantized_fade.js";
import { enhancementEnabled } from "../enhancements.js";

/**
 * Per-system visual environment: background colour and murk.
 *
 * Both are static per-system data (from the sÿst resource), read here
 * display-side so they never touch the deterministic simulation. See the
 * EVN Bible's sÿst docs for the semantics:
 *  - Background colour renders behind the starfield (black if zero).
 *  - Murk (0-100) is dust obscuring the view. Each space object fades into
 *    the background colour with distance from the player's ship (murk
 *    controls how aggressive that falloff is), the starfield dims with murk
 *    (every depth alike, as the original's), and a subtle background-coloured haze
 *    overlays the scene. A negative murk value is treated as zero murk but
 *    also hides the starfield.
 */

/** How murk is currently being applied, and the hook outfits use to modify it. */
export interface MurkState {
    /** The system's base murk (0-100), straight from the sÿst resource. */
    readonly systemMurk: number;
    /**
     * Amount of murk removed by outfits (the "murk modifier" outfit
     * modifier, EVN Bible / ResForge outf case 28: "the amount by which to
     * increase or decrease the current system's murkiness level"). Positive
     * clears murk (extending how far the player can see); negative deepens
     * it. The effective murk is clamped to 0-100. Defaults to 0; an outfit
     * hook can change it.
     */
    murkReduction: number;
}

export const MurkResource = new Resource<MurkState>('Murk');

/** The effective murk after outfit reductions, clamped to 0-100. */
export function effectiveMurk(murk: MurkState): number {
    return Math.max(0, Math.min(100, murk.systemMurk - murk.murkReduction));
}

/**
 * How much of an object murk leaves visible at a given distance from the
 * player's ship, as an alpha in [0, 1]:
 *     alpha = 1 - murk * d^2 / (32 * 82944)
 * MEASURED (reference "Murk and fades (murk)", 2026-12-03): the original
 * fades an object in 32 steps, 32 - floor(murk * d^2 / 82944), with no
 * clear zone around the ship, gone at d = 1629 / sqrt(murk) px (163 px
 * at murk 100, 230 at 50, 515 at 10, 940 at the stock minimum 3); this is
 * the same curve without the steps (quantized_fade.ts murkLevel; the
 * Smooth fades enhancement picks which one is drawn). It replaced a
 * NovaJS guess (a clear half and a linear outer half, gone at
 * 120 * 100 / murk px) that kept low-murk systems far too clear.
 *
 * Because the renderer background is already the system's background colour,
 * fading alpha toward zero blends the object into that colour with no
 * per-pixel tint math. Murk-clearing outfits (murkReduction) lower the
 * effective murk, which extends the vanishing range and softens the falloff.
 */
export function murkAlpha(distance: number, murk: MurkState): number {
    return murkVisibility(distance, effectiveMurk(murk));
}

/**
 * How much murk 100 dims a star. Measured on the original (starfield,
 * docs/reference_experiments.md "Starfield (starfield)"): in Holpa (murk
 * 50, background #180808) every star is still drawn, the brightest
 * sprite's white centre comes out #bdadad, and the slowest and fastest
 * stars of one sprite come out alike, so the dimming does not depend on a
 * star's depth. 0.4 puts murk 50 at alpha 0.8, which under the ambient
 * haze lands within ~10 of that #bdadad (GUESS: linear in murk, only
 * murk 50 measured).
 */
const STAR_DIM_AT_FULL_MURK = 0.4;

/**
 * How much of a star murk leaves visible, as an alpha in [0, 1]. Stars dim
 * with murk, the same at every depth:
 *     alpha = 1 - (murk / 100) * 0.4
 * so even at murk 100 the starfield keeps alpha 0.6 (the real engine shows
 * stars through the murk). `factor` (the star's parallax factor) is unused
 * since the starfield measurement; it stays in the signature for the
 * Starfield.dim hook.
 */
export function starfieldMurkAlpha(_factor: number, murk: MurkState): number {
    const m = effectiveMurk(murk);
    return Math.max(0, 1 - (m / 100) * STAR_DIM_AT_FULL_MURK);
}

/**
 * The strongest alpha of the ambient haze overlay: a background-coloured
 * sheet over the whole scene whose alpha is murk / 100 * this. It supplies
 * the "there's dust here" atmosphere; the per-object distance fade does the
 * gameplay-relevant hiding. A NovaJS addition: the original has no haze
 * (measured: a ship beside the player is drawn to the pixel at murk 100),
 * so it shows only with Smooth fades on.
 */
export const AMBIENT_HAZE_MAX_ALPHA = 0.3;

/**
 * Larger than any realistic viewport, so the ambient haze never needs
 * resizing.
 */
const HAZE_SIZE = 16384;

/** The system's background colour from its sÿst resource (0x000000 if zero). */
export const SystemBackgroundColorResource =
    new Resource<number>('SystemBackgroundColor');

/** The ambient haze overlay. Module-private: not part of the murk API. */
const MurkHazeResource = new Resource<PIXI.Graphics>('MurkHaze');

const PlayerPositionQuery =
    new Query([MovementStateComponent, PlayerShipSelector] as const);

/**
 * Where the murk is measured from: the player's ship while it is in the
 * world, and where it last was while it is not.
 *
 * Docked at a HYPERGATE the ship is out of the world (client/docking.ts,
 * as at a spaceport) while the gate map is drawn over this system's space,
 * which keeps running behind it until the pick's white-out or the
 * lift-off. The camera stays where the ship was (CenterShipSystem only
 * moves it with a ship), and so does the murk: measuring from "no player"
 * drew every object at full alpha, and the murk vanished the moment the
 * ship landed on the gate (Matthew, 2026-11-29: "Murk seems to disappear
 * when landing on a hypergate."; scripts/murk_transit_browser.mjs). A
 * hyperjump leaves its world under the hyperspace layer and a wormhole
 * tears its world down at once, so neither shows such a frame. Undefined
 * until this world first has the player's ship (a destination world
 * before the ship is inserted, under the jump white or the hyperspace
 * layer).
 */
export interface MurkCentre {
    position?: Position;
}
export const MurkCentreResource = new Resource<MurkCentre>('MurkCentre');

/**
 * Fades each space object into the background colour based on its distance
 * from the player's ship (or, while the ship is out of the world, from
 * where it last was: MurkCentre). The player's own ship is at distance
 * zero, so it always renders fully. Runs every frame after
 * ObjectDrawSystem so pooled graphics reacquired by new entities pick up
 * the right alpha immediately.
 *
 * Drawn through applyGraphicFade (quantized_fade.ts): a plain container
 * alpha with Smooth fades on, else the original's 32-step fade filter
 * (the container alpha then stays 1).
 *
 * Alpha ownership: this system owns every graphic's CONTAINER alpha.
 * Systems that fade specific entities further (e.g. DebrisDrawSystem)
 * write the child sprite alphas instead; PIXI multiplies alpha down
 * the tree, so the effects compose without two systems fighting over
 * one property. The one whole-graphic fade that is not murk — a ship's
 * cloak — is published by ShipAnimationSystem as
 * AnimationGraphic.cloakAlpha and multiplied in here, which is why this
 * system runs after it: it used to run before, and the cloak write
 * (1.0 for every uncloaked ship) replaced the murk fade every frame, so
 * in a murky system ships alone never faded with distance.
 */
export const MurkFadeSystem = new System({
    name: 'MurkFadeSystem',
    args: [MurkResource, MurkCentreResource, AnimationGraphicComponent,
        MovementStateComponent, PlayerPositionQuery,
        Optional(SystemBackgroundColorResource)] as const,
    step(murk, centre, graphic, movementState, players, background) {
        const player = players[0];
        if (player) {
            // Position is immutable, so keeping the reference is safe.
            centre.position = player[0].position;
        }
        if (graphic.container.visible === false) {
            return;
        }
        const effMurk = effectiveMurk(murk);
        const cloakAlpha = graphic.cloakAlpha;
        // Fast path: clear system + uncloaked + already at full alpha with no
        // fade filter attached (covers >95% of frames with zero work).
        if (effMurk === 0 && cloakAlpha === 1
            && graphic.container.alpha === 1
            && !(graphic.container.filters?.length)
            && (!graphic.addContainer
                || (graphic.addContainer.alpha === 1
                    && !(graphic.addContainer.filters?.length)))) {
            return;
        }
        const smooth = enhancementEnabled('enhSmoothFades');
        const centrePos = centre.position;
        if (!centrePos || effMurk === 0) {
            applyGraphicFade(graphic, 1, cloakAlpha, background ?? 0, smooth);
            return;
        }
        const dx = wrapNearestDelta(movementState.position.x - centrePos.x);
        const dy = wrapNearestDelta(movementState.position.y - centrePos.y);
        const lost = effMurk * (dx * dx + dy * dy)
            / (MURK_DISTANCE_UNIT_SQ * FADE_LEVELS);
        const mAlpha = lost <= 0 ? 1 : lost >= 1 ? 0 : 1 - lost;
        applyGraphicFade(graphic, mAlpha, cloakAlpha, background ?? 0, smooth);
    },
    after: [ObjectDrawSystem, ShipAnimationSystem],
    // #156 pin (shared: AnimationGraphic).
    before: [ShipBaseSetAnimationSystem],
});

/** The effective murk each starfield was last dimmed for. */
const appliedStarfieldMurk = new WeakMap<object, number>();

/**
 * Keeps the ambient haze and starfield dimming in sync with the effective
 * murk, so murk-modifier outfits (murkReduction) take effect immediately.
 * The starfield's stars are only re-dimmed when the effective murk actually
 * changes, since that touches every star sprite.
 */
const MurkAmbienceSystem = new System({
    name: 'MurkAmbienceSystem',
    args: [MurkResource, MurkHazeResource, Optional(StarfieldResource),
        PlayerShipSelector] as const,
    step(murk, haze, starfield) {
        const m = effectiveMurk(murk);
        haze.alpha = enhancementEnabled('enhSmoothFades')
            ? (m / 100) * AMBIENT_HAZE_MAX_ALPHA : 0;
        if (starfield && starfield.container.visible &&
            appliedStarfieldMurk.get(starfield) !== m) {
            appliedStarfieldMurk.set(starfield, m);
            starfield.dim(factor => starfieldMurkAlpha(factor, murk));
        }
    },
    // #156 pin (shared: ShipControl, Starfield): SystemEnvironmentPlugin
    // registers after the starfield.
    after: [StarfieldSystem],
});

/**
 * Feeds the murk-modifier outfits (oütf ModType 28) into the murk display:
 * sums the player ship's owned outfits' murkClear and writes it to
 * MurkResource.murkReduction. Display-only — murk never touches the
 * deterministic simulation, so this reads the player's outfits directly here
 * rather than through a synced component. A stock Sensor Boost (nova:203)
 * clears 3 murk; several stack.
 *
 * Runs every frame (cheap: a handful of outfits) so buying/selling a Sensor
 * Boost updates the murk immediately, and MurkAmbienceSystem picks up the new
 * effective murk on the same tick.
 */
export const MurkOutfitSystem = new System({
    name: 'MurkOutfitSystem',
    args: [MurkResource, OutfitsStateComponent, SimulationGameDataResource,
        PlayerShipSelector] as const,
    step(murk, outfits, gameData) {
        const cleared = playerMurkClear(outfits, gameData);
        if (cleared !== undefined) {
            (murk as { murkReduction: number }).murkReduction = cleared;
        }
    },
    // #156 pin (shared: ShipControl, Murk).
    after: [MurkAmbienceSystem],
});

/** Sums murkClear over the player's outfits (undefined until data caches). */
function playerMurkClear(outfits: OutfitsState,
    gameData: SimulationGameDataInterface): number | undefined {
    return sumOutfitField(outfits, gameData, o => o.murkClear);
}

/**
 * Which display world currently owns `app.renderer.background.color`.
 * While a departing system's display stays on screen during an uncovered
 * transition (wormhole / mission move), the destination builds off-stage
 * without clobbering the departing background; when the two swap, the
 * destination takes ownership via {@link applySystemBackground} so the
 * departing world's teardown leaves the destination's background alone.
 */
const backgroundOwners = new WeakMap<PIXI.Application, World>();

/**
 * Applies `world`'s system background colour to its PIXI renderer and claims
 * ownership so another world's teardown cannot reset it to black.
 */
export function applySystemBackground(world: World): void {
    const app = world.resources.get(PixiAppResource);
    if (!app?.renderer?.background) {
        return;
    }
    app.renderer.background.color =
        world.resources.get(SystemBackgroundColorResource) ?? 0x000000;
    backgroundOwners.set(app, world);
}

function hasOtherVisibleDisplayRoot(app: PIXI.Application, world: World):
    boolean {
    const ownRoot = world.resources.get(DisplayRoot);
    return app.stage?.children?.some(
        child => child.name === 'DisplayRoot' && child.visible
            && child !== ownRoot) ?? false;
}

export const SystemEnvironmentPlugin: Plugin = {
    name: 'SystemEnvironment',
    async build(world) {
        const gameData = world.resources.get(SimulationGameDataResource);
        if (!gameData) {
            throw new Error('Expected SimulationGameData resource to exist');
        }
        const systemId = world.resources.get(SystemIdResource);
        if (!systemId) {
            throw new Error('Expected SystemId resource to exist');
        }
        const app = world.resources.get(PixiAppResource);
        if (!app) {
            throw new Error('Expected PIXI App resource to exist');
        }

        const systemData = await gameData.data.System.get(systemId);

        // Background colour: renders behind everything, and is what murk
        // fades objects into. Zero is pure black, which is also PIXI's
        // default, so a normal system looks unchanged. Defer applying it if
        // another display world is still visibly drawn on the stage (a
        // wormhole/move holding the departing view until arrival).
        world.resources.set(SystemBackgroundColorResource,
            systemData.backgroundColor);
        if (!hasOtherVisibleDisplayRoot(app, world)) {
            applySystemBackground(world);
        }

        const murkState: MurkState = {
            systemMurk: Math.max(0, systemData.murk),
            murkReduction: 0,
        };
        world.resources.set(MurkResource, murkState);
        world.resources.set(MurkCentreResource, {});

        // A negative murk value hides the starfield (Bible: "less than zero
        // is equivalent to zero murk but also hides the starfield").
        // Positive murk dims it: dust obscures the stars too.
        const starfield = world.resources.get(StarfieldResource);
        if (starfield) {
            if (systemData.murk < 0) {
                starfield.container.visible = false;
            } else {
                appliedStarfieldMurk.set(starfield, effectiveMurk(murkState));
                starfield.dim(factor => starfieldMurkAlpha(factor, murkState));
            }
        }

        // The ambient haze: a subtle background-coloured sheet over the whole
        // scene. It goes in the WORLD layer, above the starfield and the
        // ships and below every UI element (the UI layer draws after this
        // one), so the status bar and the dialogs stay unhazed. It sells
        // the dust without hiding anything by itself.
        const worldLayer = world.resources.get(WorldLayer);
        if (worldLayer) {
            const haze = new PIXI.Graphics();
            haze.name = 'MurkHaze';
            haze.beginFill(systemData.backgroundColor, 1);
            haze.drawRect(0, 0, HAZE_SIZE, HAZE_SIZE);
            haze.endFill();
            haze.alpha = enhancementEnabled('enhSmoothFades')
                ? (effectiveMurk(murkState) / 100) * AMBIENT_HAZE_MAX_ALPHA : 0;
            worldLayer.addChild(haze);
            world.resources.set(MurkHazeResource, haze);
            world.addSystem(MurkAmbienceSystem);
        }

        world.addSystem(MurkFadeSystem);
        world.addSystem(MurkOutfitSystem);
    },
    remove(world) {
        world.removeSystem(MurkFadeSystem);
        world.removeSystem(MurkOutfitSystem);
        world.removeSystem(MurkAmbienceSystem);

        const app = world.resources.get(PixiAppResource);
        if (app && backgroundOwners.get(app) === world) {
            if (app.renderer?.background) {
                app.renderer.background.color = 0x000000;
            }
            backgroundOwners.delete(app);
        }
        world.resources.delete(SystemBackgroundColorResource);

        const starfield = world.resources.get(StarfieldResource);
        if (starfield) {
            starfield.dim(() => 1);
        }

        const worldLayer = world.resources.get(WorldLayer);
        const haze = world.resources.get(MurkHazeResource);
        if (worldLayer && haze) {
            worldLayer.removeChild(haze);
        }
        world.resources.delete(MurkHazeResource);
        world.resources.delete(MurkResource);
        world.resources.delete(MurkCentreResource);
    }
};
