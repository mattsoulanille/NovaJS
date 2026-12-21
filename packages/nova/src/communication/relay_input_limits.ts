/**
 * ============================================================================
 * Relay limits for peer `inputs` records (#473)
 * ============================================================================
 *
 * BACKSTOPS, not tuning (Matthew, 2026-12-20: malicious players are not a
 * worry yet). Every cap sits far above anything an honest client sends, so
 * the client never has to split or pace its records to fit them; they only
 * stop a runaway or broken peer from making the relay and every other peer
 * do unbounded work.
 *
 *  - Size cap checked BEFORE decoding (`RELAY_INPUTS_MAX_BYTES`, 4 MiB): a
 *    veteran pilot's `addEntity` with 100 stored ships is about 74 KB, and a
 *    whole fleet's reconnect re-insertion rides one record. Still 4x below
 *    the socket's 16 MiB `MAX_PAYLOAD_BYTES` (kept for `desyncDump`).
 *  - Inputs per record (`RELAY_INPUTS_MAX_INPUTS`, 2048): a reconnect
 *    re-inserts the player's ship, escorts and launched bay fighters as one
 *    record, which is never split.
 *  - Per-player record budget (`RELAY_INPUTS_BURST` / `RELAY_INPUTS_REFILL_PER_S`,
 *    2400 at once and 1200 a second after): records go out only when a
 *    player's inputs change, so an honest player stays far below this even
 *    at 2x after a stall.
 *
 * If these ever need to be real limits, the client must first guarantee it
 * never sends a record above them (see branch fix/473 on forgejo, 66cddd2e,
 * for a fuller version that splits records and notifies dropped peers).
 *
 * When a peer exceeds a limit, the record is dropped and charged against its
 * budget without disconnecting the peer. The budget belongs to the player's
 * socket across all rooms and is forgotten only when the socket disconnects,
 * so leaving and re-entering a room never refills it.
 */

/** Maximum byte length of a single peer `inputs` frame/record on the relay. */
export const RELAY_INPUTS_MAX_BYTES = 4 * 1024 * 1024;

/** Maximum number of `SimulationInput` entries in one peer `InputRecord`. */
export const RELAY_INPUTS_MAX_INPUTS = 2048;

/** Burst capacity of a player's relay `inputs` token bucket. */
export const RELAY_INPUTS_BURST = 2400;

/** Steady-state refill rate (records per second) of a player's relay `inputs`
 * token bucket. */
export const RELAY_INPUTS_REFILL_PER_S = 1200;

const MAX_MEASURE_DEPTH = 64;

/** Exact UTF-8 byte length of `text`, stopping early once `current + bytes > limit`. */
function addUtf8Bytes(text: string, current: number, limit: number): number {
    // Every UTF-16 code unit produces at least 1 UTF-8 byte.
    if (current + text.length > limit) {
        return limit + 1;
    }
    let total = current;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            total += 1;
        } else if (code < 0x800) {
            total += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                total += 4;
                i++;
            } else {
                total += 3;
            }
        } else {
            total += 3;
        }
        if (total > limit) {
            return total;
        }
    }
    return total;
}

/**
 * Bounded byte-size check for an unvalidated `inputs` envelope on paths that
 * did not cross the live Avro socket (MockCommunicator, loopback, or custom
 * test codecs). Walks iteratively with a depth cap and bails out as soon as
 * `maxBytes` is exceeded, without ever serializing a huge payload.
 */
