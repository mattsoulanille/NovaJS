import { Component } from 'nova_ecs/component';

/**
 * Present on a ship from the moment its armor reaches zero
 * (ShipZeroArmorSystem, death_plugin.ts) until its death is handled
 * (ExplodingClearedSystem): the shïp DeathDelay "disintegrating" sequence.
 * The value is the sim time (ms) the final explosion is due.
 *
 * A ship carrying it is DYING, and a dying ship gets nothing back: no
 * self-repair, no outside repair, no un-disabling, and no shield, armor or
 * fuel regeneration (ShipDisableSystem, the health recharges, the hail
 * assist, the boarding gate). Only the death itself ends it: an NPC is
 * removed, a player respawns at full armor (PlayerDeathSystem).
 *
 * It lives in this leaf module (no plugin imports) so health_plugin.ts,
 * which death_plugin.ts imports, can read it without a cycle; death_plugin
 * re-exports it.
 */
export const ExplodingComponent =
    new Component<number>('ShipExplodingComponent');
