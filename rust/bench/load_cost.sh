#!/usr/bin/env bash
# What loading a bundle costs, in absolute milliseconds, before and after a change:
# native and wasm (node), on bundles of the real game data, builds interleaved.
#   rust/bench/load_cost.sh [<old commit> [<new commit>]]      (05b34408, HEAD)
# The bundles: a room of 40 hulls with every record there is (a client's bundle),
# on stock and on installed data; and real_probe.mjs's fights of 50 and 110 ships,
# which hold only the records they use.
#
# LOCAL ONLY: builds, bundles and results stay in the git-ignored rust/out/load_cost.
# Nothing derived from real data is ever committed, the timings included.
#
# Environment:
#   LOAD_ROUNDS=9   processes per build and bundle; the figure is their median
#   LOAD_LOADS=25   loads per process after its first; their median is "later"
#   LOAD_CPU=8,9    the cores it runs on. Two, not one: V8 compiles the wasm's hot
#                   functions beside the loads, and on one core the clock of a load runs
#                   on meanwhile. The median of 6 loads on one core was of such loads,
#                   and once showed a stock room as slower that was not.
#   LOAD_KEEP=1     use the builds and bundles of the last run
#   CARGO_TARGET_DIR  default /mnt/data/cargo-target/load-cost; CARGO_JOBS=8
set -euo pipefail
cd "$(dirname "$0")/.."
OLD="${1:-05b34408}" NEW="${2:-HEAD}"
OUT="$PWD/out/load_cost"
TARGET="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/load-cost}"
git check-ignore -q "$OUT/x" || { echo "$OUT is not git-ignored" >&2; exit 2; }

if [[ "${LOAD_KEEP:-0}" != 1 ]]; then
    rm -rf "$OUT"
    mkdir -p "$OUT"
    build() { # <old|new> <commit>
        mkdir -p "$OUT/$1/tree/crates/sim/examples"
        git -C .. archive "$2" rust | tar x -C "$OUT/$1/tree" --strip-components=1
        cp bench/load_cost.rs "$OUT/$1/tree/crates/sim/examples/"
        cd "$OUT/$1/tree"
        export CARGO_TARGET_DIR="$TARGET/$1"
        local jobs=$(((${CARGO_JOBS:-8} + 1) / 2))
        cargo build --release -q -j $jobs -p sim --example load_cost
        cargo build --release -q -j $jobs -p cli
        cargo build --release -q -j $jobs -p sim_wasm --target wasm32-unknown-unknown
        cp "$TARGET/$1/release/examples/load_cost" "$TARGET/$1/wasm32-unknown-unknown/release/sim_wasm.wasm" "$TARGET/$1/release/nova_sim" "$OUT/$1/"
    }
    (build old "$OLD") &
    (build new "$NEW") &
    wait -n; wait -n
    node ts_harness/limits_survey.mjs --no-plugins --rooms "$OUT/new/nova_sim" > /dev/null &
    node ts_harness/limits_survey.mjs --rooms "$OUT/new/nova_sim" > /dev/null &
    REAL_FIGHTS=rdense node bench/real_probe.mjs "$OUT/new/nova_sim" out/load_cost/fights 50,110 bench > /dev/null
    wait -n; wait -n
    cp out/limits/stock/room.json "$OUT/room_stock.json"
    cp out/limits/installed/room.json "$OUT/room_installed.json"
    for n in 50 110; do cp "$OUT/fights/rdense$n/bundle.json" "$OUT/fight_$n.json"; done
fi

BUNDLES=("$OUT"/room_stock.json "$OUT"/room_installed.json "$OUT"/fight_50.json "$OUT"/fight_110.json)
: > "$OUT/runs.tsv"
cut -d' ' -f1-3 /proc/loadavg > "$OUT/load_before.txt"
for ((r = 0; r < ${LOAD_ROUNDS:-9}; r++)); do
    order="old new"; ((r % 2)) && order="new old"
    for b in $order; do
        taskset -c "${LOAD_CPU:-8,9}" "$OUT/$b/load_cost" "${LOAD_LOADS:-25}" "${BUNDLES[@]}" | sed "s/^/native\t$b\t/" >> "$OUT/runs.tsv"
        taskset -c "${LOAD_CPU:-8,9}" node bench/load_cost.mjs "$OUT/$b/sim_wasm.wasm" "${LOAD_LOADS:-25}" "${BUNDLES[@]}" | sed "s/^/wasm\t$b\t/" >> "$OUT/runs.tsv"
    done
done
node -e '
const fs = require("fs"), path = require("path"), out = process.argv[1];
const runs = {};
for (const l of fs.readFileSync(`${out}/runs.tsv`, "utf8").trim().split("\n")) {
    const [host, build, file, first, later] = l.split("\t");
    const r = (runs[`${host}\t${path.basename(file, ".json")}`] ??= { file, old: [[], []], new: [[], []] })[build];
    r[0].push(+first); r[1].push(+later);
}
const median = a => a.sort((x, y) => x - y)[a.length >> 1];
const spread = a => `${((a.at(-1) - a[0]) / median(a) * 100).toFixed(0)}%`;
const f = x => x.toFixed(2);
const rows = [["host", "bundle", "MB", "first old", "first new", "more", "later old", "later new", "more", "spread old/new"]];
for (const [k, r] of Object.entries(runs)) {
    const [fo, lo, fn, ln] = [...r.old, ...r.new].map(median);
    rows.push([...k.split("\t"), f(fs.statSync(r.file).size / 1e6), f(fo), f(fn), f(fn - fo), f(lo), f(ln), f(ln - lo), `${spread(r.old[1])}/${spread(r.new[1])}`]);
}
const text = rows.map(r => r.map((c, i) => c.padEnd(i === 1 ? 16 : 10)).join(" ")).join("\n");
fs.writeFileSync(`${out}/results.txt`, text + "\n");
console.log(text);
' "$OUT"
echo "ms, medians of ${LOAD_ROUNDS:-9} processes. Load average before: $(cat "$OUT/load_before.txt"), after: $(cut -d' ' -f1-3 /proc/loadavg)"
echo "LOCAL ONLY, never commit: rust/out/load_cost/results.txt"
