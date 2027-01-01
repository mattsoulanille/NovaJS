import 'jasmine';
import * as PIXI from 'pixi.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementPhysicsComponent, MovementState, MovementStateComponent,
    MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { AnimationGraphic } from './animation_graphic.js';
import {
    AnimationGraphicComponent, ObjectDrawSystem, VIEWPORT_CULL_PADDING_PX,
} from './animation_graphic_plugin.js';
import { WorldScreenSize } from './screen_size_plugin.js';
import {
    AFTERBURNER_DETECT_RATIO, AFTERBURNER_GLOW_LEVEL, afterburnerEngaged,
    BANK_DELAY_MS, BANK_GAP_HOLD_MS, BankState, ENGINE_GLOW_ALPHA,
    cruiseGlow, ENGINE_GLOW_FLICKER, engineGlowAlpha, FrameSetName, GLOW_FADE_MS,
    glowDrive, GlowState, ShipMotionDisplayState, stepBank, stepGlow,
    stepShipMotionDisplay,
} from './ship_motion_display.js';
import { ShipPhysics } from 'novadatainterface/ship_data';
import { ShipPhysicsComponent } from '../nova_plugin/ship/index.js';
import { FormationComponent } from '../nova_plugin/npc/index.js';
import { CameraFocus } from './space_resource.js';

/** One display frame at 60 Hz. */
const FRAME = 1000 / 60;

/**
 * Feeds `turning(t)` to stepBank once per display frame from `from` for
 * `ms`, returning the state and every frame set shown.
 */
function runBank(turning: (t: number) => number, ms: number,
    { from = 0, start }: { from?: number, start?: BankState } = {}) {
    let state = start;
    const shown: { t: number, frames: FrameSetName }[] = [];
    for (let t = from; t <= from + ms + 1e-9; t += FRAME) {
        const r = stepBank(state, turning(t), t);
        state = r.state;
        shown.push({ t, frames: r.frames });
    }
    return { state: state!, shown };
}

