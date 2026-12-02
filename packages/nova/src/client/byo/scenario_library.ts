/**
 * ============================================================================
 * Scenario libraries: the folder the player picks (docs/byo_data.md)
 * ============================================================================
 *
 * A player may pick ONE game folder, or a LIBRARY: a folder of scenarios
 * (the base game with some plug-ins, total conversions with their own Nova
 * Files...). Both are read with the same rules; a single game is a library
 * of one scenario.
 *
 * A SCENARIO is a folder that has any of: a "Nova Files" folder, a plug-ins
 * folder (below), or a `.nplay` file. Its id is its folder name (the
 * player's pilots are kept per scenario, title/pilot_registry.ts).
 *
 * The picked folder P:
 *   - P itself is a "Nova Files" folder (named so, or holding .ndat files
 *     and no scenario folders): one scenario, Nova Files only (the web
 *     cannot see P's parent, so no plug-ins: the player is told).
 *   - P is a scenario: it is one (listed first), and its Nova Files is the
 *     library's BASE for the plug-in-only scenarios inside it;
 *   - every child folder of P that is a scenario is one.
 *   No scenario: an error saying what to pick.
 *
 * Inside a scenario:
 *   NOVA FILES   its own "Nova Files" (any case) when it can be listed (a
 *                symlink "Nova Files -> ../../Nova Files" counts if the
 *                browser follows it); else the library's base; else the
 *                base Nova Files the player was asked for once and the
 *                browser remembers (boot.ts).
 *   PLUG-INS     the first of "Plug-ins" / "Plug-Ins" (any case) or
 *                "Nova Plug-ins" (the original Mac name). A Mac-fork copy
 *                folder ("Plug-ins-mac", "mac_plugins", "Mac Plug-ins") is
 *                skipped silently when one of those exists; when it is the
 *                only one, it is read, so its Mac plug-ins are listed as
 *                unreadable with the .rez advice.
 *   SKIPPED      everything else: loose .rez/.ndat files at the scenario's
 *                top level (e.g. "White Dwarf Cheats.rez": the original
 *                loads only Nova Files and Plug-ins; move it into Plug-ins
 *                to use it), archives, apps, documents, tmp folders,
 *                Pilots/ (the original's pilot files), pilotlog.txt.
 *   .nplay       marks a scenario; its contents are not read (no sample of
 *                the format was available; it is not needed to find the
 *                scenario's files).
 */
import type { DirectoryLike, FileLike, FolderLayout } from './folder_layout.js';
import { FolderLayoutError, NOVA_FILES } from './folder_layout.js';

export interface Scenario {
    /** Its folder's name: the per-scenario pilots key. */
    readonly id: string;
    readonly folder: DirectoryLike;
    /** Its own Nova Files, when it has one the browser can list. */
    readonly ownNovaFiles?: DirectoryLike;
    /** It has a "Nova Files" entry the browser could not list (a symlink?). */
    readonly unreadableNovaFiles: boolean;
    readonly plugIns?: DirectoryLike;
    /** Entries (plug-in files and folders) in its plug-ins folder. */
    readonly pluginCount: number;
    /** Its folder of original pilot files, if any. */
    readonly pilots?: DirectoryLike;
    readonly hasNplay: boolean;
    /**
     * What the player must know about how it was read (shown before play):
     * Mac plug-ins it cannot read, no plug-ins at all.
     */
    readonly notes: readonly string[];
    /** What was left out by rule (logged, not shown): loose data files, a
     * second plug-ins folder. */
    readonly skipped: readonly string[];
}

export interface ScenarioLibrary {
    readonly name: string;
    readonly scenarios: readonly Scenario[];
    /** The library's base Nova Files (the picked folder's own). */
    readonly base?: DirectoryLike;
}

type Entry = FileLike | DirectoryLike;

async function children(dir: DirectoryLike): Promise<Entry[]> {
    const out: Entry[] = [];
    for await (const [, handle] of dir.entries()) {
        out.push(handle);
    }
    return out;
}

/** Lists `dir`, or undefined when the browser cannot (a broken link). */
async function tryChildren(dir: DirectoryLike): Promise<Entry[] | undefined> {
    try {
        return await children(dir);
    } catch {
        return undefined;
    }
}

const PLUGIN_FOLDER_NAMES = ['plug-ins', 'nova plug-ins'];
const MAC_PLUGIN_FOLDER_NAMES = ['plug-ins-mac', 'mac_plugins', 'mac plug-ins', 'mac plugins'];

function findDirectory(list: readonly Entry[], names: readonly string[]):
    DirectoryLike | undefined {
    for (const name of names) {
        const found = list.find((h): h is DirectoryLike =>
            h.kind === 'directory' && h.name.toLowerCase() === name);
        if (found) {
            return found;
        }
    }
    return undefined;
}

function hasEntryNamed(list: readonly Entry[], name: string): boolean {
    return list.some(h => h.name.toLowerCase() === name);
}

function isScenarioListing(list: readonly Entry[]): boolean {
    return hasEntryNamed(list, NOVA_FILES.toLowerCase())
        || findDirectory(list, PLUGIN_FOLDER_NAMES) !== undefined
        || findDirectory(list, MAC_PLUGIN_FOLDER_NAMES) !== undefined
        || list.some(h => h.kind === 'file' && h.name.toLowerCase().endsWith('.nplay'));
}

