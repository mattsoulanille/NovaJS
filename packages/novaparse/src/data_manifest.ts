/**
 * The game-data manifest (data_fingerprint.ts computes it) and its
 * readable diff. Dependency-free, so the relay and the browser's main
 * bundle can describe a mismatch without pulling in the parser.
 *
 * The manifest describes what the loader LOADS, not the files it came
 * from: per plug-in (Nova Files as the plug-in "nova"), in load order, the
 * plug-in's namespace prefix and digests of its resources. A Mac
 * resource-fork plug-in, its .ndat copy and its .rez copy load the same
 * resources under the same prefix, so they give the same manifest.
 */

/** Version 2: content (resources), not files. */
export const DATA_FINGERPRINT_VERSION = 2;

/**
 * One resource as the loader keeps it: [type, id, name, the first 16 hex
 * digits of the SHA-256 of its data]. (The loader keeps no resource
 * attributes, so none are part of it.)
 */
export type ResourceDigest = [type: string, id: number, name: string, hash: string];

/** A plug-in's resources as loaded, sorted by type then id. */
export interface PluginContent {
    readonly prefix: string;
    readonly resources: readonly ResourceDigest[];
}

/** One resource type of a plug-in, summarised. */
export interface TypeSummary {
    readonly type: string;
    readonly count: number;
    readonly digest: string;
}

/** A plug-in, summarised: what travels on the wire and in /roomData. */
export interface PluginSummary {
    readonly prefix: string;
    readonly count: number;
    readonly digest: string;
    readonly types: readonly TypeSummary[];
}

export interface DataManifest {
    readonly version: number;
    /** In load order. */
    readonly plugins: readonly PluginSummary[];
}

/** One plug-in present on both sides with different resources. */
export interface PluginDifference {
    readonly prefix: string;
    /** The resource types whose resources differ. */
    readonly types: readonly string[];
    /**
     * The resources that differ, as "type id" ("shïp 415"), when both
     * sides' per-resource lists were at hand; else undefined.
     */
    readonly resources?: readonly string[];
}

/** How two manifests differ, by plug-in. */
export interface DataManifestDiff {
    readonly changed: readonly PluginDifference[];
    /** Plug-in prefixes only `mine` loads. */
    readonly onlyMine: readonly string[];
    /** Plug-in prefixes only `theirs` loads. */
    readonly onlyTheirs: readonly string[];
    /** The plug-ins both load come in a different order. */
    readonly reordered: boolean;
}

/** Per-plug-in resource lists, by prefix, for a resource-level diff. */
export type PluginResources = ReadonlyMap<string, readonly ResourceDigest[]>;

export function diffDataManifests(mine: DataManifest, theirs: DataManifest,
    detail: { mine?: PluginResources, theirs?: PluginResources } = {}):
    DataManifestDiff {
    const theirsByPrefix = new Map(theirs.plugins.map(p => [p.prefix, p]));
    const mineByPrefix = new Map(mine.plugins.map(p => [p.prefix, p]));
    const changed: PluginDifference[] = [];
    const onlyMine: string[] = [];
    for (const plugin of mine.plugins) {
        const other = theirsByPrefix.get(plugin.prefix);
        if (!other) {
            onlyMine.push(plugin.prefix);
            continue;
        }
        if (other.digest === plugin.digest) {
            continue;
        }
        const otherTypes = new Map(other.types.map(t => [t.type, t]));
        const typeNames = new Set([...plugin.types.map(t => t.type), ...otherTypes.keys()]);
        const mineTypes = new Map(plugin.types.map(t => [t.type, t]));
        const types = [...typeNames].filter(type =>
            mineTypes.get(type)?.digest !== otherTypes.get(type)?.digest);
        const mineList = detail.mine?.get(plugin.prefix);
        const theirList = detail.theirs?.get(plugin.prefix);
        changed.push({
            prefix: plugin.prefix, types,
            ...(mineList && theirList
                ? { resources: differingResources(mineList, theirList) } : {}),
        });
    }
    const onlyTheirs = theirs.plugins.filter(p => !mineByPrefix.has(p.prefix))
        .map(p => p.prefix);
    const commonMine = mine.plugins.map(p => p.prefix).filter(p => theirsByPrefix.has(p));
    const commonTheirs = theirs.plugins.map(p => p.prefix).filter(p => mineByPrefix.has(p));
    const reordered = commonMine.some((p, i) => commonTheirs[i] !== p);
    return { changed, onlyMine, onlyTheirs, reordered };
}

function differingResources(mine: readonly ResourceDigest[],
    theirs: readonly ResourceDigest[]): string[] {
    const key = (r: ResourceDigest) => `${r[0]} ${r[1]}`;
    const theirMap = new Map(theirs.map(r => [key(r), r]));
    const mineMap = new Map(mine.map(r => [key(r), r]));
    const out: string[] = [];
    for (const [k, r] of mineMap) {
        const other = theirMap.get(k);
        if (!other || other[2] !== r[2] || other[3] !== r[3]) {
            out.push(k);
        }
    }
    for (const k of theirMap.keys()) {
        if (!mineMap.has(k)) {
            out.push(k);
        }
    }
    return out;
}

/** How a prefix reads to the player ("Nova Files" for the stock data). */
export function pluginLabel(prefix: string): string {
    return prefix === "nova" ? "Nova Files" : prefix;
}

/**
 * A readable account of a diff, one line per group:
 *   arpia: 3 resources differ (shïp 415, wëap 160, dësc 128)
 *   Nuke: its wëap, oütf resources differ
 *   Only you have: Star Wars Mod
 *   Only the room has: ShipVariants v2
 * `limit` caps the names listed per line ("... and 3 more").
 */
export function describeDataManifestDiff(diff: DataManifestDiff,
    { mine = "you", theirs = "the room", limit = 6 }:
        { mine?: string, theirs?: string, limit?: number } = {}): string[] {
    const list = (names: readonly string[]) =>
        names.slice(0, limit).join(", ")
        + (names.length > limit ? `, and ${names.length - limit} more` : "");
    const lines: string[] = [];
    for (const change of diff.changed) {
        const label = pluginLabel(change.prefix);
        if (change.resources) {
            const n = change.resources.length;
            lines.push(`${label}: ${n} resource${n === 1 ? "" : "s"} differ`
                + `${n === 1 ? "s" : ""} (${list(change.resources)})`);
        } else {
            lines.push(`${label}: its ${list(change.types)} resources differ`);
        }
    }
    if (diff.onlyMine.length > 0) {
        lines.push(`Only ${mine} ${mine === "you" ? "have" : "has"}: `
            + list(diff.onlyMine.map(pluginLabel)));
    }
    if (diff.onlyTheirs.length > 0) {
        lines.push(`Only ${theirs} has: ${list(diff.onlyTheirs.map(pluginLabel))}`);
    }
    if (diff.reordered) {
        lines.push("The same plug-ins, loaded in a different order.");
    }
    return lines;
}
