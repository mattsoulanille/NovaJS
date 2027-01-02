import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { map } from 'nova_ecs/datatypes/map';
import { Entity } from 'nova_ecs/entity';
import { TargetComponent } from './target_component.js';

const WeaponState = t.intersection([t.type({
    count: t.number,
    firing: t.boolean,
}), t.partial({
    target: t.string,
    /**
     * The weapon's fire group, copied from its game data when the
     * state is derived. Carried in synced state so weapon selection
     * (secondary cycling, primary fire) never reads `getCached` at
     * input-application time — a cache-warmth-gated read there is
     * per-world state, and provably made an offline replay select a
     * different secondary than the live session.
     */
    fireGroup: t.string,
    /**
     * For a SUICIDE weapon (wëap AmmoType -999, WeaponData
     * destroyShipWhenFiring) the reach of its one shot in px, copied from
     * its game data when the state is derived — for the same reason as
     * fireGroup: an escort carrying one closes to this distance instead
     * of the ordinary standoff (escort_command_plugin attackStandoff), and
     * a steering decision must never read `getCached` (review r13 MEDIUM:
     * a cold cache on one peer fell back to the 250px standoff while a
     * warm one closed to 124px). Absent for every other weapon.
     */
    suicideReach: t.number,
    /**
     * How far a shot from this weapon can touch a target in px
     * (weapon_range.ts weaponReach), copied from its game data when the
     * state is derived, for the same reason as fireGroup and suicideReach:
     * the NPC brain decides by it (a brave trader runs once its attacker
     * is beyond its longest reach, npc_decision.ts; a standoff hull's hold
     * distance, npc_steering.ts) and must never read
     * `getCached`. Absent for a bay, whose reach is unbounded.
     */
    reach: t.number,
    /**
     * How far this weapon's SUBMUNITIONS carry its damage in px, counted
     * from the firing ship (weapon_range.ts weaponEffectiveReach), when
     * that is farther than `reach`; absent otherwise. Copied from the
     * data with `reach`, for the same reason: a standoff hull holds within
     * it (npc_steering.ts standoffBand; Matthew: "Krypt pods have
     * submunitions that go much farther").
     */
    subReach: t.number,
    /**
     * Whether the weapon aims itself (a turret, a beam turret, a
     * quadrant turret or point defense: wëap Guidance 3 / 4 / 7 / 8 /
     * 9 / 10), copied from its game
     * data when the state is derived, for the same reason as reach: a
     * standoff hull's brain decides by it (npc_steering.ts
     * standoffBand: a turret needs no nose on the target, so a
     * short one still stands off where a short fixed gun makes passes).
     * Absent for a weapon that does not.
     */
    turreted: t.boolean,
    /**
     * For an ammo-using non-bay weapon (wëap AmmoType 0..255), the sorted
     * global ids of the ammo outfits in OutfitsStateComponent that feed its
     * supply (empty when the ship carries none). Absent for unlimited,
     * energy/fuel and bay weapons.
     *
     * Carried in synced state so `on_sight.ts`'s `isArmed` can tell whether
     * an ammo-only warship still has rounds left (reference U1, 2026-11-30:
     * armed while ammo > 0, immediately flips yellow and breaks off when the
     * last round is spent) without reading `getCached` — so the display's
     * target brackets, the NPC brain and every peer agree on the exact tick
     * `consumeAmmo` decrements the last round to 0.
     */
    ammoOutfits: t.array(t.string),
    /**
     * Simulation time of the last shot this weapon ACTUALLY emitted, set
     * by WeaponsSystem on the same branch that stamps the local
     * `lastFired` reload clock — i.e. only when `fireFromEntity` really
     * returned a spawned entity.
     *
     * This exists because `firing` above is the held INTENT (the trigger
     * is down / the NPC wants to shoot), which is emphatically not the
     * same as a shot leaving the ship: a turret or beamTurret with no
     * target returns undefined from fireFromEntity, a point-defense
     * weapon with nothing in range does too, and a weapon out of ammo or
     * mid-reload never gets that far. The DISPLAY weapon-glow overlay
     * (shän WeapImage) must track real emission rather than intent, so it
     * needs a real-emission signal that survives the trip to the display
     * world — and WeaponsState is already delta-registered and mirrored,
     * where the per-weapon WeaponsComponent local state that holds the
     * reload clock is NOT (snapshot_policies calls it "mutable
     * unregistered simulation state").
     *
     * Deterministic: written straight from `time.time` on a branch every
     * peer takes identically. Optional so snapshots taken before the
     * field existed still decode.
     */
    lastFired: t.number,
})]);
export type WeaponState = t.TypeOf<typeof WeaponState>;

