import "jasmine";
import { Entity } from "nova_ecs/entity";
import { TimePlugin, TimeScaleResource, useFixedTimestep } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import {
    DisplayAssetDataResource, PlayerSoundEvent, SimulationGameDataResource,
    SoundEvent,
} from '../nova_plugin/core/index.js';
import { BeamDataComponent } from "../nova_plugin/combat/index.js";
import { PlayerShipSelector } from "../nova_plugin/player/index.js";
import { JUMP_CLOCK_X2_SCALE } from "../nova_plugin/travel/index.js";
import { WeaponsState, WeaponsStateComponent } from "../nova_plugin/ship/index.js";
import { CloakSoundPlugin } from './cloak_sound_plugin.js';
import { loopDemand } from "./looping_sounds.js";
import { SimulationTimeResource } from "./simulation_time.js";
import {
    fittedPlayback, LoopingSounds, playLocalShipSound, restartLoops, SoundPlugin,
} from "./sound_plugin.js";
import { DockedShip, DockedShipResource } from "./docked_ship.js";
import { SOUND_EXPLOSION_LOOP, UiSoundEvent } from "./ui_sound.js";

const PLAYER_UUID = 'player ship';
const OTHER_UUID = 'other ship';

/** What each play() call asked @pixi/sound for. */
interface PlayCall {
    id: string;
    /** The first argument to play(): options, a complete callback, or nothing. */
    arg: unknown;
}

/**
 * One AudioBufferSourceNode: what is actually heard. `playing` until
 * something calls stop() on it, which nothing ever does for an ORPHANED
 * one (its instance moved on to a new source without stopping it), or
 * until it reaches the end of an iteration with `loop` off.
 */
interface FakeSource {
    id: string;
    playing: boolean;
    /** AudioBufferSourceNode.loop, which instance.refresh() keeps in sync. */
    loop: boolean;
    /** The instance that started it (whether or not it still holds it). */
    owner: FakeInstance;
}

/**
 * A model of @pixi/sound's WebAudioContext auto-pause and WebAudioInstance,
 * faithful in the parts that decide whether a sound ever stops (see
 * node_modules/@pixi/sound/lib/webaudio/WebAudioInstance.mjs):
 *  - play() makes a NEW source and drops the old one without stopping it;
 *  - stop() acts only on an instance that has a source, and emits `stop`;
 *  - the `loop` setter (refresh()) copies the flag onto the live source;
 *  - a source whose iteration ends with `loop` off ends by itself
 *    (onended -> _onComplete): the instance drops it and emits `end`;
 *  - refreshPaused() compares `_paused || context.paused` with the last
 *    state it saw (`_pausedReal`: undefined on a FRESH instance, false on
 *    a pooled one, whose destroy() reset it) and on a change either drops
 *    the source (paused) or re-plays (resumed);
 *  - the context's blur/focus handlers set its `paused` and refreshPaused()
 *    every instance;
 *  - Sound.play takes an instance from the shared pool if there is one;
 *    an instance goes back to the pool (destroy(): listeners cleared)
 *    when it stops or ends.
 */
const fakeContext = {
    paused: false,
    /** Instances subscribed to the context's refreshPaused. */
    instances: new Set<FakeInstance>(),
    /** Every source ever started. */
    sources: [] as FakeSource[],
    /** Sound._pool. */
    pool: [] as FakeInstance[],
    /** WebAudioContext.onBlur. */
    blur() {
        this.paused = true;
        for (const instance of [...this.instances]) {
            instance.refreshPaused();
        }
    },
    /** WebAudioContext.onFocus. */
    focus() {
        this.paused = false;
        for (const instance of [...this.instances]) {
            instance.refreshPaused();
        }
    },
    /**
     * Audio time passes to the next iteration boundary of every playing
     * source of `id`: a looping one starts its next iteration, any other
     * ends (and fires onended if its instance still holds it). A paused
     * (suspended) context does not advance.
     */
    endIteration(id: string) {
        if (this.paused) {
            return;
        }
        for (const source of [...this.sources]) {
            if (source.id === id && source.playing && !source.loop) {
                source.playing = false;
                source.owner.onEnded(source);
            }
        }
    },
    /** Playing sources no instance holds any more: they never stop. */
    orphans() {
        return this.sources.filter(source => source.playing
            && !source.owner.holds(source)).length;
    },
    reset() {
        this.paused = false;
        this.instances.clear();
        this.sources.length = 0;
        this.pool.length = 0;
    },
};

class FakeInstance {
    private loopFlag = false;
    private pausedFlag = false;
    private pausedReal: boolean | undefined = undefined;
    private source: FakeSource | undefined;
    private listeners = new Map<string, (() => void)[]>();

    constructor(public id: string) { }

    play(loop: boolean) {
        this.pausedFlag = false;
        this.loopFlag = loop;
        this.source = { id: this.id, playing: true, loop, owner: this };
        fakeContext.sources.push(this.source);
    }

    stop() {
        if (this.source) {
            this.internalStop();
            this.emit('stop');
        }
    }

    get loop() {
        return this.loopFlag;
    }

    set loop(loop: boolean) {
        this.loopFlag = loop;
        if (this.source) {
            this.source.loop = loop;
        }
    }

    get paused() {
        return this.pausedFlag;
    }

    set paused(paused: boolean) {
        this.pausedFlag = paused;
        this.refreshPaused();
    }

    refreshPaused() {
        const pausedReal = this.pausedFlag || fakeContext.paused;
        if (pausedReal !== this.pausedReal) {
            this.pausedReal = pausedReal;
            if (pausedReal) {
                this.internalStop();
            } else {
                this.play(this.loopFlag);
            }
        }
    }

    /** EventEmitter.once (all of Sound.play's and ours are once). */
    once(event: string, fn: () => void) {
        const list = this.listeners.get(event) ?? [];
        list.push(fn);
        this.listeners.set(event, list);
        return this;
    }

    holds(source: FakeSource) {
        return this.source === source;
    }

    /** The source's onended: _onComplete. */
    onEnded(source: FakeSource) {
        if (this.source === source) {
            this.source = undefined;
            this.emit('end');
        }
    }

    /** _poolInstance's destroy(): back to a pristine pooled instance. */
    destroy() {
        this.internalStop();
        this.listeners.clear();
        this.loopFlag = false;
        this.pausedFlag = false;
        this.pausedReal = false;
    }

    /** eventemitter3: one emit runs a snapshot of its listeners. */
    private emit(event: string) {
        const list = this.listeners.get(event) ?? [];
        this.listeners.delete(event);
        for (const fn of list) {
            fn();
        }
    }

    private internalStop() {
        if (this.source) {
            this.source.playing = false;
            this.source = undefined;
        }
    }
}

/** The Raven's Capacitor Pulse Laser (wëap 146): snd 225, loop flag. */
const PULSE_LASER = 'nova:146';
const PULSE_SOUND = 'nova:225';
const PULSE_LASER_DATA = {
    reload: 500, burstCount: 0, burstReload: 0, fireSimultaneously: false,
    loopSound: true, sound: PULSE_SOUND, guidance: 'beam',
    type: 'BeamWeaponData',
};

/**
 * @param sounds The display asset cache's loaded Sounds. Pass the map of
 * an earlier world to model the next session's world, which shares the
 * runtime's asset cache (and @pixi/sound's context) with the last one.
 */
