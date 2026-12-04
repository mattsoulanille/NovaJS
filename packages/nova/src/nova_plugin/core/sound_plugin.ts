import * as t from 'io-ts';
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';


export interface SoundEventData {
    id: string,
    /** Set on the firing sound of a loop-flagged wëap (Flags 0x0010),
     * a fighter bay's launch included (bay_plugin.ts). The display does
     * not start a loop from it: beam loops are derived from the
     * mirrored weapon state every frame (display/looping_sounds.ts), so
     * no stop is ever needed, and a bay or a projectile gun never loops.
     * A loop event that state does not cover (a bay launch, a gun's shot)
     * plays as a one-shot unless that sound is still playing (measured
     * on the original: bayloop, loopburst). */
    loop?: boolean,
    /** Stop any current playback of this sound instead of playing it
     * (e.g. clipping the warp-up at the hyperspace transition). */
    stop?: boolean,
    /** Play the sound resampled so that it lasts exactly this many
     * SIMULATION milliseconds from the tick that emitted it: its playback
     * rate is (its length) / fitMs, so a longer sound plays faster and
     * higher. The hyperspace warp-up (jump_plugin.ts): the original
     * resamples snd 128 to fill the jump sequence, from the press to the
     * departure (reference "The hyperspace jump sound (jumpsnd)"). At a
     * room speed above 1x the display keeps that rate and skips the
     * sound's beginning instead, so it still ENDS on time
     * (display/sound_plugin.ts fittedPlayback). */
    fitMs?: number,
}
export const SoundEvent = new EcsEvent<SoundEventData>('SoundEvent');
export const SoundEventType = t.intersection([
    t.type({
        id: t.string,
    }),
    t.partial({
        loop: t.boolean,
        stop: t.boolean,
        fitMs: t.number,
    }),
]);

/**
 * A sound heard only by the emitting ship's own pilot (the hyperspace
 * warp-up, the cloak's). Emit it targeted at the ship: the display plays it
 * only when a target entity is the local player's ship, so every
 * peer's sim emits identically but each client hears only its own
 * ship. Untargeted SoundEvent remains the everyone-hears channel
 * (weapon fire, explosions).
 */
export const PlayerSoundEvent = new EcsEvent<SoundEventData>('PlayerSoundEvent');

registerSimulationBridgeEvent({ event: SoundEvent });
registerSimulationBridgeEvent({ event: PlayerSoundEvent });

export const SoundEventPlugin: Plugin = {
    name: 'SoundEventPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addEvent(SoundEvent, SoundEventType);
        serializer?.addEvent(PlayerSoundEvent, SoundEventType);
    },
};
