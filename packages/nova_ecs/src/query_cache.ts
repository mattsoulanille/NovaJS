import { Either, isLeft, isRight, left, Right, right } from "fp-ts/lib/Either.js";
import { ArgModifier } from "./arg_modifier.js";
import { ArgsToData, ArgTypes, Components, GetArg, GetEntity, QueryResults, SetComponentArg, UUID } from "./arg_types.js";
import { BinSetC } from "./bin_set.js";
import { Component, UnknownComponent } from "./component.js";
import { Entity } from "./entity.js";
import { EntityMapWithEvents } from "./entity_map.js";
import { DeleteEvent, EcsEvent, StepEvent } from "./events.js";
import { Query } from "./query.js";
import { unwrapReadOnly } from "./read_only.js";
import { Resource, UnknownResource } from "./resource.js";
import { ResourceMapWrapped } from "./resource_map.js";
import { DefaultMap } from "./utils.js";
import { World } from "./world.js";

/** @internal Fast slot resolution context provided by World (omitted in standalone QueryCache unit tests). */
export interface FastArgContext {
    readonly resources: ResourceMapWrapped;
    readonly nameComponentMap: ReadonlyMap<string, UnknownComponent>;
}

const SLOT_COMPONENT = 0;
const SLOT_RESOURCE = 1;
const SLOT_UUID = 2;
const SLOT_GET_ENTITY = 3;
const SLOT_OPTIONAL_COMPONENT = 4;
const SLOT_WITHOUT_COMPONENT = 5;
const SLOT_NESTED_QUERY = 6;
const SLOT_COMPONENTS_MAP = 7;
const SLOT_SET_COMPONENT = 8;
const SLOT_ECS_EVENT = 9;
const SLOT_OPTIONAL_EVENT = 10;
const SLOT_OPTIONAL_RESOURCE = 11;
const SLOT_FALLBACK = 12;

/** How many times each live result list was made anew or mended. */
const revisions = new WeakMap<object, { count: number }>();

/**
 * A number that changes whenever the list a nested Query argument (or RunQuery)
 * gives is written to again: that list is one array for the world's life, so
 * its identity says nothing. While it stays, the list holds the same entities
 * with the same component OBJECTS; what is inside those can have changed.
 * Undefined for a list that is not kept (an event's, a test's own).
 *
 * For caches of what is worked out from a list. It is NOT simulation state: two
 * worlds in lockstep disagree on it, so never let it reach state.
 */
export function resultRevision(results: readonly unknown[]): number | undefined {
    return revisions.get(results)?.count;
}

interface QueryCacheEntry<Args extends readonly ArgTypes[] = readonly ArgTypes[]> {
    readonly valid: boolean;
    unsubscribe: () => void;
    count(): number;
    getResultForEntity(entity: Entity,
        event?: readonly [EcsEvent<unknown>, unknown]): Either<undefined, ArgsToData<Args>>;
    getResult(args?: {
        entities?: Iterable<Entity>,
        event?: readonly [EcsEvent<unknown>, unknown],
    }): QueryResults<Query<Args>>;
    /** getResult for one entity during an event, for reading only. */
    getResultOfOne(entity: Entity,
        event: readonly [EcsEvent<unknown>, unknown]): readonly ArgsToData<Args>[];
}

/** (Most systems that hear an event want another kind of entity.) */
const NO_RESULTS: readonly never[] = Object.freeze([]);

// A modifier may read the current event through GetArg. Nested Query
// arguments, in contrast, always resolve without the enclosing event.
function readsStep(arg: ArgTypes): boolean {
    const value = unwrapReadOnly(arg);
    if (value instanceof ArgModifier) {
        return value.query.args.some((inner: ArgTypes) =>
            inner === GetArg && value.reaches !== undefined
                ? value.reaches.some(readsStep) : readsStep(inner));
    }
    return value === StepEvent || value === GetArg;
}

/**
 * Sorts entities by `insertionOrder` (which no two share). Out of order are
 * usually a few at the end, those a rollback brought back, so they alone are
 * sorted and then merged in.
 */
function inInsertionOrder(entities: Entity[]): Entity[] {
    let ordered = 1;
    while (ordered < entities.length && entities[ordered - 1]!.insertionOrder
        < entities[ordered]!.insertionOrder) {
        ordered++;
    }
    const rest = entities.slice(ordered).sort(
        (a, b) => a.insertionOrder - b.insertionOrder);
    if (rest.length === 0) {
        return entities;
    }
    // From the end, so that nothing is overwritten before it has moved.
    let from = ordered - 1;
    let next = rest.length - 1;
    for (let to = entities.length - 1; next >= 0; to--) {
        entities[to] = from >= 0
            && entities[from]!.insertionOrder > rest[next]!.insertionOrder
            ? entities[from--]! : rest[next--]!;
    }
    return entities;
}

