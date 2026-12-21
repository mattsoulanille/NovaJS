/**
 * ============================================================================
 * Relay limits for peer `inputs` records (#473)
 * ============================================================================
 *
 * Matches the direct-connection path (direct_inputs.ts / direct_connections.ts)
 * with limits sized for the relay's fuller traffic:
 *
 *  - Size cap checked BEFORE decoding (`RELAY_INPUTS_MAX_BYTES`): unlike
 *    direct copies (4 KiB, which skip staging inputs), the relay carries
 *    `addEntity` records for a veteran pilot's ship (outfits, missions,
 *    explored systems, legal records, stored ships) and `acceptMission`
 *    special-ship batches, plus fleet re-insertions on reconnect. 256 KiB
 *    leaves generous headroom for honest players while cutting `inputs`
 *    frames 64x below the socket's 16 MiB `MAX_PAYLOAD_BYTES` (which stays
 *    at 16 MiB for `desyncDump`).
 *  - Cap on inputs per record (`RELAY_INPUTS_MAX_INPUTS`): 128 covers an
 *    entire carrier fleet's reconnect re-insertion batch in a single tick
 *    while stopping a peer from packing thousands of tiny inputs into one
 *    record to amplify simulation work across every peer and the archive.
 *  - Per-player message budget (`RELAY_INPUTS_BURST` / `RELAY_INPUTS_REFILL_PER_S`):
 *    240 at once and 120 a second after — identical to `direct_connections.ts`.
 *    An honest player sends a record only when inputs change (at most 60/s at
 *    1x, 120/s at 2x), and a 240-record burst absorbs a 2-second uplink stall
 *    even at 2x continuous steering.
 *
 * When a peer exceeds a limit, the record is dropped and charged against its
 * budget without disconnecting the peer. The budget belongs to the player's
 * socket across all rooms and is forgotten only when the socket disconnects,
 * so leaving and re-entering a room never refills it.
 */

/** Maximum byte length of a single peer `inputs` frame/record on the relay. */
export const RELAY_INPUTS_MAX_BYTES = 256 * 1024;

/** Maximum number of `SimulationInput` entries in one peer `InputRecord`. */
export const RELAY_INPUTS_MAX_INPUTS = 128;

/** Burst capacity of a player's relay `inputs` token bucket. */
export const RELAY_INPUTS_BURST = 240;

/** Steady-state refill rate (records per second) of a player's relay `inputs`
 * token bucket. */
export const RELAY_INPUTS_REFILL_PER_S = 120;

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
