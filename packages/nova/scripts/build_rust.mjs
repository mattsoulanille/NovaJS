/**
 * `npm run build:rust`: the Rust engine (rust/) as the client runs it, into
 * dist/rust/. After `npm run build`, whose modules say what it must be of.
 *
 *   rust_engine_<hash of its bytes>.wasm   the engine with the screen part
 *   engine.json                            src/rust_engine/engine_manifest.ts
 *
 * Needs cargo with the wasm32-unknown-unknown target; nothing else in the
 * package does, and without this a server says that it has no Rust engine.
 * Both files are git-ignored with the rest of dist/.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_CRATES, engineSources, RUST_DIR } from './engine_sources.mjs';

const TARGET = 'wasm32-unknown-unknown';
const FEATURES = ['bridge'];
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const OUT = path.join(DIST, 'rust');

function stop(why) {
    console.error(`build:rust: ${why}`);
    process.exit(1);
}

let ENGINE_SOURCES, engineNeeds, makeGameTables;
try {
    ({ ENGINE_SOURCES } = await import(path.join(DIST, 'src/common/generated_build_version.js')));
    ({ engineNeeds } = await import(path.join(DIST, 'src/rust_engine/engine_manifest.js')));
    ({ makeGameTables } = await import(path.join(DIST, 'src/rust_engine/game_tables.js')));
} catch (e) {
    stop(`the package is not built (${e.message}): npm run build first`);
}
let sources;
try {
    sources = engineSources();
} catch (e) {
    stop(e.message);
}
if (sources === '') {
    stop(`there are no Rust sources to build the engine from (${RUST_DIR})`);
}
if (ENGINE_SOURCES !== sources) {
    stop('dist/ was built beside other Rust sources than there are now: npm run build first');
}

const cargo = (args, options = {}) => execFileSync('cargo', args,
    { cwd: RUST_DIR, encoding: 'utf8', maxBuffer: 1 << 28, ...options });
let metadata;
try {
    metadata = JSON.parse(cargo(['metadata', '--format-version', '1', '--locked',
        '--filter-platform', TARGET, '--features', FEATURES.map(f => `sim_wasm/${f}`).join(',')],
    { stdio: ['ignore', 'pipe', 'inherit'] }));
} catch (e) {
    stop(`cargo does not run (${e.message}). It is in https://rustup.rs`);
}

// The hash of the sources must be of all of them: every crate of ours that
// the engine is linked with, by cargo's own account.
const byId = new Map(metadata.packages.map(p => [p.id, p]));
const nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]));
const linked = new Set(), queue = [metadata.packages.find(p => p.name === 'sim_wasm').id];
while (queue.length > 0) {
    const id = queue.pop();
    if (linked.has(id)) {
        continue;
    }
    linked.add(id);
    queue.push(...nodes.get(id).deps.filter(d => d.dep_kinds.some(k => k.kind !== 'dev')).map(d => d.pkg));
}
const own = [...linked].map(id => byId.get(id)).filter(p => p.source === null).map(p => p.name).sort();
if (own.join() !== [...ENGINE_CRATES].sort().join()) {
    stop(`the engine is of the crates ${own.join(', ')}, and scripts/engine_sources.mjs hashes ${ENGINE_CRATES.join(', ')}`);
}

// Panic messages name the source files by their paths: those of this
// machine's home are nobody's business, and would make each machine's bytes
// others. (RUSTFLAGS replace the flags of rust/.cargo/config.toml, so those
// are said again.)
// With the component rust-src (editors install it) rustc names its own
// library's files where they lie here, instead of as /rustc/<commit>/library.
const rustc = args => execFileSync('rustc', args, { cwd: RUST_DIR, encoding: 'utf8' }).trim();
const home = process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo');
const library = path.join(rustc(['--print', 'sysroot']), 'lib/rustlib/src/rust');
const commit = /^commit-hash: (\w+)$/m.exec(rustc(['-vV']))?.[1];
const flags = [
    ...fs.readFileSync(path.join(RUST_DIR, '.cargo/config.toml'), 'utf8')
        .match(new RegExp(`\\[target\\.${TARGET}\\]\\s*rustflags = (\\[.*\\])`))
        ?.slice(1).flatMap(list => JSON.parse(list)) ?? stop(`no rustflags for ${TARGET} in rust/.cargo/config.toml`),
    `--remap-path-prefix=${home}=cargo`, `--remap-path-prefix=${RUST_DIR}=rust`,
    `--remap-path-prefix=${library}=/rustc/${commit}`,
];
try {
    cargo(['build', '--release', '--locked', '-p', 'sim_wasm', '--target', TARGET,
        '--features', FEATURES.join(',')], {
        stdio: 'inherit',
        env: { ...process.env, RUSTFLAGS: undefined, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') },
    });
} catch {
    stop(`cargo failed. (Without the target: rustup target add ${TARGET})`);
}
const wasm = fs.readFileSync(path.join(metadata.target_directory, TARGET, 'release/sim_wasm.wasm'));
if (wasm.includes(os.homedir())) {
    const at = wasm.indexOf(os.homedir());
    stop(`the wasm names a folder of this computer: ${wasm.toString('latin1', at, at + 160).split(/[^ -~]/)[0]}`);
}

// That it takes this build's system order is tried, not believed: with the
// tables of a game that has nothing.
const { instance } = await WebAssembly.instantiate(wasm, {});
const { alloc, dealloc, last_len, last_str, load_tables, memory } = instance.exports;
const nothing = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : [] });
const { bytes } = await makeGameTables({ ids: Promise.resolve(nothing), data: {} });
const at = alloc(bytes.length);
new Uint8Array(memory.buffer).set(bytes, at);
const refused = load_tables(at, bytes.length) !== 0;
if (refused) {
    const why = last_str();
    stop('the engine does not take the tables of this build: '
        + new TextDecoder().decode(new Uint8Array(memory.buffer, why, last_len())));
}
dealloc(at, bytes.length);

const sha256 = createHash('sha256').update(wasm).digest('hex');
const file = `rust_engine_${sha256.slice(0, 16)}.wasm`;
const manifest = {
    file, bytes: wasm.length, sha256, ...await engineNeeds(),
    rustc: rustc(['--version']),
};
fs.mkdirSync(OUT, { recursive: true });
// The wasm first, then the note that names it, whole or not at all: a
// server may be running.
fs.writeFileSync(path.join(OUT, file), wasm);
fs.writeFileSync(path.join(OUT, 'engine.json.new'), JSON.stringify(manifest, null, 4) + '\n');
fs.renameSync(path.join(OUT, 'engine.json.new'), path.join(OUT, 'engine.json'));
for (const old of fs.readdirSync(OUT)) {
    if (/^rust_engine_\w+\.wasm$/.test(old) && old !== file) {
        fs.unlinkSync(path.join(OUT, old));
    }
}
console.log(`build:rust: dist/rust/${file}, ${wasm.length} bytes, sources ${sources}`);