async function makeSoundWorld(
    weaponData: Record<string, unknown> = { [PULSE_LASER]: PULSE_LASER_DATA },
    sounds = new Map<string, unknown>()) {
    const world = new World('sound test');
    const played: string[] = [];
    const stopped: string[] = [];
    const plays: PlayCall[] = [];
    /** The live instances of each sound id, as @pixi/sound tracks them. */
    const instances = new Map<string, FakeInstance[]>();
    const fakeSound = (id: string) => {
        const list: FakeInstance[] = [];
        let stoppingAll = false;
        instances.set(id, list);
        return {
            volume: 0,
            isLoaded: true,
            instances: list,
            context: fakeContext,
            play(arg?: { loop?: boolean }) {
                played.push(id);
                plays.push({ id, arg });
                const pooled = fakeContext.pool.pop();
                if (pooled) {
                    pooled.id = id;
                }
                const instance = pooled ?? new FakeInstance(id);
                fakeContext.instances.add(instance);
                // Sound._onComplete: leave the Sound, back to the pool.
                const complete = (wasStop: boolean) => {
                    const index = list.indexOf(instance);
                    if (index >= 0) {
                        list.splice(index, 1);
                        if (wasStop && !stoppingAll) {
                            stopped.push(id);
                        }
                    }
                    fakeContext.instances.delete(instance);
                    instance.destroy();
                    fakeContext.pool.push(instance);
                };
                list.push(instance);
                instance.once('end', () => complete(false));
                instance.once('stop', () => complete(true));
                instance.play(Boolean(arg?.loop));
                return instance;
            },
            // Sound.stop: one record for the call, whatever it stops.
            stop() {
                stopped.push(id);
                stoppingAll = true;
                for (const instance of [...list]) {
                    instance.stop();
                }
                stoppingAll = false;
            },
        };
    };
    const fakeAssets = {
        data: {
            Sound: {
                getCached(id: string) {
                    if (!sounds.has(id)) {
                        sounds.set(id, fakeSound(id));
                    }
                    return sounds.get(id);
                },
                // SoundPlugin pre-warms the UI sounds via get().
                get(id: string) {
                    return Promise.resolve(this.getCached(id));
                },
            },
        },
    } as unknown as DisplayAssetDataInterface;
    world.resources.set(DisplayAssetDataResource, fakeAssets);
    world.resources.set(SimulationGameDataResource, {
        data: { Weapon: { getCached: (id: string) => weaponData[id] } },
    } as unknown as SimulationGameDataInterface);
    // The per-frame sound limiter keys off the display clock, so the
    // sound systems need TimeResource (the real display world always has
    // it — every animation system reads it).
    await world.addPlugin(TimePlugin);
    await world.addPlugin(SoundPlugin);

    const player = new Entity('player');
    player.components.set(PlayerShipSelector, undefined);
    world.entities.set(PLAYER_UUID, player);
    world.entities.set(OTHER_UUID, new Entity('other'));

    /**
     * Sources of `id` that are heard (or, started on a paused context,
     * will be once it resumes): orphaned ones included, which no instance
     * holds any more — exactly what "loops forever" sounds like.
     */
    const live = (id: string) => fakeContext.sources
        .filter(source => source.id === id && source.playing).length;
    /** Every instance of `id`, pinned or not. */
    const all = (id: string) => (instances.get(id) ?? []).length;
    /** Sources of `id` that will start another iteration (loop on). */
    const looping = (id: string) => fakeContext.sources
        .filter(source => source.id === id && source.playing
            && source.loop).length;
    /** Sets the mirrored simulation clock, as applySimulationFrame does. */
    const setSimTime = (time: number) => world.resources.set(
        SimulationTimeResource,
        { time, delta_ms: 1000 / 60, delta_s: 1 / 60, frame: 0 });
    /** Gives `entity` the mirrored WeaponsState of one weapon. */
    const arm = (entity: Entity, firing: boolean, lastFired?: number,
        weapon = PULSE_LASER) => {
        const state: WeaponsState = new Map([[weapon,
            lastFired === undefined ? { count: 1, firing }
                : { count: 1, firing, lastFired }]]);
        entity.components.set(WeaponsStateComponent, state);
    };
    return {
        world, played, stopped, plays, instances, live, all, looping, player,
        sounds, setSimTime, arm,
    };
}

