#!/usr/bin/env bash
# The rust-core benchmark, end to end (method: rust/bench/README.md):
#   rust/bench/run_all.sh            full run (clean builds, ~1.5 s per measurement)
#   BENCH_QUICK=1 rust/bench/run_all.sh   short measurements, for development
# Builds every variant (clean, timed), regenerates the scenes and their
# inputs, runs the TS oracle per scene, checks every variant's trace against
# it, runs every engine on every scene, and writes
# rust/out/bench/results.json + results.md.
#
# Environment:
#   BENCH_QUICK=1          short measurements (numbers are noisy)
#   BENCH_INCREMENTAL=1    don't wipe the variant target dirs (build times then
#                          are NOT clean build times)
#   BENCH_SCENES="bench10 dense110"  only these generated scenes
#   BENCH_HOSTS="native node chrome" which hosts to run (default all three)
#   BENCH_SLICE=<stage>    slice stage (default: the last in slices.json)
#   BENCH_FIRE=auto|0|1    projectile-heavy scene (auto: if the stage has weapons)
#   BENCH_TICKS=600        ticks per scene
#   BENCH_TARGET_BASE      cargo target dirs (default /mnt/data/cargo-target/bench)
#   CARGO_JOBS=8           cargo -j (the box is shared)
#   BENCH_REPEATS=3        Chrome passes over the headline pair (ts-reduced, wasm),
#                          interleaved, alternating which engine goes first
#                          (default 3; 1 with BENCH_QUICK)
#   BENCH_ALLOW_DIRTY=1    run with uncommitted changes under rust/ (recorded)
#   CHROME_PATH            chrome-headless-shell binary or a directory holding it
#                          (default ~/.t3/tools/chrome-headless-shell, newest version)
#   WASM_OPT               wasm-opt binary (default: PATH, then
#                          ~/.local/lib/binaryen/node_modules/.bin/wasm-opt)
set -euo pipefail
RUST_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RUST_DIR"
OUT=out/bench
BASE="${BENCH_TARGET_BASE:-/mnt/data/cargo-target/bench}"
JOBS="${CARGO_JOBS:-8}"
HOSTS="${BENCH_HOSTS:-native node chrome}"
WASM_TARGET=wasm32-unknown-unknown
if [[ "${BENCH_QUICK:-0}" == 1 ]]; then
    PARAMS='{"budgetMs":200,"warmupMs":50,"globalWarmupMs":300,"minSamples":20}'
    REPEATS="${BENCH_REPEATS:-1}"
else
    PARAMS='{}'
    REPEATS="${BENCH_REPEATS:-3}"
fi
if [[ -n "$(git status --porcelain -- .)" && "${BENCH_ALLOW_DIRTY:-0}" != 1 ]]; then
    echo "uncommitted changes under rust/; commit them or set BENCH_ALLOW_DIRTY=1" >&2
    exit 2
fi
WASM_OPT="${WASM_OPT:-$(command -v wasm-opt || echo "$HOME/.local/lib/binaryen/node_modules/.bin/wasm-opt")}"
export NODE_ENV=production

rm -rf "$OUT/results" "$OUT/traces" "$OUT/wasm"
mkdir -p "$OUT/results" "$OUT/traces" "$OUT/wasm" "$OUT/scenes"
: > "$OUT/builds.jsonl"
: > "$OUT/parity.jsonl"
cat /proc/loadavg > "$OUT/load_before.txt"
cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor > "$OUT/governor.txt" 2>/dev/null || echo unknown > "$OUT/governor.txt"
git diff HEAD -- . > "$OUT/dirty.diff"

