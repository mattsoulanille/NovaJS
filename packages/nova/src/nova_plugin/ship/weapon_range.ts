import { ProjectileWeaponData, WeaponData } from 'novadatainterface/weapon_data';
import { rocketFlightDistance, rocketSpeedAfter } from '../core/index.js';

/**
 * ============================================================================
 * How far a weapon can reach, and what that means for a SUICIDE weapon
 * ============================================================================
 *
 * A wëap with AmmoType -999 destroys the ship that fires it (EVN Bible
 * ~:3124, "Ship is destroyed when weapon is fired"). That turns "when do
 * I pull the trigger?" from a matter of taste into a matter of
 * arithmetic: a ship gets exactly ONE shot ever, so firing it out of
 * range does not waste a round, it wastes the ship.
 *
 * The escort AI's ordinary fire rule is a single flat radius shared by
 * every weapon (ESCORT_FIRE_RANGE, 1200px; an NPC's own fire control holds
 * each weapon to its own reach since reference ammohold, but a bay is
 * unbounded and launches within the same 1200px) — fine when
 * the cost of a miss is one round of ammo, ruinous for a weapon whose
 * cost is the hull. The Intelligent EMP Torpedo plug-in is the case that
 * makes this visible: its torpedo (a bay fighter) carries wëap 261 "CD
 * exp", a 45px/s shot that lives 100ms with a 120px proximity fuse — a
 * reach of ~124px against a trigger that would otherwise be pulled at
 * 1200. Every torpedo would blow itself up a full screen away from its
 * victim.
 *
 * So the fire control systems ask this module how far the shot can
 * actually get, and hold a suicide weapon until the victim is inside
 * that. It is a wëap-field rule, not a plug-in rule: any weapon with
 * AmmoType -999 gets it.
 */

/**
 * How far from the firing ship a shot from `weapon` can still touch a
 * target, in pixels.
 *
 * PROJECTILE: how far the shot flies before it expires
 * (speed x lifetime; a rocket's gathering speed from rest,
 * projectileFlight) plus its proximity-fuse radius, which is the
 * hurtbox the shot carries with it (projectile_plugin builds a circle of
 * exactly proxRadius). Deliberately NOT plus blastRadius: a blast only
 * happens where the shot detonates, and a shot that never reaches
 * anything never detonates (detonateWhenShotExpires aside), so the blast
 * extends what a connecting shot damages rather than how far it can
 * connect. Measuring center-to-center, this is a conservative
 * UNDER-estimate — the victim's own hull sticks out toward the shot — so
 * a ship that closes to this distance is comfortably inside the fuse.
 *
 * BEAM: the beam's drawn length, which is its reach.
 *
 * BAY: unbounded. A bay launches a ship rather than throwing something
 * at a target, so there is no range at which the launch fails.
 */
export function weaponReach(weapon: WeaponData): number {
    switch (weapon.type) {
        case 'ProjectileWeaponData':
            return projectileFlight(weapon) + weapon.proxRadius;
        case 'BeamWeaponData':
            return weapon.beamAnimation.length;
        case 'BayWeaponData':
            return Infinity;
    }
}

/**
 * How far a shot of `weapon` flies in its lifetime, in px, launched at
 * `launchSpeed` px/s along its heading: speed x lifetime, except for a
 * freeflight rocket, which works toward its Speed from its launch speed
 * (core/rocket_thrust.ts; 0 for one fired from a ship at rest, whose own
 * velocity is not counted, as for every other weapon here).
 */
function projectileFlight(weapon: ProjectileWeaponData, launchSpeed = 0): number {
    const durationS = weapon.shotDuration / 1000;
    return weapon.guidance === 'rocket'
        ? rocketFlightDistance(weapon.physics.speed, durationS, launchSpeed)
        : weapon.physics.speed * durationS;
}

/** A shot's speed when its life ends: what a rocket submunition of it is
 * launched with (fireSubs). */
function projectileEndSpeed(weapon: ProjectileWeaponData, launchSpeed = 0): number {
    return weapon.guidance === 'rocket'
        ? rocketSpeedAfter(weapon.physics.speed, weapon.shotDuration / 1000,
            launchSpeed)
        : weapon.physics.speed;
}

