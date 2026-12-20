import { OutfitData } from 'novadatainterface/outfit_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { OutfitsStateComponent } from './outfit_plugin.js';
import { refreshShipPhysics } from './ship_plugin.js';

/**
 * ============================================================================
 * EDITING A SHIP'S OUTFITS IN THE SIMULATION
 * ============================================================================
 *
 * A ship's weapons, physics and jamming, and its cloak, cloak scanner, IFF
 * and repair system, are all DERIVED from OutfitsStateComponent. Their
 * providers derive them anew only when that component is REASSIGNED; an edit
 * of the map in place reaches none of them. And all but the weapons and the
 * jamming are left out of snapshots (snapshot_policies.ts, 'skip'): a restore
 * derives them from the outfits as they are. So after an edit in place that
 * nobody follows up, every world that rolls back or joins has the new
 * capability, the server's archive, which never restores, has the old one,
 * and the digest does not see it until the player cloaks (stock mission
 * nova:612 gives an outfit in flight).
 *
 * So: whatever edits a ship's outfits in place calls {@link outfitsEdited}
 * right after. (Reassigning the component, or building a new ship, needs
 * nothing.) `staleDerivedComponents` (core/entity_deriver.ts) finds what one
 * has forgotten; specs run it on whole worlds.
 */

/** Grants what a ship merely holds or does not, however many are aboard, and
 * snapshots leave out. */
function givesCapability(outfit: OutfitData): boolean {
    return outfit.cloak.isCloak || outfit.cloakScanner.isCloakScanner
        || outfit.repairSystem || outfit.iff;
}

/**
 * `changes`: each outfit whose count was just changed in place, and by how
 * much.
 *
 * `rounds`: they are ammunition, spent, returned or plundered. Deriving the
 * weapons anew resets every weapon's reload, so a round more or less does it
 * only if it is the first or the last of an outfit that also gives a
 * capability (no stock one does). The weapons and the jamming then keep what
 * they were derived from, on every world alike: snapshots carry both.
 */
export function outfitsEdited(ship: Entity,
    gameData: SimulationGameDataInterface,
    changes: Iterable<readonly [string, number]>,
    { rounds = false }: { rounds?: boolean } = {}): void {
    const outfits = ship.components.get(OutfitsStateComponent);
    if (!outfits) {
        return;
    }
    const ids: string[] = [];
    for (const [id, delta] of changes) {
        ids.push(id);
        const outfit = gameData.data.Outfit.getCached(id);
        const now = outfits.get(id)?.count ?? 0;
        // (One that is not loaded: let the providers say so.)
        if (!outfit || (now > 0) !== (now - delta > 0) && givesCapability(outfit)
            || !rounds && (Object.keys(outfit.weapons).length > 0
                || outfit.ammoFor !== null
                || outfit.jamming.some(strength => strength !== 0))) {
            ship.components.set(OutfitsStateComponent, new Map(outfits));
            return;
        }
    }
    refreshShipPhysics(ship, gameData, ids);
}
