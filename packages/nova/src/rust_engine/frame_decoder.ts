import type { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import type { EncodedSimulationBridgeEvent } from '../communication/simulation_bridge_events.js';
import type { EntityDelta, SimulationFrame } from '../communication/simulation_frame.js';
import { FrameMessage, HEAD_BYTES } from './frame_message.js';

/** What the engine's half of a SimulationFrame has: the host adds the rest
 * (pacing, roomSpeed). */
export type DecodedFrame = Required<Pick<SimulationFrame,
    'added' | 'changed' | 'removed' | 'events' | 'time' | 'packedProjectiles'>>;

const NONE = 0xffffffff;
/** The events that have a form of their own, by number. Any other is told by
 * its name. */
const EVENT_NAMES = ['ZeroArmorEvent', 'DeathEvent', 'ProjectileExplodeEvent', 'ProjectileCollision'];
const TOLD = 4;
/** A minted uuid is kept under (its prefix's string id + 1) * KEY_STEP + its
 * number. That is exact up to 2^53, so the encoder tells no 2^21st string
 * (`STRINGS`, rust/crates/bridge/src/lib.rs). */
const KEY_STEP = 0x100000000;
/** Minted uuid strings kept for reuse (targets, sources, owners). */
const UUID_CACHE_MAX = 8192;

/** So many strings are no trouble. */
const MANY_STRINGS = 100_000;
/** The engine stops at 2^21, and before that the strings of the largest message must fit. */
const MOST_STRINGS = 1_000_000;

/**
 * Whether a display that holds `held` strings, and held `first` after the
 * message it started with, should start over (`bridge_reset`, whose next
 * message has everything). They only grow, by what each uuid, name and value
 * that comes and goes is called. A room that needs many from the start is let
 * grow to several times that, or it would start over with every frame.
 */
export function stringsRunOut(held: number, first: number): boolean {
    return held > Math.min(MOST_STRINGS, Math.max(MANY_STRINGS, 4 * first));
}

/**
 * The display's half of the bridge to the Rust engine: makes of each message
 * (frame_message.ts) the SimulationFrame that TypeScript's DeltaFrameEncoder
 * and event queue would have given, which applySimulationFrame takes. The
 * messages build on each other: every one must come here, in order.
 *
 * An engine that starts over (`bridge_reset`, or another room) says so in its
 * first message, and the decoder starts over with it. That frame replaces what
 * the display has: all there is is in `added`, and what the display had
 * besides in `removed`.
 */
export class FrameDecoder {
    private strings: string[] = [];
    private firstStrings = 0;
    /** Slot -> uuid. */
    private slots: (string | undefined)[] = [];
    private uuids = new Map<number, string>();
    private ops = new Uint32Array(0);
    private nums = new Float64Array(0);
    /** Where the reading is, in `ops` and in `nums`. */
    private i = 0;
    private j = 0;

    /**
     * `components`: their names by number (componentNames). `weapon(id)`: the
     * ProjectileWeaponData of the display's own game data, which an event of a
     * shot carries: the message has its id alone.
     */
    constructor(private readonly components: readonly string[],
        private readonly weapon: (id: string) => unknown) { }

    /** Whether the engine started over with the last message. */
    startedOver = false;

    /** The strings are running out: the engine should start over before it
     * must stop. */
    get stringsRunOut(): boolean {
        return stringsRunOut(this.strings.length, this.firstStrings);
    }

    decode({ buffer, strings }: FrameMessage): DecodedFrame {
        const [numsLength, opsLength, shotsLength] = new Uint32Array(buffer, 0, 3);
        const nums = this.nums = new Float64Array(buffer, HEAD_BYTES, numsLength);
        const ops = this.ops = new Uint32Array(buffer, HEAD_BYTES + numsLength * 8, opsLength);
        const data = new Float32Array(buffer, HEAD_BYTES + numsLength * 8 + opsLength * 4, shotsLength);
        const [records, gone, eventCount, count, missileCount, weapons, startsOver] = ops;
        const before = startsOver ? this.slots : [];
        this.startedOver = startsOver !== 0;
        if (startsOver) {
            this.strings = [];
            this.slots = [];
            this.uuids.clear();
        }
        for (const s of strings ?? []) {
            this.strings.push(s);
        }
        if (this.strings.length * KEY_STEP >= Number.MAX_SAFE_INTEGER) {
            throw new Error(`the display was told ${this.strings.length} strings, more than it can tell uuids apart with`);
        }
        if (startsOver) {
            this.firstStrings = this.strings.length;
        }
        this.i = 7;
        this.j = 4;
        const weaponIds: string[] = [];
        for (let k = 0; k < weapons; k++) {
            weaponIds.push(this.strings[ops[this.i++]]);
        }
        const added: [string, EncodedEntity][] = [], changed: [string, EntityDelta][] = [];
        for (let k = 0; k < records; k++) {
            this.record(added, changed);
        }
        const removed: string[] = [];
        for (let k = 0; k < gone; k++) {
            const slot = ops[this.i++];
            removed.push(this.slots[slot]!);
            this.slots[slot] = undefined;
        }
        if (startsOver) {
            const has = new Set(this.slots);
            removed.push(...before.filter((uuid): uuid is string => uuid !== undefined && !has.has(uuid)));
        }
        const events: EncodedSimulationBridgeEvent[] = [];
        for (let k = 0; k < eventCount; k++) {
            events.push(this.event());
        }
        return {
            added, changed, removed, events,
            packedProjectiles: { count, simTimeMs: nums[0], data, weaponIds, missileCount },
            time: { time: nums[0], delta_s: nums[1], delta_ms: nums[2], frame: nums[3] },
        };
    }

    /** A uuid: the string `n` if `prefix` is 0, else the string `prefix` - 1
     * and the number `n`. */
    private uuid(): string {
        const prefix = this.ops[this.i++], n = this.ops[this.i++];
        return this.uuidOf(prefix, n);
    }

    private uuidOf(prefix: number, n: number): string {
        if (prefix === 0) {
            return this.strings[n];
        }
        const key = prefix * KEY_STEP + n;
        let uuid = this.uuids.get(key);
        if (uuid === undefined) {
            uuid = this.strings[prefix - 1] + n;
            if (this.uuids.size >= UUID_CACHE_MAX) {
                this.uuids.clear();
            }
            this.uuids.set(key, uuid);
        }
        return uuid;
    }

    private record(added: [string, EncodedEntity][], changed: [string, EntityDelta][]) {
        const ops = this.ops;
        const head = ops[this.i++], counts = ops[this.i++];
        const slot = head >>> 2;
        if (head & 1) {
            this.slots[slot] = this.uuid();
        }
        let name: string | undefined;
        if (head & 2) {
            const a = ops[this.i++], b = ops[this.i++];
            name = a === NONE ? undefined : this.strings[a] + this.strings[b];
        }
        const list: [string, unknown][] = [], gone: string[] = [];
        for (let k = counts & 0xff; k > 0; k--) {
            const w = ops[this.i++];
            const form = (w >>> 8) & 0xff;
            list.push([this.components[w & 0xff], form === 1 ? this.movement(w >>> 16)
                : form === 2 ? this.stat() : this.value()]);
        }
        for (let k = counts >>> 8; k > 0; k--) {
            gone.push(this.components[ops[this.i++]]);
        }
        const uuid = this.slots[slot]!;
        if (head & 1) {
            added.push([uuid, { name, components: list }]);
        } else {
            changed.push([uuid, head & 2 ? { name, changed: list, removed: gone } : { changed: list, removed: gone }]);
        }
    }

    private movement(flags: number) {
        const f = this.nums;
        let j = this.j;
        const movement: Record<string, unknown> = {
            position: { x: f[j], y: f[j + 1] },
            velocity: { x: f[j + 2], y: f[j + 3] },
            rotation: { angle: f[j + 4] },
            turning: f[j + 5],
            turnBack: (flags & 1) !== 0,
            accelerating: f[j + 6],
        };
        j += 7;
        const to = (flags >> 1) & 3;
        if (to === 1) {
            movement.turnTo = null;
        } else if (to === 2) {
            movement.turnTo = { angle: f[j++] };
        } else if (to === 3) {
            movement.turnTo = this.uuid();
        }
        if (flags & 8) {
            movement.targetSpeed = f[j++];
        }
        if (flags & 16) {
            movement.teleportCount = f[j++];
        }
        this.j = j;
        return movement;
    }

    private stat() {
        const f = this.nums, j = this.j;
        this.j = j + 4;
        return { current: f[j], recharge: f[j + 3], max: f[j + 1], min: f[j + 2] };
    }

    private value(): unknown {
        const token = this.ops[this.i++];
        switch (token & 15) {
            case 0: {
                const object: Record<string, unknown> = {};
                for (; ;) {
                    const key = this.ops[this.i++];
                    if ((key & 15) === 1) {
                        return object;
                    }
                    object[this.strings[key >>> 4]] = this.value();
                }
            }
            case 3: return this.nums[this.j++];
            case 4: return this.strings[token >>> 4];
            case 5: return this.uuidOf(token >>> 4, this.ops[this.i++]);
            case 6: return true;
            case 7: return false;
            case 8: return null;
            case 9: return undefined;
            case 10: {
                const list: unknown[] = [];
                for (let n = token >>> 4; n > 0; n--) {
                    list.push(this.value());
                }
                return list;
            }
            default: throw new Error(`the engine's message has the token ${token} at ${this.i - 1}`);
        }
    }

    private event(): EncodedSimulationBridgeEvent {
        const ops = this.ops, f = this.nums;
        const head = ops[this.i++], at = ops[this.i++];
        const kind = head & 0xff, more = head >>> 8 !== 0;
        // (Emitted between two ticks: of none.)
        const tick = at === NONE ? {} : { tick: at };
        if (kind === TOLD) {
            const name = this.strings[ops[this.i++]];
            let to: { entityUuids?: string[] } = {};
            if (more) {
                const entityUuids: string[] = [];
                for (let n = ops[this.i++]; n > 0; n--) {
                    entityUuids.push(this.uuid());
                }
                to = { entityUuids };
            }
            return { name, data: this.value(), ...tick, ...to };
        }
        const name = EVENT_NAMES[kind];
        if (kind < 2) {
            const entityUuids = [this.uuid()];
            const j = this.j;
            this.j += 4;
            return {
                name, data: { time: f[j], delta_s: f[j + 1], delta_ms: f[j + 2], frame: f[j + 3] },
                ...tick, entityUuids,
            };
        }
        const projectileData = this.weapon(this.strings[ops[this.i++]]);
        const data: Record<string, unknown> = { position: { x: f[this.j], y: f[this.j + 1] }, projectileData };
        this.j += 2;
        if (more) {
            data.otherUuid = this.uuid();
        }
        return { name, data, ...tick };
    }
}