class CachedQueryCacheEntry<Args extends readonly ArgTypes[] = readonly ArgTypes[]> {
    /**
     * Members, kept in `Entity.insertionOrder` (= world map) order so
     * that the order a per-entity system visits them is a function of
     * world state, not of the order in which they gained the query's
     * components (#41). A member that leaves and rejoins (a component
     * deleted and re-added) would otherwise land at the END of this
     * map, and snapshot restore — which rebuilds every entry in world
     * order — would then silently change the visitation order on the
     * peer that rolled back. Appends in order are the common case and
     * cost nothing; only an out-of-order join marks the map for a
     * re-sort at the next refill (`members()`).
     */
    private entities: Map<string, Entity>;
    /** Highest insertionOrder ever appended; a join below it is out of order. */
    private maxOrder = -1;
    private orderDirty = false;
    private entityResults = new Map<Entity, ArgsToData<Args>>();
    private resources: Map<UnknownResource, unknown>;
    private readonly wrappedResult: ArgsToData<Args>[] = [];
    /** See resultRevision. */
    private readonly revision = { count: 0 };
    private resultValid = false;
    /**
     * Whether results are kept by row: `wrappedResult[i]` is the result of
     * `rowEntities[i]`, whose insertionOrder is `rowOrders[i]` (ascending).
     * A change marks its row, found by its order, and the next getResult
     * mends what is marked, instead of visiting every member. Only for a
     * query whose every member has a result and whose arguments resolve
     * without running anyone's code (which could change the rows meanwhile);
     * the others keep every result in `entityResults`.
     */
    private readonly byRow: boolean;
    /** The rows are those of the last refill, but for what is marked since. */
    private rowsLive = false;
    /** Undefined: the entity left. */
    private readonly rowEntities: (Entity | undefined)[] = [];
    private readonly rowOrders: number[] = [];
    /** Rows whose result is out of date. */
    private readonly rowStale: boolean[] = [];
    private staleRows = 0;
    private leftRows = 0;
    /** The first row that is stale or left. */
    private firstMarked = Infinity;
    /** Who joined since, in any order; some may have left again. */
    private joined: Entity[] = [];
    private readonly readsStep: boolean;
    /** @internal Current designated component bucket in QueryCache (if any). */
    designatedComponent: UnknownComponent | undefined;
    private readonly slotKinds: Uint8Array | undefined;
    private readonly slotTargets: unknown[] | undefined;
    unsubscribe: () => void;

    constructor(private queryCache: QueryCache,
        readonly query: Query,
        private getArg: World['getArg'],
        entities: EntityMapWithEvents,
        resources: ResourceMapWrapped,
        private readonly fastCtx?: FastArgContext) {
        revisions.set(this.wrappedResult, this.revision);
        this.readsStep = query.args.some(readsStep);
        // The world map is already in insertionOrder.
        this.entities = new Map();
        for (const [uuid, entity] of entities) {
            if (query.supportsEntity(entity)) {
                this.entities.set(uuid, entity);
                this.maxOrder = entity.insertionOrder;
            }
        }
        this.resources = new Map();
        for (const resource of query.referencedResources) {
            if (resources.has(resource)) {
                this.resources.set(resource, resources.get(resource));
            }
        }

        if (fastCtx !== undefined) {
            const args = query.args;
            const len = args.length;
            const kinds = new Uint8Array(len);
            const targets = new Array<unknown>(len);
            for (let i = 0; i < len; i++) {
                const a = unwrapReadOnly(args[i]!);
                if (a instanceof Component) {
                    kinds[i] = SLOT_COMPONENT;
                    targets[i] = a;
                } else if (a instanceof Resource) {
                    kinds[i] = SLOT_RESOURCE;
                    targets[i] = a;
                } else if (a === UUID) {
                    kinds[i] = SLOT_UUID;
                } else if (a === GetEntity) {
                    kinds[i] = SLOT_GET_ENTITY;
                } else if (a instanceof Query) {
                    kinds[i] = SLOT_NESTED_QUERY;
                    targets[i] = a;
                } else if (a === Components) {
                    kinds[i] = SLOT_COMPONENTS_MAP;
                } else if (a instanceof SetComponentArg) {
                    kinds[i] = SLOT_SET_COMPONENT;
                    targets[i] = a.component;
                } else if (a instanceof EcsEvent) {
                    kinds[i] = SLOT_ECS_EVENT;
                    targets[i] = a;
                } else if (a instanceof ArgModifier) {
                    if (a.excludedComponent !== undefined) {
                        kinds[i] = SLOT_WITHOUT_COMPONENT;
                        targets[i] = a.excludedComponent;
                    } else if (a.optionalTarget !== undefined) {
                        const opt = unwrapReadOnly(a.optionalTarget);
                        if (opt instanceof Component) {
                            kinds[i] = SLOT_OPTIONAL_COMPONENT;
                            targets[i] = opt;
                        } else if (opt instanceof EcsEvent) {
                            kinds[i] = SLOT_OPTIONAL_EVENT;
                            targets[i] = opt;
                        } else if (opt instanceof Resource) {
                            kinds[i] = SLOT_OPTIONAL_RESOURCE;
                            targets[i] = opt;
                        } else {
                            kinds[i] = SLOT_FALLBACK;
                            targets[i] = args[i];
                        }
                    } else {
                        kinds[i] = SLOT_FALLBACK;
                        targets[i] = args[i];
                    }
                } else {
                    kinds[i] = SLOT_FALLBACK;
                    targets[i] = args[i];
                }
            }
            this.slotKinds = kinds;
            this.slotTargets = targets;
        }
        this.byRow = this.slotKinds !== undefined
            && !this.slotKinds.includes(SLOT_FALLBACK)
            && !this.slotKinds.includes(SLOT_ECS_EVENT)
            && query.queries.every(nested =>
                (queryCache.get(nested) as CachedQueryCacheEntry).byRow);

        // Entity and component events are dispatched by the QueryCache,
        // which routes each component event only to the entries whose
        // staleness set (query.referencedComponents) contains that
        // component — see QueryCache. Resource events are rare, so each
        // entry subscribes directly.
        queryCache.register(this);
        const resourceSubscription =
            resources.events.setAlways.subscribe(([resource, val]) => {
                if (!query.referencedResources.has(resource)) {
                    // Don't need to care about or track resources
                    // that the query doesn't use.
                    return;
                }
                if (this.resources.has(resource)
                    && this.resources.get(resource) === val) {
                    return;
                }
                this.resources.set(resource, val);
                // Resources are global, so delete all cached results for entities.
                this.dropResults();
            });
        // Only an optionally-read resource (`Optional(R)`) can be deleted
        // under a live system (World.removeResource refuses a required
        // one), and its cached `R` value must not outlive it.
        const resourceDeleteSubscription =
            resources.events.delete.subscribe(deleted => {
                let changed = false;
                for (const [resource] of deleted) {
                    if (this.resources.delete(resource)) {
                        changed = true;
                    }
                }
                if (changed) {
                    this.dropResults();
                }
            });

        this.unsubscribe = () => {
            this.queryCache.unregister(this);
            resourceSubscription.unsubscribe();
            resourceDeleteSubscription.unsubscribe();
        };
    }

