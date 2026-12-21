import type { IMediaInstance, Sound } from '@pixi/sound';
import { RunQuery } from 'nova_ecs/arg_types';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { Query } from 'nova_ecs/query';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { SingletonComponent, World } from 'nova_ecs/world';
import {
    DisplayAssetDataResource, PlayerSoundEvent, SimulationGameDataResource,
    SoundEvent, SoundEventData,
} from '../nova_plugin/core/index.js';
import { BeamDataComponent } from '../nova_plugin/combat/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { WeaponsStateComponent } from '../nova_plugin/ship/index.js';
import { WARP_UP_SOUND, WARP_UP_X2_SOUND } from '../nova_plugin/travel/index.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { PREWARM_UI_SOUNDS, prewarmSounds, UiSoundEvent } from './ui_sound.js';
import { SoundStartLimiter } from './sound_limiter.js';
import { TimeResource, TimeScaleResource } from 'nova_ecs/plugins/time_plugin';
import {
    defaultSimulationTime, SimulationTimeResource,
} from './simulation_time.js';
import {
    LoopDemandResource, loopDemand, LoopPlayback, LoopVoice, wantedWeaponLoops,
} from './looping_sounds.js';
import { DockedShipHolder, DockedShipResource } from './docked_ship.js';

/**
 * The loops this display world is playing, one per sound id, reconciled
 * every frame against the loops that should be playing (see
 * looping_sounds.ts). Exported for tests and the headless harness.
 */
export const LoopingSounds = new Resource<LoopPlayback>('LoopingSounds');
const VolumeResource = new Resource<{volume: number}>('VolumeResource');
/**
 * Caps how many instances of one sound start per frame, shared by all
 * three channels below so a sound played on two of them in the same
 * frame still counts once against the cap. See sound_limiter.ts.
 */
const SoundLimiterResource =
    new Resource<SoundStartLimiter>('SoundLimiterResource');
/**
 * Sound ids that arrived this frame as a bridged `{ loop: true }` event.
 * Weapon loops are derived from state, so the event itself starts
 * nothing — but a loop-flagged sound the state does not cover (a fighter
 * bay's launch, which never loops; a submunition's: it is fired by a
 * projectile, which has no WeaponsState) is still heard, as a one-shot
 * that starts only while no copy of that sound is playing, never as a
 * loop nothing could stop. Settled by LoopReconcileSystem.
 */
const LoopEventsResource = new Resource<Set<string>>('LoopEvents');
/** Detaches the page visibility/focus listeners at teardown. */
const DetachListenersResource = new Resource<() => void>('SoundListeners');

/**
 * Whether the sounds of SPACE are heard: not while the player is landed at
 * a spaceport. The original pauses space for a landing, so nothing out
 * there makes a sound; ours keeps simulating (multiplayer: other pilots
 * and NPCs fight on in the system the player is docked in), and its
 * display world keeps receiving their weapon fire, hits and explosions.
 * The flight view is hidden for the visit (spaceport_plugin.ts
 * setSpaceVisible); this is the same rule for the audio, keyed to the
 * same docked holder, so the two cannot disagree.
 *
 * What counts as space: the bridged SoundEvent channel (weapon fire,
 * impacts, explosions, bay launches — everyone-hears) and the weapon
 * loops derived from state. The PlayerSoundEvent channel is the local
 * ship's own (warp, cloak, boarding), and a docked ship is out of the
 * world, so it has nothing to play. The UiSoundEvent channel is NOT space:
 * it carries the spaceport's own sounds (the stellar's ambient loop, a
 * landed set string's `Pxxx`) and the interface beeps, and stays live.
 *
 * Landing starts nothing new and cuts nothing: a sound already playing
 * when the player lands plays out (the original does the same), and a
 * weapon loop finishes its iteration (LoopReconcileSystem). Nothing
 * silenced is queued: a sound space made while the player was landed is
 * simply not heard, so a takeoff replays no burst. Exported for tests.
 */
