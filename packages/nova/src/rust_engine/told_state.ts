import type { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import type { EntityDelta, EntityFrame } from '../communication/simulation_frame.js';

type Frame = Pick<EntityFrame, 'added' | 'changed' | 'removed'>;

/** Whether the display can tell the two apart: they are JSON to it, which has
 * no -0, writes what is no number as null, and leaves out what is undefined. */
function alike(a: unknown, b: unknown): boolean {
    const plain = (value: unknown) => value === undefined
        || typeof value === 'number' && !Number.isFinite(value) ? null : value;
    const x = plain(a), y = plain(b);
    if (x === y) {
        return true;
    }
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null
        || Array.isArray(x) !== Array.isArray(y)) {
        return false;
    }
    if (Array.isArray(x)) {
        const other = y as unknown[];
        return x.length === other.length && x.every((value, i) => alike(value, other[i]));
    }
    const from = x as Record<string, unknown>, to = y as Record<string, unknown>;
    const has = (of: Record<string, unknown>) => Object.keys(of).filter(key => of[key] !== undefined);
    const keys = has(from);
    return keys.length === has(to).length
        && keys.every(key => to[key] !== undefined && alike(from[key], to[key]));
}

/**
 * What the display has of the entities, by the frames so far. The engine tells
 * only what changed, until it starts over (another room, or too many strings:
 * frame_decoder.ts) and tells everything. The display is to hear nothing of
 * that: TypeScript's encoder goes on over a new genesis or baseline.
 */
export class ToldState {
    private readonly entities = new Map<string, { name?: string, components: Map<string, unknown> }>();

    uuids(): string[] {
        return [...this.entities.keys()];
    }

    /** The display has nothing. */
    clear() {
        this.entities.clear();
    }

    /** Notes a frame of changes. */
    note({ added, changed, removed }: Frame) {
        for (const [uuid, entity] of added) {
            this.has(uuid, entity);
        }
        for (const [uuid, delta] of changed) {
            const entity = this.entities.get(uuid);
            if (!entity) {
                throw new Error(`the engine tells of a change of ${uuid}, which the display has not`);
            }
            if ('name' in delta) {
                entity.name = delta.name;
            }
            for (const [name, value] of delta.changed) {
                entity.components.set(name, value);
            }
            for (const name of delta.removed) {
                entity.components.delete(name);
            }
        }
        for (const uuid of removed) {
            this.entities.delete(uuid);
        }
    }

    /** `frame` without the changes to what the display has already. */
    unlike({ changed, ...rest }: Frame): Frame {
        const really = changed.map(([uuid, { name, ...delta }]): [string, EntityDelta] => {
            const had = this.entities.get(uuid);
            return [uuid, {
                ...delta, ...name === undefined || name === had?.name ? {} : { name }, changed: delta.changed.filter(([name, value]) =>
                    !had?.components.has(name) || !alike(had.components.get(name), value)),
            }];
        });
        return { ...rest, changed: really.filter(([, delta]) =>
            'name' in delta || delta.changed.length + delta.removed.length > 0) };
    }

    /** The changes from what the display has to `all`, which it has then. */
    changesTo(all: [string, EncodedEntity][]): Frame {
        const frame: Frame = { added: [], changed: [], removed: [] };
        const there = new Set(all.map(([uuid]) => uuid));
        for (const uuid of this.entities.keys()) {
            if (!there.has(uuid)) {
                frame.removed.push(uuid);
            }
        }
        frame.removed.forEach(uuid => this.entities.delete(uuid));
        for (const [uuid, entity] of all) {
            const had = this.entities.get(uuid);
            if (!had) {
                frame.added.push([uuid, entity]);
            } else {
                const names = new Set(entity.components.map(([name]) => name));
                const delta: EntityDelta = {
                    ...had.name === entity.name ? {} : { name: entity.name },
                    changed: entity.components.filter(([name, value]) =>
                        !had.components.has(name) || !alike(had.components.get(name), value)),
                    removed: [...had.components.keys()].filter(name => !names.has(name)),
                };
                if ('name' in delta || delta.changed.length + delta.removed.length > 0) {
                    frame.changed.push([uuid, delta]);
                }
            }
            this.has(uuid, entity);
        }
        return frame;
    }

    private has(uuid: string, { name, components }: EncodedEntity) {
        this.entities.set(uuid, { name, components: new Map(components) });
    }
}
