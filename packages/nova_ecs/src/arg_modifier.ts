import { Either } from "fp-ts/lib/Either.js";
import { ArgData, ArgsToData, ArgTypes, GetArg, GetEntity, UUID } from "./arg_types.js";
import { UnknownComponent } from "./component.js";
import { Query } from "./query.js";


type Transform<Args extends readonly any[], Result> =
    (...args: ArgsToData<Args>) => Either<undefined, ArgData<Result>>;

export type UnknownArgModifier = ArgModifier<readonly ArgTypes[], unknown>;
export type AnyArgModifier = ArgModifier<any, any>;

export class ArgModifier<Args extends readonly ArgTypes[], Result> {
    query: Query<Args>;
    transform: Transform<Args, Result>;
    /**
     * The components whose add / change / delete on an entity can change
     * what this modifier resolves to for that entity — the modifier's
     * contribution to its enclosing query's staleness set (see
     * `Query.referencedComponents`). `null` means unknown: the transform
     * can read arbitrary args (e.g. it holds a raw `GetArg` and the
     * factory declared nothing), so the query cache must conservatively
     * invalidate its results on every component event.
     *
     * Factories whose transform resolves args beyond the modifier
     * query's own (`Optional` fetches its wrapped arg through `GetArg`)
     * declare them via `extraComponents`. Passing `extraComponents:
     * null` explicitly marks the modifier as unknown.
     */
    readonly referencedComponents: ReadonlySet<UnknownComponent> | null;
    /**
     * The args the transform resolves through its raw `GetArg`, for
     * the ambiguity report (ambiguities.ts): with this declared, the
     * modifier reaches its query's other args plus these, instead of
     * "anything" (which is what an undeclared `GetArg` must be taken
     * to mean). `Optional(x)` declares `[x]`.
     */
    readonly reaches: readonly ArgTypes[] | undefined;
    /**
     * True when the modifier's query is nothing but per-entity handles
     * (GetArg, GetEntity, UUID) and requires no component: resolving it
     * is a closure or a reference, so `World.getArg` resolves it
     * directly instead of through the query cache. A cache entry for
     * such a query would require nothing, so it would hold EVERY entity
     * as a member and be swept on every entity set and delete — and
     * `Optional` makes one per use (~200 in the stock plugin set),
     * which made spawning a projectile cost hundreds of entry updates.
     * Cached or not, the transform sees equivalent args (the GetArg
     * closure fetches fresh on every call).
     */
    readonly resolvesDirectly: boolean;
    /**
     * When set (by `Without(Component)`), this modifier excludes any entity
     * carrying `excludedComponent` via `Query.excludedBinSet` in O(1).
     */
    readonly excludedComponent: UnknownComponent | undefined;
    /**
     * When set (by `Optional(arg)`), the wrapped target arg for zero-overhead
     * compiled slot resolution in `QueryCache`.
     */
    readonly optionalTarget: ArgTypes | undefined;
    constructor({ query, transform, extraComponents, reaches, excludedComponent, optionalTarget }: {
        query: Query<Args>, transform: Transform<Args, Result>,
        extraComponents?: ReadonlySet<UnknownComponent> | null,
        reaches?: readonly ArgTypes[],
        excludedComponent?: UnknownComponent,
        optionalTarget?: ArgTypes,
    }) {
        this.query = query;
        this.transform = transform;
        this.reaches = reaches;
        this.excludedComponent = excludedComponent;
        this.optionalTarget = optionalTarget;
        this.resolvesDirectly = query.components.size === 0
            && query.args.every(arg =>
                arg === GetArg || arg === GetEntity || arg === UUID);
        if (extraComponents === null) {
            this.referencedComponents = null;
        } else if (extraComponents === undefined
            && query.args.includes(GetArg)) {
            // The transform gets a raw getArg and declared nothing about
            // what it fetches with it: assume it can read anything.
            this.referencedComponents = null;
        } else if (query.referencedComponents === null) {
            this.referencedComponents = null;
        } else if (extraComponents === undefined) {
            this.referencedComponents = query.referencedComponents;
        } else {
            this.referencedComponents = new Set(
                [...query.referencedComponents, ...extraComponents]);
        }
    }
}

export type ArgModifierResult<M> = M extends ArgModifier<any, infer Result> ? ArgData<Result> : never;
