import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import {
    clearCarriedAggression, clearCarriedAggressionForTransition,
} from '../combat/index.js';
import { clearPlunderRecord, CloakActiveComponent, DisabledComponent } from '../ship/index.js';
import {
    ChooseRandomTargetComponent, clearContrabandScan,
    ContrabandScannedComponent, FormationComponent, NpcComponent,
} from '../npc/index.js';
import {
    endPlanetBribes, HyperspaceArrivalComponent, JumpComponent,
    PlanetTargetComponent, StellarHaggleComponent, SystemVisitComponent,
} from '../travel/index.js';
import { SentHailComponent } from '../encounters/index.js';
import { AutopilotComponent } from '../player/index.js';
import {
    TargetComponent, WeaponsState, WeaponsStateComponent,
} from '../ship/index.js';

/**
 * ============================================================================
 * Preparing carried entities for a FRESH WORLD
 * ============================================================================
 *
 * The player and its escorts leave a system as serialized entities and are
 * re-inserted, by the client, into a world that was built from scratch.
 * Every uuid they carry that names something OTHER than themselves was
 * minted in the world they left, and means nothing in the one they are
 * entering — or worse, means something ELSE. Until issue #32 the sim's
 * IdFactory restarted at 0 in every world, so the `npc:7` a player was
 * targeting at departure was, on arrival, whatever the seventh spawn of the
 * destination happened to be: the player dropped out of hyperspace with a
 * reticle already on a random ship. make_system.ts now prefixes every sim-
 * minted id with its system id so aliasing is impossible, and THIS gate
 * clears the references anyway, because a reticle on a ship that no longer
 * exists is still wrong.
 *
 * WHAT THE ORIGINAL DOES. Targeting does not survive a jump: the target
 * display is blank on arrival, exactly as it is on lift-off after a landing
 * (browser.ts's clearTargetsOnLanding is the landing half of the same rule).
 * The stellar selection goes with it — it named a planet of the system left.
 *
 * ON THE ESCORTS: an escort's `TargetComponent.target` and its NPC brain's
 * `aggressor` / `boardTarget` / `pacifiedFrom` are cleared when they name
 * something OUTSIDE the batch that is crossing with it. A reference INTO the
 * batch (a fighter targeting its own carrier's target is unusual, but a
 * carrier and its wing do cross together) is left for prepareCarriedEscorts
 * to remap onto the batch's fresh uuids, as it always has. The plunder
 * record is cleared with the same call the jump sweep uses
 * (clearPlunderRecord): a jump is a life-segment boundary by Matthew's
 * ruling, and a `boarder` naming the pre-save player would otherwise ride a
 * restored prize forever.
 *
 * Runs at the ONE point where the batch is final (browser.ts's enterSystem,
 * where a restored save's escorts have just been pushed onto it), together
 * with the aggression clear that already lived there. A LANDING is not a
 * fresh world and does not come through here.
 */

/** The uuid-bearing NPC-brain fields that name another ship. */
const NPC_REFERENCE_FIELDS =
    ['aggressor', 'boardTarget', 'pacifiedFrom', 'scanTarget', 'scanSatOn',
        'scanLast'] as const;

/**
 * Drops every reference on `entity` that names an entity outside `live`
 * — the set of uuids that will exist in the destination world alongside
 * it (the player and the rest of its batch, by their PRE-remap uuids).
 */
export function clearStaleReferences(entity: Entity,
    live: ReadonlySet<string>): void {
    const target = entity.components.get(TargetComponent);
    if (target?.target !== undefined && !live.has(target.target)) {
        entity.components.set(TargetComponent, { target: undefined });
    }
    const npc = entity.components.get(NpcComponent);
    if (npc) {
        let changed = false;
        const next = { ...npc };
        for (const field of NPC_REFERENCE_FIELDS) {
            const named = npc[field];
            if (named !== undefined && !live.has(named)) {
                delete next[field];
                changed = true;
            }
        }
        // The plunder dock timer belongs to the board run (NpcState
        // `boardUntil`: "dropped with `boardTarget`"); left behind, the
        // next run would dock against the old one's deadline.
        if (next.boardTarget === undefined && next.boardUntil !== undefined) {
            delete next.boardUntil;
            changed = true;
        }
        if (changed) {
            entity.components.set(NpcComponent, next);
        }
    }
    clearPlunderRecord(entity);
}

