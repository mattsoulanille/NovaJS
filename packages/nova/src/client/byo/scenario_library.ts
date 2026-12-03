/**
 * ============================================================================
 * Scenario libraries: the folder the player picks (docs/byo_data.md)
 * ============================================================================
 *
 * A player may pick ONE game folder, or a LIBRARY: a folder of scenarios
 * (the base game with some plug-ins, total conversions with their own Nova
 * Files...). Both are read with the same rules; a single game is a library
 * of one scenario. THE RECOMMENDED LAYOUT (Matthew, 2026-12-01):
 *
 *     <library>/
 *       Nova Files/          the base game, for plug-in-only scenarios
 *       Plug-ins/            (optional) the base game's own plug-ins
 *       Pilots/              (optional) the base game's original pilots
 *       Scenarios/
 *         Acheron/           a scenario: Plug-ins/ and/or its own Nova Files/
 *         EV Override/
 *
 * The library root itself is listed as the scenario "EV Nova" (the base
 * game with its Plug-ins); each folder in Scenarios/ is one scenario. The
 * older layouts keep working: scenario folders directly in the picked
 * folder (a flat library), one game folder, the Nova Files folder alone.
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
 *     library's BASE for the plug-in-only scenarios inside it. In a
 *     library it is called "EV Nova"; picked alone it keeps its folder's
 *     name (the scenario id is the name of the folder holding Nova Files /
 *     Plug-ins / Pilots, Matthew's ruling);
 *   - every folder in P's "Scenarios" folder (any case) that is a scenario
 *     is one, and so is every child folder of P that is a scenario.
 *   No scenario: an error saying what to pick.
 *
 * Inside a scenario:
 *   NOVA FILES   its own "Nova Files" (any case) when it can be listed (a
 *                symlink "Nova Files -> ../../Nova Files" counts if the
 *                browser follows it) AND holds a data file; else one inside
 *                an app bundle, "<name>.app/Contents/Resources/Nova Files"
 *                (Ashen Galaxy ships so); else the library's base; else
 *                the base Nova Files the player was asked for once and the
 *                browser remembers (boot.ts). A "Nova Files" with no data
 *                file in it (empty, or only a .DS_Store, readmes,
 *                pictures: the not-a-plug-in rule, novaparse
 *                not_data_names.ts) is the same as none: Polycon ships an
 *                empty one beside plug-ins that go on the stock game
 *                (Matthew, 2026-12-02), and used alone it was a total
 *                conversion with no data at all. Its plug-ins load as they
 *                do everywhere: each loose file its own plug-in, each
 *                folder one. A game made of several plug-in files that
 *                refer to each other's new ids goes in its own folder in
 *                Plug-ins, sharing one namespace (Polycon:
 *                "Plug-ins/Polycon/"; Matthew's ruling on #389).
 *   APP BUNDLES  only Contents/Resources/Nova Files is looked at: the
 *                bundle's executable and Contents/MacOS are never listed
 *                or read (memory: never read the original's code).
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
 *   .nplay       marks a scenario but is not needed; its contents are
 *                ignored (Matthew's sample is one byte: "it might just be
 *                for one of the various 'get nova to run on mac again'
 *                apps").
 */
import { isNotDataName } from 'novaparse/not_data_names';
import type { DirectoryLike, FileLike, FolderLayout } from './folder_layout.js';
import { FolderLayoutError, NOVA_FILES, PLUG_INS } from './folder_layout.js';

