import { Entity } from 'nova_ecs/entity';
import { wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { Space } from './display/space_resource.js';
import {
    clientToWorld, DisplayScaleResource,
} from './display/screen_size_plugin.js';
import { PlanetComponent } from './nova_plugin/travel/index.js';
import { ControlledByComponent } from './nova_plugin/player/index.js';
import { ShipComponent } from './nova_plugin/ship/index.js';

/**
 * Tap (or click — this works with a mouse too) on the game view:
 * - on a ship: target it,
 * - on a planet: autopilot to it and land.
 *
 * Purely a picker: it translates screen taps into "target uuid X" /
 * "navigate to uuid Y" and leaves the acting to the caller.
 */

export interface TapHandlers {
    getWorld(): World | undefined;
    getMyPeerId(): string | undefined;
    /** A tap on a ship; `pointerType` says whether it was a finger. */
    targetShip(uuid: string, pointerType: string): void;
    navigateToPlanet(uuid: string): void;
    /**
     * Whether a tap at these client coordinates landed on UI rather than
     * on space — an open menu/dialog, a button, the status bar. Such a tap
     * must not fall through to target a ship or land on a planet drawn
     * underneath. Asked when the press begins, before anything else has
     * heard it, and again at the release; either answer blocks the tap.
     */
    isBlocked?(clientX: number, clientY: number): boolean;
    /**
     * The touch gestures (game_session.ts, enhancement "Touch gestures").
     * Absent, or answering false, a press is only ever a tap as above.
     */
    gestures?: GestureHandlers;
}

/**
 * The touch gestures' side of tap targeting: status-bar panes that answer
 * a tap or a hold, and a hold on a stellar.
 */
export interface GestureHandlers {
    /** Whether a press of this pointer type may be a gesture now. */
    enabled(pointerType: string): boolean;
    /**
     * The status-bar pane under these client coordinates that answers
     * gestures, if any. Asked at the press, ahead of isBlocked (the bar
     * itself blocks taps on space). It answers undefined while a modal
     * surface owns the screen.
     */
    regionAt(clientX: number, clientY: number): GestureRegion | undefined;
    regionTap(region: GestureRegion): void;
    regionHold(region: GestureRegion): void;
    /** A hold on a stellar (planet, station, gate...). */
    holdPlanet(uuid: string): void;
    /** Timers and clock, injectable for specs. */
    setTimeout?(callback: () => void, ms: number): unknown;
    clearTimeout?(handle: unknown): void;
}

/** The status-bar panes that answer touch gestures. */
export type GestureRegion = 'radar' | 'secondary' | 'target';

/**
 * Keeps a ctrl-click on the game view a click. Ctrl is the secondary-fire
 * key, and in the original a click with it held fires the secondary AND
 * acts as a plain click: on the `h` minimap it picks the system as well
 * (reference "Map keys, minimap routes and ctrl-clicks (K4, M2, M3), wave
 * 41"). The key press already fires (it is a held control like any other);
 * but on macOS a ctrl-click is also the system's secondary click, and the
 * browser would open its context menu over the game, which takes the
 * pointer (and the ctrl release) away from it. A plain right-click keeps
 * the browser's menu.
 */
export function installCtrlClickGuard(view: HTMLElement): void {
    view.addEventListener('contextmenu', event => {
        if (event.ctrlKey) {
            event.preventDefault();
        }
    });
}

/** How close (world units ≈ px) a tap must be to count as a hit. */
export const SHIP_PICK_RADIUS = 45;
export const PLANET_PICK_RADIUS = 70;
/**
 * A press released within TAP_MS, having travelled no more than
 * TAP_SLOP_PX from where it began, is a tap. A touch held still for
 * HOLD_MS is a hold: it acts at once, while the finger is still down,
 * and its release does nothing more. Between the two (400-450 ms) a press
 * is neither, so a slow tap is never read as a hold or the other way
 * round. A press that travels further than TAP_SLOP_PX at any point is a
 * drag, which is neither a tap nor a hold however it ends.
 */
export const TAP_MS = 400;
export const HOLD_MS = 450;
export const TAP_SLOP_PX = 12;

/** What a single-pointer press amounts to (see {@link TAP_MS}). */
export type PressKind = 'pending' | 'tap' | 'hold' | 'drag' | 'none';

/**
 * Classifies a press `elapsedMs` after it began, having strayed at most
 * `travelPx` from its start, `released` or still down. 'pending' while it
 * could still become a tap or a hold; 'none' for a release in the dead
 * band between tap and hold.
 */
export function classifyPress(elapsedMs: number, travelPx: number,
    released: boolean): PressKind {
    if (travelPx > TAP_SLOP_PX) {
        return 'drag';
    }
    if (elapsedMs >= HOLD_MS) {
        return 'hold';
    }
    if (!released) {
        return 'pending';
    }
    return elapsedMs <= TAP_MS ? 'tap' : 'none';
}

/**
 * The nearest selectable ship and/or planet to a world-space point, using the
 * same radii and own-ship exclusion as tap targeting. Shared with the in-flight
 * cursor plugin so the cursor animates over exactly what a tap would select.
 */
export function pickNearest(entities: Iterable<[string, Entity]>,
    myPeerId: string | undefined, worldX: number, worldY: number) {
    let bestShip: { uuid: string, distance: number } | undefined;
    let bestPlanet: { uuid: string, distance: number } | undefined;
    for (const [uuid, entity] of entities) {
        const movement = entity.components.get(MovementStateComponent);
        if (!movement) {
            continue;
        }
        const isShip = entity.components.has(ShipComponent);
        const isPlanet = entity.components.has(PlanetComponent);
        if (!isShip && !isPlanet) {
            continue;
        }
        if (isShip && entity.components.get(ControlledByComponent)?.peerId
            === myPeerId && myPeerId !== undefined) {
            continue; // Don't target your own ship.
        }
        // Hit-test against the toroidal-nearest copy of the entity so a click
        // on an object drawn across the loop-boundary seam still selects it.
        const distance = Math.hypot(
            wrapNearestDelta(movement.position.x - worldX),
            wrapNearestDelta(movement.position.y - worldY));
        if (isShip && distance <= SHIP_PICK_RADIUS
            && (!bestShip || distance < bestShip.distance)) {
            bestShip = { uuid, distance };
        }
        if (isPlanet && distance <= PLANET_PICK_RADIUS
            && (!bestPlanet || distance < bestPlanet.distance)) {
            bestPlanet = { uuid, distance };
        }
    }
    return { bestShip, bestPlanet };
}

/** Where {@link installTapTargeting} hears a press before anyone else. */
export interface PressRoot {
    addEventListener(type: 'pointerdown',
        listener: (event: PointerEvent) => void, capture: true): void;
}

/**
 * @param pressRoot The window above `view` (the default). The press is
 * judged in its capture phase, which runs before every listener on the
 * view, PIXI's included.
 * @param now The clock presses are timed by (injectable for specs).
 */
export function installTapTargeting(view: HTMLElement,
    handlers: TapHandlers,
    pressRoot: PressRoot = view.ownerDocument.defaultView!,
    now: () => number = () => performance.now()): void {
    const gestures = handlers.gestures;
    const setTimer = gestures?.setTimeout
        ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
    const clearTimer = gestures?.clearTimeout
        ?? ((handle: unknown) =>
            clearTimeout(handle as ReturnType<typeof setTimeout>));
    interface Press {
        pointerId: number, x: number, y: number, time: number,
        /** The press began on UI: the whole gesture is not a tap. */
        blocked: boolean,
        /** Furthest it has strayed from (x, y), CSS px. */
        travel: number,
        /** A status-bar pane that answers gestures, under the press. */
        region?: GestureRegion,
        /** The pending hold (touch gestures only). */
        holdTimer?: unknown,
    }
    let start: Press | undefined;

    const endPress = () => {
        if (start?.holdTimer !== undefined) {
            clearTimer(start.holdTimer);
        }
        start = undefined;
    };

    // A gesture belongs to whatever was under the pointer when the press
    // BEGAN (#363). The click that closes a dialog (Close Channel, an
    // offer's No, the spaceport's Leave) is over by the time its release
    // gets here: PIXI hears pointerup first (capturing, on the window) and
    // the button has already hidden its dialog, so asking isBlocked then
    // finds bare space and the same click targeted a ship or landed on a
    // planet behind the dialog. Some surfaces close on the press itself
    // (the news dialog, list rows), and PIXI's pointerdown listener on the
    // view was added before this one, so the question is asked from the
    // window's capture phase, ahead of everything that could change the
    // answer.
    pressRoot.addEventListener('pointerdown', event => {
        if (event.target !== view) {
            // The press began on some other element (a DOM overlay, a
            // touch control). If that element goes away mid-press the
            // release reaches the view; it is still not a tap on space.
            // A press tracked on the view is dropped only if this is the
            // SAME pointer (its own release was lost): another finger on
            // a touch control (the stick, a fire button) leaves a tap or
            // hold on space alone, so steering and firing never cost one.
            if (start?.pointerId === event.pointerId) {
                endPress();
            }
            return;
        }
        // Track single-pointer presses only; a second finger on the view
        // (a pinch) voids the tap. A press that began on UI is tracked
        // too, as blocked, so that a second finger joining it does not
        // start a tap of its own.
        if (start) {
            endPress();
            return;
        }
        const gesturesOn = gestures?.enabled(event.pointerType) ?? false;
        const region = gesturesOn
            ? gestures!.regionAt(event.clientX, event.clientY) : undefined;
        const press: Press = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            time: now(),
            blocked: region === undefined
                && (handlers.isBlocked?.(event.clientX, event.clientY)
                    ?? false),
            travel: 0,
            region,
        };
        start = press;
        if (gesturesOn && !press.blocked) {
            press.holdTimer = setTimer(() => {
                press.holdTimer = undefined;
                if (start !== press) {
                    return;
                }
                if (classifyPress(now() - press.time, press.travel, false)
                    !== 'hold') {
                    return;
                }
                // A hold acts now, with the finger still down; its
                // release does nothing more.
                start = undefined;
                hold(press.x, press.y, press.region);
            }, HOLD_MS);
        }
    }, true);
    view.addEventListener('pointermove', event => {
        if (!start || event.pointerId !== start.pointerId) {
            return;
        }
        start.travel = Math.max(start.travel, Math.hypot(
            event.clientX - start.x, event.clientY - start.y));
        if (start.travel > TAP_SLOP_PX && start.holdTimer !== undefined) {
            // A drag: no hold can come of it.
            clearTimer(start.holdTimer);
            start.holdTimer = undefined;
        }
    });

    /** Where a press on space lands, in world units, with what is there. */
    function pickAt(clientX: number, clientY: number) {
        const world = handlers.getWorld();
        const space = world?.resources.get(Space);
        if (!world || !space) {
            return undefined;
        }
        // The camera only translates (CenterShipSystem sets position;
        // no zoom or rotation), so screen → world is a subtraction — once
        // the pointer's CSS pixels have been divided by the global scale,
        // which the renderer's resolution carries and the DOM knows
        // nothing about.
        const scale = world.resources.get(DisplayScaleResource)
            ?? { ui: 1, global: 1 };
        const worldX = clientToWorld(clientX, scale) - space.position.x;
        const worldY = clientToWorld(clientY, scale) - space.position.y;
        return pickNearest(world.entities, handlers.getMyPeerId(),
            worldX, worldY);
    }

    function hold(clientX: number, clientY: number,
        region: GestureRegion | undefined) {
        if (!gestures) {
            return;
        }
        if (region !== undefined) {
            // Still the same pane: a pane that went away (the bar hidden
            // by a landing) or a modal that opened over it takes the hold.
            if (gestures.regionAt(clientX, clientY) === region) {
                gestures.regionHold(region);
            }
            return;
        }
        if (handlers.isBlocked?.(clientX, clientY)) {
            return;
        }
        // Ships answer no hold: a held finger on a stellar hails it even
        // with a ship drawn over it.
        const bestPlanet = pickAt(clientX, clientY)?.bestPlanet;
        if (bestPlanet) {
            gestures.holdPlanet(bestPlanet.uuid);
        }
    }

    view.addEventListener('pointerup', event => {
        const press = start;
        if (!press || event.pointerId !== press.pointerId) {
            return;
        }
        endPress();
        if (press.blocked) {
            return;
        }
        const travel = Math.max(press.travel, Math.hypot(
            event.clientX - press.x, event.clientY - press.y));
        if (classifyPress(now() - press.time, travel, true) !== 'tap') {
            return;
        }
        if (press.region !== undefined) {
            if (gestures?.regionAt(event.clientX, event.clientY)
                === press.region) {
                gestures.regionTap(press.region);
            }
            return;
        }
        // Asked again at the release: a dialog that opened during the
        // press (a key, an arriving offer) owns the click as well.
        if (handlers.isBlocked?.(event.clientX, event.clientY)) {
            return;
        }
        const picked = pickAt(event.clientX, event.clientY);
        if (picked?.bestShip) {
            handlers.targetShip(picked.bestShip.uuid, event.pointerType);
        } else if (picked?.bestPlanet) {
            handlers.navigateToPlanet(picked.bestPlanet.uuid);
        }
    });
    view.addEventListener('pointercancel', event => {
        if (start && event.pointerId === start.pointerId) {
            endPress();
        }
    });
}
