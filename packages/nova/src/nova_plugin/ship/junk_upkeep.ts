import { JunkData } from 'novadatainterface/junk_data';
import { Entities, UUID } from 'nova_ecs/arg_types';
import { Plugin } from 'nova_ecs/plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { SimulationGameDataResource } from '../core/index.js';
import {
    ControlledByComponent, SetControlledShipSystem,
} from '../player/index.js';
import { CargoComponent } from './cargo_plugin.js';
import {
    addToFlightFleet, FlightFleet, flightFleet, removeFromFlightFleet,
} from './fleet_holds.js';
import { poolGoods } from './fleet_pool.js';
import { ShipPhysicsComponent } from './ship_plugin.js';

/**
 * ============================================================================
 * jünk that multiplies or perishes in the hold (jünk Flags 0x0001 / 0x0002)
 * ============================================================================
 *
 * The Bible's jünk Flags: "0x0001 Tribbles flag - When in your cargo bay,
 * the commodity multiplies like tribbles. 0x0002 Perishable - When in your
 * cargo bay, the commodity gradually decays away." ARPIA's Gwaark Bacteria
 * (jünk arpia:151) is the only jünk in the installed data with either bit
 * (0x0001); NovaJS parsed both bits and never acted on them.
 *
 * MEASURED (reference "jünk that multiplies or perishes (Gwaark Bacteria),
 * gwaark", 2026-11-29: run-only jünk 205-210 carrying each flag, a stock
 * Cambrian (3500 t) at Earth, pulled pilots, the player-info Cargo page and a
 * 30 fps recording of the status bar's Free: readout):
 *
 *  - It runs on FLIGHT TIME, not the calendar. Every land/leave cycle (a day,
 *    about 7 s in space) added 2 t; 65 s idle in space added 17 t with no day
 *    passing; a 3-day hyperspace jump added nothing beyond its seconds of
 *    flight. Landed, nothing changes. The map (which pauses the game) stopped
 *    the clock: the step due under it came 13 frames after it closed.
 *  - ONE TON per step and per jünk type, whatever the amount: 1000 t and 10 t
 *    of tribbles gained exactly the same (+4, +18, +2) over the same spells;
 *    1000 t and 10 t of perishables lost the same. A perishable reaching 0 is
 *    gone from the hold.
 *  - THE CADENCE (recording gw_d, 100 t of tribbles alone, Free: read every
 *    frame for 160 s): a step every 139.8 frames = 4.66 s (19 intervals of
 *    134-149 frames), and every FOURTH of them is followed 12-15 frames
 *    (~0.48 s) later by an extra one, i.e. 5 t per 18.6 s, 3.73 s a ton on
 *    average. The jump neither added nor skipped a step.
 *  - A jünk with BOTH bits (0x0003) stayed exactly where it was.
 *  - Growth stops at a FULL hold, nothing overflows (3495 t in 3500: 3499,
 *    3500, 3500, 3500).
 *
 * NOT MODELLED: Enter Ship (title screen -> space) added 3 t in the very
 * first three frames of flight, twice out of two (1000 -> 1003 + 1 step by
 * 5.5 s; 100 -> 97 Free at frame 3 of flight); a Leave from a spaceport
 * showed no such burst. NovaJS steps on its own clock from the moment the
 * ship is in a world, so it is left out. The phase of the clock is NovaJS's
 * world time (the original's started at the launch: its first step came
 * 4.6 s after Enter Ship).
 *
 * WHOSE HOLD: a player's FLEET, the original's one pool (fleet_pool.ts): a
 * tribble ton joins it escorts first, as booty or scooped debris does
 * (fleet_holds.ts addToFlightFleet), a perished ton leaves by the pool's
 * drain order (removeFromFlightFleet). NPC holds are not stepped: the Bible
 * speaks of "your cargo bay", and an NPC's cargo is never shown.
 *
 * DETERMINISM: the steps fall on fixed points of the simulation clock
 * (TimeResource is fixed-step and synced), holds are walked in uuid order and
 * keys in sorted order (fleet_pool.ts), and the jünk data comes from the
 * cache every peer staged at world genesis (make_system.ts stages every
 * jünk). No PRNG.
 */

/** The regular step's period: 139.8 frames of the 30 fps recording. */
export const JUNK_UPKEEP_INTERVAL_MS = 4660;
/** Every this many regular steps, an extra one follows... */
export const JUNK_UPKEEP_EXTRA_EVERY = 4;
/** ...this long after it (12-15 frames of the recording). */
export const JUNK_UPKEEP_EXTRA_DELAY_MS = 480;

