import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { ShipData } from 'novadatainterface/ship_data';
import { getDefaultProjectileWeaponData } from 'novadatainterface/weapon_data';

/** The fixture's gun (wëap) and the outfit that mounts it. */
export const INERT_GUN = 'test:inert-gun';
export const INERT_GUN_OUTFIT = 'test:inert-gun-outfit';

/**
 * `hull` with one INERT GUN mounted: a weapon that makes the ship ARMED
 * (npc/on_sight.ts's isArmed, so a warship of it hunts on sight and reads
 * red) and never fires.
 *
 * An unarmed warship hunts nobody on sight (reference "Unarmed on-sight
 * hostiles (unarmed)"), and the default test hull carries no weapon, so a
 * spec about a hunter needs this. The gun is a turret blind on every side
 * (front, sides and rear: combat/blind_spots.ts), which fireFromEntity
 * refuses on every bearing: no shot, no ammo, no entity, so arming a hull
 * changes nothing else a spec can see.
 *
 * Registers the gun and its outfit in `gameData` (idempotent).
 */
export function armTestHull<T extends ShipData>(gameData: MockGameData,
    hull: T): T {
    gameData.data.Weapon.map.set(INERT_GUN, {
        ...getDefaultProjectileWeaponData(),
        id: INERT_GUN, name: 'Inert Gun',
        guidance: 'turret',
        turretBlindSpots: { front: true, sides: true, rear: true },
    });
    gameData.data.Outfit.map.set(INERT_GUN_OUTFIT, {
        ...getDefaultOutfitData(),
        id: INERT_GUN_OUTFIT, name: 'Inert Gun',
        weapons: { [INERT_GUN]: 1 },
    });
    return { ...hull, outfits: { ...hull.outfits, [INERT_GUN_OUTFIT]: 1 } };
}
