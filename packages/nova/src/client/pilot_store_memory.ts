/** What the pilot store (pilot_store.ts) stands on, in memory: for specs. */
import {
    BackendContents, isSideKey, LocalStorageLike, PilotStoreBackend, SideName, StoreWrite,
    SureWrite,
} from './pilot_store.js';

export function quotaError(): Error {
    const e = new Error('The quota has been exceeded.');
    e.name = 'QuotaExceededError';
    return e;
}

/** localStorage in memory, with a localStorage-like character quota. */
export class MemoryLocalStorage implements LocalStorageLike {
    readonly map = new Map<string, string>();
    constructor(public quotaChars = Infinity) { }
    get length() { return this.map.size; }
    key(index: number) { return [...this.map.keys()][index] ?? null; }
    getItem(key: string) { return this.map.get(key) ?? null; }
    used(): number {
        let total = 0;
        for (const [k, v] of this.map) {
            total += k.length + v.length;
        }
        return total;
    }
    /** Keys whose writes throw a quota error. */
    readonly refuse = new Set<string>();
    setItem(key: string, value: string) {
        if (this.refuse.has(key)) {
            throw quotaError();
        }
        const without = this.used() - (this.map.has(key)
            ? key.length + this.map.get(key)!.length : 0);
        if (without + key.length + value.length > this.quotaChars) {
            throw quotaError();
        }
        this.map.set(key, value);
    }
    removeItem(key: string) { this.map.delete(key); }
}

/**
 * The IndexedDB backend in memory: the same sequence-guarded writes, plus
 * levers to fail writes, garble reads, and hold writes in flight (a tab
 * that dies before its transaction commits).
 */
export class MemoryBackend implements PilotStoreBackend {
    readonly rows = new Map<string, { seq: number, value: string | null }>();
    /** Keys whose writes reject. */
    failKeys = new Set<string>();
    /** Every write rejects. */
    failAll = false;
    /** read() returns a damaged value for these keys. */
    garbleKeys = new Set<string>();
    /** Rows the codec cannot decode (raw bytes, in the real backend). */
    undecodable = new Set<string>();
    /** While set, writes never settle (the tab is dying). */
    hold = false;
    writeCalls: StoreWrite[][] = [];

    async loadAll(): Promise<BackendContents> {
        const unreadable: { key: string, movedTo: string }[] = [];
        for (const key of [...this.undecodable]) {
            if (isSideKey(key)) {
                continue; // Never decoded at load, as in the real one.
            }
            const movedTo = `${key}:undecodable:1`;
            this.rows.set(movedTo, this.rows.get(key)!);
            this.rows.delete(key);
            this.undecodable.delete(key);
            this.undecodable.add(movedTo);
            unreadable.push({ key, movedTo });
        }
        const records = new Map([...this.rows]
            .filter(([key]) => !isSideKey(key)));
        const side = new Map([...this.rows]
            .filter(([key]) => isSideKey(key))
            .map(([key, row]) => [key, row.seq] as [string, number]));
        this.sideLoads++;
        return { records, unreadable, side };
    }
    /** How many loads listed side records (they are never decoded). */
    sideLoads = 0;
    async remove(keys: readonly string[]) {
        if (this.failAll) {
            throw quotaError();
        }
        for (const key of keys) {
            this.rows.delete(key);
        }
    }
    write(writes: readonly StoreWrite[], sure?: SureWrite): Promise<void> {
        this.writeCalls.push([...writes]);
        if (sure && (!sure.wanted() || writes.some(
            w => (this.rows.get(w.key)?.seq ?? 0) > w.seq))) {
            return Promise.reject(new Error('superseded'));
        }
        if (this.hold) {
            return new Promise(() => undefined);
        }
        if (this.failAll || writes.some(w => this.failKeys.has(w.key))) {
            return Promise.reject(quotaError());
        }
        for (const w of writes) {
            const existing = this.rows.get(w.key);
            if (!existing || existing.seq <= w.seq) {
                this.rows.set(w.key, { seq: w.seq, value: w.value });
            }
        }
        return Promise.resolve();
    }
    async read(key: string) {
        const row = this.rows.get(key);
        if (!row || row.value === null) {
            return undefined;
        }
        return {
            seq: row.seq,
            value: this.garbleKeys.has(key) ? `${row.value}#` : row.value,
        };
    }
    async readTogether(keys: readonly string[]) {
        const found = new Map<string, string | undefined>();
        for (const key of keys) {
            const row = this.rows.get(key);
            if (row && row.value !== null) {
                found.set(key, this.undecodable.has(key) ? undefined
                    : this.garbleKeys.has(key) ? `${row.value}#` : row.value);
            }
        }
        return found;
    }
    async readUnder(prefix: string) {
        return this.readTogether([...this.rows.keys()].filter(key => key.startsWith(prefix)).sort());
    }
    async add(prefix: string, name: SideName, value: string, signal?: AbortSignal) {
        if (this.hold) {
            return new Promise<never>((_, reject) => signal?.addEventListener('abort',
                () => reject(signal.reason)));
        }
        signal?.throwIfAborted();
        const added = name([...this.rows.keys()].filter(key => key.startsWith(prefix)).sort());
        if (this.failAll || this.failKeys.has(added.key)) {
            throw quotaError();
        }
        if (this.rows.has(added.key)) {
            return undefined;
        }
        this.rows.set(added.key, { seq: added.seq, value });
        return added;
    }
    close() { }
    value(key: string) { return this.rows.get(key)?.value ?? null; }
}

/** A BroadcastChannel pair in memory. */
export class MemoryChannelHub {
    private members: Array<{ onmessage: ((e: { data: unknown }) => void) | null }> = [];
    channel() {
        const member = {
            onmessage: null as ((e: { data: unknown }) => void) | null,
            postMessage: (data: unknown) => {
                for (const other of this.members) {
                    if (other !== member) {
                        other.onmessage?.({ data: structuredClone(data) });
                    }
                }
            },
        };
        this.members.push(member);
        return member;
    }
}