    private supported(entity: Entity) {
        return this.query.supportsEntity(entity);
    }

    /**
     * Adds (or replaces) a member. A replacement keeps its Map position
     * and inherited insertionOrder, so only a NEW member can be out of
     * order — and checking `has` first keeps the hot component-add path
     * (a member gaining an Optional component) from marking the map
     * dirty spuriously.
     */
    private addMember(uuid: string, entity: Entity) {
        if (!this.entities.has(uuid)) {
            if (this.rowsLive) {
                this.joined.push(entity);
            }
            const order = entity.insertionOrder;
            if (order < this.maxOrder) {
                this.orderDirty = true;
            } else {
                this.maxOrder = order;
            }
        }
        this.entities.set(uuid, entity);
    }

    /** The members in insertionOrder, re-sorting first if a join was out of order. */
    private members(): IterableIterator<Entity> {
        if (this.orderDirty) {
            const sorted = inInsertionOrder([...this.entities.values()]);
            // (A new Map: someone may be iterating over the old one.)
            this.entities = new Map();
            for (let i = 0; i < sorted.length; i++) {
                this.entities.set(sorted[i]!.uuid, sorted[i]!);
            }
            this.maxOrder = sorted.length > 0
                ? sorted[sorted.length - 1]!.insertionOrder : -1;
            this.orderDirty = false;
        }
        return this.entities.values();
    }

    /** The members' insertionOrders are no longer those they joined with. */
    onEntitiesRenumbered() {
        this.orderDirty = true;
        this.resultValid = false;
        this.dropRows();
        // (Until the re-sort, which finds the highest.)
        this.maxOrder = Infinity;
    }

    /** Resolves every member's arguments anew at the next use. */
    dropResults() {
        if (this.entityResults.size > 0) {
            this.entityResults.clear();
        }
        this.resultValid = false;
        this.dropRows();
    }

    /** (A restore drops every query's, so what they hold is left to fillRows.) */
    private dropRows() {
        this.rowsLive = false;
    }