export function spaceAudible(docked: DockedShipHolder | undefined): boolean {
    return docked?.current === undefined;
}

/** Owner key a `UiSoundEvent { loop: true }` holds its loop under. */
function uiLoopOwner(id: string) {
    return `ui:${id}`;
}

/**
 * Whether @pixi/sound's context is auto-paused (window blurred). Nothing
 * may START while it is: see startPixiLoop and playOneShot.
 */
function audioPaused(sound: Sound): boolean {
    return Boolean(sound.context?.paused);
}

/**
 * Starts `sound` as a loop and wraps the instance as a LoopVoice.
 *
 * ORPHANED SOURCES. A @pixi/sound WebAudioInstance re-plays itself
 * whenever its pause state "changes" (refreshPaused), and play() replaces
 * the instance's source node WITHOUT stopping the old one. A FRESH
 * instance (none free in Sound's shared pool — a busy mix, or the queue of
 * sounds a blurred, suspended context has piled up) starts with its last
 * pause state undefined, so the first refreshPaused that reports "not
 * paused" re-plays it: the original looping source keeps playing with
 * nothing left holding it, and no stop() can ever reach it again. That is
 * the loop that "keeps looping forever" (the death klaxon over the title
 * screen, a weapon after a defocus). Two things trigger that first
 * refreshPaused, and both are avoided here:
 *  - setting `paused` on an instance that is playing — so `stop` below
 *    only touches `paused` on an instance with no source left;
 *  - the context's own resume on window focus, for an instance started
 *    while it was paused — so no loop is started while it is (the
 *    reconciliation simply starts it on the first frame after focus).
 *
 * RELEASE (a weapon loop finishing its iteration, see LoopPlayback) and
 * REARM touch only `instance.loop`, whose setter is refresh(): it copies
 * the flag onto the live source's `loop` and never calls play() or
 * refreshPaused(), so no source is replaced. With `loop` off the
 * AudioBufferSourceNode plays to the end of its buffer — the end of the
 * iteration it is in — and ends by itself: its onended makes the instance
 * emit `end`, and Sound returns it to the pool. A released source can
 * only ever END; it cannot loop on with nothing holding it. Neither is
 * done while the context is paused: release then falls back to `stop`
 * (above), and rearm declines (nothing starts while paused).
 */
function startPixiLoop(sound: Sound, volume: number): LoopVoice | undefined {
    if (!sound.isLoaded || audioPaused(sound)) {
        // play() on an unloaded Sound returns a promise and starts a loop
        // later that nothing tracks. getCached only hands out loaded
        // sounds, so that half is a guard, not a path. Paused: not yet
        // (above); undefined means "try again next frame".
        return undefined;
    }
    sound.volume = volume;
    // The loop has to be asked for PER PLAY: @pixi/sound's play(callback)
    // overload merges `{ complete }` over `{ loop: false }` (Sound.play;
    // the Sound's own `loop` is consulted only for the sprite overload).
    // The option is per instance, so the shared cached Sound is untouched.
    const instance = sound.play({ loop: true }) as IMediaInstance;
    // Gone once it stops or ends. Sound.play's own `end`/`stop` handlers
    // (registered first) send it back to @pixi/sound's shared pool, from
    // which a one-shot of the same sound may take it again: from then on
    // it is in `sound.instances` but no longer ours. (eventemitter3 runs
    // the listeners of one emit from a snapshot, so the pool's
    // removeAllListeners does not skip these.)
    let gone = false;
    const done = () => { gone = true; };
    instance.once('end', done);
    instance.once('stop', done);
    const present = () => !gone && sound.instances.includes(instance);
    return {
        alive: present,
        release: () => {
            if (!present() || audioPaused(sound)) {
                return false;
            }
            instance.loop = false;
            return true;
        },
        rearm: () => {
            if (!present() || audioPaused(sound)) {
                return false;
            }
            instance.loop = true;
            return true;
        },
        // A playing instance has a source, and stop() ends it outright.
        // One still there after that has none: the context's auto-pause
        // (window blur) dropped it, and stop() on it is a no-op — it would
        // resume, still looping, on focus. Un-pausing it gives it a source
        // again if the context runs (stopped in the same task, so nothing
        // is heard); if it is STILL there, pin it paused at the instance
        // level, where a global resume cannot wake it, and report failure
        // so LoopPlayback retries. Never un-pause first: on a playing
        // fresh instance that re-plays it and orphans its source (above).
        stop: () => {
            if (!present()) {
                return true;
            }
            instance.stop();
            if (!present()) {
                return true;
            }
            instance.paused = false;
            instance.stop();
            if (present()) {
                instance.paused = true;
                return false;
            }
            return true;
        },
    };
}

