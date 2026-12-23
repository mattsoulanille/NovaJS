import { BinSet, BinSetC } from "./bin_set.js";
import { Component, UnknownComponent } from "./component.js";
import { ComponentMap } from "./component_map.js";
import { EventMap } from "./event_map.js";

export type ComponentTypes = Set<UnknownComponent>;

/** @internal Direct callback interface from an Entity's component map to its owning EntityMap. */
export interface EntityOwner {
    _onEntityComponentSet(entity: Entity, component: UnknownComponent,
        hadKeyAlready: boolean, silent: boolean): void;
    _onEntityComponentDelete(entity: Entity, component: UnknownComponent): void;
    _onEntityComponentsClear(entity: Entity, components: UnknownComponent[]): void;
}

class EntityComponentMap extends EventMap<UnknownComponent, unknown> {
    private readonly entity: Entity;

    constructor(entity: Entity, entries?: Iterable<readonly [UnknownComponent, unknown]>) {
        super();
        this.entity = entity;
        if (entries) {
            for (const [k, v] of entries) {
                Map.prototype.set.call(this, k, v);
                entity.componentsBinSet.add(k);
            }
        }
    }

    override set(key: UnknownComponent, value: unknown, silent = false): this {
        const prev = this.get(key);
        const hadKeyAlready = prev !== undefined || this.has(key);
        Map.prototype.set.call(this, key, value);
        if (!hadKeyAlready) {
            this.entity.componentsBinSet.add(key);
            this.entity._structVersion++;
        } else if (prev !== value) {
            this.entity._structVersion++;
        }
        const owner = this.entity._owner;
        if (owner !== undefined) {
            owner._onEntityComponentSet(this.entity, key, hadKeyAlready, silent);
        }
        const events = this._events;
        if (events !== undefined) {
            let pair: [UnknownComponent, unknown] | undefined;
            if (events.setAlways.hasSubscribers) {
                pair = [key, value];
                events.setAlways.next(pair);
            }
            if (!silent) {
                if (events.set.hasSubscribers) {
                    pair = pair ?? [key, value];
                    events.set.next(pair);
                }
                if (!hadKeyAlready && events.add.hasSubscribers) {
                    pair = pair ?? [key, value];
                    events.add.next(pair);
                }
            }
        }
        return this;
    }

    override delete(key: UnknownComponent): boolean {
        if (!this.has(key)) {
            return false;
        }
        const events = this._events;
        const needEvent = events !== undefined && events.delete.hasSubscribers;
        const val = needEvent ? this.get(key) : undefined;
        const result = Map.prototype.delete.call(this, key);
        this.entity.componentsBinSet.delete(key);
        this.entity._structVersion++;
        const owner = this.entity._owner;
        if (owner !== undefined) {
            owner._onEntityComponentDelete(this.entity, key);
        }
        if (needEvent) {
            events!.delete.next(new Set([[key, val]]));
        }
        return result;
    }

    override clear(): void {
        if (this.size === 0) {
            return;
        }
        const events = this._events;
        const needEvent = events !== undefined && events.delete.hasSubscribers;
        const toDelete = needEvent ? new Set<[UnknownComponent, unknown]>(this.entries()) : undefined;
        const owner = this.entity._owner;
        const keys = owner !== undefined ? [...this.keys()] : undefined;
        Map.prototype.clear.call(this);
        this.entity.componentsBinSet.bits.length = 0;
        this.entity._structVersion++;
        if (owner !== undefined && keys !== undefined) {
            owner._onEntityComponentsClear(this.entity, keys);
        }
        if (needEvent && toDelete !== undefined) {
            events!.delete.next(toDelete);
        }
    }
}

/**
 * An `Entity` has a unique `uuid` and a map of `Components`. A `System` runs on
 * the `Entity` if the entity has every component that the system requires.
 */
export class Entity {
    readonly components: ComponentMap;
    readonly componentsBinSet: BinSet<UnknownComponent>;
    /** @internal Owning EntityMapWithEvents, managed by EntityMapWithEvents. */
    _owner?: EntityOwner;
    /** @internal Monotonic counter bumped when components are added, deleted, or replaced by reference. */
    _structVersion = 0;
    /** @internal Per-entity snapshot classification cache managed by snapshot_plugin.ts. */
    _snapCache?: unknown;
    /** @internal The live values its snapshots are taken from, managed by snapshot_plugin.ts. */
    _snapLive?: unknown;
    /** @internal What the derived components were derived from, managed by snapshot_plugin.ts. */
    _derivedFrom?: unknown;
    /** @internal Per-entity hash metadata cache managed by world_hash.ts. */
    _hashCache?: unknown;
    /** @internal Last `_structVersion` at which `deriveEntityComponents` reached fixpoint. */
    _derivedVersion = -1;
    /** @internal World for which `_derivedVersion` is valid. */
    _derivedWorld?: unknown;
    /** @internal Total deriver count for which `_derivedVersion` is valid. */
    _derivedCount = -1;
    /**
     * Position of this entity in its world's entity map, as a
     * monotonically increasing sequence assigned by
     * `EntityMapWithEvents.set` (like `uuid`, never set elsewhere): a
     * uuid's first insertion takes the next number, a replacement under
     * an existing uuid inherits the previous entity's (a Map keeps the
     * key's position), and a delete + re-insert takes a fresh one (the
     * Map appends). Query results are iterated in this order, so
     * per-entity system order is a function of world state alone —
     * not of the order in which entities gained a query's components
     * (#41). An in-memory restore gives every entity the number it had
     * at the snapshot, and a wire restore inserts the entities in world
     * order, so a rolled-back or late-joined world reproduces the same
     * relative sequence.
     */
    readonly insertionOrder: number = -1;

    /**
     * Construct a new Entity. A common pattern is to use the chaining api
     * ```
     * const entity = new Entity().addComponent(...);
     * ```
     * However, you can also add components to the components map directly.
     * ```
     * entity.components.set(...);
     * ```
     * Note that although uuid is readonly in this class, it will be reassigned
     * when the entity is added to a world.
     */
    constructor(public name?: string, components?: ComponentMap,
                public readonly uuid: string = '') {
        this.componentsBinSet = new BinSet(BinSetC);
        this.components = new EntityComponentMap(this, components) as ComponentMap;
    }

    /**
     * Set a component to a given value. Can be chained.
     */
    addComponent<Data>(component: Component<Data>, data: NoInfer<Data>): this {
        this.components.set(component as UnknownComponent, data);
        return this;
    }

    /**
     * Remove a component. Can be chained.
     */
    removeComponent(component: Component<any>): this {
        this.components.delete(component);
        return this;
    }

    /**
     * Set the entity's name. This is used for debugging.
     */
    setName(name: string): this {
        this.name = name;
        return this;
    }

    /**
     * Get a map of components keyed by their name instead of by references to
     * `Component`s. For debugging only and not performant.
     */
    get componentsByName() {
        return new Map([...this.components].map(([component, value]) =>
            [component.name, value] as const));
    }
}