/**
 * The player's own targeting: both reticles go, unconditionally. Nothing
 * a player could be targeting crosses a system boundary with it — its
 * escorts do, but the reticle on one of them is not worth keeping when the
 * original blanks the display on every arrival. The landing autopilot
 * goes with the stellar selection: it named a stellar of the system left
 * (travel/autopilot_plugin.ts), and entering another system ends it.
 */
export function clearPlayerTargetsForTransition(player: Entity): void {
    if (player.components.has(TargetComponent)) {
        player.components.set(TargetComponent, { target: undefined });
    }
    if (player.components.has(PlanetTargetComponent)) {
        player.components.set(PlanetTargetComponent, { target: undefined });
    }
    player.components.delete(AutopilotComponent);
}

/**
 * The system-visit ordinal after a crossing: one more, wrapping inside the
 * safe integers (it only ever seeds a hash, so a wrap is harmless).
 */
export function nextSystemVisit(visit: number | undefined): number {
    const current = Number.isSafeInteger(visit) ? visit! : 0;
    return current >= Number.MAX_SAFE_INTEGER ? 0 : current + 1;
}

/**
 * Forgets when each of `entity`'s weapons last fired (WeaponState
 * `lastFired`): that is a time on the CLOCK OF THE WORLD LEFT, and every
 * world keeps its own — a room's simulation clock starts at zero when the
 * room does, so the system entered is usually younger than the one left.
 *
 * The bug it was (Matthew, multiplayer: a player "bought summer bloom
 * point defense, and it seems to be constantly playing the firing sound
 * for them (but not right when they first bought it). Also, when they
 * entered a system I was in, I heard the sound, too"): the Summer Bloom
 * PD beam (Advanced Vell-os Beams wëap 380) loops its sound (snd 233), and
 * the display wants a point-defense weapon's loop while `simTime -
 * lastFired` is inside its loop window (display/looping_sounds.ts). In
 * the headless reproduction its last real shot was stamped 60.4 s on
 * Sol's clock; carried into Tichel, where an observer's room read 21.3 s,
 * that difference was NEGATIVE — "inside the window" — and both clients
 * looped snd 233 with no beam until Tichel's clock passed the stamp. Then
 * the owner jumped on, alone, into an empty system (clock 0.4 s), and it
 * rang again: after every jump into a younger system, until the PD next
 * fired. No shot, no beam, just the loop.
 *
 * Nothing in the simulation reads the field (the reload clock is the
 * per-weapon local state, which is rebuilt in the new world anyway); it
 * says "a shot really left at this time", and no shot has left in a world
 * that has not started yet. Set, never mutated: the map may be shared
 * with a snapshot (snapshot_policies clones it per weapon).
 */
export function forgetShotTimesForTransition(entity: Entity): void {
    const weapons = entity.components.get(WeaponsStateComponent);
    if (!weapons) {
        return;
    }
    let changed = false;
    const next: WeaponsState = new Map();
    for (const [id, state] of weapons) {
        if (state.lastFired === undefined) {
            next.set(id, state);
            continue;
        }
        const { lastFired: _, ...rest } = state;
        next.set(id, rest);
        changed = true;
    }
    if (changed) {
        entity.components.set(WeaponsStateComponent, next);
    }
}

