import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import { flockParent, FormationComponent } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, MissionShipComponent, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import { FiringGroupComponent, OwnerComponent } from '../nova_plugin/ship/index.js';
import { classifyPeerDeparture } from './peer_departure.js';

/**
 * What peer_departure.ts reads of an entity to sort it. In the wire form each
 * is what it is in the world: strings, numbers and flags.
 */
const READ: ReadonlyMap<string, Component<unknown>> = new Map([
    ControlledByComponent, MultiplayerData, MissionShipComponent,
    PlayerEscortComponent, FormationComponent, OwnerComponent,
    FiringGroupComponent,
].map(component => [component.name, component as Component<unknown>]));

function described({ components }: EncodedEntity): Entity {
    const entity = new Entity();
    for (const [name, data] of components) {
        const component = READ.get(name);
        if (component) {
            entity.components.set(component, data);
        }
    }
    return entity;
}

/**
 * Which of `own`, a peer's entities in their wire form, are its FLEET, by the
 * one rule there is (peer_departure.ts), whatever engine has the room and
 * whether they are in it already or still to come. `find` gives any other
 * entity: a ship can be of the fleet by a chain of leaders and carriers, and
 * not all of those need be the peer's.
 */
export function fleetAmong(own: ReadonlyMap<string, EncodedEntity>,
    find: (uuid: string) => EncodedEntity | undefined,
    isPeer: (peerId: string) => boolean): Set<string> {
    const entities = new Map([...own].map(([uuid, entity]) =>
        [uuid, described(entity)] as const));
    // (What is added is looked at in its turn.)
    for (const entity of entities.values()) {
        const parent = flockParent(entity);
        const found = parent !== undefined && !entities.has(parent)
            ? find(parent) : undefined;
        if (found) {
            entities.set(parent!, described(found));
        }
    }
    return new Set(classifyPeerDeparture(entities, isPeer).fleet);
}
