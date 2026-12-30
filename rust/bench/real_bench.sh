#!/usr/bin/env bash
# The real fight in Chrome: the headline measurement (run_all.sh's, wasm in
# Chrome's worker against the reduced TS world in Chrome's worker) on
# real_probe.mjs's fights with NOTHING taken out of them:
#   rdense<N>   the full-simulation benchmark's `--data real --ai` crowd
#   rwings<N>   the same with its `--wings --player`: ships in wings of three,
#               every other pair of wings interceptors, ship 0 a player's
# `wasm` has the tables of the whole game, as a client has them: the normal case.
# `wasm-own` has only the records the fight itself needs, as every figure from
# before 29 December 2026.
#   rust/bench/real_bench.sh                 50 and 110 ships, K=8 and K=60, 3 passes
#   BENCH_QUICK=1 rust/bench/real_bench.sh   short measurements, for development
# Needs the local game data: packages/nova/Nova_Data/{Nova Files,Plug-ins}.
# LOCAL ONLY: everything is written to the git-ignored rust/out/real_bench
# (results.md, results.json, scenes and data). Nothing derived from real data
# is ever committed, the timings included.
# Stops if the engine refuses anything of a fight; exit 1 if a trace differs
# from the TS engine's or a rollback check fails.
#
# Environment:
#   REAL_FIGHTS="rdense rwings"  which fights
#   REAL_SHIPS="50 110"    ships of each
#   REAL_KS=8,60           rollback depths
#   REAL_SLICE=missions    stage (default the last, the complete simulation; escorts = the 130-system union)
#   BENCH_REPEATS=3        passes over the pair, alternating which engine is first (1 with BENCH_QUICK)
#   BENCH_PARAMS='{...}'   protocol.mjs parameters, instead of the script's own
#   BENCH_ALLOW_DIRTY=1    run with uncommitted changes under rust/ (recorded)
#   CARGO_TARGET_DIR       default /mnt/data/cargo-target/real-bench; CARGO_JOBS=8
#   CHROME_PATH, BENCH_CHROME_JOB_TIMEOUT_S   as bench_chrome.mjs
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=out/real_bench
SHIPS="${REAL_SHIPS:-50 110}"
FIGHTS=()
for f in ${REAL_FIGHTS:-rdense rwings}; do for n in $SHIPS; do FIGHTS+=("$f$n"); done; done
KS="${REAL_KS:-8,60}"
export REAL_SLICE="${REAL_SLICE:-missions}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/real-bench}"
export NODE_ENV=production
if [[ "${BENCH_QUICK:-0}" == 1 ]]; then
    PARAMS="${BENCH_PARAMS:-{\"ks\":[$KS],\"budgetMs\":200,\"warmupMs\":50,\"globalWarmupMs\":300,\"minSamples\":5\}}"
    REPEATS="${BENCH_REPEATS:-1}"
else
    PARAMS="${BENCH_PARAMS:-{\"ks\":[$KS]\}}"
    REPEATS="${BENCH_REPEATS:-3}"
fi
if [[ -n "$(git status --porcelain -- .)" && "${BENCH_ALLOW_DIRTY:-0}" != 1 ]]; then
    echo "uncommitted changes under rust/; commit them or set BENCH_ALLOW_DIRTY=1" >&2
    exit 2
fi
git check-ignore -q "$OUT/x" || { echo "$OUT is not git-ignored" >&2; exit 2; }

rm -rf "$OUT"
mkdir -p "$OUT/results" "$OUT/traces" "$OUT/wasm"
cat /proc/loadavg > "$OUT/load_before.txt"
cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor > "$OUT/governor.txt" 2>/dev/null || echo unknown > "$OUT/governor.txt"
git diff HEAD -- . > "$OUT/dirty.diff"

cargo build --release -q -j "${CARGO_JOBS:-8}" -p cli
cargo build --release -q -j "${CARGO_JOBS:-8}" -p sim_wasm --features raw_step --target wasm32-unknown-unknown
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/wasm/wasm.wasm"
node bench/build_ts_bundle.mjs "$OUT/ts_bench_bundle.mjs"

