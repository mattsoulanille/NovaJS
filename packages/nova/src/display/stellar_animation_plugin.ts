import { Component } from 'nova_ecs/component';
import { Plugin } from 'nova_ecs/plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Provide } from 'nova_ecs/provide';
import { System } from 'nova_ecs/system';
import { PlanetData } from 'novadatainterface/planet_data';
import { PlanetDataComponent } from '../nova_plugin/travel/index.js';
import { randomOther } from '../util/random_other.js';
import {
    AnimationGraphicComponent, ObjectDrawSystem,
} from './animation_graphic_plugin.js';

/**
 * Animated stellars: every port, station or bare stellar whose sprite has
 * several frames plays them, as its spöb says. MEASURED (reference "Message
 * buoys, animated stellars and looped landing sounds", #307, wave 55):
 *
 *  - a frame shows for AnimDelay / 29 s (15: 0.517 s, 1: 0.033 s), and with
 *    AnimDelay 0 for one drawn 60 Hz frame; frame 0 for Frame0Bias times as
 *    long, each time it comes up;
 *  - in order, round and round, with neither flag;
 *  - Flags2 0x0001: frame 0 between the others (0 1 0 2 0 3 ...);
 *  - Flags2 0x0002: a random frame, never the one on show;
 *  - both: frame 0, a random other, frame 0, a random other that is not the
 *    last one;
 *  - Flags2 0x0080: still, on frame 0, while the stellar stands (nothing
 *    destroys one yet).
 *
 * Gates are not handled here: a wormhole swirls (make_planet.ts's
 * TumbleAnimation) and a hypergate opens and closes (GateAnimationSystem).
 *
 * Display only, on the display clock, with Math.random: nothing in the
 * simulation reads a stellar's frame, so no two players need agree on it.
 */

/** How long AnimDelay 0 shows a frame: one 60 Hz tick (measured 0.017 s). */
const EVERY_FRAME_MS = 1000 / 60;
/** What one unit of AnimDelay lasts. The Bible says a 30th of a second; 15
 * of them measured 0.517 s. */
const ANIM_DELAY_MS = 1000 / 29;
/** Frames caught up with in one step, after a stall or off screen. */
const MAX_CATCH_UP = 8;

export interface StellarAnimationState {
    frame: number;
    /** Display-clock time (ms) the frame came up. */
    shownAt: number;
    /** The last frame shown other than 0 (Flags2 0x0001). */
    lastOther: number;
}

/** What of the stellar's data says how it animates. */
export type StellarAnimationData = Pick<PlanetData, 'animationDelay'
    | 'firstFrameBias' | 'firstFrameBetween' | 'randomFrameOrder'>;

/** How long `frame` stays up (ms). */
export function stellarFrameMs(data: StellarAnimationData,
    frame: number): number {
    const base = data.animationDelay > 0
        ? data.animationDelay * ANIM_DELAY_MS : EVERY_FRAME_MS;
    return frame === 0 ? base * data.firstFrameBias : base;
}

/** The frame after `state`'s, of a sprite with `frames` (2 or more). */
export function nextStellarFrame(state: StellarAnimationState,
    data: StellarAnimationData, frames: number,
    random: () => number = Math.random): number {
    if (!data.firstFrameBetween) {
        return data.randomFrameOrder
            ? randomOther(state.frame, frames, random)
            : (state.frame + 1) % frames;
    }
    if (state.frame !== 0) {
        return 0;
    }
    // Among frames 1..frames-1 (`lastOther` 0: none has shown yet).
    return 1 + (data.randomFrameOrder
        ? randomOther(state.lastOther - 1, frames - 1, random)
        : state.lastOther % (frames - 1));
}

/** Advances the animation to display time `now`. */
export function stepStellarAnimation(state: StellarAnimationState,
    data: StellarAnimationData, frames: number, now: number,
    random: () => number = Math.random) {
    for (let i = 0; i < MAX_CATCH_UP; i++) {
        const until = state.shownAt + stellarFrameMs(data, state.frame);
        if (now < until) {
            return;
        }
        state.frame = nextStellarFrame(state, data, frames, random);
        state.lastOther = state.frame || state.lastOther;
        state.shownAt = until;
    }
    state.shownAt = now;
}

/** How far through its frames the stellar is at display time `now`: between
 * two of them if they play in order, else on the one that is up. */
export function stellarPhase(state: StellarAnimationState,
    data: StellarAnimationData, frames: number, now: number): number {
    const inOrder = !data.firstFrameBetween && !data.randomFrameOrder;
    const frameMs = stellarFrameMs(data, state.frame);
    const passed = inOrder && frameMs > 0
        ? Math.min(1, Math.max(0, (now - state.shownAt) / frameMs)) : 0;
    return (state.frame + passed) / frames % 1;
}

export const StellarAnimationComponent =
    new Component<StellarAnimationState>('StellarAnimation');

const StellarAnimationProvider = Provide({
    name: 'StellarAnimationProvider',
    provided: StellarAnimationComponent,
    args: [PlanetDataComponent, TimeResource] as const,
    factory: (_planet, { time }): StellarAnimationState =>
        ({ frame: 0, shownAt: time, lastOther: 0 }),
});

export const StellarAnimationSystem = new System({
    name: 'StellarAnimationSystem',
    args: [StellarAnimationComponent, PlanetDataComponent,
        AnimationGraphicComponent, TimeResource] as const,
    step(state, planet, graphic, { time }) {
        if (planet.gate || planet.destruction.animateOnlyWhenDestroyed
            || !graphic.container.visible) {
            return;
        }
        for (const sprite of graphic.sprites.values()) {
            // 0 while the sheet loads.
            if (sprite.frames < 2) {
                return;
            }
            stepStellarAnimation(state, planet, sprite.frames, time);
            // Over ObjectDrawSystem's heading pass, which puts a stellar on
            // its one 'normal' frame every step.
            sprite.frame = state.frame;
            graphic.clipPosition = {
                clip: 'loop',
                phase: stellarPhase(state, planet, sprite.frames, time),
            };
        }
    },
    after: [ObjectDrawSystem, StellarAnimationProvider],
});

export const StellarAnimationPlugin: Plugin = {
    name: 'StellarAnimationPlugin',
    build(world) {
        world.addComponent(StellarAnimationComponent);
        world.addSystem(StellarAnimationProvider);
        world.addSystem(StellarAnimationSystem);
    },
    remove(world) {
        world.removeSystem(StellarAnimationSystem);
        world.removeSystem(StellarAnimationProvider);
    },
};