/**
 * ============================================================================
 * THE CARRIED CLOCK: timers that cross into a fresh world
 * ============================================================================
 *
 * Every world keeps its own simulation clock, starting at zero when its
 * room opens, so the system a ship jumps into is usually YOUNGER than the
 * one it left (and sometimes older). A sim-time stamp on a carried entity
 * is a time on the clock of the world LEFT: read on the new clock, a
 * deadline in the past lies in the future (stuck until the new clock
 * catches up — a disabled escort's self-repair hours away, a bribed ship
 * that never leaves) and a "since" stamp reads as not yet having
 * happened (the Summer Bloom PD loop, the hail a player sent an hour ago
 * replayed to a player in the destination).
 *
 * The fix carries each timer's REMAINING DURATION: a stamp `t` taken on
 * the old clock, which read `leftAt` when the entity left, becomes
 * `t - leftAt + now` on the new clock, at the tick the entity goes in.
 * It takes two halves, because nobody holds both clocks at once:
 *  - the CLIENT knows the old clock (the departed world's mirrored sim
 *    time) and stamps it on every carried entity at THE GATE below, as
 *    the CarriedClock marker, once (a batch re-prepared after a failed
 *    or held transition keeps its first stamp: its timers are still on
 *    that clock);
 *  - the SIMULATION knows the new one, and rebases the entity as its
 *    addEntity record is applied (simulation_input.ts), dropping the
 *    marker before the entity enters the world. Every peer applies the
 *    same record at the same tick, so every peer computes the same
 *    times. The record itself is not touched (it is applied from a
 *    private copy).
 * Time spent in hyperspace, on a gate map, or between worlds after a
 * failed transition does not run the timers down; the entity was in no
 * world. The old clock is the mirror's as the client starts the
 * transition, which can be a little after a ship actually left (an
 * escort that jumped first, a date advance in between): the remaining
 * durations come out that much SHORTER, never longer.
 *
 * AN UNKNOWN OLD CLOCK — a restored save's escorts (written by another
 * session, against a world that is gone) — is stamped with no `leftAt`,
 * and every timer on it is treated as long LAPSED: deadlines are due,
 * "since" stamps lie CARRIED_CLOCK_LAPSED_MS in the past.
 *
 * A landing is NOT a crossing: the player lifts off back into the same
 * world, whose clock kept running, and nothing is stamped (unless the room
 * was replaced meanwhile: leaveRestartedRoom). A catch-up
 * baseline into another room is that room's own world, on its own clock.
 *
 * THE FIELDS (every serializer-registered sim-time stamp that can ride a
 * carried ship; see CARRIED_CLOCK_FIELDS). Dropped, not rebased, at the
 * gate itself: WeaponState `lastFired` (forgetShotTimesForTransition),
 * the aggression table's `at`s (the whole table goes), the player's
 * ContrabandScanned `at`, PlanetTarget `clearedUntil` and StellarBribes
 * (the visit's state ends with the crossing). Never on a carried entity:
 * AsteroidField `nextRespawn`, Debris `expires`, DefenseFleet
 * `nextLaunch`, NpcSpawner `nextSpawn`, ReinforcementCall `arriveAt`,
 * WormholeWindow `until`, ProjectileFireTime (world, planet and shot
 * entities). Not sim time at all: CronStates, ReinforcementCalls,
 * Missions (calendar days), BayFighter `launchCoast` (a duration).
 */
export const CarriedClockType = t.partial({
    /** The old world's sim time (ms) when the entity left it. Absent:
     * unknown (a restored save's escort). */
    leftAt: t.number,
});
export type CarriedClock = t.TypeOf<typeof CarriedClockType>;
/**
 * Marks an entity whose sim-time stamps are on another world's clock.
 * Lives only on a carried entity between worlds and inside the addEntity
 * record that inserts it: the simulation removes it as it rebases
 * (rebaseCarriedClock), so no world ever holds it.
 */
export const CarriedClockComponent =
    new Component<CarriedClock>('CarriedClock');

/** How long ago an unknown old clock's timers are taken to have run out. */
export const CARRIED_CLOCK_LAPSED_MS = 60 * 60 * 1000;

/**
 * A stamp at least this far from zero is a "never" sentinel, not a time
 * (missions/mission_ship_spawn.ts's MISSION_SHIP_NO_DEPART_MS is 1e15),
 * and is carried as it is. Sim clocks stay far below it (1e12 ms is 31
 * years).
 */
const CLOCK_SENTINEL_MS = 1e12;

type Retime = (time: number) => number;

/** The keys of T whose values are (optionally) numbers. */
type TimeKeys<T> = {
    [K in keyof T]-?: Exclude<T[K], undefined> extends number | null
        ? K : never
}[keyof T];

/**
 * Rebases the listed sim-time fields of `component`, when the entity has
 * it. Sets a new value (never edits the old one in place); a field that
 * is absent (or null: DisabledState `repairAt`, never) is left alone.
 */
