import { OutfitData } from 'novadatainterface/outfit_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    OutfitsStateComponent, ShipPhysicsComponent, WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import {
    DISCOVERY_LANDED, MapOutfitSystem, mapOutfitSystems, SystemAdjacency, defaultDiscoveryStore,
    DiscoveryStore,
} from '../nova_plugin/player/index.js';
import { systemIsInhabited } from '../nova_plugin/core/index.js';
import { MissionUniverse } from './mission_universe.js';

/**
 * oütf ModType 16 "map" items, and the two ways the original hands them out.
 *
 * WHAT A MAP TEACHES. "This map will automatically update your ship's
 * computer with information about the location AND CONTENTS of the systems
 * surrounding this one" (the stock dësc of oütf nova:204/433/434). Contents
 * is everything, so a mapped system goes straight to discovery level 2 —
 * ports, services and traded goods included, exactly as if the player had
 * landed there. That is what makes a 1000 cr map worth buying.
 *
 * THE SIX STOCK MAPS, with their ModVals:
 *   nova:204  "Map; Sol/Kel'ar Iy only"    1    1000 cr, SpecialTech 80
 *   nova:237  "Map"                        3    1000 cr, TechLevel 999
 *   nova:272  "Dr Ralph's Exploration Map" 10   0 cr, TechLevel 9999 (dev)
 *   nova:342  "Area Map - Vell-os"         2    0 cr, never purchasable
 *   nova:433  "Map; Fed/Pol"               2    1000 cr, SpecialTech 81
 *   nova:434  "Map; Reb/Pir/Aur"           3    1000 cr, SpecialTech 82
 *
 * BUYING ONE IS A ONE-SHOT. The outfitter applies the map from the system
 * the player is docked in and then takes the item back off the ship
 * (outfitter.ts applyBuy): a map is information, not equipment, and the
 * original's own data says so — every purchasable map is Max 1, and shïp
 * DefaultItems explicitly may not include "fake IDs, maps, etc." (Bible
 * :2548).
 *
 * A GRANTED MAP IS A ONE-SHOT TOO, applied where the player is when it is
 * granted (reference "Kept map outfits (toposense)", measured on a
 * run-only copy of ARPIA's Topographic Sensor): a set string's `Gxxx` of a
 * ModType 16 item explores the map's reach around the player's system at
 * that moment, and the item never stays aboard — neither the OnPurchase
 * grant nor the daily crön grants left one in the pilot's outfits. That is
 * how both "topographic" outfits work:
 *   - stock Vell-os "Topographic Sense" (oütf nova:251) sets bit 450 on
 *     purchase (mïsn nova:130 sets it too); bit 450 enables crön nova:381
 *     (Random 100, Duration 0, both holdoffs 0), whose OnEnd `G342` grants
 *     nova:342 "Area Map - Vell-os" (radius 2) every day;
 *   - ARPIA's "Topographic Sensor" (arpia:455) has OnPurchase `b972 G492`
 *     and OnSell `!b972`; bit 972 enables crön arpia:388 (the same shape),
 *     OnEnd `g492`: arpia:492 "Arpia Area Map;map", radius 2.
 * A jump passes at least one day, and the day's grant is applied around
 * the ARRIVAL system: two jumps along a comb mapped the spur beside each
 * arrival and not the one beside the departure. So the pilot's ability
 * maps two jumps around wherever they arrive, which is what both powers
 * are for. Selling ARPIA's sensor clears its bit and the crön stops.
 *
 * In NovaJS the grants of a jump's days land on the ship while it is
 * between simulations (client/transit.ts), and the grants of a landing
 * (its day, an outfit's OnPurchase, a mission's set strings) on the docked
 * ship, so every map aboard is SETTLED — applied and taken off — just
 * before the ship goes back into a world: at the system entry, from the
 * system entered, and at the lift-off, from the system lifted off in
 * (settleCarriedMapOutfits; client/system_entry.ts, client/docking.ts).
 * The original applies a docked grant at once; the lift-off is the first
 * moment the result can be seen (the map is not open in the spaceport),
 * and it is the same system. A map item that is merely HELD — a pilot
 * file written with one aboard — does nothing in the original, ever
 * (measured: Enter Ship and two arrivals mapped nothing); NovaJS settles
 * it at the next entry or lift-off instead, which is also what clears the
 * stacks of nova:342 / arpia:492 that earlier NovaJS saves piled up.
 */

