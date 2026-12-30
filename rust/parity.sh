#!/usr/bin/env bash
# Parity check for one scene: TS oracle vs Rust native vs Rust wasm, on the
# per-field trace (every tick) and on the whole-state digest
# (hashSimulationState, every 60 ticks and at the end), plus the rollback
# (snapshot/restore/rerun) checks natively and in wasm, once at half time, often,
# and through a ring as the game does it (trace, digest and whole state). "lists": whether each
# list in a pool has its one owner, through a straight run (crate::spill). "dropped inputs": those a scene says are refused,
# with their reasons, and no other (ts_harness/dropped.mjs). The bundle in two texts against the whole one: ts_harness/apart.mjs.
#   rust/parity.sh rust/scenes/flight.json [outDir]
#   DIGEST_EVERY=1 rust/parity.sh ...   digest at every tick instead of every 60
#   ALL_FLAGS=1 rust/parity.sh ...      the room starts with every flag of its stage on in Rust (sim::flags),
#       which may change nothing (any harness that makes a bundle takes it)
#   HULLS=rust rust/parity.sh ...       the Rust runs (native, wasm, rollback) load a
#       bundle WITHOUT hulls.spriteSheets and derive the hull templates from the
#       synthetic data files (crate scene_hulls; HULLS_ROOT overrides the root)
# Needs: the TS packages built (npx turbo run build), cargo, the
# wasm32-unknown-unknown target. CARGO_TARGET_DIR defaults to
# /mnt/data/cargo-target/rust-core.
set -euo pipefail
RUST_DIR="$(cd "$(dirname "$0")" && pwd)"
SCENE="$(realpath "$1")"
NAME="$(basename "$SCENE" .json)"
OUT="$(realpath -m "${2:-$RUST_DIR/out/$NAME}")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/rust-core}"
mkdir -p "$OUT"
cd "$RUST_DIR"
cargo build --release -q -p cli
# (The bridge: apart.mjs compares what the display is told too.)
WASM_FEATURES=(--features bridge)
[[ "${HULLS:-}" == rust ]] && WASM_FEATURES=(--features bridge,derive_hulls)
cargo build --release -q -p sim_wasm --target wasm32-unknown-unknown "${WASM_FEATURES[@]}"
WASM="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/sim_wasm.wasm"
NATIVE="$CARGO_TARGET_DIR/release/nova_sim"
node ts_harness/record_inputs.mjs "$SCENE" "$OUT/inputs.json"
DE=(--digest-every "${DIGEST_EVERY:-60}")
node ts_harness/run_scene.mjs "$SCENE" "$OUT/inputs.json" "$OUT" "${DE[@]}"
# The bundle the Rust runs load, and how they get its hulls.
RB="$OUT/bundle.json"
HA=()
if [[ "${HULLS:-}" == rust ]]; then
  RB="$OUT/bundle_nohulls.json"
  node -e 'const fs=require("fs"); const b=JSON.parse(fs.readFileSync(process.argv[1])); delete b.hulls.spriteSheets; fs.writeFileSync(process.argv[2], JSON.stringify(b, (_, v) => Object.is(v, -0) ? `@-0@` : v).replaceAll(`"@-0@"`, `-0.0`))' "$OUT/bundle.json" "$RB"
  HA=(--hulls-root "$(realpath "${HULLS_ROOT:-$RUST_DIR/../packages/nova/test_fixtures/synthetic}")")
  echo "== hulls derived by Rust from ${HA[1]} (bundle without hulls.spriteSheets)"
  "$NATIVE" hulls-check "$OUT/bundle.json" "${HA[1]}"
fi
"$NATIVE" run "$RB" "$OUT/inputs.json" "$OUT/rust_trace.jsonl" --dropped "$OUT/rust_dropped.jsonl" --digest "$OUT/rust_digest.jsonl" "${DE[@]}" "${HA[@]}"
node ts_harness/run_wasm.mjs "$WASM" "$RB" "$OUT/inputs.json" "$OUT/wasm_trace.jsonl" --dropped "$OUT/wasm_dropped.jsonl" --digest "$OUT/wasm_digest.jsonl" "${DE[@]}" "${HA[@]}"
ok=0
echo "== TS vs Rust native"; node ts_harness/compare_traces.mjs "$OUT/ts_trace.jsonl" "$OUT/rust_trace.jsonl" || ok=1
node ts_harness/refusal_coverage.mjs "$OUT/bundle.json" "$OUT/ts_trace.jsonl"  # prints only under refusal-reload limits
echo "== Rust native vs Rust wasm"; node ts_harness/compare_traces.mjs "$OUT/rust_trace.jsonl" "$OUT/wasm_trace.jsonl" || ok=1
echo "== digest TS vs Rust native"; node ts_harness/compare_digests.mjs "$OUT/ts_digest.jsonl" "$OUT/rust_digest.jsonl" \
  --allow "$NATIVE" --diagnose "$SCENE" "$OUT/inputs.json" "$OUT/bundle.json" "$NATIVE" || ok=1
echo "== digest Rust native vs Rust wasm"; node ts_harness/compare_digests.mjs "$OUT/rust_digest.jsonl" "$OUT/wasm_digest.jsonl" || ok=1
echo "== the ships TS completed vs Rust's derivation"; "$NATIVE" derive "$OUT/bundle.json" || ok=1
echo "== dropped inputs"; node ts_harness/dropped.mjs "$OUT/inputs.json" "$OUT/rust_dropped.jsonl" "$OUT/wasm_dropped.jsonl" || ok=1
[[ "${HULLS:-}" == rust ]] || { echo "== tables and room in two texts"; node ts_harness/apart.mjs "$NATIVE" "$WASM" "$RB" "$OUT/inputs.json" || ok=1; }
echo "== lists"; "$NATIVE" lists "$RB" "$OUT/inputs.json" "${HA[@]}" || ok=1
echo "== rollback"; "$NATIVE" rollback "$RB" "$OUT/inputs.json" "${HA[@]}" || ok=1
node ts_harness/run_wasm.mjs "$WASM" "$RB" "$OUT/inputs.json" - --rollback "${HA[@]}" || ok=1
for MODE in --rollback-many --rollback-ring; do
  node ts_harness/run_wasm.mjs "$WASM" "$RB" "$OUT/inputs.json" - "$MODE" "${HA[@]}" || ok=1
done
echo "== names used again"; "$NATIVE" reuse "$RB" "$OUT/inputs.json" "${HA[@]}" || ok=1
exit $ok
