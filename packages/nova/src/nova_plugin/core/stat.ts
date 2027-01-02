import * as t from 'io-ts';
import { isLeft, right } from "fp-ts/lib/Either.js";
import { immerable } from 'immer';


const SEND_INTERVAL = 1000;

class Box<T> {
    [immerable] = true;
    changed = false;
    constructor(public wrappedVal: T) { }

    set val(t: T) {
        this.wrappedVal = t;
        this.changed = true;
    }
    get val() {
        return this.wrappedVal;
    }
}

export class Stat {
    [immerable] = true;
    lastSent = 0;
    private wrappedCurrent: Box<number>;
    private wrappedRecharge: Box<number>;
    private wrappedMax: Box<number>;
    private wrappedMin: Box<number>;

    constructor({ current, recharge, max, min }: {
        current: number,
        recharge: number,
        max: number,
        min?: number,
    }) {
        this.wrappedCurrent = new Box(current);
        this.wrappedRecharge = new Box(recharge);
        this.wrappedMax = new Box(max);
        this.wrappedMin = new Box(min ?? 0);
    }

    step(delta: number) {
        // Deliberately writes wrappedVal (bypassing the `val` setter's
        // changed flag): recharge is simulated deterministically by every
        // peer each tick, so flagging it would flood getDelta's channel
        // with values every peer already computes.
        this.wrappedCurrent.wrappedVal = Math.max(this.min,
            Math.min(this.max, this.current + this.recharge * delta));
    }

    /**
     * Like step, but enforcing only the floor: a stat whose current may
     * exceed its max (the ion charge, which piles up past IonizeMax:
     * reference "Ionization's cap and the afterburner (E6 leftovers),
     * wave 40"). A stat already at or below its max that recharges
     * upward still stops at the max.
     */
    stepUncapped(delta: number) {
        const next = this.current + this.recharge * delta;
        const ceiling = Math.max(this.max, this.current);
        this.wrappedCurrent.wrappedVal = Math.max(this.min,
            Math.min(ceiling, next));
    }

    get percent() {
        if (this.max <= 0) {
            // A stat with no capacity (IonizeMax 0 hulls, shieldless
            // ships) is 0% full, not NaN%.
            return 0;
        }
        return Math.ceil(this.current / this.max * 100);
    }

    getDelta(): PartialStat | undefined {
        const delta: PartialStat = {};

        let changed = false;
        if (this.wrappedCurrent.changed) {
            delta.current = this.current;
            this.wrappedCurrent.changed = false;
            changed = true;
        }

        if (this.wrappedMax.changed) {
            delta.max = this.max;
            this.wrappedMax.changed = false;
            changed = true;
        }

        if (this.wrappedMin.changed) {
            delta.min = this.min;
            this.wrappedMin.changed = false;
            changed = true;
        }

        if (this.wrappedRecharge.changed) {
            delta.recharge = this.recharge;
            this.wrappedRecharge.changed = false;
            changed = true;
        }

        if (changed) {
            return delta;
        }
        return;
    }

    applyDelta(delta: PartialStat) {
        if (delta.current !== undefined) {
            this.wrappedCurrent.wrappedVal = delta.current;
        }

        if (delta.max !== undefined) {
            this.wrappedMax.wrappedVal = delta.max;
        }

        if (delta.min !== undefined) {
            this.wrappedMin.wrappedVal = delta.min;
        }

        if (delta.recharge !== undefined) {
            this.wrappedRecharge.wrappedVal = delta.recharge;
        }
    }

    get current() {
        return this.wrappedCurrent.val;
    }
    set current(val: number) {
        this.wrappedCurrent.val = val;
    }

    get recharge() {
        return this.wrappedRecharge.val;
    }
    set recharge(val: number) {
        this.wrappedRecharge.val = val;
    }

    get max() {
        return this.wrappedMax.val;
    }
    set max(val: number) {
        this.wrappedMax.val = val;
    }
    get min() {
        return this.wrappedMin.val;
    }
    set min(val: number) {
        this.wrappedMin.val = val;
    }
}

const StatContents = {
    current: t.number,
    recharge: t.number,
    max: t.number,
    min: t.number,
};

const statState = t.type(StatContents);
export const stat = new t.Type('Stat',
    (u): u is Stat => u instanceof Stat,
    (i, context) => {
        const decoded = statState.validate(i, context);
        if (isLeft(decoded)) {
            return decoded;
        }
        return right(new Stat(decoded.right));
    },
    (stat) => (statState.encode({
        current: stat.current,
        max: stat.max,
        min: stat.min,
        recharge: stat.recharge,
    }))
);

/**
 * What `stat` decodes `encoded` to, or undefined if that is for `stat` to
 * refuse. The page decodes the shield of every ship on every frame, and the
 * codec makes some ten objects on the way to each Stat.
 */
export function quickStat(encoded: unknown): Stat | undefined {
    if (typeof encoded !== 'object' || encoded === null
        || Array.isArray(encoded)) {
        return undefined;
    }
    const contents = encoded as Record<string, unknown>;
    const { current, recharge, max, min } = contents;
    return typeof current === 'number' && typeof recharge === 'number'
        && typeof max === 'number' && typeof min === 'number'
        ? new Stat({ current, recharge, max, min }) : undefined;
}

export const PartialStat = t.partial(StatContents);
export type PartialStat = t.TypeOf<typeof PartialStat>;

export function getStatDelta(_a: Stat, b: Stat): PartialStat | undefined {
    const now = new Date().getTime();
    if (b.lastSent + SEND_INTERVAL < now) {
        b.lastSent = now;
        return b.getDelta();
    }
    return undefined;
}

export function applyStatDelta(stat: Stat, delta: PartialStat) {
    stat.applyDelta(delta);
}