/** How many submunition generations weaponEffectiveReach follows. Stock
 * chains are one deep (the Krypt Pod's Nanites -> guided nanite); the
 * bound only stops a long or self-repeating plug-in chain. */
export const EFFECTIVE_REACH_MAX_DEPTH = 4;

/**
 * How far from the firing ship a shot from `weapon` OR ITS SUBMUNITIONS can
 * still touch a target, in px: weaponReach, or, for a projectile that subs
 * when it expires (wëap SubCount / SubType without Flags2 0x0020), its own
 * flight (speed x lifetime) plus the farthest of its submunitions'
 * effective reaches, whichever is longer. Straight-line: the sub is assumed
 * to fly on from where the parent expired (an upper bound when it turns
 * back). Matthew, 2026-11-28: "Krypt pods have submunitions that go much
 * farther": the Nanites turret reaches 187 px, its guided nanite (wëap 229,
 * 300 px/s for 7.5 s) another 2,250. A ROCKET sub is launched with its
 * parent's speed and works toward its own Speed (fireSubs,
 * core/rocket_thrust.ts): ForceField Weapons' FFP Turret, a one-frame 450 px/s
 * bolt (15 px), throws its Speed-0 mine about 167 px more, plus the
 * mine's 40 px fuse (reference "FFP Turret reach (ffpturret)").
 *
 * `getWeapon` is the caller's lookup. A sub whose data is missing makes
 * the whole answer undefined, so a caller deriving SYNCED state from a
 * cache can wait for the chain to be staged rather than settle on a
 * shorter reach than a warmer peer (the weapon states' all-or-nothing
 * rule, outfit_plugin.ts). A weapon already on the chain (a recursive
 * sub, a cycle) adds nothing, and the walk stops after
 * EFFECTIVE_REACH_MAX_DEPTH generations.
 */
export function weaponEffectiveReach(weapon: WeaponData,
    getWeapon: (id: string) => WeaponData | undefined,
    seen: ReadonlySet<string> = new Set(), depth = 0,
    launchSpeed = 0): number | undefined {
    if (weapon.type !== 'ProjectileWeaponData') {
        return weaponReach(weapon);
    }
    // A rocket sub is launched with its parent's speed (fireSubs), so
    // its flight depends on what it was launched from; any other shot
    // flies at its own Speed.
    const flight = projectileFlight(weapon, launchSpeed);
    const own = flight + weapon.proxRadius;
    if (depth >= EFFECTIVE_REACH_MAX_DEPTH) {
        return own;
    }
    const chain = new Set(seen).add(weapon.id);
    const endSpeed = projectileEndSpeed(weapon, launchSpeed);
    let best = own;
    for (const sub of weapon.submunitions) {
        if (sub.count <= 0 || !sub.subIfExpire || chain.has(sub.id)) {
            continue;
        }
        const subWeapon = getWeapon(sub.id);
        if (!subWeapon) {
            return undefined;
        }
        const subReach = weaponEffectiveReach(subWeapon, getWeapon, chain,
            depth + 1, endSpeed);
        if (subReach === undefined) {
            return undefined;
        }
        if (Number.isFinite(subReach)) {
            best = Math.max(best, flight + subReach);
        }
    }
    return best;
}

/**
 * Whether `weapon` may be fired at a victim `distanceSquared` away
 * (squared px, center to center).
 *
 * Only SUICIDE weapons are restricted; everything else is left to the
 * caller's own flat fire radius, exactly as before. Written as a
 * predicate over squared distance so callers never take a square root.
 */
export function suicideWeaponInReach(weapon: WeaponData,
    distanceSquared: number): boolean {
    if (!weapon.destroyShipWhenFiring) {
        return true;
    }
    const reach = weaponReach(weapon);
    return distanceSquared <= reach * reach;
}

