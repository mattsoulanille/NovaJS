import { Component, UnknownComponent } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { EntityMap, EntityMapWithEvents } from 'nova_ecs/entity_map';
import { LimitsRule, roomRulesOf } from './room_rules.js';

/**
 * ============================================================================
 * The engine's population limits, per the room's `limits` rule
 * ============================================================================
 *
 * THE ORIGINAL (room rule 'original'). EVN Bible, Part I's engine limits:
 * "Max Shots On Screen 128", "Max Beams On Screen 64". Measured on the
 * original (docs/reference_experiments.md, "The shot cap, wave 58"): a
 * player at rest holding a gun that fires a 16-bolt starburst every second
 * (15 s bolts) built eight full rings, 128 bolts, and then fired NOTHING
 * until the oldest ring expired; from then on one new ring appeared each
 * time an old one died. So the cap is on every projectile in the system,
 * on screen or not (the oldest rings were off the play area when they held
 * the slots), and a full table refuses the NEW shot: nothing alive is
 * recycled. Every projectile counts the same, a submunition or a shot
 * fired from a ship.
 *
 * Beams likewise ("The beam cap, beamcap (wave 60)"): exactly 64 alive per
 * system (60 beams fired off the play area left room for exactly 4 more),
 * the player's and NPCs' in one table, first come first served; a full
 * table refuses the NEW beam and never cuts an old one; and a refused beam
 * COSTS ITS WEAPON'S RELOAD (a 20 s probe tapped against a full table fired
 * only a whole number of reloads after its first refused tap, not at the
 * first free slot), hence `refusalReloads`. A refused projectile costs its
 * reload too: the shot cap's rig could not tell (its gun was held
 * continuously), but Matthew confirmed it from play on the original
 * (2026-11-28: "It does").
 *
 * NOVAJS (room rule 'novajs', the default). Matthew: "I'd like to raise
 * this limit if possible ... firing a weapon and having the projectiles
 * never appear" was annoying, but some limit stays, because cheat plug-ins
 * make weapons that "sub into 5 copies of self; subs fire at nearest
 * target; sub limit 9999". So three numbers instead of one:
 *
 *  - a SOFT cap: a SUBMUNITION is refused while this many are alive;
 *  - a HARD cap: a DIRECTLY FIRED shot (a ship's gun, turret, point
 *    defense or launched missile: anything WeaponEntry.fireFromEntity
 *    spawns) is refused only at this higher count, so submunition floods
 *    can never take the last slots and a player's own shot essentially
 *    always appears;
 *  - a FAMILY BUDGET: all descendants of one directly fired shot, every
 *    generation, share this many spawns (ShotFamilyBudget below), so a
 *    self-replicating weapon stops growing however high its SubLimit.
 *    What it bounds is GROWTH: a shot whose burst is a single child is
 *    only replaced (it dies as the child spawns), so that child costs
 *    nothing. Plug-ins build walls and fields from such chains: the
 *    Alternate Missles "Hex Trap Missile" ends in 24 "Hex wall" shots
 *    that each live one frame and sub one copy of themselves, SubLimit
 *    375 (a 12.5 s wall, 9,018 spawns in all, never more than 24
 *    alive), and Gravitron's torpedo in 40 such chains of 60. Charged a
 *    spawn a generation they vanished after a handful of frames.
 *
 * The numbers come from measurement (docs/novajs_enhancements.md, "Room
 * rules"): the sim step and the browser frame with that many alive. The
 * projectile caps are Matthew's ruling of 2026-12-10 (soft 4096 / hard
 * 5120, with #392's sim perf work), superseding 2026-11-28's 256 / 512.
 *
 * Where they apply: ProjectileWeaponEntry.fire (projectile_plugin.ts) and
 * BeamWeaponEntry.fire (beam_plugin.ts) check the cap for their own kind;
 * WeaponEntry.fireSubs (fire_weapon_plugin.ts) spends the family budget.
 * A refused shot is not a shot: the firing loop (weapon_plugin.ts) takes
 * no ammo for it, and unless the kind's `refusalReloads` says otherwise
 * does not restart the reload either, so the trigger fires again on the
 * first tick a slot is free. Bay fighters are ships, not shots.
 *
 * GUESS (both rules): a parent shot that expires into submunitions still
 * holds its own slot while its children spawn (it is removed right after
 * them), so at the very edge of a full table a burst comes out one short.
 * The wave-58 rig could not tell 15 bolts from 16 in a ring.
 *
 * Deterministic: the counts are the world's own entities, read through
 * cached queries; the rule is synced room state (core/room_rules.ts); the
 * family budget is a synced number on each shot. The same on every peer
 * and after any rollback.
 */

/** When a new shot of one kind (projectile or beam) may spawn. */
export interface SpawnCaps {
    /** A submunition is refused while this many of its kind are alive. */
    readonly soft: number;
    /** A directly fired one is refused while this many are alive. */
    readonly hard: number;
    /**
     * Whether a directly fired shot the cap refuses still costs its
     * weapon a reload (no ammo either way). False: the trigger fires again
     * on the first tick a slot is free.
     */
    readonly refusalReloads: boolean;
}

export interface EngineLimits {
    readonly shots: SpawnCaps;
    readonly beams: SpawnCaps;
    /**
     * How many descendants (every generation, projectiles and beams
     * alike) one directly fired shot may have. Infinity: no budget.
     */
    readonly familyBudget: number;
    /** Ships in the system (ship/ship_cap.ts). */
    readonly ships: ShipCaps;
}

