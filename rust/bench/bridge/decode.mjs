// The display's half of the bridge prototype: a message from crates/bridge
// back into the SimulationFrame that applySimulationFrame
// (nova communication/apply_simulation_frame.ts) takes today.
// The format is described in crates/bridge/src/lib.rs.
const NONE = 0xffffffff;
/** A minted uuid is kept under (its prefix's string id + 1) * KEY_STEP + its number. That is exact up to 2^53, so the encoder tells no 2^21st string (`STRINGS`, crates/bridge). */
const KEY_STEP = 0x100000000;
export const EVENT_NAMES = ['ZeroArmorEvent', 'DeathEvent', 'ProjectileExplodeEvent', 'ProjectileCollision'];
/** Minted uuid strings kept for reuse (targets, sources, owners). */
const UUID_CACHE_MAX = 8192;

export class Decoder {
    /** `components`: the encoder's component names, by id. `weapon(id)`: the
     * display's own ProjectileWeaponData record (its game-data cache); the
     * events of today's bridge carry a copy of the whole record instead. */
    constructor(components, weapon) {
        this.components = components;
        this.weapon = weapon;
        this.strings = [];
        this.slots = []; // slot -> uuid
        this.uuids = new Map();
        this.ops = this.nums = undefined;
        this.i = this.j = 0;
    }

    uuid(prefix, n) {
        if (prefix === 0) return this.strings[n];
        const key = prefix * KEY_STEP + n;
        let s = this.uuids.get(key);
        if (s === undefined) {
            s = this.strings[prefix - 1] + n;
            if (this.uuids.size >= UUID_CACHE_MAX) this.uuids.clear();
            this.uuids.set(key, s);
        }
        return s;
    }

    decode({ buffer, strings }) {
        if (strings !== undefined) for (const s of strings) this.strings.push(s);
        if (this.strings.length * KEY_STEP >= Number.MAX_SAFE_INTEGER) throw new Error(`the display was told ${this.strings.length} strings, more than it can tell uuids apart with`);
        const [numsLen, opsLen, shotsLen] = new Uint32Array(buffer, 0, 3);
        const nums = this.nums = new Float64Array(buffer, 16, numsLen);
        const ops = this.ops = new Uint32Array(buffer, 16 + numsLen * 8, opsLen);
        const data = new Float32Array(buffer, 16 + numsLen * 8 + opsLen * 4, shotsLen);
        const nRecords = ops[0], nRemoved = ops[1], nEvents = ops[2], count = ops[3], missileCount = ops[4], nWeapons = ops[5];
        this.i = 6;
        this.j = 4;
        const weaponIds = [];
        for (let k = 0; k < nWeapons; k++) weaponIds.push(this.strings[ops[this.i++]]);
        const added = [], changed = [], removed = [], events = [];
        for (let k = 0; k < nRecords; k++) this.record(added, changed);
        for (let k = 0; k < nRemoved; k++) removed.push(this.slots[ops[this.i++]]);
        for (let k = 0; k < nEvents; k++) events.push(this.event());
        return {
            added, changed, removed,
            packedProjectiles: { count, simTimeMs: nums[0], data, weaponIds, missileCount },
            time: { time: nums[0], delta_s: nums[1], delta_ms: nums[2], frame: nums[3] },
            events,
        };
    }

    record(added, changed) {
        const ops = this.ops;
        const head = ops[this.i++], counts = ops[this.i++];
        const slot = head >>> 2;
        const list = [], gone = [];
        if (head & 1) {
            const p = ops[this.i++];
            this.slots[slot] = this.uuid(p, ops[this.i++]);
        }
        let name;
        if (head & 2) {
            const a = ops[this.i++], b = ops[this.i++];
            name = a === NONE ? undefined : this.strings[a] + this.strings[b];
        }
        for (let k = counts & 0xff; k > 0; k--) {
            const w = ops[this.i++];
            const form = (w >>> 8) & 0xff;
            list.push([this.components[w & 0xff], form === 1 ? this.movement(w >>> 16) : form === 2 ? this.stat() : this.value()]);
        }
        for (let k = counts >>> 8; k > 0; k--) gone.push(this.components[ops[this.i++]]);
        const uuid = this.slots[slot];
        if (head & 1) added.push([uuid, { name, components: list }]);
        else changed.push([uuid, head & 2 ? { name, changed: list, removed: gone } : { changed: list, removed: gone }]);
    }

    movement(flags) {
        const f = this.nums;
        let j = this.j;
        const m = {
            position: { x: f[j], y: f[j + 1] },
            velocity: { x: f[j + 2], y: f[j + 3] },
            rotation: { angle: f[j + 4] },
            turning: f[j + 5],
            turnBack: (flags & 1) !== 0,
            accelerating: f[j + 6],
        };
        j += 7;
        const to = (flags >> 1) & 3;
        if (to === 1) m.turnTo = null;
        else if (to === 2) m.turnTo = { angle: f[j++] };
        else if (to === 3) { const p = this.ops[this.i++]; m.turnTo = this.uuid(p, this.ops[this.i++]); }
        if (flags & 8) m.targetSpeed = f[j++];
        if (flags & 16) m.teleportCount = f[j++];
        this.j = j;
        return m;
    }

    stat() {
        const f = this.nums, j = this.j;
        this.j = j + 4;
        return { current: f[j], recharge: f[j + 3], max: f[j + 1], min: f[j + 2] };
    }

    value() {
        const t = this.ops[this.i++];
        switch (t & 15) {
            case 0: {
                const o = {};
                for (;;) {
                    const k = this.ops[this.i++];
                    if ((k & 15) === 1) return o;
                    o[this.strings[k >>> 4]] = this.value();
                }
            }
            case 3: return this.nums[this.j++];
            case 4: return this.strings[t >>> 4];
            case 5: return this.uuid(t >>> 4, this.ops[this.i++]);
            case 6: return true;
            case 7: return false;
            case 8: return null;
            case 9: return undefined;
            case 10: {
                const a = [];
                for (let n = t >>> 4; n > 0; n--) a.push(this.value());
                return a;
            }
            default: throw new Error(`bridge: bad token ${t}`);
        }
    }

    event() {
        const ops = this.ops, f = this.nums;
        const w = ops[this.i++], tick = ops[this.i++], a = ops[this.i++];
        const kind = w & 0xff, name = EVENT_NAMES[kind];
        if (kind < 2) {
            const uuid = this.uuid(a, ops[this.i++]);
            const j = this.j;
            this.j += 4;
            return { name, data: { time: f[j], delta_s: f[j + 1], delta_ms: f[j + 2], frame: f[j + 3] }, tick, entityUuids: [uuid] };
        }
        const data = { position: { x: f[this.j], y: f[this.j + 1] }, projectileData: this.weapon(this.strings[a]) };
        this.j += 2;
        if (w >>> 8) { const p = ops[this.i++]; data.otherUuid = this.uuid(p, ops[this.i++]); }
        return { name, data, tick };
    }
}
