import { UnknownComponent } from "./component.js";
import { Entity, EntityOwner } from "./entity.js";
import { EventMap, EventMapEvents, SyncSubject, SyncSubscription } from "./event_map.js";


export interface EntityMap extends Map<string, Entity> { }

/** @internal Zero-allocation direct listener for internal ECS subsystems (QueryCache, World, ProvidePlugin). */
export interface EntityMapFastListener {
    onEntitySet?(uuid: string, entity: Entity, previous: Entity | undefined, silent: boolean): void;
    onEntityDeleted?(uuid: string, entity: Entity): void;
    onEntitiesCleared?(deleted: [string, Entity][]): void;
    /** Entities got other `insertionOrder`s than they had when they were set. */
    onEntitiesRenumbered?(): void;
    onComponentAdded?(uuid: string, entity: Entity, component: UnknownComponent): void;
    onComponentChanged?(uuid: string, entity: Entity, component: UnknownComponent, silent: boolean): void;
    onComponentDeleted?(uuid: string, entity: Entity, component: UnknownComponent): void;
}

export type EntityMapEvents = EventMapEvents<string, Entity> & {
    addComponent: SyncSubject<[string, Entity, UnknownComponent]>,
    deleteComponent: SyncSubject<[string, Entity, UnknownComponent]>,
    changeComponent: SyncSubject<[string, Entity, UnknownComponent]>,
    // Always emits on a changed component, even if changed silently.
    // e.g. delta component sets silently to avoid triggering providers.
    changeComponentAlways: SyncSubject<[string, Entity, UnknownComponent]>,
};