# One process per fight: its seed then holds that fight's records only.
for name in "${FIGHTS[@]}"; do
    REAL_FIGHTS="${name%%[0-9]*}" node bench/real_probe.mjs "$CARGO_TARGET_DIR/release/nova_sim" "$OUT/fights" "${name##*[a-z]}" bench
done

node -e '
const [out, params, repeats, slice, ...fights] = process.argv.slice(1);
const jobs = [];
for (let r = 1; r <= Number(repeats); r++) {
    for (const name of fights) {
        const n = /\d+$/.exec(name)[0], dir = `${out}/fights/${name}`, tail = r > 1 ? `-r${r}` : "";
        const common = { sceneName: name, ships: Number(n), slice, repeat: r, params: JSON.parse(params),
            scene: `${dir}/scene.json`, inputs: `${dir}/inputs.json` };
        const ts = { ...common, id: `chrome-ts-reduced-${name}${tail}`, engine: "ts", label: "ts-reduced", mode: "reduced",
            seed: `${dir}/seed.json`, tsBundle: `${out}/ts_bench_bundle.mjs`, ...(r === 1 && { trace: `${out}/traces/ts-reduced-${name}.jsonl` }) };
        const wasm = { ...common, id: `chrome-wasm-${name}${tail}`, engine: "wasm", label: "wasm",
            wasm: `${out}/wasm/wasm.wasm`, bundle: `${dir}/bundle.full.json`, ...(r === 1 && { trace: `${out}/traces/wasm-${name}.jsonl` }) };
        const own = { ...wasm, id: `chrome-wasm-own-${name}${tail}`, label: "wasm-own", bundle: `${dir}/bundle.json`,
            ...(r === 1 && { trace: `${out}/traces/wasm-own-${name}.jsonl` }) };
        jobs.push(...(r % 2 ? [ts, wasm, own] : [own, wasm, ts]));
    }
}
require("fs").writeFileSync(`${out}/chrome_jobs.json`, JSON.stringify(jobs, null, 1));
' "$OUT" "$PARAMS" "$REPEATS" "$REAL_SLICE" "${FIGHTS[@]}"
node bench/bench_chrome.mjs "$OUT/chrome_jobs.json" "$OUT/results"
# The TS heap for the report's memory line comes from a Node run of the
# reduced TS world, with the 360-snapshot ring full (as run_all.sh's node host).
for name in "${FIGHTS[@]}"; do
    dir="$OUT/fights/$name"
    node --expose-gc bench/bench_node.mjs --engine ts --mode reduced --ts-bundle "$OUT/ts_bench_bundle.mjs" \
        --seed "$dir/seed.json" --scene "$dir/scene.json" --inputs "$dir/inputs.json" \
        --out "$OUT/results/node-ts-reduced-$name.json" --params "$PARAMS"
done

FAILED=0
: > "$OUT/parity.jsonl"
for name in "${FIGHTS[@]}"; do for v in ts-reduced wasm wasm-own; do
    status=ok
    T="$OUT/traces/$v-$name.jsonl"
    line=$(node ts_harness/compare_traces.mjs "$OUT/fights/$name/ts_trace.jsonl" "$T" 2>&1) || { status=FAIL; FAILED=1; }
    line=$(head -1 <<< "$line")
    echo "PARITY [chrome $v $name] $line"
    node -e 'const [variant, scene, status, line] = process.argv.slice(1); console.log(JSON.stringify({ variant, host: "chrome", scene, status, line }))' \
        "$v" "$name" "$status" "$line" >> "$OUT/parity.jsonl"
    rm -f "$T"
done; done
cat /proc/loadavg > "$OUT/load_after.txt"
node bench/report.mjs "$OUT" "$PARAMS" || FAILED=1
echo "LOCAL ONLY, never commit: rust/$OUT/results.md"
exit $FAILED
