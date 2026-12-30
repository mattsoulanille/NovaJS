# Rust-core benchmark (escorts stage)

After the Opus 5.6 dense performance pass (merged 229b1182), union stage `escorts` (130 systems), **TS = reduced world at oracle 6ea1ade8**. Before: `RESULTS_WAVE3_2026-12-24.md` (ea78be1a).


2026-12-24T10:51:39.910Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 1.03 2.14 2.63 · after 1.18 1.25 1.17
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git 229b118206
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 110 (175) | 5.61 (7.93) | **19.5× [19.1–19.7]** | 87.5 (128) | 4.70 (6.79) | 18.6× [18.5–18.7] | 5.54 (19.8×) |
| bench10 | 8 | 385 (1980) | 29.2 (37.1) | **13.2× [13.0–13.2]** | 275 (665) | 21.5 (27.4) | 12.5× [12.4–12.8] | 29.2 (13.2×) |
| bench10 | 30 | 1171 (2830) | 103 (132) | **11.3× [11.2–11.4]** | 800 (1535) | 75.1 (96.0) | 10.4× [10.3–10.7] | 104 (11.3×) |
| bench10 | 60 | 2299 (4470) | 206 (260) | **11.1× [10.8–11.2]** | 1562 (2570) | 150 (190) | 10.2× [10.1–10.4] | 207 (11.1×) |
| bench50 | 1 | 440 (2690) | 20.0 (30.0) | **21.8× [21.2–22.0]** | 343 (1125) | 16.8 (27.5) | 20.3× [20.0–20.4] | 20.0 (22.0×) |
| bench50 | 8 | 1800 (4535) | 107 (145) | **16.7× [16.2–16.8]** | 1214 (2325) | 80.6 (104) | 15.0× [14.7–15.1] | 108 (16.7×) |
| bench50 | 30 | 5350 (8750) | 382 (505) | **13.9× [13.9–14.0]** | 3571 (5285) | 279 (370) | 12.6× [12.5–12.8] | 386 (13.8×) |
| bench50 | 60 | 10140 (14020) | 778 (980) | **13.0× [12.8–13.3]** | 6923 (9390) | 576 (725) | 11.8× [11.7–12.0] | 788 (12.9×) |
| bench50_fire | 1 | 758 (3615) | 28.4 (44.8) | **25.5× [24.6–26.7]** | 584 (2115) | 23.8 (37.4) | 23.9× [23.6–24.5] | 28.4 (26.7×) |
| bench50_fire | 8 | 2750 (5790) | 158 (230) | **17.1× [17.0–17.4]** | 1986 (3660) | 121 (175) | 16.2× [15.9–16.5] | 158 (17.4×) |
| bench50_fire | 30 | 8453 (12110) | 608 (840) | **13.8× [13.7–13.9]** | 5934 (9010) | 470 (675) | 12.8× [12.6–13.0] | 615 (13.7×) |
| bench50_fire | 60 | 16222 (20495) | 1253 (1600) | **12.9× [12.9–13.2]** | 11797 (15105) | 965 (1285) | 11.6× [11.5–12.2] | 1247 (13.0×) |
| dense50 | 1 | 1718 (4725) | 60.5 (83.3) | **24.1× [23.1–28.4]** | 1208 (3210) | 52.0 (69.1) | 22.7× [22.0–23.2] | 60.3 (28.5×) |
| dense50 | 8 | 6656 (9720) | 411 (540) | **15.9× [15.5–16.2]** | 5315 (7575) | 337 (450) | 15.1× [15.1–15.8] | 417 (16.0×) |
| dense50 | 30 | 20527 (44320) | 1599 (1830) | **12.6× [12.2–12.8]** | 15579 (20835) | 1337 (1525) | 11.4× [11.3–11.7] | 1609 (12.8×) |
| dense50 | 60 | 38422 (43515) | 3268 (3800) | **11.8× [11.7–12.2]** | 29858 (33870) | 2751 (3185) | 10.8× [10.7–10.9] | 3248 (11.8×) |
| bench110 | 1 | 1739 (4990) | 61.9 (105) | **25.5× [23.3–28.1]** | 1266 (3095) | 51.8 (90.4) | 24.3× [23.2–24.4] | 60.6 (28.7×) |
| bench110 | 8 | 5560 (8815) | 321 (405) | **17.3× [16.7–17.4]** | 3868 (5595) | 244 (320) | 15.8× [15.7–15.8] | 323 (17.2×) |
| bench110 | 30 | 17969 (81505) | 1150 (1310) | **14.3× [14.2–15.6]** | 11224 (14035) | 852 (980) | 12.9× [12.7–13.2] | 1156 (15.6×) |
| bench110 | 60 | 31051 (37755) | 2285 (2635) | **13.6× [13.3–13.6]** | 21096 (24420) | 1724 (2270) | 12.2× [12.0–12.6] | 2293 (13.5×) |
| dense110 | 1 | 3579 (7150) | 143 (210) | **24.5× [24.2–24.9]** | 2987 (5500) | 125 (160) | 23.9× [23.4–23.9] | 143 (25.1×) |
| dense110 | 8 | 15953 (19505) | 1031 (1255) | **15.6× [15.5–16.0]** | 13257 (16800) | 879 (1065) | 14.7× [14.4–15.1] | 1035 (15.4×) |
| dense110 | 30 | 53102 (179480) | 3796 (4600) | **12.5× [12.4–14.0]** | 39268 (45970) | 3230 (3910) | 11.8× [11.6–12.2] | 3785 (14.0×) |
| dense110 | 60 | 97034 (114400) | 7804 (10740) | **12.4× [12.3–12.4]** | 75581 (85295) | 6540 (7710) | 11.3× [11.2–11.6] | 7745 (12.5×) |
| bench200 | 1 | 2617 (7015) | 112 (235) | **23.7× [23.5–28.5]** | 2111 (4975) | 94.5 (195) | 22.3× [22.2–24.3] | 108 (24.3×) |
| bench200 | 8 | 10835 (14525) | 570 (775) | **16.0× [15.7–19.0]** | 6919 (10695) | 442 (630) | 15.2× [15.1–15.7] | 569 (19.0×) |
| bench200 | 30 | 27029 (34305) | 2007 (2390) | **13.3× [13.2–13.5]** | 18785 (22600) | 1528 (1815) | 12.3× [12.3–12.7] | 1998 (13.5×) |
| bench200 | 60 | 51531 (67795) | 3937 (4895) | **13.0× [12.9–13.1]** | 36844 (46545) | 3033 (3790) | 12.1× [11.8–12.1] | 3921 (13.1×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 19.5× clears · K=8 13.2× clears · K=30 11.3× clears · K=60 11.1× clears
- bench50: K=1 21.8× clears · K=8 16.7× clears · K=30 13.9× clears · K=60 13.0× clears
- bench50_fire: K=1 25.5× clears · K=8 17.1× clears · K=30 13.8× clears · K=60 12.9× clears
- dense50: K=1 24.1× clears · K=8 15.9× clears · K=30 12.6× clears · K=60 11.8× clears
- bench110: K=1 25.5× clears · K=8 17.3× clears · K=30 14.3× clears · K=60 13.6× clears
- dense110: K=1 24.5× clears · K=8 15.6× clears · K=30 12.5× clears · K=60 12.4× clears
- bench200: K=1 23.7× clears · K=8 16.0× clears · K=30 13.3× clears · K=60 13.0× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 20 MiB / TS 25 MiB · bench50 wasm 20 MiB / TS 58 MiB · bench50_fire wasm 21 MiB / TS 79 MiB · dense50 wasm 35 MiB / TS 123 MiB · bench110 wasm 35 MiB / TS 137 MiB · dense110 wasm 67 MiB / TS 247 MiB · bench200 wasm 48 MiB / TS 215 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 1.84 | 0.74 | 0.93 | 2.80 | 14.9 | 52.8 | 105 | 3.50 | 20.6 | 74.8 | 148 | 18.5× (vs Chrome TS) |
| bench10 | native | native-default | 1.89 | 0.65 | 0.96 | 2.89 | 15.4 | 54.4 | 107 | 3.60 | 21.1 | 75.6 | 150 | 17.9× (vs Chrome TS) |
| bench10 | node | ts-full | 30.4 | 18.0 | 44.7 | 127 | 364 | 1058 | 2044 | 158 | 564 | 1767 | 3307 | not comparable |
| bench10 | node | ts-reduced | 29.4 | 17.3 | 45.5 | 124 | 357 | 1025 | 1980 | 153 | 557 | 1698 | 3209 | 1× |
| bench10 | node | wasm | 2.74 | 0.87 | 1.42 | 4.86 | 22.7 | 79.1 | 157 | 5.83 | 30.4 | 108 | 216 | 15.7× |
| bench10 | node | wasm-opt | 2.68 | 0.85 | 1.39 | 4.79 | 22.2 | 77.0 | 153 | 5.70 | 29.6 | 105 | 211 | 16.1× |
| bench10 | node | wasm-simd | 2.73 | 0.91 | 1.30 | 4.79 | 22.5 | 78.5 | 155 | 5.77 | 30.0 | 106 | 213 | 15.9× |
| bench10 | chrome-worker | ts-full | 23.1 | 6.03 | 35.8 | 86.6 | 266 | 790 | 1557 | 109 | 370 | 1177 | 2269 | not comparable |
| bench10 | chrome-worker | ts-reduced | 22.4 | 5.94 | 36.4 | 86.7 | 266 | 774 | 1532 | 107 | 384 | 1154 | 2288 | 1× |
| bench10 | chrome-worker | ts-reduced | 22.6 | 8.26 | 36.4 | 87.8 | 270 | 786 | 1530 | 110 | 376 | 1169 | 2262 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.2 | 5.48 | 35.9 | 87.5 | 275 | 800 | 1562 | 110 | 385 | 1171 | 2299 | 1× |
| bench10 | chrome-worker | wasm | 2.62 | 0.84 | 1.31 | 4.68 | 21.5 | 75.1 | 151 | 5.59 | 29.2 | 103 | 211 | 12.8× |
| bench10 | chrome-worker | wasm | 2.61 | 0.50 | 1.35 | 4.70 | 21.6 | 75.3 | 150 | 5.57 | 28.9 | 103 | 205 | 12.7× |
| bench10 | chrome-worker | wasm | 2.61 | 0.91 | 1.29 | 4.70 | 21.5 | 75.1 | 150 | 5.61 | 29.2 | 103 | 206 | 12.8× |
| bench10 | chrome-worker | wasm-opt | 2.63 | 1.01 | 1.29 | 4.68 | 21.7 | 75.7 | 150 | 5.61 | 29.6 | 104 | 208 | 12.6× |
| bench10 | chrome-worker | wasm-simd | 2.63 | 0.67 | 1.23 | 4.61 | 21.5 | 75.4 | 151 | 5.54 | 29.2 | 104 | 207 | 12.8× |
| bench50 | native | native-cpu | 7.61 | 2.21 | 4.26 | 11.2 | 59.0 | 207 | 419 | 13.7 | 79.3 | 284 | 582 | 20.6× (vs Chrome TS) |
| bench50 | native | native-default | 7.83 | 2.99 | 4.38 | 11.4 | 60.6 | 212 | 433 | 13.9 | 80.8 | 290 | 589 | 20.0× (vs Chrome TS) |
| bench50 | node | ts-full | 136 | 83.0 | 221 | 457 | 1608 | 4615 | 8779 | 622 | 2420 | 7329 | 13593 | not comparable |
| bench50 | node | ts-reduced | 132 | 47.8 | 206 | 454 | 1589 | 4550 | 8642 | 631 | 2416 | 7191 | 13490 | 1× |
| bench50 | node | wasm | 10.9 | 2.97 | 6.15 | 17.0 | 83.6 | 291 | 590 | 20.5 | 111 | 394 | 803 | 19.0× |
| bench50 | node | wasm-opt | 10.8 | 3.86 | 6.08 | 17.0 | 82.7 | 287 | 582 | 20.3 | 109 | 389 | 789 | 19.2× |
| bench50 | node | wasm-simd | 10.8 | 3.99 | 5.81 | 16.9 | 83.1 | 290 | 589 | 20.4 | 109 | 393 | 796 | 19.1× |
| bench50 | chrome-worker | ts-full | 109 | 32.7 | 168 | 350 | 1240 | 3664 | 6995 | 427 | 1837 | 5463 | 10031 | not comparable |
| bench50 | chrome-worker | ts-reduced | 103 | 32.5 | 164 | 340 | 1200 | 3485 | 6641 | 438 | 1735 | 5285 | 9927 | 1× |
| bench50 | chrome-worker | ts-reduced | 110 | 33.9 | 164 | 334 | 1182 | 3521 | 6778 | 427 | 1784 | 5320 | 10351 | 1× |
| bench50 | chrome-worker | ts-reduced | 106 | 31.7 | 169 | 343 | 1214 | 3571 | 6923 | 440 | 1800 | 5350 | 10140 | 1× |
| bench50 | chrome-worker | wasm | 10.5 | 2.50 | 5.78 | 16.7 | 80.2 | 279 | 570 | 20.1 | 107 | 381 | 777 | 15.1× |
| bench50 | chrome-worker | wasm | 10.5 | 2.48 | 5.79 | 16.7 | 80.5 | 280 | 573 | 20.1 | 107 | 382 | 781 | 15.1× |
| bench50 | chrome-worker | wasm | 10.5 | 2.45 | 5.77 | 16.8 | 80.6 | 279 | 576 | 20.0 | 107 | 382 | 778 | 15.1× |
| bench50 | chrome-worker | wasm-opt | 10.6 | 3.17 | 5.78 | 16.9 | 81.2 | 284 | 579 | 20.3 | 110 | 390 | 796 | 14.9× |
| bench50 | chrome-worker | wasm-simd | 10.5 | 3.98 | 5.44 | 16.8 | 80.9 | 284 | 577 | 20.0 | 108 | 386 | 788 | 15.0× |
| bench50_fire | native | native-cpu | 12.0 | 2.53 | 5.36 | 15.8 | 85.7 | 322 | 668 | 19.3 | 114 | 431 | 886 | 23.2× (vs Chrome TS) |
| bench50_fire | native | native-default | 12.3 | 3.90 | 5.52 | 16.3 | 88.3 | 332 | 687 | 19.8 | 117 | 441 | 904 | 22.5× (vs Chrome TS) |
| bench50_fire | node | ts-full | 221 | 54.4 | 336 | 760 | 2799 | 7755 | 14745 | 1015 | 3819 | 11593 | 21713 | not comparable |
| bench50_fire | node | ts-reduced | 220 | 55.5 | 318 | 761 | 2770 | 7745 | 14145 | 1042 | 3810 | 11410 | 21678 | 1× |
| bench50_fire | node | wasm | 17.7 | 3.99 | 7.92 | 24.2 | 124 | 476 | 990 | 28.9 | 163 | 630 | 1273 | 22.4× |
| bench50_fire | node | wasm-opt | 17.5 | 3.97 | 7.80 | 24.0 | 123 | 478 | 981 | 28.7 | 159 | 617 | 1258 | 22.5× |
| bench50_fire | node | wasm-simd | 17.4 | 4.01 | 7.31 | 23.7 | 123 | 470 | 981 | 28.4 | 161 | 621 | 1265 | 22.5× |
| bench50_fire | chrome-worker | ts-full | 181 | 32.6 | 256 | 580 | 2018 | 5986 | 11308 | 736 | 2759 | 8354 | 16520 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 180 | 31.4 | 252 | 577 | 1952 | 6118 | 11176 | 732 | 2734 | 8532 | 16139 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 176 | 32.0 | 247 | 565 | 1922 | 5988 | 11160 | 717 | 2712 | 8504 | 16620 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 178 | 31.5 | 258 | 584 | 1986 | 5934 | 11797 | 758 | 2750 | 8453 | 16222 | 1× |
| bench50_fire | chrome-worker | wasm | 17.2 | 4.15 | 7.30 | 24.1 | 120 | 471 | 969 | 28.7 | 159 | 616 | 1255 | 16.5× |
| bench50_fire | chrome-worker | wasm | 17.2 | 3.57 | 7.36 | 23.9 | 121 | 467 | 965 | 29.1 | 160 | 622 | 1255 | 16.5× |
| bench50_fire | chrome-worker | wasm | 17.1 | 4.08 | 7.29 | 23.8 | 121 | 470 | 965 | 28.4 | 158 | 608 | 1253 | 16.5× |
| bench50_fire | chrome-worker | wasm-opt | 17.2 | 4.17 | 7.35 | 23.9 | 121 | 474 | 963 | 28.9 | 160 | 612 | 1257 | 16.4× |
| bench50_fire | chrome-worker | wasm-simd | 17.0 | 4.08 | 6.92 | 23.8 | 122 | 463 | 964 | 28.4 | 158 | 615 | 1247 | 16.3× |
| dense50 | native | native-cpu | 31.3 | 6.43 | 7.56 | 33.6 | 228 | 911 | 1897 | 39.7 | 281 | 1110 | 2304 | 23.3× (vs Chrome TS) |
| dense50 | native | native-default | 32.0 | 6.27 | 8.30 | 34.9 | 236 | 932 | 1941 | 40.8 | 287 | 1138 | 2344 | 22.6× (vs Chrome TS) |
| dense50 | node | ts-full | 636 | 99.1 | 955 | 1708 | 7538 | 21185 | 41147 | 2203 | 10119 | 28584 | 56785 | not comparable |
| dense50 | node | ts-reduced | 641 | 92.7 | 966 | 1693 | 7400 | 20854 | 39295 | 2244 | 10084 | 27773 | 54885 | 1× |
| dense50 | node | wasm | 46.0 | 8.15 | 11.2 | 51.7 | 344 | 1345 | 2774 | 60.0 | 416 | 1609 | 3289 | 21.5× |
| dense50 | node | wasm-opt | 46.2 | 7.92 | 11.1 | 51.8 | 345 | 1355 | 2797 | 59.8 | 414 | 1610 | 3291 | 21.4× |
| dense50 | node | wasm-simd | 46.0 | 6.68 | 10.5 | 51.6 | 344 | 1347 | 2783 | 59.7 | 414 | 1604 | 3277 | 21.5× |
| dense50 | chrome-worker | ts-full | 469 | 71.7 | 669 | 1191 | 5238 | 15528 | 30339 | 1443 | 6542 | 20665 | 39590 | not comparable |
| dense50 | chrome-worker | ts-reduced | 465 | 69.6 | 659 | 1187 | 5187 | 15269 | 29721 | 1495 | 6603 | 20054 | 39759 | 1× |
| dense50 | chrome-worker | ts-reduced | 458 | 70.8 | 656 | 1152 | 5171 | 15186 | 29564 | 1413 | 6400 | 19572 | 38016 | 1× |
| dense50 | chrome-worker | ts-reduced | 475 | 72.8 | 698 | 1208 | 5315 | 15579 | 29858 | 1718 | 6656 | 20527 | 38422 | 1× |
| dense50 | chrome-worker | wasm | 45.8 | 8.02 | 10.4 | 52.3 | 344 | 1339 | 2755 | 62.1 | 415 | 1596 | 3267 | 15.5× |
| dense50 | chrome-worker | wasm | 45.7 | 6.69 | 10.3 | 52.4 | 342 | 1339 | 2758 | 61.2 | 412 | 1598 | 3263 | 15.6× |
| dense50 | chrome-worker | wasm | 45.7 | 6.63 | 10.4 | 52.0 | 337 | 1337 | 2751 | 60.5 | 411 | 1599 | 3268 | 15.8× |
| dense50 | chrome-worker | wasm-opt | 45.6 | 6.97 | 10.5 | 53.2 | 339 | 1340 | 2763 | 61.5 | 415 | 1603 | 3287 | 15.7× |
| dense50 | chrome-worker | wasm-simd | 45.3 | 6.77 | 9.70 | 51.6 | 342 | 1339 | 2743 | 60.3 | 417 | 1609 | 3248 | 15.6× |
| bench110 | native | native-cpu | 21.7 | 5.63 | 10.9 | 34.6 | 177 | 618 | 1265 | 41.5 | 235 | 852 | 1712 | 21.8× (vs Chrome TS) |
| bench110 | native | native-default | 22.3 | 6.56 | 11.7 | 35.7 | 183 | 648 | 1319 | 42.8 | 243 | 876 | 1745 | 21.1× (vs Chrome TS) |
| bench110 | node | ts-full | 428 | 140 | 615 | 1716 | 5640 | 15583 | 28166 | 2482 | 8236 | 23423 | 45584 | not comparable |
| bench110 | node | ts-reduced | 435 | 134 | 621 | 1749 | 5554 | 15147 | 27564 | 2508 | 8085 | 23347 | 44960 | 1× |
| bench110 | node | wasm | 30.1 | 7.92 | 16.5 | 52.2 | 251 | 881 | 1774 | 61.1 | 327 | 1172 | 2330 | 22.2× |
| bench110 | node | wasm-opt | 29.6 | 7.78 | 16.5 | 51.8 | 249 | 866 | 1752 | 62.0 | 322 | 1156 | 2296 | 22.3× |
| bench110 | node | wasm-simd | 29.8 | 7.93 | 15.4 | 51.3 | 251 | 873 | 1769 | 61.0 | 328 | 1169 | 2335 | 22.1× |
| bench110 | chrome-worker | ts-full | 322 | 89.2 | 476 | 1204 | 3844 | 11152 | 21024 | 1552 | 5559 | 16551 | 30906 | not comparable |
| bench110 | chrome-worker | ts-reduced | 315 | 86.5 | 487 | 1240 | 3824 | 10976 | 21466 | 1569 | 5537 | 16291 | 30943 | 1× |
| bench110 | chrome-worker | ts-reduced | 314 | 86.5 | 483 | 1197 | 3868 | 10868 | 20630 | 1457 | 5384 | 16322 | 30685 | 1× |
| bench110 | chrome-worker | ts-reduced | 321 | 88.4 | 504 | 1266 | 3868 | 11224 | 21096 | 1739 | 5560 | 17969 | 31051 | 1× |
| bench110 | chrome-worker | wasm | 29.0 | 8.01 | 15.1 | 51.1 | 244 | 852 | 1708 | 61.5 | 319 | 1142 | 2274 | 15.9× |
| bench110 | chrome-worker | wasm | 29.1 | 7.98 | 15.1 | 51.5 | 245 | 857 | 1716 | 62.4 | 323 | 1151 | 2299 | 15.8× |
| bench110 | chrome-worker | wasm | 29.0 | 8.02 | 15.3 | 51.8 | 244 | 852 | 1724 | 61.9 | 321 | 1150 | 2285 | 15.8× |
| bench110 | chrome-worker | wasm-opt | 29.5 | 8.24 | 15.3 | 51.8 | 246 | 869 | 1737 | 62.7 | 327 | 1181 | 2367 | 15.7× |
| bench110 | chrome-worker | wasm-simd | 29.2 | 8.11 | 14.5 | 51.2 | 244 | 856 | 1715 | 60.6 | 323 | 1156 | 2293 | 15.8× |
| dense110 | native | native-cpu | 74.9 | 11.6 | 17.0 | 82.3 | 591 | 2223 | 4532 | 96.5 | 715 | 2679 | 5442 | 22.4× (vs Chrome TS) |
| dense110 | native | native-default | 76.5 | 10.4 | 17.5 | 84.7 | 603 | 2269 | 4630 | 98.7 | 730 | 2713 | 5531 | 22.0× (vs Chrome TS) |
| dense110 | node | ts-full | 1602 | 220 | 2213 | 4801 | 19190 | 55644 | 107094 | 6515 | 26080 | 75268 | 146293 | not comparable |
| dense110 | node | ts-reduced | 1760 | 232 | 2344 | 5138 | 19386 | 57696 | 109732 | 5953 | 26008 | 79747 | 148346 | 1× |
| dense110 | node | wasm | 110 | 18.4 | 25.3 | 126 | 896 | 3304 | 6709 | 145 | 1062 | 3871 | 7871 | 21.6× |
| dense110 | node | wasm-opt | 109 | 17.7 | 25.0 | 126 | 892 | 3292 | 6680 | 143 | 1050 | 3842 | 7790 | 21.7× |
| dense110 | node | wasm-simd | 108 | 18.1 | 23.4 | 124 | 884 | 3235 | 6582 | 142 | 1047 | 3810 | 7678 | 21.9× |
| dense110 | chrome-worker | ts-full | 1219 | 155 | 1620 | 2936 | 13107 | 39470 | 77347 | 3543 | 15803 | 49775 | 97729 | not comparable |
| dense110 | chrome-worker | ts-reduced | 1153 | 145 | 1490 | 2959 | 12962 | 37516 | 73258 | 3524 | 16552 | 47074 | 94577 | 1× |
| dense110 | chrome-worker | ts-reduced | 1158 | 151 | 1469 | 2923 | 12625 | 37952 | 74013 | 3477 | 16188 | 47545 | 95672 | 1× |
| dense110 | chrome-worker | ts-reduced | 1176 | 153 | 1492 | 2987 | 13257 | 39268 | 75581 | 3579 | 15953 | 53102 | 97034 | 1× |
| dense110 | chrome-worker | wasm | 109 | 18.3 | 23.5 | 124 | 879 | 3232 | 6538 | 144 | 1035 | 3809 | 7720 | 15.1× |
| dense110 | chrome-worker | wasm | 109 | 18.4 | 23.5 | 125 | 877 | 3221 | 6528 | 144 | 1035 | 3796 | 7715 | 15.1× |
| dense110 | chrome-worker | wasm | 109 | 18.2 | 23.2 | 125 | 879 | 3230 | 6540 | 143 | 1031 | 3796 | 7804 | 15.1× |
| dense110 | chrome-worker | wasm-opt | 109 | 18.6 | 23.7 | 125 | 882 | 3239 | 6617 | 145 | 1037 | 3821 | 7868 | 15.0× |
| dense110 | chrome-worker | wasm-simd | 108 | 18.4 | 21.7 | 124 | 873 | 3206 | 6532 | 143 | 1035 | 3785 | 7745 | 15.2× |
| bench200 | native | native-cpu | 37.7 | 9.79 | 17.6 | 63.5 | 318 | 1104 | 2190 | 75.0 | 413 | 1461 | 2885 | 21.8× (vs Chrome TS) |
| bench200 | native | native-default | 38.7 | 11.9 | 19.3 | 66.4 | 333 | 1157 | 2290 | 78.4 | 436 | 1530 | 3019 | 20.8× (vs Chrome TS) |
| bench200 | node | ts-full | 754 | 233 | 1116 | 3572 | 11217 | 29490 | 51194 | 4605 | 14626 | 43083 | 79908 | not comparable |
| bench200 | node | ts-reduced | 830 | 213 | 1098 | 3821 | 10538 | 28314 | 52555 | 4594 | 14906 | 45959 | 84592 | 1× |
| bench200 | node | wasm | 52.6 | 11.1 | 26.3 | 95.4 | 458 | 1567 | 3091 | 111 | 582 | 2040 | 4075 | 23.0× |
| bench200 | node | wasm-opt | 52.3 | 10.9 | 26.4 | 95.0 | 460 | 1569 | 3087 | 110 | 581 | 2040 | 4044 | 22.9× |
| bench200 | node | wasm-simd | 52.1 | 11.2 | 24.9 | 93.8 | 455 | 1562 | 3066 | 109 | 580 | 2025 | 3983 | 23.2× |
| bench200 | chrome-worker | ts-full | 547 | 152 | 799 | 2157 | 6770 | 19209 | 36104 | 2892 | 9644 | 27071 | 50423 | not comparable |
| bench200 | chrome-worker | ts-reduced | 560 | 156 | 783 | 2274 | 6705 | 19489 | 36510 | 3115 | 9175 | 26640 | 51573 | 1× |
| bench200 | chrome-worker | ts-reduced | 547 | 152 | 773 | 2058 | 6764 | 18979 | 35868 | 2601 | 8939 | 26660 | 50591 | 1× |
| bench200 | chrome-worker | ts-reduced | 561 | 158 | 809 | 2111 | 6919 | 18785 | 36844 | 2617 | 10835 | 27029 | 51531 | 1× |
| bench200 | chrome-worker | wasm | 50.8 | 15.4 | 24.5 | 93.6 | 443 | 1536 | 3027 | 109 | 572 | 2016 | 3961 | 15.6× |
| bench200 | chrome-worker | wasm | 51.1 | 11.3 | 25.4 | 92.5 | 444 | 1542 | 3034 | 110 | 570 | 2001 | 3935 | 15.6× |
| bench200 | chrome-worker | wasm | 50.8 | 14.9 | 24.7 | 94.5 | 442 | 1528 | 3033 | 112 | 570 | 2007 | 3937 | 15.7× |
| bench200 | chrome-worker | wasm-opt | 51.0 | 16.4 | 25.8 | 93.3 | 443 | 1532 | 3027 | 109 | 569 | 2016 | 3961 | 15.6× |
| bench200 | chrome-worker | wasm-simd | 50.6 | 15.3 | 23.5 | 92.2 | 443 | 1534 | 3052 | 108 | 569 | 1998 | 3921 | 15.6× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.03 | 0.39 | 0.68 |
| bench10 | wasm | 0.03 | 0.38 | 0.68 |
| bench10 | wasm | 0.04 | 0.38 | 0.71 |
| bench10 | wasm-opt | 0.03 | 0.38 | 0.70 |
| bench10 | wasm-simd | 0.03 | 0.37 | 0.73 |
| bench50 | wasm | 0.03 | 1.51 | 2.24 |
| bench50 | wasm | 0.04 | 1.52 | 1.98 |
| bench50 | wasm | 0.03 | 1.44 | 1.83 |
| bench50 | wasm-opt | 0.03 | 1.39 | 1.78 |
| bench50 | wasm-simd | 0.03 | 1.41 | 1.73 |
| bench50_fire | wasm | 0.03 | 2.24 | 2.59 |
| bench50_fire | wasm | 0.04 | 2.26 | 2.36 |
| bench50_fire | wasm | 0.03 | 2.17 | 2.07 |
| bench50_fire | wasm-opt | 0.03 | 2.34 | 1.93 |
| bench50_fire | wasm-simd | 0.03 | 2.12 | 2.51 |
| dense50 | wasm | 0.04 | 2.97 | 4.62 |
| dense50 | wasm | 0.04 | 3.13 | 4.88 |
| dense50 | wasm | 0.03 | 2.90 | 4.02 |
| dense50 | wasm-opt | 0.03 | 2.93 | 4.56 |
| dense50 | wasm-simd | 0.03 | 2.77 | 4.18 |
| bench110 | wasm | 0.21 | 3.87 | 4.51 |
| bench110 | wasm | 0.21 | 3.79 | 4.91 |
| bench110 | wasm | 0.21 | 3.76 | 4.25 |
| bench110 | wasm-opt | 0.21 | 4.01 | 4.85 |
| bench110 | wasm-simd | 0.21 | 3.75 | 4.75 |
| dense110 | wasm | 0.03 | 7.29 | 10.0 |
| dense110 | wasm | 0.03 | 7.25 | 9.03 |
| dense110 | wasm | 0.03 | 6.65 | 7.69 |
| dense110 | wasm-opt | 0.03 | 6.37 | 8.58 |
| dense110 | wasm-simd | 0.03 | 6.48 | 8.07 |
| bench200 | wasm | 0.04 | 6.22 | 6.59 |
| bench200 | wasm | 0.04 | 6.11 | 6.26 |
| bench200 | wasm | 0.04 | 5.85 | 6.38 |
| bench200 | wasm-opt | 0.03 | 5.64 | 6.32 |
| bench200 | wasm-simd | 0.04 | 5.85 | 6.08 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 48 | 34.2 | 1.26 | 2.3% |
| bench10 | chrome-worker | ts-full | resim_k8 | 19 | 9.8 | 1.34 | 1.6% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 34 | 45.6 | 1.46 | 5.3% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 59 | 80.8 | 1.76 | 5.4% |
| bench10 | chrome-worker | ts-reduced | step | 49 | 35.5 | 1.24 | 2.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 10.8 | 1.16 | 1.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 48.3 | 1.84 | 5.3% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 58 | 84.3 | 2.06 | 5.6% |
| bench10 | chrome-worker | ts-reduced | step | 48 | 36.4 | 1.26 | 2.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 11.2 | 1.43 | 1.7% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 35 | 49.4 | 1.58 | 5.4% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 58 | 83.8 | 2.27 | 5.6% |
| bench10 | chrome-worker | ts-reduced | step | 49 | 36.2 | 0.97 | 2.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 11.2 | 0.83 | 1.7% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 37 | 58.0 | 1.75 | 6.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 59 | 85.6 | 1.77 | 5.7% |
| bench10 | node | ts-full | step | 136 | 64.5 | 1.90 | 4.3% |
| bench10 | node | ts-full | resim_k8 | 76 | 27.4 | 0.51 | 3.0% |
| bench10 | node | ts-full | rollback_k8 | 139 | 166.9 | 1.77 | 11.8% |
| bench10 | node | ts-full | rollback_k30 | 146 | 177.8 | 1.86 | 11.8% |
| bench10 | node | ts-reduced | step | 136 | 61.8 | 1.93 | 4.1% |
| bench10 | node | ts-reduced | resim_k8 | 80 | 39.1 | 1.80 | 4.2% |
| bench10 | node | ts-reduced | rollback_k8 | 141 | 176.4 | 1.85 | 12.2% |
| bench10 | node | ts-reduced | rollback_k30 | 149 | 185.3 | 1.95 | 12.3% |
| bench50 | chrome-worker | ts-full | step | 7 | 5.9 | 0.95 | 2.6% |
| bench50 | chrome-worker | ts-full | resim_k8 | 41 | 37.3 | 2.18 | 2.5% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 52 | 121.9 | 3.12 | 8.1% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 52 | 120.1 | 2.99 | 8.0% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 6.3 | 0.98 | 3.0% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 42 | 41.0 | 2.40 | 2.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 53 | 111.2 | 2.62 | 7.4% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 53 | 105.4 | 2.62 | 7.0% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 7.4 | 1.98 | 3.3% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 41 | 35.9 | 1.06 | 2.4% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 49 | 98.9 | 3.35 | 6.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 54 | 111.3 | 2.55 | 7.4% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 5.8 | 1.10 | 2.7% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 41 | 39.1 | 1.33 | 2.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 52 | 130.7 | 5.98 | 8.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 52 | 120.0 | 2.73 | 8.0% |
| bench50 | node | ts-full | step | 23 | 12.3 | 0.89 | 4.4% |
| bench50 | node | ts-full | resim_k8 | 123 | 71.1 | 1.52 | 4.7% |
| bench50 | node | ts-full | rollback_k8 | 133 | 149.5 | 3.05 | 10.0% |
| bench50 | node | ts-full | rollback_k30 | 140 | 169.3 | 2.81 | 11.2% |
| bench50 | node | ts-reduced | step | 22 | 11.5 | 0.66 | 4.3% |
| bench50 | node | ts-reduced | resim_k8 | 125 | 74.9 | 0.84 | 5.0% |
| bench50 | node | ts-reduced | rollback_k8 | 134 | 162.7 | 3.15 | 10.8% |
| bench50 | node | ts-reduced | rollback_k30 | 143 | 179.2 | 2.38 | 11.9% |
| bench50_fire | chrome-worker | ts-full | step | 11 | 11.6 | 1.17 | 3.1% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 39 | 45.8 | 2.48 | 3.1% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 47 | 95.4 | 2.97 | 6.4% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 51 | 104.4 | 2.62 | 6.9% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 11.6 | 1.25 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 40 | 48.1 | 2.65 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 48 | 101.5 | 3.06 | 6.8% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 105.3 | 2.79 | 7.0% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 11.4 | 1.27 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 39 | 45.4 | 2.66 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 48 | 97.7 | 2.81 | 6.5% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 53 | 106.5 | 2.70 | 7.1% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 11.0 | 1.15 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 39 | 48.0 | 1.59 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 47 | 114.1 | 2.73 | 7.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 51 | 109.3 | 2.52 | 7.2% |
| bench50_fire | node | ts-full | step | 38 | 27.9 | 0.90 | 6.2% |
| bench50_fire | node | ts-full | resim_k8 | 114 | 108.9 | 4.23 | 7.3% |
| bench50_fire | node | ts-full | rollback_k8 | 132 | 180.1 | 3.91 | 12.0% |
| bench50_fire | node | ts-full | rollback_k30 | 141 | 190.7 | 2.98 | 12.6% |
| bench50_fire | node | ts-reduced | step | 37 | 30.0 | 0.99 | 6.7% |
| bench50_fire | node | ts-reduced | resim_k8 | 114 | 132.9 | 4.12 | 8.8% |
| bench50_fire | node | ts-reduced | rollback_k8 | 130 | 205.8 | 4.53 | 13.7% |
| bench50_fire | node | ts-reduced | rollback_k30 | 142 | 195.3 | 3.48 | 12.8% |
| dense50 | chrome-worker | ts-full | step | 28 | 31.6 | 1.37 | 3.3% |
| dense50 | chrome-worker | ts-full | resim_k8 | 41 | 55.9 | 1.71 | 3.7% |
| dense50 | chrome-worker | ts-full | rollback_k8 | 47 | 87.4 | 3.09 | 5.8% |
| dense50 | chrome-worker | ts-full | rollback_k30 | 49 | 92.7 | 3.19 | 6.1% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 31.2 | 1.37 | 3.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 41 | 56.5 | 1.64 | 3.8% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 48 | 94.3 | 3.50 | 6.2% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 49 | 94.8 | 3.12 | 6.3% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 30.5 | 1.23 | 3.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 41 | 56.7 | 1.89 | 3.8% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 47 | 90.9 | 2.51 | 6.1% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 50 | 93.3 | 3.26 | 6.2% |
| dense50 | chrome-worker | ts-reduced | step | 28 | 42.1 | 1.77 | 4.4% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 41 | 54.8 | 1.82 | 3.6% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 46 | 109.2 | 3.18 | 7.2% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 49 | 115.9 | 9.05 | 7.6% |
| dense50 | node | ts-full | step | 106 | 90.4 | 2.65 | 7.0% |
| dense50 | node | ts-full | resim_k8 | 117 | 129.7 | 2.75 | 8.6% |
| dense50 | node | ts-full | rollback_k8 | 121 | 205.6 | 6.33 | 13.6% |
| dense50 | node | ts-full | rollback_k30 | 175 | 243.5 | 4.47 | 11.6% |
| dense50 | node | ts-reduced | step | 104 | 139.9 | 2.51 | 10.8% |
| dense50 | node | ts-reduced | resim_k8 | 120 | 145.6 | 1.51 | 9.6% |
| dense50 | node | ts-reduced | rollback_k8 | 121 | 213.7 | 6.46 | 14.2% |
| dense50 | node | ts-reduced | rollback_k30 | 175 | 256.8 | 4.07 | 12.6% |
| bench110 | chrome-worker | ts-full | step | 18 | 18.7 | 1.37 | 2.8% |
| bench110 | chrome-worker | ts-full | resim_k8 | 39 | 43.9 | 1.44 | 2.9% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 46 | 93.9 | 2.62 | 6.2% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 49 | 107.1 | 2.98 | 7.1% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 17.0 | 1.10 | 2.7% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 39 | 47.8 | 1.69 | 3.2% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 48 | 119.3 | 3.30 | 7.9% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 50 | 112.7 | 3.43 | 7.5% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 17.5 | 1.20 | 2.7% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 38 | 47.7 | 3.13 | 3.2% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 48 | 118.2 | 3.92 | 7.9% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 50 | 111.9 | 3.31 | 7.4% |
| bench110 | chrome-worker | ts-reduced | step | 18 | 21.4 | 1.65 | 3.3% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 38 | 46.4 | 1.53 | 3.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 47 | 125.1 | 3.53 | 8.3% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 47 | 177.0 | 56.73 | 11.7% |
| bench110 | node | ts-full | step | 65 | 53.6 | 1.18 | 6.2% |
| bench110 | node | ts-full | resim_k8 | 115 | 141.9 | 1.71 | 9.4% |
| bench110 | node | ts-full | rollback_k8 | 126 | 214.1 | 4.95 | 14.2% |
| bench110 | node | ts-full | rollback_k30 | 140 | 227.7 | 5.48 | 13.6% |
| bench110 | node | ts-reduced | step | 64 | 75.8 | 2.68 | 8.6% |
| bench110 | node | ts-reduced | resim_k8 | 114 | 148.3 | 1.63 | 9.9% |
| bench110 | node | ts-reduced | rollback_k8 | 127 | 214.8 | 5.77 | 14.3% |
| bench110 | node | ts-reduced | rollback_k30 | 139 | 243.3 | 5.48 | 14.7% |
| dense110 | chrome-worker | ts-full | step | 43 | 46.2 | 1.51 | 3.1% |
| dense110 | chrome-worker | ts-full | resim_k8 | 42 | 55.6 | 1.61 | 3.7% |
| dense110 | chrome-worker | ts-full | rollback_k8 | 46 | 100.0 | 4.47 | 6.6% |
| dense110 | chrome-worker | ts-full | rollback_k30 | 117 | 228.9 | 4.96 | 6.2% |
| dense110 | chrome-worker | ts-reduced | step | 47 | 49.3 | 1.42 | 3.3% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 43 | 60.8 | 1.80 | 4.0% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 50 | 106.2 | 3.16 | 6.9% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 117 | 244.7 | 22.88 | 6.9% |
| dense110 | chrome-worker | ts-reduced | step | 47 | 45.8 | 1.21 | 3.0% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 44 | 60.4 | 1.66 | 4.0% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 101.6 | 2.99 | 6.7% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 117 | 242.2 | 5.11 | 6.8% |
| dense110 | chrome-worker | ts-reduced | step | 46 | 53.7 | 2.62 | 3.6% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 43 | 65.7 | 2.09 | 4.4% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 48 | 101.0 | 2.38 | 6.7% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 118 | 419.4 | 108.61 | 11.0% |
| dense110 | node | ts-full | step | 128 | 108.4 | 1.27 | 7.2% |
| dense110 | node | ts-full | resim_k8 | 132 | 200.8 | 1.92 | 12.3% |
| dense110 | node | ts-full | rollback_k8 | 154 | 410.8 | 3.48 | 20.1% |
| dense110 | node | ts-full | rollback_k30 | 435 | 871.0 | 9.39 | 16.3% |
| dense110 | node | ts-reduced | step | 116 | 237.7 | 2.57 | 15.8% |
| dense110 | node | ts-reduced | resim_k8 | 131 | 237.5 | 2.20 | 14.3% |
| dense110 | node | ts-reduced | rollback_k8 | 156 | 363.3 | 6.71 | 18.0% |
| dense110 | node | ts-reduced | rollback_k30 | 437 | 1014.8 | 9.98 | 18.2% |
| bench200 | chrome-worker | ts-full | step | 32 | 31.0 | 1.21 | 2.8% |
| bench200 | chrome-worker | ts-full | resim_k8 | 39 | 60.9 | 4.92 | 4.1% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 45 | 101.4 | 2.75 | 6.7% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 64 | 148.3 | 2.94 | 7.6% |
| bench200 | chrome-worker | ts-reduced | step | 32 | 34.5 | 1.26 | 3.0% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 40 | 53.4 | 1.49 | 3.5% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 112.3 | 2.78 | 7.4% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 64 | 142.4 | 2.93 | 7.3% |
| bench200 | chrome-worker | ts-reduced | step | 32 | 31.5 | 1.38 | 2.8% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 40 | 56.6 | 3.96 | 3.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 107.6 | 3.07 | 7.1% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 65 | 139.4 | 2.78 | 7.2% |
| bench200 | chrome-worker | ts-reduced | step | 32 | 48.1 | 2.06 | 4.2% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 39 | 78.0 | 2.40 | 5.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 45 | 223.9 | 98.32 | 14.8% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 64 | 156.9 | 3.20 | 8.0% |
| bench200 | node | ts-full | step | 118 | 110.6 | 1.40 | 7.4% |
| bench200 | node | ts-full | resim_k8 | 116 | 212.2 | 6.42 | 13.9% |
| bench200 | node | ts-full | rollback_k8 | 125 | 278.5 | 3.11 | 18.6% |
| bench200 | node | ts-full | rollback_k30 | 244 | 602.8 | 12.59 | 19.6% |
| bench200 | node | ts-reduced | step | 108 | 199.9 | 4.15 | 13.3% |
| bench200 | node | ts-reduced | resim_k8 | 123 | 195.8 | 3.04 | 13.0% |
| bench200 | node | ts-reduced | rollback_k8 | 126 | 276.5 | 6.36 | 18.4% |
| bench200 | node | ts-reduced | rollback_k30 | 246 | 674.1 | 9.50 | 21.1% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- bench10: rollbackTo 651 µs (p99 2367) vs rollback_k8 557 µs (17%)
- bench110: rollbackTo 8170 µs (p99 12621) vs rollback_k8 8085 µs (1%)
- bench200: rollbackTo 16177 µs (p99 29464) vs rollback_k8 14906 µs (9%)
- bench50: rollbackTo 2492 µs (p99 5389) vs rollback_k8 2416 µs (3%)
- bench50_fire: rollbackTo 3647 µs (p99 6473) vs rollback_k8 3810 µs (-4%)
- dense110: rollbackTo 26733 µs (p99 40996) vs rollback_k8 26008 µs (3%)
- dense50: rollbackTo 9944 µs (p99 15774) vs rollback_k8 10084 µs (-1%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 1321.8 KiB | 433.7 KiB | 325.4 KiB |
| wasm-simd | 1543.0 KiB | 462.7 KiB | 344.4 KiB |
| wasm | 1552.8 KiB | 464.3 KiB | 344.3 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 16.0 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 16.6 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 13.5 | true | 8 |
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
