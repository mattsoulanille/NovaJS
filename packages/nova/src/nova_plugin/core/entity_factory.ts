import { Component, UnknownComponent } from "nova_ecs/component";
import { Entity } from "nova_ecs/entity";
import { Resource } from "nova_ecs/resource";
import { SnapshotPoliciesResource } from "nova_ecs/plugins/snapshot_plugin";
import { World } from "nova_ecs/world";
import { SimulationGameDataInterface } from "../../client/gamedata/simulation_game_data.js";
import { SimulationGameDataResource } from "./game_data_resource.js";

/**
 * A registered derivation of a component from game data. Plugins
 * register derivers next to their systems (so mods stay self-contained)
 * and `completeEntity` runs them synchronously wherever a full entity
 * is needed: staged insertion now; snapshot restore and multiplayer
 * ingress later.
 *
 * Derivers run in registration order, so register dependencies first
 * (e.g. ship data before ship physics).
 */
export interface EntityDeriver<Data = unknown> {
    name: string;
    /** The component this deriver attaches. Skipped if present. */
    provided: Component<Data>;
    /** Components the entity must already have for this to apply. */
    requires: readonly UnknownComponent[];
    /**
     * A restore keeps a derived component when its snapshot policy's
     * `derivedFrom` inputs are unchanged (snapshot_policies.ts). A deriver
     * that comes to read anything besides those inputs and game data must
     * add it there, or a restore keeps a stale component and worlds fork.
     *
     * Derives the component from pre-warmed game data caches. Returns
     * undefined if the data is not available (completeEntity treats
     * this as an error, since it loads the entity's data first).
     */
    derive: (entity: Entity, gameData: SimulationGameDataInterface) => Data | undefined;
}

export const EntityDeriversResource =
    new Resource<EntityDeriver[]>('EntityDerivers');

/**
 * A conditional / multi-component derivation hook run by
 * `deriveEntityComponents` (e.g. wire-derived hulls and conditional tags).
 * Kept separate from `EntityDeriversResource` because `EntityDeriversResource`
 * represents unconditional `requires -> provided` invariants checked by
 * `wire_snapshot_test`'s `outstandingDerivers`.
 */
export interface ConditionalEntityDeriver {
    name: string;
    /** Returns true if it attached any component to `entity`. */
    apply: (entity: Entity, gameData: SimulationGameDataInterface) => boolean;
}

export const ConditionalDeriversResource =
    new Resource<ConditionalEntityDeriver[]>('ConditionalDerivers');

/** Registers a deriver, creating the registry resource if needed. */
export function registerEntityDeriver<Data>(world: World, deriver: EntityDeriver<Data>) {
    let derivers = world.resources.get(EntityDeriversResource);
    if (!derivers) {
        derivers = [];
        world.resources.set(EntityDeriversResource, derivers);
    }
    derivers.push(deriver as EntityDeriver);
}

/** Registers a conditional deriver run by `deriveEntityComponents`. */
export function registerConditionalDeriver(
    world: World, deriver: ConditionalEntityDeriver) {
    let derivers = world.resources.get(ConditionalDeriversResource);
    if (!derivers) {
        derivers = [];
        world.resources.set(ConditionalDeriversResource, derivers);
    }
    derivers.push(deriver);
}

/**
 * Runs the registered derivers on an entity whose game data is already
 * loaded. Synchronous, so it can run at snapshot restore.
 *
 * THE INSERTION CONTRACT: every entity enters a simulation world with
 * this already run on it — genesis (completeEntity), an input record
 * (addEntity, mission ships), and every mid-tick spawn (spawnNpc, a bay
 * launch). Snapshot restore runs it on every restored entity, so an
 * entity the live world held with a deriver still outstanding (left
 * for its provider system to fill in a step later) would be restored
 * AHEAD of the live one, and the two worlds fork from that tick (#134).
 */
export function deriveEntityComponents(world: World, entity: Entity) {
    const derivers = world.resources.get(EntityDeriversResource);
    const conditionalDerivers = world.resources.get(ConditionalDeriversResource);
    const dLen = derivers !== undefined ? derivers.length : 0;
    const cLen = conditionalDerivers !== undefined ? conditionalDerivers.length : 0;
    const totalCount = dLen + cLen;
    if (totalCount === 0) {
        return;
    }
    if (entity._derivedVersion === entity._structVersion
        && entity._derivedWorld === world
        && entity._derivedCount === totalCount) {
        return;
    }
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!gameData) {
        return;
    }
    const comps = entity.components;
    // Run to a fixpoint so derivers can depend on each other's outputs
    // regardless of registration order.
    let warned: Set<string> | undefined;
    let progressed = true;
    while (progressed) {
        progressed = false;
        if (derivers !== undefined) {
            for (let i = 0; i < dLen; i++) {
                const deriver = derivers[i]!;
                if (comps.has(deriver.provided)) {
                    continue;
                }
                const reqs = deriver.requires;
                let hasAll = true;
                for (let r = 0; r < reqs.length; r++) {
                    if (!comps.has(reqs[r]!)) {
                        hasAll = false;
                        break;
                    }
                }
                if (!hasAll) {
                    continue;
                }
                const value = deriver.derive(entity, gameData);
                if (value === undefined) {
                    // Requirements are met but the data is missing: a cache
                    // miss, which completeEntity's loading should prevent.
                    if (warned === undefined) {
                        warned = new Set<string>();
                    }
                    if (!warned.has(deriver.name)) {
                        warned.add(deriver.name);
                        console.warn(`Deriver ${deriver.name} could not derive `
                            + `${deriver.provided.name}: game data not loaded`);
                    }
                    continue;
                }
                comps.set(deriver.provided, value);
                progressed = true;
            }
        }
        if (conditionalDerivers !== undefined) {
            for (let i = 0; i < cLen; i++) {
                if (conditionalDerivers[i]!.apply(entity, gameData)) {
                    progressed = true;
                }
            }
        }
    }
    if (warned === undefined) {
        entity._derivedVersion = entity._structVersion;
        entity._derivedWorld = world;
        entity._derivedCount = totalCount;
    }
}

/**
 * What a restore of this world would change (a check for specs): the derived
 * components that snapshots leave out ('skip') and that are not what their
 * deriver makes of the entity as it now stands, one line each. Between two
 * ticks there must be none. A restore derives them anew, so a world that
 * rolled back or joined and one that never did would differ from here on,
 * and the digest, which does not cover them, would not say so.
 */
export function staleDerivedComponents(world: World): string[] {
    const policies = world.resources.get(SnapshotPoliciesResource);
    const gameData = world.resources.get(SimulationGameDataResource);
    if (!policies || !gameData) {
        return [];
    }
    const skipped = (world.resources.get(EntityDeriversResource) ?? [])
        .filter(({ provided }) =>
            policies.components.get(provided)?.policy === 'skip');
    const stale: string[] = [];
    for (const [uuid, entity] of world.entities) {
        for (const { provided, requires, derive } of skipped) {
            if (!requires.every(component => entity.components.has(component))) {
                continue;
            }
            const live = JSON.stringify(entity.components.get(provided));
            const derived = JSON.stringify(derive(entity, gameData));
            if (live !== derived) {
                stale.push(`${uuid} ${provided.name}: ${live}, and a restore `
                    + `makes it ${derived}`);
            }
        }
    }
    return stale;
}