describe('display sound plugin', () => {
    beforeEach(() => fakeContext.reset());

    it('handles unavailable optional sounds during startup', async () => {
        const { world } = await makeSoundWorld();
        await world.removePlugin(SoundPlugin);
        const sounds = world.resources.get(DisplayAssetDataResource)!.data.Sound;
        const get = spyOn(sounds, 'get').and.rejectWith(new Error('missing'));
        await world.addPlugin(SoundPlugin);
        await world.addPlugin(CloakSoundPlugin);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(get).toHaveBeenCalled();
    });

    it('plays untargeted sounds for everyone', async () => {
        const { world, played } = await makeSoundWorld();
        world.emit(SoundEvent, { id: 'nova:200' });
        world.step();
        // Exactly once: the player-only system must not double-play
        // the everyone-hears channel.
        expect(played).toEqual(['nova:200']);
    });

    it("plays player-only sounds for the local player's ship", async () => {
        const { world, played } = await makeSoundWorld();
        world.emit(PlayerSoundEvent, { id: 'nova:128' }, [PLAYER_UUID]);
        world.step();
        expect(played).toEqual(['nova:128']);
    });

    it("keeps other ships' player-only sounds silent", async () => {
        const { world, played } = await makeSoundWorld();
        world.emit(PlayerSoundEvent, { id: 'nova:128' }, [OTHER_UUID]);
        world.step();
        expect(played).toEqual([]);
    });

    it('stops playback instead of playing when asked', async () => {
        const { world, played, stopped } = await makeSoundWorld();
        world.emit(PlayerSoundEvent,
            { id: 'nova:128', stop: true }, [PLAYER_UUID]);
        world.step();
        expect(played).toEqual([]);
        expect(stopped).toEqual(['nova:128']);
    });

    it("ignores stops targeted at other ships' sounds", async () => {
        const { world, stopped } = await makeSoundWorld();
        world.emit(PlayerSoundEvent,
            { id: 'nova:128', stop: true }, [OTHER_UUID]);
        world.step();
        expect(stopped).toEqual([]);
    });

    // Reference "The hyperspace jump sound (jumpsnd)": the warp-up (snd
    // 128, 6.078 s) resampled to fill the 4.667 s up to the departure; at
    // 2x (jumpsnd2x) its double-speed take, snd 129 (4.209 s), whole, at
    // the same rate, on the longer 2x clock.
    describe('a fitted sound (the warp-up)', () => {
        const WARP_UP = 'nova:128';
        const WARP_UP_X2 = 'nova:129';
        const LENGTH_S = 6.078;
        const X2_LENGTH_S = 4.209;
        async function fittedWorld(roomSpeed?: number,
            { x2Loaded = true } = {}) {
            const env = await makeSoundWorld();
            const cache = env.world.resources.get(DisplayAssetDataResource)!
                .data.Sound;
            const sound = cache.getCached(WARP_UP) as unknown as
                { duration: number };
            sound.duration = LENGTH_S;
            const x2 = cache.getCached(WARP_UP_X2) as unknown as
                { duration: number, isLoaded: boolean };
            x2.duration = X2_LENGTH_S;
            x2.isLoaded = x2Loaded;
            if (roomSpeed !== undefined) {
                env.world.resources.set(TimeScaleResource,
                    { scale: roomSpeed });
            }
            return env;
        }

        it('plays faster, from its start, to last fitMs at 1x', async () => {
            const { world, plays } = await fittedWorld();
            world.emit(PlayerSoundEvent, { id: WARP_UP, fitMs: 4667 },
                [PLAYER_UUID]);
            world.step();
            expect(plays.length).toBe(1);
            expect(plays[0]!.id).toBe(WARP_UP);
            const { speed, start } = plays[0]!.arg as
                { speed: number, start: number };
            expect(speed).toBeCloseTo(1.3024, 3);
            expect(start).toBe(0);
        });

        // The original at 2x: 129, whole, at the hull's 1x rate (1.302x),
        // ending on the departure. A jump clock started at 2x is
        // JUMP_CLOCK_X2_SCALE longer and names 129 for its warp-up
        // (jump_plugin.ts THE 2X CLOCK): 4,667 ms x 2 x 4.209 / 6.078 =
        // 6,464 ms of simulation time, 3.232 s of real time at 2x.
        const X2_FIT_MS = Math.round(4667 * JUMP_CLOCK_X2_SCALE);
        it('plays the 2x take whole at 2x, at the 1x rate, ending on the '
            + 'departure', async () => {
            expect(X2_FIT_MS).toBe(6464);
            const { world, plays } = await fittedWorld(2);
            world.emit(PlayerSoundEvent, { id: WARP_UP_X2, fitMs: X2_FIT_MS },
                [PLAYER_UUID]);
            world.step();
            expect(plays.map(p => p.id)).toEqual([WARP_UP_X2]);
            const { speed, start } = plays[0]!.arg as
                { speed: number, start: number };
            expect(start).toBe(0);
            expect(speed).toBeCloseTo(1.3024, 3);
            // It lasts the clock's warp-up in real time: half its
            // simulation span.
            expect(X2_LENGTH_S / speed).toBeCloseTo(X2_FIT_MS / 2000, 6);
        });

        it('stops the 2x take with the warp-up', async () => {
            const { world, stopped } = await fittedWorld(2);
            world.emit(PlayerSoundEvent, { id: WARP_UP_X2, fitMs: X2_FIT_MS },
                [PLAYER_UUID]);
            world.step();
            playLocalShipSound(world, { id: WARP_UP, stop: true });
            expect(stopped).toContain(WARP_UP_X2);
        });

        it('plays the 1x sound whole over the fit when the take did not '
            + 'load', async () => {
            const { world, plays } = await fittedWorld(2,
                { x2Loaded: false });
            world.emit(PlayerSoundEvent, { id: WARP_UP_X2, fitMs: X2_FIT_MS },
                [PLAYER_UUID]);
            world.step();
            expect(plays.map(p => p.id)).toEqual([WARP_UP]);
            const { speed, start } = plays[0]!.arg as
                { speed: number, start: number };
            expect(start).toBe(0);
            expect(LENGTH_S / speed).toBeCloseTo(X2_FIT_MS / 2000, 6);
        });

        // A room that went to 2x in the few ticks between a 1x clock's
        // start and its warp-up: 128 (the simulation's choice) whole over
        // the real time left, twice as fast, still ending on the departure.
        it('plays a 1x clock\'s warp-up whole when heard at 2x', async () => {
            const { world, plays } = await fittedWorld(2);
            world.emit(PlayerSoundEvent, { id: WARP_UP, fitMs: 4667 },
                [PLAYER_UUID]);
            world.step();
            expect(plays.map(p => p.id)).toEqual([WARP_UP]);
            const { speed, start } = plays[0]!.arg as
                { speed: number, start: number };
            expect(start).toBe(0);
            expect(speed).toBeCloseTo(2 * 1.3024, 3);
        });

        it('plays an unfitted sound as it always did', async () => {
            const { world, plays } = await fittedWorld(2);
            world.emit(PlayerSoundEvent, { id: WARP_UP }, [PLAYER_UUID]);
            world.step();
            expect(plays.map(p => p.id)).toEqual([WARP_UP]);
            expect(plays[0]!.arg).toBeUndefined();
        });

        it('falls back to a plain play without a length', () => {
            expect(fittedPlayback(0, 4667, 1)).toEqual({ speed: 1, start: 0 });
            expect(fittedPlayback(6, 0, 1)).toEqual({ speed: 1, start: 0 });
            // Whole over the real time: the room speed's share of fitMs.
            expect(fittedPlayback(6, 3000, 1)).toEqual({ speed: 2, start: 0 });
            expect(fittedPlayback(6, 3000, 2)).toEqual({ speed: 4, start: 0 });
            expect(fittedPlayback(6, 3000, 0.5)).toEqual({ speed: 1, start: 0 });
            // No speed reads as 1x.
            expect(fittedPlayback(6, 3000, 0)).toEqual({ speed: 2, start: 0 });
        });
    });

    // The departure's warp-out (display/jump_fade_plugin.ts): played from
    // a subscription in the frame that removes the ship, so at once.
    it('plays and stops a local ship sound at once, without a step',
        async () => {
        const { world, played, stopped } = await makeSoundWorld();
        playLocalShipSound(world, { id: 'nova:128', stop: true });
        playLocalShipSound(world, { id: 'nova:130' });
        expect(stopped).toEqual(['nova:128']);
        expect(played).toEqual(['nova:130']);
    });

    // The per-frame cap, through the real plugin rather than the pure
    // limiter (see sound_limiter_test for the logic itself): a fleet of
    // identical escorts told to attack fires on one frame.
    it('caps identical same-frame sounds at three', async () => {
        const { world, played } = await makeSoundWorld();
        for (let i = 0; i < 8; i++) {
            world.emit(SoundEvent, { id: 'nova:200' });
        }
        world.step();
        expect(played).toEqual(['nova:200', 'nova:200', 'nova:200']);
    });

    it('caps each sound id separately in one frame', async () => {
        const { world, played } = await makeSoundWorld();
        for (let i = 0; i < 5; i++) {
            world.emit(SoundEvent, { id: 'nova:200' });
            world.emit(SoundEvent, { id: 'nova:201' });
        }
        world.step();
        expect(played.filter(id => id === 'nova:200').length).toEqual(3);
        expect(played.filter(id => id === 'nova:201').length).toEqual(3);
    });

    /**
     * `{ loop: true }` has to reach @pixi/sound as a per-play OPTION.
     * Sound.play(callback) merges `{ complete }` over `{ loop: false }`, so
     * the old bare callback started every "loop" as a one-shot — the
     * player's death loop (snd 371, 0.46 s) fell silent for the rest of a
     * death sequence that can run 8 s.
     */
    it('starts a looping sound with the loop option', async () => {
        const { world, plays } = await makeSoundWorld();
        world.emit(UiSoundEvent, { id: SOUND_EXPLOSION_LOOP, loop: true });
        world.step();
        expect(plays.length).toEqual(1);
        expect(plays[0].arg).toEqual(jasmine.objectContaining({ loop: true }));
    });

    it('starts a one-shot sound without the loop option', async () => {
        const { world, plays } = await makeSoundWorld();
        world.emit(SoundEvent, { id: 'nova:200' });
        world.step();
        expect(plays.length).toEqual(1);
        expect(plays[0].arg).toBeUndefined();
    });

    it('starts a loop once, however often it is re-requested', async () => {
        // The spaceport ambient re-emits its loop every frame; that must
        // not restart (or stack) a loop that is already running.
        const { world, played } = await makeSoundWorld();
        for (let i = 0; i < 5; i++) {
            world.emit(UiSoundEvent, { id: 'nova:900', loop: true });
            world.step();
        }
        expect(played).toEqual(['nova:900']);
    });

    it('lets a stopped loop start again', async () => {
        const { world, played, stopped } = await makeSoundWorld();
        world.emit(UiSoundEvent, { id: 'nova:900', loop: true });
        world.step();
        world.emit(UiSoundEvent, { id: 'nova:900', stop: true });
        world.step();
        expect(stopped).toEqual(['nova:900']);
        world.emit(UiSoundEvent, { id: 'nova:900', loop: true });
        world.step();
        expect(played).toEqual(['nova:900', 'nova:900']);
    });

    it('stops every running loop when the plugin is removed', async () => {
        // The systems that would stop a loop leave with the world; a loop
        // that outlived them would ring forever.
        const { world, stopped, player, arm, setSimTime, live } =
            await makeSoundWorld();
        world.emit(UiSoundEvent, { id: 'nova:900', loop: true });
        world.emit(UiSoundEvent, { id: 'nova:901', loop: true });
        setSimTime(1000);
        arm(player, true, 1000);
        world.step();
        expect(live(PULSE_SOUND)).toEqual(1);
        await world.removePlugin(SoundPlugin);
        expect(stopped.sort()).toEqual([PULSE_SOUND, 'nova:900', 'nova:901']);
    });

    it('never limits stops, however many arrive at once', async () => {
        // Silencing must always get through — a dropped stop would leave
        // a looping sound ringing forever.
        const { world, stopped } = await makeSoundWorld();
        for (let i = 0; i < 6; i++) {
            world.emit(PlayerSoundEvent,
                { id: 'nova:128', stop: true }, [PLAYER_UUID]);
        }
        world.step();
        expect(stopped.length).toEqual(6);
    });
});

