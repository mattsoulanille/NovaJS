import { applyPatches, createDraft, enableMapSet, enablePatches, finishDraft, isDraft, isDraftable, Patch, setAutoFreeze } from "immer";
import { ArgsToData, ArgTypes, UUID } from "./arg_types.js";
import { DeleteEvent, StepEvent } from "./events.js";
import { Optional } from "./optional.js";
import { Plugin } from "./plugin.js";
import { Resource } from "./resource.js";
import { BaseSystemArgs, System } from "./system.js";
import { DefaultMap } from "./utils.js";


class AsyncSystemData {
    systems: DefaultMap<string /* system name */,
        DefaultMap<string /* entity uuid */, {
            patches: Patch[][],
            promise: Promise<void>,
            running?: boolean, // Only meaningful on exclusive systems
        }>> = new DefaultMap(
            () => new DefaultMap(() => {
                return {
                    patches: [],
                    promise: Promise.resolve(),
                }
            })
        );
    /** Entity UUIDs with unapplied patches per system name. */
    pendingPatches = new Map<string /* system name */, Set<string /* uuid */>>();
    done: Promise<void> = Promise.resolve();
}

export const AsyncSystemResource = new Resource<AsyncSystemData>('AsyncSystemResource');

export interface AsyncSystemArgs<StepArgTypes extends readonly ArgTypes[]>
    extends BaseSystemArgs<StepArgTypes> {
    step: (...args: ArgsToData<StepArgTypes>) =>
        Promise<void | boolean>;
    exclusive?: boolean; // Run this system only once at a time (per entity)
    skipIfApplyingPatches?: boolean; // Don't run the system if there are patches to apply from previous runs. Just apply the patches.
    alwaysRunOnEvents?: boolean; // Always run the system on events other than the step event.
    /**
     * Cheap pre-check on the undrafted args, evaluated after pending
     * patches are applied and before anything is drafted. Returning
     * false skips this run entirely — equivalent to `step` returning
     * immediately without touching its drafts, minus the drafts, the
     * promise and the empty patch set. Must be a pure read.
     */
    shouldRun?: (...args: ArgsToData<StepArgTypes>) => boolean;
}

enablePatches();
enableMapSet();
setAutoFreeze(false);

export const OptionalStepEvent = Optional(StepEvent);

