import type { Express } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import {
    asEngineManifest, EngineAnswer, engineManifestPath, engineMisfit, enginePrefix, engineNeeds, EngineNeeds,
} from '../rust_engine/engine_manifest.js';
import { CompressedFileCache, DATA_CACHE_CONTROL, sendDynamicCompressed } from './http_compression.js';

/** The wasm's URL has a hash of its bytes: what is there never changes. */
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * What `npm run build:rust` left in `engineDir` (dist/rust), for this build:
 * nothing if it ran for other sources or another system order, as when only
 * one of the two builds was made anew.
 */
export async function readEngine(engineDir: string, needs: EngineNeeds): Promise<EngineAnswer> {
    let text: string;
    try {
        text = await fs.promises.readFile(path.join(engineDir, 'engine.json'), 'utf8');
    } catch {
        return { engine: null, reason: 'this server was built without the Rust engine' };
    }
    let engine;
    try {
        engine = asEngineManifest(JSON.parse(text));
    } catch {
        // As one that is JSON and no manifest.
    }
    if (!engine) {
        return { engine: null, reason: 'the note beside the Rust engine is damaged' };
    }
    const reason = engineMisfit(engine, needs);
    return reason === undefined ? { engine } : { engine: null, reason };
}

/** For the server's log: whether it has the engine. Never rejects. */
export async function engineLogLine(engineDir: string,
    needs: () => Promise<EngineNeeds> = engineNeeds): Promise<string> {
    try {
        const answer = await readEngine(engineDir, await needs());
        return answer.engine
            ? `Rust engine: ${answer.engine.file}, for pages with ?engine=rust or ?engine=both`
            : `No Rust engine: ${answer.reason}`;
    } catch (e) {
        return `No Rust engine: ${e}`;
    }
}

/**
 * The Rust engine's wasm and the manifest that names it. Before setupRoutes,
 * whose catch-all answers everything else with the page; also on a server
 * without game data, for those who bring their own.
 */
export function registerEngineRoutes(app: Express, engineDir: string,
    needs: () => Promise<EngineNeeds> = engineNeeds): void {
    const files = new CompressedFileCache();
    app.get(engineManifestPath, async (req, res) => {
        // Express 4 does not catch async rejections, and one that escapes
        // ends the process.
        try {
            await sendDynamicCompressed(req, res,
                JSON.stringify(await readEngine(engineDir, await needs())),
                'application/json; charset=utf-8', DATA_CACHE_CONTROL);
        } catch (e) {
            console.warn('No answer about the Rust engine:', e);
            if (!res.headersSent) {
                res.status(500).end();
            }
        }
    });
    app.get(enginePrefix + ':file', async (req, res) => {
        try {
            const { engine } = await readEngine(engineDir, await needs());
            if (engine?.file !== req.params.file) {
                res.status(404).end();
                return;
            }
            await files.sendFile(req, res, path.join(engineDir, engine.file),
                'application/wasm', IMMUTABLE_CACHE_CONTROL);
        } catch (e) {
            console.warn('The Rust engine was not sent:', e);
            if (!res.headersSent) {
                res.status(500).end();
            }
        }
    });
}