/**
 * #355, "Sounds that loop when firing keep looping after firing is done":
 * the simulation emits `{ loop: true }` with every shot of a loop-flagged
 * weapon and NO stop, ever (reproduced in headless Chrome — not one stop
 * event reached the display). The loop is now derived from the mirrored
 * weapon state each frame.
 */
describe('display weapon-fire loops', () => {
    beforeEach(() => fakeContext.reset());

    /** One frame of firing as the bridge delivers it: state + event. */
    function fireFrame(env: Awaited<ReturnType<typeof makeSoundWorld>>,
        time: number, firing = true) {
        env.setSimTime(time);
        env.arm(env.player, firing, time);
        env.world.emit(SoundEvent, { id: PULSE_SOUND, loop: true });
        env.world.step();
    }

    it('stops the loop when the trigger is released, with no stop event',
        async () => {
            const env = await makeSoundWorld();
            fireFrame(env, 1000);
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.plays[0].arg)
                .toEqual(jasmine.objectContaining({ loop: true }));

            // Released: only the mirrored state changes. Nothing loops on;
            // the iteration in progress plays out, then nothing is left.
            env.setSimTime(1020);
            env.arm(env.player, false, 1000);
            env.world.step();
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            fakeContext.endIteration(PULSE_SOUND);
            expect(env.live(PULSE_SOUND)).toEqual(0);
        });

    it('keeps exactly one loop for a run of shots', async () => {
        const env = await makeSoundWorld();
        for (let t = 1000; t < 4000; t += 500) {
            fireFrame(env, t);
            env.setSimTime(t + 250);
            env.world.step();
        }
        expect(env.played).toEqual([PULSE_SOUND]);
        expect(env.live(PULSE_SOUND)).toEqual(1);
    });

    it('stops the loop once shots stop, even with the trigger held',
        async () => {
            const env = await makeSoundWorld();
            fireFrame(env, 1000);
            env.setSimTime(2000);
            env.world.step();
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            fakeContext.endIteration(PULSE_SOUND);
            expect(env.live(PULSE_SOUND)).toEqual(0);
        });

    it('plays one loop for many ships firing the same weapon', async () => {
        const env = await makeSoundWorld();
        env.setSimTime(1000);
        for (const uuid of ['a', 'b', 'c']) {
            const ship = new Entity(uuid);
            env.arm(ship, true, 1000);
            env.world.entities.set(uuid, ship);
        }
        env.world.step();
        env.world.step();
        expect(env.all(PULSE_SOUND)).toEqual(1);
    });

    it('loops a beam\'s sound for as long as the beam exists', async () => {
        const env = await makeSoundWorld({});
        const beam = new Entity('beam');
        beam.components.set(BeamDataComponent,
            { sound: 'nova:232', loopSound: true } as never);
        env.world.entities.set('beam', beam);
        env.world.step();
        expect(env.live('nova:232')).toEqual(1);
        env.world.entities.delete('beam');
        env.world.step();
        // A beam is a weapon: its last iteration plays out.
        expect(env.looping('nova:232')).toEqual(0);
        fakeContext.endIteration('nova:232');
        expect(env.live('nova:232')).toEqual(0);
    });

    it('plays a loop event the state does not cover as a one-shot',
        async () => {
            // A submunition fired by a projectile has no WeaponsState.
            const env = await makeSoundWorld();
            env.world.emit(SoundEvent, { id: 'nova:777', loop: true });
            env.world.step();
            expect(env.plays).toEqual([{ id: 'nova:777', arg: undefined }]);
            expect(env.instances.get('nova:777')![0].loop).toBeFalse();
        });

    it('starts no second copy of an uncovered loop sound while one plays',
        async () => {
            // "Looped rather than played repeatedly": the original drops a
            // loop-flagged launch while its sound is still playing
            // (bayloop, 2026-11-30), and starts it again once it ended.
            const env = await makeSoundWorld();
            useFixedTimestep(env.world, 20);
            env.world.emit(SoundEvent, { id: 'nova:777', loop: true });
            env.world.step();
            env.world.emit(SoundEvent, { id: 'nova:777', loop: true });
            env.world.step();
            expect(env.played).toEqual(['nova:777']);
            fakeContext.endIteration('nova:777');
            env.world.emit(SoundEvent, { id: 'nova:777', loop: true });
            env.world.step();
            expect(env.played).toEqual(['nova:777', 'nova:777']);
            expect(env.live('nova:777')).toEqual(1);
        });

    /**
     * Matthew, 2026-11-30: "The 'launch fighter from bay' weapon sound is
     * currently playing more times than it should when I launch four
     * hayais. It plays 6 times." ARPIA's Hayai Bay is loop-flagged (snd
     * 229, 0.58 s; Reload 1.5 s), and its held trigger + reload window
     * kept a weapon loop going past the launch: a press held 0.7 s or
     * 1.0 s played two iterations (headless repro: holds 150 / 700 / 400 /
     * 1000 ms, six heard). Each launch must be heard exactly once.
     */
    it('plays each launch of a loop-flagged fighter bay once, however long '
        + 'the trigger is held', async () => {
            const HAYAI_BAY = 'arpia:255';
            const LAUNCH_SOUND = 'nova:229';
            const env = await makeSoundWorld({
                [HAYAI_BAY]: {
                    type: 'BayWeaponData', reload: 1500, burstCount: 0,
                    burstReload: 0, fireSimultaneously: false,
                    loopSound: true, sound: LAUNCH_SOUND,
                },
            });
            // Four launches, 1.6 s apart, each press held for 1.2 s (two
            // samples' worth) — a frame every 20 ms, as the bridge mirrors
            // the trigger and the bay's lastFired. (A fixed display clock:
            // the same-frame start cap keys on it, and a wall clock puts
            // the whole test in a millisecond or two.)
            useFixedTimestep(env.world, 20);
            for (let launch = 0; launch < 4; launch++) {
                const at = 1000 + launch * 1600;
                env.setSimTime(at);
                env.arm(env.player, true, at, HAYAI_BAY);
                // What the sim emits for a launch (bay_plugin.ts).
                env.world.emit(SoundEvent, { id: LAUNCH_SOUND, loop: true });
                env.world.step();
                for (let t = at + 20; t <= at + 1200; t += 20) {
                    env.setSimTime(t);
                    env.world.step();
                    // Audio time passes: a loop would go round again here.
                    if ((t - at) % 580 === 0) {
                        fakeContext.endIteration(LAUNCH_SOUND);
                    }
                }
                env.setSimTime(at + 1220);
                env.arm(env.player, false, at, HAYAI_BAY);
                env.world.step();
                fakeContext.endIteration(LAUNCH_SOUND);
            }
            expect(env.plays).toEqual([1, 2, 3, 4].map(() =>
                ({ id: LAUNCH_SOUND, arg: undefined })));
            expect(env.looping(LAUNCH_SOUND)).toEqual(0);
            expect(env.live(LAUNCH_SOUND)).toEqual(0);
        });

    /**
     * The original, measured (bayloop, 2026-11-30): the Polaris Raven's
     * Manta Bay (snd 229, 0.578 s) with the loop flag and a 0.4 s reload,
     * its two bays alternating, launched six Mantas 0.2 s apart on one
     * held trigger and played the sound TWICE: at the first launch and at
     * the first launch after that play ended; nothing after the last. The
     * same bay without the flag played all six (overlapping).
     */
    it('drops a loop-flagged bay launch while its sound still plays',
        async () => {
            const MANTA_BAY = 'nova:154';
            const LAUNCH_SOUND = 'nova:229';
            const env = await makeSoundWorld({
                [MANTA_BAY]: {
                    type: 'BayWeaponData', reload: 400, burstCount: 0,
                    burstReload: 0, fireSimultaneously: false,
                    loopSound: true, sound: LAUNCH_SOUND,
                },
            });
            useFixedTimestep(env.world, 20);
            const heardAt: number[] = [];
            let ends = -1;
            let lastLaunch: number | undefined;
            for (let t = 1000; t <= 3000; t += 20) {
                env.setSimTime(t);
                const launch = t <= 2000 && (t - 1000) % 200 === 0;
                if (launch) {
                    lastLaunch = t;
                }
                // The trigger stays held past the empty bay.
                env.arm(env.player, t <= 2400, lastLaunch, MANTA_BAY);
                if (launch) {
                    env.world.emit(SoundEvent,
                        { id: LAUNCH_SOUND, loop: true });
                }
                const before = env.played.length;
                env.world.step();
                if (env.played.length > before) {
                    heardAt.push(t);
                    ends = t + 580;
                }
                // The sample ends 0.58 s after it started.
                if (t === ends) {
                    fakeContext.endIteration(LAUNCH_SOUND);
                }
            }
            // Launches at 1000, 1200, ... 2000: heard at 1000, then at
            // 1600 (the first launch after the play ended at 1580), then
            // nothing: the next free moment, 2180, is past the last launch.
            expect(heardAt).toEqual([1000, 1600]);
            expect(env.looping(LAUNCH_SOUND)).toEqual(0);
            expect(env.live(LAUNCH_SOUND)).toEqual(0);
            expect(env.plays.every(play => play.arg === undefined))
                .toBeTrue();
        });

    /**
     * Matthew (2026-12-02): "Does original nova have them continue to
     * play during the burst reload?" Measured (loopburst): a loop-flagged
     * gun (the Hail Chaingun overridden to five shots 0.2 s apart, then a
     * 3 s BurstReload; snd 205, 0.467 s) held through bursts played the
     * sound at the first shot and at the first shot after it ended (the
     * 4th), then NOTHING through the burst reload, and the next burst
     * started it from the top. No loop at all: every play is a whole
     * one-shot started by a shot.
     */
    it('plays a loop-flagged gun\'s bursts like the original: no loop, '
        + 'silent through the burst reload', async () => {
            const HAIL = 'nova:155';
            const HAIL_SOUND = 'nova:205';
            const env = await makeSoundWorld({
                [HAIL]: {
                    type: 'ProjectileWeaponData', guidance: 'frontQuadrant',
                    reload: 200, burstCount: 5, burstReload: 3000,
                    fireSimultaneously: false, loopSound: true,
                    sound: HAIL_SOUND,
                },
            });
            useFixedTimestep(env.world, 20);
            // Bursts at 1000 and 4800 (3 s after the 5th shot at 1800).
            const shots = new Set([0, 1, 2, 3, 4].flatMap(k =>
                [1000 + 200 * k, 4800 + 200 * k]));
            const heardAt: number[] = [];
            let ends = -1;
            let lastShot: number | undefined;
            for (let t = 1000; t <= 6400; t += 20) {
                env.setSimTime(t);
                if (shots.has(t)) {
                    lastShot = t;
                }
                // The trigger is held the whole time.
                env.arm(env.player, true, lastShot, HAIL);
                if (shots.has(t)) {
                    // What the sim emits for a shot (projectile_plugin.ts).
                    env.world.emit(SoundEvent, { id: HAIL_SOUND, loop: true });
                }
                const before = env.played.length;
                env.world.step();
                if (env.played.length > before) {
                    heardAt.push(t);
                    ends = t + 480;
                }
                if (t === ends) {
                    fakeContext.endIteration(HAIL_SOUND);
                }
                expect(env.looping(HAIL_SOUND)).withContext(`at ${t}`)
                    .toEqual(0);
            }
            expect(heardAt).toEqual([1000, 1600, 4800, 5400]);
            expect(env.plays.every(play => play.arg === undefined))
                .toBeTrue();
            expect(env.live(HAIL_SOUND)).toEqual(0);
        });

    /**
     * A one-shot plays only if its sound is already loaded, and a ship
     * that arrives after the system's prefetch (the pilot's own, with an
     * ARPIA Hayai Bay) carries weapons whose sounds nothing loaded: the
     * first launch was silent in the headless repro once the launch
     * became a one-shot. The display asks for every carried weapon's
     * sound before it fires.
     */
    it('loads a carried weapon\'s firing sound before its first shot',
        async () => {
            const env = await makeSoundWorld({
                'arpia:255': { type: 'BayWeaponData', sound: 'nova:229',
                    loopSound: true, reload: 1500 },
                'nova:999': { sound: null },
            });
            const ship = new Entity('arrival');
            ship.components.set(WeaponsStateComponent, new Map([
                ['arpia:255', { count: 1, firing: false }],
                ['nova:999', { count: 1, firing: false }],
                ['nova:404', { count: 1, firing: false }],
            ]));
            env.world.entities.set('arrival', ship);
            const before = new Set(env.sounds.keys());
            expect(before.has('nova:229')).toBeFalse();
            env.world.step();
            // Only the bay's sound was asked for: a weapon with no sound,
            // or with no data yet, asks for nothing. Nothing played.
            expect([...env.sounds.keys()].filter(id => !before.has(id)))
                .toEqual(['nova:229']);
            expect(env.plays).toEqual([]);
        });

    it('restarts a wanted loop that a stop for its sound cut off',
        async () => {
            const env = await makeSoundWorld();
            fireFrame(env, 1000);
            env.world.emit(SoundEvent, { id: PULSE_SOUND, stop: true });
            env.world.step();
            env.setSimTime(1010);
            env.world.step();
            expect(env.live(PULSE_SOUND)).toEqual(1);
        });

    /**
     * #355, "They also loop in different periods if I click off the tab
     * and back on": @pixi/sound pauses on blur and on focus re-plays each
     * looping instance with loopStart = where it paused, so it loops only
     * the tail of the sample. The display stops every loop on focus and
     * visibility change, and reconciliation restarts it from the top.
     */
    it('restarts each loop from the top after a visibility change',
        async () => {
            const env = await makeSoundWorld();
            fireFrame(env, 1000);
            const first = fakeContext.sources[0];
            restartLoops(env.world);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            fireFrame(env, 1020);
            expect(env.all(PULSE_SOUND)).toEqual(1);
            // A new play from the top (the pool may hand back the same
            // instance object; the source is what restarts).
            expect(first.playing).toBeFalse();
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.played).toEqual([PULSE_SOUND, PULSE_SOUND]);
        });

    it('restarts loops on a real focus / visibilitychange event',
        async () => {
            const globals = globalThis as { window?: unknown, document?: unknown };
            const hadWindow = 'window' in globals;
            const hadDocument = 'document' in globals;
            const fakeWindow = new EventTarget();
            const fakeDocument = new EventTarget();
            globals.window = fakeWindow;
            globals.document = fakeDocument;
            try {
                const env = await makeSoundWorld();
                fireFrame(env, 1000);
                fakeWindow.dispatchEvent(new Event('focus'));
                expect(env.live(PULSE_SOUND)).toEqual(0);
                fireFrame(env, 1020);
                fakeDocument.dispatchEvent(new Event('visibilitychange'));
                fireFrame(env, 1040);
                expect(env.played)
                    .toEqual([PULSE_SOUND, PULSE_SOUND, PULSE_SOUND]);
                expect(env.all(PULSE_SOUND)).toEqual(1);

                // And the listeners leave with the plugin.
                await env.world.removePlugin(SoundPlugin);
                fakeWindow.dispatchEvent(new Event('focus'));
            } finally {
                if (!hadWindow) {
                    delete globals.window;
                }
                if (!hadDocument) {
                    delete globals.document;
                }
            }
        });

    it('never lets a loop stopped while the context is paused resume',
        async () => {
            const env = await makeSoundWorld();
            fireFrame(env, 1000);
            // Window blurred: @pixi/sound has paused the context, so the
            // instance cannot be stopped yet.
            fakeContext.blur();
            env.setSimTime(1020);
            env.arm(env.player, false, 1000);
            env.world.step();
            expect(env.all(PULSE_SOUND)).toEqual(1);
            // Pinned paused, so the resume on focus cannot wake it...
            fakeContext.focus();
            expect(env.live(PULSE_SOUND)).toEqual(0);
            // ...and stopped for good once the context runs again.
            env.world.step();
            expect(env.all(PULSE_SOUND)).toEqual(0);
            expect(env.live(PULSE_SOUND)).toEqual(0);
        });

    /**
     * "A looping sound can keep looping forever" (reproduced in headless
     * Chrome: the source of the first loop of a session kept playing
     * seconds after LoopingSounds had stopped tracking it). A fresh
     * @pixi/sound instance re-plays itself on the first pause-state
     * "change" it sees, replacing its source without stopping it, and
     * the old stop() un-paused a PLAYING instance before stopping it.
     */
    it('never orphans the source of a loop it stops', async () => {
        const env = await makeSoundWorld();
        fireFrame(env, 1000);
        expect(env.live(PULSE_SOUND)).toEqual(1);
        env.setSimTime(1020);
        env.arm(env.player, false, 1000);
        env.world.step();
        // Let go: it finishes the iteration it is in, and nothing more.
        expect(fakeContext.orphans()).toEqual(0);
        fakeContext.endIteration(PULSE_SOUND);
        expect(env.live(PULSE_SOUND)).toEqual(0);
        expect(env.all(PULSE_SOUND)).toEqual(0);
        expect(fakeContext.orphans()).toEqual(0);
    });

    /**
     * The defocus half: a loop started while the window is blurred sits on
     * a suspended context, and @pixi/sound's own resume on focus re-plays
     * a fresh instance over its first source. The loop must wait for the
     * context instead, and start once.
     */
    it('starts no loop while the context is paused, and one after focus',
        async () => {
            const env = await makeSoundWorld();
            fakeContext.blur();
            fireFrame(env, 1000);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            fakeContext.focus();
            fireFrame(env, 1020);
            expect(env.live(PULSE_SOUND)).toEqual(1);
            env.setSimTime(1040);
            env.arm(env.player, false, 1020);
            env.world.step();
            fakeContext.endIteration(PULSE_SOUND);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('plays no one-shot while the context is paused', async () => {
        // It could not be heard, it would hold an instance for as long as
        // the window stays blurred, and it would burst out on focus.
        const env = await makeSoundWorld();
        fakeContext.blur();
        env.world.emit(SoundEvent, { id: 'nova:200' });
        env.world.step();
        expect(env.played).toEqual([]);
        fakeContext.focus();
        env.world.emit(SoundEvent, { id: 'nova:200' });
        env.world.step();
        expect(env.played).toEqual(['nova:200']);
    });
});

