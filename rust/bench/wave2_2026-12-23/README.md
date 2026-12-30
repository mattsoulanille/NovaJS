# Wave-2 benchmarks, 2026-12-23

Full runs (`bench/run_all.sh`, 3 Chrome passes, governor performance, load ≈1–3 of 32
threads from other sessions, no agents running), one per wave-2 merge commit, each on
the slice that commit made the default, plus HEAD on the ai slice to compare with the
gate run (`../RESULTS_AI_2026-12-23.md`, 57ab93eb).

The two older commits ran with HEAD's `bench_chrome.mjs`, `chrome/worker.mjs` and
`bench_node.mjs` overlaid (chunked trace upload; without it their bench200 jobs crash
before timing starts). Each file's `dirty.diff` note in its header records this. The
overlay changes nothing inside the timed region.

Rollback speedup (wasm in Chrome's worker vs reduced TS world, median of passes), K=60,
the lowest K in every run:

| run | slice | bench10 | bench50 | bench50_fire | bench110 | bench200 |
|---|---|---|---|---|---|---|
| 57ab93eb gate | ai | 8.0× | 7.4× | 6.6× | – | 6.4× |
| `travel_48370330.md` | travel | 6.8× | 6.9× | 6.2× | 6.3× | 6.0× |
| `combat2_e1c04956.md` | combat2 | 6.4× | 6.8× | 6.0× | 6.1× | 5.8× |
| `ship_496e4e98.md` (HEAD) | ship | 6.1× | 5.9× | 5.7× | 5.8× | 5.7× |
| `ai-slice_496e4e98.md` (HEAD) | ai | 6.5× | 6.5× | 5.8× | 6.0× | 5.7× |

All five scenes clear 5× at every K in every run; every parity line and 800 in-bench
rollback checks per run OK.

## Same workload, older vs newer Rust

On the ai slice the TS figures are unchanged, but wasm rollback at HEAD is ~21% slower
at bench10 and ~8% at bench200 than at the gate. A native-only sweep (full length, ai
slice, bench10 + bench200, µs) places it: no single merge, a creep in snapshot/restore
and step as shared state grew.

| commit | bench10 step | snapshot | rollback_k60 | bench200 step | snapshot | rollback_k60 |
|---|---|---|---|---|---|---|
| 57ab93eb gate | 3.47 | 0.40 | 210 | 86.1 | 8.30 | 6225 |
| f153bbc5 hulls | 3.55 | 0.39 | 215 | 86.1 | 8.30 | 6203 |
| 36eabe0e groups | 3.46 | 0.49 | 209 | 86.2 | 10.7 | 6245 |
| 48370330 travel | 3.62 | 0.56 | 220 | 86.6 | 10.4 | 6281 |
| e1c04956 combat2 | 3.69 | 0.55 | 223 | 88.2 | 12.0 | 6398 |
| f8946d8a ship | 3.72 | 0.71 | 231 | 88.5 | 14.3 | 6554 |
| 496e4e98 HEAD | 3.71 | 0.74 | 232 | 88.9 | 14.2 | 6611 |

Snapshot at 200 ships grew 8.3 → 14.2 µs (groups, combat2, ship each add a step).
Not profiled yet; the likely cause is the compact snapshot carrying mask and group words
(and larger component structs) for fields the ai slice never sets. Wasm feels it more
than native (bench10 wasm step 4.5 → 5.6 µs).