/**
 * The systems one map outfit reaches from `fromSystem`, without marking
 * them (discovery.ts mapOutfitSystems has the walk and its evidence).
 * `bits` are the player's control bits, for the sÿst Visibility tests: a
 * system hidden from the player is neither revealed nor walked through.
 * Absent, no bit is set (a fresh pilot's galaxy).
 */
export function mapOutfitReach(modVal: number, fromSystem: string,
    universe: MissionUniverse,
    bits: ReadonlySet<number> = new Set()): string[] {
    const infos = universe.systemInfos;
    const systems: MapOutfitSystem[] = infos.map(info => ({
        id: info.id,
        govt: info.govt,
        inhabited: systemIsInhabited(universe.systemPlanets(info.id),
            id => universe.getPlanet(id)),
    }));
    const adjacency: SystemAdjacency =
        new Map(infos.map(info => [info.id, info.links]));
    return mapOutfitSystems(modVal, fromSystem, systems, adjacency,
        govtId => universe.getGovt(govtId)?.classes ?? [],
        systemId => universe.systemVisibleTo(systemId, bits));
}

/**
 * Reveals everything within one map outfit's reach, in `discovery` (the
 * client's store unless the caller — a display world — holds another).
 * Returns the systems. `bits` as for mapOutfitReach.
 */
export function applyMapOutfit(modVal: number, fromSystem: string,
    universe: MissionUniverse,
    discovery: DiscoveryStore = defaultDiscoveryStore(),
    bits: ReadonlySet<number> = new Set()): string[] {
    const revealed = mapOutfitReach(modVal, fromSystem, universe, bits);
    discovery.markMany(revealed, DISCOVERY_LANDED);
    return revealed;
}

/**
 * Applies every map outfit in `outfitIds` from `fromSystem` (see
 * settleCarriedMapOutfits). Returns the systems revealed, deduplicated.
 */
export function applyOwnedMapOutfits(outfitIds: Iterable<string>,
    fromSystem: string, universe: MissionUniverse,
    getOutfit: (id: string) => OutfitData | undefined,
    discovery: DiscoveryStore = defaultDiscoveryStore(),
    bits: ReadonlySet<number> = new Set()): string[] {
    const revealed = new Set<string>();
    for (const id of outfitIds) {
        const modVal = getOutfit(id)?.map;
        if (modVal === undefined || modVal === null) {
            continue;
        }
        for (const systemId of applyMapOutfit(modVal, fromSystem, universe,
            discovery, bits)) {
            revealed.add(systemId);
        }
    }
    return [...revealed];
}

/**
 * Settles every map outfit aboard `entity` (the player's ship) at
 * `systemId`: applies each from there, with the entity's own control bits
 * for the Visibility tests, and takes the maps off the ship (a map is
 * information; see the module comment). Called just before the ship is
 * inserted into a world — the system entry and the lift-off — so the
 * removal rides the insertion record. Returns the systems revealed.
 */
export async function settleCarriedMapOutfits(entity: Entity, systemId: string,
    gameData: SimulationGameDataInterface,
    discovery: DiscoveryStore = defaultDiscoveryStore()): Promise<string[]> {
    const outfits = entity.components.get(OutfitsStateComponent);
    if (!outfits || outfits.size === 0) {
        return [];
    }
    const maps = new Map<string, OutfitData>();
    for (const [id, { count }] of outfits) {
        if (count <= 0) {
            continue;
        }
        try {
            const outfit = await gameData.data.Outfit.get(id);
            if (outfit.map !== null) {
                maps.set(id, outfit);
            }
        } catch {
            // An id this data set doesn't have: nothing to apply.
        }
    }
    if (maps.size === 0) {
        return [];
    }
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    const revealed = applyOwnedMapOutfits(maps.keys(), systemId, universe,
        id => maps.get(id), discovery,
        entity.components.get(ControlBitsComponent) ?? new Set());
    // Re-read: the awaits above may have let the entity change.
    const current = entity.components.get(OutfitsStateComponent) ?? new Map();
    entity.components.set(OutfitsStateComponent, new Map(
        [...current].filter(([id]) => !maps.has(id))));
    // Re-derived from the new outfits, as after a crön's grant
    // (mission_session.ts commitCronOutfits).
    entity.components.delete(WeaponsStateComponent);
    entity.components.delete(ShipPhysicsComponent);
    return revealed;
}
