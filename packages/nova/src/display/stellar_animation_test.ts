import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { getDefaultPlanetData, PlanetData } from 'novadatainterface/planet_data';
import { PlanetDataComponent } from '../nova_plugin/travel/index.js';
import { AnimationGraphicComponent } from './animation_graphic_plugin.js';
import {
    nextStellarFrame, StellarAnimationPlugin, StellarAnimationState,
    stellarFrameMs, stellarPhase, stepStellarAnimation,
} from './stellar_animation_plugin.js';

function planet(overrides: Partial<PlanetData> = {}): PlanetData {
    return { ...getDefaultPlanetData(), ...overrides };
}

/** The frames shown one after another, the first included. */
function sequence(data: PlanetData, count: number, frames = 6) {
    const state: StellarAnimationState =
        { frame: 0, shownAt: 0, lastOther: 0 };
    const seen = [0];
    while (seen.length < count) {
        stepStellarAnimation(state, data, frames,
            state.shownAt + stellarFrameMs(data, state.frame));
        seen.push(state.frame);
    }
    return seen;
}

/**
 * Reference "Message buoys, animated stellars and looped landing sounds"
 * (#307, wave 55): thirteen copies of one six-frame sprite, one setting
 * each, 45 s at 60 fps.
 */
describe('an animated stellar', () => {
    it('shows a frame for AnimDelay / 29 s, frame 0 for Frame0Bias times '
        + 'that, and AnimDelay 0 for one 60 Hz frame', () => {
            const seconds = (data: PlanetData, frame: number) =>
                stellarFrameMs(data, frame) / 1000;
            expect(seconds(planet({ animationDelay: 15 }), 0))
                .toBeCloseTo(0.517, 3);
            expect(seconds(planet({ animationDelay: 15 }), 3))
                .toBeCloseTo(0.517, 3);
            const biased = planet({ animationDelay: 15, firstFrameBias: 3 });
            expect(seconds(biased, 0)).toBeCloseTo(1.55, 2);
            expect(seconds(biased, 1)).toBeCloseTo(0.517, 3);
            expect(seconds(planet({ animationDelay: 1 }), 2))
                .toBeCloseTo(0.033, 2);
            for (const animationDelay of [0, -1]) {
                expect(seconds(planet({ animationDelay }), 2))
                    .toBeCloseTo(0.017, 3);
            }
        });

    it('runs in order, round and round', () => {
        expect(sequence(planet({ animationDelay: 15 }), 8))
            .toEqual([0, 1, 2, 3, 4, 5, 0, 1]);
    });

    it('0x0001: frame 0 between the others', () => {
        expect(sequence(planet({ firstFrameBetween: true }), 13))
            .toEqual([0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 1, 0]);
    });

    it('0x0002: random, frame 0 included, never the same twice running',
        () => {
            const seen = sequence(planet({ randomFrameOrder: true }), 600);
            expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3, 4, 5]));
            seen.slice(1).forEach((frame, i) =>
                expect(frame).not.toBe(seen[i]));
            // Random, not merely another fixed order.
            expect(new Set(seen.slice(1).map((frame, i) =>
                (frame - seen[i] + 6) % 6)).size).toBe(5);
        });

    it('0x0003: frame 0 and a random other, not the last one', () => {
        const seen = sequence(planet({
            firstFrameBetween: true, randomFrameOrder: true,
        }), 601);
        expect(seen.filter((_, i) => i % 2 === 0).every(f => f === 0))
            .toBeTrue();
        const others = seen.filter((_, i) => i % 2 === 1);
        expect(new Set(others)).toEqual(new Set([1, 2, 3, 4, 5]));
        others.slice(1).forEach((frame, i) =>
            expect(frame).not.toBe(others[i]));
    });

    it('stays inside a two-frame sheet in every mode', () => {
        for (const firstFrameBetween of [false, true]) {
            for (const randomFrameOrder of [false, true]) {
                expect(sequence(planet({ firstFrameBetween, randomFrameOrder }),
                    6, 2)).toEqual([0, 1, 0, 1, 0, 1]);
            }
        }
    });

    it('takes the first draw of 0x0003 from every other frame', () => {
        const state = { frame: 0, shownAt: 0, lastOther: 0 };
        const data = planet({ firstFrameBetween: true, randomFrameOrder: true });
        for (const random of [0, 0.5, 0.999]) {
            const next = nextStellarFrame(state, data, 6, () => random);
            expect(next).toBeGreaterThan(0);
            expect(next).toBeLessThan(6);
        }
    });

    it('keeps its time across a stall without running through every frame '
        + 'missed', () => {
            const data = planet({ animationDelay: 15 });
            const state = { frame: 0, shownAt: 0, lastOther: 0 };
            stepStellarAnimation(state, data, 6, 1e6);
            expect(state.shownAt).toBe(1e6);
        });

    describe('in the display world', () => {
        async function shown(data: PlanetData, frames: number) {
            const world = new World('stellar animation');
            const time = { time: 5000, delta_ms: 0, delta_s: 0, frame: 0 };
            world.resources.set(TimeResource, time);
            await world.addPlugin(StellarAnimationPlugin);
            const sprite = { frames, frame: 0 };
            const entity = new Entity('stellar');
            entity.components.set(PlanetDataComponent, data);
            entity.components.set(AnimationGraphicComponent, {
                sprites: new Map([['baseImage', sprite]]),
                container: { visible: true },
            } as never);
            world.entities.set('stellar', entity);
            const seen: number[] = [];
            // 200 ms steps against 1 s frames; ObjectDrawSystem's reset
            // to frame 0 comes first in every step.
            for (let i = 0; i < 15; i++) {
                sprite.frame = 0;
                world.step();
                seen.push(sprite.frame);
                time.time += 200;
            }
            await world.removePlugin(StellarAnimationPlugin);
            return new Set(seen);
        }
        const slow = { animationDelay: 29 };

        it('plays a many-framed port', async () => {
            expect(await shown(planet(slow), 6)).toEqual(new Set([0, 1, 2]));
        });

        it('leaves a one-frame sprite, a 0x0080 stellar that is not '
            + 'destroyed, a wormhole and a hypergate alone', async () => {
                const destruction = {
                    ...planet().destruction, animateOnlyWhenDestroyed: true,
                };
                const gate = (kind: 'wormhole' | 'hypergate') => planet({
                    ...slow,
                    gate: { kind, destinations: [], emergenceAngle: null },
                });
                for (const [data, frames] of [
                    [planet(slow), 1], [planet(slow), 0],
                    [planet({ ...slow, destruction }), 6],
                    [gate('wormhole'), 32], [gate('hypergate'), 42],
                ] as [PlanetData, number][]) {
                    expect(await shown(data, frames)).toEqual(new Set([0]));
                }
            });
    });
});

describe('a stellar drawn from a 3D model', () => {
    it('is between two frames that play in order, else on one of them', () => {
        const state = { frame: 5, shownAt: 0, lastOther: 5 };
        const data = {
            animationDelay: 29, firstFrameBias: 1,
            firstFrameBetween: false, randomFrameOrder: false,
        };
        expect(stellarPhase(state, data, 6, 0)).toBeCloseTo(5 / 6, 9);
        expect(stellarPhase(state, data, 6, 500)).toBeCloseTo(5.5 / 6, 9);
        expect(stellarPhase(state, data, 6, 1000)).toBe(0);
        expect(stellarPhase(state, { ...data, randomFrameOrder: true }, 6, 500))
            .toBeCloseTo(5 / 6, 9);
    });
});