# ---------------------------------------------------------------- builds
build() {
    local name=$1 flags=$2; shift 2
    local dir="$BASE/$name"
    [[ "${BENCH_INCREMENTAL:-0}" == 1 ]] || rm -rf "$dir"
    local t0 t1
    t0=$(date +%s.%N)
    CARGO_TARGET_DIR="$dir" RUSTFLAGS="$flags" cargo build --release -q -j "$JOBS" "$@"
    t1=$(date +%s.%N)
    local clean=true; [[ "${BENCH_INCREMENTAL:-0}" == 1 ]] && clean=false
    printf '{"variant":"%s","rustflags":"%s","args":"%s","seconds":%s,"clean":%s,"jobs":%s}\n' \
        "$name" "$flags" "$*" "$(awk "BEGIN{printf \"%.3f\", $t1 - $t0}")" "$clean" "$JOBS" >> "$OUT/builds.jsonl"
    echo "built $name ($flags) in $(awk "BEGIN{printf \"%.1f\", $t1 - $t0}")s"
}
build native-default "" -p bench_native
build native-cpu "-C target-cpu=native" -p bench_native
build wasm "" -p sim_wasm --features raw_step --target $WASM_TARGET
build wasm-simd "-C target-feature=+simd128" -p sim_wasm --features raw_step --target $WASM_TARGET
cp "$BASE/wasm/$WASM_TARGET/release/sim_wasm.wasm" "$OUT/wasm/wasm.wasm"
cp "$BASE/wasm-simd/$WASM_TARGET/release/sim_wasm.wasm" "$OUT/wasm/wasm-simd.wasm"
WASM_VARIANTS="wasm wasm-simd"
if [[ -x "$WASM_OPT" ]]; then
    "$WASM_OPT" -O3 "$OUT/wasm/wasm.wasm" -o "$OUT/wasm/wasm-opt.wasm"
    "$WASM_OPT" --version > "$OUT/wasm/wasm-opt.version"
    WASM_VARIANTS="$WASM_VARIANTS wasm-opt"
else
    echo "wasm-opt not found ($WASM_OPT): skipping the wasm-opt variant"
fi
NATIVE_VARIANTS="native-default native-cpu"

