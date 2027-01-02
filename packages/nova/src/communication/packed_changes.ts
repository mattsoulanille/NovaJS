import { EntityDelta, SimulationFrame } from './simulation_frame.js';

/**
 * A frame's `changed`, packed for the way from the simulation worker to the
 * page.
 *
 * In a fight every ship moves and recharges in every frame, and the message
 * with that made a dozen small objects and strings for each ship on the page,
 * only to be read once: a fifth of all that the page left to its garbage
 * collector (#537), whose pauses are most of the late frames on a slow
 * computer. Packed, all of it is one transferred array of numbers.
 *
 * Nothing but the form changes: `numbers` is a walk through the deltas in their
 * order, each component at its place, and a component that is no movement
 * state and no Stat comes along as it is, in `others`. Only what crosses to the
 * page is packed (simulation_bridge_browser_worker_entry.ts): the wire, and a
 * host in the same thread, know `changed` alone.
 *
 * `numbers` has for each entity: its uuid, whether it has a name (0 or 1), the
 * name if so, how many components changed and how many were removed, then the
 * changed ones and the names of the removed ones. All strings are indices into
 * `strings`. A changed component is one of
 *
 *   OTHER                          the next of `others`
 *   MOVEMENT, flags, x, y, vx, vy, rotation, turning, accelerating
 *                                  and as `flags` says: turnTo, targetSpeed,
 *                                  teleportCount
 *   STAT, name, current, recharge, max, min
 */
export interface PackedChanges {
    numbers: Float64Array;
    others: EntityDelta['changed'];
    /**
     * The strings that `numbers` refers to. They are told once: on the way this
     * has only the new ones, and ChangesReceiver puts in the whole table.
     */
    strings: string[];
    /** How many strings were told before these, since the first frame. The
     * receiver has seen as many, or it lacks a frame and its table is not the
     * one that `numbers` refers to. */
    before: number;
    /** The table begins anew with these strings. */
    fresh?: true;
}

export const OTHER = 0;
export const MOVEMENT = 1;
export const STAT = 2;

export const TURN_BACK = 1;
/** What `turnTo` is: absent, null, a string or an angle. */
export const TURN_TO = 2 | 4;
export const TURN_TO_NULL = 2;
export const TURN_TO_STRING = 4;
export const TURN_TO_ANGLE = 2 | 4;
export const TARGET_SPEED = 8;
export const TELEPORT_COUNT = 16;

/** So many strings are told before the table begins anew: those of entities
 * long gone are not kept for as long as the system lasts. */
const MOST_STRINGS = 4096;

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null;
}

function isStat(value: unknown): value is Record<'current' | 'recharge' | 'max' | 'min', number> {
    if (!isObject(value) || Array.isArray(value)
        || typeof value.current !== 'number'
        || typeof value.recharge !== 'number' || typeof value.max !== 'number'
        || typeof value.min !== 'number') {
        return false;
    }
    let keys = 0;
    for (const _ in value) {
        keys++;
    }
    return keys === 4;
}

/** The `flags` of a movement state, or undefined if it is none that
 * `numbers` has a form for. */
function movementFlags(value: unknown): number | undefined {
    if (!isObject(value)) {
        return undefined;
    }
    const { position, velocity, rotation } = value;
    if (!isObject(position) || !isObject(velocity) || !isObject(rotation)
        || typeof position.x !== 'number' || typeof position.y !== 'number'
        || typeof velocity.x !== 'number' || typeof velocity.y !== 'number'
        || typeof rotation.angle !== 'number'
        || typeof value.turning !== 'number'
        || typeof value.accelerating !== 'number'
        || typeof value.turnBack !== 'boolean') {
        return undefined;
    }
    let flags = value.turnBack ? TURN_BACK : 0;
    const { turnTo } = value;
    if (turnTo === null) {
        flags |= TURN_TO_NULL;
    } else if (typeof turnTo === 'string') {
        flags |= TURN_TO_STRING;
    } else if (isObject(turnTo) && typeof turnTo.angle === 'number') {
        flags |= TURN_TO_ANGLE;
    } else if (turnTo !== undefined) {
        return undefined;
    }
    for (const [key, flag] of [['targetSpeed', TARGET_SPEED],
        ['teleportCount', TELEPORT_COUNT]] as const) {
        if (typeof value[key] === 'number') {
            flags |= flag;
        } else if (value[key] !== undefined) {
            return undefined;
        }
    }
    return flags;
}