export interface Scenario {
    /** Its folder's name: the per-scenario pilots key. */
    readonly id: string;
    readonly folder: DirectoryLike;
    /** Its own Nova Files, when it has one the browser can list. */
    readonly ownNovaFiles?: DirectoryLike;
    /** It has a "Nova Files" entry the browser could not list (a symlink?). */
    readonly unreadableNovaFiles: boolean;
    /**
     * Where its own Nova Files is, relative to the scenario, when it is not
     * "Nova Files" itself ("Ashen Galaxy.app/Contents/Resources/Nova Files").
     */
    readonly novaFilesPath?: string;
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

/** Whether a Nova Files listing holds a file the loader would read. */
function holdsData(list: readonly Entry[]): boolean {
    return list.some(h => h.kind === 'file' && !isNotDataName(h.name));
}

/**
 * A Nova Files with data inside an app bundle of the scenario:
 * "<app>.app/Contents/Resources/Nova Files". The bundle named after the
 * scenario first (Ashen Galaxy has "Ashen Galaxy.app" and "Ashen Galaxy
 * CHEAT.app"), then by name. Only Contents and Contents/Resources are
 * listed on the way: never Contents/MacOS, never the executable.
 */
async function novaFilesInApp(scenarioName: string, list: readonly Entry[]):
    Promise<{ dir: DirectoryLike, path: string } | undefined> {
    const apps = list.filter((h): h is DirectoryLike => h.kind === 'directory'
        && h.name.toLowerCase().endsWith('.app'))
        .sort((a, b) => {
            const own = (h: DirectoryLike) =>
                h.name.toLowerCase() === `${scenarioName.toLowerCase()}.app` ? 0 : 1;
            return own(a) - own(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        });
    for (const app of apps) {
        const contents = findDirectory((await tryChildren(app)) ?? [], ['contents']);
        const resources = contents
            && findDirectory((await tryChildren(contents)) ?? [], ['resources']);
        const novaFiles = resources && findDirectory((await tryChildren(resources)) ?? [],
            [NOVA_FILES.toLowerCase()]);
        const inner = novaFiles && await tryChildren(novaFiles);
        if (novaFiles && inner && holdsData(inner)) {
            return {
                dir: novaFiles,
                path: `${app.name}/${contents.name}/${resources.name}/${novaFiles.name}`,
            };
        }
    }
    return undefined;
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
    let novaFilesPath: string | undefined;
    let unreadableNovaFiles = false;
    const novaList = novaEntry?.kind === 'directory' ? await tryChildren(novaEntry) : undefined;
    if (novaEntry?.kind === 'directory' && novaList && holdsData(novaList)) {
        ownNovaFiles = novaEntry;
    } else if (novaEntry && !novaList) {
        unreadableNovaFiles = true;
    }
    if (!ownNovaFiles && !unreadableNovaFiles) {
        const inApp = await novaFilesInApp(folder.name, list);
        if (inApp) {
            ownNovaFiles = inApp.dir;
            novaFilesPath = inApp.path;
            console.info(`Scenario "${folder.name}": its Nova Files is "${inApp.path}".`);
        }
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
        ...(novaFilesPath ? { novaFilesPath } : {}),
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
/** The name the library root is listed under when it holds scenarios. */
export const BASE_SCENARIO_NAME = 'EV Nova';

export async function scanLibrary(picked: DirectoryLike): Promise<ScenarioLibrary> {
    const list = await children(picked);
    let own = await readScenario(picked, list);
    const scenarios: Scenario[] = [];
    const scenariosFolder = findDirectory(list, ['scenarios']);
    const addChildren = async (folder: readonly Entry[]) => {
        for (const child of folder) {
            if (child.kind !== 'directory' || child === own?.ownNovaFiles
                || child === own?.plugIns || child === own?.pilots
                || child === scenariosFolder || child.name.startsWith('.')) {
                continue;
            }
            const inner = await tryChildren(child);
            const scenario = inner && await readScenario(child, inner);
            if (scenario) {
                scenarios.push(scenario);
            }
        }
    };
    if (scenariosFolder) {
        await addChildren((await tryChildren(scenariosFolder)) ?? []);
    }
    await addChildren(list);
    if (own && scenarios.length > 0) {
        // A library: its root is the base game, "EV Nova".
        own = { ...own, id: BASE_SCENARIO_NAME };
    }
    if (own) {
        scenarios.unshift(own);
    }
    if (scenarios.length === 0 && looksLikeNovaFilesFolder(picked, list)) {
        return {
            name: picked.name,
            base: picked,
            scenarios: [{
                id: picked.name, folder: picked, ownNovaFiles: picked,
                unreadableNovaFiles: false, pluginCount: 0,
                hasNplay: false, skipped: [],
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

/**
 * Advice for a scenario that failed on an id its data does not define
 * (`message`) when its Plug-ins holds several loose data files (`paths`:
 * the loaded files' canonical paths): they may be one game whose files
 * refer to each other's new ids, which works only from one folder in
 * Plug-ins, one namespace (Polycon; Matthew's ruling on #389).
 */
export function packFolderHint(scenarioId: string, paths: readonly string[],
    message: string): string | undefined {
    if (!message.includes('is not defined by any data source')) {
        return undefined;
    }
    const loose = paths.filter(p => p.startsWith(`${PLUG_INS}/`)
        && !p.slice(PLUG_INS.length + 1).includes('/')
        && !isNotDataName(p.slice(PLUG_INS.length + 1)));
    if (loose.length < 2) {
        return undefined;
    }
    return `If the ${loose.length} files in its Plug-ins are one game made of several `
        + 'files, put them together in a folder inside Plug-ins (such as '
        + `"Plug-ins/${scenarioId}/"), so that they share their ids.`;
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