describe('stepBank (#357 bank delay)', () => {
    it('stays level for the first BANK_DELAY_MS of a turn, then banks', () => {
        const { shown } = runBank(() => 1, 1000);
        for (const { t, frames } of shown) {
            expect(frames).withContext(`t=${t.toFixed(1)}`)
                .toEqual(t < BANK_DELAY_MS ? 'normal' : 'right');
        }
        const left = runBank(() => -1, 1000).shown;
        expect(left[left.length - 1].frames).toEqual('left');
    });

    it('holds the bank for as long as the turn is held', () => {
        const { shown } = runBank(() => -1, 5000);
        expect(shown.filter(s => s.t >= BANK_DELAY_MS)
            .every(s => s.frames === 'left')).toBeTrue();
    });

    it('never banks during a ±1 wiggle faster than the delay', () => {
        // Every-frame alternation (an NPC overshooting each side of its
        // heading), and a slower 200 ms wiggle: both reverse before the
        // delay can elapse.
        const everyFrame = runBank(t => Math.round(t / FRAME) % 2 ? 1 : -1,
            5000).shown;
        expect(everyFrame.every(s => s.frames === 'normal')).toBeTrue();
        const slow = runBank(t => Math.floor(t / 200) % 2 ? 1 : -1,
            5000).shown;
        expect(slow.every(s => s.frames === 'normal')).toBeTrue();
        // ...and a wiggle through zero (+1, 0, -1, 0, ...).
        const viaZero = runBank(t => [1, 0, -1, 0][Math.floor(t / 120) % 4],
            5000).shown;
        expect(viaZero.every(s => s.frames === 'normal')).toBeTrue();
    });

    it('restarts the delay on a change of direction', () => {
        const banked = runBank(() => 1, 800);
        expect(banked.shown[banked.shown.length - 1].frames).toEqual('right');
        const t0 = 800 + FRAME;
        const { shown } = runBank(() => -1, 800,
            { from: t0, start: banked.state });
        for (const { t, frames } of shown) {
            // Level at once (no lingering right bank), left only after a
            // full delay measured from the reversal.
            expect(frames).withContext(`t=${(t - t0).toFixed(1)}`)
                .toEqual(t - t0 < BANK_DELAY_MS ? 'normal' : 'left');
        }
    });

    it('bridges a zero no longer than BANK_GAP_HOLD_MS: bank and clock kept',
        () => {
            // Banked, then single-frame zeros every 10 frames (an NPC's
            // turnTo snapping onto its goal mid-turn).
            const gappy = (t: number) => Math.round(t / FRAME) % 10 === 5
                ? 0 : 1;
            const { shown } = runBank(gappy, 3000);
            expect(shown.filter(s => s.t >= BANK_DELAY_MS)
                .every(s => s.frames === 'right')).toBeTrue();

            // A gap during the delay does not restart it either.
            const gapEarly = (t: number) =>
                t > 200 && t < 200 + BANK_GAP_HOLD_MS - 2 * FRAME ? 0 : 1;
            const early = runBank(gapEarly, 1000).shown;
            const firstBank = early.find(s => s.frames === 'right')!;
            expect(firstBank.t).toBeGreaterThanOrEqual(BANK_DELAY_MS);
            expect(firstBank.t).toBeLessThan(BANK_DELAY_MS + FRAME);
        });

    it('un-banks once turning has read zero for longer than the hold', () => {
        const banked = runBank(() => 1, 1000).state;
        const t0 = 1000 + FRAME;
        const { shown, state } = runBank(() => 0, 500,
            { from: t0, start: banked });
        for (const { t, frames } of shown) {
            expect(frames).withContext(`t=+${(t - t0).toFixed(1)}`)
                .toEqual(t - t0 <= BANK_GAP_HOLD_MS ? 'right' : 'normal');
        }
        // The next turn waits the whole delay again.
        const t1 = t0 + 500 + FRAME;
        const again = runBank(() => 1, 600, { from: t1, start: state }).shown;
        expect(again.find(s => s.frames === 'right')!.t - t1)
            .toBeGreaterThanOrEqual(BANK_DELAY_MS);
    });

    it('banks a steady turn even when display frames are far apart', () => {
        // A stalled or slow display (frames 200 ms apart, longer than the
        // gap hold) still sees an unbroken turn: the hold measures ZERO
        // readings, not the time between frames.
        let state: BankState | undefined;
        const shown: FrameSetName[] = [];
        for (let t = 0; t <= 1000; t += 200) {
            const r = stepBank(state, -1, t);
            state = r.state;
            shown.push(r.frames);
        }
        expect(shown).toEqual(
            ['normal', 'normal', 'normal', 'left', 'left', 'left']);
    });

    it('treats short bursts separated by long zeros as no turn at all', () => {
        // +1 for 100 ms, then 200 ms of zero, repeated: no sustained turn.
        const bursts = (t: number) => t % 300 < 100 ? 1 : 0;
        expect(runBank(bursts, 5000).shown.every(s => s.frames === 'normal'))
            .toBeTrue();
    });

    it('starts afresh if the display clock runs backwards', () => {
        const banked = runBank(() => 1, 1000).state;
        expect(stepBank(banked, 1, 10).frames).toEqual('normal');
    });
});