export const WeaponsState = map(t.string /* weapon id */, WeaponState);
export type WeaponsState = t.TypeOf<typeof WeaponsState>;

/**
 * What WeaponsState decodes `encoded` to, or undefined if that is for
 * WeaponsState to refuse. Every shot of every ship sends its weapons to the
 * page, and the codec makes several objects for each field. It has nothing to
 * change in a weapon (all fields are plain), so one that it would take is its
 * own decoded form.
 */
export function quickWeaponsState(encoded: unknown): WeaponsState | undefined {
    if (!Array.isArray(encoded)) {
        return undefined;
    }
    const weapons: WeaponsState = new Map();
    for (let i = 0; i < encoded.length; i++) {
        const entry: unknown = encoded[i];
        if (!Array.isArray(entry) || typeof entry[0] !== 'string'
            || !WeaponState.is(entry[1])
            // (`is` passes over a hole in an array, decode does not.)
            || entry[1].ammoOutfits?.includes(undefined as never)) {
            return undefined;
        }
        weapons.set(entry[0], entry[1]);
    }
    return weapons;
}

export const WeaponsStateComponent = new Component<WeaponsState>('WeaponsStateComponent');

/**
 * A ship leaving the system it was fighting in: every trigger let go
 * (each weapon's `firing` false, its per-weapon aim dropped) and its ship
 * lock cleared. Applied to an entity that is OUT of the world, on its way
 * into another one (or back into the same one after a landing).
 *
 * Why it is needed: `firing` is LATCHED state. An AI ship's fire control
 * (EscortCommandBehaviorSystem, NpcFireControlSystem) rewrites it every
 * tick, but WeaponsSystem runs before both, so a ship re-inserted with a
 * trigger still held fires one shot on its first tick in the new system,
 * at whatever its stale aim or its bare nose points, before its brain has
 * looked around. Matthew (2026-11-30): "Escorts that were firing when I
 * land on a hypergate continue firing for like 1 frame when I exit the
 * hypergate in the new system. I think they shouldn't." A pilot's
 * trigger is no different: it is rewritten only by his next control
 * input, and the key-up of a key let go while he was out of the world
 * (docked, the gate map open) reached no ship, so his guns would keep
 * firing in the new system until he touched a key. A key he is still
 * holding is told to the new system again by the client's control router
 * (client/control_routing.ts, a new bridge has been told nothing).
 *
 * The replacement objects are new (a fresh map of copied states, a fresh
 * TargetComponent value): the entity may be the client's copy of a
 * mirrored one, which is never edited in place. `lastFired` (when a shot
 * last really left, for the weapon-glow overlay) is kept.
 */
export function leaveCombat(entity: Entity): void {
    holdFire(entity);
    if (entity.components.get(TargetComponent)?.target !== undefined) {
        entity.components.set(TargetComponent, { target: undefined });
    }
}

/** The guns' half of {@link leaveCombat}: no trigger is held, and no weapon
 * has an aim of its own. */
export function holdFire(entity: Entity): void {
    const weapons = entity.components.get(WeaponsStateComponent);
    if (weapons) {
        const cold: WeaponsState = new Map();
        for (const [id, { target: _aim, ...state }] of weapons) {
            cold.set(id, { ...state, firing: false });
        }
        entity.components.set(WeaponsStateComponent, cold);
    }
}
