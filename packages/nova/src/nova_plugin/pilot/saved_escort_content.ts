/**
 * What a save's ESCORTS name in the game data, and how a Load Anyway
 * (#131) leaves some of it off (#511).
 *
 * A saved escort is a whole entity as the serializer encodes it
 * (SavedEscort): its hull class, its outfits, and what was derived from
 * them. The save check has no world and no serializer, so everything here
 * works on the encoded blob, by component name, and never changes the blob
 * it is given. A component whose data does not have the expected shape is
 * read as naming nothing and is left as it is: whether such an escort
 * decodes at all is restoreSavedEscorts' business, which skips it alone.
 *
 * Client-only bookkeeping; never runs in the simulation.
 */
import { outfitDerivedComponents } from '../combat/index.js';
import { BayFighterComponent } from '../escorts/index.js';
import { PlayerEscortComponent } from '../player/index.js';
import {
    OutfitsStateComponent, ShipComponent, WeaponsStateComponent,
} from '../ship/index.js';
import type { SavedEscort } from './save_game.js';

/** The encoded data of `escort`'s component `name`, or undefined. */
function encoded(escort: SavedEscort, name: string): unknown {
    return escort.entity.components.find(([key]) => key === name)?.[1];
}

function field(data: unknown, key: string): unknown {
    return typeof data === 'object' && data !== null
        ? (data as Record<string, unknown>)[key] : undefined;
}

/** The string keys of an encoded map (`[key, value][]`). */
function mapKeys(data: unknown): string[] {
    return Array.isArray(data)
        ? data.map((entry: unknown) => Array.isArray(entry)
            ? entry[0] as unknown : undefined)
            .filter((key): key is string => typeof key === 'string')
        : [];
}

/** An encoded map without the entries whose key is in `ids`. */
function withoutKeys(data: unknown, ids: ReadonlySet<string>): unknown {
    return Array.isArray(data)
        ? data.filter((entry: unknown) => !(Array.isArray(entry)
            && typeof entry[0] === 'string' && ids.has(entry[0])))
        : data;
}

/** The global id of the escort's ship class. */
export function savedEscortHull(escort: SavedEscort): string | undefined {
    const id = field(encoded(escort, ShipComponent.name), 'id');
    return typeof id === 'string' ? id : undefined;
}

/**
 * The outfits the escort needs the data to define: those aboard, and those
 * of the ammunition its player left it with (PlayerEscort.ammoStock). An
 * entry at count 0 counts, for the simulation resolves it like any other:
 * one it cannot resolve leaves the ship without physics, so it never
 * moves. An `ammoStock` entry matters at the next port, where the rearm
 * looks it up and a rejection fails the lift-off, every time.
 */
export function savedEscortOutfits(escort: SavedEscort): string[] {
    return [...new Set([
        ...mapKeys(encoded(escort, OutfitsStateComponent.name)),
        ...mapKeys(field(encoded(escort, PlayerEscortComponent.name),
            'ammoStock')),
    ])];
}

/**
 * `escort` without the components derived from its outfits, which the
 * insertion then derives anew (docked_refit.ts's forgetOutfitDerived, for
 * an entity that is still encoded).
 */
function withoutDerived(escort: SavedEscort): SavedEscort {
    const derived = new Set(outfitDerivedComponents.map(c => c.name));
    return {
        ...escort,
        entity: {
            ...escort.entity,
            components: escort.entity.components
                .filter(([name]) => !derived.has(name)),
        },
    };
}

/** `escort` without the outfits in `ids`; itself when it has none of them. */
export function withoutEscortOutfits(escort: SavedEscort,
    ids: ReadonlySet<string>): SavedEscort {
    if (!savedEscortOutfits(escort).some(id => ids.has(id))) {
        return escort;
    }
    const kept = withoutDerived(escort);
    return {
        ...kept,
        entity: {
            ...kept.entity,
            components: kept.entity.components.map(
                ([name, data]): [string, unknown] => {
                    if (name === OutfitsStateComponent.name) {
                        return [name, withoutKeys(data, ids)];
                    }
                    if (name === PlayerEscortComponent.name
                        && field(data, 'ammoStock') !== undefined) {
                        return [name, {
                            ...data as object,
                            ammoStock: withoutKeys(
                                field(data, 'ammoStock'), ids),
                        }];
                    }
                    return [name, data];
                }),
        },
    };
}

/**
 * `escorts` without those whose ship class is in `hulls`, nor the fighters
 * out of their bays (a fighter's carrier is its PlayerEscort.parent). A
 * fighter whose carrier is gone could never dock again, and the save's
 * phantom-fighter cleanup (save_game.ts, SavedFleetOwner) would drop it
 * without a word a load later; a sold carrier takes its wing with it for
 * the same reason (spaceport/escort_deals.ts).
 */
export function withoutEscortHulls(escorts: readonly SavedEscort[],
    hulls: ReadonlySet<string>): SavedEscort[] {
    const gone = new Set<string>();
    for (const escort of escorts) {
        const hull = savedEscortHull(escort);
        if (hull !== undefined && hulls.has(hull)) {
            gone.add(escort.uuid);
        }
    }
    for (let before = -1; gone.size !== before;) {
        before = gone.size;
        for (const escort of escorts) {
            const carrier = field(
                encoded(escort, PlayerEscortComponent.name), 'parent');
            if (typeof carrier === 'string' && gone.has(carrier)
                && encoded(escort, BayFighterComponent.name) !== undefined) {
                gone.add(escort.uuid);
            }
        }
    }
    return escorts.filter(({ uuid }) => !gone.has(uuid));
}

/**
 * `escorts` with the derived state dropped of any that mounts a weapon the
 * data does not define although its outfits are all there: a removed
 * plug-in had changed what an installed outfit mounts. Nothing the player
 * owns is in it (the weapons follow from the outfits), so this is no loss
 * to report; kept, the escort would fly without a weapon the outfit gives
 * it now, and the simulation would log the unknown one every tick.
 */
export function withoutStaleEscortWeapons(escorts: readonly SavedEscort[],
    weapons: ReadonlySet<string>): SavedEscort[] {
    return escorts.map(escort =>
        mapKeys(encoded(escort, WeaponsStateComponent.name))
            .every(id => weapons.has(id)) ? escort : withoutDerived(escort));
}
