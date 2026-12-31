import {
    asEngineManifest, EngineManifest, engineManifestPath, engineMisfit, enginePrefix, engineNeeds,
} from './engine_manifest.js';

export type FetchedEngine =
    { module: WebAssembly.Module, manifest: EngineManifest } | { module?: undefined, reason: string };

/**
 * The server's Rust engine, compiled while it arrives, or why there is none
 * for this page. A server without one is no error; it throws only for a
 * request that fails, or a wasm that is none.
 */
export async function fetchEngine(baseUrl = '',
    fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<FetchedEngine> {
    const get = async (path: string) => {
        const response = await fetchImpl(baseUrl + path);
        if (!response.ok) {
            throw new Error(`${path}: HTTP ${response.status}`);
        }
        return response;
    };
    const answer = await (await get(engineManifestPath)).json() as
        { engine?: unknown, reason?: unknown };
    const manifest = asEngineManifest(answer.engine);
    if (!manifest) {
        return { reason: typeof answer.reason === 'string'
            ? answer.reason : 'the server has no Rust engine' };
    }
    const reason = engineMisfit(manifest, await engineNeeds());
    if (reason !== undefined) {
        return { reason };
    }
    return { module: await WebAssembly.compileStreaming(get(enginePrefix + manifest.file)), manifest };
}
