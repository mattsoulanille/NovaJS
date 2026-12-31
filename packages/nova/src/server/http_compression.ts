import * as crypto from 'crypto';
import type * as express from 'express';
import * as fs from 'fs';
import { promisify } from 'util';
import * as zlib from 'zlib';

export type SupportedEncoding = 'br' | 'gzip';

/**
 * Payloads smaller than this rarely shrink enough to justify compression
 * framing overhead, so they are served uncompressed.
 */
export const MIN_COMPRESS_BYTES = 256;

/** Brotli quality for pre-compressed, cached static/immutable assets. */
const STATIC_BROTLI_QUALITY = 5;
/** Gzip level for pre-compressed, cached static/immutable assets. */
const STATIC_GZIP_LEVEL = 6;

/** Fast levels for per-request dynamic responses (batch POST, index.html). */
const DYNAMIC_BROTLI_QUALITY = 4;
const DYNAMIC_GZIP_LEVEL = 1;

/**
 * Cache-Control for the game-data and settings routes: revalidate on every
 * use (a matching ETag answers 304 with no body), as before compression.
 * These URLs are NOT immutable: the same `/gameData/data/Ship/nova:128.json`
 * or `/preloadData.json` changes whenever a deploy changes the parse (or
 * the server's plug-ins change), while the bundles are revalidated every
 * load. A `max-age` here ran new code on up to an hour-old data — wrong
 * fields for the code, and in multiplayer one peer on stale ship/outfit
 * data and another on fresh: a desync.
 */
export const DATA_CACHE_CONTROL = 'no-cache';
/**
 * Revalidate-every-load Cache-Control for index.html and JS bundles so
 * browsers pick up new builds immediately (304 keeps it fast when unchanged).
 */
export const REVALIDATE_CACHE_CONTROL = 'no-cache';

const COMPRESSIBLE_EXACT = new Set([
    'application/json',
    'application/javascript',
    'application/wasm',
    'text/javascript',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'image/svg+xml',
]);

/**
 * Returns true for MIME types that benefit from HTTP compression, skipping
 * already-compressed binary formats (PNG, JPEG, WebP, MP3, MP4, QuickTime).
 */
export function isCompressibleContentType(contentType: string): boolean {
    const mime = contentType.split(';', 1)[0]!.trim().toLowerCase();
    if (mime.startsWith('text/')) {
        return true;
    }
    if (COMPRESSIBLE_EXACT.has(mime)) {
        return true;
    }
    return mime.endsWith('+json') || mime.endsWith('+xml');
}

/**
 * Picks the best supported compression encoding from an `Accept-Encoding`
 * header, honouring q-values and preferring Brotli over gzip on ties.
 */
export function chooseEncoding(
    acceptEncoding: string | string[] | undefined,
): SupportedEncoding | undefined {
    if (!acceptEncoding) {
        return undefined;
    }
    const header = Array.isArray(acceptEncoding)
        ? acceptEncoding.join(',') : acceptEncoding;
    let brQ: number | undefined;
    let gzipQ: number | undefined;
    let starQ: number | undefined;

    for (const part of header.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) {
            continue;
        }
        const segments = trimmed.split(';');
        const name = segments[0]!.trim().toLowerCase();
        let q = 1;
        for (let i = 1; i < segments.length; i++) {
            const param = segments[i]!.trim().toLowerCase();
            if (param.startsWith('q=')) {
                const parsed = Number(param.slice(2));
                q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
            }
        }
        if (name === 'br') {
            brQ = brQ === undefined ? q : Math.max(brQ, q);
        } else if (name === 'gzip' || name === 'x-gzip') {
            gzipQ = gzipQ === undefined ? q : Math.max(gzipQ, q);
        } else if (name === '*') {
            starQ = starQ === undefined ? q : Math.max(starQ, q);
        }
    }

    const effectiveBr = brQ !== undefined ? brQ : (starQ ?? 0);
    const effectiveGzip = gzipQ !== undefined ? gzipQ : (starQ ?? 0);
    if (effectiveBr <= 0 && effectiveGzip <= 0) {
        return undefined;
    }
    return effectiveBr >= effectiveGzip ? 'br' : 'gzip';
}

function stripWeak(tag: string): string {
    const trimmed = tag.trim();
    return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
    if (!ifNoneMatch) {
        return false;
    }
    const target = stripWeak(etag);
    for (const candidate of ifNoneMatch.split(',')) {
        const trimmed = candidate.trim();
        if (trimmed === '*' || stripWeak(trimmed) === target) {
            return true;
        }
    }
    return false;
}

function compressSync(
    raw: Buffer,
    encoding: SupportedEncoding,
): Buffer {
    if (encoding === 'br') {
        return zlib.brotliCompressSync(raw, {
            params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]:
                    STATIC_BROTLI_QUALITY,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
            },
        });
    }
    return zlib.gzipSync(raw, {
        level: STATIC_GZIP_LEVEL,
    });
}

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