/** The worker's side: one for each system that the page shows. */
export class ChangesPacker {
    private scratch = new Float64Array(1024);
    private length = 0;
    private readonly indices = new Map<string, number>();
    private told: string[] = [];
    /** How many strings were told up to the frame before. */
    private before = 0;

    /** For a page that lacks a frame: the next one tells all its strings. */
    beginAnew() {
        this.indices.clear();
    }

    /** Packs the frame's `changed`. (A frame without any stays as it is.) */
    pack(frame: SimulationFrame): SimulationFrame {
        if (frame.changed.length === 0) {
            return frame;
        }
        const fresh = this.indices.size === 0 || this.indices.size > MOST_STRINGS;
        if (fresh) {
            this.indices.clear();
        }
        this.length = 0;
        this.told = [];
        const others: EntityDelta['changed'] = [];
        for (const [uuid, delta] of frame.changed) {
            this.entity(uuid, delta, others);
        }
        const { before } = this;
        this.before += this.told.length;
        return {
            ...frame,
            changed: [],
            packedChanges: {
                numbers: this.scratch.slice(0, this.length),
                others,
                strings: this.told,
                before,
                ...(fresh ? { fresh } : {}),
            },
        };
    }

    private entity(uuid: string, delta: EntityDelta, others: EntityDelta['changed']) {
        this.string(uuid);
        if (delta.name === undefined) {
            this.number(0);
        } else {
            this.number(1);
            this.string(delta.name);
        }
        this.number(delta.changed.length);
        this.number(delta.removed.length);
        for (const component of delta.changed) {
            const [name, value] = component;
            const flags = name === 'MovementState' ? movementFlags(value) : undefined;
            if (flags !== undefined) {
                this.movement(value as Fields, flags);
            } else if (isStat(value)) {
                this.number(STAT);
                this.string(name);
                this.number(value.current);
                this.number(value.recharge);
                this.number(value.max);
                this.number(value.min);
            } else {
                this.number(OTHER);
                others.push(component);
            }
        }
        for (const name of delta.removed) {
            this.string(name);
        }
    }

    private movement(value: Fields, flags: number) {
        const { position, velocity, rotation, turnTo } = value as Record<string, Fields>;
        this.number(MOVEMENT);
        this.number(flags);
        this.number(position!.x as number);
        this.number(position!.y as number);
        this.number(velocity!.x as number);
        this.number(velocity!.y as number);
        this.number(rotation!.angle as number);
        this.number(value.turning as number);
        this.number(value.accelerating as number);
        if ((flags & TURN_TO) === TURN_TO_STRING) {
            this.string(value.turnTo as string);
        } else if ((flags & TURN_TO) === TURN_TO_ANGLE) {
            this.number(turnTo!.angle as number);
        }
        if (flags & TARGET_SPEED) {
            this.number(value.targetSpeed as number);
        }
        if (flags & TELEPORT_COUNT) {
            this.number(value.teleportCount as number);
        }
    }

    private number(value: number) {
        if (this.length === this.scratch.length) {
            const larger = new Float64Array(this.length * 2);
            larger.set(this.scratch);
            this.scratch = larger;
        }
        this.scratch[this.length++] = value;
    }

    private string(value: string) {
        let index = this.indices.get(value);
        if (index === undefined) {
            index = this.indices.size;
            this.indices.set(value, index);
            this.told.push(value);
        }
        this.number(index);
    }
}

/**
 * The page's side: has to see each frame of its worker, in their order, as it
 * comes in. The frame can be applied whenever, or never.
 */
export class ChangesReceiver {
    private strings: string[] = [];
    private told = 0;

    /**
     * Whether the frame can be applied. One whose strings do not follow on those
     * that came before is not: a uuid in it would be another ship's.
     */
    receive({ packedChanges: packed }: SimulationFrame): boolean {
        if (!packed || packed.strings === this.strings) {
            // (The latter was here before.)
            return true;
        }
        if (packed.fresh) {
            // (A frame that waits to be applied has the old one.)
            this.strings = packed.strings;
        } else {
            if (packed.before !== this.told) {
                return false;
            }
            for (const value of packed.strings) {
                this.strings.push(value);
            }
        }
        this.told = packed.before + packed.strings.length;
        packed.strings = this.strings;
        return true;
    }
}
