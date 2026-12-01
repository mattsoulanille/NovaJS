import * as t from 'io-ts';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';

/**
 * ============================================================================
 * Room rules: simulation departures every peer of a room shares
 * ============================================================================
 *
 * A departure from the original that changes how the SIMULATION runs
 * cannot be a per-player toggle (two peers with different toggles would
 * desync; docs/novajs_enhancements.md). It is a room rule instead: the
 * server picks it (settings/server.json `roomRules`, or an environment
 * override; server.ts) and the relay logs it as a server-authored
 * `roomRules` input in the room's first record, beside the room seed
 * (rollback_relay.ts). Every world of the room (the archive, the first
 * entrant, a later joiner through the log or through a baseline) applies
 * the same rules at the same tick, so every peer runs the same rules.
 *
 * The rules live on the world as synced state: a RoomRulesComponent on
 * the entity ROOM_RULES_UUID, which the record creates. A baseline
 * carries it like any other entity, and a rollback restoring a snapshot
 * from before the record simply replays it. A world that never saw the
 * record (local play, specs, benchmarks) runs DEFAULT_ROOM_RULES.
 *
 * The rules today:
 *  - `limits`: the engine's population limits (projectiles, beams, ships
 *    in a system; combat/engine_limits.ts). 'original' is the original's
 *    fixed table (Max Shots On Screen 128, Max Beams On Screen 64, Max
 *    Ships In System 64, measured on the reference Mac); 'novajs' is
 *    Matthew's higher limits, the default ("firing a weapon and having
 *    the projectiles never appear" was one of the things he wanted to
 *    change in the rewrite).
 *  - `wormholes`: whether a wormhole keeps its exit for a moment after a
 *    ship goes through (travel/gate_transit_plugin.ts, WORMHOLE_WINDOW_MS).
 *    'original' draws every entry's exit afresh, as the original does;
 *    'novajs', the default, holds the exit an entry drew for 7 s of sim
 *    time, restarted by every entry, so a follower close behind arrives
 *    where the leader did (Matthew: "a specific wormhole goes to the same
 *    destination for like 7 seconds ... to explain why escorts follow
 *    you successfully, and to let multiplayer ships follow you if
 *    they're quick").
 *  - `pointDefense`: which missiles aimed at SOMEONE ELSE a point defense
 *    weapon shoots (combat/point_defense.ts, combat/flock.ts
 *    pointDefenseCovers). 'original' is the original's rule, measured on
 *    the reference Mac (docs/reference_experiments.md, "Point defense
 *    covering the fleet (pdcover)"): an escort's point defense covers its
 *    LEADER and nobody else (the player's hired escorts shot every missile
 *    a raider launched at the player, an NPC fleet's escorts every one the
 *    player launched at their lead; the player's own point defense, a
 *    fellow escort's and a fleetmate's never shot a missile at an escort).
 *    'novajs', the default, covers the whole flock: every ship's point
 *    defense shoots at a missile aimed at any ship of its flock, the
 *    leader, a fellow escort, a bay fighter (Matthew: "Escorts should
 *    collaboratively try to shoot down threats with their point defense.
 *    For example, if one of them, or the main ship, is targeted by a
 *    missile that's in range of another's point defense, that one should
 *    try to shoot it down.").
 *  - `massTrick`: whether the outfitter sells back an item that GRANTS
 *    hold space (a Cargo Expansion, stock oütf 189, +10 t) when the hold
 *    left would not take what is aboard (spaceport/outfitter_rules.ts
 *    canSellOutfit). 'original', the default, is the original's rule,
 *    measured on the reference Mac (docs/reference_experiments.md,
 *    "Selling cargo expansions below zero (masstrick)"): the sale always
 *    goes through, the hold may go NEGATIVE (Mass Expansions bought on the
 *    Cargo Expansions' hold keep their free mass: the "Mass Trick",
 *    https://evnova.miraheze.org/wiki/Nova:Mass_Trick), and freight that
 *    no longer fits is destroyed. 'prevent' refuses such a sale (Matthew
 *    2026-11-30: "Let's allow this by default, with a setting to prevent
 *    it (by refusing the sale of the cargo expansion if it would reduce
 *    cargo below 0, I think)"), and with freight aboard refuses it while
 *    the freight would not fit. It is a room rule rather than a player
 *    toggle because what one player's outfitter allows decides the ship
 *    every peer simulates.
 */

export const LimitsRuleType = t.union([
    t.literal('original'),
    t.literal('novajs'),
]);
export type LimitsRule = t.TypeOf<typeof LimitsRuleType>;

export const WormholesRuleType = t.union([
    t.literal('original'),
    t.literal('novajs'),
]);
export type WormholesRule = t.TypeOf<typeof WormholesRuleType>;

export const PointDefenseRuleType = t.union([
    t.literal('original'),
    t.literal('novajs'),
]);
export type PointDefenseRule = t.TypeOf<typeof PointDefenseRuleType>;

export const MassTrickRuleType = t.union([
    t.literal('original'),
    t.literal('prevent'),
]);
export type MassTrickRule = t.TypeOf<typeof MassTrickRuleType>;