# ---------------------------------------------------------------- scenes
GEN_ARGS=(--ticks "${BENCH_TICKS:-600}" --fire "${BENCH_FIRE:-auto}")
[[ -n "${BENCH_SLICE:-}" ]] && GEN_ARGS+=(--slice "$BENCH_SLICE")
rm -f "$OUT"/scenes/*.json
node bench/gen_scenes.mjs "$OUT/scenes" "${GEN_ARGS[@]}"
SCENES=()
for f in "$OUT"/scenes/bench*.json "$OUT"/scenes/dense*.json "$OUT"/scenes/missiles*.json; do
    [[ -e "$f" ]] || continue
    name=$(basename "$f" .json)
    [[ "$name" == *.inputs ]] && continue
    if [[ -n "${BENCH_SCENES:-}" && " $BENCH_SCENES " != *" $name "* ]]; then continue; fi
    SCENES+=("$name")
done
for name in "${SCENES[@]}"; do
    node ts_harness/record_inputs.mjs "$OUT/scenes/$name.json" "$OUT/scenes/$name.inputs.json" > /dev/null
    node ts_harness/run_scene.mjs "$OUT/scenes/$name.json" "$OUT/scenes/$name.inputs.json" "$OUT/$name"
done
node bench/make_seed.mjs "$OUT/scenes/${SCENES[0]}.json" "$OUT/seed.json"
node bench/build_ts_bundle.mjs "$OUT/ts_bench_bundle.mjs"

# parity <variant> <host> <scene> <trace>: the variant's straight-run trace
# against the TS oracle's; appends to parity.jsonl, deletes the trace.
FAILED=0
parity() {
    local variant=$1 host=$2 scene=$3 trace=$4 line status=ok
    if ! line=$(node ts_harness/compare_traces.mjs "$OUT/$scene/ts_trace.jsonl" "$trace" 2>&1); then
        status=FAIL; FAILED=1
    fi
    line=$(echo "$line" | head -1)
    echo "PARITY [$host $variant $scene] $line"
    node -e 'console.log(JSON.stringify({variant:process.argv[1],host:process.argv[2],scene:process.argv[3],status:process.argv[4],line:process.argv[5]}))' \
        "$variant" "$host" "$scene" "$status" "$line" >> "$OUT/parity.jsonl"
    rm -f "$trace"
}

# ---------------------------------------------------------------- runs
for name in "${SCENES[@]}"; do
    S="$OUT/scenes/$name.json"; I="$OUT/scenes/$name.inputs.json"; B="$OUT/$name/bundle.json"
    if [[ " $HOSTS " == *" native "* ]]; then
        for v in $NATIVE_VARIANTS; do
            T="$OUT/traces/$v-native-$name.jsonl"
            "$BASE/$v/release/bench_native" "$B" "$I" "$OUT/results/native-$v-$name.json" \
                --trace "$T" --params "$PARAMS" --label "$v" --scene "$S"
            parity "$v" native "$name" "$T"
        done
    fi
    if [[ " $HOSTS " == *" node "* ]]; then
        T="$OUT/traces/ts-node-$name.jsonl"
        node --expose-gc bench/bench_node.mjs --engine ts --mode reduced --ts-bundle "$OUT/ts_bench_bundle.mjs" --seed "$OUT/seed.json" \
            --scene "$S" --inputs "$I" --out "$OUT/results/node-ts-reduced-$name.json" --trace "$T" --params "$PARAMS"
        parity ts-reduced node "$name" "$T"
        node bench/bench_node.mjs --engine ts --mode full --ts-bundle "$OUT/ts_bench_bundle.mjs" --seed "$OUT/seed.json" \
            --scene "$S" --inputs "$I" --out "$OUT/results/node-ts-full-$name.json" --params "$PARAMS"
        for v in $WASM_VARIANTS; do
            T="$OUT/traces/$v-node-$name.jsonl"
            node bench/bench_node.mjs --engine wasm --wasm "$OUT/wasm/$v.wasm" --bundle "$B" --label "$v" \
                --scene "$S" --inputs "$I" --out "$OUT/results/node-$v-$name.json" --trace "$T" --params "$PARAMS"
            parity "$v" node "$name" "$T"
        done
    fi
done

if [[ " $HOSTS " == *" chrome "* ]]; then
    node -e '
const [out, params, wasmVariants, repeats, ...scenes] = process.argv.slice(1);
const jobs = [];
const common = name => {
    const scene = JSON.parse(require("fs").readFileSync(`${out}/scenes/${name}.json`, "utf8"));
    return { sceneName: name, ships: scene.ships.length + (scene.npcs?.length ?? 0), slice: scene.slice,
        scene: `${out}/scenes/${name}.json`, inputs: `${out}/scenes/${name}.inputs.json`, params: JSON.parse(params) };
};
for (const name of scenes) {
    const scene = JSON.parse(require("fs").readFileSync(`${out}/scenes/${name}.json`, "utf8"));
    const common = { sceneName: name, ships: scene.ships.length + (scene.npcs?.length ?? 0), slice: scene.slice,
        scene: `${out}/scenes/${name}.json`, inputs: `${out}/scenes/${name}.inputs.json`, params: JSON.parse(params) };
    const ts = { ...common, engine: "ts", seed: `${out}/seed.json`, tsBundle: `${out}/ts_bench_bundle.mjs` };
    jobs.push({ ...ts, id: `chrome-ts-reduced-${name}`, label: "ts-reduced", mode: "reduced", trace: `${out}/traces/ts-chrome-${name}.jsonl` });
    jobs.push({ ...ts, id: `chrome-ts-full-${name}`, label: "ts-full", mode: "full" });
    for (const v of wasmVariants.split(" ")) {
        jobs.push({ ...common, engine: "wasm", id: `chrome-${v}-${name}`, label: v, wasm: `${out}/wasm/${v}.wasm`,
            bundle: `${out}/${name}/bundle.json`, trace: `${out}/traces/${v}-chrome-${name}.jsonl` });
    }
}
// Extra passes over the headline pair only, scene by scene, alternating
// which engine runs first: the spread of their speedups is the noise.
for (let r = 2; r <= Number(repeats); r++) {
    for (const name of scenes) {
        const c = common(name);
        const ts = { ...c, engine: "ts", seed: `${out}/seed.json`, tsBundle: `${out}/ts_bench_bundle.mjs`,
            id: `chrome-ts-reduced-${name}-r${r}`, label: "ts-reduced", mode: "reduced", repeat: r };
        const w = { ...c, engine: "wasm", id: `chrome-wasm-${name}-r${r}`, label: "wasm", wasm: `${out}/wasm/wasm.wasm`,
            bundle: `${out}/${name}/bundle.json`, repeat: r };
        jobs.push(...(r % 2 ? [ts, w] : [w, ts]));
    }
}
require("fs").writeFileSync(`${out}/chrome_jobs.json`, JSON.stringify(jobs, null, 1));
' "$OUT" "$PARAMS" "$WASM_VARIANTS" "$REPEATS" "${SCENES[@]}"
    node bench/bench_chrome.mjs "$OUT/chrome_jobs.json" "$OUT/results"
    for name in "${SCENES[@]}"; do
        parity ts-reduced chrome "$name" "$OUT/traces/ts-chrome-$name.jsonl"
        for v in $WASM_VARIANTS; do parity "$v" chrome "$name" "$OUT/traces/$v-chrome-$name.jsonl"; done
    done
fi

cat /proc/loadavg > "$OUT/load_after.txt"
node bench/report.mjs "$OUT" "$PARAMS" || FAILED=1
echo
cat "$OUT/results.md"
exit $FAILED
