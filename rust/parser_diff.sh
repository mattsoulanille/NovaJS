#!/usr/bin/env bash
# Parser differential check: TS novaparse vs the Rust port (native and wasm)
# on one Nova_Data-shaped root (default: the checked-in synthetic set).
#   rust/parser_diff.sh [root] [--no-plugins] [--bench N] ...
# Needs: the TS packages built (npx turbo run build), cargo, the
# wasm32-unknown-unknown target. CARGO_TARGET_DIR defaults to
# /mnt/data/cargo-target/rust-core.
set -euo pipefail
RUST_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$RUST_DIR/../packages/nova/test_fixtures/synthetic"
if [[ $# -gt 0 && "$1" != --* ]]; then ROOT="$1"; shift; fi
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/rust-core}"
cd "$RUST_DIR"
cargo build --release -q -p cli
cargo build --release -q -p novaparse_wasm --target wasm32-unknown-unknown
node ts_harness/parser_diff.mjs "$ROOT" \
    --bin "$CARGO_TARGET_DIR/release/nova_sim" \
    --wasm "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/novaparse_wasm.wasm" "$@"
