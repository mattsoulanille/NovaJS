/**
 * The game-data manifest's types and its readable diff (data_fingerprint.ts
 * computes manifests). Dependency-free, so the relay and the browser's
 * main bundle can describe a mismatch without pulling in the parser.
 */

/** One manifest line. */
export interface DataManifestFile {
    readonly path: string;
    readonly size: number;
    /** Hex SHA-256 of the bytes the loader reads; absent when unreadable. */
    readonly sha256?: string;
}

export interface DataManifest {
    readonly version: number;
    readonly files: readonly DataManifestFile[];
}

/** How two manifests differ, by file path. */
export interface DataManifestDiff {
    /** In both, with different bytes. */
    readonly changed: readonly string[];
    /** Only in `mine`. */
    readonly onlyMine: readonly string[];
    /** Only in `theirs`. */
    readonly onlyTheirs: readonly string[];
    /** Same files, same bytes, read in a different order. */
    readonly reordered: boolean;
}

export function diffDataManifests(mine: DataManifest, theirs: DataManifest):
    DataManifestDiff {
    const theirsByPath = new Map(theirs.files.map(f => [f.path, f]));
    const mineByPath = new Map(mine.files.map(f => [f.path, f]));
    const changed: string[] = [];
    const onlyMine: string[] = [];
    for (const file of mine.files) {
        const other = theirsByPath.get(file.path);
        if (!other) {
            onlyMine.push(file.path);
        } else if (other.sha256 !== file.sha256 || other.size !== file.size) {
            changed.push(file.path);
        }
    }
    const onlyTheirs = theirs.files.filter(f => !mineByPath.has(f.path))
        .map(f => f.path);
    const reordered = changed.length === 0 && onlyMine.length === 0
        && onlyTheirs.length === 0
        && mine.files.some((f, i) => theirs.files[i]?.path !== f.path);
    return { changed, onlyMine, onlyTheirs, reordered };
}

/**
 * A readable account of a diff, one line per group, for the player:
 *   Different version: Plug-ins/Nuke.rez
 *   Only you have: Plug-ins/Star Wars Mod.rez
 *   Only the room has: Plug-ins/arpia/ARPIA2 - Data 1.rez
 * `limit` caps the names listed per group ("... and 3 more").
 */
export function describeDataManifestDiff(diff: DataManifestDiff,
    { mine = "you", theirs = "the room", limit = 8 }:
        { mine?: string, theirs?: string, limit?: number } = {}): string[] {
    const list = (names: readonly string[]) =>
        names.slice(0, limit).join(", ")
        + (names.length > limit ? `, and ${names.length - limit} more` : "");
    const lines: string[] = [];
    if (diff.changed.length > 0) {
        lines.push(`Different version: ${list(diff.changed)}`);
    }
    if (diff.onlyMine.length > 0) {
        lines.push(`Only ${mine} ${mine === "you" ? "have" : "has"}: ${list(diff.onlyMine)}`);
    }
    if (diff.onlyTheirs.length > 0) {
        lines.push(`Only ${theirs} has: ${list(diff.onlyTheirs)}`);
    }
    if (diff.reordered) {
        lines.push("The same files, loaded in a different order.");
    }
    return lines;
}