/**
 * The maintainer's ruling: "Weapons that fire with audio on a loop need to
 * play in full loops of their audio. We can't cut it early in the loop
 * even if they stop firing." A weapon loop that is let go finishes the
 * iteration it is in and then ends; a teardown or a focus change still
 * cuts it at once (the stuck-klaxon rules above), and no source is ever
 * orphaned on the way.
 */
describe('display weapon loops finishing their iteration', () => {
    beforeEach(() => fakeContext.reset());

    type Env = Awaited<ReturnType<typeof makeSoundWorld>>;
    function fire(env: Env, time: number) {
        env.setSimTime(time);
        env.arm(env.player, true, time);
        env.world.emit(SoundEvent, { id: PULSE_SOUND, loop: true });
        env.world.step();
    }
    function letGo(env: Env, time: number, lastFired: number) {
        env.setSimTime(time);
        env.arm(env.player, false, lastFired);
        env.world.step();
    }

    it('plays a stopped weapon loop to the end of its iteration, then ends',
        async () => {
            const env = await makeSoundWorld();
            fire(env, 1000);
            const source = fakeContext.sources[0];
            letGo(env, 1020, 1000);
            // Not cut: the same source plays on, but will not loop again.
            expect(source.playing).toBeTrue();
            expect(source.loop).toBeFalse();
            expect(env.stopped).toEqual([]);
            for (let t = 1040; t < 1200; t += 20) {
                env.setSimTime(t);
                env.world.step();
            }
            expect(source.playing).toBeTrue();
            expect(env.played).toEqual([PULSE_SOUND]);

            fakeContext.endIteration(PULSE_SOUND);
            expect(source.playing).toBeFalse();
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            env.world.step();
            expect(env.world.resources.get(LoopingSounds)!.finishing.size)
                .toEqual(0);
            expect(env.played).toEqual([PULSE_SOUND]);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('re-arms the same instance when the weapon refires in its last '
        + 'iteration', async () => {
        const env = await makeSoundWorld();
        fire(env, 1000);
        const source = fakeContext.sources[0];
        letGo(env, 1020, 1000);
        fire(env, 1040);
        // No second copy, no restart: the one source loops on.
        expect(env.played).toEqual([PULSE_SOUND]);
        expect(fakeContext.sources).toEqual([source]);
        expect(source.playing).toBeTrue();
        expect(source.loop).toBeTrue();
        expect(env.all(PULSE_SOUND)).toEqual(1);
        fakeContext.endIteration(PULSE_SOUND);
        expect(env.live(PULSE_SOUND)).toEqual(1);
        expect(fakeContext.orphans()).toEqual(0);

        // Let go again: it still ends cleanly.
        letGo(env, 1060, 1040);
        fakeContext.endIteration(PULSE_SOUND);
        expect(env.live(PULSE_SOUND)).toEqual(0);
        expect(env.all(PULSE_SOUND)).toEqual(0);
        expect(fakeContext.orphans()).toEqual(0);
    });

    it('stops a finishing loop at once when the session is torn down',
        async () => {
            const env = await makeSoundWorld();
            fire(env, 1000);
            letGo(env, 1020, 1000);
            expect(env.live(PULSE_SOUND)).toEqual(1);
            await env.world.removePlugin(SoundPlugin);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('stops a finishing loop at once on a focus or visibility change',
        async () => {
            const env = await makeSoundWorld();
            fire(env, 1000);
            letGo(env, 1020, 1000);
            expect(env.live(PULSE_SOUND)).toEqual(1);
            restartLoops(env.world);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            env.world.step();
            expect(env.played).toEqual([PULSE_SOUND]);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('never loops a finishing loop on after a blur, and cuts it on focus',
        async () => {
            const env = await makeSoundWorld();
            fire(env, 1000);
            letGo(env, 1020, 1000);
            fakeContext.blur();
            env.world.step();
            // @pixi/sound's own resume re-plays the remainder, unlooped...
            fakeContext.focus();
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            // ...and the focus listener (restartLoops) cuts it.
            restartLoops(env.world);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('stops a weapon loop let go while the window is blurred outright',
        async () => {
            // Nothing is heard, and release cannot touch a paused instance
            // safely: the existing pinned stop takes it.
            const env = await makeSoundWorld();
            fire(env, 1000);
            fakeContext.blur();
            letGo(env, 1020, 1000);
            fakeContext.focus();
            expect(env.live(PULSE_SOUND)).toEqual(0);
            env.world.step();
            expect(env.all(PULSE_SOUND)).toEqual(0);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('finishes the iteration of a ship that is removed, never looping on',
        async () => {
            const env = await makeSoundWorld();
            fire(env, 1000);
            env.world.entities.delete(PLAYER_UUID);
            env.setSimTime(1020);
            env.world.step();
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            fakeContext.endIteration(PULSE_SOUND);
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.all(PULSE_SOUND)).toEqual(0);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('starts afresh after a finished loop whose instance a one-shot took',
        async () => {
            // The ended instance went back to @pixi/sound's shared pool; a
            // one-shot of the same sound takes it. It is not ours any more:
            // never re-armed into a loop.
            const env = await makeSoundWorld();
            fire(env, 1000);
            letGo(env, 1020, 1000);
            fakeContext.endIteration(PULSE_SOUND);
            env.world.emit(SoundEvent, { id: PULSE_SOUND });
            fire(env, 2000);
            expect(env.played)
                .toEqual([PULSE_SOUND, PULSE_SOUND, PULSE_SOUND]);
            expect(env.all(PULSE_SOUND)).toEqual(2);
            expect(env.looping(PULSE_SOUND)).toEqual(1);
            expect(fakeContext.orphans()).toEqual(0);
        });

    it('still stops the death loop at once', async () => {
        const env = await makeSoundWorld();
        loopDemand(env.world).set('player-death', SOUND_EXPLOSION_LOOP);
        env.world.step();
        loopDemand(env.world).delete('player-death');
        env.world.step();
        expect(env.live(SOUND_EXPLOSION_LOOP)).toEqual(0);
        expect(fakeContext.orphans()).toEqual(0);
    });
});

/**
 * "Pressing escape right as your ship explodes results in the klaxon
 * playing forever on the main menu and when you re-enter the ship."
 * Exit to title tears the display world down (teardownLiveSystem removes
 * the Display plugin, and with it SoundPlugin) while the death loop plays.
 */
describe('display loops across a session teardown', () => {
    beforeEach(() => fakeContext.reset());

    it('silences the death loop when the session is torn down mid-death',
        async () => {
            const first = await makeSoundWorld();
            loopDemand(first.world).set('player-death', SOUND_EXPLOSION_LOOP);
            first.world.step();
            expect(first.live(SOUND_EXPLOSION_LOOP)).toEqual(1);

            await first.world.removePlugin(SoundPlugin);
            expect(first.live(SOUND_EXPLOSION_LOOP)).toEqual(0);
            expect(first.all(SOUND_EXPLOSION_LOOP)).toEqual(0);

            // Re-entering: the next session's world shares the asset
            // cache and audio context. Nothing is adopted or doubled — its
            // own death loop is the only one, and it stops cleanly too.
            const second = await makeSoundWorld(undefined, first.sounds);
            second.world.step();
            expect(second.live(SOUND_EXPLOSION_LOOP)).toEqual(0);
            loopDemand(second.world).set('player-death', SOUND_EXPLOSION_LOOP);
            second.world.step();
            expect(second.live(SOUND_EXPLOSION_LOOP)).toEqual(1);
            loopDemand(second.world).delete('player-death');
            second.world.step();
            expect(second.live(SOUND_EXPLOSION_LOOP)).toEqual(0);
        });

    it('silences a loop torn down while the window is blurred, on focus',
        async () => {
            // A system change while the tab is away (the worker heartbeat
            // keeps the session running): the stop cannot take yet, and
            // the world that would retry it is gone.
            const env = await makeSoundWorld();
            loopDemand(env.world).set('player-death', SOUND_EXPLOSION_LOOP);
            env.world.step();
            fakeContext.blur();
            await env.world.removePlugin(SoundPlugin);
            fakeContext.focus();
            expect(env.live(SOUND_EXPLOSION_LOOP)).toEqual(0);
        });
});

/**
 * Matthew, 2026-11-28: "we've hidden space from when you're landed on the
 * spaceport, but audio from weapons is still playing." The original
 * pauses space for a landing; ours keeps simulating (other pilots and NPCs
 * fight on), so the display has to stop LISTENING to it while docked —
 * keyed to the same docked holder that hides the flight view.
 */
describe('display sound while landed', () => {
    beforeEach(() => fakeContext.reset());

    type SoundWorld = Awaited<ReturnType<typeof makeSoundWorld>>;
    const AMBIENT = 'nova:9001';
    const BLASTER = 'nova:200';

    /**
     * Docks the player as the spaceport does: the ship leaves the display
     * world and the docked holder names it.
     */
    function land(env: SoundWorld) {
        env.world.entities.delete(PLAYER_UUID);
        env.world.resources.set(DockedShipResource,
            { current: new DockedShip(env.player) });
    }

    /** Depart: the holder clears (CloseSpaceportSystem); the ship relaunches. */
    function takeOff(env: SoundWorld) {
        env.world.resources.get(DockedShipResource)!.current = undefined;
        env.world.entities.set(PLAYER_UUID, env.player);
    }

    /** One frame of another ship firing (or not) the looping pulse laser. */
    function otherFires(env: SoundWorld, time: number, firing = true) {
        env.setSimTime(time);
        env.arm(env.world.entities.get(OTHER_UUID)!, firing,
            firing ? time : 1000);
        if (firing) {
            env.world.emit(SoundEvent, { id: PULSE_SOUND, loop: true });
        }
        env.world.step();
    }

    it('plays no space one-shot while landed', async () => {
        const env = await makeSoundWorld();
        land(env);
        env.world.emit(SoundEvent, { id: BLASTER });
        env.world.step();
        expect(env.played).toEqual([]);
    });

    it('replays nothing at takeoff, then hears space again', async () => {
        const env = await makeSoundWorld();
        land(env);
        for (let i = 0; i < 10; i++) {
            env.world.emit(SoundEvent, { id: BLASTER });
            env.world.step();
        }
        takeOff(env);
        env.world.step();
        // What happened while the player was down is gone, not queued.
        expect(env.played).toEqual([]);
        env.world.emit(SoundEvent, { id: BLASTER });
        env.world.step();
        expect(env.played).toEqual([BLASTER]);
    });

    it('still lets a stop through while landed', async () => {
        const env = await makeSoundWorld();
        land(env);
        env.world.emit(SoundEvent, { id: BLASTER, stop: true });
        env.world.step();
        expect(env.stopped).toEqual([BLASTER]);
    });

    it('lets a one-shot already playing at the landing finish', async () => {
        const env = await makeSoundWorld();
        env.world.emit(SoundEvent, { id: BLASTER });
        env.world.step();
        land(env);
        for (let i = 0; i < 5; i++) {
            env.world.step();
        }
        expect(env.live(BLASTER)).toEqual(1);
        expect(env.stopped).toEqual([]);
    });

    it('lets a weapon loop finish its iteration on landing, then never '
        + 'restarts it while landed', async () => {
        // Matthew, 2026-11-28: the original plays out what is sounding at
        // the landing and starts nothing new.
        const env = await makeSoundWorld();
        otherFires(env, 1000);
        const source = fakeContext.sources[0];
        land(env);
        // The other ship fires on through the whole visit.
        otherFires(env, 1020);
        // Not cut: the same source plays on, but will not loop again.
        expect(source.playing).toBeTrue();
        expect(source.loop).toBeFalse();
        expect(env.stopped).toEqual([]);
        fakeContext.endIteration(PULSE_SOUND);
        expect(env.live(PULSE_SOUND)).toEqual(0);
        for (let t = 1040; t < 1400; t += 20) {
            otherFires(env, t);
        }
        expect(env.live(PULSE_SOUND)).toEqual(0);
        expect(env.played).toEqual([PULSE_SOUND]);
        const playback = env.world.resources.get(LoopingSounds)!;
        expect(playback.playing.size).toEqual(0);
        expect(playback.finishing.size).toEqual(0);
        expect(fakeContext.orphans()).toEqual(0);
    });

    it('plays out the tail of a weapon loop let go just before landing',
        async () => {
            const env = await makeSoundWorld();
            otherFires(env, 1000);
            otherFires(env, 1020, false);
            // Released: playing out its last iteration.
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            land(env);
            env.world.step();
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.stopped).toEqual([]);
            fakeContext.endIteration(PULSE_SOUND);
            env.world.step();
            expect(env.live(PULSE_SOUND)).toEqual(0);
        });

    it('restarts a loop still firing at takeoff', async () => {
        const env = await makeSoundWorld();
        otherFires(env, 1000);
        land(env);
        otherFires(env, 1020);
        fakeContext.endIteration(PULSE_SOUND);
        for (let t = 1040; t < 1400; t += 20) {
            otherFires(env, t);
        }
        expect(env.live(PULSE_SOUND)).toEqual(0);
        takeOff(env);
        otherFires(env, 1400);
        expect(env.live(PULSE_SOUND)).toEqual(1);
        expect(env.looping(PULSE_SOUND)).toEqual(1);
        expect(env.played).toEqual([PULSE_SOUND, PULSE_SOUND]);
    });

    it('re-arms a loop still finishing at takeoff, never a second copy',
        async () => {
            const env = await makeSoundWorld();
            otherFires(env, 1000);
            land(env);
            otherFires(env, 1020);
            expect(env.looping(PULSE_SOUND)).toEqual(0);
            takeOff(env);
            otherFires(env, 1040);
            expect(env.live(PULSE_SOUND)).toEqual(1);
            expect(env.looping(PULSE_SOUND)).toEqual(1);
            expect(env.played).toEqual([PULSE_SOUND]);
        });

    it('does not restart a loop whose firing ended while landed',
        async () => {
            const env = await makeSoundWorld();
            otherFires(env, 1000);
            land(env);
            otherFires(env, 1020);
            otherFires(env, 1040, false);
            // The iteration in progress at the landing plays out.
            fakeContext.endIteration(PULSE_SOUND);
            for (let t = 1060; t < 3000; t += 20) {
                env.setSimTime(t);
                env.world.step();
            }
            takeOff(env);
            env.setSimTime(3000);
            env.world.step();
            expect(env.live(PULSE_SOUND)).toEqual(0);
            expect(env.played).toEqual([PULSE_SOUND]);
        });

    it('plays no loop-flagged event as a one-shot while landed',
        async () => {
            // A submunition's loop sound has no WeaponsState behind it and
            // is otherwise heard as a one-shot per shot.
            const env = await makeSoundWorld();
            land(env);
            env.world.emit(SoundEvent, { id: 'nova:333', loop: true });
            env.world.step();
            expect(env.played).toEqual([]);
        });

    it("plays no warp sound for another ship's jump-in", async () => {
        const env = await makeSoundWorld();
        land(env);
        env.world.emit(PlayerSoundEvent, { id: 'nova:128' }, [OTHER_UUID]);
        env.world.emit(PlayerSoundEvent, { id: 'nova:130' }, [OTHER_UUID]);
        env.world.step();
        expect(env.played).toEqual([]);
    });

    it('still plays the spaceport sounds: the UI channel and its ambient',
        async () => {
            const env = await makeSoundWorld();
            land(env);
            // The landing frame itself: the ambient loop starts and a
            // landed set string's Pxxx plays alongside it.
            env.world.emit(UiSoundEvent, { id: AMBIENT, loop: true });
            env.world.emit(UiSoundEvent, { id: 'nova:150' });
            env.world.step();
            expect([...env.played].sort()).toEqual(['nova:150', AMBIENT]);
            expect(env.looping(AMBIENT)).toEqual(1);
            for (let i = 0; i < 5; i++) {
                otherFires(env, 1000 + 20 * i);
            }
            // Space stays silent and the ambient is never cut.
            expect(env.looping(AMBIENT)).toEqual(1);
            expect(env.played.filter(id => id === AMBIENT).length)
                .toEqual(1);
            expect(env.live(PULSE_SOUND)).toEqual(0);
        });

    it('starts the ambient on the landing frame while a weapon loop '
        + 'plays out', async () => {
        const env = await makeSoundWorld();
        otherFires(env, 1000);
        land(env);
        env.world.emit(UiSoundEvent, { id: AMBIENT, loop: true });
        otherFires(env, 1020);
        expect(env.looping(AMBIENT)).toEqual(1);
        // The weapon finishes its iteration and loops no more.
        expect(env.live(PULSE_SOUND)).toEqual(1);
        expect(env.looping(PULSE_SOUND)).toEqual(0);
    });
});
