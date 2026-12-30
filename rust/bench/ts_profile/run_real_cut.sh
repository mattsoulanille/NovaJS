#!/usr/bin/env bash
# real_probe.mjs's fight (real hulls, unported features cut) at N ships:
#   run_real_cut.sh <nova_sim> [ships=110]   -> out/tsprof/rdense<N>.{timed,pairs}.json
# and its bundle, scene and inputs in out/real/rdense<N> (all git-ignored).
set -euo pipefail
cd "$(dirname "$0")/../.."
SIM=$1 N=${2:-110}; mkdir -p out/tsprof
HOOK=(--import "$PWD/bench/ts_profile/hook.mjs")
TS_PROFILE_OUT=out/tsprof/rdense$N.timed.json taskset -c "${TS_CPUS:-16-23}" node "${HOOK[@]}" bench/real_probe.mjs "$SIM" out/real "$N" time 2>/dev/null
TS_PROFILE_PAIRS=1 TS_PROFILE_OUT=out/tsprof/rdense$N.pairs.json taskset -c "${TS_CPUS:-16-23}" node "${HOOK[@]}" bench/real_probe.mjs "$SIM" out/real_pairs "$N" time > /dev/null 2>&1
