/** (Until the TypeScript of 0b6bd919, which knows a weapon that it is loading. Kept for a bench that is run against an older one.)
 * A SimulationGameData made with a seed asks for a weapon's submunitions each time that it is asked for the weapon, and doesn't come to an end for a weapon that is its own submunition:
 * WeaponGettable.get knows a weapon only by its load. So the seed's weapons are given as loaded. What they say stays the same. */
export function weaponsLoaded(gameData, seed) {
    for (const [id, weapon] of Object.entries(seed.data.Weapon ?? {})) gameData.data.Weapon.data[id] ??= Promise.resolve(weapon);
    return gameData;
}
