import {
    isModelsFolder, modelNumber, PluginModelFile, PluginModels,
} from "./plugin_models.js";
import { isNotAPluginError, readNovaFile } from "./read_nova_file.js";
import { isNotDataName } from "./not_data_names.js";
import {
    isResourceForkUnavailableError, NodeDataSource, NovaDataSource,
} from "./data_source.js";
import {
    basenamePath, extnamePath, joinPath, relativePath,
} from "./posix_path.js";
import { NovaResources, NovaResourceType, getEmptyNovaResources } from "./resource_parsers/resource_holder_base.js";
import { buildFlagNamespaceMap, FlagNamespaceMap, scanBaseFlagSet } from "./flag_namespace.js";
import {
    applyControlBitNamespaces, buildControlBitNamespaceMap, ControlBitNamespaceMap,
    scanBaseControlBitSet,
} from "./ncb_namespace.js";

class BadDirectoryStructureError extends Error { };

//const log = console.log;
const log = (_m: string) => { };

// Where the core data and (optionally) the plug-ins live, relative to the
// Nova_Data root. `novaPlugins: null` means "load no plug-ins at all" — used
// by tests so that results don't depend on which plug-ins happen to be
// installed in the developer's Nova_Data/Plug-ins directory.
export interface NovaSubPaths {
    novaFiles: string;
    novaPlugins: string | null;
}

export const DEFAULT_SUB_PATHS: NovaSubPaths = {
    novaFiles: "Nova\ Files",
    novaPlugins: "Plug-ins",
};

// Parses Nova Files and Plug-ins into resources
// without dealing with the interactions that resources might
// have with one another. A resource that references another resource
// will not use a globalID to do so. Also, ships, which, if they don't have
// a PICT available, will instead use the pict of the last ship to
// have the same baseImage, are not linked to the correct PICT at this stage.
// All interactions are handled by NovaParse.ts
/**
 * Names a plug-in's id/flag/control-bit namespace may not use: "nova" is
 * the stock namespace and "physical" is the save format's marker for a
 * bare physical control bit (nova/save_game). A plug-in file or directory
 * literally called one of these would collide (mis-homing or dropping its
 * bits on restore — review r12 M-2), so its prefix is suffixed and the
 * collision logged.
 */
export const RESERVED_PLUGIN_PREFIXES: ReadonlySet<string> =
    new Set(["nova", "physical"]);

/**
 * The order data files (and plug-ins) load in: ascending by name, compared
 * case-insensitively with the raw name as a tie-break.
 *
 * Case-insensitive because the original game reads its data off a
 * case-insensitive volume, so "Zealot.rez" sorts before "zzoverride.rez"
 * there rather than before every lowercase name. Written out rather than
 * using localeCompare because the order decides which plug-in's override of
 * an id wins AND the allocation of namespaced flag/control bits, both of
 * which must come out identical on every peer of a networked game — and
 * localeCompare depends on the host's locale and ICU build.
 */