/**
 * How a sound fitted to a span of simulation time (SoundEventData.fitMs)
 * plays: at `speed`, `rateLengthS` (by default its own length) over fitMs,
 * starting `start` seconds into it, so that it ENDS fitMs of simulation
 * time after it starts, whatever the room speed.
 *
 * AT 1X the whole sound plays from its beginning and ends fitMs later:
 * the original's warp-up, which it resamples to fill the jump sequence
 * up to the departure (reference "The hyperspace jump sound (jumpsnd)":
 * snd 128, 6.08 s, played 1.30x for a normal hull and 2.08x for a
 * fast-jumping one, ending each time on the warp-out).
 *
 * ABOVE 1X (the room speed; the original's 2x game speed, Caps Lock) the
 * same span of simulation time passes in 1/roomSpeed of the real time.
 * The original plays a DIFFERENT take at 2x, snd 129 "Warp up.x2"
 * (4.21 s), at the 1x warp-up's rate, the hull's (1.302x normal, 2.08x
 * fast), whole, from the press to the flash (reference "The jump sound at
 * 2x (jumpsnd2x)"); that is DOUBLE_SPEED_TAKES' business, which passes
 * the 1x sound's length as `rateLengthS` so the take keeps that rate.
 * Every other sound keeps its pitch at 2x on the original too (the Light
 * Blaster's snd 208 played 1.00x). The original's 2x sequence is 3.25 s
 * of real time on a normal hull (129 at 1.302x); NovaJS's is half its 1x
 * one, 2.33 s, so the take cannot play whole at that rate: its END stays
 * on the departure, where the warp-out takes over, and its BEGINNING is
 * skipped: half of 128's length plays (3.04 s of sound), so the first
 * 1.17 s of 129, the quiet start of its ramp, on every hull. With no
 * take (a sound that has none, or one not loaded), the sound itself plays
 * the same way, its first half skipped at 2x. Exported for tests.
 */
export function fittedPlayback(durationS: number, fitMs: number,
    roomSpeed: number, rateLengthS = durationS):
    { speed: number, start: number } {
    if (!(durationS > 0) || !(fitMs > 0)) {
        return { speed: 1, start: 0 };
    }
    const scale = roomSpeed > 1 ? roomSpeed : 1;
    const speed = (rateLengthS > 0 ? rateLengthS : durationS) * 1000 / fitMs;
    return {
        speed,
        start: Math.max(0, durationS - speed * fitMs / 1000 / scale),
    };
}

/**
 * A fitted sound's double-speed take: what the original plays in its place
 * at its 2x game speed. MEASURED (reference "The jump sound at 2x
 * (jumpsnd2x)", 2026-12-21): the warp-up is snd 129 "Warp up.x2" at 2x,
 * never 128, on a normal and a fast-jumping hull; 128 at 1x, never 129.
 */
const DOUBLE_SPEED_TAKES: ReadonlyMap<string, string> = new Map([
    [WARP_UP_SOUND, WARP_UP_X2_SOUND],
]);

/** The take of `id` to play at `roomSpeed` (DOUBLE_SPEED_TAKES), if it
 * has one and it is loaded; otherwise `id` itself. */
