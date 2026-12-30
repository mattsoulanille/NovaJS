#!/usr/bin/env bash
# Wasm against TS (reduced world) in Node at K=60, scenes side by side:
#   bench/node_ratio.sh <scene>...     (default bench50_fire bench110 dense50 dense110 missiles110)
# Rounds outermost, the two engines alternating within a scene and swapping
# order each round. RATIO_ROUNDS=3, RATIO_CPUS=16-23. Builds the wasm
# (CARGO_TARGET_DIR) and the scenes; results in out/ratio, table on stdout
# (bench/ratio_report.mjs). A development check: the headline figures are
# run_all.sh's in Chrome.
set -euo pipefail
cd "$(dirname "$0")/.."
SCENES=("$@"); [[ $# -gt 0 ]] || SCENES=(bench50_fire bench110 dense50 dense110 missiles110)
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/rust-core}" NODE_ENV=production
OUT=out/ratio; CPUS=${RATIO_CPUS:-16-23}
PARAMS='{"ks":[60],"budgetMs":800,"minSamples":12,"warmupMs":200,"globalWarmupMs":1000}'
rm -rf "$OUT"; mkdir -p "$OUT/runs"
cargo build --release -q -j "${CARGO_JOBS:-8}" -p sim_wasm --features raw_step --target wasm32-unknown-unknown
WASM="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/sim_wasm.wasm"
node bench/gen_scenes.mjs "$OUT" > /dev/null
pids=()
for s in "${SCENES[@]}"; do
    ( node ts_harness/record_inputs.mjs "$OUT/$s.json" "$OUT/$s.inputs.json" > /dev/null
      node ts_harness/run_scene.mjs "$OUT/$s.json" "$OUT/$s.inputs.json" "$OUT/$s" > /dev/null
      rm -f "$OUT/$s/ts_trace.jsonl" ) &
    pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
node bench/make_seed.mjs "$OUT/${SCENES[0]}.json" "$OUT/seed.json" > /dev/null
node bench/build_ts_bundle.mjs "$OUT/ts.mjs" > /dev/null
for r in $(seq 1 "${RATIO_ROUNDS:-3}"); do
    for s in "${SCENES[@]}"; do
        E=(ts wasm); (( r % 2 )) || E=(wasm ts)
        for e in "${E[@]}"; do
            if [[ $e == ts ]]; then A=(--engine ts --mode reduced --ts-bundle "$OUT/ts.mjs" --seed "$OUT/seed.json")
            else A=(--engine wasm --wasm "$WASM" --bundle "$OUT/$s/bundle.json"); fi
            taskset -c "$CPUS" node --expose-gc bench/bench_node.mjs "${A[@]}" --params "$PARAMS" \
                --scene "$OUT/$s.json" --inputs "$OUT/$s.inputs.json" --out "$OUT/runs/$s.$e.r$r.json" > /dev/null
        done
    done
done
node bench/ratio_report.mjs "$OUT/runs"