    /** The row of an entity, or -1 if it has none (it may have joined since). */
    private rowOf(entity: Entity): number {
        const order = entity.insertionOrder;
        const orders = this.rowOrders;
        let low = 0;
        let high = orders.length - 1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const other = orders[middle]!;
            if (other === order) {
                return this.rowEntities[middle] === entity ? middle : -1;
            }
            if (other < order) {
                low = middle + 1;
            } else {
                high = middle - 1;
            }
        }
        return -1;
    }

    /** Forgets what was cached for an entity, which is still a member. */
    private markStale(entity: Entity) {
        if (this.entityResults.size > 0) {
            this.entityResults.delete(entity);
        }
        this.resultValid = false;
        if (this.rowsLive) {
            const row = this.rowOf(entity);
            if (row >= 0 && !this.rowStale[row]) {
                this.rowStale[row] = true;
                this.staleRows++;
                this.firstMarked = Math.min(this.firstMarked, row);
            }
        }
    }

    /** Forgets what was cached for an entity, which is no longer a member. */
    private markLeft(entity: Entity) {
        if (this.entityResults.size > 0) {
            this.entityResults.delete(entity);
        }
        this.resultValid = false;
        if (this.rowsLive) {
            const row = this.rowOf(entity);
            if (row >= 0) {
                if (this.rowStale[row]) {
                    this.rowStale[row] = false;
                    this.staleRows--;
                }
                this.rowEntities[row] = undefined;
                this.leftRows++;
                this.firstMarked = Math.min(this.firstMarked, row);
            }
        }
    }

    onEntitySet(uuid: string, entity: Entity) {
        const prev = this.entities.get(uuid);
        if (this.supported(entity)) {
            if (prev === entity) {
                return;
            }
            if (prev !== undefined) {
                // (A new entity in the old one's place, in its order too.)
                this.dropRows();
            }
            this.addMember(uuid, entity);
        } else if (prev === undefined) {
            // Was not a member and still is not: nothing changed.
            return;
        } else {
            this.entities.delete(uuid);
        }
        if (prev !== undefined) {
            this.markLeft(prev);
        }
        this.entityResults.delete(entity);
        this.resultValid = false;
    }

    onEntityDeleted(uuid: string, entity: Entity) {
        // Membership is tracked in this.entities, so consulting it
        // beats re-testing supportsEntity: only a deleted MEMBER
        // invalidates the cached result list.
        if (this.entities.delete(uuid)) {
            this.markLeft(entity);
        } else {
            this.entityResults.delete(entity);
        }
    }

    onComponentAdded(uuid: string, entity: Entity) {
        if (this.supported(entity)) {
            this.addMember(uuid, entity);
            this.markStale(entity); // for `Optional` etc.
        } else if (this.entities.delete(uuid)) {
            // Excluded component added to an existing member.
            this.markLeft(entity);
        }
    }

    onComponentChanged(entity: Entity) {
        if (this.entities.get(entity.uuid) !== entity) {
            return;
        }
        this.markStale(entity);
    }

    onComponentDeleted(uuid: string, entity: Entity,
        component: UnknownComponent) {
        if (this.query.components.has(component)) {
            if (this.entities.delete(uuid)) {
                this.markLeft(entity);
            }
        } else if (this.query.excludedBinSet !== undefined
            && this.query.excludedComponents.has(component)) {
            if (this.supported(entity)) {
                this.addMember(uuid, entity);
                this.markStale(entity);
            }
        } else if (this.entities.get(uuid) === entity) {
            this.markStale(entity);
        }
    }

    count(): number {
        if (this.query.exactMemberCount) {
            return this.entities.size;
        }
        return this.getResult().length;
    }

    private getTupleForEntity(entity: Entity, cacheable: boolean,
        refreshNestedQueries: boolean,
        event?: readonly [EcsEvent<unknown>, unknown]): ArgsToData<Args> | undefined {
        if (cacheable) {
            let cached = this.entityResults.size > 0
                ? this.entityResults.get(entity) : undefined;
            if (cached === undefined && this.rowsLive) {
                const row = this.rowOf(entity);
                if (row >= 0 && !this.rowStale[row]) {
                    cached = this.wrappedResult[row];
                }
            }
            if (cached !== undefined) {
                if (refreshNestedQueries) {
                    const nested = this.query.queries;
                    for (let i = 0; i < nested.length; i++) {
                        this.queryCache.get(nested[i]!).getResult();
                    }
                }
                return cached;
            }
        }
        const result = this.resolveTuple(entity, event);
        if (cacheable && result !== undefined) {
            this.entityResults.set(entity, result);
        }
        return result;
    }

    /** An entity's arguments, or undefined if one is missing. */
    private resolveTuple(entity: Entity,
        event?: readonly [EcsEvent<unknown>, unknown]): ArgsToData<Args> | undefined {
        try {
            const kinds = this.slotKinds;
            const len = this.query.args.length;
            const rightResults = new Array<unknown>(len);
            if (kinds !== undefined) {
                const targets = this.slotTargets!;
                const fastCtx = this.fastCtx!;
                const components = entity.components;
                const resources = fastCtx.resources;
                for (let i = 0; i < len; i++) {
                    switch (kinds[i]) {
                        case SLOT_COMPONENT: {
                            const comp = targets[i] as UnknownComponent;
                            const val = components.get(comp);
                            if (val === undefined && !components.has(comp)) {
                                return undefined;
                            }
                            rightResults[i] = val;
                            break;
                        }
                        case SLOT_RESOURCE: {
                            const res = targets[i] as UnknownResource;
                            const val = resources.get(res);
                            if (val === undefined && !resources.has(res)) {
                                throw new Error(`Missing resource ${String(res)}`);
                            }
                            rightResults[i] = val;
                            break;
                        }
                        case SLOT_UUID:
                            rightResults[i] = entity.uuid;
                            break;
                        case SLOT_GET_ENTITY:
                            rightResults[i] = entity;
                            break;
                        case SLOT_OPTIONAL_COMPONENT:
                            rightResults[i] = components.get(targets[i] as UnknownComponent);
                            break;
                        case SLOT_WITHOUT_COMPONENT:
                            if (components.has(targets[i] as UnknownComponent)) {
                                return undefined;
                            }
                            rightResults[i] = undefined;
                            break;
                        case SLOT_NESTED_QUERY:
                            rightResults[i] = this.queryCache.get(targets[i] as Query).getResult();
                            break;
                        case SLOT_COMPONENTS_MAP:
                            rightResults[i] = fastCtx.nameComponentMap;
                            break;
                        case SLOT_SET_COMPONENT: {
                            const comp = targets[i] as UnknownComponent;
                            rightResults[i] = (data: unknown) => {
                                entity.components.set(comp, data);
                            };
                            break;
                        }
                        case SLOT_ECS_EVENT:
                            if (event === undefined || event[0] !== targets[i]) {
                                return undefined;
                            }
                            rightResults[i] = event[1];
                            break;
                        case SLOT_OPTIONAL_EVENT:
                            rightResults[i] = (event !== undefined && event[0] === targets[i])
                                ? event[1] : undefined;
                            break;
                        case SLOT_OPTIONAL_RESOURCE:
                            rightResults[i] = resources.get(targets[i] as UnknownResource);
                            break;
                        default: {
                            const res = this.getArg(targets[i] as ArgTypes, entity, event);
                            if (isLeft(res)) {
                                return undefined;
                            }
                            rightResults[i] = res.right;
                            break;
                        }
                    }
                }
            } else {
                const args = this.query.args;
                for (let i = 0; i < len; i++) {
                    const res = this.getArg(args[i], entity, event);
                    if (isLeft(res)) {
                        return undefined;
                    }
                    rightResults[i] = res.right;
                }
            }
            return rightResults as unknown as ArgsToData<Args>;
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            } else {
                e.message = `${e.message} at query ${this.query.name}`;
                throw e;
            }
        }
    }

    getResultForEntity(entity: Entity,
        event?: readonly [EcsEvent<unknown>, unknown]): Either<undefined, ArgsToData<Args>> {
        const cacheable = !event || (event[0] === StepEvent && !this.readsStep);
        const tuple = this.getTupleForEntity(entity, cacheable, true, event);
        return tuple === undefined ? left(undefined) : right(tuple);
    }

    getResultOfOne(entity: Entity, event: readonly [EcsEvent<unknown>, unknown]):
        readonly ArgsToData<Args>[] {
        // As getResult has it, for one entity.
        if (!this.entities.has(entity.uuid) && !this.query.supportsEntity(entity)) {
            return NO_RESULTS;
        }
        const tuple = this.getTupleForEntity(entity,
            event[0] === StepEvent && !this.readsStep,
            this.query.queries.length > 0, event);
        return tuple === undefined ? NO_RESULTS : [tuple];
    }

    getResult({ entities, event }: {
        entities?: Iterable<Entity>,
        event?: readonly [EcsEvent<unknown>, unknown],
    } = {}): QueryResults<Query<Args>> {

        // RunQuery has no event. A step may reuse those results only
        // when its arguments cannot observe the difference.
        const cacheable = !event || (event[0] === StepEvent && !this.readsStep);

        if (cacheable && !entities && this.valid) {
            return this.wrappedResult;
        }

        // Nested queries are refreshed per CACHED entity, exactly as
        // getResultForEntity always did (an uncached entity's getArg
        // refreshes them itself): a ProvideArg factory run for one entity
        // can invalidate a nested query mid-refill, and the tuples of the
        // entities after it must see it refreshed. A valid nested query's
        // getResult is an early return, so this costs a call, not a rebuild.
        const refreshNested = this.query.queries.length > 0;

        if (entities || event?.[0] === DeleteEvent) {
            const source = entities ?? this.members();
            const queryResults: QueryResults<Query<Args>> = [];
            for (const entity of source) {
                // Don't rely on the cached query when checking if the entity is supported
                // because the entity (and its entry in the cached query) may have already
                // been removed (e.g. in the case of DeleteEvent).
                if (!this.entities.has(entity.uuid) && !this.query.supportsEntity(entity)) {
                    continue;
                }
                const tuple = this.getTupleForEntity(entity, cacheable, refreshNested, event);
                if (tuple !== undefined) {
                    queryResults.push(tuple);
                }
            }
            if (!cacheable || entities) {
                return queryResults;
            }
            this.revision.count++;
            this.wrappedResult.length = 0;
            for (let i = 0; i < queryResults.length; i++) {
                this.wrappedResult[i] = queryResults[i];
            }
            this.resultValid = true;
            return this.wrappedResult;
        }

        if (!cacheable) {
            const members = this.members();
            const queryResults: QueryResults<Query<Args>> = [];
            for (const entity of members) {
                const tuple = this.getTupleForEntity(entity, false, false, event);
                if (tuple !== undefined) {
                    queryResults.push(tuple);
                }
            }
            return queryResults;
        }

        // We use the same wrappedResult instead of reassigning it because
        // otherwise, we'd have to update the references of all queries
        // that depend on this query.
        const out = this.wrappedResult;
        this.revision.count++;
        if (this.byRow) {
            if (refreshNested && this.entities.size > 0) {
                const nested = this.query.queries;
                for (let i = 0; i < nested.length; i++) {
                    this.queryCache.get(nested[i]!).getResult();
                }
            }
            try {
                if (this.rowsLive) {
                    this.mendRows();
                } else {
                    this.fillRows();
                }
            } catch (e) {
                // Whatever is half done is done over.
                this.dropRows();
                throw e;
            }
            this.resultValid = true;
            return out;
        }
        out.length = 0;
        for (const entity of this.members()) {
            const tuple = this.getTupleForEntity(entity, true, refreshNested, event);
            if (tuple !== undefined) {
                out.push(tuple);
            }
        }

        this.resultValid = true;
        return out;
    }

    /** What an entity's row holds: every member of a `byRow` query has a result. */
    private rowResult(entity: Entity): ArgsToData<Args> {
        const kept = this.entityResults.size > 0
            ? this.entityResults.get(entity) : undefined;
        const tuple = kept ?? this.resolveTuple(entity);
        if (tuple === undefined) {
            throw new Error(`${entity.uuid} has no result in query ${this.query.name}`);
        }
        return tuple;
    }

    /** Resolves every member's row. */
    private fillRows() {
        const out = this.wrappedResult;
        let count = 0;
        for (const entity of this.members()) {
            out[count] = this.rowResult(entity);
            this.rowEntities[count] = entity;
            this.rowOrders[count] = entity.insertionOrder;
            this.rowStale[count] = false;
            count++;
        }
        this.cutRows(count);
        this.staleRows = 0;
        this.leftRows = 0;
        this.firstMarked = Infinity;
        this.joined.length = 0;
        if (this.entityResults.size > 0) {
            this.entityResults.clear();
        }
        this.rowsLive = true;
    }

    /** Brings the rows up to date with what was marked and who joined. */
    private mendRows() {
        const out = this.wrappedResult;
        const entities = this.rowEntities;
        const orders = this.rowOrders;
        const stale = this.rowStale;
        if (this.leftRows === 0) {
            for (let i = this.firstMarked; this.staleRows > 0; i++) {
                if (stale[i]) {
                    out[i] = this.rowResult(entities[i]!);
                    stale[i] = false;
                    this.staleRows--;
                }
            }
        } else {
            let to = this.firstMarked;
            for (let i = to; i < entities.length; i++) {
                const entity = entities[i];
                if (entity === undefined) {
                    continue;
                }
                out[to] = stale[i] ? this.rowResult(entity) : out[i]!;
                entities[to] = entity;
                orders[to] = orders[i]!;
                stale[to] = false;
                to++;
            }
            this.cutRows(to);
            this.staleRows = 0;
            this.leftRows = 0;
        }
        this.firstMarked = Infinity;
        if (this.joined.length > 0) {
            this.joinRows();
        }
        if (this.entityResults.size > 0) {
            this.entityResults.clear();
        }
    }

    private cutRows(length: number) {
        this.wrappedResult.length = length;
        this.rowEntities.length = length;
        this.rowOrders.length = length;
        this.rowStale.length = length;
    }

    private joinRows() {
        const joined = this.joined;
        this.joined = [];
        // Nearly always already in order, and after every row.
        let ordered = true;
        for (let i = 1; i < joined.length && ordered; i++) {
            ordered = joined[i - 1]!.insertionOrder < joined[i]!.insertionOrder;
        }
        if (!ordered) {
            joined.sort((a, b) => a.insertionOrder - b.insertionOrder);
        }
        const out = this.wrappedResult;
        const entities = this.rowEntities;
        const orders = this.rowOrders;
        // The rows after the first who joined are put back behind them.
        let from = entities.length;
        while (from > 0 && orders[from - 1]! > joined[0]!.insertionOrder) {
            from--;
        }
        const laterResults = out.slice(from);
        const laterEntities = entities.slice(from);
        const laterOrders = orders.slice(from);
        this.cutRows(from);
        let later = 0;
        const append = (entity: Entity, order: number, result: ArgsToData<Args>) => {
            out.push(result);
            entities.push(entity);
            orders.push(order);
            this.rowStale.push(false);
        };
        for (let i = 0; i < joined.length; i++) {
            const entity = joined[i]!;
            const order = entity.insertionOrder;
            if (this.entities.get(entity.uuid) !== entity
                || (i > 0 && joined[i - 1] === entity)) {
                // It left again, or joined twice.
                continue;
            }
            while (later < laterOrders.length && laterOrders[later]! < order) {
                append(laterEntities[later]!, laterOrders[later]!, laterResults[later]!);
                later++;
            }
            append(entity, order, this.rowResult(entity));
        }
        for (; later < laterOrders.length; later++) {
            append(laterEntities[later]!, laterOrders[later]!, laterResults[later]!);
        }
    }

    get valid() {
        if (!this.resultValid) {
            return false;
        }
        // `query.queries` is the unwrapped arg list's nested queries:
        // a `ReadOnly(new Query(...))` arg resolves to the same cached
        // results as the bare query (World.getArg unwraps the
        // wrapper), so it must invalidate the same way.
        const nested = this.query.queries;
        for (let i = 0; i < nested.length; i++) {
            if (!this.queryCache.get(nested[i]!).valid) {
                return false;
            }
        }
        return true;
    }
}

