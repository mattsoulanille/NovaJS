import { ENGINE_SOURCES } from '../common/generated_build_version.js';
import { systemOrderHash } from '../communication/system_order.js';
import { buildSystemOrder } from './system_order.js';

/**
 * Which wasm of the Rust engine a server has, if it has one. `npm run
 * build:rust` (scripts/build_rust.mjs) writes it beside the wasm, in
 * dist/rust/; the server answers with it at `engineManifestPath`
 * (server/engine_routes.ts), and the client reads it before it asks for
 * the wasm (fetch_engine.ts).
 */
export interface EngineManifest {
    /** The wasm's name, with a hash of its bytes: `<enginePrefix><file>`. */
    file: string;
    bytes: number;
    sha256: string;
    /** What it was built from (ENGINE_SOURCES): the layout of the memory the client reads. */
    sources: string;
    /** systemOrderHash of the systems that it was seen to accept. */
    systems: string;
    rustc: string;
}
/** What the server answers. */
export type EngineAnswer = { engine: EngineManifest } | { engine: null, reason: string };

export const enginePrefix = '/rust/';
export const engineManifestPath = enginePrefix + 'engine.json';

/** What an engine must be of to run with this build. */
export interface EngineNeeds { sources: string; systems: string }

export async function engineNeeds(): Promise<EngineNeeds> {
    return { sources: ENGINE_SOURCES, systems: systemOrderHash(await buildSystemOrder()) };
}

/**
 * Why that engine is not one for a build that `needs` this, or undefined.
 * The server asks for its own build, and the client again for its own: a
 * page may be older than the server it asks, or younger.
 */
export function engineMisfit(engine: EngineManifest, needs: EngineNeeds): string | undefined {
    if (needs.sources === '') {
        return 'this build was made without the Rust sources';
    }
    if (engine.sources !== needs.sources) {
        return 'the Rust engine was built from other sources than this build knows';
    }
    if (engine.systems !== needs.systems) {
        return 'the Rust engine runs other systems than this build';
    }
    return undefined;
}

/** `value` if it is a manifest: a file that somebody's hand or an older build may have written. */
export function asEngineManifest(value: unknown): EngineManifest | undefined {
    const m = value as Partial<EngineManifest> | null | undefined;
    return typeof m === 'object' && m !== null
        && typeof m.file === 'string' && /^[\w.-]+\.wasm$/.test(m.file)
        && typeof m.bytes === 'number' && typeof m.sha256 === 'string'
        && typeof m.sources === 'string' && typeof m.systems === 'string'
        && typeof m.rustc === 'string' ? m as EngineManifest : undefined;
}
