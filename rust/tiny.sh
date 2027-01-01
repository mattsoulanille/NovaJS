#!/usr/bin/env bash
# The build whose lists hold 2 entries inline (feature tiny_lists), so that every ship's oütfs and
# wëaps, every hold, route and mission list goes through the pools (crate::spill), which no ordinary
# ship does in the normal build. Everything runs against TS and against the normal build:
#   rust/tiny.sh [--jobs N] [--ref <dir>] [--seed N] [--debug] [--no-soaks] [--no-scenes] [--no-tests] [--no-harness] [scene name...]
#     tests     the tests of the sim and bridge crates, tiny
#     scenes    every scene (or those named): trace and digest against TS; trace, digest and the hash of
#               the whole state after every tick against the normal build's; native against wasm; the inputs it
#               drops (dropped.mjs); the lists,
#               also with the pools shuffled (caps_days: a thousand times over, which is days of play);
#               its tables and its room in two texts against the whole bundle, native and in wasm (apart.mjs);
#               each frame that the display is told against TS's own encoder, with a rollback before each (bench/bridge/check.mjs), and at the end whether each component and event was in some scene (met.mjs);
#               every ship of it as TS completed it against the engine's derivation (nova_sim derive); the same
#               trace, digest and lists with all flags on (sim::flags: a rule that is missing there shows as a difference);
#               the rollback natively and in wasm, three ways (run_wasm.mjs), and names used again (nova_sim reuse;
#               caps_visitors: also with its log read in pieces, and nothing may grow: pilots.sh does it with thousands);
#               its records coming late, with what is unused freed meanwhile (late_log.mjs, twice), or in the order in which lines of
#               different delay bring them, with rollbacks that overlap (overlap_log.mjs), and its snapshots
#               against logs that change (stale_fuzz.mjs)
#     rooms     the same of nine rooms that random_room.mjs makes from the seed, three of each slice (or of those named: random.<slice>.<seed>)
#     hulls     the same of six scenes, drawn by the seed, and three made-up rooms whose pilots get new hulls at random (hull_changes.mjs; <scene>.hulls<seed>)
#     soaks     six rooms with everything in them, half with --tiny-lists (ai_soak.mjs, with rollbacks),
#               and the hash of the whole state after every tick against the normal build's;
#               every list must have crossed both ways, in the run and in what was rolled back, but for the
#               exceptions that list_soak.mjs names with their reasons (caps_magazine makes up for one);
#               and two late joiners of each room, at ticks that its seed draws (scene_baselines.mjs, the normal build)
#     always    the seeds of ALWAYS below, each of which found something once, with the options it was found
#               with, in this build and in the normal one, whatever --seed and --no-soaks say
#     harness   the scenes of FRESH_ONES as above, but as rooms that nobody has stepped (<scene>.fresh); whether every script that plays TS makes sure first that it is this checkout's (own_checkout.mjs), whether a room that is played on other data than it was made on fails (wrong_data.mjs), a pilot saved with a plug-in that is not there any more (missing_ids.mjs), whether each plant still has its place in the sources (plants.mjs --check), whether hold_of_all and hold_full do with a hold what they are for (hold_coverage.mjs), the names of TypeScript's components against the engine's (refusal_names.mjs), what of a
#               bundle passes unread, in TS (unread.mjs), what TS's decoder takes of a ship that a record sends, against the
#               engine's (wire_shapes.mjs), each component
#               on every kind of ship (component_sweep.mjs), and every call of the wasm module
#               with what it must refuse (wasm_refusals.mjs, both builds); a scene's start, a joiner's and a room of another system on one set of tables (apart.mjs, both builds); wëaps that are not ported, on every way into a
#               room (weapon_refusals.mjs, the normal build); the texts that the display is told of a joiner's room (display_texts.mjs, the normal build, which has the bridge; also of every
#               joiner below), what one holds that follows a room which goes back and frees (display_follow.mjs), and each frame against TS's own encoder (bench/bridge/check.mjs); a late joiner around the tick in which a pilot moves over into a prize
#               (small_room.mjs --moved, played by replay_rooms.mjs from its start and from each of TS's baselines, the normal build);
#               late joiners at 3 ticks, drawn by the seed, of the seven scenes of JOINED below and of four that the seed draws, each alone and all
#               of a scene together (scene_baselines.mjs, the normal build); the same of three scenes that the seed draws, at each moment of flying.mjs that they have
#               (a shot fired, split, about to hit, its firer gone ...); one engine and one display kept over many rooms, a display without a message for a while
#               (kept_rooms.mjs, display_gap.mjs); rooms of several pilots, whose records also come one tick at a time, late and changed (many_check.mjs, tick_records.mjs); each wëap of the synthetic set, odd shapes, records and data files with random values (odd_data below); ships that lose their id to one that the room makes (take_ids.mjs, the scenes of TAKEN)
# --seed: the soaks', the made-up rooms', and how the records come late. --jobs (12): how much runs at once. --ref: where TS's runs of the scenes are kept (out/tiny/ref); one
# counts only for what it was made with (`key`, ref_key.mjs: scene, harness, built TS, data), and is made again
# otherwise. How many were is said at the end. --debug: both builds with debug assertions.
# Its own target directories: $TINY_TARGET (default /mnt/data/cargo-target/rust-core-tiny), -normal
# for the normal build, -debug behind either. Nothing else sets NOVA_TINY_LISTS, without which the
# feature does not compile. Output: out/tiny, or $TINY_OUT, so that release and debug can run at once (each then with a --ref of its own: two runs on one write the same files). Exit 1 if anything fails.
set -uo pipefail
export RUST="$(cd "$(dirname "$0")" && pwd)"
cd "$RUST"
# <seed> <all flags or none> <npcs> <ticks> <options>. 16241: a state that only a run with all flags kept in
# step; 39401: a pilot who came in with a planet for a target and pressed the key on that very tick.
ALWAYS=('16241 ALL_FLAGS=1 40 900 --lists' '39401 ALL_FLAGS= 40 600 --tiny-lists')
# A saved person's booty, a room that counts its ids anew, a person captured, a bay that is unmounted.
export TAKEN='scenes/player_bays.json scenes/escort_carrier_dies.json scenes/player_exclusive.json scenes/pilot_derelicts.json'
# (Stellars and guns, a fleet and a mission's ships, a person, a capture, a hulk, a jump in the first ticks, rocks.)
export FRESH_ONES='mission_many_ships escort_carrier_dies person_saved capture_contest stellar_pd mission_jump_in pilot_derelicts beam_point'
export JOINED='scenes/person_saved.json scenes/ids_come_round.json scenes/person_captured.json scenes/bay_unmounted.json scenes/least_speed.json scenes/missing_ids.json scenes/built_in_outfits.json'
JOBS=12 SEED=9400 TESTS=1 SCENES=1 SOAKS=1 HARNESS=1 DEBUG= NAMES=()
export OUT="${TINY_OUT:-$RUST/out/tiny}" REF=
while [ $# -gt 0 ]; do
  case "$1" in
    --jobs) JOBS=$2; shift ;; --ref) REF="$(realpath -m "$2")"; shift ;; --seed) SEED=$2; shift ;;
    --debug) DEBUG=-debug; export CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true ;;
    --no-soaks) SOAKS= ;; --no-scenes) SCENES= ;; --no-tests) TESTS= ;; --no-harness) HARNESS= ;;
    -*) echo "tiny.sh: $1?"; exit 2 ;; *) NAMES+=("$1") ;;
  esac
  shift