function fittedTake(id: string, roomSpeed: number,
    displayAssets: DisplayAssetDataInterface): string {
    const take = roomSpeed > 1 ? DOUBLE_SPEED_TAKES.get(id) : undefined;
    return take !== undefined
        && displayAssets.data.Sound.getCached(take)?.isLoaded ? take : id;
}

/**
 * Plays `id` once, fitted to `fit.fitMs` of simulation time when given
 * (fittedPlayback; above 1x its double-speed take, fittedTake). Not while
 * the context is auto-paused (window blurred):
 * nothing would be heard, every such play would hold an instance on the
 * suspended context — draining the pool that keeps loops off fresh
 * instances (startPixiLoop) — and the whole backlog would burst out at
 * once on focus.
 */
function playOneShot(id: string, displayAssets: DisplayAssetDataInterface,
    volume: number, limiter: SoundStartLimiter, frame: number,
    fit?: { fitMs: number, roomSpeed: number }) {
    const playId = fit ? fittedTake(id, fit.roomSpeed, displayAssets) : id;
    const maybeSound = displayAssets.data.Sound.getCached(playId);
    if (maybeSound && !audioPaused(maybeSound)
        && limiter.allow(playId, frame)) {
        maybeSound.volume = volume;
        if (fit) {
            // The take keeps the rate the 1x sound would have had.
            const oneX = displayAssets.data.Sound.getCached(id);
            maybeSound.play(fittedPlayback(maybeSound.duration, fit.fitMs,
                fit.roomSpeed, oneX?.duration ?? maybeSound.duration));
        } else {
            maybeSound.play();
        }
    }
}

/**
 * Whether any copy of `sound` is playing now (a one-shot, or a loop's
 * voice). A loop-flagged sound that no loop covers — a fighter bay's
 * launch — starts only while this is false: the original plays a
 * loop-flagged bay's launch sound unless it is still playing ("looped
 * rather than played repeatedly"), so launches faster than the sample
 * do not stack copies (bayloop, 2026-11-30: a Manta Bay with the flag and
 * a 0.4 s reload played it twice for six launches 0.2 s apart; without
 * the flag every launch played). One check per sound ID, whatever ship
 * launched — the same per-id key as the weapon loops (looping_sounds.ts);
 * GUESS: only one ship was measured.
 */
function soundPlaying(id: string, displayAssets: DisplayAssetDataInterface) {
    return (displayAssets.data.Sound.getCached(id)?.instances.length ?? 0) > 0;
}

/**
 * Cut a sound off (e.g. the warp-up must not ring out over the system the
 * ship just jumped into), and its double-speed take with it. Never
 * limited: silencing must always be allowed to happen. @pixi/sound stops
 * every instance of the sound, so a loop of the same id stops too —
 * LoopPlayback notices and restarts it next frame if it is still wanted.
 */
function stopSound(id: string, displayAssets: DisplayAssetDataInterface) {
    displayAssets.data.Sound.getCached(id)?.stop();
    // Its double-speed take, if that is what is playing (fittedTake).
    const take = DOUBLE_SPEED_TAKES.get(id);
    const takeSound = take === undefined ? undefined
        : displayAssets.data.Sound.getCached(take);
    if (takeSound && takeSound.instances.length > 0) {
        takeSound.stop();
    }
}

/** The bridged channels: one-shots play, stops stop, loops are noted. */
function handleBridgedSound({ id, loop, stop, fitMs }: SoundEventData,
    displayAssets: DisplayAssetDataInterface, volume: number,
    limiter: SoundStartLimiter, frame: number, loopEvents: Set<string>,
    roomSpeed = 1) {
    if (stop) {
        stopSound(id, displayAssets);
    } else if (loop) {
        loopEvents.add(id);
    } else {
        playOneShot(id, displayAssets, volume, limiter, frame,
            fitMs === undefined ? undefined : { fitMs, roomSpeed });
    }
}

