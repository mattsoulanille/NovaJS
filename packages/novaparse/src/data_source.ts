/**
 * ============================================================================
 * Where the loader's bytes come from (docs/byo_data.md)
 * ============================================================================
 *
 * The loader (IDSpaceHandler, readNovaFile, the data fingerprint) never
 * touches a filesystem API itself: it asks a NovaDataSource to list
 * directories and read files. Two sources exist:
 *
 *   NodeDataSource   the game server, tools and specs: real paths on disk,
 *                    data forks AND (on macOS) resource forks.
 *   BlobDataSource   a browser that brought its own files: an in-memory
 *                    tree of Blobs (File objects from a picked folder),
 *                    DATA FORKS ONLY — the web platform has no resource
 *                    forks, so a classic Mac plug-in (resources in the
 *                    resource fork, an empty data fork) cannot be read
 *                    there and is skipped with ResourceForkUnavailableError.
 *
 * Given the same data-fork files, both sources hand the loader the same
 * names and the same bytes, so the load order, the id spaces and the
 * plug-in flag / control-bit namespacing come out identical (pinned by
 * data_source_test.ts).
 *
 * Paths are '/'-separated strings in the source's own namespace: real
 * paths for the node source, paths under the picked folder for a blob
 * source. Joined with posix_path.ts, never node's `path`.
 */
import { joinPath, normalizePath } from "./posix_path.js";

/** Which fork of a file to read. */
export type Fork = "data" | "resource";

export interface NovaDataSource {
    /** For log lines: where the data is ("/srv/Nova_Data", "picked folder"). */
    readonly description: string;
    /** Whether readFile(p, "resource") can ever succeed. */
    readonly hasResourceForks: boolean;
    /**
     * Whether `p` is a directory. A missing entry is simply "not a
     * directory"; any other failure rejects (IDSpaceHandler skips an
     * unreadable plug-in on that).
     */
    isDirectory(p: string): Promise<boolean>;
    /** The raw entry names of directory `p`, in no particular order. */
    readdir(p: string): Promise<string[]>;
    /** The bytes of one fork of file `p`. */
    readFile(p: string, fork: Fork): Promise<ArrayBuffer>;
    /** `length` bytes of a fork, from `offset` on, without reading the rest. */
    readRange(p: string, fork: Fork, offset: number, length: number): Promise<ArrayBuffer>;
}

/**
 * A file the source cannot read because its resources live in a resource
 * fork and the source has none (a browser). Named so the loader's skip
 * report and the mount UI can say exactly what to do about it.
 */
export class ResourceForkUnavailableError extends Error {
    constructor(readonly filePath: string, readonly dataForkSize: number) {
        super(resourceForkMessage(filePath, dataForkSize));
        this.name = "ResourceForkUnavailableError";
    }
}

export function isResourceForkUnavailableError(e: unknown):
    e is ResourceForkUnavailableError {
    return e instanceof ResourceForkUnavailableError
        || (e instanceof Error && e.name === "ResourceForkUnavailableError");
}

function resourceForkMessage(filePath: string, dataForkSize: number): string {
    const name = filePath.slice(filePath.lastIndexOf("/") + 1);
    return dataForkSize === 0
        ? `"${name}" has no data — it is a Mac resource-fork plug-in, which`
        + " isn't supported here. Use the Windows .rez version of the plug-in."
        : `"${name}" has no .rez, .ndat or .npif extension, so it is read as a`
        + " Mac resource-fork plug-in, which isn't supported here. Use the"
        + " Windows .rez version of the plug-in.";
}

/** One file of a {@link BlobDataSource}. */
export interface BlobDataEntry {
    /** '/'-separated, relative to the source's root ("Nova Files/Nova Data 1.ndat"). */
    readonly path: string;
    readonly data: Blob | ArrayBuffer | Uint8Array;
    /** Last-modified time in ms, when known (File.lastModified). */
    readonly lastModified?: number;
}

/**
 * An in-memory tree of files (a picked folder's File objects, or bytes a
 * test hands in). Directories are implied by the files' paths. Data forks
 * only. Names are taken verbatim: a case-insensitive volume's "foo" and
 * "Foo" are two names here exactly as they are in a node readdir.
 */
export class BlobDataSource implements NovaDataSource {
    readonly hasResourceForks = false;
    private readonly files = new Map<string, BlobDataEntry>();
    private readonly directories = new Map<string, Set<string>>();

    constructor(entries: Iterable<BlobDataEntry>,
        readonly description = "picked folder") {
        this.directories.set("", new Set());
        for (const entry of entries) {
            const path = BlobDataSource.key(entry.path);
            this.files.set(path, { ...entry, path });
            let child = path;
            let parent = parentOf(path);
            for (;;) {
                let children = this.directories.get(parent);
                if (!children) {
                    children = new Set();
                    this.directories.set(parent, children);
                }
                children.add(child.slice(parent.length === 0 ? 0 : parent.length + 1));
                if (parent === "") {
                    break;
                }
                child = parent;
                parent = parentOf(parent);
            }
        }
    }

