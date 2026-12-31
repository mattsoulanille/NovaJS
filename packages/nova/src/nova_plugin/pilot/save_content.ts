/**
 * Whether a save can be flown with the game data this server serves.
 *
 * A save names its ship and outfits by global id, and an id's prefix is
 * the plug-in that defines it (`nova:` for the stock data and for
 * plug-ins that override stock ids; otherwise the plug-in's name minus
 * its extension, novaparse's pluginPrefixFor). A save written while a plug-in was
 * installed keeps naming that plug-in's content after it is removed, and
 * the game data aggregator rejects an id no source defines (#47).
 *
 * Before this check, a save whose SHIP was missing did not fail at all:
 * the player start silently substituted the chär's starting ship, the
 * restored credits/missions/records went onto that hull, and the first
 * save trigger wrote the substitute back over the pilot's own ship. The
 * save is instead refused before anything is restored
 * (client/player_start.ts), with a {@link MissingSaveContentError} the
 * title flow turns into a pilot quarantine (title/pilot_quarantine.ts).
 * The save itself is never touched: reinstalling the plug-in makes it
 * loadable again, exactly as it was.
 *
 * WHAT IS CHECKED is what the game cannot fly without: the ship, its
 * outfits, the pending hires' ships, and the ships and outfits of the
 * escorts (#511). Whatever else a save names opens and plays as it is, so
 * it is not checked: a stored ship is kept and the hangar refuses to bring
 * it out (spaceport/ship_storage.ts, 'notLoaded'); a mission's special
 * ships are not built; a queued escort upgrade is dropped at the next
 * lift-off when its class no longer upgrades to that ship; the bay a
 * fighter came from; cargo, ranks and legal records.
 *
 * Client-only bookkeeping; never runs in the simulation.
 */
import { builtInOutfitWeaponId } from 'novaparse/built_in_weapon_outfit';
import type { SaveData } from './save_game.js';
import { savedEscortHull, savedEscortOutfits } from './saved_escort_content.js';

/** One piece of a save that the installed game data does not define. */
export interface MissingSaveContent {
    /**
     * `hire`: the ship of a bar hire that had not lifted off when the
     * save was written (SaveData.pendingHires).
     * `escort`: the ship of an escort in the fleet (SaveData.escorts).
     * `escortOutfit`: an outfit aboard an escort in the fleet, or in the
     * ammunition it is rearmed to (saved_escort_content.ts).
     */
    readonly kind: 'ship' | 'outfit' | 'hire' | 'escort' | 'escortOutfit';
    /** The global id the save names, e.g. `missing-plugin:128`. */
    readonly id: string;
    /**
     * Installed plug-ins that the id's prefix is probably an OLDER name
     * of, when there are any (absent otherwise). Builds before issue #310
     * keyed a plug-in by the text before the FIRST dot of its name, so a
     * save written then names "X 1.0"'s content as `X 1:…`; the plug-in is
     * still installed, it is just keyed "X 1.0" now. The v4 -> v5 save
     * migration re-keys only the plug-ins in its static table
     * (save_migrations.ts, PLUGIN_PREFIX_RENAMES); anything else — an
     * ambiguous old prefix above all — reaches this check unchanged, and
     * saying "not installed" would be wrong.
     */
    readonly renamedAs?: readonly string[];
}

/**
 * Existence lookups over the served id lists (NovaIDs). `Weapon` is
 * there for the IMPLICIT outfits (novaparse's built_in_weapon_outfit.ts):
 * `<weapon>:builtInWeapon` / `<weapon>:builtInAmmo` mount or feed a
 * ship's built-in weapon that no oütf provides. They are deliberately
 * absent from `Outfit` (so the outfitter never shelves them) but
 * `data.Outfit.get` resolves one whenever its weapon is defined, and any
 * pilot flying such a ship owns one.
 */