done
REF="${REF:-$OUT/ref}"
export TINY="${TINY_TARGET:-/mnt/data/cargo-target/rust-core-tiny}$DEBUG" NORMAL="${TINY_TARGET:-/mnt/data/cargo-target/rust-core-tiny}-normal$DEBUG"
rm -rf "$OUT/met" "$OUT/chk" "$OUT/soak" "$OUT/always" "$OUT/made"; mkdir -p "$OUT/chk" "$OUT/soak" "$OUT/always" "$REF"

build() { # <target dir> <features of the wasm alone> [features...]
  local t=$1 w=$2; shift 2
  CARGO_TARGET_DIR=$t cargo build --release -q -j $((JOBS / 4 + 1)) -p cli "$@" & local a=$!
  CARGO_TARGET_DIR=$t cargo build --release -q -j $((JOBS / 4 + 1)) -p sim_wasm --target wasm32-unknown-unknown $w "$@" && wait $a \
    && touch -c $t/release/nova_sim $t/wasm32-unknown-unknown/release/sim_wasm.wasm # (Cargo says they are up to date. By its date alone the soaks would not believe it, if only a crate has changed that they are not made of.)
}
# (By their relative paths and times cargo takes what another checkout built there for this one's, if this one's sources are older: then all are new.)
for t in "$TINY" "$NORMAL"; do mkdir -p "$t"; [ "$(cat "$t/checkout" 2>/dev/null)" = "$RUST" ] || touched=1; echo "$RUST" > "$t/checkout"; done
[ -z "${touched:-}" ] || find crates -type f -exec touch -c {} +
# (The bridge, for what the display is told; the other is as a room without a display.)
build "$NORMAL" "--features bridge" & normal=$!
NOVA_TINY_LISTS=1 build "$TINY" "" --features tiny_lists; tiny=$?
wait $normal && [ $tiny = 0 ] || { echo "tiny.sh: does not build"; exit 1; }