class CachelessQueryCacheEntry<Args extends readonly ArgTypes[] = readonly ArgTypes[]> implements QueryCacheEntry<Args> {

    readonly valid = true;

    constructor(private queryCache: QueryCache,
        private query: Query,
        private getArg: World['getArg'],
        private entities: EntityMapWithEvents,
        private resources: ResourceMapWrapped) {
    }

    unsubscribe = () => { };

    count(): number {
        return this.getResult().length;
    }

    getResultForEntity(entity: Entity,
        event?: readonly [EcsEvent<unknown>, unknown]): Either<undefined, ArgsToData<Args>> {
        try {
            const results = this.query.args.map(arg => this.getArg(arg, entity, event));
            const rightResults: unknown[] = [];
            for (const result of results) {
                if (isLeft(result)) {
                    return left(undefined);
                }
                rightResults.push(result.right);
            }

            const result = rightResults as unknown as ArgsToData<Args>;
            return right(result);
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            } else {
                e.message = `${e.message} at query ${this.query.name}`;
                throw e;
            }
        }
    }
    getResult({ entities, event }: {
        entities?: Iterable<Entity>,
        event?: readonly [EcsEvent<unknown>, unknown],
    } = {}): ArgsToData<Args>[] {
        const supportedEntities = [...entities ?? this.entities.values()].filter(
            entity => this.query.supportsEntity(entity));

        const queryResults = supportedEntities.map(entity =>
            [entity, this.getResultForEntity(entity, event)] as const)
            .filter((results): results is [Entity, Right<ArgsToData<Args>>] => isRight(results[1]))
            .map(rightResults => rightResults[1].right);

        return queryResults;
    }

    getResultOfOne(entity: Entity, event: readonly [EcsEvent<unknown>, unknown]) {
        return this.getResult({ entities: [entity], event });
    }
}