export class AsyncSystem<StepArgTypes extends readonly ArgTypes[] = readonly ArgTypes[]>
    extends System<[typeof AsyncSystemResource, typeof UUID, typeof OptionalStepEvent, ...StepArgTypes]> {
    constructor(systemArgs: AsyncSystemArgs<StepArgTypes>) {
        const alwaysRunOnEvents = systemArgs.alwaysRunOnEvents ?? true;
        super({
            ...systemArgs,
            args: [AsyncSystemResource, UUID, OptionalStepEvent, ...systemArgs.args],
            step: (asyncSystemData, UUID, step, ...stepArgs) => {
                const systemMap = Map.prototype.get.call(
                    asyncSystemData.systems, this.name) as
                    DefaultMap<string, { patches: Patch[][]; promise: Promise<void>; running?: boolean }> | undefined;
                let entityStatus = systemMap !== undefined
                    ? (Map.prototype.get.call(systemMap, UUID) as
                        { patches: Patch[][]; promise: Promise<void>; running?: boolean } | undefined)
                    : undefined;

                const canSkip = step || !alwaysRunOnEvents;
                if (entityStatus === undefined) {
                    if (systemArgs.shouldRun && !systemArgs.shouldRun(...stepArgs)) {
                        return;
                    }
                    entityStatus = asyncSystemData.systems.get(this.name).get(UUID);
                } else {
                    if (systemArgs.exclusive && entityStatus.running && canSkip) {
                        return;
                    }
                    if (entityStatus.patches.length > 0) {
                        entityStatus.running = true; // Only for exclusive systems.

                        // Apply patches from the previous complete run.
                        // Note that this only runs if the entity still exists.
                        // This is a hack to force immer to treat stepArgs
                        // as if it were a draft. It greatly simplifies the rest
                        // of the code, but may break in the future.
                        (stepArgs as any)[Symbol.for('immer-state')] = true;
                        const willSkip = systemArgs.skipIfApplyingPatches && canSkip;
                        for (const patches of entityStatus.patches) {
                            applyPatches(stepArgs, patches);
                        }
                        (stepArgs as any)[Symbol.for('immer-state')] = false;
                        entityStatus.patches.length = 0;
                        asyncSystemData.pendingPatches.get(this.name)?.delete(UUID);
                        if (willSkip) {
                            entityStatus.running = false;
                            return;
                        }
                    }
                    if (systemArgs.shouldRun && !systemArgs.shouldRun(...stepArgs)) {
                        entityStatus.running = false;
                        return;
                    }
                }
                entityStatus.running = true; // Only for exclusive systems.

                // Although, it looks simpler, can't do the following:
                // 'const draftArgs = createDraft(stepArgs);'
                // Must individually draft arguments so that if the argument
                // is already a draft, immer knows to use the original
                // (instead of the draft proxy) as the new draft's base.
                // Otherwise, when the original argument (which is a draft) is
                // finished, looking at the async system's draft of it will
                // look at the original arg's proxy, which is revoked.
                const draftArgs = stepArgs.map(arg => {
                    if (isDraftable(arg)) {
                        return createDraft(arg as Object);
                    }
                    return arg;
                }) as typeof stepArgs;

                // Tracker issue: a rejected step() has no catch here, so
                // entityStatus.running is never cleared for that entity
                // and the rejection propagates into asyncSystemData.done.
                const status = entityStatus;
                status.promise = systemArgs.step(...draftArgs)
                    .then(apply => {
                        if (apply != null && !apply) {
                            // Do not apply patches
                            return;
                        }

                        const patches: Patch[] = [];
                        for (let i = 0; i < draftArgs.length; i++) {
                            const arg = draftArgs[i];
                            if (!isDraft(arg)) {
                                continue;
                            }

                            let argPatches: Patch[] | undefined;
                            finishDraft(arg, (forwardPatches) => {
                                argPatches = forwardPatches;
                            });

                            if (!argPatches) {
                                throw new Error('Got no patches when calling async system');
                            }
                            for (let patch of argPatches) {
                                // Edit the patch path to include the index
                                // of the argument.
                                patch.path.unshift(i);
                            }
                            patches.push(...argPatches);
                        }

                        if (patches.length > 0) {
                            status.patches.push(patches);
                            let pending = asyncSystemData.pendingPatches.get(this.name);
                            if (pending === undefined) {
                                pending = new Set();
                                asyncSystemData.pendingPatches.set(this.name, pending);
                            }
                            pending.add(UUID);
                        }
                        status.running = false;
                    });

                asyncSystemData.done = Promise.all([
                    asyncSystemData.done,
                    status.promise
                ]).then(() => {/* Ignore non-errors */ });
            }
        });
    }
}

export const AsyncSystemCleanup = new System({
    name: 'AsyncSystemCleanup',
    events: [DeleteEvent],
    args: [UUID, AsyncSystemResource] as const,
    step(deleted, asyncSystemData) {
        for (const entities of asyncSystemData.systems.values()) {
            entities.delete(deleted);
        }
        for (const pending of asyncSystemData.pendingPatches.values()) {
            pending.delete(deleted);
        }
    }
});

export const AsyncSystemPlugin: Plugin = {
    name: 'AsyncSystem',
    build: (world) => {
        world.resources.set(AsyncSystemResource, new AsyncSystemData());
        // AsyncSystemCleanup is lazily added by World.addSystem when an
        // AsyncSystem is actually registered, avoiding DeleteEvent / QueryCache
        // overhead in worlds without async systems.
    }
};