describe('stepGlow (#357 engine glow fade)', () => {
    function runGlow(accelerating: (t: number) => number, ms: number,
        { from = 0, start }: { from?: number, start?: GlowState } = {}) {
        let state = start;
        const levels: { t: number, level: number }[] = [];
        for (let t = from; t <= from + ms + 1e-9; t += FRAME) {
            state = stepGlow(state, accelerating(t), t);
            levels.push({ t, level: state.level });
        }
        return { state: state!, levels };
    }

    it('starts at the target on first sight (no fade-in on arrival)', () => {
        expect(stepGlow(undefined, 1, 1234).level).toEqual(1);
        expect(stepGlow(undefined, 0, 1234).level).toEqual(0);
    });

    it('fades out linearly over GLOW_FADE_MS when thrust stops', () => {
        const on = stepGlow(undefined, 1, 0);
        const { levels } = runGlow(() => 0, 700, { from: FRAME, start: on });
        for (const { t, level } of levels) {
            expect(level).withContext(`t=${t.toFixed(1)}`)
                .toBeCloseTo(Math.max(0, 1 - t / GLOW_FADE_MS), 6);
        }
    });

    it('fades in linearly over GLOW_FADE_MS when thrust starts', () => {
        const off = stepGlow(undefined, 0, 0);
        const { levels } = runGlow(() => 1, 700, { from: FRAME, start: off });
        for (const { t, level } of levels) {
            expect(level).withContext(`t=${t.toFixed(1)}`)
                .toBeCloseTo(Math.min(1, t / GLOW_FADE_MS), 6);
        }
    });

    it('barely dims for a one-frame thrust dropout', () => {
        const dropout = (t: number) => Math.abs(t - 300) < FRAME / 2 ? 0 : 1;
        const { levels } = runGlow(dropout, 1000,
            { start: stepGlow(undefined, 1, -FRAME) });
        const min = Math.min(...levels.map(l => l.level));
        expect(min).toBeCloseTo(1 - FRAME / GLOW_FADE_MS, 6);
        expect(levels[levels.length - 1].level).toEqual(1);
    });

    it('clamps the target to [0, 1] (braking reads -1)', () => {
        const on = stepGlow(undefined, 1, 0);
        const later = stepGlow(on, -1, 10_000);
        expect(later.level).toEqual(0);
        expect(stepGlow(undefined, -1, 0).level).toEqual(0);
        expect(stepGlow(undefined, 2, 0).level).toEqual(1);
    });

    // Reference "Engine glow under the afterburner (abglow)".
    it('drives toward AFTERBURNER_GLOW_LEVEL while the burner is engaged', () => {
        expect(stepGlow(undefined, 1, 0, true).level)
            .toEqual(AFTERBURNER_GLOW_LEVEL);
        // Braking never lights it, burner or not.
        expect(stepGlow(undefined, -1, 0, true).level).toEqual(0);
    });

    it('ramps at one thrust level per GLOW_FADE_MS, burner included', () => {
        // Dark to the burner: AFTERBURNER_GLOW_LEVEL fade times.
        let s = stepGlow(undefined, 0, 0);
        s = stepGlow(s, 1, GLOW_FADE_MS, true);
        expect(s.level).toBeCloseTo(1, 6);
        s = stepGlow(s, 1, AFTERBURNER_GLOW_LEVEL * GLOW_FADE_MS, true);
        expect(s.level).toBeCloseTo(AFTERBURNER_GLOW_LEVEL, 6);
        // Burner to thrust: only the difference (measured 0.07-0.18 s).
        const step = (AFTERBURNER_GLOW_LEVEL - 1) * GLOW_FADE_MS;
        const half = stepGlow(s, 1, s.at + step / 2, false);
        expect(half.level).toBeCloseTo((AFTERBURNER_GLOW_LEVEL + 1) / 2, 6);
        expect(stepGlow(half, 1, s.at + step, false).level).toBeCloseTo(1, 6);
    });

    it('fades fully in within the measured 0.37-0.44 s', () => {
        expect(GLOW_FADE_MS).toBeGreaterThanOrEqual(370);
        expect(GLOW_FADE_MS).toBeLessThanOrEqual(440);
    });
});

describe('cruiseGlow', () => {
    const physics = (movementType: MovementType) =>
        ({ maxVelocity: 200, turnRate: 1, acceleration: 100, movementType });

    it('keeps an inertialess ship\'s engines lit in proportion to its speed', () => {
        const at = (speed: number) =>
            cruiseGlow(physics(MovementType.INERTIALESS), speed, false);
        expect([0, 50, 200, 900].map(at)).toEqual([0, 0.25, 1, 1]);
    });

    it('leaves a coasting or disabled ship dark', () => {
        expect(cruiseGlow(physics(MovementType.INERTIAL), 200, false)).toBe(0);
        expect(cruiseGlow(physics(MovementType.INERTIALESS), 200, true)).toBe(0);
        expect(cruiseGlow(undefined, 200, false)).toBe(0);
    });
});

