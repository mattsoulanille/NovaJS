import { OutfitData } from 'novadatainterface/outfit_data';
import { WeaponData } from 'novadatainterface/weapon_data';
import { OutfitsState, WeaponsState } from '../ship/index.js';

/**
 * ============================================================================
 * Out of ammo: leave, or dock (shïp Flags2 0x0080)
 * ============================================================================
 *
 * EVN Bible, shïp Flags2 0x0080: "AI ships of this type will run away/dock
 * if out of ammo for all ammo-using weapons". 278 of the 288 stock hulls
 * set it.
 *
 * OUT OF AMMO is the Bible's sentence read literally: the ship mounts at
 * least one AMMO-USING weapon (wëap AmmoType 0-255: it draws from an oütf
 * `ammoFor` magazine), and EVERY such magazine is empty. Its other weapons
 * do not count either way: a gun, a beam or a fuel-powered weapon
 * (AmmoType -1000 and below) does not keep it in the fight, and a ship
 * with no ammo-using weapon is never out of ammo. Bays are left out:
 * a carrier's "ammo" is its fighters, which are out flying, not spent.
 *
 * MEASURED (reference "Bay fighters out of ammo (bayammo)",
 * docs/reference_experiments.md): the stock Fed Anaconda (2 Light
 * Blasters, 2 IR Missile launchers, 6 missiles) spent its 6 missiles on
 * the player and flew home to its carrier the moment the last was gone,
 * blasters and all, NPC carrier and player's carrier alike; with 30
 * rockets added it fought on with them after the missiles were gone and
 * went home only when those were spent too (ALL ammo-using weapons); the
 * same 6 missiles on a hull WITHOUT the flag never sent it home. And not
 * only fighters: W1's hostile red hull (5 missiles) with a gun turret added
 * flew off after its missiles, about 20 s in, and was out of the system
 * within a minute, gun and all.
 * Earlier, reference "W1 / C1 / H1 wave 15": a hostile AI 3 hull with the
 * flag whose ONLY weapon was a 5-round guided missile attacked the player
 * for about 20 s (its five shots), then flew straight off screen and was
 * never seen again in 330 s; a hull with only a gun stayed the whole run.
 * (Until bayammo the rule was read narrowly: every mounted weapon had to
 * draw from an empty magazine.)
 *
 * What the ship does about it: an NPC (npc_decision.ts) DEPARTS, the
 * ordinary jump-out, on its next think; a bay fighter
 * (escorts/escort_command_plugin.ts OutOfAmmoFighterSystem) flies home and
 * docks.
 *
 * Reads the synced weapon states, the synced outfit counts and the staged
 * weapon / outfit caches (the same reads WeaponsSystem makes when it
 * fires); no PRNG.
 */
export function outOfAmmo(weapons: WeaponsState,
    outfits: OutfitsState | undefined,
    weaponData: (id: string) => WeaponData | undefined,
    outfitData: (id: string) => OutfitData | undefined): boolean {
    if (!outfits) {
        return false;
    }
    let ammoWeapons = 0;
    for (const [id, state] of weapons) {
        if (state.count <= 0) {
            continue;
        }
        const data = weaponData(id);
        if (!data) {
            // Not staged: no verdict (the ship keeps its business).
            return false;
        }
        if (data.type === 'BayWeaponData') {
            continue;
        }
        const ammoType = data.ammoType;
        if (ammoType === 'unlimited' || ammoType[0] !== 'weapon') {
            continue;
        }
        ammoWeapons++;
        const supply = ammoType[1];
        for (const [outfitId, outfitState] of outfits) {
            if (outfitState.count > 0
                && outfitData(outfitId)?.ammoFor === supply) {
                return false;
            }
        }
    }
    return ammoWeapons > 0;
}