export interface SaveContentIds {
    readonly Ship: readonly string[];
    readonly Outfit: readonly string[];
    readonly Weapon: readonly string[];
}

/**
 * The ship, outfits, pending hires and escorts `save` names that `ids`
 * does not define, ship first, outfits in save order, then the hires'
 * ships, then the escorts' ships and outfits, each id once per kind. An
 * escort is checked because one with a missing outfit enters without
 * physics and never moves, and one with a missing ship never enters (#511). A hire is checked because the first system entry
 * builds its hull, and a hull that cannot be loaded fails that entry
 * (client/fleet_insertion.ts): unreported, such a pilot could not be
 * opened at all. An implicit outfit id is
 * defined exactly when its weapon is: one whose weapon went with a
 * removed plug-in is reported under its own (outfit) id.
 */
export function missingSaveContent(save: SaveData, ids: SaveContentIds):
    MissingSaveContent[] {
    const ships = new Set(ids.Ship);
    const outfits = new Set(ids.Outfit);
    const weapons = new Set(ids.Weapon);
    const outfitDefined = (id: string): boolean => {
        const builtIn = builtInOutfitWeaponId(id);
        return builtIn === undefined ? outfits.has(id)
            : weapons.has(builtIn.weaponId);
    };
    const renames = oldPluginNames([...ids.Ship, ...ids.Outfit,
        ...ids.Weapon]);
    const record = (kind: MissingSaveContent['kind'], id: string):
        MissingSaveContent => {
        const plugin = pluginOfId(id);
        const renamedAs = plugin === undefined ? undefined
            : renames.get(plugin);
        return renamedAs ? { kind, id, renamedAs } : { kind, id };
    };
    const missing: MissingSaveContent[] = [];
    if (!ships.has(save.ship)) {
        missing.push(record('ship', save.ship));
    }
    const seen = new Set<string>();
    for (const [id] of save.outfits) {
        if (!outfitDefined(id) && !seen.has(id)) {
            seen.add(id);
            missing.push(record('outfit', id));
        }
    }
    const seenHires = new Set<string>();
    for (const { ship } of save.pendingHires ?? []) {
        if (!ships.has(ship) && !seenHires.has(ship)) {
            seenHires.add(ship);
            missing.push(record('hire', ship));
        }
    }
    const hulls = new Set<string>();
    const fleetOutfits = new Set<string>();
    for (const escort of save.escorts) {
        const hull = savedEscortHull(escort);
        if (hull !== undefined && !ships.has(hull)) {
            hulls.add(hull);
        }
        for (const id of savedEscortOutfits(escort)) {
            if (!outfitDefined(id)) {
                fleetOutfits.add(id);
            }
        }
    }
    missing.push(...[...hulls].map(id => record('escort', id)),
        ...[...fleetOutfits].map(id => record('escortOutfit', id)));
    return missing;
}

/** How a missing piece is named to the player. */
const KIND_LABEL: Record<MissingSaveContent['kind'], string> = {
    ship: 'ship', outfit: 'outfit', hire: 'hired escort',
    escort: 'escort', escortOutfit: 'escort\'s outfit',
};

/**
 * The pre-#310 prefix of each installed plug-in whose prefix CHANGED
 * with #310 (one with a dot in it: the old rule cut at the first dot),
 * mapped to the installed prefixes it stood for, sorted. Derived from
 * the served ship, outfit and weapon ids, which are enough here: a save
 * can only be missing a plug-in's ship or outfit if that plug-in defines
 * some (or, for an implicit outfit, the weapon it stands for).
 */
function oldPluginNames(ids: readonly string[]): Map<string, string[]> {
    const installed = new Set<string>();
    for (const id of ids) {
        const plugin = pluginOfId(id);
        if (plugin !== undefined && plugin.includes('.')) {
            installed.add(plugin);
        }
    }
    const renames = new Map<string, string[]>();
    for (const plugin of [...installed].sort()) {
        const old = plugin.slice(0, plugin.indexOf('.'));
        renames.set(old, [...(renames.get(old) ?? []), plugin]);
    }
    return renames;
}

