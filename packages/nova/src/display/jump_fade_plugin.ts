import { isLeft } from 'fp-ts/lib/Either.js';
import * as t from 'io-ts';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import type { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { Subscription } from 'rxjs';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { DisplayAssetDataResource, SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { FinishJumpEvent, JumpComponent, jumpBurnMs, WARP_OUT_SOUND, WARP_UP_SOUND, WARP_UP_X2_SOUND } from '../nova_plugin/travel/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import {
    dropJumpStarfield, jumpStarfield, ScreenCover, ScreenRect,
    startJumpStarfield,
} from './jump_starfield.js';
import { PixiAppResource } from './pixi_app_resource.js';
import { playLocalShipSound } from './sound_plugin.js';
import { ShipBaseSetAnimationSystem } from "./ship_animation_plugin.js";
import type { StatusBar } from './status_bar.js';
import { statusBarIdForShip } from './status_bar_interface.js';
import { StatusBarResource } from './status_bar_resource.js';

/**
 * How the origin -> destination transition is drawn.
 * - 'flash': the reference engine's behavior — no fade during the
 *   departure burn, and a hard white flash at the transition (a jump or
 *   a hypergate; never a wormhole). MEASURED (reference "The hyperspace
 *   white flash, 2026-11-28"): the original draws ONE white frame
 *   between the departing system's last frame and the destination's
 *   first, with no ramp either way: one 60 Hz refresh (16.7 ms) in 19 of
 *   20 jumps into empty systems, one or two (16.7-33 ms, about 25 ms on
 *   average) into stock systems with traffic, never more; its frame is
 *   about 18 ms (56 fps on the reference iMac). NovaJS's destination
 *   takes longer than that to load (a worker, a room, the assets: always
 *   several drawn frames, about a second). A HYPERJUMP spends the load
 *   in hyperspace (jump_starfield.ts: the ship flying on over the stars
 *   it left) and then shows the one white frame on the destination's
 *   first frame; a HYPERGATE's white stays up through the load, and the
 *   destination's first frame clears it.
 * - 'fade': a gentler alternative — the screen gradually whitens over
 *   the departure burn and fades back in over the arrival
 *   deceleration.
 * Purely display-side (never simulation state), so it is a
 * client-local setting: the persistent default lives in
 * settings/settings.json ({"jumpVisual": ...}) and it can be switched
 * live from the console via `novaSettings.jumpVisual = 'fade'`.
 */
export type JumpVisual = 'flash' | 'fade';
const DisplaySettingsType = t.partial({
    jumpVisual: t.union([t.literal('flash'), t.literal('fade')]),
});

const jumpVisualSetting = { mode: 'flash' as JumpVisual, loaded: false };
export function getJumpVisual(): JumpVisual {
    return jumpVisualSetting.mode;
}
export function setJumpVisual(mode: JumpVisual) {
    jumpVisualSetting.mode = mode;
}

/**
 * A player ship in the world it left for this long (of its own steps)
 * means a failed transit put the ship back (transit_recovery.ts 'gate'),
 * so that world may clear the white after all; the departing world's
 * last step or two before its teardown must not. Not a measurement.
 */
const DEPARTED_RETURN_MS = 250;
/** How quickly the overlay clears if a jump ends without the usual
 * arrival ramp (units of full-fades per second; fade mode only). */
const FALLBACK_FADE_RATE = 2;

/** The overlay's name on the app stage, which is where it is found. */
const JUMP_FADE_OVERLAY_NAME = 'JumpFadeOverlay';
/** The departing status bar's stand-in, also on the app stage. */
const JUMP_BAR_SNAPSHOT_NAME = 'JumpStatusBarSnapshot';
/**
 * How long a destination world may take to put its own status bar in
 * place before the departing bar's stand-in is dropped anyway, so a bar
 * that never settles cannot leave a frozen copy up for good. Counted on
 * the destination's clock from its first JumpFadeSystem step, and NOT
 * while an interface swap is in flight: under load (a CPU-throttled
 * headless run) the swap's asset load alone outlasted 2 s, and dropping
 * the stand-in then showed the civilian bar. The hard cap bounds a swap
 * that never settles.
 */
const BAR_HANDOVER_TIMEOUT_MS = 2000;
const BAR_HANDOVER_HARD_TIMEOUT_MS = 10000;

export type { ScreenRect } from './jump_starfield.js';

/**
 * The white cover: everything but the status bar (ScreenCover's hole).
 * The reference engine whitens the space view and leaves the bar as it
 * was.
 */
export class JumpFadeOverlay extends ScreenCover {}

/**
 * The white overlay is OWNED BY THE PIXI APP'S ROOT STAGE, not by the
 * per-system display world: display worlds are torn down and rebuilt
 * across a system transition, and the screen must stay covered (white,
 * or a hyperjump's starfield, jump_starfield.ts, which lives the same
 * way) from the moment the departing world vanishes until the
 * destination world has loaded and the arriving ship is visible again.
 * So it lives exactly as
 * long as it is attached there — found by name on every world build,
 * made on the first, and taken down by {@link resetJumpFade} when the
 * session ends (browser.ts's teardownGame). No module state: a second
 * app, or a session after a reset, starts with no overlay at all.
 * Display-only; never part of the simulation.
 */
function jumpFadeOverlay(app: PIXI.Application): JumpFadeOverlay {
    const existing = app.stage.getChildByName(JUMP_FADE_OVERLAY_NAME);
    if (existing instanceof JumpFadeOverlay) {
        return existing;
    }
    const overlay = new JumpFadeOverlay();
    overlay.name = JUMP_FADE_OVERLAY_NAME;
    overlay.cover({ width: 1, height: 1 });
    overlay.alpha = 0;
    overlay.eventMode = 'none';
    app.stage.addChild(overlay);
    return overlay;
}

/**
 * THE STATUS BAR ACROSS A JUMP. The bar belongs to the display world, so
 * the departing world takes it down and the destination builds a new one
 * — at ScreenSizePlugin's window-sized seed position (too far right under
 * any UI or global scale, until the destination steps its first
 * ResizeEvent) and with the default civilian interface (until the
 * player's ship is in the new world for SelectStatusBarInterface to
 * read). Neither may show. So at the departure instant the bar is copied
 * into a texture shown at the same screen rectangle on the app stage,
 * above everything, and that stand-in stays until the destination's own
 * bar is flush right with the player's interface (releaseBarSnapshot).
 */
export function jumpBarSnapshot(app: PIXI.Application):
    PIXI.Sprite | undefined {
    const existing = app.stage.getChildByName(JUMP_BAR_SNAPSHOT_NAME);
    return existing instanceof PIXI.Sprite ? existing : undefined;
}

function dropBarSnapshot(app: PIXI.Application) {
    const snapshot = jumpBarSnapshot(app);
    if (snapshot) {
        app.stage.removeChild(snapshot);
        snapshot.destroy({ texture: true, baseTexture: true });
    }
}

/** The bar's screen rectangle, or undefined when it is not on screen. */
function barRect(bar: StatusBar | undefined): ScreenRect | undefined {
    const container = bar?.container;
    if (!container || container.destroyed || !container.parent
        || !container.visible) {
        return undefined;
    }
    const bounds = container.getBounds();
    if (!(bounds.width > 0 && bounds.height > 0)) {
        return undefined;
    }
    return {
        x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    };
}

function snapshotRect(snapshot: PIXI.Sprite): ScreenRect {
    return {
        x: snapshot.x, y: snapshot.y,
        width: snapshot.width, height: snapshot.height,
    };
}

/** Copies `bar` as it is on screen now into the stand-in (jumpBarSnapshot). */
function takeBarSnapshot(app: PIXI.Application, bar: StatusBar | undefined):
    PIXI.Sprite | undefined {
    dropBarSnapshot(app);
    const rect = barRect(bar);
    const renderer = app.renderer;
    if (!bar || !rect || !renderer?.generateTexture) {
        return undefined;
    }
    // A parented object renders with its live world transform (pixi 7's
    // generateTexture skips the transform update for one), so the region
    // is its SCREEN rectangle, and the texture lands 1:1 back on it.
    const texture = renderer.generateTexture(bar.container, {
        region: new PIXI.Rectangle(rect.x, rect.y, rect.width, rect.height),
        resolution: renderer.resolution,
    });
    const snapshot = new PIXI.Sprite(texture);
    snapshot.name = JUMP_BAR_SNAPSHOT_NAME;
    snapshot.eventMode = 'none';
    snapshot.position.set(rect.x, rect.y);
    snapshot.width = rect.width;
    snapshot.height = rect.height;
    app.stage.addChild(snapshot);
    return snapshot;
}

/**
 * Whether the destination's own bar is ready to replace the stand-in:
 * done with any interface swap, drawn from the ïntf the player's ship
 * calls for, and flush with the screen's right edge (its StatusBarResize
 * has run on the real UI-logical size).
 */
function barSettled(bar: StatusBar, shipId: string | undefined,
    gameData: SimulationGameDataInterface | undefined,
    screenWidth: number): boolean {
    if (bar.reloading || bar.container.destroyed) {
        return false;
    }
    if (shipId !== undefined && gameData) {
        const wanted = statusBarIdForShip(shipId, gameData);
        if (wanted === undefined || wanted !== bar.statusBarId) {
            return false;
        }
    }
    const right = bar.container.toGlobal(new PIXI.Point(bar.width, 0)).x;
    return Math.abs(right - screenWidth) <= 0.5;
}

/**
 * Adds a display world's root to `app`'s stage BELOW the white-out and
 * the status bar's stand-in. The destination's root goes up while the
 * screen is still white and long before that world first steps (its
 * JumpFadeSystem is what re-raises the overlay), so a plain addChild put
 * the half-built world — its seed-positioned, civilian status bar
 * included — on top of the white for the whole load.
 */
export function addBelowJumpFade(app: PIXI.Application,
    root: PIXI.DisplayObject): void {
    if (root.parent === app.stage) {
        app.stage.removeChild(root);
    }
    const indices = [jumpStarfield(app),
        app.stage.getChildByName(JUMP_FADE_OVERLAY_NAME), jumpBarSnapshot(app)]
        .filter((child): child is PIXI.DisplayObject =>
            !!child && child.parent === app.stage)
        .map(child => app.stage.getChildIndex(child));
    if (indices.length === 0) {
        app.stage.addChild(root);
    } else {
        app.stage.addChildAt(root, Math.min(...indices));
    }
}

/**
 * Keeps the hyperspace layer, the overlay, then the stand-in, on top of
 * the app stage, in that order.
 */
function raiseJumpFade(app: PIXI.Application, overlay: PIXI.DisplayObject) {
    const top = [jumpStarfield(app), overlay, jumpBarSnapshot(app)]
        .filter((child): child is PIXI.DisplayObject => !!child);
    const children = app.stage.children;
    const first = children.length - top.length;
    if (top.every((child, i) => children[first + i] === child)) {
        return;
    }
    for (const child of top) {
        app.stage.addChild(child);
    }
}

/**
 * Clears the white-out and takes the overlay off `app`'s stage: for the
 * end of a session. An exit to the title during the white screen has no
 * destination world to clear it, so the title would otherwise come back
 * under a full-white cover until the next Enter Ship (issue #30). A no-op
 * when no session ever jumped. The status bar's stand-in (barSnapshot)
 * and a hyperjump's starfield (jump_starfield.ts) go with it.
 */
export function resetJumpFade(app: PIXI.Application): void {
    dropBarSnapshot(app);
    dropJumpStarfield(app);
    const overlay = app.stage.getChildByName(JUMP_FADE_OVERLAY_NAME);
    if (overlay) {
        overlay.alpha = 0;
        overlay.visible = false;
        app.stage.removeChild(overlay);
    }
}

/**
 * Whether the jump still hides the new system — the hyperjump's
 * starfield up, or the white-out covering any of the screen: from the
 * departure instant until the destination world has drawn the arriving
 * ship and the flash has cleared. The client's control router uses it as
 * "the player cannot see the new system yet" (the held-j route jump,
 * client/control_routing.ts).
 */
export function jumpFadeCovering(app: PIXI.Application): boolean {
    if (jumpStarfield(app)) {
        return true;
    }
    const overlay = app.stage.getChildByName(JUMP_FADE_OVERLAY_NAME);
    return overlay instanceof PIXI.Graphics && overlay.visible
        && overlay.alpha > 0;
}

function clamp01(value: number) {
    return Math.min(1, Math.max(0, value));
}

const JumpFlashSubscription = new Resource<Subscription>('JumpFlashSubscription');

/**
 * A world's handle on the app stage's overlay (see jumpFadeOverlay), and
 * its part in the status bar's handover: the stand-in it took at its own
 * departure (which only a LATER world may release), and how long it has
 * waited for its own bar to settle: in all, and with no interface swap in
 * flight.
 */
interface JumpFadeState {
    overlay: JumpFadeOverlay;
    /** The local player left this world, which then only waits to be
     * torn down: only the destination may clear the white (but see
     * DEPARTED_RETURN_MS: stepsSinceDepartureMs counts toward it). */
    departed?: boolean;
    stepsSinceDepartureMs: number;
    tookSnapshot?: PIXI.Sprite;
    handoverWaitMs: number;
    handoverIdleMs: number;
}
const JumpFadeOverlayResource = new Resource<JumpFadeState>('JumpFadeOverlay');

/**
 * Drops the departing bar's stand-in once this (destination) world's own
 * bar has settled, or this world has no bar, or it has waited
 * BAR_HANDOVER_TIMEOUT_MS with no swap in flight (or
 * BAR_HANDOVER_HARD_TIMEOUT_MS in all). Returns the stand-in still up,
 * if any.
 */
function releaseBarSnapshot(app: PIXI.Application, state: JumpFadeState,
    bar: StatusBar | undefined, shipId: string | undefined,
    gameData: SimulationGameDataInterface | undefined,
    deltaMs: number): PIXI.Sprite | undefined {
    const snapshot = jumpBarSnapshot(app);
    if (!snapshot || snapshot === state.tookSnapshot) {
        // Nothing to hand over, or this is still the departing world.
        return snapshot;
    }
    state.handoverWaitMs += deltaMs;
    if (!bar?.reloading) {
        state.handoverIdleMs += deltaMs;
    }
    if (bar && !barSettled(bar, shipId, gameData, app.screen.width)
        && state.handoverIdleMs < BAR_HANDOVER_TIMEOUT_MS
        && state.handoverWaitMs < BAR_HANDOVER_HARD_TIMEOUT_MS) {
        return snapshot;
    }
    dropBarSnapshot(app);
    return undefined;
}

/**
 * Drives the white overlay from the player ship's synced jump stages.
 * In 'fade' mode the alpha ramps up over the departure burn and down
 * over the arrival deceleration. In 'flash' mode a HYPERJUMP's departure
 * puts up the hyperspace starfield (jump_starfield.ts) with no white,
 * and the destination's first step takes it down for exactly ONE white
 * frame, cleared by its second step (the original's single white frame);
 * a hypergate's departure (whiteOutDeparture) snaps the overlay to full
 * white and the destination's first step clears it at once. Between the
 * two worlds (while the destination loads) no player entity exists, this
 * system doesn't run, and the starfield or the white stays up. It also
 * hands the status bar over from the departing world's stand-in to this
 * world's own bar (releaseBarSnapshot) and keeps the bar's rectangle out
 * of the white.
 */
export const JumpFadeSystem = new System({
    name: 'JumpFadeSystem',
    args: [TimeResource, PixiAppResource, JumpFadeOverlayResource,
        Optional(JumpComponent), Optional(ShipComponent),
        Optional(StatusBarResource), Optional(SimulationGameDataResource),
        PlayerShipSelector] as const,
    step(time, app, state, jump, ship, bar, gameData) {
        const { overlay } = state;
        if (state.departed) {
            state.stepsSinceDepartureMs += time.delta_ms;
        }
        if (state.departed
            && state.stepsSinceDepartureMs > DEPARTED_RETURN_MS) {
            // The local player stands in the world it left: a failed gate
            // transit put the ship back (transit_recovery.ts 'gate'), so
            // this world is the destination after all.
            state.departed = false;
            if (state.tookSnapshot && jumpBarSnapshot(app) === state.tookSnapshot) {
                dropBarSnapshot(app);
            }
            state.tookSnapshot = undefined;
        }
        const snapshot = releaseBarSnapshot(app, state, bar, ship?.id,
            gameData, time.delta_ms);
        // The first frame with the arriving ship after a hyperjump (or
        // with the ship put back after a failed one): out of hyperspace,
        // into the one white frame.
        const whiteFrame = !state.departed && dropJumpStarfield(app);
        // Keep the overlay (and the stand-in) above every display world's
        // stage.
        raiseJumpFade(app, overlay);

        if (jumpVisualSetting.mode === 'fade') {
            if (whiteFrame) {
                // Only if the mode changed mid-jump.
                overlay.alpha = 1;
            }
            let rate: number;
            if (jump?.stage === 'accelerating') {
                // The local player's clocked burn: both its ends are
                // known, so the hull's jump rate (the nominal burn's
                // fallback only) is not needed.
                rate = 1000 / jumpBurnMs(jump, 1);
            } else {
                // Ships arrive at regular speed with control returned
                // immediately, so there is no arrival stage to track:
                // fade back in at the fallback rate.
                rate = -FALLBACK_FADE_RATE;
            }
            overlay.alpha = clamp01(overlay.alpha + rate * time.delta_s);
        } else if (!state.departed) {
            // The original's hard cut both ways. After a hyperjump this
            // frame is the white one, and the next shows the destination;
            // after a hypergate (white through the load) this one already
            // does.
            overlay.alpha = whiteFrame ? 1 : 0;
        }
        overlay.visible = overlay.alpha > 0;
        if (overlay.visible) {
            overlay.cover(app.screen,
                snapshot ? snapshotRect(snapshot) : barRect(bar));
        }
    },
    // #156 pin (shared: JumpSequence, time): JumpFadePlugin registers after
    // ShipAnimationPlugin.
    after: [ShipBaseSetAnimationSystem],
});

/**
 * The local player is leaving `world` for another system: cover the space
 * view in white — in 'flash' mode this is the whole effect; in 'fade'
 * mode it just completes the ramp — and keep it white until the
 * destination world's JumpFadeSystem clears it. The original draws the
 * same single white frame for a hyperspace jump and a HYPERGATE transit,
 * and none for a wormhole (reference "The hyperspace white flash,
 * 2026-11-28"). A hypergate (client/transit.ts leaveGateMap) and a
 * 'fade' mode jump come here; a 'flash' mode HYPERJUMP spends the load in
 * hyperspace instead (departIntoHyperspace), since its ship is still
 * flying when it leaves, where a gate's has docked. A no-op on a world
 * without JumpFadePlugin.
 */
export function whiteOutDeparture(world: World): void {
    const app = world.resources.get(PixiAppResource);
    const state = world.resources.get(JumpFadeOverlayResource);
    if (!app || !state) {
        return;
    }
    const { overlay } = state;
    const hole = depart(app, world, state);
    raiseJumpFade(app, overlay);
    overlay.cover(app.screen, hole);
    overlay.alpha = 1;
    overlay.visible = true;
}

/**
 * Snapshots `world`'s status bar onto `app.stage` (reusing the hyperjump
 * bar-handover mechanism) without putting up a white flash or hyperspace
 * starfield. Used when an uncovered transition (a wormhole or mission move)
 * swaps directly from the departing display world to the destination, so a
 * non-civilian or scaled status bar stays in place until the destination's
 * own bar finishes resizing and loading its interface. A no-op on a world
 * without JumpFadePlugin.
 */
export function holdStatusBarForDeparture(world: World): void {
    const app = world.resources.get(PixiAppResource);
    const state = world.resources.get(JumpFadeOverlayResource);
    if (!app || !state) {
        return;
    }
    depart(app, world, state);
    raiseJumpFade(app, state.overlay);
}

/**
 * The local player's HYPERJUMP has left `world` ('flash' mode): no white
 * yet. The ship flies on over this system's stars (startJumpStarfield)
 * until the destination world's first frame, which is the one white
 * frame (JumpFadeSystem). `uuid` is the player ship's, whose display
 * entity is still in `world` as last drawn.
 */
function departIntoHyperspace(world: World, uuid: string): void {
    const app = world.resources.get(PixiAppResource);
    const state = world.resources.get(JumpFadeOverlayResource);
    if (!app || !state) {
        return;
    }
    const hole = depart(app, world, state);
    startJumpStarfield(app, world, uuid, hole);
    state.overlay.alpha = 0;
    state.overlay.visible = false;
    raiseJumpFade(app, state.overlay);
}

/**
 * What every departure does to `world`'s jump state: the bar is copied
 * as it stands, to stay on screen through the load (barSnapshot), and
 * the world is marked as left. Returns the rectangle the covers go round.
 */
function depart(app: PIXI.Application, world: World, state: JumpFadeState):
    ScreenRect | undefined {
    const bar = world.resources.get(StatusBarResource);
    state.tookSnapshot = takeBarSnapshot(app, bar);
    state.departed = true;
    state.stepsSinceDepartureMs = 0;
    return state.tookSnapshot ? snapshotRect(state.tookSnapshot)
        : barRect(bar);
}

export const JumpFadePlugin: Plugin = {
    name: 'JumpFadePlugin',
    build(world) {
        const app = world.resources.get(PixiAppResource);
        if (!app) {
            throw new Error('Expected PixiAppResource to exist');
        }
        // The app stage's overlay (made on the first world), re-added so
        // it starts this world on top; JumpFadeSystem keeps it there.
        const overlay = jumpFadeOverlay(app);
        raiseJumpFade(app, overlay);
        const state: JumpFadeState = {
            overlay, handoverWaitMs: 0, handoverIdleMs: 0,
            stepsSinceDepartureMs: 0,
        };
        world.resources.set(JumpFadeOverlayResource, state);
        world.addSystem(JumpFadeSystem);

        // The departure instant of a hyperspace jump: the sim removed the
        // jumping ship this frame. (A hypergate's is the gate map's pick:
        // client/transit.ts leaveGateMap calls whiteOutDeparture itself.
        // A wormhole has none: the original cuts straight to the exit.)
        const subscription = world.events.get(FinishJumpEvent)
            .subscribe(({ data }) => {
                if (!data.entity.components.has(PlayerShipSelector)) {
                    return;
                }
                // The hyperspace sounds hand over here, at the departure
                // (the white flash): the warp-up (or its 2x take, which
                // the stop covers), fitted to end now, is stopped in case
                // it runs a little long, and the warp-out starts
                // (reference "The hyperspace jump sound (jumpsnd)": 130
                // started where 128 ended, 20-45 ms before the white
                // frame showed, in every jump; 129 at 2x, jumpsnd2x).
                // It rings on over the load
                // and the new system, as the original's does.
                playLocalShipSound(world, { id: WARP_UP_SOUND, stop: true });
                playLocalShipSound(world, { id: WARP_OUT_SOUND });
                if (jumpVisualSetting.mode === 'flash') {
                    departIntoHyperspace(world, data.uuid);
                } else {
                    whiteOutDeparture(world);
                }
            });
        world.resources.set(JumpFlashSubscription, subscription);

        // Load the persistent default for the jump visual once (the
        // module-level setting survives display world rebuilds).
        if (!jumpVisualSetting.loaded) {
            jumpVisualSetting.loaded = true;
            const gameData = world.resources.get(SimulationGameDataResource);
            void gameData?.getSettings?.('settings.json').then(settings => {
                const decoded = DisplaySettingsType.decode(settings);
                if (isLeft(decoded)) {
                    console.warn('Failed to parse settings.json');
                    return;
                }
                if (decoded.right.jumpVisual) {
                    jumpVisualSetting.mode = decoded.right.jumpVisual;
                }
            }).catch(e => console.warn('Failed to load settings.json', e));
            // Console-discoverable live toggle.
            if (typeof window !== 'undefined') {
                const settingsObject = (window.novaSettings ??= {});
                Object.defineProperty(settingsObject, 'jumpVisual', {
                    get: getJumpVisual,
                    set: setJumpVisual,
                    configurable: true,
                });
            }
        }

        // Warm the hyperspace sounds so the first jump is audible (the
        // display sound system plays from the cache).
        const displayAssets = world.resources.get(DisplayAssetDataResource);
        for (const id of [WARP_UP_SOUND, WARP_UP_X2_SOUND, WARP_OUT_SOUND]) {
            displayAssets?.data.Sound.get(id).catch(
                e => console.warn(`Failed to load jump sound ${id}`, e));
        }
    },
    remove(world) {
        world.resources.get(JumpFlashSubscription)?.unsubscribe();
        world.resources.delete(JumpFlashSubscription);
        world.removeSystem(JumpFadeSystem);
        world.resources.delete(JumpFadeOverlayResource);
        // The overlay intentionally stays attached to the app stage:
        // the display world is removed mid-jump, and the white cover
        // must persist until the destination world clears it (or the
        // session's end does, with resetJumpFade). So does the status
        // bar's stand-in, until the destination's own bar replaces it.
    }
};
