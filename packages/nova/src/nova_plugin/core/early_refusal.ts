import { Resource } from 'nova_ecs/resource';

/**
 * What a weapon entity's own hit rules can settle about a pair BEFORE any
 * exact shape test: in a crowded fight most shots overlap mostly ships they
 * pass through (their firer, its fleet, everything a guided missile is not
 * aimed at), and CollisionSystem would work out hulls, sweep and events for
 * every one of them only to have the hit handler turn it down.
 *
 * A refused pair makes no CollisionEvent, so an implementation may refuse only
 * what every handler of both of its events (the weapon's and the victim's)
 * ignores without a trace, whatever the tick's earlier hits do. Refusing is
 * optional: `undefined` leaves the pair to the handlers.
 *
 * The rules are combat's (combat/early_refusal.ts); core only asks.
 */
export interface EarlyRefusals {
    /** The rules of weapon entity `uuid` at sim time `now`. */
    shot(uuid: string, now: number): EarlyShot | undefined;
    /** What those rules ask of the entity `uuid`, whoever is shooting. */
    victim(uuid: string): EarlyVictim | undefined;
    refuses(shot: EarlyShot, victim: EarlyVictim): boolean;
}

export interface EarlyShot {
    readonly kind: 'projectile' | 'beam';
    /** Its firing group and its firer's government (ship/firing_group.ts). */
    readonly group: string | undefined;
    readonly govt: string | undefined;
    /** The entity that fired it. */
    readonly source: string | undefined;
    /** It strikes nothing at all this tick (wëap ProxSafety). */
    readonly inert: boolean;
    /** It strikes only `target`, and asteroids if `asteroids`. */
    readonly targetOnly: boolean;
    readonly target: string | undefined;
    readonly asteroids: boolean;
    /** What it can be hit by itself. */
    readonly vulnerableTo: ReadonlySet<unknown> | undefined;
}

export interface EarlyVictim {
    readonly uuid: string;
    readonly group: string;
    readonly govt: string | undefined;
    readonly disabled: boolean;
    readonly asteroid: boolean;
    /** What it hits itself, if anything. */
    readonly hitTypes: ReadonlySet<unknown> | undefined;
}

/** Set by the domain with the rules; without it no pair is refused early. */
export const EarlyRefusalsResource =
    new Resource<EarlyRefusals>('EarlyRefusals');
