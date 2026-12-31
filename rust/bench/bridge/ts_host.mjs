// The TS side of today's bridge, as SimulationBridgeHost drives it: the same
// DeltaFrameEncoder (packProjectiles on, the worker's default) and the same
// event subscriptions (every registered bridge event, stamped with its tick),
// over a harness world. Imported by the checks in Node and bundled for the
// Chrome worker (../build_ts_bundle.mjs).
import '../../ts_harness/own_checkout.mjs';
import { DeltaFrameEncoder } from 'nova/dist/src/communication/simulation_frame.js';
import { getRegisteredSimulationBridgeEvents } from 'nova/dist/src/communication/simulation_bridge_events.js';
import { applySimulationFrame, stageSimulationFrameGameData } from 'nova/dist/src/communication/apply_simulation_frame.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { restoreWorld, snapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { DeathEvent } from 'nova/dist/src/nova_plugin/ship/index.js';
import { hashSimulationState } from 'nova/dist/src/nova_plugin/simulation_digest.js';

export { FrameDecoder } from 'nova/dist/src/rust_engine/frame_decoder.js';
export { componentNames, copyMessage } from 'nova/dist/src/rust_engine/frame_message.js';
export { restoreWorld, snapshotWorld, deriveEntityComponents, hashSimulationState, SerializerResource, TimeResource };

/** simulation_bridge_host.ts's per-frame readout of `world`: subscribe once,
 * then `beforeStep(tick)` before every step's inputs, `afterStep()` behind it and `frame()` per presented frame
 * (snapshotUntimed without pacing and roomSpeed, which come from the host's
 * room clock and not from the simulation). */
export class TsHost {
    constructor(world) {
        this.world = world;
        this.serializer = world.resources.get(SerializerResource);
        this.encoder = new DeltaFrameEncoder({ packProjectiles: true });
        this.events = [];
        this.tick = undefined;
        this.forwarded = -1;
        /** Who died in the last tick. */
        this.died = [];
        world.events.get(DeathEvent).subscribe(({ entities }) => this.died.push(...(entities ?? []).map(e => typeof e === 'string' ? e : e.uuid)));
        this.subscriptions = getRegisteredSimulationBridgeEvents().map(r =>
            world.events.get(r.event).subscribe(({ data, entities }) => {
                const tick = this.tick;
                if (tick !== undefined && tick <= this.forwarded) return;
                const entityUuids = r.includeEntityUuids
                    ? entities?.map(e => typeof e === 'string' ? e : e.uuid) : undefined;
                this.events.push({
                    name: r.name,
                    data: this.serializer.encodeEvent(r.event, data),
                    ...(tick !== undefined ? { tick } : {}),
                    ...(entityUuids ? { entityUuids } : {}),
                });
            }));
    }
    beforeStep(tick) { this.tick = tick; this.died = []; }
    /** typescript_core.ts `fixEventTimes`: what carries the clock itself keeps this tick's time. */
    afterStep() {
        const live = this.world.resources.get(TimeResource);
        for (const e of this.events) if (e.data === live) e.data = { ...live };
    }
    frame(tick) {
        const events = this.events;
        this.events = [];
        this.forwarded = tick;
        this.tick = undefined;
        const { added, changed, removed, packedProjectiles } = this.encoder.encode(this.world, this.serializer);
        return { added, changed, removed, packedProjectiles, time: this.world.resources.get(TimeResource), events };
    }
}

/** A display world that only receives frames (no systems, no renderer): what
 * applySimulationFrame itself costs, on either bridge. */
export class FrameSink {
    constructor(serializer, gameData) {
        this.serializer = serializer;
        this.gameData = gameData;
        this.world = new World('bridge bench display');
        this.world.step(); // (before the first step an event nobody hears is kept)
    }
    /** Loads what the frame refers to: once per id, then a scan of the refs. */
    async stage(frame) { await stageSimulationFrameGameData(this.gameData, frame); }
    apply(frame) { applySimulationFrame(frame, this.serializer, this.world, { emitEvents: true }); }
}