/** Whether any of `missing` is a renamed (not uninstalled) plug-in's. */
export function namesRenamedPlugin(
    missing: readonly MissingSaveContent[]): boolean {
    return missing.some(m => (m.renamedAs?.length ?? 0) > 0);
}

/**
 * The plug-in a global id belongs to, or undefined for a stock (`nova:`)
 * id or one with no prefix at all: those are not "a missing plug-in",
 * just content this data set does not have.
 */
export function pluginOfId(id: string): string | undefined {
    const colon = id.indexOf(':');
    if (colon <= 0) {
        return undefined;
    }
    const prefix = id.slice(0, colon);
    return prefix === 'nova' ? undefined : prefix;
}

/**
 * A one-paragraph explanation naming every missing plug-in and id,
 * grouped by plug-in, e.g.
 *
 *   needs content that is not installed: the plug-in "missing-plugin"
 *   (ship missing-plugin:128)
 *
 * A plug-in that is installed under a NEW name (see
 * MissingSaveContent.renamedAs) is named as such rather than as missing.
 */
export function describeMissingSaveContent(
    missing: readonly MissingSaveContent[]): string {
    const byPlugin = new Map<string | undefined, string[]>();
    const renamedAs = new Map<string, readonly string[]>();
    for (const { kind, id, renamedAs: renamed } of missing) {
        const plugin = pluginOfId(id);
        let list = byPlugin.get(plugin);
        if (!list) {
            list = [];
            byPlugin.set(plugin, list);
        }
        list.push(`${KIND_LABEL[kind]} ${id}`);
        if (plugin !== undefined && renamed && renamed.length > 0) {
            renamedAs.set(plugin, renamed);
        }
    }
    const parts: string[] = [];
    for (const [plugin, items] of byPlugin) {
        const renamed = plugin === undefined ? undefined
            : renamedAs.get(plugin);
        parts.push(plugin === undefined
            ? `stock ids the game data does not define (${items.join(', ')})`
            : renamed
                ? `the plug-in "${plugin}" (${items.join(', ')}), which is `
                + `probably the installed ${renamed.map(r => `"${r}"`)
                    .join(' or ')} under the name older versions of the `
                + 'game gave it (they cut a plug-in\'s name at its first dot)'
                : `the plug-in "${plugin}" (${items.join(', ')})`);
    }
    return `needs content that is not installed: ${parts.join('; ')}`;
}

/**
 * The save names content the installed game data does not define. Thrown
 * by the player start BEFORE any of the save is applied; recognised by
 * name as well as class, like NovaIDNotFoundError.
 */
export class MissingSaveContentError extends Error {
    constructor(readonly missing: readonly MissingSaveContent[]) {
        super(`This saved game ${describeMissingSaveContent(missing)}.`);
        this.name = 'MissingSaveContentError';
    }

    /** The plug-in prefixes involved (stock-prefixed ids excluded). */
    get plugins(): string[] {
        const plugins = new Set<string>();
        for (const { id } of this.missing) {
            const plugin = pluginOfId(id);
            if (plugin !== undefined) {
                plugins.add(plugin);
            }
        }
        return [...plugins];
    }
}

export function isMissingSaveContentError(e: unknown):
    e is MissingSaveContentError {
    return e instanceof MissingSaveContentError
        || (e instanceof Error && e.name === 'MissingSaveContentError'
            && Array.isArray((e as Partial<MissingSaveContentError>).missing));
}

/** Throws {@link MissingSaveContentError} when `save` names missing content. */
export function assertSaveContentInstalled(save: SaveData,
    ids: SaveContentIds): void {
    const missing = missingSaveContent(save, ids);
    if (missing.length > 0) {
        throw new MissingSaveContentError(missing);
    }
}
