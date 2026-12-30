#!/usr/bin/env bash
# Per-system TS timing of packages/nova/scripts/rollback_benchmark.mjs (the
# WHOLE simulation), through hook.mjs, which changes no TS file:
#   run_full.sh <synthetic|real> [ships=110] [outDir=rust/out/tsprof]
# Four runs of the unmodified benchmark script: plain (no hook), timed (hook),
# pairs (hook + collision and entity counters; its times are not used), and
# cpu (node --cpu-prof, functions). plain and timed run one after the other, alone;
# pairs and cpu together afterwards. Then: report.mjs <outDir>.
# --data real reads packages/nova/Nova_Data (a local link); outDir must stay
# git-ignored.
set -euo pipefail
ROOT=$(realpath "$(dirname "$0")/../../..")
DATA=$1; SHIPS=${2:-110}; OUT=$(realpath -m "${3:-$ROOT/rust/out/tsprof}")
CPUS=${TS_CPUS:-16-23}; ARGS=(scripts/rollback_benchmark.mjs --data "$DATA" --ships "$SHIPS" --json)
HOOK=(--import "$ROOT/rust/bench/ts_profile/hook.mjs")
mkdir -p "$OUT"; T="$OUT/$DATA$SHIPS"
cd "$ROOT/packages/nova"
last() { grep '^{' | tail -1; }
taskset -c "$CPUS" node --expose-gc "${ARGS[@]}" 2>/dev/null | last > "$T.plain.json"
TS_PROFILE_OUT="$T.timed.json" taskset -c "$CPUS" node --expose-gc "${HOOK[@]}" "${ARGS[@]}" 2>/dev/null | last > "$T.timed.bench.json"
[[ "${TS_TIMED_ONLY:-0}" == 1 ]] && exit 0
TS_PROFILE_PAIRS=1 TS_PROFILE_OUT="$T.pairs.json" taskset -c "$CPUS" node "${HOOK[@]}" "${ARGS[@]}" --samples 3 --depths 60 > /dev/null 2>&1 &
p1=$!
rm -rf "$T.cpu"
taskset -c "$CPUS" node --cpu-prof --cpu-prof-dir="$T.cpu" "${ARGS[@]}" --samples 4 --depths 60 > /dev/null 2>&1 &
p2=$!
wait $p1; wait $p2
