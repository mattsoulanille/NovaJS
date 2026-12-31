/**
 * Of which Rust sources a build is: a hash over everything that goes into
 * the engine's wasm (rust/). `npm run build` compiles it into the server and
 * the client, `npm run build:rust` writes it beside the wasm, and a client
 * runs only a wasm that has its own (src/rust_engine/engine_manifest.ts):
 * the memory that client and engine both read is laid out by these sources.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUST_DIR = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)), '../../../rust');

/** The crates of the engine with the screen part: sim_wasm and what it is
 * linked with. (build_rust.mjs asks cargo whether these are all.) */
export const ENGINE_CRATES = ['bridge', 'detmath', 'sim', 'sim_wasm'];

function filesUnder(dir) {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath, entry.name));
}

/**
 * The hash; '' where there is no rust/ (a build of this package alone,
 * docker/). Throws, in one sentence, where there is only a part of it.
 */
export function engineSources(rustDir = RUST_DIR) {
    if (!fs.existsSync(path.join(rustDir, 'Cargo.toml'))) {
        return '';
    }
    let files;
    try {
        files = sourceFiles(rustDir);
    } catch (e) {
        throw new Error(`${rustDir} is not whole: ${e.path ?? e.message} is missing (without any rust/, everything but the Rust engine is built)`);
    }
    const named = files.map(file => [path.relative(rustDir, file).split(path.sep).join('/'), file]);
    named.sort(([a], [b]) => a < b ? -1 : 1);
    const hash = createHash('sha256');
    for (const [name, file] of named) {
        const contents = fs.readFileSync(file);
        hash.update(`${name}\0${contents.length}\0`).update(contents);
    }
    return hash.digest('hex').slice(0, 32);
}

/** Every file of the engine's; throws the error of the first that is not there. */
function sourceFiles(rustDir) {
    const files = [
        ...['Cargo.toml', 'Cargo.lock', '.cargo/config.toml'].map(name => path.join(rustDir, name)),
        ...ENGINE_CRATES.flatMap(crate => [
            path.join(rustDir, 'crates', crate, 'Cargo.toml'),
            ...filesUnder(path.join(rustDir, 'crates', crate, 'src')),
        ]),
    ];
    for (const file of files) {
        fs.accessSync(file);
    }
    return files;
}