/** What the upkeep reads of a jünk: its two flags. */
export type JunkFlags = Pick<JunkData, 'multiplies' | 'decays'>;

/** The jünk id of a cargo key ("junk:arpia:151" -> "arpia:151"). */
export function junkIdOfCargoKey(key: string): string | undefined {
    return key.startsWith('junk:') ? key.slice('junk:'.length) : undefined;
}

/** The multiples of `period` (offset by `offset`) in (previous, now]. */
function crossings(previous: number, now: number, period: number,
    offset = 0): number {
    return Math.max(0, Math.floor((now - offset) / period)
        - Math.floor((previous - offset) / period));
}

/**
 * How many upkeep steps fall in the tick that moved the clock from
 * `previous` to `now` (ms): the regular steps at the multiples of
 * {@link JUNK_UPKEEP_INTERVAL_MS}, plus the extra one
 * {@link JUNK_UPKEEP_EXTRA_DELAY_MS} after every
 * {@link JUNK_UPKEEP_EXTRA_EVERY}th of them.
 */
export function junkUpkeepSteps(previous: number, now: number): number {
    if (now <= previous) {
        return 0;
    }
    const period = JUNK_UPKEEP_INTERVAL_MS;
    // The clock starts at 0, where no regular step falls (only crossings
    // count), so neither does an extra step after it: the extras' series is
    // clamped to start at its own first point.
    const delay = JUNK_UPKEEP_EXTRA_DELAY_MS;
    return crossings(previous, now, period)
        + crossings(Math.max(previous, delay), Math.max(now, delay),
            period * JUNK_UPKEEP_EXTRA_EVERY, delay);
}

/**
 * One upkeep step over `fleet`: each Tribbles jünk aboard gains a ton (if
 * the fleet has a ton free), each Perishable loses one; one with both bits,
 * or neither, is left alone. Keys in sorted order. Returns whether anything
 * changed.
 */
export function junkUpkeepStep(fleet: FlightFleet,
    getJunk: (id: string) => JunkFlags | undefined): boolean {
    let changed = false;
    const goods = poolGoods(fleet.ship, fleet.escorts);
    for (const key of [...goods.keys()].sort()) {
        const id = junkIdOfCargoKey(key);
        if (id === undefined || (goods.get(key) ?? 0) <= 0) {
            continue;
        }
        const junk = getJunk(id);
        if (!junk || junk.multiplies === junk.decays) {
            continue;
        }
        if (junk.multiplies) {
            changed = addToFlightFleet(fleet, key, 1) > 0 || changed;
        } else {
            changed = removeFromFlightFleet(fleet, key, 1) > 0 || changed;
        }
    }
    return changed;
}

/**
 * Steps every player's fleet hold on the period's multiples. Runs per
 * player ship (ControlledBy: every peer's, synced), after the clock moves.
 */
export const JunkUpkeepSystem = new System({
    name: 'JunkUpkeepSystem',
    args: [TimeResource, CargoComponent, ControlledByComponent,
        ShipPhysicsComponent, SimulationGameDataResource, Entities,
        UUID] as const,
    step(time, cargo, _controlledBy, physics, gameData, entities, uuid) {
        const steps = junkUpkeepSteps(time.time - time.delta_ms, time.time);
        if (steps <= 0) {
            return;
        }
        const fleet = flightFleet(entities, id => entities.get(id), uuid)
            ?? { ship: { capacity: physics.freeCargo, cargo }, escorts: [] };
        const getJunk = (id: string) => gameData.data.Junk.getCached(id);
        for (let i = 0; i < steps; i++) {
            junkUpkeepStep(fleet, getJunk);
        }
    },
    // It reaches every hold of the fleet through Entities ('shared: *'), so
    // it declares its place: last in the tick, after the chain's final
    // system (combat's BeamDamageSystem pins itself before
    // SetControlledShipSystem), so every cargo change made this tick —
    // booty, scooped debris, an escort leaving — is in before it steps.
    after: [TimeSystem, SetControlledShipSystem],
});

export const JunkUpkeepPlugin: Plugin = {
    name: 'JunkUpkeepPlugin',
    build(world) {
        world.addSystem(JunkUpkeepSystem);
    },
};