export class EntityMapWithEvents extends EventMap<string, Entity>
    implements EntityMap, EntityOwner {
    private readonly entityEvents: EntityMapEvents;
    private readonly fastListeners = new Set<EntityMapFastListener>();

    /** Next `Entity.insertionOrder`; see that field. */
    private nextInsertionOrder = 0;

    constructor() {
        super();
        const base = super.events;
        this.entityEvents = {
            ...base,
            addComponent: new SyncSubject(),
            deleteComponent: new SyncSubject(),
            changeComponent: new SyncSubject(),
            changeComponentAlways: new SyncSubject(),
        };
        this._events = this.entityEvents;
    }

    override get events(): EntityMapEvents {
        return this.entityEvents;
    }

    /** @internal Register a direct zero-tuple listener. */
    _addFastListener(listener: EntityMapFastListener): SyncSubscription {
        this.fastListeners.add(listener);
        return {
            unsubscribe: () => {
                this.fastListeners.delete(listener);
            }
        };
    }

    /** @internal Called directly by EntityComponentMap.set(). */
    _onEntityComponentSet(entity: Entity, component: UnknownComponent,
        hadKeyAlready: boolean, silent: boolean): void {
        const uuid = entity.uuid;
        for (const listener of this.fastListeners) {
            listener.onComponentChanged?.(uuid, entity, component, silent);
            // Silent writes still change query membership. Only public
            // events and provider notifications are suppressed.
            if (!hadKeyAlready) {
                listener.onComponentAdded?.(uuid, entity, component);
            }
        }
        const ev = this.entityEvents;
        let tuple: [string, Entity, UnknownComponent] | undefined;
        if (ev.changeComponentAlways.hasSubscribers) {
            tuple = [uuid, entity, component];
            ev.changeComponentAlways.next(tuple);
        }
        if (!silent) {
            if (ev.changeComponent.hasSubscribers) {
                tuple = tuple ?? [uuid, entity, component];
                ev.changeComponent.next(tuple);
            }
            if (!hadKeyAlready && ev.addComponent.hasSubscribers) {
                tuple = tuple ?? [uuid, entity, component];
                ev.addComponent.next(tuple);
            }
        }
    }

    /** @internal Called directly by EntityComponentMap.delete(). */
    _onEntityComponentDelete(entity: Entity, component: UnknownComponent): void {
        const uuid = entity.uuid;
        for (const listener of this.fastListeners) {
            listener.onComponentDeleted?.(uuid, entity, component);
        }
        const ev = this.entityEvents;
        if (ev.deleteComponent.hasSubscribers) {
            ev.deleteComponent.next([uuid, entity, component]);
        }
    }

    /** @internal Called directly by EntityComponentMap.clear(). */
    _onEntityComponentsClear(entity: Entity, components: UnknownComponent[]): void {
        const uuid = entity.uuid;
        const ev = this.entityEvents;
        const hasSub = ev.deleteComponent.hasSubscribers;
        for (let i = 0; i < components.length; i++) {
            const component = components[i]!;
            for (const listener of this.fastListeners) {
                listener.onComponentDeleted?.(uuid, entity, component);
            }
            if (hasSub) {
                ev.deleteComponent.next([uuid, entity, component]);
            }
        }
    }

    override set(uuid: string, entity: Entity, silent = false) {
        // A replacement inherits the position the Map keeps for its key;
        // a fresh uuid (or a deleted one re-inserted) is appended.
        // (Only _restoreOrder assigns an insertionOrder besides.)
        const current = this.get(uuid);
        return this.put(uuid, entity, current, current !== undefined
            ? current.insertionOrder : this.nextInsertionOrder++, silent);
    }

    private put(uuid: string, entity: Entity, current: Entity | undefined,
        order: number, silent: boolean) {
        // (Under another uuid without having been deleted first.)
        const renumbered = entity._owner === this
            && entity.insertionOrder !== order;
        // This is the only place where the entity's uuid should be set.
        // 'uuid' is marked as readonly to avoid accidentally setting it elsewhere.
        (entity as { uuid: string }).uuid = uuid;
        (entity as { insertionOrder: number }).insertionOrder = order;

        if (current !== undefined && current !== entity && current._owner === this) {
            current._owner = undefined;
        }
        entity._owner = this;

        Map.prototype.set.call(this, uuid, entity);

        for (const listener of this.fastListeners) {
            listener.onEntitySet?.(uuid, entity, current, silent);
            if (renumbered) {
                listener.onEntitiesRenumbered?.();
            }
        }

        const ev = this.entityEvents;
        let pair: [string, Entity] | undefined;
        if (ev.setAlways.hasSubscribers) {
            pair = [uuid, entity];
            ev.setAlways.next(pair);
        }
        if (!silent) {
            if (ev.set.hasSubscribers) {
                pair = pair ?? [uuid, entity];
                ev.set.next(pair);
            }
            if (current === undefined && ev.add.hasSubscribers) {
                pair = pair ?? [uuid, entity];
                ev.add.next(pair);
            }
        }

        return this;
    }

    /**
     * @internal For restoreWorld: puts the entities into the order of
     * `uuids`, with the `insertionOrder`s they had there (`orders`,
     * ascending). `added` are the ones to insert; every other uuid is in
     * the map already, and nothing but the singleton (which stays first) is
     * in it besides. An entity that stays is neither deleted nor set, so
     * whoever caches by entity keeps what it has.
     */
    _restoreOrder(uuids: readonly string[], orders: readonly number[],
        added: ReadonlyMap<string, Entity>): void {
        let renumbered = false;
        for (let i = 0; i < uuids.length; i++) {
            const uuid = uuids[i]!;
            const order = orders[i]!;
            if (order >= this.nextInsertionOrder) {
                // A snapshot of another world.
                this.nextInsertionOrder = order + 1;
            }
            const entity = added.size > 0 ? added.get(uuid) : undefined;
            if (entity !== undefined) {
                this.put(uuid, entity, undefined, order, false);
                continue;
            }
            const current = this.get(uuid)!;
            if (current.insertionOrder !== order) {
                (current as { insertionOrder: number }).insertionOrder = order;
                renumbered = true;
            }
        }
        if (renumbered) {
            for (const listener of this.fastListeners) {
                listener.onEntitiesRenumbered?.();
            }
        }
        // The Map's own order: everything from the first entity out of
        // place on goes to the end, one by one.
        let inPlace = 0;
        for (const uuid of this.keys()) {
            if (uuid === 'singleton') {
                continue;
            }
            if (uuid !== uuids[inPlace]) {
                break;
            }
            inPlace++;
        }
        for (let i = inPlace; i < uuids.length; i++) {
            const uuid = uuids[i]!;
            const entity = this.get(uuid)!;
            Map.prototype.delete.call(this, uuid);
            Map.prototype.set.call(this, uuid, entity);
        }
    }

    override delete(key: string) {
        if (key === 'singleton') {
            throw new Error('Can not delete the singleton entity');
        }
        const current = this.get(key);
        if (current === undefined) {
            return false;
        }
        if (current._owner === this) {
            current._owner = undefined;
        }
        const result = Map.prototype.delete.call(this, key);
        for (const listener of this.fastListeners) {
            listener.onEntityDeleted?.(key, current);
        }
        if (this.entityEvents.delete.hasSubscribers) {
            this.entityEvents.delete.next(new Set([[key, current]]));
        }
        return result;
    }

    override clear() {
        const entries: [string, Entity][] = [...this.entries()];
        for (let i = 0; i < entries.length; i++) {
            const entity = entries[i]![1];
            if (entity._owner === this) {
                entity._owner = undefined;
            }
        }
        Map.prototype.clear.call(this);
        for (const listener of this.fastListeners) {
            if (listener.onEntitiesCleared) {
                listener.onEntitiesCleared(entries);
            } else if (listener.onEntityDeleted) {
                for (let i = 0; i < entries.length; i++) {
                    const [uuid, entity] = entries[i]!;
                    listener.onEntityDeleted(uuid, entity);
                }
            }
        }
        if (this.entityEvents.delete.hasSubscribers) {
            this.entityEvents.delete.next(new Set(entries));
        }
    }
}
