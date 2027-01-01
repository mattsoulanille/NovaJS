/**
 * ============================================================================
 * The game-data routes, without a web framework
 * ============================================================================
 *
 * What the server's express routes (server/setup_routes.ts) answer, as pure
 * functions of a GameDataInterface, so the browser's bring-your-own-data
 * host (client/byo/, docs/byo_data.md) answers the SAME requests the same
 * way from the player's own files: the client code above the fetch layer
 * cannot tell which of the two served it.
 */
import { GameDataInterface } from "novadatainterface/game_data_interface";
import { NovaDataType } from "novadatainterface/nova_data_interface";
import { isNovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { getDefaultControlBitNamespaces } from "novadatainterface/control_bit_namespaces";
import {
    batchPath, controlBitNamespacesPath, dataFingerprintPath, dataPath,
    engineTablesPath, idsPath, systemResourcesPath,
} from "./game_data_paths.js";

/**
 * Request body for the batch endpoint: a map from data type to the
 * list of ids requested for that type.
 */
export type BatchRequest = { [dataType: string]: string[] };

/**
 * Response from the batch endpoint. For each requested (type, id), the
 * entry is either `{ data }` on success or `{ error }` if that single
 * id could not be resolved. A missing id must NOT fail the whole
 * batch, so errors are reported per-id rather than as a non-200 status.
 *
 * `notFound` (additive) marks the error as "no data source defines this
 * id" — the per-id equivalent of the GET route's 404 — so the client can
 * cache the miss instead of retrying it; every other error is a load
 * failure a retry may fix. Older servers omit the field.
 */
export type BatchResponseEntry<T = unknown> =
    { data: T } | { error: string, notFound?: true };
export type BatchResponse = {
    [dataType: string]: { [id: string]: BatchResponseEntry }
};

/**
 * True iff `id` is a safe resource id to feed to the filesystem-backed
 * data layer.
 *
 * Resource ids are opaque keys such as `nova:128`, `Starbridge Bay:500`,
 * `Star Wars Mod:1000`, `extra-outfits:200`, `planetNeutral`, or
 * `HypergatePassv1.0:128`. Their namespace prefix comes from a plug-in
 * filename, so a legitimate id may contain letters, digits, spaces, and
 * the punctuation `: . - _`. A legitimate id NEVER contains a path
 * separator or a `..` path component.
 *
 * The id flows (unescaped) into `path.join(rootPath, type, id + '.' +
 * ext)` in the filesystem data layer, so an id like `../../package`
 * escapes the objects directory and reads an arbitrary file. Rejecting
 * path separators, NUL, and `..` path components blocks every traversal
 * vector while admitting every legitimate id (none of which contain
 * those characters). This is a route-layer allowlist; the filesystem
 * layer additionally re-checks path containment as defense in depth.
 */
export function isValidResourceId(id: unknown): id is string {
    if (typeof id !== 'string' || id.length === 0) {
        return false;
    }
    // Reject path separators (either OS) and NUL outright.
    if (/[/\\\0]/.test(id)) {
        return false;
    }
    // Reject a bare `..` component. (Any embedded `..` can only reach a
    // parent directory via a separator, which is already rejected above.)
    if (id === '..') {
        return false;
    }
    return true;
}

/**
 * Resolves every (dataType, id) in `body` against `gameData`, returning
 * a per-id success/error map. Pure and transport-agnostic so it can be
 * unit tested without an HTTP server.
 *
 * Contract:
 *  - An unknown data type marks each of its ids with an error entry.
 *  - A per-id load rejection becomes that id's error entry; it never
 *    fails sibling ids or other types.
 *  - Binary (ArrayBuffer) results are rejected as errors: the batch
 *    endpoint carries only JSON metadata; binaries keep their
 *    per-resource routes.
 */
export async function resolveBatch(
    gameData: GameDataInterface,
    body: BatchRequest,
): Promise<BatchResponse> {
    const result: BatchResponse = {};
    await Promise.all(Object.entries(body).map(async ([name, ids]) => {
        const typeResult: { [id: string]: BatchResponseEntry } = {};
        result[name] = typeResult;

        // Object.hasOwn keeps inherited keys such as 'constructor' from
        // passing the check and yielding a non-Gettable value.
        const dataGettable = Object.hasOwn(gameData.data, name)
            ? gameData.data[name as NovaDataType] : undefined;
        if (!dataGettable) {
            for (const id of ids ?? []) {
                typeResult[id] = { error: 'Unknown data type ' + name };
            }
            return;
        }
        if (!Array.isArray(ids)) {
            return;
        }

        // Resolve every id concurrently; one rejection only affects its
        // own entry.
        await Promise.all(ids.map(async (id) => {
            // Reject traversal ids before they reach the filesystem. A
            // malformed id is per-id input, so it becomes that id's error
            // entry rather than failing the batch.
            if (!isValidResourceId(id)) {
                typeResult[String(id)] = { error: 'Invalid id ' + String(id) };
                return;
            }
            try {
                const data = await dataGettable.get(id);
                if (data instanceof ArrayBuffer) {
                    typeResult[id] = { error: 'Binary data is not available over the batch endpoint' };
                    return;
                }
                typeResult[id] = { data };
            } catch (e) {
                const error = e instanceof Error ? e.message : String(e);
                typeResult[id] = isNovaIDNotFoundError(e)
                    ? { error, notFound: true } : { error };
            }
        }));
    }));
    return result;
}



/**
 * The served game-data fingerprint (`/gameData/dataFingerprint.json`):
 * novaparse data_fingerprint.ts's fingerprint and per-plug-in summary,
 * which is also exactly what a joinRequest declares (rollback_protocol.ts
 * DataDeclaration).
 */
export type { DataDeclaration as DataFingerprintJson } from "../communication/rollback_protocol.js";
import type { DataDeclaration as DataFingerprintJson } from "../communication/rollback_protocol.js";

/** A system's resource list source (server/system_resources.ts SystemResourceCache). */
export interface SystemResourceSource {
    has(systemId: string): Promise<boolean>;
    get(systemId: string): Promise<unknown>;
}

/**
 * The Rust engine's tables (rust_engine/game_tables.ts GameTablesCache).
 * Handed in, not imported: the service worker imports this module, and the
 * maker brings the whole simulation with it.
 */
export interface EngineTablesSource {
    get(): Promise<{ readonly bytes: Uint8Array<ArrayBuffer> }>;
}

export interface GameDataRouteContext {
    readonly gameData: GameDataInterface;
    readonly systemResources: SystemResourceSource;
    readonly dataFingerprint?: Promise<DataFingerprintJson>;
    readonly engineTables?: EngineTablesSource;
}

/** A route's answer: status, media type and body. */
export interface GameDataRouteResponse {
    readonly status: number;
    readonly contentType: string;
    readonly body: string | ArrayBuffer;
}

const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT_TYPE = 'text/plain; charset=utf-8';

function json(value: unknown, status = 200): GameDataRouteResponse {
    // express's res.send(object) is JSON.stringify with no replacer.
    return { status, contentType: JSON_TYPE, body: JSON.stringify(value) };
}

function text(value: string, status: number): GameDataRouteResponse {
    return { status, contentType: TEXT_TYPE, body: value };
}

/** The media type a binary resource is served as, by its URL's extension. */
export function binaryContentType(extension: string): string {
    switch (extension) {
        case '.png': return 'image/png';
        case '.wav': return 'audio/wav';
        case '.glb': return 'model/gltf-binary';
        default: return 'application/octet-stream';
    }
}

/**
 * Whether `pathname` is one of the game-data routes (so the browser's
 * service worker knows which requests to hand its local data host).
 */
export function isGameDataRoute(pathname: string): boolean {
    return pathname.startsWith(dataPath + '/') || pathname === batchPath
        || pathname === idsPath + '.json'
        || pathname === controlBitNamespacesPath + '.json'
        || pathname === dataFingerprintPath + '.json'
        || pathname === engineTablesPath + '.json'
        || pathname.startsWith(systemResourcesPath + '/')
        || pathname === '/preloadData.json';
}

/**
 * Answers one game-data request the way server/setup_routes.ts does, or
 * resolves undefined when `pathname` is not a game-data route. `body` is
 * the request body for the batch POST.
 */
export async function handleGameDataRequest(ctx: GameDataRouteContext,
    method: string, pathname: string, body?: string):
    Promise<GameDataRouteResponse | undefined> {
    try {
        if (method === 'POST' && pathname === batchPath) {
            let request: unknown;
            try {
                request = JSON.parse(body ?? '');
            } catch {
                return json({ error: 'Batch request body must be a { dataType: id[] } object' }, 400);
            }
            if (!request || typeof request !== 'object' || Array.isArray(request)) {
                return json({ error: 'Batch request body must be a { dataType: id[] } object' }, 400);
            }
            for (const ids of Object.values(request)) {
                if (Array.isArray(ids) && ids.some(id => !isValidResourceId(id))) {
                    return json({ error: 'Batch request contains an invalid id' }, 400);
                }
            }
            return json(await resolveBatch(ctx.gameData, request as BatchRequest));
        }
        if (method !== 'GET' && method !== 'HEAD') {
            return undefined;
        }
        if (pathname === idsPath + '.json') {
            return json(await ctx.gameData.ids);
        }
        if (pathname === '/preloadData.json') {
            return json(ctx.gameData.preloadData ? await ctx.gameData.preloadData : {});
        }
        if (pathname === controlBitNamespacesPath + '.json') {
            return json(ctx.gameData.controlBitNamespaces
                ? await ctx.gameData.controlBitNamespaces
                : getDefaultControlBitNamespaces());
        }
        if (pathname === dataFingerprintPath + '.json') {
            return ctx.dataFingerprint
                ? json(await ctx.dataFingerprint)
                : text('No data fingerprint', 404);
        }
        if (pathname === engineTablesPath + '.json') {
            if (!ctx.engineTables) {
                return text('No engine tables', 404);
            }
            const { bytes } = await ctx.engineTables.get();
            return { status: 200, contentType: JSON_TYPE, body: bytes.buffer };
        }
        if (pathname.startsWith(systemResourcesPath + '/')) {
            const file = decodeURIComponent(pathname.slice(systemResourcesPath.length + 1));
            if (!file.endsWith('.json')) {
                return undefined;
            }
            const systemId = file.slice(0, -'.json'.length);
            if (!isValidResourceId(systemId)) {
                return text('Invalid id', 400);
            }
            if (!await ctx.systemResources.has(systemId)) {
                return text('No System with id ' + systemId, 404);
            }
            return json(await ctx.systemResources.get(systemId));
        }
        if (pathname.startsWith(dataPath + '/')) {
            const rest = pathname.slice(dataPath.length + 1).split('/');
            if (rest.length !== 2) {
                return undefined;
            }
            const name = decodeURIComponent(rest[0]);
            let item = decodeURIComponent(rest[1]);
            let extension = '';
            for (const candidate of ['.png', '.json', '.wav', '.glb']) {
                if (item.endsWith(candidate)) {
                    extension = candidate;
                    item = item.slice(0, -candidate.length);
                    break;
                }
            }
            if (!isValidResourceId(item)) {
                return text('Invalid id', 400);
            }
            const gettable = Object.hasOwn(ctx.gameData.data, name)
                ? ctx.gameData.data[name as NovaDataType] : undefined;
            if (!gettable) {
                return text('Unknown data type ' + name, 404);
            }
            try {
                const data: unknown = await gettable.get(item);
                if (data instanceof ArrayBuffer) {
                    return { status: 200, contentType: binaryContentType(extension), body: data };
                }
                if (ArrayBuffer.isView(data)) {
                    const view = data as ArrayBufferView;
                    return {
                        status: 200, contentType: binaryContentType(extension),
                        body: view.buffer.slice(view.byteOffset,
                            view.byteOffset + view.byteLength) as ArrayBuffer,
                    };
                }
                return json(data);
            } catch (e) {
                return isNovaIDNotFoundError(e)
                    ? text('No ' + name + ' with id ' + item, 404)
                    : text('Failed to get ' + name + '/' + item, 500);
            }
        }
        return undefined;
    } catch (e) {
        return text('Failed to serve ' + pathname + ': '
            + (e instanceof Error ? e.message : String(e)), 500);
    }
}
