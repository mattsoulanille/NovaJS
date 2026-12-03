import { Component } from "nova_ecs/component";
import { EcsEvent } from "nova_ecs/events";


export interface CollisionHitter {
    hitTypes: Set<unknown>;
}

export interface CollisionVulnerability {
    vulnerableTo: Set<unknown>;
}

export const CollisionHitterComponent = new Component<CollisionHitter>('CollisionHitter');
export const CollisionVulnerabilityComponent = new Component<CollisionVulnerability>('CollisionVulnurability');

export const CollisionEvent = new EcsEvent<{
    other: string,
    initiator: boolean,
    /**
     * On the initiator's event, when only the swept test found the hit
     * (a projectile that passed through the receiver between ticks;
     * collisions_plugin.ts, SweptCollider): the initiator's position
     * where it first touched the receiver, as the receiver sits now.
     * Not serialized (CollisionEvent never leaves its world step).
     */
    impact?: { x: number, y: number },
}>('CollisionEvent');