/** Run compression on zlib's thread pool, away from the room relay. */
function compressAsync(raw: Buffer, encoding: SupportedEncoding, staticAsset: boolean): Promise<Buffer> {
    if (encoding === 'br') {
        return brotliCompressAsync(raw, {
            params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]:
                    staticAsset ? STATIC_BROTLI_QUALITY : DYNAMIC_BROTLI_QUALITY,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
            },
        });
    }
    return gzipAsync(raw, { level: staticAsset ? STATIC_GZIP_LEVEL : DYNAMIC_GZIP_LEVEL });
}

/**
 * Immutable payload with lazily computed, cached Brotli and gzip buffers and
 * representation-specific ETags. Once compressed for an encoding, every
 * subsequent request costs zero JSON.stringify and zero compression CPU.
 */
export class CompressedPayload {
    readonly raw: Buffer;
    readonly contentType: string;
    readonly compressible: boolean;
    private readonly hash: string;
    private br?: Buffer | null;
    private gzip?: Buffer | null;

    /**
     * `hash`: one of `raw` that the caller has already, for the ETag.
     * Hashing some megabytes here holds the event loop for as many ms.
     */
    constructor(raw: Buffer, contentType: string, compressible?: boolean, hash?: string) {
        this.raw = raw;
        this.contentType = contentType;
        this.compressible = compressible ?? isCompressibleContentType(contentType);
        this.hash = (hash ?? crypto.createHash('sha256').update(raw).digest('hex')).slice(0, 16);
    }

    static fromJson(value: unknown): CompressedPayload {
        const raw = Buffer.from(JSON.stringify(value), 'utf8');
        return new CompressedPayload(raw, 'application/json; charset=utf-8', true);
    }

    /** Approximate memory footprint across raw and cached compressed forms. */
    get cachedBytes(): number {
        return this.raw.length
            + (this.br ? this.br.length : 0)
            + (this.gzip ? this.gzip.length : 0);
    }

    getEncoded(encoding: SupportedEncoding): Buffer | undefined {
        if (!this.compressible || this.raw.length < MIN_COMPRESS_BYTES) {
            return undefined;
        }
        if (encoding === 'br') {
            if (this.br === undefined) {
                const compressed = compressSync(this.raw, 'br');
                this.br = compressed.length < this.raw.length ? compressed : null;
            }
            return this.br ?? undefined;
        }
        if (this.gzip === undefined) {
            const compressed = compressSync(this.raw, 'gzip');
            this.gzip = compressed.length < this.raw.length ? compressed : null;
        }
        return this.gzip ?? undefined;
    }

    private readonly compressing = new Map<SupportedEncoding, Promise<void>>();

    /**
     * Fills the `encoding` cache OFF the event loop (zlib's thread pool).
     * The first request for a big payload otherwise compresses it inline:
     * measured, a cold 14 MB browser_bundle.js.map held the whole server
     * (the room relay included) for 0.8-1.0 s, the 3.5 MB preloadData
     * ~60 ms. Concurrent first requests share one compression.
     */
    async prepare(encoding: SupportedEncoding | undefined): Promise<void> {
        if (!encoding || !this.compressible
            || this.raw.length < MIN_COMPRESS_BYTES
            || (encoding === 'br' ? this.br : this.gzip) !== undefined) {
            return;
        }
        let pending = this.compressing.get(encoding);
        if (!pending) {
            pending = compressAsync(this.raw, encoding, true).then(compressed => {
                const kept = compressed.length < this.raw.length ? compressed : null;
                if (encoding === 'br') {
                    this.br = kept;
                } else {
                    this.gzip = kept;
                }
            }, () => {
                // Left uncached: send() compresses synchronously instead.
            }).finally(() => this.compressing.delete(encoding));
            this.compressing.set(encoding, pending);
        }
        await pending;
    }

    /** {@link send}, after compressing for the request off the event loop. */
    async sendAsync(req: express.Request, res: express.Response,
        cacheControl: string): Promise<void> {
        if (this.compressible) {
            await this.prepare(chooseEncoding(req.headers['accept-encoding']));
        }
        this.send(req, res, cacheControl);
    }

    send(req: express.Request, res: express.Response, cacheControl: string): void {
        res.setHeader('Content-Type', this.contentType);
        res.setHeader('Cache-Control', cacheControl);

        let encoding: SupportedEncoding | undefined;
        let body: Buffer = this.raw;
        if (this.compressible) {
            res.setHeader('Vary', 'Accept-Encoding');
            const preferred = chooseEncoding(req.headers['accept-encoding']);
            if (preferred) {
                const compressed = this.getEncoded(preferred);
                if (compressed) {
                    encoding = preferred;
                    body = compressed;
                }
            }
        }

        const etag = encoding ? `W/"${this.hash}-${encoding}"` : `W/"${this.hash}"`;
        res.setHeader('ETag', etag);
        if (etagMatches(req.headers['if-none-match'], etag)) {
            res.status(304).end();
            return;
        }

        if (encoding) {
            res.setHeader('Content-Encoding', encoding);
        }
        res.setHeader('Content-Length', body.length);
        if (req.method === 'HEAD') {
            res.status(200).end();
            return;
        }
        res.status(200).end(body);
    }
}

