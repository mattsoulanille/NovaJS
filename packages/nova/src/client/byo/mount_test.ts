import 'jasmine';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { BlobDataSource } from 'novaparse/data_source';
import { computeDataFingerprint } from 'novaparse/data_fingerprint';
import { buildResourceFork, buildRez } from 'resource_fork/write';
import type { DirectoryLike, FileLike, FolderLayout } from './folder_layout.js';
import { fingerprintScenario, listScenario } from './mount.js';

// Mounting a scenario (mount.ts, docs/byo_data.md): the fingerprint the
// page computes reading up to four files at once, whatever order the
// reads finish in, is the loader's own (novaparse computeDataFingerprint,
// one file after another); and the per-file digest cache (IndexedDB,
// keyed by path, size and modification time) answers an unchanged file
// without reading it and never a changed one.

const SYNTHETIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
    '../../../../test_fixtures/synthetic/Nova Files/Synthetic Data.ndat');

/** A minimal in-memory IndexedDB: what folder_store.ts uses of it. */
function fakeIndexedDb() {
    const stores = new Map<string, Map<string, unknown>>();
    const request = <T>(run: () => T) => {
        const r: { result?: T, error?: unknown, onsuccess?: () => void } = {};
        queueMicrotask(() => {
            r.result = run();
            r.onsuccess?.();
        });
        return r;
    };
    const db = {
        objectStoreNames: { contains: (name: string) => stores.has(name) },
        createObjectStore: (name: string) => stores.set(name, new Map()),
        close: () => undefined,
        transaction(name: string) {
            const store = stores.get(name)!;
            let open = 0;
            const transaction: { oncomplete?: () => void, objectStore: () => unknown } = {
                objectStore: () => ({
                    get: (key: string) => track(() => store.get(key)),
                    put: (value: unknown, key: string) => track(() => store.set(key, value)),
                    delete: (key: string) => track(() => store.delete(key)),
                }),
            };
            const track = <T>(run: () => T) => {
                open++;
                const r = request(run);
                queueMicrotask(() => queueMicrotask(() => {
                    if (--open === 0) {
                        transaction.oncomplete?.();
                    }
                }));
                return r;
            };
            return transaction;
        },
    };
    return {
        stores,
        open() {
            const r: { result?: unknown, onsuccess?: () => void, onupgradeneeded?: () => void } = {};
            setTimeout(() => {
                r.result = db;
                r.onupgradeneeded?.();
                r.onsuccess?.();
            }, 0);
            return r;
        },
    };
}

/** A file whose reads are counted, and finish after `delayMs`. */
class SlowBlob extends Blob {
    static reads = 0;
    static inFlight = 0;
    static maxInFlight = 0;
    static finished: string[] = [];
    constructor(parts: BlobPart[], readonly lastModified: number,
        readonly label: string, readonly delayMs: number) {
        super(parts);
    }

    override async arrayBuffer(): Promise<ArrayBuffer> {
        SlowBlob.reads++;
        SlowBlob.inFlight++;
        SlowBlob.maxInFlight = Math.max(SlowBlob.maxInFlight, SlowBlob.inFlight);
        await new Promise(r => setTimeout(r, this.delayMs));
        SlowBlob.inFlight--;
        SlowBlob.finished.push(this.label);
        return super.arrayBuffer();
    }
}

type Spec = { bytes: ArrayBuffer | string, mtime?: number, delayMs?: number };

const isSpec = (value: Spec | Tree): value is Spec => 'bytes' in value;

interface Tree { [name: string]: Spec | Tree }

function dir(name: string, tree: Tree): DirectoryLike {
    return {
        kind: 'directory', name,
        async *entries() {
            for (const [child, value] of Object.entries(tree)) {
                if (isSpec(value)) {
                    const spec = value;
                    const file: FileLike = {
                        kind: 'file', name: child,
                        getFile: async () => new SlowBlob([spec.bytes], spec.mtime ?? 1,
                            child, spec.delayMs ?? 0),
                    };
                    yield [child, file];
                } else {
                    yield [child, dir(child, value)];
                }
            }
        },
    };
}

/** A plug-in file of `count` wëap resources from `first`, data `fill`. */
function plugin(first: number, count: number, fill: number): ArrayBuffer {
    return buildResourceFork(Array.from({ length: count }, (_, i) => ({
        type: 'wëap', id: first + i, name: `w${first + i}`, data: new Array(40).fill(fill + i),
    })));
}

