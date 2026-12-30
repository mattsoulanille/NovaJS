#!/usr/bin/env bash
# Per-system TS timing and counters of bench scenes in the reduced world:
#   run_scene.sh <sceneDir> <outDir> <scene>...     (scenes: <sceneDir>/<scene>.json)
# Writes <outDir>/<scene>.{timed,pairs}.json for report.mjs. The timed runs go one
# after the other (TS_CPUS, default 16-23); the counter runs follow together.
set -euo pipefail
cd "$(dirname "$0")/../.."
SD=$1 OUT=$2; shift 2
CPUS=${TS_CPUS:-16-23}; HOOK=(--import "$PWD/bench/ts_profile/hook.mjs")
mkdir -p "$OUT"
for s in "$@"; do
    node ts_harness/record_inputs.mjs "$SD/$s.json" "$OUT/$s.inputs.json" > /dev/null
    TS_PROFILE_OUT="$OUT/$s.timed.json" taskset -c "$CPUS" node "${HOOK[@]}" bench/ts_profile/profile_scene.mjs \
        "$SD/$s.json" "$OUT/$s.inputs.json" "${TS_MODE:-reduced}" "${TS_REPS:-16}"
done
pids=()
for s in "$@"; do
    TS_PROFILE_PAIRS=1 TS_PROFILE_OUT="$OUT/$s.pairs.json" taskset -c "$CPUS" node "${HOOK[@]}" bench/ts_profile/profile_scene.mjs \
        "$SD/$s.json" "$OUT/$s.inputs.json" "${TS_MODE:-reduced}" 8 > /dev/null &
    pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