/**
 * The everyone-hears space channel. While landed (spaceAudible) a play is
 * dropped — never deferred, so nothing bursts out at takeoff — and a stop
 * still goes through: silencing is always allowed.
 */
const SoundSystem = new System({
    name: 'SoundSystem',
    events: [SoundEvent],
    args: [SoundEvent, DisplayAssetDataResource, VolumeResource,
           SoundLimiterResource, TimeResource, LoopEventsResource,
           Optional(DockedShipResource), SingletonComponent] as const,
    step(sound, displayAssets, {volume}, limiter, time, loopEvents, docked) {
        if (!sound.stop && !spaceAudible(docked)) {
            return;
        }
        handleBridgedSound(sound, displayAssets, volume, limiter, time.time,
            loopEvents);
    }
});

/**
 * Plays sounds meant only for the local player's own ship (the hyperspace
 * warp-up, the cloak's, boarding). PlayerSoundEvent is emitted targeted
 * at the originating ship, so this system runs only when that ship
 * carries the local PlayerShipSelector marker — other ships' jumps are
 * silent here, the same filter the jump flash overlay uses. A fitted
 * sound (the warp-up) reads the room speed off the display clock's scale
 * (frame_pump.ts applyDisplaySpeed). Exported for tests.
 */
export const PlayerSoundSystem = new System({
    name: 'PlayerSoundSystem',
    events: [PlayerSoundEvent],
    args: [PlayerSoundEvent, DisplayAssetDataResource, VolumeResource,
        SoundLimiterResource, TimeResource, LoopEventsResource,
        Optional(TimeScaleResource), PlayerShipSelector] as const,
    step(sound, displayAssets, {volume}, limiter, time, loopEvents,
        timeScale) {
        handleBridgedSound(sound, displayAssets, volume, limiter, time.time,
            loopEvents, timeScale?.scale ?? 1);
    }
});

/**
 * Plays (or stops) a sound of the local player's own ship AT ONCE, from
 * display code that is not a system: the hyperspace departure, which the
 * display hears as a FinishJumpEvent subscription in the frame that
 * removes the ship (display/jump_fade_plugin.ts). A PlayerSoundEvent
 * emitted on that tick would be lost: an event-listening system resolves
 * its target at the display world's next flush, by when the ship is gone
 * (communication/apply_simulation_frame.ts). Not while landed is moot (a
 * landed ship does not jump). Does nothing in a world without the sound
 * plugin.
 */
export function playLocalShipSound(world: World, sound: SoundEventData) {
    const displayAssets = world.resources.get(DisplayAssetDataResource);
    const volume = world.resources.get(VolumeResource);
    const limiter = world.resources.get(SoundLimiterResource);
    const loopEvents = world.resources.get(LoopEventsResource);
    if (!displayAssets || !volume || !limiter || !loopEvents) {
        return;
    }
    const frame = world.resources.get(TimeResource)?.time ?? 0;
    handleBridgedSound(sound, displayAssets, volume.volume, limiter, frame,
        loopEvents, world.resources.get(TimeScaleResource)?.scale ?? 1);
}

/**
 * Plays the local UI/space sounds (interface beeps, first-hostile,
 * boarding). UiSoundEvent is a display-only channel — never bridged to
 * peers — so this is the single place those client-local cues are turned
 * into audio. A `{ loop: true }` holds a loop demand for its id until the
 * matching `{ stop: true }` (the spaceport ambient); both are display-
 * local, so neither can be lost on the way. Exported for tests.
 */
export const UiSoundSystem = new System({
    name: 'UiSoundSystem',
    events: [UiSoundEvent],
    args: [UiSoundEvent, DisplayAssetDataResource, VolumeResource,
           SoundLimiterResource, TimeResource, LoopDemandResource,
           SingletonComponent] as const,
    step({ id, loop, stop }, displayAssets, {volume}, limiter, time, demand) {
        if (stop) {
            demand.delete(uiLoopOwner(id));
            stopSound(id, displayAssets);
        } else if (loop) {
            demand.set(uiLoopOwner(id), id);
        } else {
            playOneShot(id, displayAssets, volume, limiter, time.time);
        }
    }
});

