#!/usr/bin/env bash
# Mismatch-detection test for the whole-state digest: the native engine runs
# the scene with a TEST-ONLY perturbation (nova_sim run --perturb-digest T:
# the first ship's JammingComponent[0] += 1 ulp after tick T, a value the
# per-field trace does not cover). Passes only if the trace still says
# PARITY OK and the digest comparison fails at the first checkpoint after T,
# naming that ship and (diagnosis) that component.
#   rust/digest_perturb.sh rust/scenes/combat.json [T] [outDir]
set -euo pipefail
RUST_DIR="$(cd "$(dirname "$0")" && pwd)"
SCENE="$(realpath "$1")"
T="${2:-500}"
NAME="$(basename "$SCENE" .json)"
OUT="$(realpath -m "${3:-$RUST_DIR/out/${NAME}_perturb}")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/rust-core}"
mkdir -p "$OUT"
cd "$RUST_DIR"
cargo build --release -q -p cli
NATIVE="$CARGO_TARGET_DIR/release/nova_sim"
node ts_harness/record_inputs.mjs "$SCENE" "$OUT/inputs.json" >/dev/null
node ts_harness/run_scene.mjs "$SCENE" "$OUT/inputs.json" "$OUT" >/dev/null
"$NATIVE" run "$OUT/bundle.json" "$OUT/inputs.json" "$OUT/rust_trace.jsonl" --digest "$OUT/rust_digest.jsonl" --perturb-digest "$T"
node ts_harness/compare_traces.mjs "$OUT/ts_trace.jsonl" "$OUT/rust_trace.jsonl" | head -1 | tee "$OUT/trace.txt"
set +e
NOVA_SIM_EXTRA="--perturb-digest $T" node ts_harness/compare_digests.mjs "$OUT/ts_digest.jsonl" "$OUT/rust_digest.jsonl" \
  --allow "$NATIVE" --diagnose "$SCENE" "$OUT/inputs.json" "$OUT/bundle.json" "$NATIVE" | tee "$OUT/digest.txt"
rc=${PIPESTATUS[0]}
set -e
EXPECT=$(( (T / 60 + 1) * 60 ))
if grep -q '^PARITY OK' "$OUT/trace.txt" && [ "$rc" = 1 ] \
   && grep -q "^DIGEST DIVERGED at checkpoint tick $EXPECT " "$OUT/digest.txt" \
   && grep -q 'JammingComponent' "$OUT/digest.txt"; then
  echo "PERTURBATION CAUGHT: trace blind to it, digest diverged at checkpoint $EXPECT and named the component"
else
  echo "PERTURBATION NOT CAUGHT as expected"; exit 1
fi