export const RoomRulesType = t.strict({
    limits: LimitsRuleType,
    wormholes: WormholesRuleType,
    pointDefense: PointDefenseRuleType,
    massTrick: MassTrickRuleType,
});
export type RoomRules = t.TypeOf<typeof RoomRulesType>;

/** What a room runs when nothing says otherwise. */
export const DEFAULT_ROOM_RULES: Readonly<RoomRules> = Object.freeze({
    limits: 'novajs',
    wormholes: 'novajs',
    pointDefense: 'novajs',
    massTrick: 'original',
});

export const RoomRulesComponent = new Component<RoomRules>('RoomRules');

/** The deterministic uuid of the entity that holds the room's rules. */
export const ROOM_RULES_UUID = 'room rules';

/** The rules `entities` runs: its record's, else the defaults. */
export function roomRulesOf(
    entities: { get(uuid: string): Entity | undefined }): Readonly<RoomRules> {
    return entities.get(ROOM_RULES_UUID)?.components.get(RoomRulesComponent)
        ?? DEFAULT_ROOM_RULES;
}

/**
 * Applies a room's `roomRules` record: sets (or replaces) the rules
 * entity. Synchronous and a pure function of the record, so it is
 * idempotent under rollback.
 */
export function applyRoomRules(world: World, rules: RoomRules) {
    const copy: RoomRules = {
        limits: rules.limits, wormholes: rules.wormholes,
        pointDefense: rules.pointDefense, massTrick: rules.massTrick,
    };
    const existing = world.entities.get(ROOM_RULES_UUID);
    if (existing) {
        existing.components.set(RoomRulesComponent, copy);
        return;
    }
    world.entities.set(ROOM_RULES_UUID, new Entity(ROOM_RULES_UUID)
        .setName(ROOM_RULES_UUID)
        .addComponent(RoomRulesComponent, copy));
}

/** The environment overrides of the room rules (server.ts). */
export interface RoomRulesOverrides {
    /** NOVA_ROOM_LIMITS */
    limits?: string;
    /** NOVA_ROOM_WORMHOLES */
    wormholes?: string;
    /** NOVA_ROOM_POINT_DEFENSE */
    pointDefense?: string;
    /** NOVA_ROOM_MASS_TRICK */
    massTrick?: string;
}

/** One environment override: unset or empty means none; anything else
 * must name a value of the rule, or this throws. */
function parseOverride<A>(type: t.Type<A, A, unknown>, name: string,
    value: string | undefined): A | undefined {
    if (value === undefined || value === '') {
        return undefined;
    }
    const decoded = type.decode(value);
    if (isLeft(decoded)) {
        throw new Error(`${name} must be ${type.name}, not '${value}'`);
    }
    return decoded.right;
}

/**
 * Parses the server's room rules (server.json `roomRules`, merged over
 * the defaults). A missing or malformed value falls back to the default
 * for that rule (each rule read on its own, so one bad rule does not
 * reset another); an environment override (NOVA_ROOM_LIMITS,
 * NOVA_ROOM_WORMHOLES, NOVA_ROOM_POINT_DEFENSE, NOVA_ROOM_MASS_TRICK) wins
 * when set. Throws on
 * an override that names no value of its rule, so a typo in a
 * deployment's environment fails loudly instead of silently running the
 * default.
 */
export function parseRoomRules(settings: unknown,
    overrides: RoomRulesOverrides = {}): RoomRules {
    const rules: RoomRules = { ...DEFAULT_ROOM_RULES };
    const limits = t.partial({ limits: LimitsRuleType }).decode(settings);
    if (!isLeft(limits) && limits.right.limits !== undefined) {
        rules.limits = limits.right.limits;
    }
    const wormholes = t.partial({ wormholes: WormholesRuleType })
        .decode(settings);
    if (!isLeft(wormholes) && wormholes.right.wormholes !== undefined) {
        rules.wormholes = wormholes.right.wormholes;
    }
    const pointDefense = t.partial({ pointDefense: PointDefenseRuleType })
        .decode(settings);
    if (!isLeft(pointDefense)
        && pointDefense.right.pointDefense !== undefined) {
        rules.pointDefense = pointDefense.right.pointDefense;
    }
    const massTrick = t.partial({ massTrick: MassTrickRuleType })
        .decode(settings);
    if (!isLeft(massTrick) && massTrick.right.massTrick !== undefined) {
        rules.massTrick = massTrick.right.massTrick;
    }
    rules.limits = parseOverride(LimitsRuleType, 'NOVA_ROOM_LIMITS',
        overrides.limits) ?? rules.limits;
    rules.wormholes = parseOverride(WormholesRuleType, 'NOVA_ROOM_WORMHOLES',
        overrides.wormholes) ?? rules.wormholes;
    rules.pointDefense = parseOverride(PointDefenseRuleType,
        'NOVA_ROOM_POINT_DEFENSE', overrides.pointDefense)
        ?? rules.pointDefense;
    rules.massTrick = parseOverride(MassTrickRuleType, 'NOVA_ROOM_MASS_TRICK',
        overrides.massTrick) ?? rules.massTrick;
    return rules;
}

/** Registers the rules' wire codec. */
export const RoomRulesPlugin: Plugin = {
    name: 'RoomRulesPlugin',
    build(world) {
        world.resources.get(SerializerResource)?.addComponent(
            RoomRulesComponent, RoomRulesType);
    },
};