type QueryArgsList = readonly ArgTypes[];
export class QueryCache extends DefaultMap<Query, QueryCacheEntry> {
    /**
     * Component-indexed event dispatch. Entity-level events (an entity
     * set or deleted) go to matchAllEntries plus the designated buckets
     * of the entity's components, while component events go only to the
     * entries whose staleness set (query.referencedComponents) contains
     * that component.
     */
    /** Entries whose query requires no components: candidates for
     * every entity set/delete. */
    private matchAllEntries = new Set<CachedQueryCacheEntry>();
    /** Non-empty queries, indexed under ONE designated required
     * component (dynamically chosen as the rarest required component):
     * an entity that lacks it can neither become a member nor have one
     * of the entry's cached tuples. */
    private designatedEntries =
        new Map<UnknownComponent, Set<CachedQueryCacheEntry>>();
    /** Approximate live entity count per component (indexed by BinSetC bit). */
    private componentCounts: number[] = [];
    /** Mirror of the world's entity map, one event behind its own
     * subscription: gives the set handler the entity object a uuid
     * previously mapped. */
    private shadowEntities = new Map<string, Entity>();
    private wildcardEntries = new Set<CachedQueryCacheEntry>();
    private componentEntries =
        new Map<UnknownComponent, Set<CachedQueryCacheEntry>>();
    private readonly getArgFn: World['getArg'];

