#!/usr/bin/env bash
# Thousands of different pilots pass through one room, about ten at once (scene caps_visitors with a larger count;
# DESIGN_CAPS.md 11.5): TS against the engine by the digest every 60 ticks, then the engine against itself, after every tick:
# with the log in pieces, freeing never, always, and while it rolls back; nothing may grow (crates/cli/src/pilots.rs).
#   rust/pilots.sh [different pilots (5000)] [outDir (out/pilots)]
# 5000 need some 10 GB while they are read, and minutes.
set -euo pipefail
cd "$(dirname "$0")"
N="${1:-5000}" OUT="$(realpath -m "${2:-out/pilots}")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/rust-core}" NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=10000}"
mkdir -p "$OUT"
cargo build --release -q -p cli & build=$!
node -e 'const fs = require("fs"), s = JSON.parse(fs.readFileSync("scenes/caps_visitors.json")); s.visitors.count = Math.ceil(process.argv[1] / 0.9) + 10; // (one in ten was here before)
  fs.writeFileSync(process.argv[2], JSON.stringify(s))' "$N" "$OUT/scene.json"
node ts_harness/record_inputs.mjs "$OUT/scene.json" "$OUT/inputs.json"
# (No trace: one of a run this long would be many gigabytes.)
node ts_harness/run_scene.mjs "$OUT/scene.json" "$OUT/inputs.json" "$OUT" --digest-every 60 --no-trace
wait $build
of=("$OUT/bundle.json" "$OUT/inputs.json") bin="$CARGO_TARGET_DIR/release" ok=0
"$bin/pilots" "${of[@]}" & pilots=$!
"$bin/nova_sim" run "${of[@]}" /dev/null --digest "$OUT/digest.jsonl" --digest-every 60 --dropped "$OUT/dropped.jsonl"
node ts_harness/compare_digests.mjs "$OUT/ts_digest.jsonl" "$OUT/digest.jsonl" --allow "$bin/nova_sim" || ok=1
node ts_harness/dropped.mjs "$OUT/inputs.json" "$OUT/dropped.jsonl" || ok=1
wait $pilots || ok=1
exit $ok
