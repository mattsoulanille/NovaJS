/**
 * An engine with a fault, for the checks that a fault is found
 * (rust_switch_browser.mjs and rust_driven_browser.mjs, FAULTY=<file>):
 *
 *   CARGO_TARGET_DIR=<not the build's> node scripts/rust_faulty_engine.mjs <file.wasm>
 *
 * From tick 1200 of a room on, a ship that turns left does so by one ten
 * millionth too much, which nobody sees and only a comparison finds. Made of a
 * copy of rust/ in a folder that is gone afterwards; dist/ is left alone.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUST_DIR } from './engine_sources.mjs';

const TURN = 'state.turning * physics.turn_rate * time.delta_s';
const FAULT = `${TURN} * if time.frame > 1200.0 && state.turning < 0.0 { 1.0000001 } else { 1.0 }`;
const TARGET = 'wasm32-unknown-unknown';

const [out] = process.argv.slice(2);
if (!out || !process.env.CARGO_TARGET_DIR) {
    console.error('usage: CARGO_TARGET_DIR=<not the build\'s> node scripts/rust_faulty_engine.mjs <file.wasm>');
    process.exit(1);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-faulty-engine-'));
try {
    for (const name of ['Cargo.toml', 'Cargo.lock', '.cargo', 'crates', 'bench/native']) {
        fs.cpSync(path.join(RUST_DIR, name), path.join(dir, name), { recursive: true });
    }
    const file = path.join(dir, 'crates/sim/src/systems/movement.rs');
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes(TURN)) {
        throw new Error(`${file} does not turn a ship by "${TURN}" any more`);
    }
    fs.writeFileSync(file, source.replaceAll(TURN, FAULT));
    execFileSync('cargo', ['build', '--release', '--locked', '-p', 'sim_wasm', '--target', TARGET, '--features', 'bridge'],
        { cwd: dir, stdio: 'inherit' });
    fs.copyFileSync(path.join(process.env.CARGO_TARGET_DIR, TARGET, 'release/sim_wasm.wasm'), out);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