    constructor(entities: EntityMapWithEvents, resources: ResourceMapWrapped,
        getArg: World['getArg'], fastCtx?: FastArgContext) {
        super((query: Query) =>
            new CachedQueryCacheEntry(this, query, getArg, entities, resources, fastCtx));
        this.getArgFn = getArg;
        for (const [uuid, entity] of entities) {
            this.shadowEntities.set(uuid, entity);
            for (const component of entity.components.keys()) {
                this.incComponentCount(component);
            }
        }
        entities._addFastListener({
            onEntitySet: (uuid, entity) => {
                const previous = this.shadowEntities.get(uuid);
                if (previous === entity) {
                    // Same object re-set: membership and cached tuples are
                    // keyed by identity, so nothing can change (every entry
                    // would early-out).
                    return;
                }
                this.shadowEntities.set(uuid, entity);
                if (previous !== undefined) {
                    for (const component of previous.components.keys()) {
                        this.decComponentCount(component);
                    }
                }
                for (const component of entity.components.keys()) {
                    this.incComponentCount(component);
                }
                for (const entry of this.matchAllEntries) {
                    entry.onEntitySet(uuid, entity);
                }
                for (const component of entity.components.keys()) {
                    const bucket = this.designatedEntries.get(component);
                    if (bucket === undefined) continue;
                    for (const entry of bucket) {
                        entry.onEntitySet(uuid, entity);
                    }
                }
                if (previous !== undefined) {
                    // The uuid previously mapped a different entity object
                    // (e.g. a rollback snapshot restore): entries that held
                    // the OLD entity must drop it even though the new one
                    // does not select them.
                    for (const component of previous.components.keys()) {
                        const bucket = this.designatedEntries.get(component);
                        if (bucket === undefined) continue;
                        for (const entry of bucket) {
                            entry.onEntitySet(uuid, entity);
                        }
                    }
                }
            },
            onEntityDeleted: (uuid, entity) => {
                this.shadowEntities.delete(uuid);
                for (const component of entity.components.keys()) {
                    this.decComponentCount(component);
                }
                for (const entry of this.matchAllEntries) {
                    entry.onEntityDeleted(uuid, entity);
                }
                for (const component of entity.components.keys()) {
                    const bucket = this.designatedEntries.get(component);
                    if (bucket === undefined) continue;
                    for (const entry of bucket) {
                        entry.onEntityDeleted(uuid, entity);
                    }
                }
            },
            onEntitiesRenumbered: () => {
                for (const entry of this.values()) {
                    (entry as CachedQueryCacheEntry).onEntitiesRenumbered();
                }
            },
            onComponentAdded: (uuid, entity, component) => {
                this.incComponentCount(component);
                const entries = this.componentEntries.get(component);
                if (entries !== undefined) {
                    for (const entry of entries) {
                        entry.onComponentAdded(uuid, entity);
                    }
                }
                for (const entry of this.wildcardEntries) {
                    entry.onComponentAdded(uuid, entity);
                }
            },
            onComponentChanged: (_uuid, entity, component) => {
                const entries = this.componentEntries.get(component);
                if (entries !== undefined) {
                    for (const entry of entries) {
                        entry.onComponentChanged(entity);
                    }
                }
                for (const entry of this.wildcardEntries) {
                    entry.onComponentChanged(entity);
                }
            },
            onComponentDeleted: (uuid, entity, component) => {
                this.decComponentCount(component);
                const entries = this.componentEntries.get(component);
                if (entries !== undefined) {
                    for (const entry of entries) {
                        entry.onComponentDeleted(uuid, entity, component);
                    }
                }
                for (const entry of this.wildcardEntries) {
                    entry.onComponentDeleted(uuid, entity, component);
                }
            },
        });
    }

    private getComponentCount(component: UnknownComponent): number {
        const bit = BinSetC.getBit(component);
        return bit < this.componentCounts.length ? this.componentCounts[bit]! : 0;
    }

    private incComponentCount(component: UnknownComponent): void {
        const bit = BinSetC.getBit(component);
        while (this.componentCounts.length <= bit) {
            this.componentCounts.push(0);
        }
        const next = ++this.componentCounts[bit]!;
        if (next === 256 || next === 1024 || next === 4096) {
            this.rebucketComponent(component, next);
        }
    }

    private decComponentCount(component: UnknownComponent): void {
        const bit = BinSetC.getBit(component);
        if (bit < this.componentCounts.length && this.componentCounts[bit]! > 0) {
            this.componentCounts[bit]--;
        }
    }

