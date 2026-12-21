import { Entity } from 'nova_ecs/entity';
import { TouchPane } from '../display/status_bar_layout.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { DisabledComponent, TargetComponent } from '../nova_plugin/ship/index.js';
import { GestureHandlers, GestureRegion } from '../tap_targeting.js';

/**
 * What the touch gestures DO (enhancement "Touch gestures", default on;
 * tap_targeting.ts tells a tap from a hold from a drag):
 *
 * | gesture                          | the keys it stands for           |
 * |----------------------------------|----------------------------------|
 * | tap the radar                    | `m` (map)                        |
 * | tap the secondary-weapon line    | `w` (nextSecondary)              |
 * | tap the target display           | Tab (nextTarget)                 |
 * | hold the target display          | `y` (hail)                       |
 * | hold a stellar                   | select it, then `y`              |
 * | tap a disabled ship              | target it (a tap), then `b`      |
 *
 * Nothing here touches the simulation. Each gesture goes out as the
 * inputs the keyboard or a tap makes — a control press and its release
 * through the session's ordinary control path (emitControlEvents: the
 * display, the menus and the bridge, as a key does), or the tap's own
 * setTarget / setPlanetTarget input record — so every peer replays it,
 * and whatever the key would say (out of range, too fast, no response)
 * it says.
 */
export interface TouchGestureDeps {
    /** The toggle is on and the player is flying (not docked). */
    active(): boolean;
    /** A modal surface (map, dialog, landed menu) owns the screen. */
    modalOpen(): boolean;
    /** The status-bar pane under a touch, client coordinates. */
    paneAt(clientX: number, clientY: number): TouchPane | undefined;
    /** The player's own ship in the display world. */
    playerShip(): Entity | undefined;
    /** A ship in the display world. */
    entity(uuid: string): Entity | undefined;
    /** The keyboard's path: display, menus and bridge (game_session). */
    emit(events: ControlEvent[]): void;
    /** The tap's targeting inputs. */
    setTarget(uuid: string | null): void;
    setPlanetTarget(uuid: string): void;
}

/** The pane each status-bar region is, and back. */
const REGION_OF_PANE: Record<TouchPane, GestureRegion> = {
    radar: 'radar',
    weapons: 'secondary',
    targeting: 'target',
};

/** What a tap on each region presses. */
export const REGION_TAP_ACTION: Record<GestureRegion, ControlAction> = {
    radar: 'map',
    secondary: 'nextSecondary',
    target: 'nextTarget',
};

/** What a hold on each region presses (a region absent here has none). */
export const REGION_HOLD_ACTION: Partial<Record<GestureRegion, ControlAction>> = {
    target: 'hail',
};

/**
 * A key's press and its release, as one batch. The simulation applies a
 * press and a release that land on the same tick in order (the release
 * waits for the tick's step: ship_control.ts applyControlEvents), and the
 * display hears the press first, so this does what tapping the key does.
 */
export function pressAndRelease(action: ControlAction): ControlEvent[] {
    return [{ action, state: 'start' }, { action, state: false }];
}

/** Whether a touch press of this pointer type may be a gesture now. */
function gestureOn(deps: TouchGestureDeps, pointerType: string) {
    return pointerType === 'touch' && deps.active();
}

/** The handlers tap_targeting.ts asks about gestures. */
export function touchGestureHandlers(deps: TouchGestureDeps): GestureHandlers {
    return {
        enabled: pointerType => gestureOn(deps, pointerType),
        regionAt(clientX, clientY) {
            if (deps.modalOpen()) {
                return undefined;
            }
            const pane = deps.paneAt(clientX, clientY);
            return pane === undefined ? undefined : REGION_OF_PANE[pane];
        },
        regionTap(region) {
            if (!deps.active() || deps.modalOpen()) {
                return;
            }
            deps.emit(pressAndRelease(REGION_TAP_ACTION[region]));
        },
        regionHold(region) {
            const action = REGION_HOLD_ACTION[region];
            if (!action || !deps.active() || deps.modalOpen()) {
                return;
            }
            deps.emit(pressAndRelease(action));
        },
        holdPlanet(uuid) {
            if (!deps.active() || deps.modalOpen()) {
                return;
            }
            // `y` hails the targeted SHIP before the selected stellar
            // (hail_dialog_plugin.ts computeContext), so a ship target
            // would take this planet's hail: it is dropped first, as a
            // tap's targeting input. Then the stellar is selected (the
            // number keys' selection, as a tap's input) and `y` pressed.
            // The hail waits a simulation frame before it reads the
            // selection, as it does for a number key just ahead of it.
            if (deps.playerShip()?.components.get(TargetComponent)?.target
                !== undefined) {
                deps.setTarget(null);
            }
            deps.setPlanetTarget(uuid);
            deps.emit(pressAndRelease('hail'));
        },
    };
}

/**
 * A tap on a ship: it is targeted, as any tap does; with the gestures on,
 * a finger's tap on a DISABLED ship also presses `b`, which boards it or
 * says why not ("You're not close enough...", "...going too fast...")
 * exactly as the key does, leaving it targeted either way.
 */
export function tapShip(deps: TouchGestureDeps, uuid: string,
    pointerType: string): void {
    deps.setTarget(uuid);
    if (gestureOn(deps, pointerType) && !deps.modalOpen()
        && deps.entity(uuid)?.components.has(DisabledComponent)) {
        deps.emit(pressAndRelease('board'));
    }
}