/** Weapon ids whose firing sound this display world has asked to load. */
const WarmedWeaponSounds = new Resource<Set<string>>('WarmedWeaponSounds');

/**
 * Starts loading the firing sound of every weapon a ship in this display
 * world carries, before it fires. A one-shot plays only if its sound is
 * already loaded (playOneShot: getCached), and the system's resource list
 * prefetches the sounds of the weapons its genesis stages, not those of a
 * ship that arrives later — the player's own, an escort's, a pilot's
 * ARPIA bay — so the FIRST shot of such a weapon used to be silent (the
 * miss only starts the load). It mattered most for the Hayai Bay, whose
 * launch was heard late through the loop path until a launch became a
 * one-shot (2026-11-30): its first launch would have gone unheard.
 * Display-only: loading touches nothing the simulation reads.
 */
const WeaponSoundWarmSystem = new System({
    name: 'WeaponSoundWarmSystem',
    args: [WeaponsStateComponent, Optional(SimulationGameDataResource),
        DisplayAssetDataResource, WarmedWeaponSounds] as const,
    step(weapons, gameData, displayAssets, warmed) {
        for (const id of weapons.keys()) {
            if (warmed.has(id)) {
                continue;
            }
            // Not loaded yet: no answer this frame, asked again next.
            const weapon = gameData?.data.Weapon?.getCached(id);
            if (!weapon) {
                continue;
            }
            warmed.add(id);
            if (weapon.sound) {
                displayAssets.data.Sound.get(weapon.sound).catch(() => { });
            }
        }
    },
});

const ShipWeaponsQuery = new Query([WeaponsStateComponent] as const,
    'LoopShipWeapons');
const BeamsQuery = new Query([BeamDataComponent] as const, 'LoopBeams');

/**
 * Every frame: derive the loops that should be playing and make the
 * playing set match (looping_sounds.ts). Then settle this frame's bridged
 * `{ loop: true }` events: one that the state already covers is the loop
 * just reconciled; any other plays once.
 *
 * While landed (spaceAudible) space wants no loop at all, and only the
 * display-local demands (the spaceport ambient) play. A weapon loop
 * playing at the landing is let go exactly like a released trigger: it
 * finishes the iteration it is in and ends (LoopPlayback's `finish`
 * memory from its last wanted frame), and a released loop's tail plays
 * out — the original plays out what is sounding and starts nothing new
 * (Matthew, 2026-11-28). Nothing restarts while landed. At takeoff the
 * weapon loops come back from state like any other frame: one still
 * firing restarts, one that stopped while the player was down stays
 * silent.
 */
export const LoopReconcileSystem = new System({
    name: 'LoopReconcileSystem',
    args: [LoopingSounds, LoopDemandResource, LoopEventsResource, RunQuery,
        SimulationTimeResource, Optional(SimulationGameDataResource),
        DisplayAssetDataResource, VolumeResource, SoundLimiterResource,
        TimeResource, Optional(DockedShipResource),
        SingletonComponent] as const,
    step(playback, demand, loopEvents, runQuery, simTime, gameData,
        displayAssets, {volume}, limiter, time, docked) {
        const audible = spaceAudible(docked);
        if (!audible) {
            loopEvents.clear();
        }
        const wanted = audible ? wantedWeaponLoops(
            runQuery(ShipWeaponsQuery).map(([weapons]) => weapons),
            runQuery(BeamsQuery).map(([beam]) => beam),
            simTime.time,
            id => gameData?.data.Weapon.getCached(id)) : new Set<string>();
        // Weapon loops finish their iteration when let go; a display-local
        // demand (the death klaxon, the spaceport ambient) stops at once,
        // and wins if it shares a sound id with a weapon.
        const finish = new Set(wanted);
        for (const id of demand.values()) {
            wanted.add(id);
            finish.delete(id);
        }
        for (const id of wanted) {
            // Not loaded yet: start loading, so the loop starts a few
            // frames late instead of being silent for the whole run.
            if (!displayAssets.data.Sound.getCached(id)) {
                displayAssets.data.Sound.get(id).catch(() => { });
            }
        }
        playback.reconcile(wanted, finish);

        for (const id of loopEvents) {
            if (!wanted.has(id) && !soundPlaying(id, displayAssets)) {
                playOneShot(id, displayAssets, volume, limiter, time.time);
            }
        }
        loopEvents.clear();
    },
});