/**
 * Compresses a one-off dynamic response (e.g. `POST /gameData/data/batch` or
 * per-request `index.html`) at fast compression levels without caching.
 */
export async function sendDynamicCompressed(
    req: express.Request,
    res: express.Response,
    payload: Buffer | string,
    contentType: string,
    cacheControl?: string,
): Promise<void> {
    const raw = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
    res.setHeader('Content-Type', contentType);
    if (cacheControl !== undefined) {
        res.setHeader('Cache-Control', cacheControl);
    }

    let body = raw;
    if (isCompressibleContentType(contentType)) {
        res.setHeader('Vary', 'Accept-Encoding');
        if (raw.length >= MIN_COMPRESS_BYTES) {
            const encoding = chooseEncoding(req.headers['accept-encoding']);
            if (encoding) {
                const compressed = await compressAsync(raw, encoding, false);
                if (compressed.length < raw.length) {
                    res.setHeader('Content-Encoding', encoding);
                    body = compressed;
                }
            }
        }
    }

    res.setHeader('Content-Length', body.length);
    if (req.method === 'HEAD') {
        res.status(200).end();
        return;
    }
    res.status(200).end(body);
}

/**
 * Caches pre-compressed static files on disk (JS bundles, sourcemaps) by
 * `(filePath, mtimeMs, size)`. Rebuilds on disk invalidate automatically while
 * steady-state requests need only a stat and no compression CPU.
 */
export class CompressedFileCache {
    private readonly entries = new Map<string, {
        mtimeMs: number;
        size: number;
        payload: CompressedPayload;
    }>();

    async sendFile(
        req: express.Request,
        res: express.Response,
        filePath: string,
        contentType: string,
        cacheControl: string,
    ): Promise<void> {
        let stat: fs.Stats;
        try {
            stat = await fs.promises.stat(filePath);
            if (!stat.isFile()) {
                res.status(404).end();
                return;
            }
        } catch {
            if (!res.headersSent) {
                res.status(404).end();
            }
            return;
        }

        const cached = this.entries.get(filePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            await cached.payload.sendAsync(req, res, cacheControl);
            return;
        }

        let raw: Buffer;
        try {
            raw = await fs.promises.readFile(filePath);
        } catch {
            if (!res.headersSent) {
                res.status(404).end();
            }
            return;
        }

        const payload = new CompressedPayload(raw, contentType);
        this.entries.set(filePath, {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            payload,
        });
        await payload.sendAsync(req, res, cacheControl);
    }
}

/**
 * Byte-bounded LRU cache of `CompressedPayload` entries for compressible
 * immutable data routes (`/gameData/data/:name/:item`, system resource lists).
 */
export class BoundedPayloadCache {
    private readonly entries = new Map<string, { payload: CompressedPayload; bytes: number }>();
    private totalBytes = 0;

    constructor(private readonly maxBytes = 64 * 1024 * 1024) { }

    get(key: string): CompressedPayload | undefined {
        const entry = this.entries.get(key);
        if (!entry) {
            return undefined;
        }
        // Refresh LRU position and keep byte accounting synced after lazy br/gzip compression.
        this.entries.delete(key);
        const nowBytes = entry.payload.cachedBytes;
        this.totalBytes += nowBytes - entry.bytes;
        entry.bytes = nowBytes;
        this.entries.set(key, entry);
        this.evictIfNeeded();
        return entry.payload;
    }

    /** Reconcile lazily allocated buffers even on a one-off request.
     * A concurrent eviction or replacement must not be undone. */
    async send(key: string, payload: CompressedPayload, req: express.Request,
        res: express.Response, cacheControl: string): Promise<void> {
        try {
            await payload.sendAsync(req, res, cacheControl);
        } finally {
            const entry = this.entries.get(key);
            if (entry?.payload === payload && entry.bytes !== payload.cachedBytes) {
                this.set(key, payload);
            }
        }
    }

    set(key: string, payload: CompressedPayload): void {
        const bytes = payload.cachedBytes;
        const existing = this.entries.get(key);
        if (existing) {
            this.totalBytes -= existing.bytes;
            this.entries.delete(key);
        }
        if (bytes > this.maxBytes) {
            return;
        }
        this.entries.set(key, { payload, bytes });
        this.totalBytes += bytes;
        this.evictIfNeeded();
    }

    private evictIfNeeded(): void {
        while (this.totalBytes > this.maxBytes && this.entries.size > 0) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            const oldest = this.entries.get(oldestKey)!;
            this.entries.delete(oldestKey);
            this.totalBytes -= oldest.bytes;
        }
    }
}