describe('engineGlowAlpha (abglow)', () => {
    it('is dark at level 0 whatever the flicker', () => {
        expect(engineGlowAlpha(0, 0)).toEqual(0);
        expect(engineGlowAlpha(0, 0.99)).toEqual(0);
    });

    it('spans the measured thrust range at full thrust', () => {
        // Original, four hulls: 0.52-0.59 dimmest, 0.66-0.76 brightest.
        expect(engineGlowAlpha(1, 0)).toBeCloseTo(ENGINE_GLOW_ALPHA, 6);
        expect(engineGlowAlpha(1, 1))
            .toBeCloseTo(ENGINE_GLOW_ALPHA + ENGINE_GLOW_FLICKER, 6);
        expect(engineGlowAlpha(1, 0)).toBeGreaterThanOrEqual(0.52);
        expect(engineGlowAlpha(1, 1)).toBeLessThanOrEqual(0.76);
    });

    it('is brighter and relatively steadier on the afterburner', () => {
        const lo = engineGlowAlpha(AFTERBURNER_GLOW_LEVEL, 0);
        const hi = engineGlowAlpha(AFTERBURNER_GLOW_LEVEL, 1);
        // Original: 0.75-0.86 dimmest, 0.88-1.01 brightest.
        expect(lo).toBeGreaterThanOrEqual(0.75);
        expect(lo).toBeLessThanOrEqual(0.86);
        expect(hi).toBeGreaterThanOrEqual(0.88);
        expect(hi).toBeLessThanOrEqual(1);
        // Same absolute flicker depth, so a smaller min/max swing than
        // thrust's (measured 0.84-0.86 vs 0.77-0.80).
        expect(hi - lo).toBeCloseTo(ENGINE_GLOW_FLICKER, 6);
        expect(lo / hi).toBeGreaterThan(
            engineGlowAlpha(1, 0) / engineGlowAlpha(1, 1));
    });

    it('scales the flicker with a fading glow and caps at 1', () => {
        expect(engineGlowAlpha(0.5, 1)).toBeCloseTo(
            0.5 * (ENGINE_GLOW_ALPHA + ENGINE_GLOW_FLICKER), 6);
        expect(engineGlowAlpha(5, 1)).toEqual(1);
    });
});

describe('glowDrive (fighterjoin)', () => {
    const own = { accelerating: 0, afterburning: false };
    const leader = { accelerating: 1, afterburning: true };
    it('is the leader\'s while carried, the ship\'s own otherwise', () => {
        expect(glowDrive(own, true, leader)).toEqual(leader);
        expect(glowDrive(own, false, leader)).toEqual(own);
        // A carried follower whose leader is not in the display world.
        expect(glowDrive(own, true, undefined)).toEqual(own);
    });
});

describe('afterburnerEngaged (abglow)', () => {
    it('reads a raised effective acceleration as the burner', () => {
        // The player's burner (x 5.4) and an AI burner (x 1.6).
        expect(afterburnerEngaged(540, 100, false)).toBeTrue();
        expect(afterburnerEngaged(160, 100, false)).toBeTrue();
        // Plain thrust, and an ion-cut hull at its own (cut) rate.
        expect(afterburnerEngaged(100, 100, false)).toBeFalse();
        expect(afterburnerEngaged(40, 40, false)).toBeFalse();
        expect(afterburnerEngaged(100 * AFTERBURNER_DETECT_RATIO, 100, false))
            .toBeFalse();
    });

    it('never during a jump (its burn replaces the acceleration) or with no hull acceleration', () => {
        expect(afterburnerEngaged(5000, 100, true)).toBeFalse();
        expect(afterburnerEngaged(10, 0, false)).toBeFalse();
    });
});

describe('stepShipMotionDisplay (pooled graphics)', () => {
    it('discards state built for another entity', () => {
        let state: ShipMotionDisplayState | undefined;
        for (let t = 0; t < 1000; t += FRAME) {
            state = stepShipMotionDisplay(state, 'ship-a', 1, 0, t).state;
        }
        expect(stepShipMotionDisplay(state, 'ship-a', 1, 0, 1000).frames)
            .toEqual('right');
        // The same graphic handed to ship-b, which is turning and
        // thrusting: it must not inherit a's bank, nor a's dark glow.
        const b = stepShipMotionDisplay(state, 'ship-b', 1, 1, 1000);
        expect(b.frames).toEqual('normal');
        expect(b.glow).toEqual(1);
        expect(b.state.owner).toEqual('ship-b');
    });

    it('is cleared by AnimationGraphic.reset() (the pool acquire path)', () => {
        // reset() without building PIXI sprite sheets: a graphic with no
        // layers exercises exactly the fields reset() owns.
        const graphic = Object.create(AnimationGraphic.prototype) as
            AnimationGraphic;
        Object.assign(graphic, {
            sprites: new Map(), container: new PIXI.Container(),
        });
        graphic.motionDisplay =
            stepShipMotionDisplay(undefined, 'ship-a', 1, 1, 0).state;
        graphic.reset();
        expect(graphic.motionDisplay).toBeUndefined();
    });
});

