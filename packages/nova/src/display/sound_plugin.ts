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
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { PREWARM_UI_SOUNDS, UiSoundEvent } from './ui_sound.js';
import { SoundStartLimiter } from './sound_limiter.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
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
 * nothing — but a loop-flagged sound the state does not cover (a
 * submunition's: it is fired by a projectile, which has no WeaponsState)
 * is still heard, as a one-shot per shot ("played repeatedly"), never as
 * a loop nothing could stop. Settled by LoopReconcileSystem.
 */
const LoopEventsResource = new Resource<Set<string>>('LoopEvents');
/** Detaches the page visibility/focus listeners at teardown. */
const DetachListenersResource = new Resource<() => void>('SoundListeners');
/**
 * Whether space was silenced (the player landed) as of the last loop
 * reconciliation: the landing frame is the one that cuts the loops.
 */
const SpaceSilencedResource =
    new Resource<{ silenced: boolean }>('SpaceSilenced');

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
 * Nothing silenced is queued: a sound space made while the player was
 * landed is simply not heard, so a takeoff replays no burst. Exported for
 * tests.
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
 * Plays `id` once. Not while the context is auto-paused (window blurred):
 * nothing would be heard, every such play would hold an instance on the
 * suspended context — draining the pool that keeps loops off fresh
 * instances (startPixiLoop) — and the whole backlog would burst out at
 * once on focus.
 */
function playOneShot(id: string, displayAssets: DisplayAssetDataInterface,
    volume: number, limiter: SoundStartLimiter, frame: number) {
    const maybeSound = displayAssets.data.Sound.getCached(id);
    if (maybeSound && !audioPaused(maybeSound)
        && limiter.allow(id, frame)) {
        maybeSound.volume = volume;
        maybeSound.play();
    }
}

/**
 * Cut a sound off (e.g. the warp-up must not ring out over the system the
 * ship just jumped into). Never limited: silencing must always be allowed
 * to happen. @pixi/sound stops every instance of the sound, so a loop of
 * the same id stops too — LoopPlayback notices and restarts it next frame
 * if it is still wanted.
 */
function stopSound(id: string, displayAssets: DisplayAssetDataInterface) {
    displayAssets.data.Sound.getCached(id)?.stop();
}

/** The bridged channels: one-shots play, stops stop, loops are noted. */
function handleBridgedSound({ id, loop, stop }: SoundEventData,
    displayAssets: DisplayAssetDataInterface, volume: number,
    limiter: SoundStartLimiter, frame: number, loopEvents: Set<string>) {
    if (stop) {
        stopSound(id, displayAssets);
    } else if (loop) {
        loopEvents.add(id);
    } else {
        playOneShot(id, displayAssets, volume, limiter, frame);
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
 * Plays sounds meant only for the local player's own ship (hyperspace
 * warp-up/warp-out). PlayerSoundEvent is emitted targeted at the
 * originating ship, so this system runs only when that ship carries
 * the local PlayerShipSelector marker — other ships' jumps are silent
 * here, the same filter the jump flash overlay uses. Exported for
 * tests.
 */
export const PlayerSoundSystem = new System({
    name: 'PlayerSoundSystem',
    events: [PlayerSoundEvent],
    args: [PlayerSoundEvent, DisplayAssetDataResource, VolumeResource,
        SoundLimiterResource, TimeResource, LoopEventsResource,
        PlayerShipSelector] as const,
    step(sound, displayAssets, {volume}, limiter, time, loopEvents) {
        handleBridgedSound(sound, displayAssets, volume, limiter, time.time,
            loopEvents);
    }
});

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

const ShipWeaponsQuery = new Query([WeaponsStateComponent] as const,
    'LoopShipWeapons');
const BeamsQuery = new Query([BeamDataComponent] as const, 'LoopBeams');

/**
 * Every frame: derive the loops that should be playing and make the
 * playing set match (looping_sounds.ts). Then settle this frame's bridged
 * `{ loop: true }` events: one that the state already covers is the loop
 * just reconciled; any other plays once.
 *
 * While landed (spaceAudible) space wants no loop at all: the landing
 * frame stops every loop outright — a weapon loop does not get to finish
 * its iteration over the spaceport — and only the display-local demands
 * (the spaceport ambient) play. At takeoff the weapon loops come back from
 * state like any other frame: one still firing restarts, one that stopped
 * while the player was down stays silent.
 */
export const LoopReconcileSystem = new System({
    name: 'LoopReconcileSystem',
    args: [LoopingSounds, LoopDemandResource, LoopEventsResource, RunQuery,
        SimulationTimeResource, Optional(SimulationGameDataResource),
        DisplayAssetDataResource, VolumeResource, SoundLimiterResource,
        TimeResource, SpaceSilencedResource, Optional(DockedShipResource),
        SingletonComponent] as const,
    step(playback, demand, loopEvents, runQuery, simTime, gameData,
        displayAssets, {volume}, limiter, time, silence, docked) {
        const audible = spaceAudible(docked);
        if (!audible && !silence.silenced) {
            // Weapon loops (and the tails of released ones) stop at once;
            // a display demand still wanted restarts in the reconcile
            // below, from the top.
            playback.stopAll();
        }
        silence.silenced = !audible;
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
            if (!wanted.has(id)) {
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
        world.resources.set(SpaceSilencedResource, { silenced: false });
        loopDemand(world);
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(SoundSystem);
        world.addSystem(PlayerSoundSystem);
        world.addSystem(UiSoundSystem);
        world.addSystem(LoopReconcileSystem);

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
        for (const id of PREWARM_UI_SOUNDS) {
            displayAssets?.data.Sound.get(id);
        }
    },
    remove(world) {
        world.resources.get(DetachListenersResource)?.();
        world.resources.delete(DetachListenersResource);
        world.removeSystem(LoopReconcileSystem);
        world.removeSystem(UiSoundSystem);
        world.removeSystem(PlayerSoundSystem);
        world.removeSystem(SoundSystem);
        world.resources.delete(SoundLimiterResource);
        world.resources.delete(VolumeResource);
        world.resources.delete(LoopEventsResource);
        world.resources.delete(SpaceSilencedResource);
        // A loop still running when this world is torn down (a system
        // change mid-fire, mid-death) would ring forever with nothing
        // left to reconcile it. Silence them here. One whose stop cannot
        // take yet (the window is blurred) is left pinned paused at the
        // instance level, so @pixi/sound's resume on focus cannot wake it.
        world.resources.get(LoopingSounds)?.stopAll();
        world.resources.delete(LoopingSounds);
    }
}