function layout(overrides: Tree = {}): FolderLayout {
    const synthetic = fs.readFileSync(SYNTHETIC);
    const bytes = synthetic.buffer.slice(synthetic.byteOffset,
        synthetic.byteOffset + synthetic.byteLength) as ArrayBuffer;
    // Delays so the LAST files in load order finish reading FIRST.
    return {
        novaFiles: dir('Nova Files', {
            'Synthetic Data.ndat': { bytes, delayMs: 30 },
            'Readme.txt': { bytes: 'not data' },
        }),
        plugIns: dir('Plug-ins', {
            'A First.ndat': { bytes: plugin(128, 3, 1), delayMs: 25 },
            'B Second.ndat': { bytes: plugin(129, 3, 50), delayMs: 20 },
            'Folder': {
                'one.ndat': { bytes: plugin(200, 2, 9), delayMs: 15 },
                'two.ndat': { bytes: plugin(201, 2, 70), delayMs: 10 },
            },
            'C Third.ndat': { bytes: plugin(130, 4, 33), delayMs: 5 },
            'Mac Plug': { bytes: '' },
            ...overrides,
        }),
        notes: [],
    };
}

describe('mounting a scenario', () => {
    const realIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB;
    let idb: ReturnType<typeof fakeIndexedDb>;

    beforeEach(() => {
        SlowBlob.reads = 0;
        SlowBlob.inFlight = 0;
        SlowBlob.maxInFlight = 0;
        SlowBlob.finished = [];
        idb = fakeIndexedDb();
        (globalThis as { indexedDB?: unknown }).indexedDB = idb;
    });

    afterEach(() => {
        (globalThis as { indexedDB?: unknown }).indexedDB = realIndexedDb;
    });

    async function reference(l: FolderLayout): Promise<string> {
        const listed = await listScenario('ref', l);
        const source = new BlobDataSource(listed.entries);
        return (await computeDataFingerprint(source, '', listed.subPaths)).fingerprint;
    }

    it('fingerprints as the loader does, reading files in parallel', async () => {
        const listed = await listScenario('Test', layout());
        // Six data files (the readme is skipped by name, the Mac plug-in
        // has nothing to read).
        expect(listed.uncachedFiles).toBe(6);
        const mount = await fingerprintScenario(listed);
        expect(SlowBlob.maxInFlight).toBe(4);
        // The reads finished out of load order...
        const loadOrder = listed.plan.map(f => f.path.split('/').pop()!)
            .filter(name => name !== 'Mac Plug');
        expect([...SlowBlob.finished].sort()).toEqual([...loadOrder].sort());
        expect(SlowBlob.finished).not.toEqual(loadOrder);
        // ...and the value is still the loader's.
        const expected = await reference(layout());
        expect(mount.fingerprint.fingerprint).toBe(expected);
        expect(mount.timings.hashedFiles).toBe(6);
        expect(mount.unsupported).toEqual(['Plug-ins/Mac Plug']);
        expect(mount.skipped).toEqual(['Nova Files/Readme.txt']);
    });

    it('lists a plug-in\'s 3D models, which do not count for the fingerprint', async () => {
        const withModels = layout({
            'Folder': {
                'one.ndat': { bytes: plugin(200, 2, 9) },
                'two.ndat': { bytes: plugin(201, 2, 70) },
                'Models': {
                    '1000 Shuttle.glb': { bytes: 'a model' },
                    'notes.txt': { bytes: 'not a model' },
                },
            },
        });
        const mount = await fingerprintScenario(await listScenario('Test', withModels));
        expect(mount.fingerprint.fingerprint).toBe(await reference(layout()));
        expect(mount.entries.map(e => e.path))
            .toContain('Plug-ins/Folder/Models/1000 Shuttle.glb');
        expect(mount.skipped).toEqual(['Nova Files/Readme.txt']);
        expect(mount.entries.some(e => /notes/.test(e.path))).toBeFalse();
    });

    it('caches under another key when the 3D models change', async () => {
        const keyWith = async (models: Tree | undefined) => {
            const { cacheKey, fingerprint } = await fingerprintScenario(
                await listScenario('Test', layout(models && { 'Pack': { 'models': models } })));
            return { cacheKey, fingerprint: fingerprint.fingerprint };
        };
        const none = await keyWith(undefined);
        expect(none.cacheKey).toBe(none.fingerprint);
        const one = await keyWith({ '1000.glb': { bytes: 'a model', mtime: 5 } });
        const newer = await keyWith({ '1000.glb': { bytes: 'a model', mtime: 6 } });
        const two = await keyWith({
            '1000.glb': { bytes: 'a model', mtime: 5 }, '1001.glb': { bytes: 'a model', mtime: 5 },
        });
        expect(new Set([none, one, newer, two].map(k => k.cacheKey)).size).toBe(4);
        expect(new Set([none, one, newer, two].map(k => k.fingerprint)).size).toBe(1);
        expect(await keyWith({ '1000.glb': { bytes: 'a model', mtime: 5 } })).toEqual(one);
    });

    it('caches under another key when a packed 3D model changes', async () => {
        const keyWith = async (data: number[], mtime: number) =>
            (await fingerprintScenario(await listScenario('Test', layout({
                'Packed.rez': {
                    bytes: buildRez([{ type: 'glTF', id: 1000, name: '', data }]), mtime,
                },
            })))).cacheKey;
        const one = await keyWith([1, 2, 3], 5);
        expect(await keyWith([1, 2, 4], 6)).not.toBe(one);
        // From the stored digests too.
        expect(await keyWith([1, 2, 3], 5)).toBe(one);
    });

    it('takes a plug-in of nothing but packed 3D models, which does not count', async () => {
        const packed = buildRez([
            { type: 'glTF', id: 1000, name: 'Shuttle', data: [1, 2, 3] }]);
        const mount = await fingerprintScenario(await listScenario('Test',
            layout({ 'Packed.rez': { bytes: packed } })));
        expect(mount.fingerprint.fingerprint).toBe(await reference(layout({})));
        expect(mount.entries.map(e => e.path)).toContain('Plug-ins/Packed.rez');
        expect(mount.skipped).toEqual(['Nova Files/Readme.txt']);
    });

    it('reads nothing for an unchanged folder, the same fingerprint', async () => {
        const cold = await fingerprintScenario(await listScenario('Test', layout()));
        SlowBlob.reads = 0;
        const listed = await listScenario('Test', layout());
        expect(listed.uncachedFiles).toBe(0);
        const warm = await fingerprintScenario(listed);
        expect(SlowBlob.reads).toBe(0);
        expect(warm.timings.hashedFiles).toBe(0);
        expect(warm.fingerprint).toEqual(cold.fingerprint);
        expect(warm.unsupported).toEqual(cold.unsupported);
    });

    it('re-reads a file whose modification time changed (same bytes, same fingerprint)', async () => {
        const cold = await fingerprintScenario(await listScenario('Test', layout()));
        SlowBlob.reads = 0;
        const touched = layout({ 'B Second.ndat': { bytes: plugin(129, 3, 50), mtime: 2 } });
        const listed = await listScenario('Test', touched);
        expect(listed.uncachedFiles).toBe(1);
        const warm = await fingerprintScenario(listed);
        expect(SlowBlob.reads).toBe(1);
        expect(warm.fingerprint.fingerprint).toBe(cold.fingerprint.fingerprint);
    });

    it('re-reads a changed file and fingerprints its new contents', async () => {
        const cold = await fingerprintScenario(await listScenario('Test', layout()));
        // Same size and modification time would be a stale hit: a change
        // of contents changes the size here, as an edit almost always does.
        const changed = layout({ 'B Second.ndat': { bytes: plugin(129, 4, 50) } });
        const warm = await fingerprintScenario(await listScenario('Test', changed));
        expect(warm.timings.hashedFiles).toBe(1);
        expect(warm.fingerprint.fingerprint).not.toBe(cold.fingerprint.fingerprint);
        expect(warm.fingerprint.fingerprint).toBe(await reference(changed));
    });

    it('works with no IndexedDB at all (every file read)', async () => {
        (globalThis as { indexedDB?: unknown }).indexedDB = undefined;
        const first = await fingerprintScenario(await listScenario('Test', layout()));
        const second = await fingerprintScenario(await listScenario('Test', layout()));
        expect(second.timings.hashedFiles).toBe(6);
        expect(second.fingerprint).toEqual(first.fingerprint);
    });
});
