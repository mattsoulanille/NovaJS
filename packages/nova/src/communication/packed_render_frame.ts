import { Resource } from 'nova_ecs/resource';

/**
 * Packed binary render-lane format for high-frequency transient entities
 * (projectiles) crossing the Worker <-> Main Thread boundary via zero-copy
 * Transferable ArrayBuffers.
 *
 * Bypassing DeltaFrameEncoder, io-ts validation, Display ECS entities, and
 * PIXI.Container scene-graph objects for thousands of projectiles lets the
 * engine sustain 5,000+ simultaneous projectiles at 120 FPS with < 1 ms of
 * bridge + render CPU per frame.
 */

/**
 * Number of Float32 values per packed projectile:
 *   [0] x            world X at snapshot simTimeMs
 *   [1] y            world Y at snapshot simTimeMs
 *   [2] vx           velocity X (px/s)
 *   [3] vy           velocity Y (px/s)
 *   [4] angle        heading angle (radians)
 *   [5] ageMs        simTimeMs - createTime at snapshot (ms)
 *   [6] weaponIdx    integer index into `weaponIds`
 *   [7] idKey        stable integer key (low 24-bit deterministic hash/id) for trail continuity
 */
export const PACKED_PROJECTILE_STRIDE = 8;

/**
 * Zero-copy transferable packet describing all live projectiles at a
 * simulation snapshot tick.
 */
export interface PackedProjectilesPacket {
    /** Number of live projectiles packed in `data` (0 .. data.length / STRIDE). */
    count: number;
    /** Simulation time (ms) at which positions and ages were sampled. */
    simTimeMs: number;
    /** Flat Float32Array of length >= count * PACKED_PROJECTILE_STRIDE. */
    data: Float32Array;
    /**
     * Indexed weapon ID table: `weaponIds[weaponIdx]` is the weapon's
     * prefixed ID (e.g. `'nova:128'`).
     */
    weaponIds: string[];
    /** Number of live projectiles with proxRadius > 0 (for perf telemetry). */
    missileCount: number;
}

/**
 * Main-thread display resource holding the latest packed projectile packet.
 * Populated directly by `applySimulationFrame` and read by the instanced
 * WebGL projectile renderer, trail particle emitter, and perf counters.
 */
export class ProjectileRenderStore {
    count = 0;
    simTimeMs = 0;
    data: Float32Array = new Float32Array(0);
    weaponIds: string[] = [];
    missileCount = 0;
    /** Monotonic counter bumped each time a new packet is applied. */
    version = 0;
    /**
     * Set of weapon IDs already requested for display asset loading so we
     * don't re-trigger loads every frame.
     */
    readonly requestedWeapons = new Set<string>();
    /**
     * How far past `simTimeMs` (ms) the projectile renderer drew the shots
     * on its last frame. Written by PackedProjectileRenderer each frame so
     * anything that must line up with a drawn shot (a point-defense or
     * turret beam aimed at a missile) extrapolates it exactly as far.
     */
    drawnExtrapMs = 0;
    private indexedVersion = -1;
    private readonly indexByKey = new Map<number, number>();

    update(packet: PackedProjectilesPacket): void {
        this.count = packet.count;
        this.simTimeMs = packet.simTimeMs;
        this.data = packet.data;
        this.weaponIds = packet.weaponIds;
        this.missileCount = packet.missileCount;
        this.version++;
    }

    clear(): void {
        this.count = 0;
        this.missileCount = 0;
        this.version++;
    }

    /**
     * Where the packed projectile `uuid` is drawn this frame (its snapshot
     * position moved on by its velocity for {@link drawnExtrapMs}), or
     * undefined when it is not in the packet. Projectiles on this lane have
     * no display entity, so this is how the display finds one by id. The
     * id -> slot index is rebuilt at most once per packet.
     */
    drawnPosition(uuid: string): { x: number, y: number } | undefined {
        if (this.indexedVersion !== this.version) {
            this.indexedVersion = this.version;
            this.indexByKey.clear();
            const data = this.data;
            for (let i = 0; i < this.count; i++) {
                this.indexByKey.set(data[i * PACKED_PROJECTILE_STRIDE + 7]!, i);
            }
        }
        const index = this.indexByKey.get(projectileIdKey(uuid));
        if (index === undefined) {
            return undefined;
        }
        const o = index * PACKED_PROJECTILE_STRIDE;
        const seconds = this.drawnExtrapMs * 0.001;
        return {
            x: this.data[o]! + this.data[o + 2]! * seconds,
            y: this.data[o + 1]! + this.data[o + 3]! * seconds,
        };
    }
}

export const ProjectileRenderStoreResource = new Resource<ProjectileRenderStore>(
    'ProjectileRenderStoreResource');

/**
 * Deterministic 24-bit integer key from a projectile UUID (exact in Float32).
 * Handles NovaJS deterministic IDs (`...:projectile:12345`) fast without
 * allocating substrings, falling back to FNV-1a for arbitrary strings.
 */
export function projectileIdKey(uuid: string): number {
    const lastColon = uuid.lastIndexOf(':');
    if (lastColon >= 0 && lastColon + 1 < uuid.length) {
        let num = 0;
        let valid = true;
        for (let i = lastColon + 1; i < uuid.length; i++) {
            const c = uuid.charCodeAt(i) - 48;
            if (c < 0 || c > 9) {
                valid = false;
                break;
            }
            num = num * 10 + c;
        }
        if (valid) {
            return (num & 0x7fffff) + 1;
        }
    }
    let h = 2166136261;
    for (let i = 0; i < uuid.length; i++) {
        h ^= uuid.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) & 0x7fffff) + 1;
}