/**
 * Stop every loop (the next frame's reconciliation restarts whatever is
 * still wanted). Called when the page's visibility or focus changes:
 * @pixi/sound pauses its context on blur and, on focus, re-plays each
 * paused instance with `loopStart` set to where it was paused and no
 * `loopEnd` — so from then on the instance loops only the TAIL of its
 * sample, a shorter period for every sound (measured in headless Chrome
 * for #355: snd 225, 2.43 s, came back looping 2.19 s..end). Stopping and
 * restarting from the top puts every loop back on its real period.
 * Exported for tests.
 */
export function restartLoops(world: World) {
    world.resources.get(LoopingSounds)?.stopAll();
}

export const SoundPlugin: Plugin = {
    name: 'SoundPlugin',
    build(world) {
        const displayAssets = world.resources.get(DisplayAssetDataResource);
        world.resources.set(VolumeResource, {volume: 0.045});
        world.resources.set(LoopingSounds, new LoopPlayback(id => {
            const sound = displayAssets?.data.Sound.getCached(id);
            return sound ? startPixiLoop(sound,
                world.resources.get(VolumeResource)?.volume ?? 0) : undefined;
        }));
        world.resources.set(SoundLimiterResource, new SoundStartLimiter());
        world.resources.set(LoopEventsResource, new Set());
        world.resources.set(WarmedWeaponSounds, new Set());
        loopDemand(world);
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(SoundSystem);
        world.addSystem(PlayerSoundSystem);
        world.addSystem(UiSoundSystem);
        world.addSystem(LoopReconcileSystem);
        world.addSystem(WeaponSoundWarmSystem);

        // The listeners are added after @pixi/sound's own (its context
        // registers focus/blur when the library loads), so on focus the
        // instances it has just resumed are the ones stopped here.
        if (typeof window !== 'undefined'
            && typeof document !== 'undefined') {
            const restart = () => restartLoops(world);
            window.addEventListener('focus', restart);
            document.addEventListener('visibilitychange', restart);
            world.resources.set(DetachListenersResource, () => {
                window.removeEventListener('focus', restart);
                document.removeEventListener('visibilitychange', restart);
            });
        }

        // Pre-warm the static UI/space sounds so the first beep/cue isn't
        // silent while the asset streams in (playOneShot reads getCached).
        void prewarmSounds(displayAssets, PREWARM_UI_SOUNDS);
    },
    remove(world) {
        world.resources.get(DetachListenersResource)?.();
        world.resources.delete(DetachListenersResource);
        world.removeSystem(WeaponSoundWarmSystem);
        world.removeSystem(LoopReconcileSystem);
        world.removeSystem(UiSoundSystem);
        world.removeSystem(PlayerSoundSystem);
        world.removeSystem(SoundSystem);
        world.resources.delete(SoundLimiterResource);
        world.resources.delete(VolumeResource);
        world.resources.delete(LoopEventsResource);
        world.resources.delete(WarmedWeaponSounds);
        // A loop still running when this world is torn down (a system
        // change mid-fire, mid-death) would ring forever with nothing
        // left to reconcile it. Silence them here. One whose stop cannot
        // take yet (the window is blurred) is left pinned paused at the
        // instance level, so @pixi/sound's resume on focus cannot wake it.
        world.resources.get(LoopingSounds)?.stopAll();
        world.resources.delete(LoopingSounds);
    }
}
