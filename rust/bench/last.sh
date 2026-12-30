#!/usr/bin/env bash
# The last timings, all in Chrome, TypeScript and Rust by turns, with the whole game's data in both:
#   rust/bench/last.sh [--quick] [--rounds N] [part...]
#     prep      builds, and what is timed (last_prep.mjs); no clock. Once, before the quiet window
#     fights    rollbacks of 8 and 60 steps (rdense110: 6, 8, 15, 30, 60), a step, a snapshot: the four real fights (also `rust-own`: with the fight's own records alone), missiles110, wings110
#     rooms     the same for 6, 15, 30, 60 in the ordinary rooms: `stock` and, with plug-ins, `installed`, 40 computer's ships of 40 hulls; `battle`, a recorded room of play with plug-ins (last_prep.mjs, `room:`)
#     load      a system entered in the page's first worker: two fights, the ordinary rooms
#     join      from the bytes of the game's catch-up message to the present of a room that goes on, 1 s behind
#     ways      Rust alone: a new worker after another was ended (today's client), a module that the page posts, an engine that is kept, a warm-up room
#     display   the messages to the screen: size, and each side's part, a picture
#     memory    with 360 saved states
#     table     out/last/table.md, and table_public.md of the made-up fights alone. LAST_OUT=<file>: windows `<from> <to>` (seconds since 1970) whose rows don't count
#   Without a part: all but prep.
# The protocol and the fights are real_bench.sh's (protocol.mjs, real_probe.mjs), without what nobody asked for: no GC trace, no resim and restore apart.
# Where the clocks run is in last_worker.mjs and in README.md, "The last timings".
# LOCAL ONLY: all of it goes into the git-ignored rust/out/last; only table_public.md may leave the machine.
# Environment: LAST_CPUS=8-11 (the cores, by taskset; none: all), CARGO_TARGET_DIR, CARGO_JOBS=4, CHROME_PATH, LAST_ROOMS=out/final/rooms (recorded rooms, for prep)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=out/last QUICK=() PARTS=()
while [ $# -gt 0 ]; do case "$1" in --quick) QUICK+=(--quick) ;; --rounds) QUICK+=(--rounds "$2"); shift ;; -*) echo "last.sh: $1?" >&2; exit 2 ;; *) PARTS+=("$1") ;; esac; shift; done
[ ${#PARTS[@]} -gt 0 ] || PARTS=(fights rooms load join ways display memory table)
export NODE_ENV=production CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/data/cargo-target/real-bench}"
git check-ignore -q "$OUT/x" || { echo "$OUT is not git-ignored" >&2; exit 2; }
on() { if [ -n "${LAST_CPUS:-}" ]; then taskset -c "$LAST_CPUS" "$@"; else "$@"; fi; }
prep() {
    rm -rf "${OUT:?}"; mkdir -p "$OUT/rooms"
    local w="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/sim_wasm.wasm" n
    on cargo build --release -q -j "${CARGO_JOBS:-4}" -p cli
    on cargo build --release -q -j "${CARGO_JOBS:-4}" -p sim_wasm --features raw_step --target wasm32-unknown-unknown; cp "$w" "$OUT/wasm.wasm"
    on cargo build --release -q -j "${CARGO_JOBS:-4}" -p sim_wasm --features raw_step,bridge --target wasm32-unknown-unknown; cp "$w" "$OUT/bridge.wasm"
    cp "$CARGO_TARGET_DIR/release/nova_sim" "$OUT/"
    node bench/build_ts_bundle.mjs "$OUT/ts_bundle.mjs" last_ts.mjs bridge/ts_host.mjs ../ts_harness/scene_world.mjs
    { git rev-parse HEAD; git status --porcelain -- . | head; } > "$OUT/commit.txt"
    room() { on node bench/last_prep.mjs "$OUT/nova_sim" "$OUT/rooms" "$@"; }
    fight() {
        REAL_SLICE=missions REAL_FIGHTS=$1 on node bench/real_probe.mjs "$OUT/nova_sim" "$OUT/fights" $2 bench
        rm -f "$OUT/fights/$1$2"/*trace.jsonl "$OUT/fights/$1$2/bundle.full.json" "$OUT/fights/$1$2/seed.json"
        room $1$2 installed "$OUT/fights/$1$2/scene.json" --at 3,300
    }
    # (Three at a time: no clock runs here.)
    together() { local pids=() c p; for c in "$@"; do $c & pids+=($!); done; for p in "${pids[@]}"; do wait "$p" || { echo "prep: one of [$*] failed" >&2; return 1; }; done; }
    together "fight rdense 50" "fight rwings 50" "room warm synthetic scenes/wings110.json"
    together "fight rdense 110" "fight rwings 110" "room missiles110 synthetic scenes/missiles110.json"
    together "room stock stock hulls:0 --at 3" "room installed installed hulls:0 --at 3" "room wings110 synthetic scenes/wings110.json --at 300"
    together "room installed2 installed hulls:40 --at 3" "room battle installed room:${LAST_ROOMS:-out/final/rooms} --at 3"
}
FAILED=0
case " ${PARTS[*]} " in *" prep "*) ;; *) # (What prep made is of its commit.)
    git diff --quiet "$(head -1 "$OUT/commit.txt")" -- crates ../packages bench/last_ts.mjs bench/ts_engine.mjs bench/bridge || { echo "prep was made of other sources: run last.sh prep again" >&2; exit 2; } ;;
esac
for p in "${PARTS[@]}"; do
    a=$(date +%s)
    case "$p" in
        prep) prep ;;
        table) node bench/last_table.mjs "$OUT/rows.tsv" ${LAST_OUT:+--out "$LAST_OUT"} > "$OUT/table.md" || FAILED=1; node bench/last_table.mjs "$OUT/rows.tsv" ${LAST_OUT:+--out "$LAST_OUT"} --public > "$OUT/table_public.md" || FAILED=1 ;;
        *) on node bench/last_run.mjs "$OUT" "${QUICK[@]}" "$p" || { echo "$p FAILED"; FAILED=1; } ;;
    esac
    echo "$(date +%T) $p: $(($(date +%s) - a)) s"
done
exit $FAILED