/**
 * The shortest reach among the SUICIDE weapons this ship mounts, or
 * undefined when it mounts none.
 *
 * Used as an attack standoff: a ship whose killing blow only lands at
 * 124px has no business holding station at 250px. Taking the SHORTEST
 * (rather than, say, the longest) is what makes every suicide weapon
 * aboard usable — closing further than one of them needs costs nothing,
 * since the ship is being spent either way.
 *
 * `getWeapon` is the caller's cached lookup; ids whose data is not
 * cached yet are skipped, which is the same warmth-dependent treatment
 * every other fire-control decision in the escort/NPC systems already
 * gives an uncached weapon id.
 */
export function shortestSuicideReach(weaponIds: Iterable<string>,
    getWeapon: (id: string) => WeaponData | undefined): number | undefined {
    let shortest: number | undefined;
    for (const id of weaponIds) {
        const weapon = getWeapon(id);
        if (!weapon?.destroyShipWhenFiring) {
            continue;
        }
        const reach = weaponReach(weapon);
        if (shortest === undefined || reach < shortest) {
            shortest = reach;
        }
    }
    return shortest;
}

/**
 * The shortest reach among a ship's suicide weapons, read from its SYNCED
 * weapon states (WeaponState.suicideReach, copied from the data when the
 * states derived), or undefined when it mounts none. This is the form the
 * simulation's steering must use: `shortestSuicideReach` above takes a
 * data lookup, and a getCached lookup there is per-world cache warmth,
 * not shared state.
 */
export function shortestSuicideReachOfStates(
    weapons: Iterable<readonly [string, { suicideReach?: number }]>):
    number | undefined {
    let shortest: number | undefined;
    for (const [, state] of weapons) {
        if (state.suicideReach !== undefined
            && (shortest === undefined || state.suicideReach < shortest)) {
            shortest = state.suicideReach;
        }
    }
    return shortest;
}

/**
 * The longest reach among a ship's mounted weapons, read from its SYNCED
 * weapon states (WeaponState.reach, copied from the data when the states
 * derived), or undefined when it mounts none with a bounded reach (no
 * weapons, or bays only). Weapons with a zero count are not aboard.
 */
export function longestReachOfStates(
    weapons: Iterable<readonly [string, { count: number, reach?: number }]>):
    number | undefined {
    let longest: number | undefined;
    for (const [, state] of weapons) {
        if (state.count > 0 && state.reach !== undefined
            && (longest === undefined || state.reach > longest)) {
            longest = state.reach;
        }
    }
    return longest;
}

/**
 * Whether a mounted weapon can still fire as far as its ammo goes, from
 * its SYNCED state (WeaponState.ammoOutfits) and the ship's synced outfit
 * counts: true for a weapon that draws no ammo (no `ammoOutfits`: a gun,
 * a beam, an energy or fuel weapon, a bay), and for an ammo-using one
 * while any outfit feeding its supply has a round left. `outfits`
 * undefined reads every magazine as empty, as `isArmed` always has.
 *
 * The one reading of "has it rounds left" for the AI's decisions that
 * look at a weapon's reach (on_sight.ts isArmed, npc_steering.ts
 * standoffBand), so a launcher that has fired its last rocket stops
 * counting everywhere on the same tick consumeAmmo empties it.
 */
export function weaponStateHasRounds(
    state: { ammoOutfits?: readonly string[] },
    outfits: ReadonlyMap<string, { count: number }> | undefined): boolean {
    if (state.ammoOutfits === undefined) {
        return true;
    }
    return outfits !== undefined && state.ammoOutfits.some(
        id => (outfits.get(id)?.count ?? 0) > 0);
}

/**
 * The synced-state form of suicideWeaponInReach: the fire trigger for a
 * suicide weapon from WeaponState.suicideReach (copied from the data at
 * derivation), so the decision never reads getCached — a cold cache on
 * one peer must not hold a trigger a warm peer pulls (review r14 M1).
 * A weapon with no suicideReach is not a suicide weapon: always true.
 */
export function suicideWeaponInReachState(
    state: { suicideReach?: number }, distanceSquared: number): boolean {
    const reach = state.suicideReach;
    return reach === undefined || distanceSquared <= reach * reach;
}
