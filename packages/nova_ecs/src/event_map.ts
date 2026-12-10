export class MapEvent<V> {
    private wrappedCancelled = false;
    constructor(public value: V) { }

    get cancelled() {
        return this.wrappedCancelled;
    }

    cancel() {
        this.wrappedCancelled = true;
    }
}

export interface SyncSubscription {
    unsubscribe: () => void;
}

type Callback<V> = (val: V) => void;
export class SyncSubject<V> {
    private subscriptions = new Map<SyncSubscription, Callback<V>>();

    get hasSubscribers(): boolean {
        return this.subscriptions.size > 0;
    }

    subscribe(callback: Callback<V>) {
        const subscription: SyncSubscription = {
            unsubscribe: () => {
                this.subscriptions.delete(subscription);
            }
        };

        this.subscriptions.set(subscription, callback);
        return subscription;
    }

    next(val: V) {
        for (const callback of this.subscriptions.values()) {
            callback(val);
        }
    }
}

export interface EventMapEvents<K, V> {
    delete: SyncSubject<Set<[K, V]>>;
    set: SyncSubject<[K, V]>;
    setAlways: SyncSubject<[K, V]>; // Used for query cache
    // Add only triggers when it's a key not in the map
    add: SyncSubject<[K, V]>;
}

/**
 * A map that emits events when its contents are changed.
 */
export class EventMap<K, V> extends Map<K, V> {
    protected _events?: EventMapEvents<K, V>;

    get events(): EventMapEvents<K, V> {
        if (!this._events) {
            this._events = {
                delete: new SyncSubject<Set<[K, V]>>(),
                set: new SyncSubject<[K, V]>(),
                setAlways: new SyncSubject<[K, V]>(),
                add: new SyncSubject<[K, V]>(),
            };
        }
        return this._events;
    }

    override clear(): void {
        const events = this._events;
        if (events?.delete.hasSubscribers) {
            const toDelete = new Set<[K, V]>(this.entries());
            super.clear();
            events.delete.next(toDelete);
        } else {
            super.clear();
        }
    }
    override set(key: K, value: V, silent = false): this {
        const hadKeyAlready = this.has(key);
        super.set(key, value);
        const events = this._events;
        if (!events) {
            return this;
        }
        let pair: [K, V] | undefined;
        if (events.setAlways.hasSubscribers) {
            pair = [key, value];
            events.setAlways.next(pair);
        }
        if (silent) {
            // Do not emit events, except for setAlways
            // because QueryCache must always know about changes.
            return this;
        }
        if (events.set.hasSubscribers) {
            pair = pair ?? [key, value];
            events.set.next(pair);
        }
        if (!hadKeyAlready && events.add.hasSubscribers) {
            pair = pair ?? [key, value];
            events.add.next(pair);
        }
        return this;
    }
    override delete(key: K) {
        const events = this._events;
        if (events?.delete.hasSubscribers && this.has(key)) {
            const val = this.get(key)!;
            const result = super.delete(key);
            events.delete.next(new Set([[key, val]]));
            return result;
        }
        return super.delete(key);
    }
}
