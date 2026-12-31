import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { asEngineManifest, engineMisfit, engineNeeds } from './engine_manifest.js';
import { makeGameTables } from './game_tables.js';
import { RustEngine, startRustEngine } from './rust_core.js';

/**
 * The engine that `npm run build:rust` made, for tests and scripts in Node.
 * It throws if there is none, or one of other sources: a test that passes
 * because it had nothing to test would be the worst answer.
 */
let module: Promise<WebAssembly.Module> | undefined;

async function compile(): Promise<WebAssembly.Module> {
    // (From dist/src/rust_engine.)
    const dir = path.resolve(import.meta.dirname, '../../rust');
    const hint = 'npx turbo run build --filter=nova, then npm run build:rust in packages/nova';
    let text;
    try {
        text = await fs.readFile(path.join(dir, 'engine.json'), 'utf8');
    } catch {
        throw new Error(`no Rust engine in ${dir}: ${hint}`);
    }
    const manifest = asEngineManifest(JSON.parse(text));
    if (!manifest) {
        throw new Error(`${dir}/engine.json is no note of an engine`);
    }
    const misfit = engineMisfit(manifest, await engineNeeds());
    if (misfit) {
        throw new Error(`${misfit}: ${hint}`);
    }
    const wasm = await fs.readFile(path.join(dir, manifest.file));
    if (createHash('sha256').update(wasm).digest('hex') !== manifest.sha256) {
        throw new Error(`${manifest.file} is not what engine.json says`);
    }
    return await WebAssembly.compile(wasm);
}

const tables = new WeakMap<SimulationGameDataInterface, Promise<Uint8Array>>();

/** The tables of `gameData`, made once. */
export async function tablesOf(gameData: SimulationGameDataInterface): Promise<Uint8Array> {
    let made = tables.get(gameData);
    if (!made) {
        made = makeGameTables(gameData).then(({ bytes }) => bytes);
        tables.set(gameData, made);
    }
    return await made;
}

/** What a page gets of a server that has it: the module and the tables. */
export async function builtEngine(gameData: SimulationGameDataInterface) {
    module ??= compile();
    return { module: await module, tables: await tablesOf(gameData) };
}

/** An instance of its own, with the tables of `gameData`. */
export async function startBuiltEngine(gameData: SimulationGameDataInterface): Promise<RustEngine> {
    const { module, tables } = await builtEngine(gameData);
    return await startRustEngine(module, tables);
}