    /** Every file, in insertion order. */
    entries(): BlobDataEntry[] {
        return [...this.files.values()];
    }

    /** The entry at `p`, if it is a file. */
    entry(p: string): BlobDataEntry | undefined {
        return this.files.get(BlobDataSource.key(p));
    }

    async isDirectory(p: string): Promise<boolean> {
        return this.directories.has(BlobDataSource.key(p));
    }

    async readdir(p: string): Promise<string[]> {
        const children = this.directories.get(BlobDataSource.key(p));
        if (!children) {
            throw new Error(`ENOENT: no such directory in ${this.description}: ${p}`);
        }
        return [...children];
    }

    async readFile(p: string, fork: Fork): Promise<ArrayBuffer> {
        return toArrayBuffer(this.dataOf(p, fork));
    }

    async readRange(p: string, fork: Fork, offset: number,
        length: number): Promise<ArrayBuffer> {
        const part = await toArrayBuffer(
            this.dataOf(p, fork).slice(offset, offset + length));
        return whole(part, p, length);
    }

    private dataOf(p: string, fork: Fork) {
        const entry = this.files.get(BlobDataSource.key(p));
        if (!entry) {
            throw new Error(`ENOENT: no such file in ${this.description}: ${p}`);
        }
        if (fork === "resource") {
            throw new ResourceForkUnavailableError(p, byteSize(entry.data));
        }
        return entry.data;
    }

    /** The map key for a path: normalized, no leading "./" or "/", no trailing "/". */
    private static key(p: string): string {
        const normalized = normalizePath(p).replace(/\/+$/, "");
        if (normalized === "." || normalized === "/") {
            return "";
        }
        return normalized.replace(/^\.\//, "").replace(/^\//, "");
    }
}

function parentOf(p: string): string {
    const slash = p.lastIndexOf("/");
    return slash === -1 ? "" : p.slice(0, slash);
}

/** Refuses a part of a file that has been cut short since it was listed. */
function whole(part: ArrayBuffer, p: string, length: number): ArrayBuffer {
    if (part.byteLength !== length) {
        throw new Error(`${p} is shorter than it was when it was loaded`);
    }
    return part;
}

/** Where the filesystem keeps a fork (macOS for a resource fork). */
function forkPath(p: string, fork: Fork): string {
    return fork === "resource" ? normalizePath(joinPath(p, "..namedfork/rsrc")) : p;
}

function byteSize(data: Blob | ArrayBuffer | Uint8Array): number {
    if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        return data.byteLength;
    }
    return data.size;
}

async function toArrayBuffer(data: Blob | ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
    if (data instanceof ArrayBuffer) {
        return data;
    }
    if (data instanceof Uint8Array) {
        return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
            ? data.buffer as ArrayBuffer
            : data.slice().buffer;
    }
    return data.arrayBuffer();
}

/**
 * Real paths on disk. A resource fork is read through macOS's
 * `<file>/..namedfork/rsrc`. `fs` is imported lazily so that merely
 * importing novaparse never pulls node's fs into a browser bundle.
 */
export class NodeDataSource implements NovaDataSource {
    readonly hasResourceForks = true;
    readonly description: string;

    constructor(description = "filesystem") {
        this.description = description;
    }

    async isDirectory(p: string): Promise<boolean> {
        const fs = await import("fs");
        try {
            return (await fs.promises.stat(p)).isDirectory();
        } catch (e) {
            if ((e as { code?: string }).code === "ENOENT") {
                return false;
            }
            throw e;
        }
    }

    async readdir(p: string): Promise<string[]> {
        const fs = await import("fs");
        return fs.promises.readdir(p);
    }

    async readFile(p: string, fork: Fork): Promise<ArrayBuffer> {
        const fs = await import("fs");
        const data = await fs.promises.readFile(forkPath(p, fork));
        return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
            ? data.buffer as ArrayBuffer
            : data.buffer.slice(data.byteOffset,
                data.byteOffset + data.byteLength) as ArrayBuffer;
    }

    async readRange(p: string, fork: Fork, offset: number,
        length: number): Promise<ArrayBuffer> {
        const fs = await import("fs");
        const file = await fs.promises.open(forkPath(p, fork));
        try {
            const part = new Uint8Array(length);
            let have = 0;
            while (have < length) {
                const { bytesRead } = await file.read(part, have, length - have,
                    offset + have);
                if (bytesRead === 0) {
                    break;
                }
                have += bytesRead;
            }
            return whole(part.buffer.slice(0, have), p, length);
        } finally {
            await file.close();
        }
    }
}