function retimeFields<T extends object>(component: Component<T>,
    fields: readonly TimeKeys<T>[]): (entity: Entity, retime: Retime) => void {
    return (entity, retime) => {
        const value = entity.components.get(component);
        if (value === undefined) {
            return;
        }
        let next: T | undefined;
        for (const field of fields) {
            const time = value[field];
            if (typeof time === 'number') {
                next ??= { ...value };
                (next as Record<TimeKeys<T>, unknown>)[field] = retime(time);
            }
        }
        if (next) {
            entity.components.set(component, next);
        }
    };
}

/**
 * Every sim-time stamp that survives THE GATE on a carried ship, and so
 * is rebased onto the new clock. What each does wrong on the old clock
 * in a younger world (an older one inverts it):
 *  - NpcState: `until` (a dwell ends late), `nextDecision` (the ship
 *    stops thinking), `departAt` (a released escort, or a bribed or
 *    plundering ship, never leaves), `boardUntil` (a plunderer sits on
 *    its prize), `aggressorSince` (allied defenders never join),
 *    `damageLoadAt` (the damage load never drains: a retreat-flagged
 *    warship keeps retreating), `retreatSince`, `distressAt` (no
 *    distress call until the clock catches up), `cloakSwitchAt` (an
 *    escort's cloak follows its leader's late, npc/escort_cloak.ts). A
 *    player's escort
 *    thinks with the escort-command brain, not this one, but a captured
 *    prize carries its whole NPC past, and a released escort thinks
 *    with it again.
 *  - CloakActive `since`: a pilot who cloaked just before landing (and so
 *    takes off cloaked, ship/cloak_plugin.ts cloakBlocksPilot) would read
 *    as still inside the engage window, or a just-decloaked one as still
 *    blocked, until the clock caught up.
 *  - DisabledState `repairAt`: a disabled escort retried from the lost
 *    roster (fleet_ledger.ts) self-repairs late.
 *  - SentHail `at`: the sender's last player hail reads as fresh, and a
 *    player in the destination it was addressed to sees it again
 *    (display/status_message_plugin.ts PLAYER_HAIL_FRESH_MS).
 *  - ChooseRandomTarget `nextTime` (the debug NPC's re-roll),
 *    Formation `dockAt` (rebuilt on an escort's carry anyway),
 *    JumpSequence `stageStart` / `departAt` (the arriving stage reads
 *    neither), HyperspaceArrival `at` (read for presence only) and an
 *    escort's ContrabandScanned `at` / PlanetTarget `clearedUntil`
 *    (normally never set on an escort): no wrong behaviour today, but a
 *    sim-time stamp all the same, kept right for the next reader.
 */
const CARRIED_CLOCK_FIELDS: ReadonlyArray<
    (entity: Entity, retime: Retime) => void> = [
    retimeFields(NpcComponent, ['until', 'nextDecision', 'aggressorSince',
        'departAt', 'boardUntil', 'damageLoadAt', 'retreatSince',
        'distressAt', 'cloakSwitchAt']),
    retimeFields(DisabledComponent, ['repairAt']),
    retimeFields(SentHailComponent, ['at']),
    retimeFields(ChooseRandomTargetComponent, ['nextTime']),
    retimeFields(FormationComponent, ['dockAt']),
    retimeFields(JumpComponent, ['stageStart', 'departAt']),
    retimeFields(HyperspaceArrivalComponent, ['at']),
    retimeFields(ContrabandScannedComponent, ['at']),
    retimeFields(PlanetTargetComponent, ['clearedUntil']),
    retimeFields(CloakActiveComponent, ['since']),
];

/**
 * The client half: records that `entity`'s stamps are on a clock that
 * read `leftAt` (undefined: unknown) as it left its world. An entity
 * already stamped keeps its first stamp — its timers have not been
 * rebased since (only the simulation's copy is), so they are still on
 * that clock.
 */
export function stampCarriedClock(entity: Entity,
    leftAt: number | undefined): void {
    if (entity.components.has(CarriedClockComponent)) {
        return;
    }
    entity.components.set(CarriedClockComponent,
        leftAt !== undefined && Number.isFinite(leftAt) ? { leftAt } : {});
}

/**
 * The simulation half, run as an addEntity record is applied (on the
 * record's private copy): moves every stamp in CARRIED_CLOCK_FIELDS from
 * the old clock to `now`, keeping its remaining duration, and drops the
 * marker. An entity with no marker (a lift-off, a hire, a mission ship)
 * is left exactly as it is.
 */