export function exceedsInputByteLimit(value: unknown,
    maxBytes = RELAY_INPUTS_MAX_BYTES): boolean {
    const stack: { value: unknown, depth: number }[] = [{ value, depth: 0 }];
    let bytes = 0;
    while (stack.length > 0) {
        const current = stack.pop()!;
        if (current.depth > MAX_MEASURE_DEPTH) {
            return true;
        }
        const v = current.value;
        if (v === null || v === undefined || typeof v === 'boolean') {
            bytes += 1;
        } else if (typeof v === 'number') {
            bytes += 8;
        } else if (typeof v === 'string') {
            bytes = addUtf8Bytes(v, bytes, maxBytes);
        } else if (v instanceof Uint8Array) {
            bytes += v.byteLength;
        } else if (Array.isArray(v)) {
            bytes += 2;
            if (bytes > maxBytes) {
                return true;
            }
            const nextDepth = current.depth + 1;
            for (let i = v.length - 1; i >= 0; i--) {
                stack.push({ value: v[i], depth: nextDepth });
            }
        } else if (v instanceof Map) {
            bytes += 2;
            if (bytes > maxBytes) {
                return true;
            }
            const nextDepth = current.depth + 1;
            for (const [k, item] of v) {
                stack.push({ value: item, depth: nextDepth });
                stack.push({ value: k, depth: nextDepth });
            }
        } else if (v instanceof Set) {
            bytes += 2;
            if (bytes > maxBytes) {
                return true;
            }
            const nextDepth = current.depth + 1;
            for (const item of v) {
                stack.push({ value: item, depth: nextDepth });
            }
        } else if (typeof v === 'object') {
            bytes += 2;
            if (bytes > maxBytes) {
                return true;
            }
            const nextDepth = current.depth + 1;
            const record = v as Record<string, unknown>;
            for (const key of Object.keys(record)) {
                bytes = addUtf8Bytes(key, bytes + 1, maxBytes);
                if (bytes > maxBytes) {
                    return true;
                }
                stack.push({ value: record[key], depth: nextDepth });
            }
        } else {
            bytes += 8;
        }
        if (bytes > maxBytes) {
            return true;
        }
    }
    return false;
}

/**
 * Per-socket token bucket for peer `inputs` records (#473). Shared between
 * `SocketChannelServer` (which enforces the pre-decode byte size and rate
 * limits on live Avro frames) and every room's `RollbackRelay`, and forgotten
 * only when the player's socket closes — leaving a room and returning, or
 * switching rooms, refills nothing.
 */
export class RelayInputAllowance {
    private readonly buckets = new Map<string, { tokens: number, at: number }>();
    /** Decoded rollback envelopes already rate-charged and byte-size-checked
     * at `SocketChannelServer` before Avro decoding, so `RollbackRelay` does
     * not charge them a second time. */
    private readonly socketChecked = new WeakSet<object>();
    readonly burst: number;
    readonly refillPerSecond: number;

    constructor({
        burst = RELAY_INPUTS_BURST,
        refillPerSecond = RELAY_INPUTS_REFILL_PER_S,
    }: { burst?: number, refillPerSecond?: number } = {}) {
        this.burst = burst;
        this.refillPerSecond = refillPerSecond;
    }

    /** Charges one `inputs` record to `peer`; false when its budget is empty. */
    take(peer: string, now: number): boolean {
        const bucket = this.buckets.get(peer)
            ?? { tokens: this.burst, at: now };
        bucket.tokens = Math.min(this.burst, bucket.tokens
            + Math.max(0, now - bucket.at) / 1000 * this.refillPerSecond);
        bucket.at = now;
        this.buckets.set(peer, bucket);
        if (bucket.tokens + 1e-9 < 1) {
            return false;
        }
        bucket.tokens = Math.max(0, bucket.tokens - 1);
        return true;
    }

    /** Marks a decoded rollback envelope as already charged and byte-checked
     * before Avro decoding at the socket layer. */
    markSocketChecked(envelope: object) {
        this.socketChecked.add(envelope);
    }

    /** True once for an envelope marked by {@link markSocketChecked}. */
    consumeSocketChecked(envelope: unknown): boolean {
        if (typeof envelope === 'object' && envelope !== null
            && this.socketChecked.has(envelope)) {
            this.socketChecked.delete(envelope);
            return true;
        }
        return false;
    }

    /** The player's socket closed. */
    forget(peer: string) {
        this.buckets.delete(peer);
    }
}
