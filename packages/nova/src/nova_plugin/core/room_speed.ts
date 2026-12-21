import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';

/**
 * ============================================================================
 * The room speed, as simulation state
 * ============================================================================
 *
 * A room's clock runs at 1x or 2x (#371, the original's Caps Lock double
 * speed; communication/rollback_relay.ts recomputeSpeed). The clock itself
 * is the relay's and every peer's RoomClock: how many fixed simulation
 * ticks pass per second of real time. The simulation never needed to know
 * it, until a rule did: the original's jump sequence is LONGER in game
 * time at 2x (travel/jump_plugin.ts JUMP_CLOCK_X2_SCALE; reference "The
 * jump sound at 2x (jumpsnd2x)" and its follow-up "jumplen2x").
 *
 * So the relay ALSO logs the speed as a server-authored `roomSpeed` input
 * (simulation_input.ts) when a change takes effect on its clock, at the
 * tick after it (rollback_relay.ts activatePendingSpeed). Every world of
 * the room (the archive, every peer, a joiner through the log or through
 * a baseline, an analyzer's replay) applies it at the same tick, and a
 * peer that hears it late rolls back to it like any other record. The
 * display's own pace (TimeScale) still follows the room clock, which
 * switches one tick earlier; nothing in the simulation reads that.
 *
 * The speed lives on the world as synced state: a RoomSpeedComponent on
 * the entity ROOM_SPEED_UUID, which the first record creates. A world
 * that never saw one (a room that has only run at 1x, local play, specs)
 * runs at 1x.
 */

export const SimRoomSpeedType = t.union([t.literal(1), t.literal(2)]);
export type SimRoomSpeed = t.TypeOf<typeof SimRoomSpeedType>;

export const RoomSpeedComponentType = t.type({ speed: SimRoomSpeedType });
export const RoomSpeedComponent =
    new Component<{ speed: SimRoomSpeed }>('RoomSpeed');

/** The deterministic uuid of the entity that holds the room's speed. */
export const ROOM_SPEED_UUID = 'room speed';

/** The speed `entities` runs at: its last record's, else 1. */
export function roomSpeedOf(
    entities: { get(uuid: string): Entity | undefined }): SimRoomSpeed {
    return entities.get(ROOM_SPEED_UUID)?.components.get(RoomSpeedComponent)
        ?.speed ?? 1;
}

/**
 * Applies a room's `roomSpeed` record: sets (or replaces) the speed
 * entity's component, with a new object each time (its snapshot policy
 * shares it). Synchronous and a pure function of the record, so it is
 * idempotent under rollback.
 */
export function applyRoomSpeed(world: World, speed: SimRoomSpeed) {
    const value = { speed };
    const existing = world.entities.get(ROOM_SPEED_UUID);
    if (existing) {
        existing.components.set(RoomSpeedComponent, value);
        return;
    }
    world.entities.set(ROOM_SPEED_UUID, new Entity(ROOM_SPEED_UUID)
        .setName(ROOM_SPEED_UUID)
        .addComponent(RoomSpeedComponent, value));
}

/** Registers the speed's wire codec. */
export const RoomSpeedPlugin: Plugin = {
    name: 'RoomSpeedPlugin',
    build(world) {
        world.resources.get(SerializerResource)?.addComponent(
            RoomSpeedComponent, RoomSpeedComponentType);
    },
};