export function comparePluginNames(a: string, b: string): number {
    const lowerA = a.toLowerCase();
    const lowerB = b.toLowerCase();
    if (lowerA !== lowerB) {
        return lowerA < lowerB ? -1 : 1;
    }
    return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * The file extensions a plug-in FILE's namespace prefix drops: the Nova
 * data-file and plug-in container extensions (read_nova_file.ts's
 * data-fork set, .ndat / .npif / .rez, plus the resource-fork .plug),
 * matched case-insensitively. Only the LAST extension, and only one of
 * these: "X 1.0.ndat" is "X 1.0", "X 1.0" (a classic Mac plug-in, which
 * usually has no extension at all) is "X 1.0", and "Music.mp3" stays
 * "Music.mp3". A plug-in DIRECTORY keeps its whole name.
 *
 * (Issue #310: the prefix used to be the text before the FIRST dot, so
 * "X 1.0" and "X 1.1" shared a namespace — their new ids collided and
 * their private Require/Contribute and control bits merged.)
 */
export const PLUGIN_FILE_EXTENSIONS: ReadonlySet<string> =
    new Set([".ndat", ".npif", ".plug", ".rez"]);

/**
 * The base name a Plug-ins entry's namespace is keyed by: a file's name
 * minus one {@link PLUGIN_FILE_EXTENSIONS} extension, a directory's whole
 * name.
 */
export function pluginBaseName(entryName: string,
    isDirectory: boolean = false): string {
    if (isDirectory) {
        return entryName;
    }
    const extension = extnamePath(entryName);
    return PLUGIN_FILE_EXTENSIONS.has(extension.toLowerCase())
        ? entryName.slice(0, -extension.length)
        : entryName;
}

/**
 * The namespace prefix for a Plug-ins entry: its {@link pluginBaseName},
 * re-keyed away from the reserved names.
 *
 * `claimedPrefixes` holds the prefixes the OTHER entries in the same
 * Plug-ins directory claim outright (their non-reserved base names), so a
 * re-key can never collide with a REAL plug-in that happens to be called
 * e.g. "nova-plugin": the suffix is appended again until the name is
 * neither reserved nor claimed (compared ignoring case, like the
 * conflict check in {@link resolvePluginEntries}). Deterministic — a pure
 * function of the directory's name list — so every peer of a networked
 * game re-keys identically.
 */
export function pluginPrefixFor(entryName: string,
    claimedPrefixes: ReadonlySet<string> = new Set(),
    { isDirectory = false }: { isDirectory?: boolean } = {}): string {
    const prefix = pluginBaseName(entryName, isDirectory);
    if (!RESERVED_PLUGIN_PREFIXES.has(prefix)) {
        return prefix;
    }
    const claimed = new Set([...claimedPrefixes].map(p => p.toLowerCase()));
    let rekeyed = prefix;
    do {
        rekeyed += "-plugin";
    } while (RESERVED_PLUGIN_PREFIXES.has(rekeyed)
        || claimed.has(rekeyed.toLowerCase()));
    console.warn(`Plug-in "${entryName}" uses the reserved namespace `
        + `"${prefix}"; it is loaded as "${rekeyed}".`);
    return rekeyed;
}

/** One entry of a Plug-ins directory, in load order, with its namespace. */
export interface PluginEntry {
    /** The entry's name in the Plug-ins directory. */
    readonly name: string;
    readonly path: string;
    /** Its id / flag / control-bit namespace (see pluginPrefixFor). */
    readonly prefix: string;
    readonly isDirectory: boolean;
    /**
     * Set when the entry could not even be stat'ed (EACCES, ELOOP, EIO):
     * it is skipped at load like an unparseable plug-in, but it is still
     * keyed (as a file) and still takes part in the conflict check,
     * because a conflict is a property of the directory's NAMES.
     */
    readonly statError?: unknown;
}

/**
 * Two or more entries of one Plug-ins directory resolve to the same
 * namespace prefix (compared ignoring case). Their new ids would
 * overwrite each other and their private flag and control bits would
 * merge, so this is fatal: the game server refuses to start on it
 * (nova/src/server/parsing/load_nova_parse.ts) rather than serve a
 * silently merged data set.
 */
export class PluginPrefixConflictError extends Error {
    constructor(readonly pluginsPath: string,
        /** Each group of entry names sharing one prefix, in load order. */
        readonly conflicts: readonly (readonly string[])[]) {
        super(`Plug-in name conflict in ${pluginsPath}: `
            + conflicts.map(names => names.map(n => `"${n}"`).join(" and ")
                + " resolve to the same plug-in namespace").join("; ")
            + ". A plug-in's namespace is its file name minus the extension"
            + ` (${[...PLUGIN_FILE_EXTENSIONS].join(", ")}), or a folder's`
            + " whole name, compared ignoring case. Rename or remove one"
            + " of them.");
        this.name = "PluginPrefixConflictError";
    }
}

export function isPluginPrefixConflictError(e: unknown):
    e is PluginPrefixConflictError {
    return e instanceof PluginPrefixConflictError
        || (e instanceof Error && e.name === "PluginPrefixConflictError");
}

/**
 * Lists a Plug-ins directory in load order and keys every entry's
 * namespace, rejecting with {@link PluginPrefixConflictError} when two
 * entries share one. Reads only the directory listing and each entry's
 * stat, so it runs before any resource is parsed.
 */
export async function resolvePluginEntries(pluginsPath: string,
    source: NovaDataSource = defaultNodeSource): Promise<PluginEntry[]> {
    if (!(await source.isDirectory(pluginsPath))) {
        throw new BadDirectoryStructureError("Plug-ins must be a directory. Got " + pluginsPath + " instead");
    }

    if (!(basenamePath(pluginsPath) == "Plug-ins")) {
        console.warn("Plug-ins parser given a directory called " + basenamePath(pluginsPath) + " instead of Plug-ins");
    }

    // Plug-ins load in NAME ORDER, so a later-named plug-in's override
    // of an id wins over an earlier-named one's ("Any resources in an
    // Nova plugin file automatically replace same-numbered resources in
    // Nova's main files" — EVN Bible, Part II; within the folder, last
    // loaded wins). That is what the original engine does: its own
    // pilot-log "Plugins loaded:" list comes out in ascending name
    // order, and the community naming conventions that rely on it
    // ("ARPIATweaks.rez" patching "ARPIA2 - Data 1.rez", a
    // "zzoverride.rez" that must beat everything) only work if the
    // LAST name wins. Loading in reverse instead silently dropped
    // Extra Outfits' extra Spica stellar whenever the alphabetically
    // earlier "arpia" plug-in, which overrides the same sÿst 144, was
    // installed alongside it. Measured on the original (wave 58,
    // docs/reference_experiments.md): top-level plug-ins load in
    // case-INsensitive name order ("k low" < "M top" < "t low"), last
    // wins, regardless of the order the files were created in.
    //
    // A FOLDER in Plug-ins is one plug-in, by design (Matthew's id
    // namespacing): its files share the folder's namespace, so their new
    // ids never overwrite another plug-in's; plug-ins overwrite each other
    // only where they both edit an id the stock Nova Files define. The
    // folder loads at its own sorted position, its files in sorted order
    // inside it (addDirectory, one level deep). The original (Mac 1.1.1)
    // differs on purpose: it ignores every sub-folder of Plug-ins and the
    // files in it (wave 58; ruling 2026-11-27: keep NovaJS's folders).
    //
    // The sort is explicit rather than trusting readdir: on macOS
    // readdir happens to come back sorted, but that is not guaranteed
    // on every filesystem, and both which override wins and the
    // allocation of namespaced Require/Contribute flag and control bits
    // (which follows this order) must be identical on every peer of a
    // networked game. It is case-insensitive, like the case-insensitive
    // volumes the original game's data lives on, with the raw name as a
    // tie-break so the result is still a total, locale-independent
    // order. It sorts the raw entry NAMES, so how a name is turned into
    // a prefix never changes the order.
    const fileNames = (await readdir(source, pluginsPath)).sort(comparePluginNames);

    // The stat is per entry and isolated: isDirectory rejects on anything
    // but ENOENT (EACCES, ELOOP, EIO), and an unreadable entry must be
    // skipped like an unparseable one, not take the whole id space
    // ("core data load failed") with it.
    const stated = await Promise.all(fileNames.map(async name => {
        const entryPath = joinPath(pluginsPath, name);
        try {
            return { name, path: entryPath, isDirectory: await source.isDirectory(entryPath) };
        } catch (statError) {
            return { name, path: entryPath, isDirectory: false, statError };
        }
    }));

    // The prefixes claimed outright by entries whose names are NOT
    // reserved, so pluginPrefixFor can re-key a reserved name without
    // colliding with a real plug-in called e.g. "nova-plugin".
    const claimedPrefixes = new Set(stated
        .map(e => pluginBaseName(e.name, e.isDirectory))
        .filter(p => !RESERVED_PLUGIN_PREFIXES.has(p)));
    const entries: PluginEntry[] = stated.map(e => ({
        ...e,
        prefix: pluginPrefixFor(e.name, claimedPrefixes,
            { isDirectory: e.isDirectory }),
    }));

    // Two entries with one prefix — "Foo.rez" beside "Foo.ndat", a folder
    // "Foo" beside "Foo.rez", or "foo.rez" beside "Foo.ndat" — are a hard
    // error (the maintainer's ruling on #310). Compared ignoring case on
    // every host: the original game's data lives on case-insensitive
    // volumes, where "Foo" and "foo" ARE one name, and whether a data set
    // loads must not depend on the filesystem it was copied to.
    const byPrefix = new Map<string, string[]>();
    for (const entry of entries) {
        const key = entry.prefix.toLowerCase();
        byPrefix.set(key, [...(byPrefix.get(key) ?? []), entry.name]);
    }
    const conflicts = [...byPrefix.values()].filter(names => names.length > 1);
    if (conflicts.length > 0) {
        throw new PluginPrefixConflictError(pluginsPath, conflicts);
    }
    return entries;
}

/**
 * What the plug-ins did to ids other data had already defined, gathered
 * while they load (IDSpaceHandler.getOverrideReport).
 */
export interface PluginOverrideReport {
    /**
     * Stock resources a plug-in replaced (each counted once, however many
     * plug-ins replace it). Normal plug-in behaviour, so only counted.
     */
    readonly stockOverrides: number;
    /**
     * Each time a plug-in file replaced a resource a DIFFERENT plug-in file
     * had already written, in load order, deduplicated. The later file's
     * copy is the one the game uses.
     */
    readonly clashes: readonly PluginOverrideClash[];
    /**
     * Every plug-in file, relative to Plug-ins, in load order (the order
     * the compact log is sorted in).
     */
    readonly fileOrder: readonly string[];
}

export interface PluginOverrideClash {
    /** The resource type, e.g. "spöb". */
    readonly type: string;
    /** The id the plug-ins wrote it under (the stock id for an override). */
    readonly id: string;
    /** The replaced copy: its resource name, and its file relative to Plug-ins. */
    readonly replacedName: string;
    readonly replacedFile: string;
    /** The winning copy, likewise. */
    readonly byName: string;
    readonly byFile: string;
}

/** How many example resources a compact override-log line names. */
export const OVERRIDE_LOG_EXAMPLES = 3;

/**
 * The load-log lines for a {@link PluginOverrideReport}. Empty when no
 * plug-in replaced anything; otherwise one summary line, then:
 *
 * - compact (the default): one line per (earlier plug-in file -> later
 *   plug-in file, resource type) with the count and up to
 *   {@link OVERRIDE_LOG_EXAMPLES} examples, sorted by load order (the
 *   later file, then the earlier one, then the type as first met), e.g.
 *   `spöb: Planet Rico -> singularity/Singularity1.plug: 1 (516 "Gravit Station" -> "Wormhole")`.
 *   Clashes between two files of ONE plug-in folder (which share its
 *   namespace, so they are the plug-in's own business) collapse to one
 *   line per folder: `arpia/ (between its own files): 13 (shïp 448 "Hayai", ...)`.
 * - `full`: one line per replaced resource, e.g.
 *   `spöb 516 "Gravit Station" (Planet Rico) replaced by "Wormhole" (singularity/Singularity1.plug)`.
 *
 * NovaParse picks `full` when the environment variable
 * NOVA_PLUGIN_OVERRIDE_LOG is "full" (nova_parse.ts pluginOverrideLog).
 */
export function describePluginOverrideReport(report: PluginOverrideReport,
    { full = false }: { full?: boolean } = {}): string[] {
    const { stockOverrides, clashes } = report;
    if (stockOverrides === 0 && clashes.length === 0) {
        return [];
    }
    const count = (n: number, noun: string) =>
        `${n} ${noun}${n === 1 ? "" : "s"}`;
    const summary = `plug-ins override ${count(stockOverrides, "stock resource")}`
        + (clashes.length === 0 ? "" : `; ${count(clashes.length, "resource")}`
            + " replaced by a later-loaded plug-in:");
    if (full) {
        return [summary, ...clashes.map(c =>
            `${c.type} ${c.id} ${JSON.stringify(c.replacedName)} (${c.replacedFile})`
            + ` replaced by ${JSON.stringify(c.byName)} (${c.byFile})`)];
    }

    const loadIndex = new Map(report.fileOrder.map((f, i) => [f, i]));
    const indexOf = (file: string) => loadIndex.get(file) ?? Number.MAX_SAFE_INTEGER;
    const folderOf = (file: string) =>
        file.includes("/") ? file.slice(0, file.indexOf("/")) : null;
    const typeOrder = new Map<string, number>();
    interface Group {
        readonly label: string;
        readonly sortKey: readonly number[];
        readonly examples: string[];
        n: number;
    }
    const groups = new Map<string, Group>();
    for (const c of clashes) {
        if (!typeOrder.has(c.type)) {
            typeOrder.set(c.type, typeOrder.size);
        }
        const folder = folderOf(c.byFile);
        const ownFolder = folder !== null && folder === folderOf(c.replacedFile);
        const key = ownFolder ? `folder ${folder}`
            : JSON.stringify([c.replacedFile, c.byFile, c.type]);
        let group = groups.get(key);
        if (group === undefined) {
            group = {
                label: ownFolder ? `${folder}/ (between its own files)`
                    : `${c.type}: ${c.replacedFile} -> ${c.byFile}`,
                sortKey: [indexOf(c.byFile), indexOf(c.replacedFile),
                    typeOrder.get(c.type)!],
                examples: [], n: 0,
            };
            groups.set(key, group);
        }
        group.n++;
        if (group.examples.length < OVERRIDE_LOG_EXAMPLES) {
            const names = c.replacedName === c.byName
                ? JSON.stringify(c.byName)
                : `${JSON.stringify(c.replacedName)} -> ${JSON.stringify(c.byName)}`;
            group.examples.push(`${ownFolder ? c.type + " " : ""}${c.id} ${names}`);
        }
    }
    const sorted = [...groups.values()].sort((a, b) => {
        for (let i = 0; i < a.sortKey.length; i++) {
            if (a.sortKey[i] !== b.sortKey[i]) {
                return a.sortKey[i] - b.sortKey[i];
            }
        }
        return 0;
    });
    return [summary, ...sorted.map(g => `${g.label}: ${g.n} (`
        + g.examples.join(", ") + (g.n > g.examples.length ? ", ..." : "") + ")")];
}

class IDSpaceHandler {
    private globalResources: Promise<NovaResources | Error>;
    private tmpBuildingResources: NovaResources;
    private novaFilesPath: string;
    // null when plug-in loading is explicitly disabled.
    private novaPluginsPath: string | null;
    // The Plug-ins directory's entries, in load order, keyed by prefix
    // (resolvePluginEntries). Rejects on a plug-in prefix conflict.
    private pluginEntries: Promise<PluginEntry[]>;
    // Plug-in id prefixes in the order they were first loaded. This is the
    // order the Require/Contribute flag namespaces are allocated in (see
    // flag_namespace.ts), so it must be — and is — a pure function of the
    // Plug-ins directory's contents (see addNovaPluginsDirectory).
    private pluginPrefixOrder: string[] = [];
    // The stock flag bits, snapshotted after the base "Nova Files" load and
    // before any plug-in does; and the finished mapping. Both are set by
    // build(); read the map through getFlagMap().
    private baseFlagSet: Set<number> | null = null;
    private flagMap: FlagNamespaceMap | null = null;
    // Likewise for the control bits (ncb_namespace.ts): the stock base set
    // and the finished mapping. Unlike the flag map, which parsers consult
    // on demand, this one is APPLIED to the raw resources once in build().
    private baseControlBitSet: Set<number> | null = null;
    private controlBitMap: ControlBitNamespaceMap | null = null;
    // The override report's bookkeeping (see noteWrite): which plug-in
    // FILE (relative to Plug-ins) last wrote each resource a plug-in wrote,
    // keyed "<type> <globalID>" (a resource missing here is stock data),
    // the stock resources replaced, and the clashes in load order.
    private pluginWriters = new Map<string, string>();
    private stockOverrides = new Set<string>();
    private clashes = new Map<string, PluginOverrideClash>();
    private pluginFileOrder: string[] = [];
    // Every data file the load opened or tried to open (Nova Files first,
    // then the plug-ins), in order, and every file it skipped, with why
    // (a skipped file is in both lists): the load
    // report (getLoadReport). The data fingerprint (data_fingerprint.ts)
    // plans the same order without parsing anything; a spec pins the two
    // together.
    private readFiles: string[] = [];
    private skippedFiles: SkippedDataFile[] = [];
    // The plug-ins' 3D models, in load order (plugin_models.ts).
    private modelFiles: PluginModelFile[] = [];
    private readonly source: NovaDataSource;

    /**
     * `source` (data_source.ts) is where the bytes come from: the
     * filesystem by default, a browser's picked folder for bring-your-own
     * data. Paths are joined in the source's own namespace ('/'-separated).
     */
    constructor(novaPath: string,
        { novaFiles, novaPlugins }: NovaSubPaths = DEFAULT_SUB_PATHS,
        source: NovaDataSource = defaultNodeSource) {

        this.source = source;
        this.novaFilesPath = joinPath(novaPath, novaFiles);
        this.novaPluginsPath = novaPlugins === null
            ? null : joinPath(novaPath, novaPlugins);
        this.tmpBuildingResources = getEmptyNovaResources();
        // A null plug-ins path is an explicit opt-out, not an error: the
        // caller wants base "Nova Files" data only.
        this.pluginEntries = this.novaPluginsPath === null
            ? Promise.resolve([])
            : resolvePluginEntries(this.novaPluginsPath, source);
        // Observed through build() and getPluginEntries(); merely
        // constructing over a broken Plug-ins directory must not itself
        // produce an unhandled rejection.
        this.pluginEntries.catch(() => { });
        this.globalResources = this.build().catch((e: Error) => {
            // Catch all promise rejections. They are instead handled when getting ID spaces.
            return e;
        });
    }

    private async build() {
        // First, so a plug-in name conflict fails the load before any
        // resource is parsed.
        const pluginEntries = await this.pluginEntries;
        await this.addNovaFilesDirectory(this.novaFilesPath);
        // The base set of the flag space is defined by the stock data alone,
        // so it is taken now, before a plug-in can override anything.
        this.baseFlagSet = scanBaseFlagSet(this.tmpBuildingResources);
        this.baseControlBitSet = scanBaseControlBitSet(this.tmpBuildingResources);
        await this.addNovaPluginsDirectory(pluginEntries);
        // Allocate every plug-in-private flag bit up front, from the whole
        // loaded data set, so the mapping never depends on the order in
        // which resources later happen to be parsed (which is on demand).
        this.flagMap = buildFlagNamespaceMap(this.tmpBuildingResources,
            this.baseFlagSet, this.pluginPrefixOrder);
        // Same for the control bits, and then rewrite every NCB expression
        // in the raw resources to physical bit numbers, so no parser (and
        // nothing in the game) ever sees a raw plug-in bit number.
        this.controlBitMap = buildControlBitNamespaceMap(
            this.tmpBuildingResources, this.baseControlBitSet,
            this.pluginPrefixOrder);
        applyControlBitNamespaces(this.tmpBuildingResources, this.controlBitMap);
        return this.tmpBuildingResources;
    }

    /**
     * The Require/Contribute flag namespace mapping for the loaded data.
     * Rejects like getIDSpace when the core data failed to load.
     */
    public async getFlagMap(): Promise<FlagNamespaceMap> {
        const result = await this.globalResources;
        if (result instanceof Error) {
            throw result;
        }
        if (this.flagMap === null) {
            throw new Error("Flag namespace map was not built");
        }
        return this.flagMap;
    }

    /**
     * The control-bit namespace mapping for the loaded data (already
     * applied to the raw resources). Rejects like getIDSpace when the core
     * data failed to load.
     */
    public async getControlBitMap(): Promise<ControlBitNamespaceMap> {
        const result = await this.globalResources;
        if (result instanceof Error) {
            throw result;
        }
        if (this.controlBitMap === null) {
            throw new Error("Control bit namespace map was not built");
        }
        return this.controlBitMap;
    }

    /**
     * How many stock resources the plug-ins replaced, and every resource
     * one plug-in file replaced after another had written it (see
     * {@link PluginOverrideReport}). Rejects like getIDSpace when the core
     * data failed to load.
     */
    public async getOverrideReport(): Promise<PluginOverrideReport> {
        const result = await this.globalResources;
        if (result instanceof Error) {
            throw result;
        }
        return {
            stockOverrides: this.stockOverrides.size,
            clashes: [...this.clashes.values()],
            fileOrder: [...this.pluginFileOrder],
        };
    }

    /**
     * Every file the load read, in order, and every file it skipped and
     * why. Rejects like getIDSpace when the core data failed to load.
     */
    public async getLoadReport(): Promise<DataLoadReport> {
        const result = await this.globalResources;
        if (result instanceof Error) {
            throw result;
        }
        return {
            readFiles: [...this.readFiles],
            skippedFiles: [...this.skippedFiles],
        };
    }

    /** The 3D models in the plug-ins' files and `models` folders. */
    public async getPluginModels(): Promise<PluginModels> {
        const global = await this.getIDSpace();
        return new PluginModels(this.modelFiles, global,
            prefix => this.getIDSpaceUnsafe(prefix), this.source);
    }

    /** Plug-in prefixes in load (= flag namespace allocation) order. */
    public async getPluginPrefixOrder(): Promise<string[]> {
        const result = await this.globalResources;
        if (result instanceof Error) {
            throw result;
        }
        return [...this.pluginPrefixOrder];
    }

    /**
     * The Plug-ins directory's entries in load order with their prefixes,
     * known before any resource is parsed. Rejects with
     * PluginPrefixConflictError when two entries share a prefix (and with
     * BadDirectoryStructureError when the Plug-ins path is not a
     * directory); resolves to [] when plug-in loading is disabled.
     */
    public getPluginEntries(): Promise<PluginEntry[]> {
        return this.pluginEntries;
    }

    // Returns the IDSpace of namespace 'prefix'
    public async getIDSpace(prefix: string | null = null): Promise<NovaResources> {
        const result = await this.globalResources; // May be an error
        if (result instanceof Error) {
            throw result;
        }
        return this.getIDSpaceUnsafe(prefix);
    }

    // Gets the ID Space without requiring that everything be parsed
    // An ID space is a NovaResource that is constrained to a specific namespace, such as "plugin 1."
    // When it's asked for resources, it prepends all IDs given to it with
    // either "plugin 1:" or "nova:" depending on whether or not the ID already exists in the "nova"
    // namespace. It is used by nova resource parsers to reference other nova resources because those
    // references must occur in the correct namespace.
    //
    // `writerFile` (a plug-in file's path relative to Plug-ins) turns on
    // the override bookkeeping for the writes made through this space.
    private getIDSpaceUnsafe(prefix: string | null = null,
        writerFile?: string): NovaResources {
        const globalResources = this.tmpBuildingResources;

        if (prefix == null) {
            return globalResources;
        }

        return new Proxy(globalResources, {
            get: (target, resourceType) => {
                if (typeof resourceType === "symbol") {
                    console.warn("accessing resources by symbol");
                    return Reflect.get(target, resourceType);
                }

                let idList = Reflect.get(target, resourceType);
                if (!idList) {
                    Reflect.set(target, resourceType, {});
                    idList = Reflect.get(target, resourceType);
                }

                return new Proxy(idList, {

                    // Replace requests for 324 with prefix:324
                    // or nova:324 if nova:324 exists
                    get: (target, localID) => {
                        if (typeof localID === "symbol") {
                            console.warn("accessing ids by symbol");
                            return Reflect.get(target, localID);
                        }
                        const novaScopeValue = Reflect.get(target, "nova:" + localID);
                        if (novaScopeValue) {
                            return novaScopeValue;
                        }
                        else {
                            return Reflect.get(target, prefix + ":" + localID);
                        }
                    },

                    // Replace setting 324 with setting prefix:324
                    // or nova:324 if nova:324 exists
                    set: (target, localID, value) => {
                        if (typeof localID === "symbol") {
                            throw new Error("Can't set by symbol");
                        }

                        // Assume it exists in the nova prefix
                        let usedPrefix = "nova";
                        let globalID = usedPrefix + ":" + localID;
                        if (!Reflect.get(target, globalID)) {
                            // It doesn't, so use its own prefix.
                            usedPrefix = prefix;
                            globalID = usedPrefix + ":" + localID;
                        }

                        // Setting the globalID here is necessary because
                        // this is the only place where it is known whether the prefix
                        // is "nova" or prefix. It's not the best practice...
                        value.globalID = globalID;
                        value.prefix = usedPrefix;
                        // Also the only place the WRITING plug-in is known:
                        // for an override usedPrefix is "nova", and which
                        // plug-in actually wrote it would otherwise be lost.
                        value.writerPrefix = prefix;

                        if (writerFile !== undefined) {
                            this.noteWrite(String(resourceType), localID,
                                globalID, Reflect.get(target, globalID),
                                value, writerFile);
                        }

                        return Reflect.set(target, globalID, value);
                    }
                });
            }
        });
    }

    // The override bookkeeping for one plug-in write (getOverrideReport).
    // Replacing a stock resource is counted; replacing what ANOTHER
    // plug-in file wrote is a clash: two plug-ins overriding one stock id,
    // or two files of one plug-in folder (they share its namespace, so
    // their new ids meet too). New ids of different plug-ins live in
    // different namespaces and never meet, so they never clash here.
    //
    // A `vers` (the file's own version stamp; every plug-in carries vers 1
    // and 2, and nothing in the game reads them) is not game data, so it is
    // left out: it would add two lines per plug-in file and say nothing.
    private noteWrite(type: string, localID: string, globalID: string,
        existing: { name: string } | undefined, value: { name: string },
        writerFile: string) {
        if (type === NovaResourceType.vers) {
            return;
        }
        const key = type + " " + globalID;
        const previousFile = this.pluginWriters.get(key);
        this.pluginWriters.set(key, writerFile);
        if (existing === undefined) {
            return;
        }
        if (previousFile === undefined) {
            this.stockOverrides.add(key);
        } else if (previousFile !== writerFile) {
            const clash: PluginOverrideClash = {
                type, id: localID,
                replacedName: existing.name, replacedFile: previousFile,
                byName: value.name, byFile: writerFile,
            };
            // Deduplicated: one line however often the same clash recurs.
            this.clashes.set(JSON.stringify(clash), clash);
        }
    }

    // Adds the Nova Plug-ins directory, already listed, sorted and keyed
    // by resolvePluginEntries (which owns the load order and the plug-in
    // name-conflict check).
    //
    // Failure policy: a single broken third-party plug-in must NOT brick the
    // whole game. Each plug-in is parsed in isolation; if one fails to read or
    // parse (e.g. a missing/stripped resource fork throwing ENOENT), we log a
    // prominent error naming the exact file and the underlying exception, then
    // skip it and continue with the rest. Contrast with the core "Nova Files"
    // data, where a file that fails to read is fatal (see
    // addNovaFilesDirectory). In BOTH cases a single malformed resource inside
    // a readable file is dropped on its own, not with the file: see
    // readNovaFile. Two plug-ins sharing a prefix are fatal before this
    // runs (resolvePluginEntries).
    async addNovaPluginsDirectory(entries: readonly PluginEntry[]) {
        for (const entry of entries) {
            if (!this.pluginPrefixOrder.includes(entry.prefix)) {
                this.pluginPrefixOrder.push(entry.prefix);
            }

            // A readme, a picture, an archive, an .app: not a plug-in.
            if (isNotDataName(entry.name)) {
                this.noteNotData(entry.path);
                continue;
            }

            // An entry that could not be stat'ed is skipped like an
            // unparseable one (see PluginEntry.statError).
            if (entry.statError !== undefined) {
                this.reportSkipped(entry.path, entry.statError);
                continue;
            }

            if (entry.isDirectory) {
                log(entry.path + " is a directory");
                await this.addDirectory(entry.path, entry.prefix, /* fatalOnError */ false);
            }
            else {
                await this.addPluginSafe(entry.path, entry.prefix);
            }
        }
    }

    // Adds the Nova Files directory.
    //
    // Failure policy: the core data is required for anything to work, so a
    // file that fails to read propagates (is fatal) rather than being
    // swallowed. That is the FILE level. A malformed resource inside a
    // readable core file is isolated by readNovaFile exactly like one in a
    // plug-in (dropped and named, the rest of the file loads) — a deliberate
    // choice, reasoned in the comment there.
    async addNovaFilesDirectory(filePath: string) {
        if (!(await this.source.isDirectory(filePath))) {
            throw new BadDirectoryStructureError("Nova Files must be a directory. Got " + filePath + " instead");
        }

        await this.addDirectory(filePath, "nova", /* fatalOnError */ true);
    }

    // Adds a directory under a single ID prefix.
    // When fatalOnError is false (plug-in directories), a failure to read/parse
    // an individual file is logged and skipped rather than aborting everything.
    async addDirectory(dirPath: string, prefix: string, fatalOnError: boolean) {
        if (!(await this.source.isDirectory(dirPath))) {
            throw new BadDirectoryStructureError("Must be a directory. Got " + dirPath + " instead");
        }

        log("Adding Directory of plugins " + dirPath);

        // Sorted the same way, and for the same reason, as in
        // addNovaPluginsDirectory: which file's copy of a shared id wins
        // must not depend on the filesystem, and the last name wins.
        const fileNames = (await readdir(this.source, dirPath)).sort(comparePluginNames);
        const modelFolders: string[] = [];
        for (const name of fileNames) {
            const currentPath = joinPath(dirPath, name);
            // A folder inside a plug-in folder is not loaded (one level
            // only; the original loads no folders at all, wave 58). Said
            // plainly, rather than as a failed read with resource-fork
            // advice that doesn't apply.
            // (Nor does a folder inside Nova Files.)
            if (await this.source.isDirectory(currentPath).catch(() => false)) {
                if (!fatalOnError && isModelsFolder(name)) {
                    modelFolders.push(currentPath);
                    continue;
                }
                console.warn(`NovaParse: skipped the folder ${currentPath}:`
                    + (fatalOnError ? " only files directly inside Nova Files load."
                        : " only files directly inside a plug-in folder load."));
                continue;
            }
            if (fatalOnError) {
                // The core data: a file that cannot be read at all is
                // fatal, as ever — but a file that is not game data (a
                // stray picture or readme) or a Mac-fork file a browser
                // cannot read is skipped like a plug-in's.
                try {
                    await this.addPlugin(currentPath, prefix);
                } catch (e) {
                    if (!isNotAPluginError(e) && !isResourceForkUnavailableError(e)) {
                        throw e;
                    }
                    this.reportSkipped(currentPath, e);
                }
            } else {
                await this.addPluginSafe(currentPath, prefix);
            }
        }
        // Last, so that a model being worked on wins over the plug-in's packed
        // one, whatever the packed file is called.
        for (const folder of modelFolders) {
            await this.addModels(folder, prefix);
        }
    }

    // Lists a plug-in's 3D models. They are only read once something asks
    // for them, and a folder that cannot be listed costs only its models.
    private async addModels(dirPath: string, prefix: string) {
        try {
            const names = (await readdir(this.source, dirPath)).sort(comparePluginNames);
            for (const name of names) {
                const number = modelNumber(name);
                if (number !== undefined) {
                    this.modelFiles.push({
                        path: joinPath(dirPath, name), number, prefix,
                    });
                } else if (/\.glb$/i.test(name)) {
                    console.warn(`NovaParse: skipped the model ${joinPath(dirPath, name)}:`
                        + " its name must start with its rlëD's number");
                }
            }
        } catch (e) {
            console.warn(`NovaParse: skipped the models in ${dirPath}:`, e);
        }
    }

    // Wraps addPlugin so that a single unreadable/corrupt plug-in doesn't take
    // down the entire id space. Loudly logs the offending file and the
    // underlying error, then continues.
    async addPluginSafe(filePath: string, prefix: string): Promise<boolean> {
        try {
            return await this.addPlugin(filePath, prefix);
        } catch (e) {
            this.reportSkipped(filePath, e);
            return false;
        }
    }

    // reportSkippedPlugin, plus the load report's record of the skip.
    private reportSkipped(filePath: string, e: unknown) {
        this.skippedFiles.push({
            path: filePath,
            reason: e instanceof Error ? e.message : String(e),
            resourceForkOnly: isResourceForkUnavailableError(e),
            notAPlugin: isNotAPluginError(e),
        });
        reportSkippedPlugin(filePath, e);
    }

    // A file skipped by name (isNotDataName): listed, not warned about.
    private noteNotData(filePath: string) {
        this.skippedFiles.push({
            path: filePath, reason: "not game data (by its name)",
            resourceForkOnly: false, notAPlugin: true,
        });
    }

    // Adds a Nova Plug-in
    async addPlugin(filePath: string, prefix: string) {
        // Can't await this.getIDSpace because that causes an infinite loop
        // (getIDSpace awaits this.globalResources which depends on this function)

        if (isNotDataName(basenamePath(filePath))) {
            this.noteNotData(filePath);
            return false;
        }

        log("Parsing " + filePath + " under prefix " + prefix);

        // This is the correct ID space because even though a plugin named,
        // for example, "cats", might have a resource that overwrites a nova resource,
        // that resource should still have access to all the other stuff in "cats"
        // A plug-in file is named in the override report by its path
        // relative to Plug-ins ("singularity/Singularity1.plug"); the stock
        // data is not tracked.
        const writerFile = prefix === "nova" || this.novaPluginsPath === null
            ? undefined
            : relativePath(this.novaPluginsPath, filePath);
        if (writerFile !== undefined) {
            this.pluginFileOrder.push(writerFile);
        }
        this.readFiles.push(filePath);
        const resourceCount = await readNovaFile(filePath,
            this.getIDSpaceUnsafe(prefix, writerFile), this.source,
            // Only plug-ins have models, as with folders of them.
            prefix === "nova" ? undefined : (number, place) =>
                this.modelFiles.push({ path: filePath, place, number, prefix }));

        // A .plug / .ndat / .rez that parsed to zero resources almost always
        // means its resource fork is present-but-empty. On macOS the resource
        // fork lives in an extended attribute (com.apple.ResourceFork); copying
        // through a filesystem/tool that drops xattrs (zip, some cp, cloud sync,
        // git) silently strips it, leaving a forkless file that reads clean but
        // empty. Warn loudly so this doesn't manifest as mysteriously missing
        // ships/systems/planets down the line.
        if (resourceCount === 0 && likelyHasResources(filePath)) {
            console.warn(
                "\n" +
                "********************************************************************\n" +
                "NovaParse: plug-in parsed to ZERO resources:\n" +
                "    " + filePath + "\n" +
                "Its resource fork is likely empty. On macOS the resource fork is an\n" +
                "extended attribute; copying via a tool that drops xattrs (zip, some\n" +
                "cp invocations, cloud sync, git) silently strips it. Re-copy the\n" +
                "file preserving its resource fork (e.g. `cp -p`, `ditto`, or a DMG).\n" +
                "********************************************************************\n",
            );
        }

        return true;
    }
}

// Files that are expected to carry Nova resources. A zero-resource read from
// one of these is suspicious (empty/stripped resource fork).
function likelyHasResources(filePath: string): boolean {
    const ext = lowerExtname(filePath);
    // Classic Mac resource-fork plug-ins often have no extension at all.
    return PLUGIN_FILE_EXTENSIONS.has(ext) || ext === "";
}

// The extension the file-type checks above compare against. Lowercased so a
// plug-in folder from a case-insensitive volume ("Music.MP3", "Intro.MOV")
// is classified the same way as its lowercase twin.
function lowerExtname(filePath: string): string {
    return extnamePath(filePath).toLowerCase();
}

// NOT_DATA_EXTENSIONS / isNotDataName: not_data_names.ts (the page uses them too).
export { NOT_DATA_EXTENSIONS, isNotDataName } from "./not_data_names.js";

// The loud "this plug-in was skipped" report: names the exact file and the
// underlying error, so a missing resource fork, a permission problem or a
// corrupt resource is diagnosable from the log alone.
function reportSkippedPlugin(filePath: string, e: unknown): void {
    if (isNotAPluginError(e)) {
        console.info("NovaParse: " + e.message);
        return;
    }
    if (isResourceForkUnavailableError(e)) {
        // A browser's picked folder (no resource forks at all): the error
        // says what to do; the xattr advice below does not apply.
        console.warn("NovaParse: skipped " + filePath + ": " + e.message);
        return;
    }
    console.error(
        "\n" +
        "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n" +
        "NovaParse: FAILED to load plug-in file and SKIPPED it:\n" +
        "    " + filePath + "\n" +
        "Underlying error: " + errorDetail(e) + "\n" +
        "This plug-in's resources will be missing from the game. If it is a\n" +
        "macOS resource-fork file, check that its resource fork survived any\n" +
        "copy/transfer (see the xattr gotcha noted in addPlugin).\n" +
        "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n",
        e,
    );
}

// Renders an unknown thrown value into a readable, information-preserving
// string (name, message, code, and stack when available).
function errorDetail(e: unknown): string {
    if (e instanceof Error) {
        const code = (e as NodeJS.ErrnoException).code;
        const codePart = code ? " [" + code + "]" : "";
        return e.name + codePart + ": " + e.message + (e.stack ? "\n" + e.stack : "");
    }
    return String(e);
}

// The entries of a directory, minus dotfiles (.DS_Store and friends), in
// whatever order the source returns them: callers sort.
export async function readdir(source: NovaDataSource, dirPath: string):
    Promise<Array<string>> {
    return (await source.readdir(dirPath)).filter(p => p[0] !== '.');
}

const defaultNodeSource = new NodeDataSource();

/** A file the load skipped (see IDSpaceHandler.getLoadReport). */
export interface SkippedDataFile {
    /** The path in the data source's namespace. */
    readonly path: string;
    readonly reason: string;
    /** It is a Mac resource-fork file and the source has no resource forks. */
    readonly resourceForkOnly: boolean;
    /** It is not a plug-in at all (a readme, a picture): no warning needed. */
    readonly notAPlugin: boolean;
}

export interface DataLoadReport {
    /** Every data file opened or tried, in load order (skipped ones too). */
    readonly readFiles: readonly string[];
    readonly skippedFiles: readonly SkippedDataFile[];
}



export { IDSpaceHandler, BadDirectoryStructureError };
