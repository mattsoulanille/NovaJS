#!/bin/bash
# What a room's worker does for the display, natively, under AddressSanitizer (crates/bridge/src/told.rs):
#   bench/bridge/told_asan.sh <bundle.json> <inputs.json> [<bundle.json> <inputs.json> ...]     (or pairs on stdin, a line each)
# Needs a nightly toolchain (rustup toolchain install nightly). A clean run counts only if it sees a fault that is there: make one first, as plant 566 of ts_harness/plants.mjs does
# (`s.str` of a string that is gone after the call). Its own target directory: $ASAN_TARGET. JOBS (8): rooms side by side. Exit code 1: the sanitizer or the encoder says something.
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="${ASAN_TARGET:-/mnt/data/cargo-target/rust-core-asan}" T=x86_64-unknown-linux-gnu
RUSTFLAGS="-Zsanitizer=address -Cdebug-assertions=on" cargo +nightly build --release -q -p bridge --bin bridge_told --target $T
{ if [ $# -gt 0 ]; then printf '%s %s\n' "$@"; else cat; fi; } | xargs -P "${JOBS:-8}" -L 1 "$CARGO_TARGET_DIR/$T/release/bridge_told"
