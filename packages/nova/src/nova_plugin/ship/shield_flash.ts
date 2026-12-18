import * as t from 'io-ts';
import { GetEntity } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Time, TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { ShipData } from 'novadatainterface/ship_data';
import { Stat } from '../core/index.js';
import { SetControlledShipSystem } from '../player/index.js';
import { JunkUpkeepSystem } from './junk_upkeep.js';

/**
 * The shän ShieldImage: the shield bubble a ship shows when its shield
 * takes a hit. MEASURED (reference "The shän ShieldImage (wave 55)"):
 *
 *  - Every hit the shield takes part in lights it, whatever the weapon
 *    (bolt, beam, blast, ion) and whatever the damage, 0 included. A
 *    weapon that passes through shields doesn't, nor does a hit that takes
 *    the shield to 0 or finds it there.
 *  - It starts at the shield's remaining fraction, read after the hit, and
 *    loses 1/32 every 1/30 s (0.98 s from a full shield), so a weak
 *    shield's bubble is both dimmer and shorter.
 *  - A new hit starts it again (no stacking); a beam, hitting every tick,
 *    holds it.
 *  - The player's own ship shows it as NPCs do.
 *
 * WHY THIS IS SIMULATION STATE. The display can't derive it: a 0-damage hit
 * changes nothing else, and recharge hides small ones. A bridge event would
 * do for a lone pilot, but events of a tick that a rollback re-runs are
 * never sent again (SimulationBridgeHost), so in a room a hit that only the
 * corrected tick has would show no bubble and a mispredicted one would show
 * one. As state, the bubble is a pure function of the ship and the
 * simulation clock, and a correction corrects it.
 *
 * Only a ship whose shän HAS a shield image ever carries the component, for
 * the second the bubble lasts. No stock ship has one, so stock play writes
 * nothing.
 */
export const ShieldFlashType = t.type({
    /** Its strength as the hit landed, in 32nds (1-32). */
    level: t.number,
    /** Sim time (ms) of the hit. */
    since: t.number,
});
export type ShieldFlash = t.TypeOf<typeof ShieldFlashType>;
/** Always replaced, never mutated (snapshot policy 'share'). */
export const ShieldFlashComponent = new Component<ShieldFlash>('ShieldFlash');

/** A full-strength bubble's level; it loses one every 1/30 s. */
export const SHIELD_FLASH_LEVELS = 32;
const SHIELD_FLASH_STEP_MS = 1000 / 30;

/**
 * The bubble `ship` shows for a hit at `time` that its shield took and that
 * left it at `shield`, or undefined for none: the ship has no shield image,
 * the shield is down, or what is left of it rounds to nothing.
 */
export function shieldFlashOf(ship: ShipData | undefined, shield: Stat,
    time: Time): ShieldFlash | undefined {
    if (!ship?.animation?.images.shieldImage
        || !(shield.current > 0) || !(shield.max > 0)) {
        return undefined;
    }
    const level = Math.min(SHIELD_FLASH_LEVELS,
        Math.round(SHIELD_FLASH_LEVELS * shield.current / shield.max));
    return level > 0 ? { level, since: time.time } : undefined;
}

/** What is left of `flash` at sim time `now`, in 32nds: 0 when it is over
 * (or was lit on another system's clock, still ahead of this one). */
export function shieldFlashLevel(flash: ShieldFlash, now: number): number {
    const age = now - flash.since;
    if (age < 0) {
        return 0;
    }
    // The epsilon keeps a step due exactly now from waiting a tick on the
    // accumulated clock's rounding.
    return Math.max(0, flash.level
        - Math.floor(age / SHIELD_FLASH_STEP_MS + 1e-6));
}

/**
 * Takes a spent bubble off its ship, so a ship is left as it was before the
 * hit, and one carried into a system with another clock can't light up
 * again when that clock reaches the old hit's time.
 */
export const ShieldFlashEndSystem = new System({
    name: 'ShieldFlashEndSystem',
    args: [ShieldFlashComponent, TimeResource, GetEntity] as const,
    step(flash, time, { components }) {
        if (shieldFlashLevel(flash, time.time) <= 0) {
            components.delete(ShieldFlashComponent);
        }
    },
    // #237 pins (shared: *): after every hit of the tick and the chain's
    // final system, as JunkUpkeepSystem is, and before that one.
    after: [TimeSystem, SetControlledShipSystem],
    before: [JunkUpkeepSystem],
});
