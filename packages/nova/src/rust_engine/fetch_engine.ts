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
    // Compiled as it comes, from the answer itself: only so does a browser
    // keep what it compiled for the next time. A copy of it is held against
    // the manifest, for a wasm cut short or of an old cache may still compile.
    const response = await get(enginePrefix + manifest.file);
    const copy = response.clone();
    const compiling = WebAssembly.compileStreaming(response);
    compiling.catch(() => { /* Waited for below, if the bytes are the right ones. */ });
    if (!await isWhole(manifest, await copy.arrayBuffer())) {
        return { reason: 'the Rust engine did not arrive as the server has it' };
    }
    return { module: await compiling, manifest };
}

async function isWhole({ bytes, sha256 }: EngineManifest, wasm: ArrayBuffer): Promise<boolean> {
    if (wasm.byteLength !== bytes) {
        return false;
    }
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        // Only a page of https or of this machine can hash: the size is
        // all that another can compare.
        return true;
    }
    // (Not novaparse's sha256Hex: the parser has no place in the client.)
    return Array.from(new Uint8Array(await subtle.digest('SHA-256', wasm)),
        byte => byte.toString(16).padStart(2, '0')).join('') === sha256;
}
