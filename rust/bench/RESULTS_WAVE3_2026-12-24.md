# Rust-core benchmark (escorts stage)

Wave 3 end (A full NPC AI, B escorts and bays, C encounters merged), union stage `escorts` (130 systems), **TS = reduced world at oracle 6ea1ade8** (main with #481 and the TS collision pass). Before the dense performance pass.


2026-12-24T08:45:48.640Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 1.44 3.93 5.64 · after 1.18 1.36 1.72
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git 466f47ed54
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 111 (197) | 5.89 (9.60) | **19.2× [18.9–19.5]** | 90.2 (141) | 4.79 (7.67) | 18.6× [18.4–18.9] | 5.61 (19.8×) |
| bench10 | 8 | 388 (1915) | 28.7 (36.7) | **13.5× [12.9–13.7]** | 281 (650) | 22.2 (37.7) | 12.7× [12.4–13.0] | 29.0 (13.4×) |
| bench10 | 30 | 1219 (3135) | 102 (130) | **11.5× [11.2–12.0]** | 808 (1470) | 73.5 (93.4) | 10.7× [10.5–11.0] | 103 (11.9×) |
| bench10 | 60 | 2367 (4340) | 203 (260) | **11.7× [11.4–11.7]** | 1593 (2705) | 146 (185) | 10.3× [9.9–10.9] | 205 (11.5×) |
| bench50 | 1 | 484 (3160) | 19.9 (30.6) | **23.0× [21.5–24.3]** | 368 (935) | 16.9 (30.3) | 21.8× [20.8–21.9] | 21.3 (22.8×) |
| bench50 | 8 | 1848 (4865) | 108 (145) | **17.2× [16.6–17.2]** | 1225 (2260) | 79.2 (102) | 15.5× [14.9–15.7] | 108 (17.2×) |
| bench50 | 30 | 5455 (9560) | 391 (670) | **14.0× [14.0–14.3]** | 3774 (5725) | 286 (480) | 13.0× [12.7–13.2] | 382 (14.3×) |
| bench50 | 60 | 10243 (13135) | 795 (1220) | **13.1× [12.9–13.2]** | 6819 (9055) | 572 (865) | 11.9× [11.8–11.9] | 786 (13.0×) |
| bench50_fire | 1 | 756 (3545) | 28.5 (46.7) | **26.5× [26.2–26.6]** | 589 (2045) | 23.6 (34.0) | 24.4× [23.7–25.0] | 28.5 (26.5×) |
| bench50_fire | 8 | 2777 (5785) | 155 (215) | **18.1× [17.9–18.7]** | 1925 (3560) | 118 (170) | 17.0× [16.4–17.8] | 158 (17.6×) |
| bench50_fire | 30 | 8509 (13820) | 606 (845) | **14.0× [14.0–14.2]** | 6123 (9145) | 455 (670) | 13.5× [13.2–13.5] | 598 (14.2×) |
| bench50_fire | 60 | 16417 (20840) | 1236 (1595) | **13.2× [13.1–13.3]** | 11360 (14790) | 952 (1270) | 11.9× [11.9–12.0] | 1226 (13.4×) |
| dense50 | 1 | 1547 (4885) | 84.1 (116) | **17.1× [16.9–18.4]** | 1222 (3410) | 75.0 (101) | 15.3× [15.3–16.3] | 85.5 (18.1×) |
| dense50 | 8 | 6847 (11375) | 646 (875) | **10.0× [9.8–10.6]** | 5418 (7465) | 584 (785) | 9.0× [8.8–9.3] | 647 (10.6×) |
| dense50 | 30 | 20249 (22935) | 2528 (3500) | **8.0× [7.8–8.0]** | 15983 (18895) | 2235 (2660) | 6.9× [6.8–7.2] | 2489 (8.1×) |
| dense50 | 60 | 41133 (85725) | 5080 (5970) | **7.7× [7.6–8.1]** | 30429 (33720) | 4660 (6560) | 6.5× [6.4–6.6] | 5040 (8.2×) |
| bench110 | 1 | 1701 (4635) | 64.9 (147) | **25.3× [24.9–26.2]** | 1243 (3275) | 53.7 (117) | 23.1× [22.8–25.2] | 60.9 (27.9×) |
| bench110 | 8 | 5534 (8710) | 332 (565) | **16.7× [16.3–18.2]** | 3843 (5505) | 240 (315) | 16.0× [15.7–16.3] | 321 (17.2×) |
| bench110 | 30 | 16749 (42585) | 1175 (1775) | **14.3× [13.9–14.8]** | 11082 (13430) | 876 (1310) | 13.1× [12.7–13.3] | 1145 (14.6×) |
| bench110 | 60 | 30900 (36380) | 2251 (2635) | **14.0× [13.7–14.1]** | 21592 (30670) | 1688 (1990) | 12.7× [12.6–12.8] | 2285 (13.5×) |
| dense110 | 1 | 3750 (7255) | 246 (330) | **14.0× [14.0–15.2]** | 2892 (4965) | 227 (305) | 12.8× [12.8–12.9] | 240 (15.6×) |
| dense110 | 8 | 15861 (22490) | 1942 (2505) | **8.2× [7.8–8.6]** | 14011 (18470) | 1775 (2275) | 7.3× [7.2–7.9] | 1896 (8.4×) |
| dense110 | 30 | 51547 (75865) | 7099 (9240) | **6.8× [6.7–7.3]** | 43069 (66920) | 6583 (8510) | 6.0× [5.9–6.5] | 7010 (7.4×) |
| dense110 | 60 | 99369 (146210) | 14596 (17990) | **6.8× [6.7–6.8]** | 81988 (214660) | 13631 (17240) | 5.7× [5.7–6.0] | 14231 (7.0×) |
| bench200 | 1 | 3448 (7795) | 110 (225) | **25.4× [25.2–31.5]** | 2451 (6280) | 93.5 (220) | 24.3× [24.2–26.2] | 109 (31.6×) |
| bench200 | 8 | 9233 (13250) | 558 (760) | **16.6× [15.8–16.6]** | 7091 (11595) | 434 (625) | 15.5× [15.1–16.3] | 561 (16.5×) |
| bench200 | 30 | 29830 (122210) | 1976 (2375) | **14.2× [13.0–15.1]** | 19000 (23470) | 1498 (1800) | 12.7× [12.7–12.9] | 1978 (15.1×) |
| bench200 | 60 | 51508 (66240) | 3902 (6215) | **13.2× [12.8–14.1]** | 35625 (47355) | 2961 (3735) | 12.0× [11.8–13.0] | 3877 (13.3×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 19.2× clears · K=8 13.5× clears · K=30 11.5× clears · K=60 11.7× clears
- bench50: K=1 23.0× clears · K=8 17.2× clears · K=30 14.0× clears · K=60 13.1× clears
- bench50_fire: K=1 26.5× clears · K=8 18.1× clears · K=30 14.0× clears · K=60 13.2× clears
- dense50: K=1 17.1× clears · K=8 10.0× clears · K=30 8.0× clears · K=60 7.7× clears
- bench110: K=1 25.3× clears · K=8 16.7× clears · K=30 14.3× clears · K=60 14.0× clears
- dense110: K=1 14.0× clears · K=8 8.2× clears · K=30 6.8× clears · K=60 6.8× clears
- bench200: K=1 25.4× clears · K=8 16.6× clears · K=30 14.2× clears · K=60 13.2× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 20 MiB / TS 25 MiB · bench50 wasm 20 MiB / TS 58 MiB · bench50_fire wasm 22 MiB / TS 84 MiB · dense50 wasm 37 MiB / TS 124 MiB · bench110 wasm 35 MiB / TS 138 MiB · dense110 wasm 67 MiB / TS 248 MiB · bench200 wasm 47 MiB / TS 219 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 1.81 | 0.64 | 0.96 | 2.78 | 14.7 | 52.1 | 103 | 3.53 | 20.3 | 73.3 | 146 | 19.1× (vs Chrome TS) |
| bench10 | native | native-default | 1.96 | 0.52 | 1.00 | 2.96 | 15.9 | 53.8 | 107 | 3.68 | 20.8 | 75.1 | 149 | 17.6× (vs Chrome TS) |
| bench10 | node | ts-full | 30.8 | 19.6 | 49.7 | 152 | 367 | 1039 | 2020 | 163 | 566 | 1728 | 3539 | not comparable |
| bench10 | node | ts-reduced | 29.7 | 18.2 | 45.3 | 122 | 370 | 1029 | 1965 | 161 | 579 | 1719 | 3206 | 1× |
| bench10 | node | wasm | 2.69 | 0.61 | 1.39 | 4.81 | 22.1 | 76.2 | 153 | 5.77 | 29.7 | 104 | 210 | 16.8× |
| bench10 | node | wasm-opt | 2.66 | 0.83 | 1.43 | 5.16 | 22.3 | 76.4 | 156 | 5.83 | 29.5 | 108 | 213 | 16.6× |
| bench10 | node | wasm-simd | 2.76 | 0.68 | 1.34 | 5.17 | 23.0 | 77.0 | 153 | 5.94 | 29.7 | 106 | 210 | 16.1× |
| bench10 | chrome-worker | ts-full | 23.3 | 5.55 | 35.9 | 87.8 | 269 | 828 | 1649 | 107 | 375 | 1220 | 2482 | not comparable |
| bench10 | chrome-worker | ts-reduced | 22.7 | 7.95 | 35.3 | 85.0 | 271 | 771 | 1500 | 106 | 364 | 1128 | 2282 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.7 | 8.03 | 36.5 | 85.8 | 261 | 806 | 1568 | 108 | 389 | 1198 | 2375 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.8 | 5.88 | 36.3 | 90.2 | 281 | 808 | 1593 | 111 | 388 | 1219 | 2367 | 1× |
| bench10 | chrome-worker | wasm | 2.56 | 0.84 | 1.31 | 4.61 | 20.9 | 73.1 | 146 | 5.53 | 28.3 | 101 | 201 | 13.4× |
| bench10 | chrome-worker | wasm | 2.56 | 0.56 | 1.32 | 4.61 | 21.1 | 75.0 | 158 | 5.53 | 28.5 | 104 | 203 | 13.3× |
| bench10 | chrome-worker | wasm | 2.57 | 0.88 | 1.31 | 4.79 | 22.2 | 73.5 | 146 | 5.89 | 28.7 | 102 | 203 | 12.7× |
| bench10 | chrome-worker | wasm-opt | 2.62 | 0.71 | 1.30 | 4.75 | 21.7 | 75.2 | 150 | 5.73 | 30.0 | 106 | 212 | 12.9× |
| bench10 | chrome-worker | wasm-simd | 2.55 | 0.69 | 1.24 | 4.61 | 21.2 | 74.1 | 147 | 5.61 | 29.0 | 103 | 205 | 13.2× |
| bench50 | native | native-cpu | 7.47 | 1.84 | 4.19 | 11.1 | 58.4 | 204 | 413 | 13.5 | 78.8 | 281 | 575 | 21.0× (vs Chrome TS) |
| bench50 | native | native-default | 7.73 | 2.54 | 4.44 | 11.7 | 60.4 | 211 | 431 | 14.0 | 80.6 | 289 | 589 | 20.3× (vs Chrome TS) |
| bench50 | node | ts-full | 137 | 47.3 | 226 | 471 | 1651 | 4654 | 8681 | 589 | 2451 | 7214 | 13553 | not comparable |
| bench50 | node | ts-reduced | 136 | 48.0 | 207 | 455 | 1586 | 4636 | 8777 | 615 | 2506 | 7186 | 13689 | 1× |
| bench50 | node | wasm | 10.5 | 2.45 | 6.17 | 17.0 | 81.7 | 282 | 572 | 20.3 | 109 | 386 | 784 | 19.4× |
| bench50 | node | wasm-opt | 10.6 | 2.48 | 6.15 | 16.9 | 81.0 | 283 | 577 | 20.2 | 108 | 386 | 778 | 19.6× |
| bench50 | node | wasm-simd | 10.8 | 2.49 | 6.06 | 16.8 | 82.0 | 284 | 585 | 20.8 | 111 | 409 | 794 | 19.3× |
| bench50 | chrome-worker | ts-full | 109 | 33.8 | 167 | 345 | 1303 | 3718 | 7148 | 456 | 1844 | 5614 | 11154 | not comparable |
| bench50 | chrome-worker | ts-reduced | 110 | 33.0 | 169 | 359 | 1233 | 3572 | 6684 | 456 | 1822 | 5332 | 10132 | 1× |
| bench50 | chrome-worker | ts-reduced | 108 | 33.5 | 168 | 342 | 1179 | 3500 | 6581 | 428 | 1760 | 5369 | 10087 | 1× |
| bench50 | chrome-worker | ts-reduced | 105 | 33.4 | 187 | 368 | 1225 | 3774 | 6819 | 484 | 1848 | 5455 | 10243 | 1× |
| bench50 | chrome-worker | wasm | 10.2 | 3.27 | 5.90 | 16.4 | 78.8 | 275 | 560 | 19.9 | 106 | 380 | 771 | 15.6× |
| bench50 | chrome-worker | wasm | 10.2 | 2.48 | 5.78 | 16.5 | 79.0 | 275 | 560 | 19.9 | 106 | 376 | 766 | 15.5× |
| bench50 | chrome-worker | wasm | 10.7 | 2.52 | 5.91 | 16.9 | 79.2 | 286 | 572 | 19.9 | 108 | 391 | 795 | 15.5× |
| bench50 | chrome-worker | wasm-opt | 10.6 | 4.18 | 5.80 | 16.9 | 80.2 | 278 | 567 | 20.2 | 107 | 383 | 828 | 15.3× |
| bench50 | chrome-worker | wasm-simd | 10.7 | 2.57 | 5.50 | 16.6 | 79.8 | 278 | 565 | 21.3 | 108 | 382 | 786 | 15.3× |
| bench50_fire | native | native-cpu | 12.2 | 4.01 | 5.73 | 16.2 | 85.1 | 317 | 662 | 19.8 | 114 | 427 | 904 | 22.6× (vs Chrome TS) |
| bench50_fire | native | native-default | 12.2 | 3.09 | 5.52 | 16.3 | 89.3 | 341 | 698 | 19.8 | 117 | 452 | 942 | 21.6× (vs Chrome TS) |
| bench50_fire | node | ts-full | 222 | 58.9 | 350 | 841 | 2813 | 8430 | 16150 | 1056 | 4027 | 12038 | 22792 | not comparable |
| bench50_fire | node | ts-reduced | 223 | 53.7 | 322 | 752 | 2841 | 7705 | 14924 | 1058 | 3861 | 11335 | 22061 | 1× |
| bench50_fire | node | wasm | 17.6 | 4.26 | 7.84 | 24.1 | 123 | 469 | 983 | 28.9 | 162 | 624 | 1262 | 23.0× |
| bench50_fire | node | wasm-opt | 17.5 | 3.48 | 7.76 | 24.1 | 122 | 469 | 997 | 28.7 | 158 | 618 | 1285 | 23.4× |
| bench50_fire | node | wasm-simd | 17.3 | 4.03 | 7.37 | 24.4 | 122 | 466 | 971 | 28.5 | 160 | 632 | 1286 | 23.3× |
| bench50_fire | chrome-worker | ts-full | 178 | 31.9 | 253 | 594 | 2109 | 6276 | 11527 | 771 | 2889 | 8933 | 16230 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 183 | 33.2 | 248 | 578 | 1992 | 6084 | 11285 | 761 | 2837 | 8553 | 16150 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 178 | 32.4 | 251 | 566 | 2084 | 5975 | 11212 | 752 | 2906 | 8522 | 16312 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 174 | 33.9 | 258 | 589 | 1925 | 6123 | 11360 | 756 | 2777 | 8509 | 16417 | 1× |
| bench50_fire | chrome-worker | wasm | 16.7 | 4.18 | 7.31 | 23.7 | 117 | 450 | 944 | 28.6 | 156 | 603 | 1233 | 16.4× |
| bench50_fire | chrome-worker | wasm | 16.8 | 4.15 | 7.31 | 23.9 | 117 | 454 | 942 | 28.6 | 156 | 610 | 1236 | 16.4× |
| bench50_fire | chrome-worker | wasm | 16.8 | 4.07 | 7.31 | 23.6 | 118 | 455 | 952 | 28.5 | 155 | 606 | 1236 | 16.4× |
| bench50_fire | chrome-worker | wasm-opt | 17.3 | 4.16 | 7.36 | 25.3 | 119 | 462 | 971 | 29.6 | 163 | 607 | 1288 | 16.2× |
| bench50_fire | chrome-worker | wasm-simd | 16.6 | 4.10 | 6.97 | 24.4 | 119 | 459 | 942 | 28.5 | 158 | 598 | 1226 | 16.2× |
| dense50 | native | native-cpu | 53.6 | 5.52 | 7.58 | 48.3 | 391 | 1581 | 3237 | 54.3 | 447 | 1793 | 3665 | 13.9× (vs Chrome TS) |
| dense50 | native | native-default | 53.9 | 5.44 | 7.78 | 49.1 | 394 | 1596 | 3274 | 55.2 | 449 | 1805 | 3681 | 13.8× (vs Chrome TS) |
| dense50 | node | ts-full | 630 | 103 | 1029 | 1964 | 7900 | 22592 | 40685 | 2330 | 10045 | 28504 | 56623 | not comparable |
| dense50 | node | ts-reduced | 647 | 94.5 | 997 | 1731 | 7644 | 21031 | 40650 | 2168 | 10603 | 28871 | 56221 | 1× |
| dense50 | node | wasm | 75.4 | 6.69 | 11.2 | 77.2 | 586 | 2284 | 4549 | 86.8 | 664 | 2622 | 5065 | 13.0× |
| dense50 | node | wasm-opt | 75.5 | 7.33 | 11.1 | 74.8 | 578 | 2230 | 4541 | 87.0 | 687 | 2631 | 5315 | 13.2× |
| dense50 | node | wasm-simd | 76.8 | 7.02 | 10.6 | 75.3 | 580 | 2219 | 4492 | 84.4 | 651 | 2494 | 5245 | 13.2× |
| dense50 | chrome-worker | ts-full | 504 | 70.3 | 662 | 1197 | 5449 | 16353 | 30935 | 1501 | 6674 | 21013 | 41005 | not comparable |
| dense50 | chrome-worker | ts-reduced | 455 | 70.5 | 663 | 1147 | 5076 | 15206 | 29177 | 1443 | 6391 | 19512 | 38330 | 1× |
| dense50 | chrome-worker | ts-reduced | 470 | 70.4 | 652 | 1155 | 5213 | 15423 | 29957 | 1464 | 6514 | 19883 | 38979 | 1× |
| dense50 | chrome-worker | ts-reduced | 479 | 69.4 | 682 | 1222 | 5418 | 15983 | 30429 | 1547 | 6847 | 20249 | 41133 | 1× |
| dense50 | chrome-worker | wasm | 75.4 | 6.63 | 10.3 | 75.1 | 575 | 2220 | 4570 | 85.1 | 652 | 2488 | 5039 | 9.4× |
| dense50 | chrome-worker | wasm | 75.2 | 6.62 | 10.2 | 75.5 | 577 | 2241 | 4539 | 85.5 | 650 | 2495 | 5054 | 9.4× |
| dense50 | chrome-worker | wasm | 75.9 | 6.63 | 10.5 | 75.0 | 584 | 2235 | 4660 | 84.1 | 646 | 2528 | 5080 | 9.3× |
| dense50 | chrome-worker | wasm-opt | 75.6 | 6.99 | 10.6 | 75.8 | 604 | 2253 | 4532 | 87.7 | 657 | 2500 | 5182 | 9.0× |
| dense50 | chrome-worker | wasm-simd | 75.0 | 6.71 | 9.99 | 76.4 | 573 | 2245 | 4538 | 85.5 | 647 | 2489 | 5040 | 9.5× |
| bench110 | native | native-cpu | 22.0 | 6.49 | 11.0 | 34.4 | 177 | 641 | 1302 | 42.5 | 240 | 912 | 1780 | 21.8× (vs Chrome TS) |
| bench110 | native | native-default | 22.1 | 6.22 | 11.7 | 35.2 | 180 | 644 | 1284 | 42.4 | 239 | 861 | 1730 | 21.3× (vs Chrome TS) |
| bench110 | node | ts-full | 429 | 137 | 662 | 1868 | 6130 | 16495 | 28694 | 2831 | 9751 | 24100 | 47286 | not comparable |
| bench110 | node | ts-reduced | 434 | 131 | 649 | 1824 | 5988 | 19012 | 32295 | 2420 | 10354 | 27220 | 53363 | 1× |
| bench110 | node | wasm | 30.1 | 8.60 | 17.1 | 55.0 | 251 | 887 | 1737 | 62.2 | 328 | 1206 | 2386 | 23.9× |
| bench110 | node | wasm-opt | 30.5 | 7.80 | 16.2 | 54.7 | 265 | 874 | 1740 | 61.8 | 345 | 1239 | 2334 | 22.6× |
| bench110 | node | wasm-simd | 29.5 | 8.03 | 15.4 | 50.8 | 265 | 937 | 1769 | 63.6 | 350 | 1248 | 2549 | 22.6× |
| bench110 | chrome-worker | ts-full | 317 | 90.4 | 506 | 1323 | 3875 | 10996 | 21316 | 1733 | 5490 | 16039 | 32057 | not comparable |
| bench110 | chrome-worker | ts-reduced | 317 | 87.1 | 498 | 1286 | 3951 | 11176 | 21347 | 1561 | 5774 | 16881 | 31654 | 1× |
| bench110 | chrome-worker | ts-reduced | 323 | 89.7 | 491 | 1163 | 3809 | 11003 | 21311 | 1539 | 5195 | 16430 | 32042 | 1× |
| bench110 | chrome-worker | ts-reduced | 318 | 88.9 | 509 | 1243 | 3843 | 11082 | 21592 | 1701 | 5534 | 16749 | 30900 | 1× |
| bench110 | chrome-worker | wasm | 28.7 | 8.59 | 15.8 | 51.0 | 242 | 841 | 1681 | 61.7 | 317 | 1141 | 2263 | 15.9× |
| bench110 | chrome-worker | wasm | 28.8 | 8.00 | 15.2 | 51.1 | 243 | 841 | 1687 | 61.8 | 320 | 1181 | 2268 | 15.8× |
| bench110 | chrome-worker | wasm | 28.5 | 8.61 | 15.9 | 53.7 | 240 | 876 | 1688 | 64.9 | 332 | 1175 | 2251 | 16.0× |
| bench110 | chrome-worker | wasm-opt | 28.9 | 8.23 | 15.3 | 51.8 | 244 | 845 | 1695 | 61.0 | 320 | 1184 | 2297 | 15.8× |
| bench110 | chrome-worker | wasm-simd | 28.9 | 8.92 | 14.6 | 51.1 | 243 | 845 | 1691 | 60.9 | 321 | 1145 | 2285 | 15.8× |
| dense110 | native | native-cpu | 161 | 11.9 | 18.1 | 158 | 1297 | 4778 | 9565 | 172 | 1387 | 5173 | 10724 | 10.8× (vs Chrome TS) |
| dense110 | native | native-default | 161 | 10.9 | 18.1 | 155 | 1283 | 4940 | 9878 | 170 | 1438 | 5380 | 11284 | 10.9× (vs Chrome TS) |
| dense110 | node | ts-full | 1741 | 244 | 2251 | 4727 | 19246 | 58805 | 111585 | 7060 | 25885 | 76522 | 162182 | not comparable |
| dense110 | node | ts-reduced | 3787 | 347 | 4548 | 5965 | 21914 | 62866 | 124136 | 6727 | 28880 | 88217 | 168778 | 1× |
| dense110 | node | wasm | 224 | 14.1 | 25.7 | 224 | 1788 | 6636 | 14171 | 246 | 1955 | 7339 | 15118 | 12.3× |
| dense110 | node | wasm-opt | 222 | 14.2 | 26.0 | 224 | 1798 | 6520 | 13344 | 244 | 1940 | 7219 | 14362 | 12.2× |
| dense110 | node | wasm-simd | 222 | 14.9 | 24.6 | 234 | 1757 | 6430 | 13203 | 254 | 1919 | 7041 | 14249 | 12.5× |
| dense110 | chrome-worker | ts-full | 1176 | 146 | 1569 | 3044 | 13038 | 39754 | 75708 | 3762 | 17098 | 48271 | 98349 | not comparable |
| dense110 | chrome-worker | ts-reduced | 1169 | 146 | 1507 | 2869 | 12802 | 38653 | 76163 | 3413 | 15003 | 47833 | 97153 | 1× |
| dense110 | chrome-worker | ts-reduced | 1158 | 148 | 1507 | 2868 | 12627 | 38113 | 74640 | 3384 | 16487 | 47962 | 96066 | 1× |
| dense110 | chrome-worker | ts-reduced | 1175 | 166 | 1491 | 2892 | 14011 | 43069 | 81988 | 3750 | 15861 | 51547 | 99369 | 1× |
| dense110 | chrome-worker | wasm | 220 | 14.9 | 23.6 | 224 | 1747 | 6486 | 13281 | 243 | 1926 | 7135 | 14346 | 8.0× |
| dense110 | chrome-worker | wasm | 219 | 14.0 | 23.3 | 223 | 1747 | 6472 | 13085 | 242 | 1911 | 7047 | 14329 | 8.0× |
| dense110 | chrome-worker | wasm | 224 | 14.1 | 23.6 | 227 | 1775 | 6583 | 13631 | 246 | 1942 | 7099 | 14596 | 7.9× |
| dense110 | chrome-worker | wasm-opt | 220 | 14.1 | 23.4 | 225 | 1752 | 6496 | 13384 | 245 | 1927 | 7093 | 14344 | 8.0× |
| dense110 | chrome-worker | wasm-simd | 219 | 14.0 | 22.8 | 221 | 1741 | 6424 | 13219 | 240 | 1896 | 7010 | 14231 | 8.0× |
| bench200 | native | native-cpu | 37.7 | 9.36 | 18.2 | 63.7 | 319 | 1108 | 2196 | 75.5 | 426 | 1466 | 2896 | 22.2× (vs Chrome TS) |
| bench200 | native | native-default | 38.3 | 12.4 | 19.3 | 65.9 | 330 | 1155 | 2287 | 78.0 | 435 | 1536 | 3043 | 21.5× (vs Chrome TS) |
| bench200 | node | ts-full | 794 | 232 | 1082 | 3683 | 10384 | 29508 | 52890 | 4946 | 16227 | 43036 | 91370 | not comparable |
| bench200 | node | ts-reduced | 801 | 256 | 1211 | 3984 | 11662 | 29114 | 55222 | 4914 | 16274 | 44449 | 83085 | 1× |
| bench200 | node | wasm | 53.2 | 11.4 | 27.3 | 97.2 | 455 | 1641 | 3091 | 110 | 596 | 2114 | 4008 | 25.6× |
| bench200 | node | wasm-opt | 51.3 | 11.0 | 26.6 | 96.8 | 452 | 1586 | 3051 | 110 | 596 | 2121 | 4007 | 25.8× |
| bench200 | node | wasm-simd | 52.1 | 11.1 | 24.6 | 95.3 | 457 | 1559 | 3105 | 109 | 579 | 2067 | 3998 | 25.5× |
| bench200 | chrome-worker | ts-full | 554 | 162 | 793 | 2502 | 7989 | 19957 | 37749 | 2987 | 9714 | 27814 | 53191 | not comparable |
| bench200 | chrome-worker | ts-reduced | 555 | 162 | 779 | 2253 | 6772 | 19432 | 38494 | 2700 | 9331 | 27798 | 54529 | 1× |
| bench200 | chrome-worker | ts-reduced | 556 | 159 | 833 | 2241 | 6752 | 19533 | 35601 | 2763 | 9196 | 26742 | 50959 | 1× |
| bench200 | chrome-worker | ts-reduced | 545 | 155 | 847 | 2451 | 7091 | 19000 | 35625 | 3448 | 9233 | 29830 | 51508 | 1× |
| bench200 | chrome-worker | wasm | 50.0 | 14.8 | 25.6 | 92.8 | 437 | 1504 | 2954 | 106 | 564 | 1962 | 3875 | 16.2× |
| bench200 | chrome-worker | wasm | 49.8 | 15.0 | 24.9 | 92.6 | 446 | 1535 | 3021 | 110 | 582 | 2056 | 3996 | 15.9× |
| bench200 | chrome-worker | wasm | 49.3 | 15.0 | 25.1 | 93.5 | 434 | 1498 | 2961 | 110 | 558 | 1976 | 3902 | 16.3× |
| bench200 | chrome-worker | wasm-opt | 50.5 | 11.6 | 25.2 | 92.7 | 442 | 1525 | 3077 | 112 | 568 | 2002 | 3976 | 16.0× |
| bench200 | chrome-worker | wasm-simd | 49.2 | 15.7 | 23.3 | 91.7 | 435 | 1503 | 2945 | 109 | 561 | 1978 | 3877 | 16.3× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.03 | 0.37 | 0.66 |
| bench10 | wasm | 0.03 | 0.39 | 0.80 |
| bench10 | wasm | 0.03 | 0.39 | 0.68 |
| bench10 | wasm-opt | 0.03 | 0.43 | 0.73 |
| bench10 | wasm-simd | 0.03 | 0.40 | 0.89 |
| bench50 | wasm | 0.04 | 1.48 | 2.26 |
| bench50 | wasm | 0.03 | 1.50 | 2.02 |
| bench50 | wasm | 0.03 | 1.38 | 2.01 |
| bench50 | wasm-opt | 0.03 | 1.44 | 1.97 |
| bench50 | wasm-simd | 0.03 | 1.49 | 1.78 |
| bench50_fire | wasm | 0.03 | 2.19 | 3.44 |
| bench50_fire | wasm | 0.04 | 2.30 | 3.00 |
| bench50_fire | wasm | 0.03 | 2.25 | 2.56 |
| bench50_fire | wasm-opt | 0.04 | 2.30 | 2.47 |
| bench50_fire | wasm-simd | 0.03 | 2.19 | 2.42 |
| dense50 | wasm | 0.04 | 3.18 | 5.51 |
| dense50 | wasm | 0.04 | 3.17 | 4.57 |
| dense50 | wasm | 0.03 | 2.87 | 4.71 |
| dense50 | wasm-opt | 0.04 | 3.11 | 3.65 |
| dense50 | wasm-simd | 0.03 | 2.86 | 3.98 |
| bench110 | wasm | 0.22 | 3.82 | 5.14 |
| bench110 | wasm | 0.21 | 4.01 | 5.09 |
| bench110 | wasm | 0.21 | 3.71 | 3.05 |
| bench110 | wasm-opt | 0.22 | 3.85 | 4.74 |
| bench110 | wasm-simd | 0.22 | 3.97 | 4.67 |
| dense110 | wasm | 0.03 | 7.39 | 9.15 |
| dense110 | wasm | 0.03 | 7.63 | 9.33 |
| dense110 | wasm | 0.03 | 7.83 | 8.30 |
| dense110 | wasm-opt | 0.03 | 7.52 | 8.35 |
| dense110 | wasm-simd | 0.03 | 7.25 | 7.28 |
| bench200 | wasm | 0.04 | 6.51 | 6.39 |
| bench200 | wasm | 0.04 | 6.27 | 6.96 |
| bench200 | wasm | 0.04 | 6.04 | 9.03 |
| bench200 | wasm-opt | 0.04 | 6.33 | 6.38 |
| bench200 | wasm-simd | 0.03 | 6.12 | 6.88 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 48 | 38.5 | 1.16 | 2.6% |
| bench10 | chrome-worker | ts-full | resim_k8 | 19 | 11.0 | 0.96 | 1.7% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 35 | 48.2 | 1.61 | 5.4% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 55 | 86.2 | 3.05 | 5.7% |
| bench10 | chrome-worker | ts-reduced | step | 48 | 40.3 | 1.59 | 2.7% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 18 | 12.0 | 1.51 | 1.9% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 35 | 52.4 | 2.04 | 6.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 59 | 87.2 | 1.67 | 5.8% |
| bench10 | chrome-worker | ts-reduced | step | 46 | 40.4 | 1.79 | 2.7% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 11.8 | 1.55 | 1.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 35 | 63.4 | 3.06 | 6.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 55 | 92.5 | 4.10 | 6.2% |
| bench10 | chrome-worker | ts-reduced | step | 48 | 40.2 | 1.11 | 2.7% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 16.3 | 4.37 | 2.3% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 36 | 54.4 | 2.00 | 5.9% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 57 | 83.8 | 2.24 | 5.6% |
| bench10 | node | ts-full | step | 132 | 73.9 | 5.24 | 4.9% |
| bench10 | node | ts-full | resim_k8 | 80 | 37.8 | 1.79 | 4.0% |
| bench10 | node | ts-full | rollback_k8 | 138 | 164.5 | 2.03 | 11.7% |
| bench10 | node | ts-full | rollback_k30 | 147 | 177.8 | 1.91 | 11.8% |
| bench10 | node | ts-reduced | step | 136 | 62.1 | 1.96 | 4.1% |
| bench10 | node | ts-reduced | resim_k8 | 80 | 40.4 | 2.37 | 4.1% |
| bench10 | node | ts-reduced | rollback_k8 | 140 | 187.4 | 9.11 | 12.5% |
| bench10 | node | ts-reduced | rollback_k30 | 148 | 183.0 | 2.06 | 12.2% |
| bench50 | chrome-worker | ts-full | step | 6 | 6.5 | 1.20 | 2.9% |
| bench50 | chrome-worker | ts-full | resim_k8 | 39 | 48.8 | 5.20 | 3.3% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 51 | 127.0 | 4.29 | 8.4% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 50 | 121.4 | 5.49 | 8.1% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 8.2 | 1.90 | 3.6% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 40 | 36.4 | 2.28 | 2.4% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 53 | 113.1 | 3.13 | 7.5% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 53 | 109.4 | 2.67 | 7.3% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 7.6 | 2.33 | 3.4% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 42 | 38.6 | 2.36 | 2.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 54 | 114.6 | 2.95 | 7.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 53 | 116.4 | 2.97 | 7.7% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 5.4 | 0.99 | 2.5% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 41 | 38.0 | 1.22 | 2.5% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 50 | 121.7 | 3.08 | 8.1% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 50 | 120.9 | 4.02 | 8.0% |
| bench50 | node | ts-full | step | 22 | 15.6 | 1.01 | 5.5% |
| bench50 | node | ts-full | resim_k8 | 122 | 83.6 | 2.20 | 5.6% |
| bench50 | node | ts-full | rollback_k8 | 139 | 184.0 | 5.35 | 12.3% |
| bench50 | node | ts-full | rollback_k30 | 141 | 175.9 | 3.41 | 11.7% |
| bench50 | node | ts-reduced | step | 22 | 12.6 | 0.71 | 4.5% |
| bench50 | node | ts-reduced | resim_k8 | 125 | 72.4 | 0.92 | 4.8% |
| bench50 | node | ts-reduced | rollback_k8 | 132 | 165.1 | 3.05 | 11.0% |
| bench50 | node | ts-reduced | rollback_k30 | 138 | 171.4 | 3.04 | 11.4% |
| bench50_fire | chrome-worker | ts-full | step | 11 | 12.7 | 1.35 | 3.5% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 38 | 52.5 | 2.82 | 3.5% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 45 | 111.9 | 6.44 | 7.4% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 49 | 111.2 | 4.68 | 7.3% |
| bench50_fire | chrome-worker | ts-reduced | step | 10 | 12.2 | 1.35 | 3.3% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 38 | 55.9 | 4.75 | 3.7% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 47 | 104.6 | 5.66 | 7.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 108.8 | 4.16 | 7.2% |
| bench50_fire | chrome-worker | ts-reduced | step | 10 | 11.6 | 1.32 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 37 | 62.2 | 3.59 | 4.1% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 45 | 106.5 | 5.70 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 109.7 | 3.03 | 7.3% |
| bench50_fire | chrome-worker | ts-reduced | step | 10 | 10.6 | 1.15 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 40 | 50.5 | 1.58 | 3.4% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 48 | 115.5 | 2.74 | 7.7% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 114.0 | 2.73 | 7.6% |
| bench50_fire | node | ts-full | step | 37 | 29.6 | 1.05 | 6.5% |
| bench50_fire | node | ts-full | resim_k8 | 108 | 131.7 | 2.09 | 8.8% |
| bench50_fire | node | ts-full | rollback_k8 | 124 | 181.0 | 5.29 | 12.0% |
| bench50_fire | node | ts-full | rollback_k30 | 135 | 189.8 | 2.65 | 12.6% |
| bench50_fire | node | ts-reduced | step | 37 | 31.7 | 1.03 | 7.0% |
| bench50_fire | node | ts-reduced | resim_k8 | 110 | 145.2 | 4.25 | 9.7% |
| bench50_fire | node | ts-reduced | rollback_k8 | 130 | 209.1 | 4.45 | 13.9% |
| bench50_fire | node | ts-reduced | rollback_k30 | 141 | 177.1 | 2.32 | 11.8% |
| dense50 | chrome-worker | ts-full | step | 27 | 33.4 | 1.49 | 3.3% |
| dense50 | chrome-worker | ts-full | resim_k8 | 39 | 57.8 | 1.99 | 3.8% |
| dense50 | chrome-worker | ts-full | rollback_k8 | 47 | 91.8 | 3.71 | 6.1% |
| dense50 | chrome-worker | ts-full | rollback_k30 | 48 | 97.8 | 3.44 | 6.2% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 31.9 | 1.47 | 3.5% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 42 | 55.3 | 1.81 | 3.7% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 48 | 90.6 | 2.56 | 6.0% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 50 | 92.1 | 3.26 | 6.1% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 31.2 | 1.60 | 3.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 41 | 57.0 | 1.94 | 3.8% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 48 | 91.7 | 2.80 | 6.1% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 49 | 90.7 | 2.93 | 6.0% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 35.5 | 1.46 | 3.7% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 40 | 55.1 | 1.79 | 3.7% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 45 | 108.6 | 3.23 | 7.2% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 48 | 97.7 | 2.78 | 6.4% |
| dense50 | node | ts-full | step | 105 | 100.2 | 3.90 | 7.9% |
| dense50 | node | ts-full | resim_k8 | 112 | 167.3 | 4.23 | 11.1% |
| dense50 | node | ts-full | rollback_k8 | 122 | 221.1 | 2.23 | 14.6% |
| dense50 | node | ts-full | rollback_k30 | 175 | 266.1 | 9.06 | 12.7% |
| dense50 | node | ts-reduced | step | 104 | 139.8 | 1.94 | 10.7% |
| dense50 | node | ts-reduced | resim_k8 | 115 | 155.6 | 2.56 | 10.3% |
| dense50 | node | ts-reduced | rollback_k8 | 115 | 246.2 | 6.33 | 16.4% |
| dense50 | node | ts-reduced | rollback_k30 | 175 | 268.2 | 5.08 | 12.8% |
| bench110 | chrome-worker | ts-full | step | 18 | 18.8 | 1.21 | 2.9% |
| bench110 | chrome-worker | ts-full | resim_k8 | 38 | 50.7 | 1.87 | 3.4% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 47 | 116.2 | 4.08 | 7.7% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 49 | 102.9 | 2.48 | 6.8% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 18.4 | 1.44 | 2.9% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 37 | 44.2 | 1.86 | 2.9% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 45 | 111.4 | 5.40 | 7.4% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 49 | 114.6 | 3.84 | 7.5% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 20.6 | 1.27 | 3.1% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 39 | 47.2 | 1.38 | 3.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 101.6 | 4.46 | 6.7% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 51 | 108.4 | 3.16 | 7.2% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 20.7 | 1.32 | 3.2% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 39 | 46.1 | 1.37 | 3.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 47 | 130.8 | 3.25 | 8.7% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 48 | 140.0 | 17.15 | 9.3% |
| bench110 | node | ts-full | step | 64 | 63.3 | 1.16 | 7.3% |
| bench110 | node | ts-full | resim_k8 | 107 | 170.2 | 4.92 | 11.3% |
| bench110 | node | ts-full | rollback_k8 | 108 | 303.7 | 4.82 | 20.0% |
| bench110 | node | ts-full | rollback_k30 | 141 | 284.6 | 6.66 | 16.5% |
| bench110 | node | ts-reduced | step | 64 | 79.0 | 2.18 | 8.9% |
| bench110 | node | ts-reduced | resim_k8 | 106 | 187.7 | 2.65 | 12.5% |
| bench110 | node | ts-reduced | rollback_k8 | 101 | 270.5 | 7.47 | 18.0% |
| bench110 | node | ts-reduced | rollback_k30 | 139 | 342.1 | 7.24 | 17.7% |
| dense110 | chrome-worker | ts-full | step | 46 | 53.8 | 1.61 | 3.6% |
| dense110 | chrome-worker | ts-full | resim_k8 | 43 | 54.1 | 1.47 | 3.6% |
| dense110 | chrome-worker | ts-full | rollback_k8 | 48 | 98.5 | 2.43 | 6.5% |
| dense110 | chrome-worker | ts-full | rollback_k30 | 116 | 230.3 | 3.94 | 6.4% |
| dense110 | chrome-worker | ts-reduced | step | 46 | 47.0 | 1.40 | 3.1% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 44 | 58.3 | 1.53 | 3.9% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 46 | 102.9 | 5.63 | 6.8% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 117 | 233.5 | 5.37 | 6.5% |
| dense110 | chrome-worker | ts-reduced | step | 46 | 50.1 | 1.32 | 3.3% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 44 | 59.6 | 1.59 | 3.9% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 47 | 101.7 | 5.10 | 6.7% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 116 | 234.6 | 5.00 | 6.6% |
| dense110 | chrome-worker | ts-reduced | step | 46 | 56.8 | 1.67 | 3.8% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 40 | 115.0 | 5.91 | 7.6% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 43 | 211.7 | 99.51 | 14.1% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 116 | 344.3 | 12.54 | 9.0% |
| dense110 | node | ts-full | step | 119 | 132.9 | 2.33 | 8.8% |
| dense110 | node | ts-full | resim_k8 | 132 | 206.5 | 2.96 | 12.5% |
| dense110 | node | ts-full | rollback_k8 | 155 | 392.2 | 3.61 | 19.6% |
| dense110 | node | ts-full | rollback_k30 | 438 | 918.0 | 8.41 | 16.8% |
| dense110 | node | ts-reduced | step | 56 | 243.7 | 50.46 | 16.2% |
| dense110 | node | ts-reduced | resim_k8 | 132 | 318.7 | 4.30 | 17.0% |
| dense110 | node | ts-reduced | rollback_k8 | 155 | 384.7 | 3.56 | 17.3% |
| dense110 | node | ts-reduced | rollback_k30 | 436 | 1165.4 | 11.93 | 18.6% |
| bench200 | chrome-worker | ts-full | step | 33 | 34.0 | 1.26 | 3.0% |
| bench200 | chrome-worker | ts-full | resim_k8 | 35 | 55.1 | 3.89 | 3.7% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 46 | 108.9 | 5.43 | 7.2% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 65 | 151.1 | 3.61 | 7.5% |
| bench200 | chrome-worker | ts-reduced | step | 33 | 33.4 | 1.27 | 3.0% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 41 | 53.5 | 1.48 | 3.5% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 113.6 | 3.00 | 7.5% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 64 | 148.4 | 4.23 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 33 | 34.1 | 1.51 | 3.0% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 40 | 54.7 | 4.67 | 3.6% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 111.6 | 2.66 | 7.4% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 65 | 144.7 | 3.12 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 32 | 35.5 | 1.44 | 3.2% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 39 | 277.9 | 182.81 | 16.3% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 117.3 | 3.14 | 7.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 64 | 249.6 | 85.63 | 12.1% |
| bench200 | node | ts-full | step | 112 | 128.2 | 2.26 | 8.5% |
| bench200 | node | ts-full | resim_k8 | 126 | 173.6 | 2.63 | 11.4% |
| bench200 | node | ts-full | rollback_k8 | 120 | 323.3 | 7.03 | 21.4% |
| bench200 | node | ts-full | rollback_k30 | 247 | 564.6 | 7.98 | 18.6% |
| bench200 | node | ts-reduced | step | 110 | 181.7 | 3.12 | 12.1% |
| bench200 | node | ts-reduced | resim_k8 | 115 | 232.4 | 5.90 | 15.2% |
| bench200 | node | ts-reduced | rollback_k8 | 118 | 301.6 | 3.60 | 19.9% |
| bench200 | node | ts-reduced | rollback_k30 | 245 | 620.5 | 10.32 | 19.7% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- bench10: rollbackTo 662 µs (p99 2503) vs rollback_k8 579 µs (14%)
- bench110: rollbackTo 9601 µs (p99 18132) vs rollback_k8 10354 µs (-7%)
- bench200: rollbackTo 17156 µs (p99 31553) vs rollback_k8 16274 µs (5%)
- bench50: rollbackTo 2545 µs (p99 5509) vs rollback_k8 2506 µs (2%)
- bench50_fire: rollbackTo 3805 µs (p99 7744) vs rollback_k8 3861 µs (-1%)
- dense110: rollbackTo 30278 µs (p99 48790) vs rollback_k8 28880 µs (5%)
- dense50: rollbackTo 10413 µs (p99 17700) vs rollback_k8 10603 µs (-2%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 1282.2 KiB | 419.3 KiB | 314.6 KiB |
| wasm-simd | 1495.2 KiB | 447.9 KiB | 333.5 KiB |
| wasm | 1504.1 KiB | 449.3 KiB | 333.2 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 17.5 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 16.3 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 13.4 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 13.5 | true | 8 |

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
- in-bench rollback checks (state after the last timed resim = straight run): all ok (1120 checks)