one() { # <scene> [where it is]: a line, with what failed
  local n=$1 dir=${2:-scenes} r="$REF/$1" o="$OUT/chk/$1" bad=
  mkdir -p "$r" "$o"
  local how=(--digest-every 60) key; key=$(node ts_harness/ref_key.mjs "$dir/$n.json" "${how[@]}") || { echo "$n FAILED: no key"; return; }
  if [ "$key" != "$(cat "$r/key" 2>/dev/null)" ]; then
    rm -f "$r"/{key,inputs.json,bundle.json,bundle.ships.json,ts_trace.jsonl,ts_digest.jsonl}
    { node ts_harness/record_inputs.mjs "$dir/$n.json" "$r/inputs.json" \
      && node ts_harness/run_scene.mjs "$dir/$n.json" "$r/inputs.json" "$r" "${how[@]}"; } > "$o/ts" 2>&1 \
      || { echo "$n FAILED: ts ($o)"; return; }
    # (Not if somebody has edited one of them meanwhile: nobody knows which it was made with.)
    [ "$key" = "$(node ts_harness/ref_key.mjs "$dir/$n.json" "${how[@]}")" ] || { echo "$n FAILED: the harness or TS changed during the run"; return; }
    echo "$key" > "$r/key"; echo "$n" >> "$OUT/made"
  fi
  local b=("$r/bundle.json" "$r/inputs.json") t="$TINY/release/nova_sim" w="$TINY/wasm32-unknown-unknown/release/sim_wasm.wasm"
  # (A check that fails says so with its exit code and the end of what it wrote: on a borrowed machine the files are gone afterwards. Small letters, for the lines with FAILED are counted.)
  check() { local what=$1 code; shift; "$@" >> "$o/$what" 2>&1 || { code=$?; bad="$bad $what"; echo "$n.$what: exit $code"$'\n'"$(tail -n 15 "$o/$what" | cut -c1-600 | sed "s/^/| $n.$what: /; s/FAILED/failed/g")"; }; }
  check run "$t" run "${b[@]}" "$o/t.trace" --dropped "$o/t.dropped" --digest "$o/t.digest" --digest-every 60 --states "$o/t.states"
  check normal "$NORMAL/release/nova_sim" run "${b[@]}" "$o/n.trace" --digest "$o/n.digest" --digest-every 60 --states "$o/n.states"
  check wasm node ts_harness/run_wasm.mjs "$w" "${b[@]}" "$o/w.trace" --dropped "$o/w.dropped" --digest "$o/w.digest" --digest-every 60
  check apart node ts_harness/apart.mjs "$t" "$w" "${b[@]}"
  check ts-trace node ts_harness/compare_traces.mjs "$r/ts_trace.jsonl" "$o/t.trace"
  check ts-digest node ts_harness/compare_digests.mjs "$r/ts_digest.jsonl" "$o/t.digest" --allow "$t"
  for x in trace digest states; do check "normal-$x" cmp "$o/n.$x" "$o/t.$x"; done
  for x in trace digest; do check "wasm-$x" cmp "$o/t.$x" "$o/w.$x"; done
  # (A made-up room has no list of what falls: there it is what TS falls for alone, or trace and digest differ.)
  if [ "$dir" = scenes ]; then check dropped node ts_harness/dropped.mjs "$r/inputs.json" "$o/t.dropped" "$o/w.dropped"
  else check dropped cmp "$o/t.dropped" "$o/w.dropped"; fi
  [ -s "$o/t.states" ] || bad="$bad no-states"
  check lists "$t" lists "${b[@]}"
  # (Four scenes for lists that must cross in the normal build as well: one that its soaks never spill, three that are taken across on purpose, by oütfs, by new hulls and by captures.)
  local both=; case "$n" in caps_magazine) both=ammo_stock ;; weapons_cross|weapons_cross_hull|weapons_cross_capture) both=weapons_state,weapons_local ;; esac
  if [ -n "$both" ]; then
    for x in NORMAL TINY; do
      "${!x}/release/nova_sim" lists "${b[@]}" > "$o/run.$x" 2>&1 || bad="$bad lists.$x"
      node ts_harness/run_wasm.mjs "${!x}/wasm32-unknown-unknown/release/sim_wasm.wasm" "${b[@]}" - --rollback-crossings > "$o/back.$x" 2>&1 || bad="$bad back.$x"
      check "crossings.$x" node ts_harness/list_soak.mjs --both-ways $both "$o/run.$x" "$o/back.$x"
    done
  fi
  # (What the display is told: each frame against TS's own encoder, a peer that goes back before each. What was met stays with TS's run, for met.mjs.)
  check bridge node bench/bridge/check.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$r" --scene "$dir/$n.json" --rollback --met "$r/bridge.met"
  [ ! -f "$r/bridge.met" ] || echo "$r/bridge.met" >> "$OUT/met"
  check derive "$t" derive "${b[0]}"
  sed '1s/^{/{"allFlags":true,/' "${b[0]}" > "$o/all.json"
  check all-flags "$t" run "$o/all.json" "${b[1]}" "$o/a.trace" --digest "$o/a.digest" --digest-every 60
  for x in trace digest; do check "all-flags-$x" cmp "$o/t.$x" "$o/a.$x"; done
  check all-flags-lists "$t" lists "$o/all.json" "${b[1]}"
  rm -f "$o/all.json"
  [ "$n" != caps_days ] || check days "$t" days "${b[@]}" 1000
  check rollback "$t" rollback "${b[@]}"
  check rollback-start "$t" rollback "${b[@]}" 0
  check reuse "$t" reuse "${b[@]}"
  [ "$n" != caps_visitors ] || check pilots "$TINY/release/pilots" "${b[@]}" 700
  for x in rollback rollback-many rollback-ring; do check "wasm-$x" node ts_harness/run_wasm.mjs "$w" "${b[@]}" - "--$x"; done
  check late node ts_harness/late_log.mjs "$w" "$r" --seed "$SEED"
  check late-trim node ts_harness/late_log.mjs "$w" "$r" --seed "$((SEED + 1))" --trim --late 0.5 --maxdelay 40
  # (Each look plays the room anew from its start, and that of caps_visitors is long.)
  check overlap node ts_harness/overlap_log.mjs "$w" "$r" --seed "$SEED" --looks "$([ "$n" = caps_visitors ] && echo 3 || echo 14)"
  check stale node ts_harness/stale_fuzz.mjs "$w" "$r" --seed "$SEED"
  if [ -z "$bad" ]; then echo "$n ok"; rm -f "$o"/*.trace "$o"/*.digest "$o"/*.states; else echo "$n FAILED:$bad ($o)"; fi
}
random_room() { # <seed> <slice>
  mkdir -p "$OUT/rooms"
  node ts_harness/random_room.mjs "$1" "$2" "$OUT/rooms/random.$2.$1.json" && one "random.$2.$1" "$OUT/rooms" || echo "random.$2.$1 FAILED: not made"
}
hulled() { # <seed> <scene>: with new hulls for its pilots, at random
  mkdir -p "$OUT/rooms"
  if [[ "$2" = random.* ]]; then node ts_harness/random_room.mjs "$1" "${2#random.}" "$OUT/rooms/$2.json"; fi \
    && node ts_harness/hull_changes.mjs "$1" "$([[ "$2" = random.* ]] && echo "$OUT/rooms/$2.json" || echo "scenes/$2.json")" "$OUT/rooms/$2.hulls$1.json" \
    && one "$2.hulls$1" "$OUT/rooms" || echo "$2.hulls$1 FAILED: not made"
}
fresh() { # <scene>: as a room that nobody has stepped (scene_world.mjs)
  mkdir -p "$OUT/rooms"
  node -e 'const s = JSON.parse(fs.readFileSync(process.argv[1])); fs.writeFileSync(process.argv[2], JSON.stringify({ ...s, fresh: true }))' "scenes/$1.json" "$OUT/rooms/$1.fresh.json" \
    && one "$1.fresh" "$OUT/rooms" || echo "$1.fresh FAILED: not made"
}
with_all() { # <first seed> <count> <npcs> <ticks> <out> [options...]: a soak with everything in it
  node ts_harness/ai_soak.mjs "${@:1:5}" --rollback --ai2 --encounters --asteroids \
    --escorts --bays --outfits --arrivals --rockets --subs --ionization --explosions --pd --cloak --beams --real-fleets \
    --real-weapons --player --player-escorts --voyages --missions --barrels --visitors --exclusive --bombs "${@:6}"
}
always() { # <TINY or NORMAL> <seed> <ALL_FLAGS=...> <npcs> <ticks> [options...]
  local n="always.$1.$2"
  (export CARGO_TARGET_DIR="${!1}" "$3"; with_all "$2" 1 "$4" "$5" "$OUT/always/$1.$2" "${@:6}") > "$OUT/always/$1.$2.log" 2>&1 \
    && echo "$n ok" || echo "$n FAILED ($OUT/always/$1.$2.log)"
}
soak() { # <seed> <npcs> <ticks> [options...]
  local s=$1 n=$2 k=$3 o="$OUT/soak/$1" b; shift 3
  { CARGO_TARGET_DIR="$TINY" with_all "$s" 1 "$n" "$k" "$o" "$@" \
    && b=("$o"/*/bundle.json "$o"/*/inputs.json) \
    && for x in TINY NORMAL; do "${!x}/release/nova_sim" run "${b[@]}" "$o/$x.trace" --states "$o/$x.states" || exit 1; done \
    && [ -s "$o/TINY.states" ] && cmp "$o/TINY.states" "$o/NORMAL.states" && echo "states: the same in both builds" \
    && rm -f "$o"/{TINY,NORMAL}.{trace,states} \
    && node ts_harness/scene_baselines.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$o.joins" --seed "$s" --count 2 --jobs 1 "$o"/*/scene.json; } > "$OUT/soak/$s.log" 2>&1 \
    && echo "soak $s ok" || echo "soak $s FAILED ($OUT/soak/$s.log)"
}
harness() { # <name> <command...>
  local n=$1; shift
  "$@" > "$OUT/harness.$n" 2>&1 && echo "$n ok" || echo "$n FAILED ($OUT/harness.$n)"
}
wasm_refusals() { # <which build> <target dir>
  local d="$OUT/wasm_refusals.$1"
  mkdir -p "$d"
  node ts_harness/record_inputs.mjs scenes/mission_accept.json "$d/inputs.json" > "$d/ts" 2>&1 \
    && node ts_harness/run_scene.mjs scenes/mission_accept.json "$d/inputs.json" "$d" >> "$d/ts" 2>&1 \
    && node ts_harness/scene_room.mjs scenes/mission_accept.json "$d/room" --at 25 --bundle "$d/baseline.json" >> "$d/ts" 2>&1 \
    && mkdir -p "$d/fresh_pilot" && node ts_harness/record_inputs.mjs scenes/fresh_pilot.json "$d/fresh_pilot/inputs.json" >> "$d/ts" 2>&1 \
    && node ts_harness/run_scene.mjs scenes/fresh_pilot.json "$d/fresh_pilot/inputs.json" "$d/fresh_pilot" >> "$d/ts" 2>&1 \
    && harness "apart.$1" node ts_harness/apart.mjs "$2/release/nova_sim" "$2/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d"/{bundle,inputs}.json "$d"/{baseline,inputs}.json "$d"/fresh_pilot/{bundle,inputs}.json \
    && harness "wasm_refusals.$1" node ts_harness/wasm_refusals.mjs "$2/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d" \
    || echo "wasm_refusals.$1 FAILED ($d/ts)"
}
display_texts() {
  local d="$OUT/display_texts"; mkdir -p "$d"
  # (A person who is nobody's cast, with a grant: its text was gone when the display's message was read.)
  { node ts_harness/scene_room.mjs scenes/person_one_form.json "$d/room" --at 30 --bundle "$d/person.json" \
    && node ts_harness/scene_room.mjs scenes/capture_contest.json "$d/room" --at 31 --bundle "$d/captured.json" \
    && node ts_harness/scene_room.mjs scenes/suicide_volley.json "$d/room" --at 60 --bundle "$d/infinite.json"; } > "$d/ts" 2>&1 || { echo "display_texts FAILED ($d/ts)"; return; }
  harness display_texts node ts_harness/display_texts.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d/person.json" "$d/captured.json" "$d/infinite.json"
  # (Whoever follows such a room, in which there are pilots, beams and escorts, holds the same when this peer goes back and frees.)
  local s; for s in pilot_records capture_contest beams mission_jump_in; do
    mkdir -p "$d/$s"
    { node ts_harness/record_inputs.mjs "scenes/$s.json" "$d/$s/inputs.json" && node ts_harness/run_scene.mjs "scenes/$s.json" "$d/$s/inputs.json" "$d/$s"; } > "$d/$s/ts" 2>&1 || { echo "display_follow FAILED ($d/$s/ts)"; return; }
  done
  harness display_follow node ts_harness/display_follow.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d"/{pilot_records,capture_contest,beams,mission_jump_in}/{bundle,inputs}.json --ticks 600
  # (Each frame against the one of TS's own encoder, a peer that goes back before each, and three ticks to a frame.)
  harness bridge_check node bench/bridge/check.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d"/{pilot_records,capture_contest,beams,mission_jump_in} --ticks 600 --rollback
  harness bridge_check3 node bench/bridge/check.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d"/{pilot_records,capture_contest,beams,mission_jump_in} --ticks 600 --every 3
}
first_run() { # (Its times say nothing here: that it still runs, and that all its kinds end in one state.)
  local d="$OUT/first_run"; rm -rf "$d"; mkdir -p "$d"
  node ts_harness/scene_baselines.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$d" --at 3 --measure --load-only --jobs 2 scenes/wings110.json scenes/mission_jump_in.json > "$d/ts" 2>&1 \
    || { echo "first_run FAILED ($d/ts)"; return; }
  local a="$d/wings110/wings110_3_3" b="$d/mission_jump_in/mission_jump_in_3_3"
  harness first_run node ts_harness/first_run.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$b" --other "$a" --warm "$a" --warm-ticks 60 --runs 1
  harness first_run_cold node ts_harness/first_run.mjs "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$b" --cold --flags --warm "$a" --runs 1
}
kept_engine() { # An engine and a display kept over many rooms, against TS at each message; a display that hears nothing for a while; one that was told as many strings as it may.
  local d="$OUT/kept" w="$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" s; rm -rf "$d"; mkdir -p "$d/rooms"
  { node ts_harness/crowded.mjs scenes/back_at_once.json 124 "$d/crowd.json" --seed "$SEED" && node ts_harness/random_room.mjs "$SEED" missions "$d/random.json" \
    && node ts_harness/ai_soak.mjs "$SEED" 1 60 420 "$d/soak" --only-scenes --dense --outfits --subs --beams --bays --player --missions --lists && cp "$d"/soak/*/scene.json "$d/dense.json"; } > "$d/ts" 2>&1 || { echo "kept_engine FAILED ($d/ts)"; return; }
  for s in scenes/{back_at_once,names_again,bay_orphan,caps_rejoin,built_in_outfits,built_in_refused_ship}.json "$d"/{crowd,random,dense}.json; do
    local r="$d/rooms/$(basename "$s" .json)"; mkdir -p "$r"
    { node ts_harness/record_inputs.mjs "$s" "$r/inputs.json" && node ts_harness/kept_ref.mjs "$s" "$r" --ticks 500; } >> "$d/ts" 2>&1 || { echo "kept_engine FAILED ($s, $d/ts)"; return; }
  done
  harness kept_rooms node ts_harness/kept_rooms.mjs "$w" "$d/rooms" --seed "$SEED" --rooms 1000 --seconds 60
  harness display_gap node ts_harness/display_gap.mjs "$w" "$d/rooms/names_again" --gap 110,340
  harness display_gap_drawn node ts_harness/display_gap.mjs "$w" "$d"/rooms/* --seed "$SEED" --ticks 500
  harness display_many_strings node ts_harness/display_many_strings.mjs "$w" "$d/rooms/back_at_once"
}
odd_data() { # What data files can say and ours do not: each wëap of the synthetic set, odd shapes, records and data files with random values.
  local n="$NORMAL/release/nova_sim" w="$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm"
  harness every_weapon node ts_harness/every_weapon.mjs "$n" "$w" "$OUT/every_weapon" --jobs 3
  harness odd_rooms node ts_harness/odd_rooms.mjs "$n" "$w" "$OUT/odd_rooms" --seeds "$SEED-$((SEED + 3))" --jobs 2
  harness shapes node ts_harness/collision_diff.mjs "$n" 20000 "$SEED" --shapes
  harness short_edge node ts_harness/short_edge.mjs "$n"
  harness shapes_negative node ts_harness/collision_diff.mjs "$n" 20000 "$SEED" --negative
  harness fuzz_data node ts_harness/fuzz_data.mjs "$n" "$w" "$OUT/fuzz_data" --seeds "$SEED-$((SEED + 7))" --jobs 2 --rollback --display --joins 0.3 --rooms 0.2 scenes/{combat,beams,bay_launch_dock,player_fight,ai2_spawner,mission_accept}.json
  harness fuzz_empty node ts_harness/fuzz_data.mjs "$n" "$w" "$OUT/fuzz_empty" --seeds "$SEED-$((SEED + 11))" --jobs 2 --empty --share 0.65 scenes/{mission_accept,person_taken_over,reinforcements}.json
  # (Of the 123 text fields six a run, by the seed.)
  harness fuzz_every_text node ts_harness/fuzz_data.mjs "$n" "$w" "$OUT/fuzz_every_text" --seeds "$((SEED % 21 * 6))-$((SEED % 21 * 6 + 5))" --jobs 2 --every-text scenes/govt_of_no_name.json
  # (Told also when all is well: for which reasons the engine refused data.)
  grep -h "^refused, by reason" "$OUT"/harness.fuzz_{data,empty,every_text}
  harness fuzz_parser node ts_harness/fuzz_parser.mjs "$n" "$OUT/fuzz_parser" --seeds "$SEED-$((SEED + 11))" --jobs 2
}
many_pilots() { # Three to eight pilots in one room, the rare things that befall them in one tick, and records that name any thing of the room.
  local n="$NORMAL/release/nova_sim" w="$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" d="$OUT/many_pilots" s="$1" at; shift; mkdir -p "$d"
  node ts_harness/many_pilots.mjs "$s" "$d/$s.json" "$@" > "$d/$s.made" 2>&1 || { echo "many_pilots FAILED ($d/$s.made)"; return; }
  at=$(node -p "const t = JSON.parse(require('fs').readFileSync('$d/$s.json')).ticks; [...(JSON.parse(require('fs').readFileSync('$d/$s.json')).fresh ? [0, 1] : []), t / 3 | 0, 2 * t / 3 | 0, t - 5].join()")
  harness "many_check.$s" node ts_harness/many_check.mjs "$n" "$w" "$d/$s" "$d/$s.json" --seed "$s" --joiners "$at"
  harness "tick_records.$s" node ts_harness/tick_records.mjs "$w" "$d/$s" --seed "$s"
  # (Told also when all is well: what the engine alone refused there, which TS was then not given either.)
  tail -n1 "$OUT/harness.many_check.$s" | node -e 'const o = JSON.parse(require("fs").readFileSync(0)); console.log(`many_check.${process.argv[1]}: refused by Rust alone: ${Object.entries(o.refusedAlone).map(([k, n]) => `${n} x ${k}`).join("; ") || "nothing"}`)' "$s" || echo "many_check.$s FAILED (it says nothing)"
}
weapon_refusals() {
  local d="$OUT/weapon_refusals" n
  for n in pilot_derelicts ai2_stellar_guns; do
    mkdir -p "$d/$n"
    { node ts_harness/record_inputs.mjs "scenes/$n.json" "$d/$n/inputs.json" \
      && node ts_harness/run_scene.mjs "scenes/$n.json" "$d/$n/inputs.json" "$d/$n"; } > "$d/$n/ts" 2>&1 || { echo "weapon_refusals FAILED ($d/$n/ts)"; return; }
  done
  harness weapon_refusals node ts_harness/weapon_refusals.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" \
    "$d/pilot_derelicts" "$d/ai2_stellar_guns" --jobs 4
}
moved_room() {
  local d="$OUT/moved_room"; rm -rf "$d"; mkdir -p "$d"
  # (Seven lines: the start and six baselines. Each must have matched as it is, with nothing taken out.)
  node ts_harness/small_room.mjs "$d/moved.room" --moved > "$d/ts" 2>&1 \
    && node ts_harness/replay_rooms.mjs "$NORMAL/release/nova_sim" "$d/play" --baselines all "$d/moved.room" > "$d/said" 2>&1 \
    && [ "$(wc -l < "$d/said")" = 7 ] && [ "$(grep -c '"first":"matched"' "$d/said")" = 7 ] && echo "moved_room ok" || echo "moved_room FAILED ($d/said)"
}
tests() {
  NOVA_TINY_LISTS=1 CARGO_TARGET_DIR="$TINY" cargo test --release -j $((JOBS / 3 + 1)) -p sim -p bridge --features sim/tiny_lists > "$OUT/tests" 2>&1 \
    && CARGO_TARGET_DIR="$TINY" cargo test --release -j $((JOBS / 3 + 1)) -p sim_wasm --features bridge >> "$OUT/tests" 2>&1 \
    && echo "tests ok" || echo "tests FAILED ($OUT/tests)"
}
export -f one random_room hulled fresh with_all always soak tests harness wasm_refusals weapon_refusals moved_room display_texts first_run kept_engine odd_data many_pilots
export JOBS SEED
{
  for a in "${ALWAYS[@]}"; do echo "always TINY $a"; echo "always NORMAL $a"; done
  [ -n "$SOAKS" ] && {
    for i in 0 1 2; do echo "soak $((SEED + i)) 40 600 --tiny-lists"; done
    echo "soak $((SEED + 3)) 40 600"; echo "soak $((SEED + 4)) 110 400 --dense"; echo "soak $((SEED + 5)) 50 600 --refusals"
  }
  [ -n "$SCENES" ] && { [ ${#NAMES[@]} -gt 0 ] && printf '%s\n' "${NAMES[@]}" | sed -E 's/^(.*)\.hulls([0-9]+)$/hulled \2 \1/; t; s/^random\.(.*)\.([0-9]+)$/random_room \2 \1/; t; s/^/one /' || ls -S scenes/*.json | sed 's|.*/\(.*\)\.json|one \1|'; }
  [ -n "$SCENES" ] && [ ${#NAMES[@]} = 0 ] && for i in 0 1 2; do for s in player player_escorts missions; do echo "random_room $((SEED + i)) $s"; done; done
  [ -n "$SCENES" ] && [ ${#NAMES[@]} = 0 ] && { node ts_harness/hull_changes.mjs --names "$SEED" 6; for s in player player_escorts missions; do echo "random.$s"; done; } | sed "s/^/hulled $SEED /"
  [ -n "$HARNESS" ] && {
    for s in $FRESH_ONES; do echo "fresh $s"; done
    echo 'weapon_refusals'; echo moved_room; echo display_texts; echo first_run; echo kept_engine; echo odd_data
    echo "many_pilots $((SEED + 900))"; echo "many_pilots $((SEED + 901)) --values"; echo "many_pilots $((SEED + 902)) --anything"; echo "many_pilots $((SEED + 903)) --anything --values"; echo "many_pilots $((SEED + 904)) --loops"; echo "many_pilots $((SEED + 905)) --session"; echo "many_pilots $((SEED + 906)) --built-in"
    echo 'harness session_rooms node ts_harness/session_rooms.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/session_rooms" --seed "$SEED" --ticks 200 --jobs 3'
    echo 'harness ids node ts_harness/take_ids.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/ids" --seed "$SEED" --no-baselines --jobs 2 $TAKEN'
    echo 'harness joiners node ts_harness/scene_baselines.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/joiners" --seed "$SEED" --jobs 2 --draw 4 --joined 1 $JOINED'
    echo 'harness flying node ts_harness/scene_baselines.mjs "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/flying" --at flying --seed "$SEED" --jobs 2 --draw 3'
    echo 'wasm_refusals tiny "$TINY"'; echo 'wasm_refusals normal "$NORMAL"'
    echo 'harness plain_state node ts_harness/plain_state.mjs --check'
    echo 'harness refused_data node ts_harness/refused_data.mjs --check'
    echo 'harness refusal_names node ts_harness/refusal_names.mjs'
    echo 'harness wrong_data node ts_harness/wrong_data.mjs "$NORMAL/release/nova_sim" "$OUT/wrong_data"'
    echo 'harness missing_ids node ts_harness/missing_ids.mjs --check "$NORMAL/release/nova_sim" "$NORMAL/wasm32-unknown-unknown/release/sim_wasm.wasm" "$OUT/missing_ids" --jobs 4'
    echo 'harness own_checkout node ts_harness/own_checkout.mjs --check'
    echo 'harness plants node ts_harness/plants.mjs --check --out "$OUT/plants"'
    echo 'harness hold_coverage node ts_harness/hold_coverage.mjs scenes/hold_of_all.json --check'
    echo 'harness hold_full node ts_harness/hold_coverage.mjs scenes/hold_full.json --check'
    echo 'harness unread node ts_harness/unread.mjs --jobs 4'
    echo 'harness wire_shapes node ts_harness/wire_shapes.mjs --check'
    for i in 0 1 2; do echo 'harness wire_try'$i' node ts_harness/wire_shapes.mjs --try "$NORMAL/release/nova_sim" '$((SEED + i)); done
    echo 'harness load_coverage node ts_harness/load_coverage.mjs "$NORMAL/release/nova_sim" - "$OUT/loads" --jobs 2'
    echo 'harness component_sweep node ts_harness/component_sweep.mjs "$NORMAL/release/nova_sim" "$OUT/sweep" --jobs 4'
  }
  # (Last: they have the longest test, but four threads of their own.)
  [ -n "$TESTS" ] && echo tests
} | xargs -P "$JOBS" -I{} bash -c '{}' | tee "$OUT/summary" | grep -v '^[A-Za-z0-9_.]* ok$'
bad=$(grep -c FAILED "$OUT/summary")
[ -n "$SOAKS" ] && { node ts_harness/list_soak.mjs --tiny "$OUT"/soak/*.log || bad=$((bad + 1)); }
[ -z "$SCENES" ] || echo "references of TS: $(cat "$OUT/made" 2>/dev/null | wc -l) made in this run, the others kept"
[ -z "$SCENES" ] || { [ -s "$OUT/met" ] && xargs node bench/bridge/met.mjs ${NAMES[0]+--some} < "$OUT/met"; } || { echo "bridge FAILED: nothing was compared"; bad=$((bad + 1)); }
echo "tiny.sh: $(grep -c ' ok$' "$OUT/summary") ok, $bad failed"
[ "$bad" = 0 ]
