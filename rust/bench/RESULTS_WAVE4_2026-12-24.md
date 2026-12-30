# Rust-core benchmark (missions stage)

End of wave 4 (c5344fc4: every track merged, oracle moved to 636ebbb2), the last stage `missions` (169 systems, the complete simulation), **TS = reduced world at oracle 636ebbb2**. Earlier runs used the union stage `escorts` (130 systems): `RESULTS_DENSE_PERF_2026-12-24.md` (229b1182). Synthetic scenes only; the real fight's timings stay local.

2026-12-24T17:49:33.166Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 0.89 1.13 1.54 · after 1.15 1.28 1.28
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git c5344fc429
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 110 (222) | 5.92 (8.79) | **18.3× [17.8–18.5]** | 89.3 (136) | 4.96 (7.40) | 17.5× [17.3–18.0] | 5.86 (18.7×) |
| bench10 | 8 | 384 (1945) | 30.3 (38.2) | **12.3× [12.0–12.6]** | 275 (705) | 22.5 (28.4) | 12.1× [11.4–12.2] | 30.5 (12.6×) |
| bench10 | 30 | 1182 (2945) | 108 (140) | **10.6× [10.4–11.0]** | 810 (1630) | 78.6 (100) | 10.0× [10.0–10.3] | 108 (10.9×) |
| bench10 | 60 | 2292 (4325) | 214 (270) | **10.3× [10.2–10.7]** | 1571 (2665) | 154 (195) | 10.2× [9.9–10.2] | 216 (10.6×) |
| bench50 | 1 | 441 (2950) | 22.6 (42.8) | **21.0× [19.5–21.0]** | 334 (1005) | 18.3 (31.0) | 19.3× [18.2–19.4] | 21.3 (20.7×) |
| bench50 | 8 | 1710 (4535) | 114 (155) | **15.7× [15.0–15.7]** | 1188 (2810) | 85.5 (115) | 14.2× [13.9–14.2] | 115 (14.9×) |
| bench50 | 30 | 5294 (8830) | 404 (530) | **13.3× [13.1–13.6]** | 3421 (5100) | 294 (385) | 12.1× [11.6–12.1] | 403 (13.1×) |
| bench50 | 60 | 10025 (13710) | 821 (1030) | **12.8× [12.2–12.9]** | 6572 (9150) | 595 (755) | 11.3× [11.0–11.4] | 815 (12.3×) |
| bench50_fire | 1 | 751 (3280) | 30.2 (43.9) | **24.9× [24.0–25.0]** | 567 (2015) | 25.3 (40.4) | 23.0× [22.4–23.9] | 29.8 (25.2×) |
| bench50_fire | 8 | 2688 (5740) | 164 (225) | **16.4× [16.2–16.7]** | 1889 (3655) | 125 (175) | 15.2× [15.1–15.6] | 166 (16.2×) |
| bench50_fire | 30 | 8328 (13605) | 624 (845) | **13.3× [13.0–13.4]** | 5651 (8240) | 475 (670) | 12.1× [11.9–12.2] | 626 (13.3×) |
| bench50_fire | 60 | 15378 (19485) | 1265 (1615) | **12.7× [12.2–12.8]** | 10935 (14445) | 986 (1520) | 11.1× [11.0–11.2] | 1265 (12.2×) |
| dense50 | 1 | 1402 (4275) | 62.1 (84.6) | **21.6× [21.3–22.6]** | 1098 (3320) | 53.7 (69.3) | 20.0× [19.7–20.5] | 63.5 (22.1×) |
| dense50 | 8 | 6107 (9200) | 411 (530) | **14.7× [13.9–14.9]** | 4786 (6420) | 342 (450) | 13.4× [13.2–14.0] | 419 (14.6×) |
| dense50 | 30 | 17904 (22280) | 1580 (1820) | **11.3× [11.0–11.5]** | 13637 (15595) | 1316 (1505) | 10.0× [9.8–10.4] | 1600 (11.2×) |
| dense50 | 60 | 34275 (39950) | 3235 (3770) | **10.9× [10.6–10.9]** | 25205 (28545) | 2725 (3390) | 9.5× [9.3–9.7] | 3241 (10.6×) |
| bench110 | 1 | 1655 (4750) | 65.8 (115) | **23.4× [23.0–25.1]** | 1207 (2815) | 55.6 (101) | 21.2× [21.2–21.7] | 71.5 (23.1×) |
| bench110 | 8 | 5768 (9325) | 339 (435) | **15.6× [15.3–17.0]** | 3809 (6255) | 257 (345) | 14.8× [14.4–14.8] | 395 (14.6×) |
| bench110 | 30 | 16028 (19840) | 1194 (1355) | **13.4× [12.7–13.5]** | 10775 (12790) | 883 (1010) | 12.2× [12.1–12.3] | 1394 (11.5×) |
| bench110 | 60 | 30576 (36645) | 2373 (2735) | **12.9× [12.7–13.2]** | 19967 (23995) | 1759 (2045) | 11.4× [11.3–11.7] | 2759 (11.1×) |
| dense110 | 1 | 3528 (7895) | 150 (245) | **21.5× [21.4–23.4]** | 2728 (5420) | 131 (165) | 20.7× [20.5–20.9] | 147 (24.1×) |
| dense110 | 8 | 16373 (132190) | 1041 (1275) | **13.2× [13.1–15.7]** | 11371 (15055) | 879 (1065) | 12.6× [12.5–12.9] | 1028 (15.9×) |
| dense110 | 30 | 42251 (50475) | 3806 (4595) | **11.0× [10.8–11.1]** | 31550 (36375) | 3200 (3890) | 9.9× [9.8–9.9] | 3746 (11.3×) |
| dense110 | 60 | 82191 (133490) | 8035 (12150) | **10.4× [10.2–10.5]** | 61522 (70825) | 6528 (7655) | 9.4× [9.4–9.4] | 7673 (10.7×) |
| bench200 | 1 | 2864 (6990) | 117 (229) | **23.9× [23.7–24.4]** | 2106 (3840) | 100 (211) | 21.0× [20.8–21.1] | 117 (24.4×) |
| bench200 | 8 | 10033 (16665) | 604 (830) | **15.1× [14.6–16.6]** | 6656 (9035) | 468 (680) | 14.1× [13.3–14.2] | 613 (16.4×) |
| bench200 | 30 | 26628 (30840) | 2084 (2460) | **12.7× [12.7–12.8]** | 18318 (22115) | 1588 (1855) | 11.5× [11.5–11.7] | 2103 (12.7×) |
| bench200 | 60 | 50573 (66795) | 4074 (5025) | **12.3× [12.2–12.4]** | 35611 (59245) | 3134 (4255) | 11.0× [10.9–11.4] | 4093 (12.4×) |
| missiles110 | 1 | 5151 (10740) | 272 (460) | **19.3× [19.0–19.5]** | 4156 (8540) | 240 (405) | 17.3× [17.3–17.3] | 273 (18.9×) |
| missiles110 | 8 | 20162 (25185) | 1953 (2420) | **10.3× [10.3–10.8]** | 16288 (21130) | 1738 (2095) | 9.4× [9.4–9.5] | 1941 (10.4×) |
| missiles110 | 30 | 70210 (123300) | 7404 (8280) | **9.5× [9.3–9.6]** | 56014 (62330) | 6565 (7260) | 8.5× [8.4–8.5] | 7334 (9.6×) |
| missiles110 | 60 | 140237 (181215) | 14943 (16835) | **9.4× [9.2–9.7]** | 107881 (121400) | 13291 (14860) | 8.1× [8.1–8.3] | 15041 (9.3×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 18.3× clears · K=8 12.3× clears · K=30 10.6× clears · K=60 10.3× clears
- bench50: K=1 21.0× clears · K=8 15.7× clears · K=30 13.3× clears · K=60 12.8× clears
- bench50_fire: K=1 24.9× clears · K=8 16.4× clears · K=30 13.3× clears · K=60 12.7× clears
- dense50: K=1 21.6× clears · K=8 14.7× clears · K=30 11.3× clears · K=60 10.9× clears
- bench110: K=1 23.4× clears · K=8 15.6× clears · K=30 13.4× clears · K=60 12.9× clears
- dense110: K=1 21.5× clears · K=8 13.2× clears · K=30 11.0× clears · K=60 10.4× clears
- bench200: K=1 23.9× clears · K=8 15.1× clears · K=30 12.7× clears · K=60 12.3× clears
- missiles110: K=1 19.3× clears · K=8 10.3× clears · K=30 9.5× clears · K=60 9.4× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 24 MiB / TS 26 MiB · bench50 wasm 20 MiB / TS 57 MiB · bench50_fire wasm 22 MiB / TS 84 MiB · dense50 wasm 36 MiB / TS 124 MiB · bench110 wasm 38 MiB / TS 142 MiB · dense110 wasm 65 MiB / TS 248 MiB · bench200 wasm 47 MiB / TS 210 MiB · missiles110 wasm 80 MiB / TS 336 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 2.00 | 0.68 | 0.94 | 3.00 | 16.1 | 57.1 | 114 | 3.73 | 22.1 | 79.1 | 159 | 17.1× (vs Chrome TS) |
| bench10 | native | native-default | 2.06 | 0.71 | 1.01 | 3.09 | 16.6 | 58.8 | 117 | 3.84 | 22.6 | 81.7 | 163 | 16.5× (vs Chrome TS) |
| bench10 | node | ts-full | 28.7 | 19.0 | 46.4 | 122 | 349 | 1016 | 1971 | 152 | 565 | 1683 | 3200 | not comparable |
| bench10 | node | ts-reduced | 28.0 | 17.0 | 44.8 | 122 | 342 | 995 | 1926 | 155 | 549 | 1648 | 3260 | 1× |
| bench10 | node | wasm | 2.76 | 0.95 | 1.61 | 5.11 | 23.2 | 79.9 | 159 | 6.14 | 31.3 | 111 | 220 | 14.7× |
| bench10 | node | wasm-opt | 2.78 | 0.62 | 1.60 | 5.25 | 23.6 | 81.3 | 163 | 6.27 | 31.5 | 111 | 221 | 14.5× |
| bench10 | node | wasm-simd | 2.77 | 0.61 | 1.58 | 5.18 | 23.3 | 80.7 | 160 | 6.18 | 31.5 | 112 | 222 | 14.6× |
| bench10 | chrome-worker | ts-full | 23.3 | 5.92 | 36.0 | 88.5 | 267 | 798 | 1544 | 108 | 378 | 1176 | 2268 | not comparable |
| bench10 | chrome-worker | ts-reduced | 22.6 | 7.80 | 35.7 | 86.7 | 274 | 780 | 1587 | 106 | 366 | 1144 | 2220 | 1× |
| bench10 | chrome-worker | ts-reduced | 22.8 | 5.90 | 35.4 | 87.5 | 263 | 791 | 1580 | 109 | 377 | 1162 | 2215 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.8 | 6.53 | 36.5 | 89.3 | 275 | 810 | 1571 | 110 | 384 | 1182 | 2292 | 1× |
| bench10 | chrome-worker | wasm | 2.69 | 0.72 | 1.42 | 5.01 | 22.6 | 78.3 | 155 | 5.94 | 30.6 | 110 | 215 | 12.2× |
| bench10 | chrome-worker | wasm | 2.72 | 0.68 | 1.42 | 5.01 | 23.0 | 79.4 | 160 | 5.94 | 30.7 | 110 | 218 | 12.0× |
| bench10 | chrome-worker | wasm | 2.68 | 0.90 | 1.43 | 4.96 | 22.5 | 78.6 | 154 | 5.92 | 30.3 | 108 | 214 | 12.2× |
| bench10 | chrome-worker | wasm-opt | 2.68 | 0.73 | 1.41 | 5.00 | 22.6 | 78.2 | 155 | 5.97 | 30.5 | 108 | 215 | 12.2× |
| bench10 | chrome-worker | wasm-simd | 2.69 | 0.62 | 1.39 | 4.90 | 22.5 | 78.6 | 156 | 5.86 | 30.5 | 108 | 216 | 12.2× |
| bench50 | native | native-cpu | 8.08 | 2.62 | 4.34 | 11.9 | 62.7 | 218 | 442 | 14.5 | 83.9 | 300 | 612 | 18.9× (vs Chrome TS) |
| bench50 | native | native-default | 8.18 | 3.23 | 4.49 | 12.0 | 63.8 | 224 | 453 | 14.7 | 86.4 | 309 | 623 | 18.6× (vs Chrome TS) |
| bench50 | node | ts-full | 135 | 46.8 | 212 | 459 | 1592 | 4565 | 8772 | 605 | 2380 | 7379 | 14232 | not comparable |
| bench50 | node | ts-reduced | 133 | 47.5 | 206 | 458 | 1585 | 4518 | 8467 | 617 | 2416 | 7095 | 13335 | 1× |
| bench50 | node | wasm | 11.3 | 3.62 | 6.83 | 18.3 | 88.1 | 303 | 612 | 22.3 | 117 | 415 | 884 | 18.0× |
| bench50 | node | wasm-opt | 11.0 | 2.55 | 7.06 | 18.3 | 86.3 | 296 | 598 | 21.8 | 114 | 401 | 816 | 18.4× |
| bench50 | node | wasm-simd | 11.0 | 3.64 | 6.56 | 18.2 | 87.0 | 298 | 602 | 21.9 | 116 | 407 | 823 | 18.2× |
| bench50 | chrome-worker | ts-full | 105 | 32.5 | 173 | 347 | 1222 | 3550 | 6716 | 440 | 1795 | 5271 | 10157 | not comparable |
| bench50 | chrome-worker | ts-reduced | 104 | 32.2 | 164 | 349 | 1208 | 3531 | 6760 | 448 | 1772 | 5430 | 10440 | 1× |
| bench50 | chrome-worker | ts-reduced | 107 | 33.2 | 163 | 344 | 1204 | 3523 | 6651 | 446 | 1772 | 5285 | 10380 | 1× |
| bench50 | chrome-worker | ts-reduced | 115 | 32.3 | 165 | 334 | 1188 | 3421 | 6572 | 441 | 1710 | 5294 | 10025 | 1× |
| bench50 | chrome-worker | wasm | 10.9 | 3.53 | 6.27 | 17.9 | 85.3 | 292 | 595 | 21.4 | 113 | 399 | 807 | 13.9× |
| bench50 | chrome-worker | wasm | 10.8 | 3.51 | 6.33 | 17.8 | 85.0 | 291 | 588 | 21.3 | 113 | 398 | 808 | 14.0× |
| bench50 | chrome-worker | wasm | 10.9 | 3.56 | 6.39 | 18.3 | 85.5 | 294 | 595 | 22.6 | 114 | 404 | 821 | 13.9× |
| bench50 | chrome-worker | wasm-opt | 10.8 | 3.59 | 6.20 | 17.9 | 84.7 | 289 | 589 | 21.5 | 113 | 399 | 812 | 14.0× |
| bench50 | chrome-worker | wasm-simd | 10.9 | 3.61 | 5.92 | 17.8 | 85.5 | 294 | 590 | 21.3 | 115 | 403 | 815 | 13.9× |
| bench50_fire | native | native-cpu | 12.3 | 3.63 | 5.52 | 16.6 | 89.9 | 332 | 692 | 20.3 | 121 | 455 | 931 | 21.0× (vs Chrome TS) |
| bench50_fire | native | native-default | 12.7 | 2.98 | 5.56 | 16.9 | 92.6 | 343 | 708 | 20.7 | 123 | 462 | 947 | 20.4× (vs Chrome TS) |
| bench50_fire | node | ts-full | 206 | 52.8 | 336 | 741 | 2614 | 7413 | 13799 | 966 | 3746 | 11144 | 21098 | not comparable |
| bench50_fire | node | ts-reduced | 205 | 54.0 | 334 | 764 | 2783 | 7202 | 13543 | 1075 | 3751 | 11064 | 21172 | 1× |
| bench50_fire | node | wasm | 17.4 | 4.22 | 8.63 | 25.5 | 126 | 471 | 977 | 30.5 | 165 | 630 | 1271 | 22.0× |
| bench50_fire | node | wasm-opt | 17.2 | 4.18 | 8.65 | 25.4 | 126 | 476 | 972 | 30.4 | 164 | 625 | 1267 | 22.0× |
| bench50_fire | node | wasm-simd | 17.2 | 4.28 | 8.29 | 25.4 | 127 | 472 | 973 | 30.5 | 167 | 630 | 1276 | 21.8× |
| bench50_fire | chrome-worker | ts-full | 168 | 31.5 | 257 | 600 | 1932 | 5768 | 10734 | 728 | 2759 | 8103 | 16239 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 165 | 31.7 | 250 | 598 | 1881 | 5685 | 10593 | 716 | 2647 | 8145 | 16004 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 169 | 31.7 | 258 | 580 | 1955 | 5802 | 10795 | 753 | 2724 | 8355 | 16132 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 169 | 32.3 | 252 | 567 | 1889 | 5651 | 10935 | 751 | 2688 | 8328 | 15378 | 1× |
| bench50_fire | chrome-worker | wasm | 17.1 | 4.19 | 9.60 | 25.1 | 125 | 469 | 963 | 29.8 | 164 | 626 | 1257 | 15.1× |
| bench50_fire | chrome-worker | wasm | 17.1 | 3.72 | 7.96 | 25.2 | 125 | 474 | 967 | 30.2 | 163 | 622 | 1263 | 15.1× |
| bench50_fire | chrome-worker | wasm | 17.3 | 3.70 | 7.91 | 25.3 | 125 | 475 | 986 | 30.2 | 164 | 624 | 1265 | 15.2× |
| bench50_fire | chrome-worker | wasm-opt | 16.9 | 4.27 | 7.83 | 25.1 | 123 | 464 | 960 | 30.1 | 164 | 622 | 1264 | 15.3× |
| bench50_fire | chrome-worker | wasm-simd | 17.0 | 3.77 | 7.58 | 25.2 | 126 | 470 | 971 | 29.8 | 166 | 626 | 1265 | 14.9× |
| dense50 | native | native-cpu | 32.1 | 5.82 | 7.81 | 35.0 | 240 | 940 | 1956 | 41.4 | 294 | 1155 | 2380 | 19.9× (vs Chrome TS) |
| dense50 | native | native-default | 32.6 | 5.53 | 7.85 | 35.5 | 243 | 953 | 1984 | 42.1 | 300 | 1173 | 2423 | 19.7× (vs Chrome TS) |
| dense50 | node | ts-full | 542 | 101 | 995 | 1583 | 7192 | 17987 | 34540 | 2062 | 9576 | 25656 | 48603 | not comparable |
| dense50 | node | ts-reduced | 550 | 95.4 | 951 | 1542 | 6390 | 18636 | 34519 | 2095 | 9040 | 25296 | 49458 | 1× |
| dense50 | node | wasm | 44.9 | 7.12 | 12.4 | 53.3 | 342 | 1316 | 2711 | 62.9 | 416 | 1587 | 3248 | 18.7× |
| dense50 | node | wasm-opt | 45.0 | 7.02 | 12.3 | 53.5 | 347 | 1328 | 2744 | 62.1 | 419 | 1593 | 3248 | 18.4× |
| dense50 | node | wasm-simd | 43.8 | 7.18 | 12.0 | 53.1 | 344 | 1314 | 2723 | 62.1 | 418 | 1586 | 3221 | 18.6× |
| dense50 | chrome-worker | ts-full | 398 | 68.9 | 678 | 1110 | 4926 | 13174 | 25677 | 1435 | 6043 | 18930 | 35966 | not comparable |
| dense50 | chrome-worker | ts-reduced | 395 | 70.2 | 679 | 1096 | 4572 | 13195 | 26045 | 1389 | 6040 | 18136 | 35175 | 1× |
| dense50 | chrome-worker | ts-reduced | 393 | 68.7 | 667 | 1077 | 4613 | 13021 | 25907 | 1343 | 5896 | 17492 | 35509 | 1× |
| dense50 | chrome-worker | ts-reduced | 408 | 68.6 | 695 | 1098 | 4786 | 13637 | 25205 | 1402 | 6107 | 17904 | 34275 | 1× |
| dense50 | chrome-worker | wasm | 44.7 | 6.85 | 11.2 | 55.6 | 346 | 1314 | 2699 | 64.2 | 412 | 1578 | 3223 | 13.8× |
| dense50 | chrome-worker | wasm | 45.2 | 6.91 | 11.2 | 53.8 | 344 | 1323 | 2715 | 63.0 | 423 | 1595 | 3251 | 13.9× |
| dense50 | chrome-worker | wasm | 45.0 | 6.90 | 11.2 | 53.7 | 342 | 1316 | 2725 | 62.1 | 411 | 1580 | 3235 | 14.0× |
| dense50 | chrome-worker | wasm-opt | 44.4 | 6.98 | 11.1 | 53.8 | 335 | 1303 | 2674 | 62.0 | 409 | 1588 | 3216 | 14.3× |
| dense50 | chrome-worker | wasm-simd | 44.6 | 6.96 | 10.8 | 53.8 | 345 | 1307 | 2672 | 63.5 | 419 | 1600 | 3241 | 13.9× |
| bench110 | native | native-cpu | 22.5 | 7.56 | 11.5 | 37.3 | 190 | 656 | 1333 | 44.7 | 251 | 896 | 1801 | 20.0× (vs Chrome TS) |
| bench110 | native | native-default | 22.8 | 7.67 | 11.7 | 37.8 | 193 | 665 | 1354 | 45.5 | 255 | 911 | 1823 | 19.8× (vs Chrome TS) |
| bench110 | node | ts-full | 407 | 135 | 614 | 1696 | 5463 | 14715 | 27282 | 2282 | 8008 | 23215 | 43641 | not comparable |
| bench110 | node | ts-reduced | 408 | 129 | 644 | 1817 | 5569 | 15536 | 27522 | 2343 | 8415 | 23019 | 44882 | 1× |
| bench110 | node | wasm | 30.2 | 9.99 | 17.8 | 56.4 | 267 | 911 | 1831 | 67.0 | 351 | 1223 | 2421 | 20.9× |
| bench110 | node | wasm-opt | 29.6 | 8.42 | 17.9 | 55.3 | 261 | 888 | 1773 | 66.1 | 342 | 1199 | 2378 | 21.4× |
| bench110 | node | wasm-simd | 30.2 | 10.2 | 17.1 | 56.1 | 266 | 905 | 1806 | 66.7 | 350 | 1227 | 2416 | 20.9× |
| bench110 | chrome-worker | ts-full | 319 | 87.3 | 477 | 1227 | 3807 | 11272 | 20860 | 1718 | 5476 | 16208 | 30810 | not comparable |
| bench110 | chrome-worker | ts-reduced | 319 | 86.9 | 496 | 1211 | 3785 | 10820 | 20601 | 1563 | 5285 | 16080 | 31391 | 1× |
| bench110 | chrome-worker | ts-reduced | 321 | 88.5 | 478 | 1202 | 3761 | 10796 | 20121 | 1533 | 5259 | 15636 | 30353 | 1× |
| bench110 | chrome-worker | ts-reduced | 328 | 89.7 | 488 | 1207 | 3809 | 10775 | 19967 | 1655 | 5768 | 16028 | 30576 | 1× |
| bench110 | chrome-worker | wasm | 29.9 | 9.70 | 16.2 | 57.2 | 256 | 878 | 1758 | 66.7 | 339 | 1191 | 2373 | 14.9× |
| bench110 | chrome-worker | wasm | 29.8 | 9.70 | 16.3 | 56.7 | 261 | 891 | 1783 | 66.5 | 343 | 1228 | 2384 | 14.6× |
| bench110 | chrome-worker | wasm | 29.4 | 9.69 | 16.4 | 55.6 | 257 | 883 | 1759 | 65.8 | 339 | 1194 | 2373 | 14.8× |
| bench110 | chrome-worker | wasm-opt | 29.9 | 10.1 | 16.2 | 55.5 | 255 | 880 | 1754 | 65.3 | 339 | 1201 | 2390 | 15.0× |
| bench110 | chrome-worker | wasm-simd | 29.6 | 16.1 | 15.6 | 54.9 | 259 | 891 | 1783 | 71.5 | 395 | 1394 | 2759 | 14.7× |
| dense110 | native | native-cpu | 77.1 | 10.9 | 18.1 | 86.5 | 618 | 2299 | 4688 | 101 | 752 | 2777 | 5651 | 18.4× (vs Chrome TS) |
| dense110 | native | native-default | 78.0 | 11.3 | 17.8 | 88.1 | 630 | 2344 | 4779 | 104 | 766 | 2846 | 5783 | 18.1× (vs Chrome TS) |
| dense110 | node | ts-full | 1252 | 247 | 2368 | 4306 | 16101 | 45316 | 85015 | 5344 | 23570 | 64931 | 123777 | not comparable |
| dense110 | node | ts-reduced | 1278 | 249 | 2266 | 4384 | 16629 | 46246 | 87128 | 5205 | 23524 | 67672 | 129351 | 1× |
| dense110 | node | wasm | 108 | 19.4 | 27.8 | 129 | 885 | 3219 | 6546 | 149 | 1053 | 3813 | 7715 | 18.8× |
| dense110 | node | wasm-opt | 108 | 18.8 | 27.7 | 128 | 889 | 3201 | 6469 | 149 | 1055 | 3807 | 7711 | 18.7× |
| dense110 | node | wasm-simd | 106 | 19.3 | 27.5 | 130 | 876 | 3165 | 6406 | 149 | 1048 | 3771 | 7638 | 19.0× |
| dense110 | chrome-worker | ts-full | 901 | 157 | 1515 | 2654 | 10921 | 32262 | 61514 | 3142 | 13466 | 40945 | 81472 | not comparable |
| dense110 | chrome-worker | ts-reduced | 904 | 153 | 1533 | 2690 | 11066 | 31156 | 60727 | 3193 | 13731 | 41419 | 80194 | 1× |
| dense110 | chrome-worker | ts-reduced | 901 | 152 | 1551 | 2627 | 10938 | 31445 | 60220 | 3206 | 13717 | 41575 | 79540 | 1× |
| dense110 | chrome-worker | ts-reduced | 920 | 149 | 1564 | 2728 | 11371 | 31550 | 61522 | 3528 | 16373 | 42251 | 82191 | 1× |
| dense110 | chrome-worker | wasm | 108 | 19.4 | 26.0 | 130 | 876 | 3189 | 6461 | 149 | 1046 | 3833 | 7633 | 13.0× |
| dense110 | chrome-worker | wasm | 108 | 19.1 | 25.2 | 128 | 873 | 3181 | 6434 | 149 | 1043 | 3781 | 7672 | 13.0× |
| dense110 | chrome-worker | wasm | 108 | 18.9 | 25.7 | 131 | 879 | 3200 | 6528 | 150 | 1041 | 3806 | 8035 | 12.9× |
| dense110 | chrome-worker | wasm-opt | 106 | 18.9 | 25.3 | 126 | 863 | 3155 | 6382 | 147 | 1027 | 3760 | 7700 | 13.2× |
| dense110 | chrome-worker | wasm-simd | 106 | 19.0 | 23.8 | 127 | 869 | 3151 | 6394 | 147 | 1028 | 3746 | 7673 | 13.1× |
| bench200 | native | native-cpu | 39.3 | 12.1 | 18.7 | 68.6 | 345 | 1179 | 2331 | 80.6 | 445 | 1556 | 3063 | 19.3× (vs Chrome TS) |
| bench200 | native | native-default | 40.1 | 12.6 | 19.4 | 69.8 | 349 | 1193 | 2361 | 81.8 | 454 | 1581 | 3119 | 19.1× (vs Chrome TS) |
| bench200 | node | ts-full | 724 | 247 | 1070 | 3473 | 10057 | 28578 | 48133 | 4927 | 14388 | 41134 | 79120 | not comparable |
| bench200 | node | ts-reduced | 718 | 246 | 1074 | 3384 | 10077 | 28568 | 48637 | 4866 | 14676 | 42436 | 78656 | 1× |
| bench200 | node | wasm | 53.1 | 12.6 | 29.1 | 105 | 494 | 1627 | 3183 | 121 | 624 | 2152 | 4188 | 20.4× |
| bench200 | node | wasm-opt | 52.2 | 11.7 | 29.1 | 104 | 486 | 1596 | 3124 | 120 | 610 | 2076 | 4123 | 20.7× |
| bench200 | node | wasm-simd | 52.8 | 12.2 | 27.5 | 103 | 487 | 1614 | 3160 | 119 | 617 | 2112 | 4125 | 20.7× |
| bench200 | chrome-worker | ts-full | 526 | 155 | 780 | 2199 | 6644 | 18631 | 34795 | 2818 | 8875 | 26344 | 49260 | not comparable |
| bench200 | chrome-worker | ts-reduced | 521 | 158 | 790 | 2115 | 6606 | 18217 | 33991 | 2782 | 9027 | 26274 | 49875 | 1× |
| bench200 | chrome-worker | ts-reduced | 527 | 155 | 764 | 2157 | 6584 | 18709 | 34296 | 2834 | 8779 | 26540 | 50288 | 1× |
| bench200 | chrome-worker | ts-reduced | 523 | 154 | 821 | 2106 | 6656 | 18318 | 35611 | 2864 | 10033 | 26628 | 50573 | 1× |
| bench200 | chrome-worker | wasm | 52.7 | 11.9 | 26.7 | 100 | 468 | 1581 | 3107 | 117 | 599 | 2073 | 4076 | 14.2× |
| bench200 | chrome-worker | wasm | 53.0 | 11.9 | 27.6 | 104 | 495 | 1593 | 3125 | 119 | 602 | 2088 | 4103 | 13.4× |
| bench200 | chrome-worker | wasm | 52.1 | 12.1 | 26.6 | 100 | 468 | 1588 | 3134 | 117 | 604 | 2084 | 4074 | 14.2× |
| bench200 | chrome-worker | wasm-opt | 52.2 | 12.1 | 26.3 | 99.9 | 466 | 1576 | 3098 | 116 | 613 | 2085 | 4045 | 14.3× |
| bench200 | chrome-worker | wasm-simd | 52.2 | 12.2 | 25.5 | 102 | 477 | 1618 | 3126 | 117 | 613 | 2103 | 4093 | 13.9× |
| missiles110 | native | native-cpu | 170 | 15.3 | 20.3 | 166 | 1312 | 5048 | 10121 | 190 | 1490 | 5740 | 11549 | 12.4× (vs Chrome TS) |
| missiles110 | native | native-default | 172 | 16.8 | 21.3 | 169 | 1319 | 5087 | 10254 | 195 | 1512 | 5821 | 11651 | 12.3× (vs Chrome TS) |
| missiles110 | node | ts-full | 2503 | 363 | 2605 | 7879 | 24370 | 86316 | 155896 | 8687 | 34890 | 111340 | 223400 | not comparable |
| missiles110 | node | ts-reduced | 2708 | 364 | 2481 | 7938 | 25594 | 83952 | 156475 | 8782 | 33982 | 112156 | 226615 | 1× |
| missiles110 | node | wasm | 222 | 21.0 | 32.9 | 243 | 1740 | 6638 | 13347 | 287 | 1966 | 7466 | 15102 | 14.7× |
| missiles110 | node | wasm-opt | 225 | 19.9 | 31.4 | 239 | 1724 | 6587 | 13322 | 267 | 1993 | 7436 | 14999 | 14.8× |
| missiles110 | node | wasm-simd | 217 | 20.9 | 30.4 | 239 | 1708 | 6497 | 13106 | 267 | 1994 | 7339 | 14822 | 15.0× |
| missiles110 | chrome-worker | ts-full | 1779 | 202 | 1719 | 4341 | 16372 | 56956 | 110730 | 5101 | 20767 | 71680 | 140388 | not comparable |
| missiles110 | chrome-worker | ts-reduced | 1702 | 197 | 1603 | 4136 | 16356 | 54747 | 107767 | 5160 | 20007 | 68368 | 137012 | 1× |
| missiles110 | chrome-worker | ts-reduced | 1727 | 202 | 1585 | 4146 | 16361 | 56755 | 108937 | 5195 | 21036 | 70068 | 142878 | 1× |
| missiles110 | chrome-worker | ts-reduced | 1778 | 210 | 1626 | 4156 | 16288 | 56014 | 107881 | 5151 | 20162 | 70210 | 140237 | 1× |
| missiles110 | chrome-worker | wasm | 219 | 19.7 | 28.6 | 240 | 1714 | 6531 | 13225 | 267 | 1940 | 7361 | 14951 | 9.5× |
| missiles110 | chrome-worker | wasm | 219 | 19.5 | 28.5 | 239 | 1741 | 6655 | 13198 | 267 | 1950 | 7330 | 14802 | 9.4× |
| missiles110 | chrome-worker | wasm | 219 | 20.7 | 28.5 | 240 | 1738 | 6565 | 13291 | 272 | 1953 | 7404 | 14943 | 9.4× |
| missiles110 | chrome-worker | wasm-opt | 217 | 20.3 | 28.4 | 236 | 1708 | 6483 | 13067 | 270 | 1929 | 7324 | 14718 | 9.5× |
| missiles110 | chrome-worker | wasm-simd | 218 | 20.6 | 27.2 | 238 | 1706 | 6464 | 13262 | 273 | 1941 | 7334 | 15041 | 9.5× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.04 | 0.40 | 0.67 |
| bench10 | wasm | 0.03 | 0.39 | 0.67 |
| bench10 | wasm | 0.03 | 0.39 | 0.66 |
| bench10 | wasm-opt | 0.03 | 0.38 | 0.69 |
| bench10 | wasm-simd | 0.03 | 0.38 | 0.69 |
| bench50 | wasm | 0.03 | 1.43 | 1.85 |
| bench50 | wasm | 0.03 | 1.44 | 1.91 |
| bench50 | wasm | 0.03 | 1.38 | 1.75 |
| bench50 | wasm-opt | 0.03 | 1.50 | 1.71 |
| bench50 | wasm-simd | 0.03 | 1.39 | 1.90 |
| bench50_fire | wasm | 0.03 | 2.29 | 2.44 |
| bench50_fire | wasm | 0.03 | 2.10 | 2.54 |
| bench50_fire | wasm | 0.03 | 2.29 | 2.99 |
| bench50_fire | wasm-opt | 0.03 | 2.36 | 2.47 |
| bench50_fire | wasm-simd | 0.03 | 2.42 | 2.29 |
| dense50 | wasm | 0.04 | 3.19 | 4.88 |
| dense50 | wasm | 0.04 | 3.01 | 4.45 |
| dense50 | wasm | 0.04 | 3.18 | 4.46 |
| dense50 | wasm-opt | 0.04 | 2.88 | 4.57 |
| dense50 | wasm-simd | 0.04 | 3.04 | 4.73 |
| bench110 | wasm | 0.21 | 4.01 | 4.91 |
| bench110 | wasm | 0.23 | 3.77 | 4.73 |
| bench110 | wasm | 0.21 | 3.62 | 4.45 |
| bench110 | wasm-opt | 0.21 | 3.67 | 4.52 |
| bench110 | wasm-simd | 0.21 | 3.84 | 4.63 |
| dense110 | wasm | 0.03 | 7.34 | 10.3 |
| dense110 | wasm | 0.03 | 6.87 | 9.69 |
| dense110 | wasm | 0.03 | 6.83 | 7.67 |
| dense110 | wasm-opt | 0.03 | 7.10 | 7.60 |
| dense110 | wasm-simd | 0.03 | 6.65 | 7.59 |
| bench200 | wasm | 0.04 | 6.59 | 6.60 |
| bench200 | wasm | 0.04 | 6.35 | 6.69 |
| bench200 | wasm | 0.04 | 5.98 | 7.26 |
| bench200 | wasm-opt | 0.04 | 5.93 | 6.85 |
| bench200 | wasm-simd | 0.04 | 5.64 | 5.86 |
| missiles110 | wasm | 0.03 | 6.15 | 9.52 |
| missiles110 | wasm | 0.03 | 6.01 | 10.3 |
| missiles110 | wasm | 0.03 | 5.96 | 9.83 |
| missiles110 | wasm-opt | 0.03 | 6.21 | 14.6 |
| missiles110 | wasm-simd | 0.04 | 6.09 | 12.0 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 45 | 31.4 | 1.11 | 2.1% |
| bench10 | chrome-worker | ts-full | resim_k8 | 17 | 9.7 | 1.22 | 1.5% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 34 | 50.6 | 1.65 | 5.4% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 56 | 86.8 | 2.25 | 5.8% |
| bench10 | chrome-worker | ts-reduced | step | 45 | 32.1 | 1.17 | 2.1% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 13.7 | 1.41 | 2.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 48.5 | 1.63 | 5.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 59 | 80.0 | 1.60 | 5.3% |
| bench10 | chrome-worker | ts-reduced | step | 46 | 34.8 | 1.22 | 2.3% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 17 | 8.4 | 0.60 | 1.3% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 35 | 54.7 | 2.10 | 5.9% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 57 | 82.5 | 1.92 | 5.5% |
| bench10 | chrome-worker | ts-reduced | step | 46 | 36.4 | 1.12 | 2.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 18 | 10.3 | 0.87 | 1.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 51.6 | 1.85 | 5.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 56 | 81.0 | 1.87 | 5.4% |
| bench10 | node | ts-full | step | 128 | 60.0 | 1.70 | 4.0% |
| bench10 | node | ts-full | resim_k8 | 74 | 29.0 | 1.63 | 3.4% |
| bench10 | node | ts-full | rollback_k8 | 140 | 173.2 | 1.90 | 12.4% |
| bench10 | node | ts-full | rollback_k30 | 145 | 168.6 | 1.82 | 11.2% |
| bench10 | node | ts-reduced | step | 131 | 61.5 | 2.25 | 4.1% |
| bench10 | node | ts-reduced | resim_k8 | 77 | 29.4 | 0.48 | 3.3% |
| bench10 | node | ts-reduced | rollback_k8 | 132 | 160.8 | 2.09 | 11.8% |
| bench10 | node | ts-reduced | rollback_k30 | 143 | 159.2 | 1.88 | 10.6% |
| bench50 | chrome-worker | ts-full | step | 5 | 5.0 | 1.06 | 2.3% |
| bench50 | chrome-worker | ts-full | resim_k8 | 39 | 40.3 | 2.24 | 2.7% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 52 | 118.9 | 2.78 | 7.9% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 51 | 106.7 | 2.81 | 7.1% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 5.5 | 1.03 | 2.6% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 39 | 36.2 | 2.15 | 2.4% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 51 | 112.5 | 3.49 | 7.5% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 49 | 118.4 | 2.95 | 7.9% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 6.3 | 1.90 | 2.9% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 40 | 40.9 | 2.10 | 2.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 51 | 115.0 | 2.93 | 7.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 52 | 107.3 | 2.55 | 7.1% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 31.1 | 26.08 | 13.2% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 39 | 57.8 | 1.70 | 3.8% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 51 | 135.3 | 22.37 | 9.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 50 | 124.8 | 2.79 | 8.3% |
| bench50 | node | ts-full | step | 21 | 18.1 | 1.26 | 6.4% |
| bench50 | node | ts-full | resim_k8 | 119 | 68.6 | 0.80 | 4.6% |
| bench50 | node | ts-full | rollback_k8 | 138 | 174.9 | 3.24 | 11.6% |
| bench50 | node | ts-full | rollback_k30 | 132 | 178.3 | 2.79 | 11.9% |
| bench50 | node | ts-reduced | step | 20 | 14.7 | 0.91 | 5.4% |
| bench50 | node | ts-reduced | resim_k8 | 118 | 78.0 | 1.35 | 5.2% |
| bench50 | node | ts-reduced | rollback_k8 | 130 | 160.1 | 2.99 | 10.6% |
| bench50 | node | ts-reduced | rollback_k30 | 134 | 171.3 | 3.17 | 11.4% |
| bench50_fire | chrome-worker | ts-full | step | 9 | 11.3 | 1.36 | 3.3% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 36 | 50.4 | 2.90 | 3.4% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 45 | 102.7 | 4.05 | 6.8% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 48 | 102.9 | 2.57 | 6.8% |
| bench50_fire | chrome-worker | ts-reduced | step | 9 | 10.7 | 1.43 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 37 | 43.6 | 2.92 | 2.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 46 | 102.6 | 2.87 | 6.8% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 49 | 107.6 | 2.77 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | step | 9 | 12.0 | 1.53 | 3.5% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 36 | 52.2 | 3.17 | 3.5% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 45 | 97.2 | 3.53 | 6.5% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 49 | 104.3 | 2.64 | 6.9% |
| bench50_fire | chrome-worker | ts-reduced | step | 9 | 13.2 | 1.85 | 3.9% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 37 | 51.6 | 1.55 | 3.4% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 46 | 119.3 | 6.45 | 7.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 47 | 119.9 | 3.69 | 7.9% |
| bench50_fire | node | ts-full | step | 31 | 28.2 | 1.10 | 6.7% |
| bench50_fire | node | ts-full | resim_k8 | 109 | 119.7 | 4.01 | 8.0% |
| bench50_fire | node | ts-full | rollback_k8 | 124 | 193.2 | 3.97 | 12.9% |
| bench50_fire | node | ts-full | rollback_k30 | 133 | 194.5 | 3.30 | 12.9% |
| bench50_fire | node | ts-reduced | step | 30 | 25.8 | 1.09 | 6.1% |
| bench50_fire | node | ts-reduced | resim_k8 | 101 | 147.5 | 4.53 | 9.8% |
| bench50_fire | node | ts-reduced | rollback_k8 | 123 | 204.3 | 4.75 | 13.6% |
| bench50_fire | node | ts-reduced | rollback_k30 | 129 | 191.7 | 2.72 | 12.7% |
| dense50 | chrome-worker | ts-full | step | 19 | 31.8 | 2.29 | 4.0% |
| dense50 | chrome-worker | ts-full | resim_k8 | 36 | 66.1 | 3.42 | 4.4% |
| dense50 | chrome-worker | ts-full | rollback_k8 | 44 | 103.4 | 3.71 | 6.9% |
| dense50 | chrome-worker | ts-full | rollback_k30 | 43 | 104.1 | 3.18 | 6.9% |
| dense50 | chrome-worker | ts-reduced | step | 20 | 31.3 | 1.88 | 3.9% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 36 | 64.9 | 3.47 | 4.3% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 43 | 99.2 | 4.30 | 6.6% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 44 | 98.8 | 3.30 | 6.6% |
| dense50 | chrome-worker | ts-reduced | step | 20 | 31.4 | 2.10 | 3.9% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 37 | 65.4 | 3.35 | 4.3% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 44 | 102.1 | 3.63 | 6.8% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 45 | 98.0 | 3.45 | 6.5% |
| dense50 | chrome-worker | ts-reduced | step | 20 | 35.7 | 2.22 | 4.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 37 | 64.7 | 1.91 | 4.3% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 43 | 118.5 | 3.35 | 7.9% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 44 | 112.4 | 3.09 | 7.5% |
| dense50 | node | ts-full | step | 73 | 99.0 | 3.67 | 9.1% |
| dense50 | node | ts-full | resim_k8 | 103 | 163.8 | 2.02 | 10.8% |
| dense50 | node | ts-full | rollback_k8 | 105 | 236.2 | 7.07 | 15.7% |
| dense50 | node | ts-full | rollback_k30 | 138 | 252.2 | 4.55 | 13.6% |
| dense50 | node | ts-reduced | step | 72 | 123.5 | 20.32 | 11.1% |
| dense50 | node | ts-reduced | resim_k8 | 102 | 151.5 | 1.86 | 10.0% |
| dense50 | node | ts-reduced | rollback_k8 | 111 | 201.5 | 6.07 | 13.4% |
| dense50 | node | ts-reduced | rollback_k30 | 136 | 244.7 | 4.98 | 13.5% |
| bench110 | chrome-worker | ts-full | step | 17 | 19.3 | 1.33 | 3.0% |
| bench110 | chrome-worker | ts-full | resim_k8 | 37 | 47.1 | 1.59 | 3.1% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 45 | 103.1 | 4.28 | 6.9% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 47 | 109.8 | 3.39 | 7.3% |
| bench110 | chrome-worker | ts-reduced | step | 17 | 25.0 | 1.64 | 3.8% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 37 | 46.5 | 1.74 | 3.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 47 | 103.5 | 3.76 | 6.9% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 46 | 114.0 | 3.38 | 7.6% |
| bench110 | chrome-worker | ts-reduced | step | 17 | 23.4 | 1.63 | 3.6% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 36 | 42.6 | 1.60 | 2.8% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 46 | 101.0 | 2.86 | 6.7% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 48 | 110.8 | 3.68 | 7.3% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 40.9 | 20.55 | 6.1% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 37 | 66.5 | 2.16 | 4.4% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 45 | 144.4 | 22.24 | 9.6% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 47 | 122.4 | 3.26 | 8.0% |
| bench110 | node | ts-full | step | 57 | 55.9 | 1.18 | 6.8% |
| bench110 | node | ts-full | resim_k8 | 113 | 142.4 | 1.56 | 9.5% |
| bench110 | node | ts-full | rollback_k8 | 126 | 212.0 | 6.17 | 14.1% |
| bench110 | node | ts-full | rollback_k30 | 130 | 241.6 | 2.91 | 14.8% |
| bench110 | node | ts-reduced | step | 56 | 53.1 | 1.92 | 6.4% |
| bench110 | node | ts-reduced | resim_k8 | 108 | 155.5 | 1.75 | 10.3% |
| bench110 | node | ts-reduced | rollback_k8 | 116 | 268.1 | 3.16 | 17.8% |
| bench110 | node | ts-reduced | rollback_k30 | 129 | 268.7 | 2.74 | 16.5% |
| dense110 | chrome-worker | ts-full | step | 36 | 58.4 | 1.84 | 3.9% |
| dense110 | chrome-worker | ts-full | resim_k8 | 36 | 69.3 | 4.62 | 4.6% |
| dense110 | chrome-worker | ts-full | rollback_k8 | 44 | 104.3 | 2.80 | 6.9% |
| dense110 | chrome-worker | ts-full | rollback_k30 | 84 | 215.2 | 4.31 | 7.2% |
| dense110 | chrome-worker | ts-reduced | step | 37 | 56.7 | 1.93 | 3.8% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 35 | 62.3 | 5.01 | 4.1% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 43 | 102.9 | 2.77 | 6.8% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 84 | 212.7 | 3.88 | 7.1% |
| dense110 | chrome-worker | ts-reduced | step | 36 | 55.0 | 1.78 | 3.7% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 35 | 65.2 | 5.15 | 4.3% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 44 | 105.0 | 3.56 | 6.9% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 84 | 221.2 | 9.36 | 7.3% |
| dense110 | chrome-worker | ts-reduced | step | 35 | 62.0 | 2.26 | 4.1% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 35 | 99.9 | 4.67 | 6.6% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 40 | 221.4 | 99.33 | 14.6% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 84 | 270.4 | 3.83 | 8.8% |
| dense110 | node | ts-full | step | 97 | 133.6 | 1.75 | 8.9% |
| dense110 | node | ts-full | resim_k8 | 102 | 218.3 | 2.52 | 14.5% |
| dense110 | node | ts-full | rollback_k8 | 120 | 370.9 | 6.67 | 20.5% |
| dense110 | node | ts-full | rollback_k30 | 307 | 871.4 | 11.60 | 19.1% |
| dense110 | node | ts-reduced | step | 94 | 157.3 | 2.09 | 10.5% |
| dense110 | node | ts-reduced | resim_k8 | 101 | 213.6 | 2.44 | 13.9% |
| dense110 | node | ts-reduced | rollback_k8 | 119 | 381.0 | 6.63 | 20.7% |
| dense110 | node | ts-reduced | rollback_k30 | 305 | 900.7 | 9.49 | 18.9% |
| bench200 | chrome-worker | ts-full | step | 27 | 29.6 | 1.28 | 2.8% |
| bench200 | chrome-worker | ts-full | resim_k8 | 38 | 65.6 | 3.83 | 4.4% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 46 | 106.1 | 2.86 | 7.1% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 59 | 137.3 | 2.97 | 7.2% |
| bench200 | chrome-worker | ts-reduced | step | 27 | 32.3 | 1.68 | 3.1% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 38 | 57.1 | 4.02 | 3.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 109.0 | 2.64 | 7.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 59 | 137.2 | 3.04 | 7.3% |
| bench200 | chrome-worker | ts-reduced | step | 27 | 31.1 | 1.46 | 2.9% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 38 | 54.2 | 4.09 | 3.6% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 47 | 108.1 | 2.78 | 7.1% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 59 | 138.4 | 5.28 | 7.3% |
| bench200 | chrome-worker | ts-reduced | step | 27 | 37.0 | 1.86 | 3.5% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 37 | 73.1 | 2.29 | 4.9% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 44 | 160.3 | 26.12 | 10.7% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 58 | 145.0 | 3.21 | 7.6% |
| bench200 | node | ts-full | step | 102 | 122.1 | 1.53 | 8.3% |
| bench200 | node | ts-full | resim_k8 | 118 | 180.2 | 1.90 | 11.9% |
| bench200 | node | ts-full | rollback_k8 | 123 | 297.4 | 3.19 | 19.7% |
| bench200 | node | ts-full | rollback_k30 | 224 | 524.7 | 7.13 | 18.0% |
| bench200 | node | ts-reduced | step | 103 | 114.2 | 1.48 | 7.8% |
| bench200 | node | ts-reduced | resim_k8 | 118 | 183.1 | 2.23 | 12.1% |
| bench200 | node | ts-reduced | rollback_k8 | 123 | 298.5 | 3.18 | 19.7% |
| bench200 | node | ts-reduced | rollback_k30 | 224 | 548.9 | 10.99 | 18.5% |
| missiles110 | chrome-worker | ts-full | step | 32 | 65.9 | 2.83 | 4.4% |
| missiles110 | chrome-worker | ts-full | resim_k8 | 34 | 64.5 | 2.11 | 4.2% |
| missiles110 | chrome-worker | ts-full | rollback_k8 | 43 | 124.1 | 5.29 | 7.4% |
| missiles110 | chrome-worker | ts-full | rollback_k30 | 133 | 383.0 | 6.72 | 7.2% |
| missiles110 | chrome-worker | ts-reduced | step | 34 | 66.9 | 3.16 | 4.5% |
| missiles110 | chrome-worker | ts-reduced | resim_k8 | 35 | 77.2 | 2.58 | 5.1% |
| missiles110 | chrome-worker | ts-reduced | rollback_k8 | 42 | 109.9 | 3.09 | 6.9% |
| missiles110 | chrome-worker | ts-reduced | rollback_k30 | 134 | 371.6 | 5.07 | 7.3% |
| missiles110 | chrome-worker | ts-reduced | step | 33 | 67.7 | 2.42 | 4.5% |
| missiles110 | chrome-worker | ts-reduced | resim_k8 | 34 | 67.8 | 2.20 | 4.5% |
| missiles110 | chrome-worker | ts-reduced | rollback_k8 | 42 | 120.4 | 5.22 | 7.2% |
| missiles110 | chrome-worker | ts-reduced | rollback_k30 | 134 | 366.0 | 4.56 | 7.0% |
| missiles110 | chrome-worker | ts-reduced | step | 32 | 79.3 | 3.79 | 5.3% |
| missiles110 | chrome-worker | ts-reduced | resim_k8 | 35 | 81.6 | 2.65 | 5.4% |
| missiles110 | chrome-worker | ts-reduced | rollback_k8 | 42 | 123.2 | 3.72 | 7.6% |
| missiles110 | chrome-worker | ts-reduced | rollback_k30 | 134 | 445.7 | 37.56 | 8.6% |
| missiles110 | node | ts-full | step | 86 | 180.3 | 2.85 | 12.0% |
| missiles110 | node | ts-full | resim_k8 | 131 | 368.7 | 3.62 | 17.2% |
| missiles110 | node | ts-full | rollback_k8 | 161 | 573.3 | 8.61 | 21.1% |
| missiles110 | node | ts-full | rollback_k30 | 490 | 1530.4 | 10.32 | 19.2% |
| missiles110 | node | ts-reduced | step | 78 | 281.4 | 5.02 | 18.7% |
| missiles110 | node | ts-reduced | resim_k8 | 130 | 396.9 | 4.22 | 18.2% |
| missiles110 | node | ts-reduced | rollback_k8 | 161 | 528.5 | 8.61 | 19.9% |
| missiles110 | node | ts-reduced | rollback_k30 | 484 | 1624.1 | 9.47 | 20.3% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- **DISAGREES** bench10: rollbackTo 685 µs (p99 2747) vs rollback_k8 549 µs (25%)
- bench110: rollbackTo 8113 µs (p99 15437) vs rollback_k8 8415 µs (-4%)
- bench200: rollbackTo 15802 µs (p99 27802) vs rollback_k8 14676 µs (8%)
- bench50: rollbackTo 2503 µs (p99 5331) vs rollback_k8 2416 µs (4%)
- bench50_fire: rollbackTo 3563 µs (p99 6422) vs rollback_k8 3751 µs (-5%)
- dense110: rollbackTo 23989 µs (p99 49403) vs rollback_k8 23524 µs (2%)
- dense50: rollbackTo 9189 µs (p99 16206) vs rollback_k8 9040 µs (2%)
- missiles110: rollbackTo 36463 µs (p99 66276) vs rollback_k8 33982 µs (7%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 2325.5 KiB | 733.2 KiB | 535.4 KiB |
| wasm-simd | 2744.4 KiB | 783.6 KiB | 563.8 KiB |
| wasm | 2756.8 KiB | 784.9 KiB | 562.8 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 27.5 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 28.7 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 25.0 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 25.2 | true | 8 |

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
- [native native-default dense110] PARITY OK: 601 ticks identical
- [native native-cpu dense110] PARITY OK: 601 ticks identical
- [node ts-reduced dense110] PARITY OK: 601 ticks identical
- [node wasm dense110] PARITY OK: 601 ticks identical
- [node wasm-simd dense110] PARITY OK: 601 ticks identical
- [node wasm-opt dense110] PARITY OK: 601 ticks identical
- [native native-default dense50] PARITY OK: 601 ticks identical
- [native native-cpu dense50] PARITY OK: 601 ticks identical
- [node ts-reduced dense50] PARITY OK: 601 ticks identical
- [node wasm dense50] PARITY OK: 601 ticks identical
- [node wasm-simd dense50] PARITY OK: 601 ticks identical
- [node wasm-opt dense50] PARITY OK: 601 ticks identical
- [native native-default missiles110] PARITY OK: 601 ticks identical
- [native native-cpu missiles110] PARITY OK: 601 ticks identical
- [node ts-reduced missiles110] PARITY OK: 601 ticks identical
- [node wasm missiles110] PARITY OK: 601 ticks identical
- [node wasm-simd missiles110] PARITY OK: 601 ticks identical
- [node wasm-opt missiles110] PARITY OK: 601 ticks identical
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
- [chrome ts-reduced dense110] PARITY OK: 601 ticks identical
- [chrome wasm dense110] PARITY OK: 601 ticks identical
- [chrome wasm-simd dense110] PARITY OK: 601 ticks identical
- [chrome wasm-opt dense110] PARITY OK: 601 ticks identical
- [chrome ts-reduced dense50] PARITY OK: 601 ticks identical
- [chrome wasm dense50] PARITY OK: 601 ticks identical
- [chrome wasm-simd dense50] PARITY OK: 601 ticks identical
- [chrome wasm-opt dense50] PARITY OK: 601 ticks identical
- [chrome ts-reduced missiles110] PARITY OK: 601 ticks identical
- [chrome wasm missiles110] PARITY OK: 601 ticks identical
- [chrome wasm-simd missiles110] PARITY OK: 601 ticks identical
- [chrome wasm-opt missiles110] PARITY OK: 601 ticks identical
- in-bench rollback checks (state after the last timed resim = straight run): all ok (1280 checks)