    /**
     * When a component grows large (e.g. MovementStateComponent with 5,000+
     * projectiles), move multi-component queries out of its designated bucket
     * into their rarest required component (e.g. ShipComponent, BeamComponent).
     */
    private rebucketComponent(component: UnknownComponent, currentCount: number): void {
        const bucket = this.designatedEntries.get(component);
        if (bucket === undefined || bucket.size === 0) {
            return;
        }
        let toMove: [CachedQueryCacheEntry, UnknownComponent][] | undefined;
        for (const entry of bucket) {
            const comps = entry.query.components;
            if (comps.size <= 1) {
                continue;
            }
            let best = component;
            let bestCount = currentCount;
            for (const c of comps) {
                const count = this.getComponentCount(c);
                if (count < bestCount) {
                    bestCount = count;
                    best = c;
                }
            }
            if (best !== component) {
                if (toMove === undefined) {
                    toMove = [];
                }
                toMove.push([entry, best]);
            }
        }
        if (toMove !== undefined) {
            for (let i = 0; i < toMove.length; i++) {
                const [entry, best] = toMove[i]!;
                bucket.delete(entry);
                let targetBucket = this.designatedEntries.get(best);
                if (targetBucket === undefined) {
                    targetBucket = new Set();
                    this.designatedEntries.set(best, targetBucket);
                }
                targetBucket.add(entry);
                entry.designatedComponent = best;
            }
        }
    }

    register(entry: CachedQueryCacheEntry) {
        const components = entry.query.components;
        if (components.size === 0) {
            this.matchAllEntries.add(entry);
        } else {
            let designated: UnknownComponent | undefined;
            let bestCount = Infinity;
            for (const c of components) {
                const count = this.getComponentCount(c);
                if (count < bestCount) {
                    bestCount = count;
                    designated = c;
                }
            }
            entry.designatedComponent = designated;
            let bucket = this.designatedEntries.get(designated!);
            if (bucket === undefined) {
                bucket = new Set();
                this.designatedEntries.set(designated!, bucket);
            }
            bucket.add(entry);
        }
        const referenced = entry.query.referencedComponents;
        if (referenced === null) {
            this.wildcardEntries.add(entry);
        } else {
            for (const component of referenced) {
                let set = this.componentEntries.get(component);
                if (set === undefined) {
                    set = new Set();
                    this.componentEntries.set(component, set);
                }
                set.add(entry);
            }
        }
    }

    unregister(entry: CachedQueryCacheEntry) {
        this.matchAllEntries.delete(entry);
        if (entry.designatedComponent !== undefined) {
            this.designatedEntries.get(entry.designatedComponent)?.delete(entry);
            entry.designatedComponent = undefined;
        }
        this.wildcardEntries.delete(entry);
        const referenced = entry.query.referencedComponents;
        if (referenced !== null) {
            for (const component of referenced) {
                this.componentEntries.get(component)?.delete(entry);
            }
        }
    }

    /**
     * Drops every query's cached results (not its members). Nothing needs
     * this to be right: it is for speed. The results of a world that has
     * run for a while lie scattered in memory, and stepping it costs some 6%
     * more than when they were allocated together, in the order they are
     * read (470 entities, #469).
     */
    dropResults(): void {
        for (const entry of this.values()) {
            (entry as CachedQueryCacheEntry).dropResults();
        }
    }

    /**
     * Number of matching entities for `query`, in O(1) without rebuilding
     * `wrappedResult` whenever `query.exactMemberCount` holds.
     */
    count(query: Query): number {
        return this.get(query).count();
    }

    /**
     * Evaluate `query` directly on `entities` without allocating a
     * `CachedQueryCacheEntry` (used for DeleteEvent-only systems so they
     * never pollute `matchAllEntries`).
     */
    runOnEntities<Args extends QueryArgsList>(
        query: Query<Args>,
        entities: Iterable<Entity>,
        event?: readonly [EcsEvent<unknown>, unknown],
    ): QueryResults<Query<Args>> {
        if (this.has(query)) {
            return this.get(query).getResult({ entities, event });
        }
        const results: QueryResults<Query<Args>> = [];
        const args = query.args;
        const len = args.length;
        for (const entity of entities) {
            if (!query.supportsEntity(entity)) {
                continue;
            }
            const tuple = new Array<unknown>(len);
            let ok = true;
            try {
                for (let i = 0; i < len; i++) {
                    const res = this.getArgFn(args[i], entity, event);
                    if (isLeft(res)) {
                        ok = false;
                        break;
                    }
                    tuple[i] = res.right;
                }
            } catch (e) {
                if (e instanceof Error) {
                    e.message = `${e.message} at query ${query.name}`;
                }
                throw e;
            }
            if (ok) {
                results.push(tuple as unknown as ArgsToData<Args>);
            }
        }
        return results;
    }

    override get<Args extends QueryArgsList>(query: Query<Args>): QueryCacheEntry<Args> {
        return super.get(query) as QueryCacheEntry<Args>;
    };

    override set<Args extends QueryArgsList>(query: Query<Args>, entry: QueryCacheEntry<Args>): this {
        super.set(query, entry);
        return this;
    };

    override has<Args extends QueryArgsList>(query: Query<Args>): boolean {
        return super.has(query);
    };

    override delete<Args extends QueryArgsList>(query: Query<Args>): boolean {
        return super.delete(query);
    };
}