describe('ObjectDrawSystem bank and glow (#357)', () => {
    // A graphic with one hull layer and one glow layer that records the
    // frame set it was told to use, like SpriteSheetSprite does.
    function fakeLayer() {
        return {
            pixiSprite: new PIXI.Sprite(),
            set: 'normal' as string,
            rotation: 0,
            setFramesToUse(frames: string) { this.set = frames; },
        };
    }

    function drawWorld() {
        const world = new World('object-draw-bank-test');
        world.resources.set(CameraFocus, { x: 0, y: 0 });
        const time = { time: 0, delta_ms: FRAME, delta_s: FRAME / 1000, frame: 0 };
        world.resources.set(TimeResource, time);
        world.addSystem(ObjectDrawSystem);
        const hull = fakeLayer();
        const glow = fakeLayer();
        const graphic = Object.create(AnimationGraphic.prototype) as
            AnimationGraphic;
        Object.assign(graphic, {
            container: new PIXI.Container(),
            sprites: new Map([['baseImage', hull], ['glowImage', glow]]),
        });
        const movement: MovementState = {
            accelerating: 1, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        };
        world.entities.set('npc', new Entity('npc')
            .addComponent(MovementStateComponent, movement)
            .addComponent(AnimationGraphicComponent, graphic));
        const step = (turning: number, accelerating: number) => {
            const m = world.entities.get('npc')!.components
                .get(MovementStateComponent)!;
            m.turning = turning;
            m.accelerating = accelerating;
            time.time += FRAME;
            time.frame++;
            world.step();
        };
        return { step, hull, glow, world };
    }

    it('does not flip the sprite set while the steering wiggles', () => {
        const { step, hull, glow } = drawWorld();
        const sets = new Set<string>();
        for (let i = 0; i < 120; i++) {
            step(i % 3 === 0 ? 0 : i % 2 ? 1 : -1, 1);
            sets.add(hull.set);
            expect(glow.set).toEqual(hull.set);
        }
        expect([...sets]).toEqual(['normal']);
    });

    it('banks every layer after a sustained turn', () => {
        const { step, hull, glow } = drawWorld();
        for (let i = 0; i < 60; i++) {
            step(-1, 1);
        }
        expect(hull.set).toEqual('left');
        expect(glow.set).toEqual('left');
    });

    it('keeps the engine glow through a one-frame thrust dropout', () => {
        const { step, glow } = drawWorld();
        for (let i = 0; i < 30; i++) {
            step(0, 1);
        }
        step(1, 0); // The NPC's one-tick retrograde blip: turn, no thrust.
        // Smoothed level (1 - one frame's fade), flicker on top.
        expect(glow.pixiSprite.alpha).toBeGreaterThan(
            (1 - FRAME / GLOW_FADE_MS) * ENGINE_GLOW_ALPHA - 1e-9);
        for (let i = 0; i < 60; i++) {
            step(0, 0);
        }
        expect(glow.pixiSprite.alpha).toEqual(0);
    });

    it('glows brighter while the synced acceleration shows a burner (abglow)', () => {
        const { step, glow, world } = drawWorld();
        const entity = world.entities.get('npc')!;
        const physics = { acceleration: 100, maxVelocity: 300,
            movementType: MovementType.INERTIAL, turnRate: 1 };
        entity.components.set(MovementPhysicsComponent, physics);
        entity.components.set(ShipPhysicsComponent,
            { acceleration: 100, turnRate: 30 } as ShipPhysics);
        const range = (frames: number) => {
            const alphas: number[] = [];
            for (let i = 0; i < frames; i++) {
                step(0, 1);
                alphas.push(glow.pixiSprite.alpha);
            }
            return alphas.slice(-30);
        };
        const thrust = range(60);
        expect(Math.min(...thrust)).toBeGreaterThanOrEqual(ENGINE_GLOW_ALPHA - 1e-9);
        expect(Math.max(...thrust)).toBeLessThanOrEqual(
            ENGINE_GLOW_ALPHA + ENGINE_GLOW_FLICKER + 1e-9);
        physics.acceleration = 540; // The player's burner: x 5.4.
        const burn = range(60);
        expect(Math.min(...burn)).toBeGreaterThanOrEqual(
            AFTERBURNER_GLOW_LEVEL * ENGINE_GLOW_ALPHA - 1e-9);
        physics.acceleration = 100;
        const after = range(60);
        expect(Math.max(...after)).toBeLessThanOrEqual(
            ENGINE_GLOW_ALPHA + ENGINE_GLOW_FLICKER + 1e-9);
    });

    it('lights a CARRIED follower\'s glow with its leader\'s drive '
        + '(fighterjoin)', () => {
            const { step, glow, world } = drawWorld();
            const follower = world.entities.get('npc')!;
            // The leader: thrusting, then burning, then coasting.
            const leaderMovement: MovementState = {
                accelerating: 1, position: new Position(0, -40),
                rotation: new Angle(0), turnBack: false, turning: 0,
                velocity: new Vector(0, 300),
            };
            const leaderPhysics = { acceleration: 100, maxVelocity: 300,
                movementType: MovementType.INERTIAL, turnRate: 1 };
            world.entities.set('leader', new Entity('leader')
                .addComponent(MovementStateComponent, leaderMovement)
                .addComponent(MovementPhysicsComponent, leaderPhysics)
                .addComponent(ShipPhysicsComponent,
                    { acceleration: 100, turnRate: 30 } as ShipPhysics));
            follower.components.set(FormationComponent,
                { leader: 'leader', slot: 0, carried: true });
            const settle = () => {
                const alphas: number[] = [];
                // 1.5 s: past the slowest fade (burner to dark, 0.58 s).
                for (let i = 0; i < 90; i++) {
                    // The carry moves the follower with NO thrust of its own.
                    step(0, 0);
                    alphas.push(glow.pixiSprite.alpha);
                }
                return alphas.slice(-30);
            };
            const thrust = settle();
            expect(Math.min(...thrust))
                .toBeGreaterThanOrEqual(ENGINE_GLOW_ALPHA - 1e-9);
            leaderPhysics.acceleration = 540; // the leader's burner, x 5.4
            const burn = settle();
            expect(Math.min(...burn)).toBeGreaterThanOrEqual(
                AFTERBURNER_GLOW_LEVEL * ENGINE_GLOW_ALPHA - 1e-9);
            leaderPhysics.acceleration = 100;
            leaderMovement.accelerating = 0; // the leader coasts
            expect(Math.max(...settle())).toEqual(0);
            // Not carried (joining, or out of formation): its own drive.
            leaderMovement.accelerating = 1;
            follower.components.set(FormationComponent,
                { leader: 'leader', slot: 0, joining: true });
            expect(Math.max(...settle())).toEqual(0);
        });

    it('hides off-screen graphics when WorldScreenSize is set and unhides them when they enter view', () => {
        const world = new World('object-draw-cull-test');
        const camera = { x: 0, y: 0 };
        world.resources.set(CameraFocus, camera);
        world.resources.set(WorldScreenSize, { x: 1000, y: 800 });
        world.resources.set(TimeResource, { time: 16, delta_ms: 16, delta_s: 0.016, frame: 1 });
        world.addSystem(ObjectDrawSystem);

        const hull = fakeLayer();
        const graphic = Object.create(AnimationGraphic.prototype) as AnimationGraphic;
        Object.assign(graphic, {
            container: new PIXI.Container(),
            sprites: new Map([['baseImage', hull]]),
            size: { x: 64, y: 64 },
        });
        const movement: MovementState = {
            accelerating: 0, position: new Position(3000, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        };
        world.entities.set('far', new Entity('far')
            .addComponent(MovementStateComponent, movement)
            .addComponent(AnimationGraphicComponent, graphic));

        // 3000 px away exceeds half-width (500) + radius + padding -> culled.
        world.step();
        expect(graphic.container.visible).toBeFalse();
        // Single-layer non-turning/non-thrusting entity skips motionDisplay allocation.
        expect(graphic.motionDisplay).toBeUndefined();

        // Inside viewport + padding -> visible.
        movement.position = new Position(500 + VIEWPORT_CULL_PADDING_PX, 0);
        world.step();
        expect(graphic.container.visible).toBeTrue();
    });
});
