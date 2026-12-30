# Rust-core benchmark (ship stage)

2026-12-24T01:37:23.088Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 4.40 3.46 2.72 · after 4.25 2.44 2.14
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git d01ee96036
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 118 (225) | 5.21 (7.04) | **22.7× [22.7–23.6]** | 105 (180) | 4.31 (6.18) | 23.4× [22.8–24.3] | 5.06 (23.4×) |
| bench10 | 8 | 400 (2620) | 26.2 (33.7) | **15.3× [14.9–16.1]** | 273 (375) | 19.0 (24.5) | 14.4× [14.0–14.7] | 26.3 (15.2×) |
| bench10 | 30 | 1178 (3080) | 93.5 (121) | **13.2× [12.6–13.3]** | 845 (2240) | 66.4 (86.5) | 12.7× [12.2–12.9] | 93.7 (12.6×) |
| bench10 | 60 | 2402 (4920) | 186 (240) | **12.7× [12.3–12.9]** | 1581 (3015) | 131 (170) | 12.1× [11.9–12.2] | 187 (12.8×) |
| bench50 | 1 | 537 (4380) | 18.8 (30.2) | **28.5× [27.1–36.9]** | 425 (3610) | 15.6 (24.5) | 27.5× [27.2–28.1] | 18.5 (29.0×) |
| bench50 | 8 | 1973 (5140) | 103 (174) | **19.6× [19.2–19.6]** | 1323 (3505) | 73.9 (124) | 18.6× [17.9–18.7] | 97.8 (20.2×) |
| bench50 | 30 | 5730 (10125) | 349 (460) | **16.5× [16.4–17.0]** | 4033 (7520) | 248 (330) | 15.4× [15.0–16.3] | 348 (16.5×) |
| bench50 | 60 | 10945 (14775) | 767 (1390) | **15.4× [14.3–15.9]** | 7269 (9725) | 521 (775) | 14.2× [13.9–14.7] | 716 (15.3×) |
| bench50_fire | 1 | 859 (4640) | 27.7 (54.1) | **30.7× [29.5–30.9]** | 676 (3995) | 22.3 (38.0) | 30.0× [26.7–30.3] | 26.9 (31.9×) |
| bench50_fire | 8 | 3036 (7650) | 146 (230) | **20.3× [20.1–20.7]** | 2132 (4590) | 109 (149) | 19.7× [19.6–19.9] | 159 (19.1×) |
| bench50_fire | 30 | 9590 (21210) | 577 (825) | **15.9× [15.3–16.6]** | 6518 (10645) | 414 (630) | 15.4× [15.0–15.8] | 562 (17.1×) |
| bench50_fire | 60 | 17931 (39880) | 1158 (1500) | **15.0× [14.2–15.5]** | 12402 (17365) | 898 (1410) | 13.8× [13.8–14.1] | 1186 (15.1×) |
| bench110 | 1 | 1887 (6355) | 56.8 (94.0) | **31.2× [30.1–33.2]** | 1469 (5420) | 46.8 (82.5) | 31.2× [29.6–31.4] | 56.9 (33.2×) |
| bench110 | 8 | 6680 (9775) | 300 (375) | **20.4× [19.6–22.3]** | 4345 (7040) | 219 (285) | 19.1× [18.9–19.8] | 300 (22.2×) |
| bench110 | 30 | 17456 (19990) | 1058 (1220) | **16.9× [16.5–17.5]** | 12019 (14070) | 763 (895) | 15.9× [15.7–16.6] | 1077 (16.2×) |
| bench110 | 60 | 34955 (63815) | 2186 (2775) | **15.9× [15.4–16.0]** | 23397 (34035) | 1601 (2455) | 14.6× [14.6–14.7] | 2184 (16.0×) |
| bench200 | 1 | 3738 (9185) | 100 (190) | **31.4× [31.3–37.2]** | 2643 (7685) | 86.2 (183) | 30.7× [30.6–32.3] | 99.4 (37.6×) |
| bench200 | 8 | 10432 (20265) | 537 (845) | **19.4× [19.4–19.4]** | 7979 (15820) | 399 (570) | 19.1× [18.2–20.0] | 528 (19.8×) |
| bench200 | 30 | 30709 (62330) | 1840 (2220) | **16.1× [15.9–16.7]** | 21216 (25740) | 1380 (1655) | 15.6× [15.4–15.8] | 1851 (16.6×) |
| bench200 | 60 | 57690 (73180) | 3611 (4520) | **16.0× [15.1–16.2]** | 40687 (70805) | 2753 (3985) | 14.7× [14.6–14.8] | 3623 (15.9×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 22.7× clears · K=8 15.3× clears · K=30 13.2× clears · K=60 12.7× clears
- bench50: K=1 28.5× clears · K=8 19.6× clears · K=30 16.5× clears · K=60 15.4× clears
- bench50_fire: K=1 30.7× clears · K=8 20.3× clears · K=30 15.9× clears · K=60 15.0× clears
- bench110: K=1 31.2× clears · K=8 20.4× clears · K=30 16.9× clears · K=60 15.9× clears
- bench200: K=1 31.4× clears · K=8 19.4× clears · K=30 16.1× clears · K=60 16.0× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 20 MiB / TS 26 MiB · bench50 wasm 20 MiB / TS 58 MiB · bench50_fire wasm 20 MiB / TS 84 MiB · bench110 wasm 34 MiB / TS 140 MiB · bench200 wasm 48 MiB / TS 199 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 1.67 | 0.71 | 0.88 | 2.59 | 14.0 | 47.7 | 94.8 | 3.34 | 19.0 | 70.8 | 137 | 19.5× (vs Chrome TS) |
| bench10 | native | native-default | 1.71 | 0.36 | 0.92 | 2.67 | 13.8 | 49.1 | 97.4 | 3.38 | 19.5 | 70.6 | 141 | 19.7× (vs Chrome TS) |
| bench10 | node | ts-full | 35.0 | 18.9 | 53.9 | 176 | 443 | 1255 | 2368 | 207 | 661 | 1969 | 3766 | not comparable |
| bench10 | node | ts-reduced | 28.8 | 20.2 | 47.0 | 145 | 370 | 1041 | 2004 | 179 | 577 | 1709 | 3325 | 1× |
| bench10 | node | wasm | 2.43 | 0.50 | 1.31 | 4.41 | 19.7 | 68.3 | 137 | 5.34 | 26.9 | 95.5 | 190 | 18.8× |
| bench10 | node | wasm-opt | 2.45 | 0.86 | 1.32 | 4.42 | 20.3 | 68.5 | 137 | 5.35 | 27.5 | 95.7 | 190 | 18.2× |
| bench10 | node | wasm-simd | 2.43 | 0.87 | 1.23 | 4.29 | 19.9 | 68.7 | 138 | 5.23 | 27.7 | 97.8 | 193 | 18.6× |
| bench10 | chrome-worker | ts-full | 26.7 | 9.36 | 42.9 | 117 | 343 | 939 | 1806 | 144 | 473 | 1384 | 2655 | not comparable |
| bench10 | chrome-worker | ts-reduced | 29.3 | 11.0 | 37.7 | 104 | 284 | 878 | 1661 | 124 | 435 | 1261 | 2478 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.0 | 6.08 | 36.1 | 98.9 | 273 | 811 | 1587 | 123 | 395 | 1237 | 2285 | 1× |
| bench10 | chrome-worker | ts-reduced | 24.2 | 6.55 | 36.9 | 105 | 273 | 845 | 1581 | 118 | 400 | 1178 | 2402 | 1× |
| bench10 | chrome-worker | wasm | 2.41 | 0.95 | 1.28 | 4.45 | 19.4 | 68.3 | 136 | 5.45 | 27.0 | 94.9 | 195 | 14.1× |
| bench10 | chrome-worker | wasm | 2.41 | 0.65 | 1.25 | 4.34 | 19.5 | 66.5 | 133 | 5.21 | 26.6 | 93.7 | 186 | 14.0× |
| bench10 | chrome-worker | wasm | 2.32 | 0.66 | 1.24 | 4.31 | 19.0 | 66.4 | 131 | 5.21 | 26.2 | 93.5 | 186 | 14.4× |
| bench10 | chrome-worker | wasm-opt | 2.37 | 0.86 | 1.28 | 4.38 | 19.3 | 66.7 | 133 | 5.28 | 26.7 | 94.6 | 190 | 14.2× |
| bench10 | chrome-worker | wasm-simd | 2.37 | 0.80 | 1.17 | 4.31 | 19.1 | 66.4 | 132 | 5.06 | 26.3 | 93.7 | 187 | 14.3× |
| bench50 | native | native-cpu | 7.55 | 2.44 | 4.04 | 10.3 | 53.9 | 189 | 384 | 12.8 | 73.8 | 265 | 543 | 24.6× (vs Chrome TS) |
| bench50 | native | native-default | 7.83 | 1.93 | 4.28 | 10.6 | 56.8 | 194 | 401 | 13.2 | 75.4 | 274 | 559 | 23.3× (vs Chrome TS) |
| bench50 | node | ts-full | 152 | 51.8 | 231 | 708 | 2084 | 5500 | 10184 | 877 | 2853 | 8245 | 15650 | not comparable |
| bench50 | node | ts-reduced | 143 | 49.1 | 206 | 588 | 1846 | 4959 | 10192 | 737 | 2669 | 8016 | 14679 | 1× |
| bench50 | node | wasm | 9.40 | 3.10 | 5.98 | 15.4 | 74.7 | 251 | 519 | 18.7 | 98.6 | 350 | 715 | 24.7× |
| bench50 | node | wasm-opt | 9.50 | 2.84 | 5.90 | 15.4 | 72.8 | 252 | 518 | 18.6 | 97.5 | 354 | 721 | 25.4× |
| bench50 | node | wasm-simd | 9.44 | 3.25 | 5.64 | 15.2 | 73.0 | 254 | 521 | 19.0 | 99.1 | 364 | 740 | 25.3× |
| bench50 | chrome-worker | ts-full | 126 | 43.6 | 169 | 487 | 1493 | 4279 | 7983 | 587 | 2087 | 6269 | 12014 | not comparable |
| bench50 | chrome-worker | ts-reduced | 114 | 38.1 | 161 | 436 | 1338 | 3838 | 7260 | 509 | 1927 | 5749 | 10961 | 1× |
| bench50 | chrome-worker | ts-reduced | 115 | 39.1 | 176 | 423 | 1337 | 3915 | 7528 | 697 | 1914 | 5945 | 11384 | 1× |
| bench50 | chrome-worker | ts-reduced | 114 | 36.1 | 162 | 425 | 1323 | 4033 | 7269 | 537 | 1973 | 5730 | 10945 | 1× |
| bench50 | chrome-worker | wasm | 9.27 | 3.18 | 5.78 | 15.5 | 72.0 | 248 | 512 | 18.8 | 98.3 | 349 | 714 | 18.4× |
| bench50 | chrome-worker | wasm | 9.44 | 3.82 | 5.75 | 15.3 | 71.7 | 262 | 512 | 18.9 | 97.8 | 351 | 714 | 18.5× |
| bench50 | chrome-worker | wasm | 9.44 | 2.40 | 5.67 | 15.6 | 73.9 | 248 | 521 | 18.8 | 103 | 349 | 767 | 17.9× |
| bench50 | chrome-worker | wasm-opt | 9.81 | 3.31 | 5.67 | 16.0 | 72.5 | 252 | 542 | 20.0 | 98.8 | 366 | 722 | 18.3× |
| bench50 | chrome-worker | wasm-simd | 9.35 | 2.33 | 5.52 | 15.3 | 72.2 | 251 | 515 | 18.5 | 97.8 | 348 | 716 | 18.3× |
| bench50_fire | native | native-cpu | 11.9 | 2.50 | 5.34 | 15.0 | 79.7 | 298 | 621 | 18.5 | 108 | 406 | 832 | 26.8× (vs Chrome TS) |
| bench50_fire | native | native-default | 11.1 | 3.84 | 5.69 | 15.3 | 83.0 | 303 | 633 | 18.8 | 110 | 428 | 870 | 25.7× (vs Chrome TS) |
| bench50_fire | node | ts-full | 253 | 63.0 | 333 | 1173 | 3541 | 9343 | 17377 | 1550 | 4438 | 13517 | 25781 | not comparable |
| bench50_fire | node | ts-reduced | 244 | 62.1 | 321 | 979 | 3146 | 8478 | 16734 | 1449 | 4434 | 12201 | 23042 | 1× |
| bench50_fire | node | wasm | 16.0 | 4.25 | 7.55 | 22.4 | 111 | 437 | 903 | 26.7 | 148 | 571 | 1183 | 28.2× |
| bench50_fire | node | wasm-opt | 16.1 | 4.28 | 7.44 | 23.2 | 112 | 434 | 915 | 27.1 | 149 | 585 | 1188 | 28.1× |
| bench50_fire | node | wasm-simd | 16.3 | 4.43 | 7.21 | 22.2 | 111 | 435 | 900 | 26.7 | 150 | 576 | 1260 | 28.4× |
| bench50_fire | chrome-worker | ts-full | 209 | 36.6 | 271 | 771 | 2543 | 7123 | 13230 | 1023 | 3228 | 9667 | 19002 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 194 | 36.2 | 232 | 681 | 2152 | 6569 | 12408 | 840 | 2942 | 9085 | 17338 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 192 | 33.8 | 235 | 664 | 2144 | 6315 | 12072 | 852 | 2920 | 8773 | 16960 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 190 | 34.2 | 241 | 676 | 2132 | 6518 | 12402 | 859 | 3036 | 9590 | 17931 | 1× |
| bench50_fire | chrome-worker | wasm | 15.4 | 4.94 | 7.21 | 22.7 | 108 | 426 | 878 | 28.5 | 145 | 573 | 1153 | 19.7× |
| bench50_fire | chrome-worker | wasm | 15.6 | 4.26 | 7.16 | 24.8 | 109 | 420 | 873 | 27.7 | 145 | 575 | 1192 | 19.6× |
| bench50_fire | chrome-worker | wasm | 15.4 | 4.29 | 7.13 | 22.3 | 109 | 414 | 898 | 27.7 | 146 | 577 | 1158 | 19.6× |
| bench50_fire | chrome-worker | wasm-opt | 15.8 | 5.10 | 7.11 | 22.7 | 111 | 447 | 901 | 27.4 | 148 | 582 | 1180 | 19.2× |
| bench50_fire | chrome-worker | wasm-simd | 15.3 | 4.16 | 6.72 | 22.1 | 113 | 420 | 892 | 26.9 | 159 | 562 | 1186 | 18.9× |
| bench110 | native | native-cpu | 19.9 | 7.21 | 10.7 | 31.7 | 174 | 568 | 1165 | 39.1 | 237 | 791 | 1595 | 25.0× (vs Chrome TS) |
| bench110 | native | native-default | 20.7 | 7.15 | 11.4 | 32.4 | 178 | 583 | 1195 | 41.9 | 222 | 805 | 1637 | 24.4× (vs Chrome TS) |
| bench110 | node | ts-full | 511 | 165 | 695 | 2662 | 7123 | 19176 | 33322 | 3158 | 10258 | 26535 | 51104 | not comparable |
| bench110 | node | ts-reduced | 477 | 146 | 642 | 2251 | 6312 | 16603 | 30455 | 3099 | 9278 | 24754 | 48006 | 1× |
| bench110 | node | wasm | 26.7 | 7.13 | 15.4 | 48.6 | 221 | 804 | 1678 | 58.8 | 294 | 1099 | 2140 | 28.5× |
| bench110 | node | wasm-opt | 26.5 | 7.28 | 15.3 | 46.0 | 221 | 781 | 1584 | 55.4 | 294 | 1065 | 2123 | 28.6× |
| bench110 | node | wasm-simd | 26.3 | 9.12 | 14.4 | 45.6 | 221 | 800 | 1562 | 55.8 | 312 | 1069 | 2201 | 28.5× |
| bench110 | chrome-worker | ts-full | 398 | 102 | 487 | 1671 | 4616 | 13163 | 24618 | 2060 | 6475 | 18808 | 35134 | not comparable |
| bench110 | chrome-worker | ts-reduced | 368 | 112 | 447 | 1500 | 4176 | 12812 | 22737 | 1785 | 6008 | 17998 | 33055 | 1× |
| bench110 | chrome-worker | ts-reduced | 351 | 98.8 | 461 | 1436 | 4162 | 12196 | 22892 | 1789 | 5776 | 18619 | 33784 | 1× |
| bench110 | chrome-worker | ts-reduced | 350 | 97.0 | 458 | 1469 | 4345 | 12019 | 23397 | 1887 | 6680 | 17456 | 34955 | 1× |
| bench110 | chrome-worker | wasm | 26.3 | 7.31 | 14.8 | 48.1 | 219 | 771 | 1555 | 57.2 | 295 | 1068 | 2143 | 19.8× |
| bench110 | chrome-worker | wasm | 25.9 | 7.26 | 14.7 | 48.5 | 220 | 767 | 1556 | 59.4 | 295 | 1067 | 2119 | 19.8× |
| bench110 | chrome-worker | wasm | 25.9 | 7.33 | 14.7 | 46.8 | 219 | 763 | 1601 | 56.8 | 300 | 1058 | 2186 | 19.8× |
| bench110 | chrome-worker | wasm-opt | 27.3 | 9.99 | 15.3 | 48.1 | 222 | 827 | 1580 | 58.3 | 300 | 1168 | 2240 | 19.6× |
| bench110 | chrome-worker | wasm-simd | 26.1 | 7.24 | 13.8 | 47.2 | 222 | 773 | 1586 | 56.9 | 300 | 1077 | 2184 | 19.6× |
| bench200 | native | native-cpu | 34.3 | 7.98 | 17.4 | 59.0 | 297 | 1024 | 2040 | 70.5 | 392 | 1423 | 2794 | 26.9× (vs Chrome TS) |
| bench200 | native | native-default | 35.7 | 8.28 | 18.3 | 61.2 | 305 | 1082 | 2102 | 72.0 | 399 | 1415 | 2789 | 26.2× (vs Chrome TS) |
| bench200 | node | ts-full | 930 | 283 | 1126 | 5246 | 12691 | 35219 | 63286 | 6426 | 17935 | 49126 | 95223 | not comparable |
| bench200 | node | ts-reduced | 826 | 271 | 1044 | 4395 | 11513 | 30616 | 55922 | 5778 | 18025 | 45556 | 86420 | 1× |
| bench200 | node | wasm | 47.2 | 13.9 | 25.4 | 85.2 | 421 | 1416 | 2802 | 100 | 541 | 1862 | 3783 | 27.4× |
| bench200 | node | wasm-opt | 47.4 | 14.2 | 25.5 | 83.8 | 407 | 1415 | 2858 | 99.0 | 529 | 1874 | 3680 | 28.3× |
| bench200 | node | wasm-simd | 46.4 | 14.6 | 24.0 | 82.5 | 416 | 1397 | 2757 | 98.5 | 529 | 1868 | 3655 | 27.7× |
| bench200 | chrome-worker | ts-full | 655 | 191 | 805 | 2956 | 8818 | 23133 | 42013 | 3537 | 10738 | 31606 | 59575 | not comparable |
| bench200 | chrome-worker | ts-reduced | 620 | 181 | 724 | 2744 | 7665 | 21642 | 40195 | 3143 | 10077 | 29208 | 58563 | 1× |
| bench200 | chrome-worker | ts-reduced | 618 | 174 | 743 | 2608 | 7323 | 21856 | 39696 | 3180 | 10212 | 30031 | 55042 | 1× |
| bench200 | chrome-worker | ts-reduced | 600 | 174 | 749 | 2643 | 7979 | 21216 | 40687 | 3738 | 10432 | 30709 | 57690 | 1× |
| bench200 | chrome-worker | wasm | 45.7 | 15.0 | 24.1 | 84.9 | 402 | 1384 | 2733 | 100 | 520 | 1839 | 3613 | 19.9× |
| bench200 | chrome-worker | wasm | 45.6 | 14.7 | 24.1 | 85.1 | 401 | 1386 | 2728 | 101 | 526 | 1864 | 3644 | 19.9× |
| bench200 | chrome-worker | wasm | 45.7 | 14.7 | 23.9 | 86.2 | 399 | 1380 | 2753 | 100 | 537 | 1840 | 3611 | 20.0× |
| bench200 | chrome-worker | wasm-opt | 46.8 | 14.9 | 24.1 | 86.0 | 404 | 1455 | 2765 | 101 | 531 | 1865 | 3659 | 19.8× |
| bench200 | chrome-worker | wasm-simd | 46.7 | 15.6 | 22.7 | 84.2 | 402 | 1422 | 2732 | 99.4 | 528 | 1851 | 3623 | 19.8× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.03 | 0.39 | 0.86 |
| bench10 | wasm | 0.03 | 0.39 | 0.75 |
| bench10 | wasm | 0.04 | 0.39 | 0.69 |
| bench10 | wasm-opt | 0.03 | 0.39 | 0.69 |
| bench10 | wasm-simd | 0.03 | 0.38 | 0.70 |
| bench50 | wasm | 0.04 | 1.53 | 2.03 |
| bench50 | wasm | 0.04 | 1.42 | 1.93 |
| bench50 | wasm | 0.03 | 1.46 | 1.71 |
| bench50 | wasm-opt | 0.04 | 1.57 | 2.17 |
| bench50 | wasm-simd | 0.04 | 1.38 | 1.73 |
| bench50_fire | wasm | 0.04 | 2.74 | 2.19 |
| bench50_fire | wasm | 0.04 | 2.61 | 3.36 |
| bench50_fire | wasm | 0.04 | 2.33 | 3.33 |
| bench50_fire | wasm-opt | 0.04 | 2.19 | 2.12 |
| bench50_fire | wasm-simd | 0.03 | 2.16 | 2.31 |
| bench110 | wasm | 0.21 | 4.20 | 5.21 |
| bench110 | wasm | 0.22 | 3.97 | 5.37 |
| bench110 | wasm | 0.22 | 3.75 | 4.73 |
| bench110 | wasm-opt | 0.23 | 3.89 | 2.90 |
| bench110 | wasm-simd | 0.22 | 3.76 | 5.38 |
| bench200 | wasm | 0.04 | 7.11 | 6.71 |
| bench200 | wasm | 0.04 | 6.63 | 6.61 |
| bench200 | wasm | 0.04 | 5.96 | 6.31 |
| bench200 | wasm-opt | 0.04 | 6.28 | 5.67 |
| bench200 | wasm-simd | 0.03 | 5.91 | 5.08 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 48 | 40.0 | 2.15 | 2.7% |
| bench10 | chrome-worker | ts-full | resim_k8 | 23 | 54.2 | 4.88 | 6.5% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 39 | 99.5 | 6.51 | 8.8% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 55 | 104.0 | 2.28 | 6.9% |
| bench10 | chrome-worker | ts-reduced | step | 40 | 56.8 | 2.16 | 3.8% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 37.7 | 2.07 | 5.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 37 | 98.4 | 7.26 | 9.7% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 56 | 113.7 | 2.28 | 7.6% |
| bench10 | chrome-worker | ts-reduced | step | 52 | 44.5 | 1.23 | 3.0% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 33.2 | 1.89 | 5.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 39 | 82.5 | 2.77 | 8.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 57 | 103.1 | 3.40 | 6.9% |
| bench10 | chrome-worker | ts-reduced | step | 52 | 54.7 | 4.50 | 3.6% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 34.6 | 1.98 | 5.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 39 | 84.3 | 2.50 | 8.7% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 60 | 99.9 | 1.86 | 6.6% |
| bench10 | node | ts-full | step | 137 | 62.2 | 1.74 | 4.1% |
| bench10 | node | ts-full | resim_k8 | 96 | 92.1 | 1.81 | 8.2% |
| bench10 | node | ts-full | rollback_k8 | 141 | 204.3 | 1.79 | 13.6% |
| bench10 | node | ts-full | rollback_k30 | 138 | 163.4 | 1.89 | 10.9% |
| bench10 | node | ts-reduced | step | 151 | 71.4 | 2.18 | 4.8% |
| bench10 | node | ts-reduced | resim_k8 | 87 | 81.8 | 1.98 | 9.0% |
| bench10 | node | ts-reduced | rollback_k8 | 149 | 208.5 | 2.06 | 14.1% |
| bench10 | node | ts-reduced | rollback_k30 | 149 | 172.8 | 1.68 | 11.5% |
| bench50 | chrome-worker | ts-full | step | 8 | 6.7 | 1.08 | 2.6% |
| bench50 | chrome-worker | ts-full | resim_k8 | 42 | 77.4 | 2.68 | 5.1% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 50 | 133.2 | 3.43 | 8.8% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 52 | 109.6 | 2.63 | 7.3% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 6.0 | 0.79 | 2.6% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 44 | 72.9 | 2.76 | 4.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 50 | 119.4 | 2.88 | 7.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 55 | 120.6 | 2.78 | 8.0% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 6.4 | 1.01 | 2.7% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 45 | 73.6 | 2.59 | 4.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 54 | 131.6 | 5.13 | 8.8% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 52 | 113.0 | 3.05 | 7.5% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 7.4 | 1.14 | 3.2% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 44 | 84.8 | 2.17 | 5.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 49 | 134.7 | 6.39 | 9.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 54 | 133.4 | 6.64 | 8.9% |
| bench50 | node | ts-full | step | 28 | 14.0 | 0.64 | 4.5% |
| bench50 | node | ts-full | resim_k8 | 119 | 148.8 | 3.24 | 9.9% |
| bench50 | node | ts-full | rollback_k8 | 131 | 182.8 | 2.28 | 12.2% |
| bench50 | node | ts-full | rollback_k30 | 140 | 173.5 | 2.72 | 11.5% |
| bench50 | node | ts-reduced | step | 27 | 15.7 | 0.75 | 5.3% |
| bench50 | node | ts-reduced | resim_k8 | 126 | 139.0 | 2.91 | 9.2% |
| bench50 | node | ts-reduced | rollback_k8 | 137 | 189.1 | 3.39 | 12.6% |
| bench50 | node | ts-reduced | rollback_k30 | 141 | 197.6 | 4.71 | 13.1% |
| bench50_fire | chrome-worker | ts-full | step | 13 | 15.4 | 2.57 | 3.6% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 39 | 84.2 | 5.56 | 5.6% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 48 | 118.7 | 4.04 | 7.9% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 51 | 99.9 | 2.74 | 6.6% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 15.5 | 2.84 | 3.9% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 77.7 | 2.62 | 5.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 111.3 | 2.95 | 7.4% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 53 | 106.1 | 2.69 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | step | 13 | 13.8 | 1.21 | 3.5% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 75.9 | 2.65 | 5.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 118.3 | 3.49 | 7.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 55 | 106.6 | 2.51 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | step | 13 | 11.6 | 0.99 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 44 | 88.8 | 2.23 | 5.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 49 | 143.1 | 8.81 | 9.5% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 136.0 | 6.46 | 9.0% |
| bench50_fire | node | ts-full | step | 49 | 25.0 | 0.71 | 4.9% |
| bench50_fire | node | ts-full | resim_k8 | 112 | 195.4 | 3.04 | 12.9% |
| bench50_fire | node | ts-full | rollback_k8 | 130 | 189.8 | 3.11 | 12.6% |
| bench50_fire | node | ts-full | rollback_k30 | 138 | 191.7 | 3.45 | 12.7% |
| bench50_fire | node | ts-reduced | step | 46 | 34.6 | 3.40 | 7.0% |
| bench50_fire | node | ts-reduced | resim_k8 | 117 | 182.9 | 4.31 | 12.2% |
| bench50_fire | node | ts-reduced | rollback_k8 | 125 | 249.4 | 4.68 | 16.5% |
| bench50_fire | node | ts-reduced | rollback_k30 | 144 | 201.3 | 3.31 | 13.3% |
| bench110 | chrome-worker | ts-full | step | 24 | 35.6 | 4.69 | 4.4% |
| bench110 | chrome-worker | ts-full | resim_k8 | 41 | 74.7 | 2.27 | 5.0% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 46 | 130.0 | 4.96 | 8.6% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 50 | 103.5 | 2.83 | 6.9% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 35.0 | 6.88 | 4.7% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 43 | 75.3 | 1.96 | 5.0% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 48 | 132.5 | 4.17 | 8.8% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 51 | 127.0 | 4.16 | 8.3% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 24.7 | 1.44 | 3.5% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 43 | 74.9 | 1.89 | 5.0% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 129.7 | 4.27 | 8.6% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 50 | 120.9 | 5.10 | 8.0% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 25.5 | 1.40 | 3.6% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 41 | 93.4 | 6.50 | 6.2% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 213.4 | 63.21 | 13.6% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 53 | 122.1 | 2.69 | 8.0% |
| bench110 | node | ts-full | step | 88 | 80.6 | 3.60 | 7.8% |
| bench110 | node | ts-full | resim_k8 | 116 | 213.1 | 5.36 | 14.0% |
| bench110 | node | ts-full | rollback_k8 | 117 | 287.6 | 7.15 | 19.1% |
| bench110 | node | ts-full | rollback_k30 | 168 | 283.5 | 4.54 | 14.9% |
| bench110 | node | ts-reduced | step | 84 | 92.9 | 1.81 | 9.6% |
| bench110 | node | ts-reduced | resim_k8 | 121 | 201.1 | 2.32 | 13.3% |
| bench110 | node | ts-reduced | rollback_k8 | 122 | 273.6 | 7.91 | 18.2% |
| bench110 | node | ts-reduced | rollback_k30 | 160 | 247.1 | 5.09 | 14.1% |
| bench200 | chrome-worker | ts-full | step | 42 | 40.4 | 3.34 | 3.0% |
| bench200 | chrome-worker | ts-full | resim_k8 | 39 | 85.9 | 4.70 | 5.7% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 49 | 127.9 | 3.22 | 8.4% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 76 | 170.3 | 3.95 | 7.5% |
| bench200 | chrome-worker | ts-reduced | step | 41 | 47.0 | 3.48 | 3.7% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 43 | 87.1 | 5.49 | 5.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 50 | 130.7 | 3.60 | 8.7% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 74 | 163.4 | 4.24 | 7.7% |
| bench200 | chrome-worker | ts-reduced | step | 41 | 39.8 | 3.30 | 3.2% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 44 | 82.7 | 2.22 | 5.5% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 50 | 138.0 | 4.38 | 9.1% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 73 | 172.6 | 4.63 | 7.9% |
| bench200 | chrome-worker | ts-reduced | step | 41 | 42.4 | 1.42 | 3.5% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 41 | 91.9 | 5.68 | 6.1% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 138.8 | 6.77 | 9.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 74 | 241.0 | 24.48 | 10.9% |
| bench200 | node | ts-full | step | 132 | 105.7 | 1.77 | 7.0% |
| bench200 | node | ts-full | resim_k8 | 122 | 239.9 | 2.49 | 15.9% |
| bench200 | node | ts-full | rollback_k8 | 118 | 327.9 | 4.46 | 21.7% |
| bench200 | node | ts-full | rollback_k30 | 295 | 577.8 | 6.75 | 16.9% |
| bench200 | node | ts-reduced | step | 139 | 135.5 | 1.48 | 9.0% |
| bench200 | node | ts-reduced | resim_k8 | 127 | 238.0 | 3.23 | 15.7% |
| bench200 | node | ts-reduced | rollback_k8 | 120 | 349.8 | 8.26 | 23.0% |
| bench200 | node | ts-reduced | rollback_k30 | 284 | 538.3 | 6.10 | 16.9% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- bench10: rollbackTo 646 µs (p99 2335) vs rollback_k8 577 µs (12%)
- bench110: rollbackTo 9015 µs (p99 16404) vs rollback_k8 9278 µs (-3%)
- bench200: rollbackTo 17687 µs (p99 30428) vs rollback_k8 18025 µs (-2%)
- bench50: rollbackTo 2700 µs (p99 5794) vs rollback_k8 2669 µs (1%)
- bench50_fire: rollbackTo 3823 µs (p99 7629) vs rollback_k8 4434 µs (-14%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 814.9 KiB | 278.8 KiB | 215.2 KiB |
| wasm-simd | 959.1 KiB | 298.6 KiB | 229.9 KiB |
| wasm | 965.9 KiB | 299.3 KiB | 229.6 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 11.3 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 11.6 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 8.8 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 8.9 | true | 8 |

## Parity

- [native native-default bench10] PARITY OK: 601 ticks identical
- [native native-cpu bench10] PARITY OK: 601 ticks identical
- [node ts-reduced bench10] PARITY OK: 601 ticks identical
- [node wasm bench10] PARITY OK: 601 ticks identical
- [node wasm-simd bench10] PARITY OK: 601 ticks identical
- [node wasm-opt bench10] PARITY OK: 601 ticks identical
- [native native-default bench110] PARITY OK: 601 ticks identical
- [native native-cpu bench110] PARITY OK: 601 ticks identical
- [node ts-reduced bench110] PARITY OK: 601 ticks identical
- [node wasm bench110] PARITY OK: 601 ticks identical
- [node wasm-simd bench110] PARITY OK: 601 ticks identical
- [node wasm-opt bench110] PARITY OK: 601 ticks identical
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
- [chrome ts-reduced bench110] PARITY OK: 601 ticks identical
- [chrome wasm bench110] PARITY OK: 601 ticks identical
- [chrome wasm-simd bench110] PARITY OK: 601 ticks identical
- [chrome wasm-opt bench110] PARITY OK: 601 ticks identical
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
- in-bench rollback checks (state after the last timed resim = straight run): all ok (800 checks)