/** Reads one scenario folder (see the header); undefined if it is not one. */
async function readScenario(folder: DirectoryLike, list: readonly Entry[]):
    Promise<Scenario | undefined> {
    if (!isScenarioListing(list)) {
        return undefined;
    }
    const notes: string[] = [];
    const novaEntry = list.find(h => h.name.toLowerCase() === NOVA_FILES.toLowerCase());
    let ownNovaFiles: DirectoryLike | undefined;
    let unreadableNovaFiles = false;
    if (novaEntry?.kind === 'directory' && await tryChildren(novaEntry)) {
        ownNovaFiles = novaEntry;
    } else if (novaEntry) {
        unreadableNovaFiles = true;
    }
    let plugIns = findDirectory(list, PLUGIN_FOLDER_NAMES);
    const macPlugIns = findDirectory(list, MAC_PLUGIN_FOLDER_NAMES);
    if (!plugIns && macPlugIns) {
        plugIns = macPlugIns;
        notes.push(`"${macPlugIns.name}" holds Mac resource-fork plug-ins, which a `
            + 'browser cannot read. Use the plug-ins\' Windows .rez versions.');
    }
    const otherPluginFolders = list.filter(h => h.kind === 'directory' && h !== plugIns
        && PLUGIN_FOLDER_NAMES.includes(h.name.toLowerCase()));
    const skipped = otherPluginFolders.map(other => other.name + '/');
    const pluginEntries = plugIns ? (await tryChildren(plugIns)) ?? [] : [];
    const looseData = list.filter(h => h.kind === 'file'
        && /\.(rez|ndat|npif)$/i.test(h.name));
    skipped.push(...looseData.map(f => f.name));
    if (skipped.length > 0) {
        console.info(`Scenario "${folder.name}": skipped ${skipped.map(n => `"${n}"`).join(', ')}`
            + ' (only Nova Files and one Plug-ins folder load; move a file into'
            + ' Plug-ins to use it).');
    }
    return {
        id: folder.name,
        folder,
        ...(ownNovaFiles ? { ownNovaFiles } : {}),
        unreadableNovaFiles,
        ...(plugIns ? { plugIns } : {}),
        pluginCount: pluginEntries.filter(h => !h.name.startsWith('.')).length,
        ...(findDirectory(list, ['pilots']) ? { pilots: findDirectory(list, ['pilots']) } : {}),
        hasNplay: list.some(h => h.kind === 'file' && h.name.toLowerCase().endsWith('.nplay')),
        notes,
        skipped,
    };
}

function looksLikeNovaFilesFolder(dir: DirectoryLike, list: readonly Entry[]): boolean {
    return dir.name.toLowerCase() === NOVA_FILES.toLowerCase()
        || list.some(h => h.kind === 'file' && h.name.toLowerCase().endsWith('.ndat'));
}

/** Reads the picked folder as a library (see the header). */
export async function scanLibrary(picked: DirectoryLike): Promise<ScenarioLibrary> {
    const list = await children(picked);
    const own = await readScenario(picked, list);
    const scenarios: Scenario[] = own ? [own] : [];
    for (const child of list) {
        if (child.kind !== 'directory' || child === own?.ownNovaFiles
            || child === own?.plugIns || child.name.startsWith('.')) {
            continue;
        }
        const inner = await tryChildren(child);
        const scenario = inner && await readScenario(child, inner);
        if (scenario) {
            scenarios.push(scenario);
        }
    }
    if (scenarios.length === 0 && looksLikeNovaFilesFolder(picked, list)) {
        return {
            name: picked.name,
            base: picked,
            scenarios: [{
                id: picked.name, folder: picked, ownNovaFiles: picked,
                unreadableNovaFiles: false, pluginCount: 0, hasNplay: false, skipped: [],
                notes: [`You picked the "${picked.name}" folder itself, so no plug-ins `
                    + 'are loaded. To load plug-ins too, pick the folder that holds '
                    + 'Nova Files and Plug-ins.'],
            }],
        };
    }
    if (scenarios.length === 0) {
        throw new FolderLayoutError(`There is no Nova Files folder in "${picked.name}". `
            + 'Pick your EV Nova folder (the one that holds Nova Files and '
            + 'Plug-ins), or a folder of such game folders.');
    }
    return {
        name: picked.name,
        scenarios: [
            ...scenarios.filter(s => s === own),
            ...scenarios.filter(s => s !== own)
                .sort((a, b) => a.id.toLowerCase() < b.id.toLowerCase() ? -1 : 1),
        ],
        ...(own?.ownNovaFiles ? { base: own.ownNovaFiles } : {}),
    };
}

/** Whether `scenario` needs a base Nova Files from outside itself. */
export function needsBase(scenario: Scenario): boolean {
    return !scenario.ownNovaFiles;
}

/**
 * The folders to load for `scenario`: its own Nova Files, else `base`
 * (the library's, or the one the player picked once). Throws when there is
 * none (the caller asks the player for one).
 */
export function scenarioLayout(library: ScenarioLibrary, scenario: Scenario,
    rememberedBase?: DirectoryLike): FolderLayout {
    const novaFiles = scenario.ownNovaFiles ?? library.base ?? rememberedBase;
    if (!novaFiles) {
        throw new FolderLayoutError(`"${scenario.id}" has plug-ins but no Nova Files `
            + 'this browser can reach. Pick the base game\'s Nova Files folder once; '
            + 'it is remembered for every scenario that needs it.');
    }
    if (!scenario.ownNovaFiles) {
        console.info(scenario.unreadableNovaFiles
            ? `"${scenario.id}/Nova Files" could not be read here (a link?); `
            + `using the base Nova Files ("${novaFiles.name}").`
            : `"${scenario.id}" uses the base Nova Files ("${novaFiles.name}").`);
    }
    return {
        novaFiles,
        ...(scenario.plugIns ? { plugIns: scenario.plugIns } : {}),
        notes: scenario.notes,
    };
}
