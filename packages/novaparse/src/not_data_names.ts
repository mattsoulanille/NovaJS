import { extnamePath } from "./posix_path.js";

/**
 * Files in the data folders that are not game data and are never read as
 * such: the title music and the race movies (served to the client as they
 * are, see nova/src/server), and everything else players keep beside their
 * plug-ins — readmes, pictures, archives, installers, apps (Matthew's
 * library, 2026-12-01: "EV Haikus.gif" in a total conversion's Nova
 * Files). Skipped silently (listed in the load report), never fatal.
 *
 * Its own module so the page (client/byo/scenario_library.ts: is a Nova
 * Files folder empty of data?) can use the rule without the loader.
 */
export const NOT_DATA_EXTENSIONS: ReadonlySet<string> = new Set([
    ".mp3", ".mov", ".mp4", ".m4v", ".avi", ".wav", ".aif", ".aiff", ".mid", ".m4a",
    ".ttf", ".otf", ".ttc", ".dfont",
    ".glb", ".gltf", ".blend",
    ".gif", ".png", ".jpg", ".jpeg", ".pict", ".pct", ".bmp", ".tif", ".tiff", ".icns", ".ico",
    ".txt", ".rtf", ".rtfd", ".pdf", ".doc", ".docx", ".html", ".htm", ".md", ".log", ".csv",
    ".zip", ".sit", ".sitx", ".hqx", ".bin", ".7z", ".dmg", ".gz", ".tgz", ".tar", ".rar",
    ".app", ".exe", ".sh", ".command", ".url", ".webloc", ".nplay", ".plt",
]);

/** Whether a data folder's entry is skipped by name (dotfiles, NOT_DATA_EXTENSIONS). */
export function isNotDataName(name: string): boolean {
    return name.startsWith(".") || NOT_DATA_EXTENSIONS.has(extnamePath(name).toLowerCase());
}
