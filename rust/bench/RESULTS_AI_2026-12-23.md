# Rust-core benchmark (ai stage)

2026-12-23T13:20:21.066Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 1.04 1.87 2.27 · after 1.52 1.88 2.07
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git 57ab93ebb8
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 95.6 (252) | 5.38 (7.83) | **17.9× [17.8–19.2]** | 82.6 (150) | 4.83 (6.58) | 16.9× [16.7–17.1] | 5.27 (18.1×) |
| bench10 | 8 | 338 (2340) | 34.2 (47.3) | **9.8× [9.6–9.9]** | 243 (365) | 30.3 (42.1) | 8.0× [7.7–8.8] | 33.5 (10.1×) |
| bench10 | 30 | 1042 (2855) | 124 (172) | **8.4× [8.3–8.6]** | 723 (1945) | 113 (180) | 6.4× [6.4–6.7] | 122 (8.5×) |
| bench10 | 60 | 2045 (4270) | 254 (360) | **8.0× [7.9–8.1]** | 1406 (2880) | 226 (320) | 6.2× [5.8–6.2] | 249 (8.2×) |
| bench50 | 1 | 412 (3520) | 23.3 (41.3) | **17.9× [17.7–19.7]** | 346 (3080) | 20.2 (34.9) | 17.7× [17.1–17.8] | 22.6 (18.3×) |
| bench50 | 8 | 1609 (4355) | 151 (220) | **10.1× [9.6–10.7]** | 1137 (2975) | 130 (180) | 9.1× [8.8–9.2] | 158 (10.2×) |
| bench50 | 30 | 4801 (7750) | 603 (835) | **8.2× [8.0–8.4]** | 3345 (5480) | 521 (720) | 6.5× [6.4–6.5] | 584 (8.2×) |
| bench50 | 60 | 9532 (14375) | 1305 (1760) | **7.4× [7.3–7.5]** | 6343 (9300) | 1159 (1850) | 5.7× [5.5–5.8] | 1239 (7.7×) |
| bench50_fire | 1 | 758 (4375) | 42.3 (80.9) | **17.9× [17.9–18.8]** | 610 (3625) | 35.0 (65.5) | 17.4× [17.2–17.7] | 39.0 (19.5×) |
| bench50_fire | 8 | 2624 (5605) | 282 (420) | **9.7× [9.3–9.9]** | 2172 (4675) | 234 (365) | 8.7× [8.3–9.3] | 272 (9.7×) |
| bench50_fire | 30 | 8185 (12455) | 1165 (1580) | **7.0× [6.8–7.2]** | 6135 (9555) | 1010 (1380) | 6.1× [6.0–6.1] | 1154 (7.1×) |
| bench50_fire | 60 | 17142 (34290) | 2367 (3040) | **6.6× [6.6–7.2]** | 11898 (16295) | 2053 (2665) | 5.6× [5.5–5.8] | 2349 (7.3×) |
| bench200 | 1 | 2884 (7875) | 168 (350) | **16.6× [16.4–17.1]** | 2291 (6390) | 146 (325) | 15.7× [14.9–16.3] | 165 (17.5×) |
| bench200 | 8 | 9283 (13455) | 1080 (1420) | **8.6× [8.3–8.6]** | 6655 (9630) | 913 (1245) | 7.3× [7.2–7.7] | 1067 (8.7×) |
| bench200 | 30 | 29290 (67900) | 3906 (4700) | **6.5× [6.5–7.5]** | 20710 (25910) | 3282 (3955) | 5.7× [5.5–6.3] | 3830 (7.6×) |
| bench200 | 60 | 53040 (151605) | 7831 (11175) | **6.4× [6.4–6.8]** | 36165 (47795) | 6506 (8295) | 5.6× [5.5–5.6] | 7507 (7.1×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 17.9× clears · K=8 9.8× clears · K=30 8.4× clears · K=60 8.0× clears
- bench50: K=1 17.9× clears · K=8 10.1× clears · K=30 8.2× clears · K=60 7.4× clears
- bench50_fire: K=1 17.9× clears · K=8 9.7× clears · K=30 7.0× clears · K=60 6.6× clears
- bench200: K=1 16.6× clears · K=8 8.6× clears · K=30 6.5× clears · K=60 6.4× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 11 MiB / TS 25 MiB · bench50 wasm 34 MiB / TS 57 MiB · bench50_fire wasm 47 MiB / TS 77 MiB · bench200 wasm 122 MiB / TS 187 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 3.28 | 0.23 | 0.39 | 3.38 | 23.9 | 87.5 | 178 | 3.75 | 26.5 | 97.7 | 198 | 10.2× (vs Chrome TS) |
| bench10 | native | native-default | 3.54 | 0.37 | 0.40 | 3.64 | 25.4 | 95.0 | 190 | 4.00 | 28.2 | 108 | 221 | 9.6× (vs Chrome TS) |
| bench10 | node | ts-full | 34.1 | 20.1 | 54.2 | 168 | 438 | 1231 | 2319 | 202 | 696 | 2015 | 3691 | not comparable |
| bench10 | node | ts-reduced | 28.8 | 12.7 | 43.5 | 115 | 350 | 964 | 1940 | 154 | 533 | 1518 | 2907 | 1× |
| bench10 | node | wasm | 4.92 | 0.42 | 0.60 | 5.21 | 32.6 | 119 | 243 | 5.80 | 37.1 | 136 | 278 | 10.8× |
| bench10 | node | wasm-opt | 4.79 | 0.69 | 0.57 | 5.08 | 31.8 | 116 | 237 | 5.72 | 36.4 | 133 | 270 | 11.0× |
| bench10 | node | wasm-simd | 4.85 | 0.53 | 0.51 | 5.09 | 32.4 | 118 | 241 | 5.65 | 38.2 | 134 | 273 | 10.8× |
| bench10 | chrome-worker | ts-full | 26.7 | 10.6 | 40.0 | 125 | 331 | 944 | 1829 | 139 | 449 | 1373 | 2727 | not comparable |
| bench10 | chrome-worker | ts-reduced | 20.6 | 6.03 | 32.2 | 80.7 | 263 | 726 | 1378 | 102 | 326 | 1061 | 2026 | 1× |
| bench10 | chrome-worker | ts-reduced | 20.6 | 8.22 | 33.2 | 82.0 | 235 | 699 | 1389 | 96.0 | 334 | 1036 | 2017 | 1× |
| bench10 | chrome-worker | ts-reduced | 21.6 | 7.40 | 33.2 | 82.6 | 243 | 723 | 1406 | 95.6 | 338 | 1042 | 2045 | 1× |
| bench10 | chrome-worker | wasm | 4.54 | 0.36 | 0.48 | 4.82 | 30.0 | 109 | 222 | 5.31 | 33.9 | 123 | 252 | 8.1× |
| bench10 | chrome-worker | wasm | 4.67 | 0.50 | 0.50 | 4.85 | 30.3 | 110 | 239 | 5.35 | 34.1 | 124 | 256 | 8.0× |
| bench10 | chrome-worker | wasm | 4.75 | 0.49 | 0.48 | 4.83 | 30.3 | 113 | 226 | 5.38 | 34.2 | 124 | 254 | 8.0× |
| bench10 | chrome-worker | wasm-opt | 4.69 | 0.50 | 0.48 | 5.09 | 32.3 | 112 | 230 | 5.50 | 35.7 | 127 | 257 | 7.5× |
| bench10 | chrome-worker | wasm-simd | 4.68 | 0.24 | 0.44 | 4.85 | 30.1 | 110 | 224 | 5.27 | 33.5 | 122 | 249 | 8.1× |
| bench50 | native | native-cpu | 15.0 | 1.16 | 1.83 | 15.2 | 106 | 403 | 866 | 16.7 | 122 | 463 | 1054 | 10.7× (vs Chrome TS) |
| bench50 | native | native-default | 15.9 | 1.44 | 1.98 | 15.9 | 114 | 430 | 910 | 17.9 | 129 | 503 | 1033 | 10.0× (vs Chrome TS) |
| bench50 | node | ts-full | 152 | 51.3 | 237 | 703 | 2064 | 5492 | 10355 | 870 | 2907 | 8296 | 15526 | not comparable |
| bench50 | node | ts-reduced | 124 | 70.0 | 186 | 489 | 1581 | 4413 | 8416 | 619 | 2290 | 7039 | 12643 | 1× |
| bench50 | node | wasm | 20.8 | 2.03 | 2.75 | 21.7 | 141 | 558 | 1189 | 25.1 | 192 | 650 | 1378 | 11.2× |
| bench50 | node | wasm-opt | 19.9 | 1.67 | 2.75 | 20.9 | 136 | 549 | 1181 | 24.3 | 157 | 623 | 1331 | 11.7× |
| bench50 | node | wasm-simd | 20.0 | 1.52 | 2.41 | 21.5 | 137 | 539 | 1160 | 23.9 | 161 | 668 | 1328 | 11.5× |
| bench50 | chrome-worker | ts-full | 122 | 44.2 | 186 | 490 | 1509 | 4183 | 8290 | 588 | 2138 | 6543 | 12072 | not comparable |
| bench50 | chrome-worker | ts-reduced | 101 | 27.9 | 147 | 360 | 1207 | 3350 | 6561 | 456 | 1650 | 4899 | 9530 | 1× |
| bench50 | chrome-worker | ts-reduced | 97.7 | 28.6 | 149 | 355 | 1174 | 3368 | 6486 | 436 | 1643 | 4916 | 9404 | 1× |
| bench50 | chrome-worker | ts-reduced | 98.6 | 28.2 | 142 | 346 | 1137 | 3345 | 6343 | 412 | 1609 | 4801 | 9532 | 1× |
| bench50 | chrome-worker | wasm | 19.2 | 1.87 | 2.34 | 20.2 | 131 | 517 | 1156 | 23.1 | 172 | 599 | 1292 | 8.7× |
| bench50 | chrome-worker | wasm | 19.0 | 1.80 | 2.41 | 20.1 | 129 | 520 | 1112 | 24.4 | 162 | 587 | 1259 | 8.8× |
| bench50 | chrome-worker | wasm | 19.1 | 1.86 | 2.35 | 20.2 | 130 | 521 | 1159 | 23.3 | 151 | 603 | 1305 | 8.8× |
| bench50 | chrome-worker | wasm-opt | 19.3 | 1.89 | 2.34 | 20.4 | 139 | 520 | 1117 | 23.2 | 154 | 599 | 1274 | 8.2× |
| bench50 | chrome-worker | wasm-simd | 18.9 | 1.66 | 2.10 | 19.9 | 129 | 510 | 1118 | 22.6 | 158 | 584 | 1239 | 8.8× |
| bench50_fire | native | native-cpu | 26.4 | 2.14 | 2.21 | 25.4 | 181 | 735 | 1502 | 29.9 | 217 | 878 | 1780 | 12.0× (vs Chrome TS) |
| bench50_fire | native | native-default | 26.5 | 1.40 | 2.33 | 26.5 | 189 | 784 | 1590 | 30.7 | 226 | 916 | 1829 | 11.5× (vs Chrome TS) |
| bench50_fire | node | ts-full | 253 | 62.3 | 344 | 1080 | 3480 | 9205 | 18314 | 1448 | 4502 | 13158 | 27237 | not comparable |
| bench50_fire | node | ts-reduced | 230 | 80.0 | 292 | 841 | 2932 | 8249 | 15439 | 1119 | 4052 | 11820 | 21682 | 1× |
| bench50_fire | node | wasm | 37.3 | 3.45 | 3.48 | 35.7 | 247 | 1065 | 2224 | 41.7 | 296 | 1241 | 2507 | 11.9× |
| bench50_fire | node | wasm-opt | 36.4 | 2.89 | 3.42 | 36.0 | 238 | 1044 | 2160 | 43.9 | 302 | 1213 | 2579 | 12.3× |
| bench50_fire | node | wasm-simd | 36.4 | 2.67 | 2.93 | 34.7 | 243 | 1046 | 2128 | 40.8 | 294 | 1205 | 2606 | 12.1× |
| bench50_fire | chrome-worker | ts-full | 209 | 36.9 | 267 | 761 | 2399 | 7325 | 13486 | 979 | 3281 | 10210 | 20232 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 180 | 31.3 | 223 | 587 | 2018 | 6031 | 11297 | 781 | 2704 | 8030 | 15718 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 182 | 28.7 | 225 | 601 | 1935 | 6211 | 11592 | 717 | 2676 | 8486 | 15755 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 177 | 29.8 | 221 | 610 | 2172 | 6135 | 11898 | 758 | 2624 | 8185 | 17142 | 1× |
| bench50_fire | chrome-worker | wasm | 34.6 | 2.39 | 2.84 | 34.1 | 232 | 1001 | 2041 | 41.5 | 274 | 1188 | 2388 | 9.4× |
| bench50_fire | chrome-worker | wasm | 34.9 | 2.40 | 2.92 | 34.0 | 234 | 1013 | 2055 | 40.1 | 277 | 1176 | 2387 | 9.3× |
| bench50_fire | chrome-worker | wasm | 34.7 | 2.41 | 2.96 | 35.0 | 234 | 1010 | 2053 | 42.3 | 282 | 1165 | 2367 | 9.3× |
| bench50_fire | chrome-worker | wasm-opt | 35.0 | 2.40 | 2.95 | 34.0 | 234 | 1009 | 2062 | 40.3 | 280 | 1173 | 2395 | 9.3× |
| bench50_fire | chrome-worker | wasm-simd | 34.0 | 2.17 | 2.50 | 33.3 | 229 | 990 | 2051 | 39.0 | 272 | 1154 | 2349 | 9.5× |
| bench200 | native | native-cpu | 85.0 | 5.96 | 8.38 | 106 | 699 | 2516 | 5057 | 124 | 843 | 3047 | 6103 | 9.5× (vs Chrome TS) |
| bench200 | native | native-default | 86.1 | 6.92 | 8.27 | 111 | 709 | 2602 | 5135 | 130 | 866 | 3168 | 6233 | 9.4× (vs Chrome TS) |
| bench200 | node | ts-full | 926 | 273 | 1150 | 4941 | 13117 | 35420 | 61072 | 6151 | 18402 | 48168 | 93101 | not comparable |
| bench200 | node | ts-reduced | 783 | 235 | 987 | 3763 | 10045 | 29162 | 49581 | 5180 | 14135 | 39174 | 73516 | 1× |
| bench200 | node | wasm | 114 | 11.3 | 12.1 | 153 | 985 | 3553 | 6853 | 176 | 1156 | 4129 | 8102 | 10.2× |
| bench200 | node | wasm-opt | 113 | 10.9 | 11.6 | 151 | 963 | 3412 | 6678 | 173 | 1131 | 4051 | 7964 | 10.4× |
| bench200 | node | wasm-simd | 113 | 11.0 | 10.8 | 147 | 951 | 3472 | 6668 | 170 | 1122 | 4048 | 8074 | 10.6× |
| bench200 | chrome-worker | ts-full | 664 | 201 | 836 | 2951 | 8190 | 23232 | 42902 | 3630 | 10815 | 31916 | 60472 | not comparable |
| bench200 | chrome-worker | ts-reduced | 570 | 152 | 691 | 2381 | 7021 | 19040 | 35884 | 2757 | 9076 | 25881 | 49418 | 1× |
| bench200 | chrome-worker | ts-reduced | 580 | 153 | 676 | 2260 | 6601 | 19335 | 36312 | 2800 | 9369 | 26091 | 49869 | 1× |
| bench200 | chrome-worker | ts-reduced | 568 | 141 | 693 | 2291 | 6655 | 20710 | 36165 | 2884 | 9283 | 29290 | 53040 | 1× |
| bench200 | chrome-worker | wasm | 109 | 6.22 | 10.1 | 146 | 917 | 3431 | 6517 | 166 | 1093 | 3972 | 7681 | 7.3× |
| bench200 | chrome-worker | wasm | 110 | 6.19 | 10.6 | 152 | 920 | 3386 | 6513 | 170 | 1091 | 3996 | 7746 | 7.2× |
| bench200 | chrome-worker | wasm | 111 | 6.22 | 10.2 | 146 | 913 | 3282 | 6506 | 168 | 1080 | 3906 | 7831 | 7.3× |
| bench200 | chrome-worker | wasm-opt | 111 | 6.39 | 10.3 | 144 | 938 | 3277 | 6557 | 166 | 1085 | 3900 | 7662 | 7.1× |
| bench200 | chrome-worker | wasm-simd | 108 | 5.75 | 9.50 | 145 | 905 | 3309 | 6419 | 165 | 1067 | 3830 | 7507 | 7.4× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.04 | 0.38 | 0.66 |
| bench10 | wasm | 0.04 | 0.38 | 0.61 |
| bench10 | wasm | 0.03 | 0.37 | 0.50 |
| bench10 | wasm-opt | 0.03 | 0.38 | 0.69 |
| bench10 | wasm-simd | 0.03 | 0.49 | 0.63 |
| bench50 | wasm | 0.04 | 1.31 | 2.71 |
| bench50 | wasm | 0.04 | 1.32 | 2.11 |
| bench50 | wasm | 0.03 | 1.30 | 1.81 |
| bench50 | wasm-opt | 0.03 | 1.31 | 2.15 |
| bench50 | wasm-simd | 0.03 | 1.28 | 2.09 |
| bench50_fire | wasm | 0.04 | 2.07 | 2.21 |
| bench50_fire | wasm | 0.04 | 2.06 | 2.19 |
| bench50_fire | wasm | 0.03 | 2.30 | 2.54 |
| bench50_fire | wasm-opt | 0.03 | 2.43 | 2.60 |
| bench50_fire | wasm-simd | 0.03 | 2.25 | 3.85 |
| bench200 | wasm | 0.04 | 6.86 | 1.93 |
| bench200 | wasm | 0.03 | 6.66 | 4.25 |
| bench200 | wasm | 0.03 | 6.24 | 7.50 |
| bench200 | wasm-opt | 0.03 | 6.98 | 7.18 |
| bench200 | wasm-simd | 0.03 | 6.61 | 6.92 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 48 | 39.4 | 1.38 | 2.6% |
| bench10 | chrome-worker | ts-full | resim_k8 | 25 | 44.9 | 2.19 | 5.5% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 42 | 96.3 | 2.68 | 8.3% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 56 | 100.0 | 2.39 | 6.7% |
| bench10 | chrome-worker | ts-reduced | step | 55 | 48.9 | 2.12 | 3.3% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 34.3 | 3.12 | 5.5% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 32 | 58.3 | 2.29 | 7.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 62 | 113.7 | 4.03 | 7.6% |
| bench10 | chrome-worker | ts-reduced | step | 54 | 50.4 | 1.36 | 3.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 20 | 28.9 | 1.71 | 5.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 64.4 | 2.25 | 8.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 62 | 100.0 | 1.94 | 6.7% |
| bench10 | chrome-worker | ts-reduced | step | 56 | 51.3 | 2.26 | 3.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 33.5 | 4.05 | 5.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 67.3 | 2.65 | 8.3% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 63 | 100.6 | 1.99 | 6.7% |
| bench10 | node | ts-full | step | 140 | 70.1 | 2.01 | 4.7% |
| bench10 | node | ts-full | resim_k8 | 99 | 93.6 | 1.95 | 8.1% |
| bench10 | node | ts-full | rollback_k8 | 133 | 221.1 | 4.37 | 14.7% |
| bench10 | node | ts-full | rollback_k30 | 141 | 187.1 | 2.08 | 12.5% |
| bench10 | node | ts-reduced | step | 149 | 88.3 | 3.77 | 5.9% |
| bench10 | node | ts-reduced | resim_k8 | 80 | 80.3 | 4.74 | 9.3% |
| bench10 | node | ts-reduced | rollback_k8 | 136 | 198.5 | 4.33 | 14.5% |
| bench10 | node | ts-reduced | rollback_k30 | 162 | 198.6 | 1.73 | 13.2% |
| bench50 | chrome-worker | ts-full | step | 8 | 6.1 | 0.80 | 2.4% |
| bench50 | chrome-worker | ts-full | resim_k8 | 42 | 77.0 | 2.20 | 5.1% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 48 | 121.5 | 4.25 | 8.1% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 50 | 114.4 | 4.39 | 7.6% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 5.8 | 0.91 | 2.8% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 46 | 86.2 | 8.20 | 5.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 56 | 137.2 | 2.88 | 9.1% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 59 | 124.3 | 2.70 | 8.3% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 5.0 | 0.75 | 2.5% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 48 | 74.8 | 2.52 | 5.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 56 | 133.0 | 3.37 | 8.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 59 | 118.7 | 3.00 | 7.9% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 7.0 | 1.09 | 3.5% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 47 | 78.7 | 2.06 | 5.2% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 55 | 135.0 | 7.31 | 9.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 59 | 124.7 | 4.85 | 8.3% |
| bench50 | node | ts-full | step | 28 | 13.1 | 0.65 | 4.2% |
| bench50 | node | ts-full | resim_k8 | 121 | 160.7 | 3.06 | 10.7% |
| bench50 | node | ts-full | rollback_k8 | 132 | 187.0 | 2.14 | 12.4% |
| bench50 | node | ts-full | rollback_k30 | 142 | 179.1 | 3.27 | 11.8% |
| bench50 | node | ts-reduced | step | 26 | 12.0 | 0.63 | 4.8% |
| bench50 | node | ts-reduced | resim_k8 | 137 | 139.8 | 2.11 | 9.3% |
| bench50 | node | ts-reduced | rollback_k8 | 143 | 186.2 | 3.64 | 12.4% |
| bench50 | node | ts-reduced | rollback_k30 | 148 | 203.1 | 4.58 | 13.5% |
| bench50_fire | chrome-worker | ts-full | step | 14 | 15.3 | 2.31 | 3.6% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 40 | 78.4 | 3.50 | 5.2% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 48 | 115.1 | 3.38 | 7.7% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 50 | 113.6 | 4.11 | 7.5% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 14.8 | 1.48 | 4.0% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 75.5 | 4.77 | 5.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 52 | 117.4 | 2.97 | 7.8% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 56 | 107.0 | 2.50 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 16.7 | 1.62 | 4.5% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 45 | 70.8 | 2.70 | 4.7% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 51 | 119.3 | 2.97 | 7.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 54 | 118.3 | 4.65 | 7.9% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 10.6 | 1.13 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 128.8 | 46.30 | 8.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 116.4 | 2.68 | 7.7% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 54 | 117.1 | 2.70 | 7.8% |
| bench50_fire | node | ts-full | step | 48 | 24.4 | 0.68 | 4.7% |
| bench50_fire | node | ts-full | resim_k8 | 113 | 210.5 | 2.62 | 14.0% |
| bench50_fire | node | ts-full | rollback_k8 | 128 | 239.1 | 4.41 | 15.8% |
| bench50_fire | node | ts-full | rollback_k30 | 143 | 189.4 | 3.01 | 12.5% |
| bench50_fire | node | ts-reduced | step | 45 | 41.8 | 8.36 | 8.9% |
| bench50_fire | node | ts-reduced | resim_k8 | 117 | 181.5 | 3.43 | 12.1% |
| bench50_fire | node | ts-reduced | rollback_k8 | 122 | 243.7 | 8.71 | 16.2% |
| bench50_fire | node | ts-reduced | rollback_k30 | 138 | 219.6 | 9.57 | 14.5% |
| bench200 | chrome-worker | ts-full | step | 42 | 40.6 | 2.30 | 3.0% |
| bench200 | chrome-worker | ts-full | resim_k8 | 42 | 80.5 | 2.64 | 5.4% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 47 | 134.5 | 3.23 | 9.0% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 77 | 168.9 | 3.76 | 7.3% |
| bench200 | chrome-worker | ts-reduced | step | 39 | 41.4 | 3.44 | 3.6% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 43 | 86.8 | 6.93 | 5.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 50 | 129.6 | 5.34 | 8.6% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 67 | 139.0 | 4.80 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 40 | 41.4 | 2.90 | 3.5% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 45 | 75.9 | 2.34 | 5.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 51 | 154.5 | 24.59 | 10.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 68 | 134.9 | 3.97 | 7.1% |
| bench200 | chrome-worker | ts-reduced | step | 39 | 41.5 | 1.35 | 3.6% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 46 | 78.4 | 2.29 | 5.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 50 | 152.5 | 3.90 | 10.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 69 | 239.2 | 25.74 | 11.4% |
| bench200 | node | ts-full | step | 131 | 98.0 | 3.03 | 6.5% |
| bench200 | node | ts-full | resim_k8 | 120 | 248.3 | 3.25 | 16.3% |
| bench200 | node | ts-full | rollback_k8 | 117 | 324.2 | 4.04 | 21.5% |
| bench200 | node | ts-full | rollback_k30 | 294 | 570.0 | 7.15 | 16.7% |
| bench200 | node | ts-reduced | step | 140 | 184.3 | 32.18 | 12.3% |
| bench200 | node | ts-reduced | resim_k8 | 131 | 211.4 | 2.42 | 14.0% |
| bench200 | node | ts-reduced | rollback_k8 | 129 | 294.2 | 6.39 | 19.6% |
| bench200 | node | ts-reduced | rollback_k30 | 261 | 463.1 | 7.85 | 16.7% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- **DISAGREES** bench10: rollbackTo 641 µs (p99 2837) vs rollback_k8 533 µs (20%)
- bench200: rollbackTo 14309 µs (p99 25847) vs rollback_k8 14135 µs (1%)
- bench50: rollbackTo 2512 µs (p99 5805) vs rollback_k8 2290 µs (10%)
- bench50_fire: rollbackTo 3780 µs (p99 8057) vs rollback_k8 4052 µs (-7%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 535.7 KiB | 188.2 KiB | 149.9 KiB |
| wasm-simd | 640.4 KiB | 203.2 KiB | 160.9 KiB |
| wasm | 646.6 KiB | 203.8 KiB | 160.8 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 8.3 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 8.8 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 6.3 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 6.4 | true | 8 |

## Parity

- [native native-default bench10] PARITY OK: 601 ticks identical
- [native native-cpu bench10] PARITY OK: 601 ticks identical
- [node ts-reduced bench10] PARITY OK: 601 ticks identical
- [node wasm bench10] PARITY OK: 601 ticks identical
- [node wasm-simd bench10] PARITY OK: 601 ticks identical
- [node wasm-opt bench10] PARITY OK: 601 ticks identical
- [native native-default bench200] PARITY OK: 601 ticks identical
- [native native-cpu bench200] PARITY OK: 601 ticks identical
- [node ts-reduced bench200] PARITY OK: 601 ticks identical
- [node wasm bench200] PARITY OK: 601 ticks identical
- [node wasm-simd bench200] PARITY OK: 601 ticks identical
- [node wasm-opt bench200] PARITY OK: 601 ticks identical
- [native native-default bench50_fire] PARITY OK: 601 ticks identical
- [native native-cpu bench50_fire] PARITY OK: 601 ticks identical
- [node ts-reduced bench50_fire] PARITY OK: 601 ticks identical
- [node wasm bench50_fire] PARITY OK: 601 ticks identical
- [node wasm-simd bench50_fire] PARITY OK: 601 ticks identical
- [node wasm-opt bench50_fire] PARITY OK: 601 ticks identical
- [native native-default bench50] PARITY OK: 601 ticks identical
- [native native-cpu bench50] PARITY OK: 601 ticks identical
- [node ts-reduced bench50] PARITY OK: 601 ticks identical
- [node wasm bench50] PARITY OK: 601 ticks identical
- [node wasm-simd bench50] PARITY OK: 601 ticks identical
- [node wasm-opt bench50] PARITY OK: 601 ticks identical
- [chrome ts-reduced bench10] PARITY OK: 601 ticks identical
- [chrome wasm bench10] PARITY OK: 601 ticks identical
- [chrome wasm-simd bench10] PARITY OK: 601 ticks identical
- [chrome wasm-opt bench10] PARITY OK: 601 ticks identical
- [chrome ts-reduced bench200] PARITY OK: 601 ticks identical
- [chrome wasm bench200] PARITY OK: 601 ticks identical
- [chrome wasm-simd bench200] PARITY OK: 601 ticks identical
- [chrome wasm-opt bench200] PARITY OK: 601 ticks identical
- [chrome ts-reduced bench50_fire] PARITY OK: 601 ticks identical
- [chrome wasm bench50_fire] PARITY OK: 601 ticks identical
- [chrome wasm-simd bench50_fire] PARITY OK: 601 ticks identical
- [chrome wasm-opt bench50_fire] PARITY OK: 601 ticks identical
- [chrome ts-reduced bench50] PARITY OK: 601 ticks identical
- [chrome wasm bench50] PARITY OK: 601 ticks identical
- [chrome wasm-simd bench50] PARITY OK: 601 ticks identical
- [chrome wasm-opt bench50] PARITY OK: 601 ticks identical
- in-bench rollback checks (state after the last timed resim = straight run): all ok (640 checks)