export function rebaseCarriedClock(entity: Entity, now: number): void {
    const clock = entity.components.get(CarriedClockComponent);
    if (clock === undefined) {
        return;
    }
    entity.components.delete(CarriedClockComponent);
    const { leftAt } = clock;
    const shift = (time: number) => leftAt !== undefined
        ? time - leftAt + now
        : now - CARRIED_CLOCK_LAPSED_MS;
    const retime: Retime = time =>
        !Number.isFinite(time) || Math.abs(time) >= CLOCK_SENTINEL_MS
            ? time : shift(time);
    for (const fields of CARRIED_CLOCK_FIELDS) {
        fields(entity, retime);
    }
}

/**
 * What a ship may not take along when its room is replaced by another of
 * the SAME system: the server restarted, or the room emptied and opened
 * again, while the ship was out of it (#501). No crossing (the visit, its
 * haggles and the scan stand), but a new clock and new ships: the grudges,
 * shot times and paid planet bribes go, as THE GATE below drops them (all
 * are times on the old clock), and the other timers are stamped to go on.
 */
export function leaveRestartedRoom(entity: Entity,
    leftAt: number | undefined): void {
    clearCarriedAggression(entity);
    forgetShotTimesForTransition(entity);
    endPlanetBribes(entity);
    stampCarriedClock(entity, leftAt);
}

/**
 * Registers the marker with the serializer, so it rides the addEntity
 * record (and the wire schema types it).
 */
export const CarriedClockPlugin: Plugin = {
    name: 'CarriedClockPlugin',
    build(world) {
        world.resources.get(SerializerResource)
            ?.addComponent(CarriedClockComponent, CarriedClockType);
    },
};

/**
 * THE GATE for everything crossing into a fresh world: the aggression
 * tables (aggression.ts), the player's reticles, the player's
 * scanned-this-visit marker (npc/contraband_target.ts), the player's
 * planet bribe haggles (travel/planet_plugin.ts's StellarHaggle) and
 * system-visit ordinal (its SystemVisit), every carried ship's last-shot
 * times (forgetShotTimesForTransition) and the clock its other timers
 * are on (stampCarriedClock, from `leftAt`: the departed world's sim
 * time, undefined when there was none), and every escort's out-of-batch
 * references.
 */
export function prepareCarriedEntitiesForFreshWorld(player: Entity,
    playerUuid: string,
    escorts: Iterable<{ uuid: string, entity: Entity }>,
    leftAt?: number): void {
    const batch = [...escorts];
    clearCarriedAggressionForTransition(player, batch);
    clearPlayerTargetsForTransition(player);
    // A new system is a new visit: the pilot may be scanned for
    // contraband again (npc/contraband_target.ts's marker).
    clearContrabandScan(player);
    // ...and every planet's bribe haggle starts afresh: a withdrawal (or a
    // counter) lasts the system visit, landings included, and ends with the
    // crossing (reference "R7 planet bribe withdrawal, wave 29": a jump out
    // and back ended it; travel/planet_plugin.ts's StellarHaggleComponent).
    player.components.delete(StellarHaggleComponent);
    // ...and a paid planet bribe ends with the visit (reference "How long
    // an accepted planet bribe lasts (R8), wave 41"; a landing ends it
    // too, encounters/boarding_plugin.ts).
    endPlanetBribes(player);
    // ...and it is a new VISIT, by which a planet's fresh bribe refusal is
    // drawn (reference "R7 planet bribe withdrawal, wave 30": a fresh
    // refusal held through re-hails and a landing a day later; GUESS that
    // the crossing ends it like the withdrawal). Set, never mutated.
    player.components.set(SystemVisitComponent,
        nextSystemVisit(player.components.get(SystemVisitComponent)));
    forgetShotTimesForTransition(player);
    stampCarriedClock(player, leftAt);
    const live = new Set<string>([playerUuid, ...batch.map(e => e.uuid)]);
    for (const escort of batch) {
        clearStaleReferences(escort.entity, live);
        forgetShotTimesForTransition(escort.entity);
        stampCarriedClock(escort.entity, leftAt);
    }
}