/** The system ship cap (ship/ship_cap.ts has the measurement). */
export interface ShipCaps {
    /**
     * Ships that are not a pilot's own: at this many a new NPC (traffic,
     * a fleet, reinforcements, a person) and a bay launch are refused.
     */
    readonly others: number;
    /**
     * Every ship: at this many a planet's defender (and anything else the
     * simulation would add) is refused. Pilots' own ships always enter.
     */
    readonly total: number;
}

/**
 * The tables. Change the NovaJS numbers here; the specs read them from
 * this table rather than repeating them.
 */
export const ENGINE_LIMITS: Readonly<Record<LimitsRule, EngineLimits>> = {
    original: {
        shots: { soft: 128, hard: 128, refusalReloads: true },
        beams: { soft: 64, hard: 64, refusalReloads: true },
        familyBudget: Infinity,
        ships: { others: 55, total: 64 },
    },
    novajs: {
        shots: { soft: 4096, hard: 5120, refusalReloads: false },
        beams: { soft: 128, hard: 256, refusalReloads: false },
        familyBudget: 256,
        ships: { others: 110, total: 128 },
    },
};

/** The original's shot cap (the Bible's 128). */
export const MAX_SHOTS = ENGINE_LIMITS.original.shots.hard;

/** The limits `entities` runs under (its room's `limits` rule). */
export function engineLimitsOf(
    entities: { get(uuid: string): Entity | undefined }): EngineLimits {
    return ENGINE_LIMITS[roomRulesOf(entities).limits];
}

/**
 * Whether one more shot may spawn while `alive` of its kind are alive:
 * a submunition under the soft cap, a directly fired shot under the hard
 * one. Pure.
 */
export function spawnAllowed(alive: number, caps: SpawnCaps,
    submunition: boolean): boolean {
    return alive < (submunition ? caps.soft : caps.hard);
}

/**
 * O(1) live count of entities carrying `component` in `entities`, maintained
 * via `EntityMapWithEvents` subscriptions. Avoids rebuilding a full ECS query
 * result array on every spawn in a volley (which was O(spawns x live)).
 * Pure derived cache (never snapshotted); stays exact across clear(),
 * restoreWorld(), and restoreWireWorldSnapshot() via setAlways / delete.
 */
const liveComponentCounters =
    new WeakMap<EntityMap, Map<UnknownComponent, Set<string>>>();

export function liveComponentCount(
    entities: EntityMap, component: UnknownComponent): number {
    if (!(entities instanceof EntityMapWithEvents)) {
        let count = 0;
        for (const [, entity] of entities) {
            if (entity.components.has(component)) {
                count++;
            }
        }
        return count;
    }
    let byComponent = liveComponentCounters.get(entities);
    if (!byComponent) {
        byComponent = new Map();
        liveComponentCounters.set(entities, byComponent);
    }
    let live = byComponent.get(component);
    if (!live) {
        live = new Set<string>();
        for (const [uuid, entity] of entities) {
            if (entity.components.has(component)) {
                live.add(uuid);
            }
        }
        byComponent.set(component, live);
        const tracked = live;
        entities.events.setAlways.subscribe(([uuid, entity]) => {
            if (entity.components.has(component)) {
                tracked.add(uuid);
            } else {
                tracked.delete(uuid);
            }
        });
        entities.events.delete.subscribe((deleted) => {
            for (const [uuid] of deleted) {
                tracked.delete(uuid);
            }
        });
        entities.events.addComponent.subscribe(([uuid, , added]) => {
            if (added === component) {
                tracked.add(uuid);
            }
        });
        entities.events.changeComponentAlways.subscribe(([uuid, , changed]) => {
            if (changed === component) {
                tracked.add(uuid);
            }
        });
        entities.events.deleteComponent.subscribe(([uuid, , removed]) => {
            if (removed === component) {
                tracked.delete(uuid);
            }
        });
    }
    return live.size;
}

/**
 * The spawns a shot's descendants may still make, every generation
 * together (EngineLimits.familyBudget). A directly fired shot carries
 * none and has the whole budget. When a shot subs, each child spawned
 * spends one, and what is left is split evenly among the children it
 * spawned (the first ones take the remainder), so a family can never
 * grow past the budget, whatever its shape, and no shared counter is
 * needed: every shot carries its own share, synced like any other
 * component. A child refused by the soft cap spends nothing, and
 * neither does the child of a shot whose burst is that one child
 * (submunition_rule.ts burstSize): it inherits the whole share, even an
 * empty one, since replacing a dying shot does not grow the family. A
 * chain like that holds one slot at a time, and its length is the
 * data's: a weapon replacing itself stops at its SubLimit; a chain of
 * different weapons ends where the data does (a cycle of single-child
 * weapons, A into B into A, which SubLimit never sees, would run on as
 * one shot, as it did before the budget existed).
 * Unused under a rule with no budget (Infinity), where nothing sets it.
 */
export const ShotFamilyBudget = new Component<number>('ShotFamilyBudget');

/**
 * The budget each of `spawned` children inherits from a parent that had
 * `remaining` left after spawning them (`remaining` already net of the
 * spawns). Pure.
 */
export function splitFamilyBudget(remaining: number, spawned: number)
    : number[] {
    if (spawned <= 0) {
        return [];
    }
    const share = Math.floor(remaining / spawned);
    const extra = remaining - share * spawned;
    const shares: number[] = [];
    for (let i = 0; i < spawned; i++) {
        shares.push(share + (i < extra ? 1 : 0));
    }
    return shares;
}
