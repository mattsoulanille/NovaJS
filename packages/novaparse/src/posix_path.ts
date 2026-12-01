/**
 * The handful of path operations the loader needs, on '/'-separated
 * paths, with node's `path.posix` semantics — and no dependency on node's
 * `path`, so the loader runs unchanged in a browser (bring-your-own data,
 * docs/byo_data.md). posix_path_test.ts checks every function against
 * node's own `path.posix` on a corpus of awkward inputs.
 *
 * Paths here are whatever the data source uses: real filesystem paths for
 * the node source (the game server, tools and specs run on POSIX hosts),
 * or paths relative to the picked folder for a browser source.
 */

/** Resolves `.` and `..` segments and repeated separators (path.posix.normalize). */
export function normalizePath(p: string): string {
    if (p.length === 0) {
        return ".";
    }
    const isAbsolute = p.startsWith("/");
    const trailingSeparator = p.endsWith("/");
    const out: string[] = [];
    for (const segment of p.split("/")) {
        if (segment === "" || segment === ".") {
            continue;
        }
        if (segment === "..") {
            if (out.length > 0 && out[out.length - 1] !== "..") {
                out.pop();
            } else if (!isAbsolute) {
                out.push("..");
            }
            continue;
        }
        out.push(segment);
    }
    let result = out.join("/");
    if (result.length === 0 && !isAbsolute) {
        result = ".";
    }
    if (result.length > 0 && trailingSeparator) {
        result += "/";
    }
    return isAbsolute ? "/" + result : result;
}

/** path.posix.join */
export function joinPath(...parts: string[]): string {
    const joined = parts.filter(part => part.length > 0).join("/");
    return joined.length === 0 ? "." : normalizePath(joined);
}

/** path.posix.basename (without the suffix argument). */
export function basenamePath(p: string): string {
    let end = p.length;
    while (end > 1 && p[end - 1] === "/") {
        end--;
    }
    const trimmed = p.slice(0, end);
    if (trimmed === "/") {
        return "";
    }
    return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/**
 * path.posix.extname: the last `.` and what follows it in the last
 * segment, "" when the segment has no dot or only a leading one
 * (".DS_Store", "..").
 */
export function extnamePath(p: string): string {
    // node's own algorithm (lib/path.js), so every corner ("...", "a..",
    // trailing slashes) agrees.
    let startDot = -1;
    let startPart = 0;
    let end = -1;
    let matchedSlash = true;
    // 0: no dot seen after the last non-dot; 1: a dot run; -1: other chars.
    let preDotState = 0;
    for (let i = p.length - 1; i >= 0; --i) {
        const char = p[i];
        if (char === "/") {
            if (!matchedSlash) {
                startPart = i + 1;
                break;
            }
            continue;
        }
        if (end === -1) {
            matchedSlash = false;
            end = i + 1;
        }
        if (char === ".") {
            if (startDot === -1) {
                startDot = i;
            } else if (preDotState !== 1) {
                preDotState = 1;
            }
        } else if (startDot !== -1) {
            preDotState = -1;
        }
    }
    if (startDot === -1 || end === -1 || preDotState === 0
        || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) {
        return "";
    }
    return p.slice(startDot, end);
}

/**
 * path.posix.relative for two paths that are BOTH absolute or BOTH
 * relative to the same root (the loader only ever asks for a file's path
 * relative to a directory it lies inside).
 */
export function relativePath(from: string, to: string): string {
    const split = (p: string) => normalizePath(p).split("/")
        .filter(segment => segment.length > 0 && segment !== ".");
    const fromParts = split(from);
    const toParts = split(to);
    let common = 0;
    while (common < fromParts.length && common < toParts.length
        && fromParts[common] === toParts[common]) {
        common++;
    }
    return [
        ...fromParts.slice(common).map(() => ".."),
        ...toParts.slice(common),
    ].join("/");
}
