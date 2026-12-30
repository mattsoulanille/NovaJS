# Rust-core benchmark (ship stage)

2026-12-24T03:46:53.744Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 4.18 3.84 3.95 · after 1.32 1.72 2.37
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git ec889bba13
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 97.8 (160) | 5.57 (9.19) | **17.9× [17.6–18.3]** | 80.8 (138) | 4.36 (6.81) | 17.8× [17.2–18.6] | 5.14 (19.0×) |
| bench10 | 8 | 367 (2120) | 27.6 (44.4) | **13.3× [13.2–13.5]** | 263 (465) | 19.9 (29.9) | 12.6× [12.3–13.2] | 26.3 (13.9×) |
| bench10 | 30 | 1137 (2875) | 94.5 (122) | **12.0× [11.8–12.3]** | 781 (1675) | 67.8 (107) | 11.4× [11.3–11.5] | 94.6 (12.0×) |
| bench10 | 60 | 2332 (4655) | 190 (240) | **12.3× [12.3–12.3]** | 1553 (2740) | 131 (170) | 11.5× [11.2–11.8] | 189 (12.3×) |
| bench50 | 1 | 403 (2660) | 18.8 (27.7) | **21.5× [21.4–22.0]** | 319 (1115) | 15.7 (24.8) | 20.3× [20.1–20.3] | 20.1 (20.0×) |
| bench50 | 8 | 1797 (5220) | 97.7 (130) | **17.6× [17.6–18.4]** | 1174 (2750) | 72.3 (95.9) | 16.2× [16.0–16.8] | 99.7 (18.0×) |
| bench50 | 30 | 5171 (8415) | 364 (620) | **14.6× [14.2–16.7]** | 3505 (5395) | 261 (435) | 14.2× [13.4–14.3] | 348 (14.8×) |
| bench50 | 60 | 10270 (14825) | 724 (1100) | **14.2× [14.0–14.4]** | 6669 (9035) | 516 (650) | 13.2× [12.9–14.5] | 722 (14.2×) |
| bench50_fire | 1 | 748 (3375) | 27.1 (41.4) | **24.1× [23.5–27.6]** | 529 (1830) | 22.3 (32.9) | 22.7× [22.0–23.7] | 27.8 (26.9×) |
| bench50_fire | 8 | 2883 (5900) | 145 (205) | **18.6× [18.2–19.8]** | 2027 (3900) | 108 (155) | 18.1× [16.9–18.8] | 148 (19.5×) |
| bench50_fire | 30 | 8615 (12315) | 567 (795) | **15.2× [14.9–15.5]** | 6180 (9310) | 415 (630) | 14.6× [14.2–14.9] | 579 (14.9×) |
| bench50_fire | 60 | 16809 (21855) | 1167 (1520) | **14.4× [13.7–14.5]** | 12248 (16370) | 883 (1195) | 13.1× [12.9–13.9] | 1159 (14.5×) |
| dense50 | 1 | 1607 (4440) | 89.2 (128) | **16.8× [16.2–18.0]** | 1168 (3215) | 80.5 (115) | 14.5× [14.4–14.6] | 86.6 (18.6×) |
| dense50 | 8 | 7066 (10900) | 697 (970) | **10.0× [9.5–10.1]** | 5234 (6185) | 641 (990) | 8.5× [8.2–8.5] | 685 (10.3×) |
| dense50 | 30 | 20735 (32035) | 2707 (3370) | **7.5× [7.3–7.7]** | 16520 (20410) | 2455 (3195) | 6.7× [6.5–6.8] | 2632 (7.9×) |
| dense50 | 60 | 42360 (64340) | 5540 (6590) | **7.6× [7.3–7.6]** | 33135 (41620) | 5007 (7090) | 6.6× [6.4–6.9] | 5376 (7.9×) |
| bench110 | 1 | 1776 (5125) | 61.8 (135) | **24.7× [24.6–28.7]** | 1204 (2775) | 47.6 (88.0) | 22.7× [22.4–25.3] | 59.9 (29.6×) |
| bench110 | 8 | 5642 (17710) | 312 (520) | **18.1× [17.5–18.5]** | 3739 (5620) | 219 (285) | 17.1× [17.1–17.6] | 316 (17.8×) |
| bench110 | 30 | 16889 (23810) | 1065 (1240) | **15.4× [14.4–15.9]** | 11118 (13580) | 772 (900) | 14.4× [14.1–14.4] | 1071 (15.8×) |
| bench110 | 60 | 31561 (55720) | 2161 (2565) | **14.1× [14.1–14.6]** | 21892 (33990) | 1605 (2470) | 13.8× [13.6–14.4] | 2153 (14.7×) |
| dense110 | 1 | 4000 (7020) | 279 (375) | **12.5× [12.3–14.3]** | 3042 (5490) | 261 (355) | 11.4× [10.8–11.7] | 263 (15.2×) |
| dense110 | 8 | 17365 (21390) | 2246 (3595) | **7.7× [7.5–7.8]** | 15103 (25250) | 2036 (2590) | 6.8× [6.7–7.4] | 2098 (8.3×) |
| dense110 | 30 | 52884 (64230) | 8139 (10425) | **6.2× [6.1–6.5]** | 44994 (93495) | 7524 (9740) | 5.5× [5.5–6.0] | 7896 (6.7×) |
| dense110 | 60 | 116358 (234750) | 16470 (20415) | **6.2× [6.2–7.1]** | 86507 (121795) | 15300 (19065) | 5.4× [5.3–5.7] | 15643 (7.4×) |
| bench200 | 1 | 2747 (6730) | 103 (200) | **26.7× [23.7–27.9]** | 2241 (5500) | 85.6 (172) | 25.1× [22.6–26.2] | 104 (26.4×) |
| bench200 | 8 | 10167 (14550) | 541 (885) | **17.1× [16.9–18.8]** | 6900 (10905) | 410 (670) | 16.8× [16.6–17.1] | 544 (18.7×) |
| bench200 | 30 | 28510 (42320) | 1843 (2220) | **15.5× [14.7–15.5]** | 20209 (24775) | 1402 (2195) | 14.4× [14.1–14.5] | 1888 (15.1×) |
| bench200 | 60 | 53107 (72810) | 3623 (4555) | **14.6× [14.4–14.7]** | 39411 (60905) | 2742 (3645) | 13.8× [13.2–14.4] | 3812 (13.9×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 17.9× clears · K=8 13.3× clears · K=30 12.0× clears · K=60 12.3× clears
- bench50: K=1 21.5× clears · K=8 17.6× clears · K=30 14.6× clears · K=60 14.2× clears
- bench50_fire: K=1 24.1× clears · K=8 18.6× clears · K=30 15.2× clears · K=60 14.4× clears
- dense50: K=1 16.8× clears · K=8 10.0× clears · K=30 7.5× clears · K=60 7.6× clears
- bench110: K=1 24.7× clears · K=8 18.1× clears · K=30 15.4× clears · K=60 14.1× clears
- dense110: K=1 12.5× clears · K=8 7.7× clears · K=30 6.2× clears · K=60 6.2× clears
- bench200: K=1 26.7× clears · K=8 17.1× clears · K=30 15.5× clears · K=60 14.6× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 20 MiB / TS 26 MiB · bench50 wasm 20 MiB / TS 63 MiB · bench50_fire wasm 21 MiB / TS 84 MiB · dense50 wasm 35 MiB / TS 127 MiB · bench110 wasm 34 MiB / TS 146 MiB · dense110 wasm 66 MiB / TS 253 MiB · bench200 wasm 48 MiB / TS 213 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 1.73 | 0.64 | 0.89 | 2.68 | 13.7 | 47.6 | 95.2 | 3.31 | 19.2 | 68.7 | 137 | 19.1× (vs Chrome TS) |
| bench10 | native | native-default | 1.70 | 0.66 | 0.97 | 2.69 | 13.8 | 48.7 | 98.4 | 3.37 | 19.5 | 70.3 | 141 | 19.0× (vs Chrome TS) |
| bench10 | node | ts-full | 33.0 | 22.4 | 46.0 | 131 | 400 | 1190 | 2237 | 163 | 685 | 1913 | 3649 | not comparable |
| bench10 | node | ts-reduced | 29.7 | 14.4 | 41.9 | 108 | 326 | 1026 | 2145 | 137 | 530 | 1680 | 3187 | 1× |
| bench10 | node | wasm | 2.43 | 0.55 | 1.30 | 4.44 | 19.7 | 68.4 | 136 | 5.57 | 27.2 | 96.0 | 191 | 16.5× |
| bench10 | node | wasm-opt | 2.45 | 0.81 | 1.31 | 4.38 | 20.3 | 72.2 | 139 | 5.27 | 28.7 | 99.7 | 192 | 16.1× |
| bench10 | node | wasm-simd | 2.60 | 0.73 | 1.25 | 4.33 | 20.2 | 69.4 | 138 | 5.27 | 27.5 | 98.7 | 198 | 16.2× |
| bench10 | chrome-worker | ts-full | 26.1 | 8.33 | 36.5 | 94.5 | 308 | 893 | 1742 | 112 | 430 | 1255 | 2566 | not comparable |
| bench10 | chrome-worker | ts-reduced | 24.0 | 8.43 | 35.1 | 75.7 | 248 | 754 | 1514 | 95.2 | 355 | 1112 | 2302 | 1× |
| bench10 | chrome-worker | ts-reduced | 22.5 | 7.86 | 34.7 | 77.3 | 242 | 749 | 1495 | 97.1 | 348 | 1147 | 2298 | 1× |
| bench10 | chrome-worker | ts-reduced | 23.3 | 6.01 | 33.9 | 80.8 | 263 | 781 | 1553 | 97.8 | 367 | 1137 | 2332 | 1× |
| bench10 | chrome-worker | wasm | 2.36 | 0.48 | 1.25 | 4.39 | 19.7 | 66.4 | 132 | 5.19 | 26.3 | 94.0 | 186 | 13.3× |
| bench10 | chrome-worker | wasm | 2.46 | 0.69 | 1.25 | 4.34 | 19.6 | 66.2 | 133 | 5.42 | 26.4 | 93.0 | 186 | 13.4× |
| bench10 | chrome-worker | wasm | 2.35 | 0.97 | 1.31 | 4.36 | 19.9 | 67.8 | 131 | 5.57 | 27.6 | 94.5 | 190 | 13.2× |
| bench10 | chrome-worker | wasm-opt | 2.40 | 0.69 | 1.25 | 4.58 | 20.0 | 68.7 | 133 | 5.32 | 26.9 | 99.9 | 191 | 13.1× |
| bench10 | chrome-worker | wasm-simd | 2.35 | 0.67 | 1.20 | 4.27 | 19.1 | 70.6 | 133 | 5.14 | 26.3 | 94.6 | 189 | 13.7× |
| bench50 | native | native-cpu | 7.58 | 2.96 | 4.10 | 10.4 | 55.9 | 191 | 385 | 12.9 | 74.7 | 266 | 547 | 21.0× (vs Chrome TS) |
| bench50 | native | native-default | 7.87 | 2.49 | 4.49 | 10.7 | 55.8 | 194 | 397 | 13.3 | 76.2 | 287 | 572 | 21.1× (vs Chrome TS) |
| bench50 | node | ts-full | 150 | 49.6 | 214 | 526 | 1882 | 5184 | 10477 | 637 | 2934 | 7918 | 17651 | not comparable |
| bench50 | node | ts-reduced | 139 | 46.5 | 203 | 432 | 1595 | 4664 | 8980 | 559 | 2415 | 7321 | 15365 | 1× |
| bench50 | node | wasm | 10.3 | 2.53 | 5.85 | 15.5 | 74.3 | 253 | 522 | 18.8 | 99.0 | 366 | 722 | 21.5× |
| bench50 | node | wasm-opt | 9.63 | 3.75 | 5.83 | 15.5 | 73.1 | 252 | 545 | 19.4 | 98.8 | 352 | 756 | 21.8× |
| bench50 | node | wasm-simd | 9.62 | 3.25 | 5.56 | 15.3 | 75.3 | 255 | 520 | 19.8 | 103 | 382 | 747 | 21.2× |
| bench50 | chrome-worker | ts-full | 124 | 39.9 | 169 | 354 | 1335 | 4309 | 7743 | 457 | 1914 | 6099 | 11514 | not comparable |
| bench50 | chrome-worker | ts-reduced | 110 | 33.4 | 171 | 314 | 1169 | 3510 | 6756 | 404 | 1704 | 5067 | 9981 | 1× |
| bench50 | chrome-worker | ts-reduced | 110 | 31.8 | 159 | 312 | 1203 | 3560 | 7378 | 415 | 1714 | 5840 | 10328 | 1× |
| bench50 | chrome-worker | ts-reduced | 121 | 34.0 | 162 | 319 | 1174 | 3505 | 6669 | 403 | 1797 | 5171 | 10270 | 1× |
| bench50 | chrome-worker | wasm | 9.46 | 3.47 | 5.89 | 15.4 | 73.1 | 247 | 511 | 18.8 | 97.1 | 348 | 711 | 16.1× |
| bench50 | chrome-worker | wasm | 9.25 | 2.37 | 5.58 | 15.5 | 71.7 | 248 | 509 | 18.9 | 97.5 | 349 | 717 | 16.4× |
| bench50 | chrome-worker | wasm | 9.35 | 3.32 | 5.57 | 15.7 | 72.3 | 261 | 516 | 18.8 | 97.7 | 364 | 724 | 16.2× |
| bench50 | chrome-worker | wasm-opt | 9.41 | 3.89 | 5.53 | 15.8 | 72.9 | 252 | 517 | 19.2 | 99.5 | 353 | 723 | 16.1× |
| bench50 | chrome-worker | wasm-simd | 9.32 | 2.36 | 5.54 | 15.7 | 72.3 | 251 | 512 | 20.1 | 99.7 | 348 | 722 | 16.2× |
| bench50_fire | native | native-cpu | 11.2 | 3.07 | 5.35 | 15.2 | 80.6 | 295 | 621 | 18.7 | 115 | 411 | 887 | 25.2× (vs Chrome TS) |
| bench50_fire | native | native-default | 11.7 | 3.49 | 5.62 | 15.3 | 81.9 | 304 | 650 | 18.9 | 115 | 453 | 921 | 24.8× (vs Chrome TS) |
| bench50_fire | node | ts-full | 273 | 57.5 | 332 | 839 | 2899 | 8933 | 16222 | 1208 | 4210 | 12559 | 25313 | not comparable |
| bench50_fire | node | ts-reduced | 249 | 55.3 | 345 | 704 | 3037 | 8348 | 15452 | 1041 | 4255 | 11734 | 22998 | 1× |
| bench50_fire | node | wasm | 16.0 | 4.23 | 7.66 | 23.3 | 111 | 443 | 910 | 28.7 | 147 | 576 | 1183 | 27.3× |
| bench50_fire | node | wasm-opt | 19.3 | 5.26 | 7.67 | 22.5 | 114 | 451 | 916 | 27.4 | 148 | 583 | 1243 | 26.7× |
| bench50_fire | node | wasm-simd | 15.8 | 5.09 | 7.47 | 22.9 | 111 | 451 | 946 | 27.6 | 149 | 577 | 1212 | 27.3× |
| bench50_fire | chrome-worker | ts-full | 196 | 35.0 | 271 | 582 | 2200 | 6611 | 12649 | 773 | 3280 | 9590 | 17726 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 180 | 29.7 | 233 | 523 | 1835 | 5933 | 11720 | 650 | 2646 | 8419 | 16774 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 193 | 32.7 | 235 | 514 | 1951 | 6088 | 11523 | 668 | 2707 | 8757 | 15909 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 184 | 30.4 | 235 | 529 | 2027 | 6180 | 12248 | 748 | 2883 | 8615 | 16809 | 1× |
| bench50_fire | chrome-worker | wasm | 16.2 | 5.07 | 7.37 | 23.0 | 109 | 418 | 909 | 26.9 | 145 | 566 | 1159 | 18.6× |
| bench50_fire | chrome-worker | wasm | 15.3 | 4.34 | 7.21 | 23.4 | 108 | 418 | 877 | 28.4 | 146 | 564 | 1163 | 18.8× |
| bench50_fire | chrome-worker | wasm | 15.4 | 4.43 | 7.25 | 22.3 | 108 | 415 | 883 | 27.1 | 145 | 567 | 1167 | 18.8× |
| bench50_fire | chrome-worker | wasm-opt | 15.6 | 3.34 | 7.20 | 22.8 | 110 | 420 | 905 | 27.3 | 146 | 571 | 1207 | 18.4× |
| bench50_fire | chrome-worker | wasm-simd | 15.5 | 4.91 | 6.85 | 23.4 | 110 | 430 | 885 | 27.8 | 148 | 579 | 1159 | 18.4× |
| dense50 | native | native-cpu | 55.2 | 5.34 | 7.73 | 49.2 | 397 | 1639 | 3439 | 55.4 | 470 | 1999 | 3843 | 13.2× (vs Chrome TS) |
| dense50 | native | native-default | 57.0 | 5.17 | 7.96 | 51.3 | 415 | 1672 | 3418 | 59.1 | 475 | 1892 | 3847 | 12.6× (vs Chrome TS) |
| dense50 | node | ts-full | 730 | 99.6 | 976 | 2053 | 9428 | 26040 | 49861 | 2429 | 12319 | 33922 | 69410 | not comparable |
| dense50 | node | ts-reduced | 787 | 96.3 | 921 | 1700 | 8209 | 24337 | 45469 | 2371 | 10631 | 31372 | 61099 | 1× |
| dense50 | node | wasm | 82.0 | 7.94 | 10.8 | 80.6 | 636 | 2442 | 4983 | 87.9 | 717 | 2747 | 5485 | 12.9× |
| dense50 | node | wasm-opt | 85.1 | 8.18 | 10.7 | 85.5 | 716 | 2541 | 5113 | 91.8 | 750 | 2783 | 5636 | 11.5× |
| dense50 | node | wasm-simd | 80.1 | 7.99 | 10.2 | 77.6 | 609 | 2406 | 4962 | 88.3 | 685 | 2626 | 5404 | 13.5× |
| dense50 | chrome-worker | ts-full | 562 | 67.5 | 678 | 1268 | 6200 | 19143 | 35749 | 1628 | 7940 | 24188 | 43718 | not comparable |
| dense50 | chrome-worker | ts-reduced | 513 | 67.4 | 635 | 1212 | 5434 | 16475 | 32607 | 1455 | 7064 | 20926 | 41165 | 1× |
| dense50 | chrome-worker | ts-reduced | 502 | 67.2 | 636 | 1169 | 5534 | 16888 | 33838 | 1483 | 6892 | 21017 | 41772 | 1× |
| dense50 | chrome-worker | ts-reduced | 498 | 65.7 | 660 | 1168 | 5234 | 16520 | 33135 | 1607 | 7066 | 20735 | 42360 | 1× |
| dense50 | chrome-worker | wasm | 83.7 | 8.01 | 10.1 | 82.8 | 638 | 2516 | 5116 | 89.8 | 709 | 2861 | 5623 | 8.2× |
| dense50 | chrome-worker | wasm | 81.4 | 7.79 | 10.1 | 81.2 | 655 | 2474 | 4918 | 88.4 | 722 | 2787 | 5520 | 8.0× |
| dense50 | chrome-worker | wasm | 82.2 | 8.01 | 10.0 | 80.5 | 641 | 2455 | 5007 | 89.2 | 697 | 2707 | 5540 | 8.2× |
| dense50 | chrome-worker | wasm-opt | 81.6 | 7.83 | 10.3 | 83.1 | 624 | 2423 | 4905 | 91.0 | 698 | 2664 | 5532 | 8.4× |
| dense50 | chrome-worker | wasm-simd | 79.1 | 7.74 | 9.69 | 78.6 | 614 | 2358 | 4800 | 86.6 | 685 | 2632 | 5376 | 8.5× |
| bench110 | native | native-cpu | 20.2 | 6.71 | 10.8 | 32.0 | 162 | 568 | 1165 | 39.9 | 220 | 815 | 1604 | 23.1× (vs Chrome TS) |
| bench110 | native | native-default | 20.4 | 7.44 | 12.5 | 33.5 | 168 | 598 | 1222 | 42.0 | 229 | 860 | 1643 | 22.3× (vs Chrome TS) |
| bench110 | node | ts-full | 473 | 175 | 619 | 1704 | 5867 | 17879 | 29663 | 2712 | 9513 | 24875 | 48479 | not comparable |
| bench110 | node | ts-reduced | 434 | 146 | 625 | 1751 | 5481 | 15435 | 31308 | 2251 | 8127 | 23138 | 46458 | 1× |
| bench110 | node | wasm | 27.3 | 9.25 | 15.8 | 46.9 | 222 | 816 | 1773 | 56.7 | 315 | 1112 | 2274 | 24.7× |
| bench110 | node | wasm-opt | 27.6 | 8.26 | 15.6 | 48.6 | 223 | 787 | 1587 | 58.1 | 299 | 1077 | 2136 | 24.6× |
| bench110 | node | wasm-simd | 26.8 | 10.5 | 14.6 | 47.5 | 224 | 788 | 1685 | 57.0 | 305 | 1108 | 2195 | 24.5× |
| bench110 | chrome-worker | ts-full | 359 | 94.1 | 488 | 1275 | 4109 | 12480 | 24544 | 1607 | 5972 | 18245 | 34428 | not comparable |
| bench110 | chrome-worker | ts-reduced | 334 | 88.4 | 444 | 1096 | 3791 | 10842 | 21380 | 1446 | 5260 | 16438 | 31176 | 1× |
| bench110 | chrome-worker | ts-reduced | 330 | 85.0 | 447 | 1090 | 4063 | 11189 | 22145 | 1462 | 5396 | 16531 | 30880 | 1× |
| bench110 | chrome-worker | ts-reduced | 350 | 85.4 | 481 | 1204 | 3739 | 11118 | 21892 | 1776 | 5642 | 16889 | 31561 | 1× |
| bench110 | chrome-worker | wasm | 26.2 | 7.35 | 15.1 | 48.9 | 221 | 768 | 1555 | 58.7 | 301 | 1068 | 2210 | 16.9× |
| bench110 | chrome-worker | wasm | 26.4 | 9.63 | 14.7 | 48.0 | 230 | 776 | 1543 | 59.3 | 292 | 1147 | 2183 | 16.2× |
| bench110 | chrome-worker | wasm | 27.7 | 9.59 | 14.9 | 47.6 | 219 | 772 | 1605 | 61.8 | 312 | 1065 | 2161 | 17.1× |
| bench110 | chrome-worker | wasm-opt | 26.5 | 7.65 | 14.6 | 49.6 | 221 | 804 | 1642 | 57.7 | 317 | 1121 | 2183 | 16.9× |
| bench110 | chrome-worker | wasm-simd | 26.2 | 7.27 | 13.9 | 49.2 | 222 | 817 | 1601 | 59.9 | 316 | 1071 | 2153 | 16.9× |
| dense110 | native | native-cpu | 169 | 10.7 | 18.2 | 163 | 1370 | 5144 | 10379 | 191 | 1574 | 5506 | 11239 | 11.0× (vs Chrome TS) |
| dense110 | native | native-default | 177 | 10.7 | 17.7 | 169 | 1453 | 5248 | 10792 | 196 | 1540 | 5726 | 11670 | 10.4× (vs Chrome TS) |
| dense110 | node | ts-full | 1965 | 238 | 2501 | 5109 | 25140 | 74051 | 132545 | 7674 | 31744 | 88700 | 188943 | not comparable |
| dense110 | node | ts-reduced | 1936 | 208 | 2317 | 5304 | 21807 | 70988 | 137502 | 7018 | 34390 | 101086 | 228414 | 1× |
| dense110 | node | wasm | 258 | 17.8 | 24.5 | 277 | 2114 | 7681 | 15580 | 286 | 2272 | 8468 | 16930 | 10.3× |
| dense110 | node | wasm-opt | 269 | 16.8 | 24.6 | 261 | 2065 | 8350 | 15994 | 284 | 2283 | 8472 | 17103 | 10.6× |
| dense110 | node | wasm-simd | 246 | 18.0 | 23.0 | 245 | 2122 | 7356 | 14775 | 279 | 2221 | 7795 | 16054 | 10.3× |
| dense110 | chrome-worker | ts-full | 1383 | 158 | 1534 | 3124 | 14427 | 44485 | 86845 | 3726 | 17655 | 54303 | 114921 | not comparable |
| dense110 | chrome-worker | ts-reduced | 1329 | 141 | 1441 | 2842 | 13760 | 41627 | 80324 | 3485 | 17143 | 50530 | 102718 | 1× |
| dense110 | chrome-worker | ts-reduced | 1364 | 153 | 1549 | 2958 | 14088 | 41893 | 82697 | 3503 | 17177 | 51030 | 102206 | 1× |
| dense110 | chrome-worker | ts-reduced | 1361 | 147 | 1517 | 3042 | 15103 | 44994 | 86507 | 4000 | 17365 | 52884 | 116358 | 1× |
| dense110 | chrome-worker | wasm | 267 | 18.3 | 23.7 | 262 | 2045 | 7570 | 15241 | 282 | 2271 | 8168 | 16605 | 7.4× |
| dense110 | chrome-worker | wasm | 256 | 18.4 | 22.6 | 260 | 2061 | 7668 | 15407 | 280 | 2201 | 8316 | 16589 | 7.3× |
| dense110 | chrome-worker | wasm | 257 | 16.8 | 23.3 | 261 | 2036 | 7524 | 15300 | 279 | 2246 | 8139 | 16470 | 7.4× |
| dense110 | chrome-worker | wasm-opt | 256 | 16.8 | 23.2 | 263 | 2043 | 7510 | 15532 | 284 | 2249 | 8131 | 17147 | 7.4× |
| dense110 | chrome-worker | wasm-simd | 246 | 16.7 | 22.0 | 247 | 1961 | 7150 | 14561 | 263 | 2098 | 7896 | 15643 | 7.7× |
| bench200 | native | native-cpu | 34.5 | 9.08 | 17.7 | 60.2 | 300 | 1055 | 2053 | 72.0 | 398 | 1411 | 2794 | 23.0× (vs Chrome TS) |
| bench200 | native | native-default | 35.7 | 8.74 | 18.6 | 60.6 | 302 | 1096 | 2105 | 72.4 | 399 | 1425 | 2882 | 22.9× (vs Chrome TS) |
| bench200 | node | ts-full | 924 | 249 | 1093 | 4305 | 13844 | 34005 | 57471 | 5759 | 16015 | 52108 | 91401 | not comparable |
| bench200 | node | ts-reduced | 886 | 254 | 1089 | 3873 | 10235 | 28951 | 57374 | 4646 | 15025 | 46858 | 83474 | 1× |
| bench200 | node | wasm | 48.9 | 14.1 | 26.2 | 85.9 | 409 | 1422 | 2822 | 101 | 546 | 1907 | 3889 | 25.0× |
| bench200 | node | wasm-opt | 47.4 | 14.3 | 27.0 | 89.5 | 429 | 1424 | 2817 | 103 | 536 | 1897 | 3856 | 23.9× |
| bench200 | node | wasm-simd | 47.1 | 14.8 | 24.4 | 83.4 | 415 | 1445 | 2896 | 98.4 | 535 | 1903 | 3882 | 24.7× |
| bench200 | chrome-worker | ts-full | 624 | 165 | 796 | 2615 | 7398 | 21629 | 39016 | 3200 | 10100 | 30297 | 55352 | not comparable |
| bench200 | chrome-worker | ts-reduced | 559 | 165 | 712 | 2139 | 6534 | 20354 | 37335 | 2802 | 8906 | 28376 | 53925 | 1× |
| bench200 | chrome-worker | ts-reduced | 564 | 151 | 721 | 1971 | 6765 | 19506 | 36212 | 2503 | 8822 | 27176 | 52286 | 1× |
| bench200 | chrome-worker | ts-reduced | 574 | 155 | 760 | 2241 | 6900 | 20209 | 39411 | 2747 | 10167 | 28510 | 53107 | 1× |
| bench200 | chrome-worker | wasm | 45.3 | 14.2 | 24.4 | 85.1 | 393 | 1402 | 2708 | 100 | 521 | 1835 | 3682 | 17.6× |
| bench200 | chrome-worker | wasm | 45.5 | 14.5 | 24.4 | 87.3 | 396 | 1383 | 2741 | 106 | 522 | 1846 | 3640 | 17.4× |
| bench200 | chrome-worker | wasm | 45.3 | 15.2 | 26.0 | 85.6 | 410 | 1402 | 2742 | 103 | 541 | 1843 | 3623 | 16.8× |
| bench200 | chrome-worker | wasm-opt | 47.1 | 15.2 | 25.3 | 87.9 | 407 | 1392 | 2760 | 101 | 557 | 1877 | 3690 | 16.9× |
| bench200 | chrome-worker | wasm-simd | 46.8 | 14.9 | 22.8 | 85.1 | 402 | 1396 | 2754 | 104 | 544 | 1888 | 3812 | 17.2× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.04 | 0.38 | 0.70 |
| bench10 | wasm | 0.04 | 0.39 | 0.69 |
| bench10 | wasm | 0.04 | 0.43 | 0.68 |
| bench10 | wasm-opt | 0.04 | 0.47 | 0.72 |
| bench10 | wasm-simd | 0.04 | 0.39 | 1.04 |
| bench50 | wasm | 0.04 | 1.58 | 1.87 |
| bench50 | wasm | 0.04 | 1.53 | 2.09 |
| bench50 | wasm | 0.03 | 1.45 | 1.37 |
| bench50 | wasm-opt | 0.03 | 1.48 | 2.00 |
| bench50 | wasm-simd | 0.03 | 1.41 | 1.71 |
| bench50_fire | wasm | 0.04 | 2.39 | 3.15 |
| bench50_fire | wasm | 0.04 | 2.26 | 3.65 |
| bench50_fire | wasm | 0.03 | 2.13 | 2.65 |
| bench50_fire | wasm-opt | 0.03 | 2.21 | 2.67 |
| bench50_fire | wasm-simd | 0.03 | 2.14 | 2.31 |
| dense50 | wasm | 0.04 | 3.30 | 6.13 |
| dense50 | wasm | 0.04 | 3.24 | 4.47 |
| dense50 | wasm | 0.03 | 2.88 | 2.90 |
| dense50 | wasm-opt | 0.03 | 2.98 | 3.71 |
| dense50 | wasm-simd | 0.03 | 3.02 | 4.16 |
| bench110 | wasm | 0.21 | 4.08 | 5.32 |
| bench110 | wasm | 0.21 | 4.06 | 6.12 |
| bench110 | wasm | 0.22 | 4.01 | 5.49 |
| bench110 | wasm-opt | 0.21 | 4.12 | 6.07 |
| bench110 | wasm-simd | 0.22 | 4.02 | 2.84 |
| dense110 | wasm | 0.04 | 8.28 | 12.9 |
| dense110 | wasm | 0.03 | 8.19 | 6.16 |
| dense110 | wasm | 0.03 | 7.04 | 12.3 |
| dense110 | wasm-opt | 0.03 | 7.21 | 12.5 |
| dense110 | wasm-simd | 0.03 | 7.07 | 11.7 |
| bench200 | wasm | 0.04 | 6.24 | 5.92 |
| bench200 | wasm | 0.04 | 6.88 | 8.51 |
| bench200 | wasm | 0.04 | 6.42 | 6.38 |
| bench200 | wasm-opt | 0.04 | 5.87 | 8.34 |
| bench200 | wasm-simd | 0.04 | 6.38 | 7.38 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 46 | 43.7 | 1.83 | 2.9% |
| bench10 | chrome-worker | ts-full | resim_k8 | 19 | 17.0 | 1.63 | 2.3% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 39 | 77.4 | 6.13 | 7.0% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 57 | 82.1 | 2.12 | 5.5% |
| bench10 | chrome-worker | ts-reduced | step | 47 | 50.4 | 2.34 | 3.4% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 12.8 | 1.27 | 2.1% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 50.7 | 1.65 | 6.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 59 | 92.8 | 1.80 | 6.2% |
| bench10 | chrome-worker | ts-reduced | step | 49 | 54.0 | 1.71 | 3.6% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 17 | 8.2 | 0.55 | 1.5% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 33 | 46.7 | 1.68 | 5.7% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 59 | 94.0 | 4.11 | 6.3% |
| bench10 | chrome-worker | ts-reduced | step | 50 | 44.5 | 1.41 | 3.0% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 18 | 12.4 | 1.55 | 2.1% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 34 | 56.6 | 1.93 | 6.4% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 60 | 88.9 | 1.91 | 5.9% |
| bench10 | node | ts-full | step | 131 | 59.3 | 1.72 | 4.0% |
| bench10 | node | ts-full | resim_k8 | 85 | 39.4 | 1.72 | 3.8% |
| bench10 | node | ts-full | rollback_k8 | 132 | 202.7 | 5.06 | 13.5% |
| bench10 | node | ts-full | rollback_k30 | 145 | 197.0 | 1.83 | 13.1% |
| bench10 | node | ts-reduced | step | 140 | 70.9 | 2.20 | 4.7% |
| bench10 | node | ts-reduced | resim_k8 | 75 | 28.6 | 1.61 | 3.5% |
| bench10 | node | ts-reduced | rollback_k8 | 135 | 168.8 | 2.00 | 12.8% |
| bench10 | node | ts-reduced | rollback_k30 | 143 | 167.4 | 1.79 | 11.2% |
| bench50 | chrome-worker | ts-full | step | 7 | 7.6 | 1.35 | 3.0% |
| bench50 | chrome-worker | ts-full | resim_k8 | 39 | 39.5 | 2.24 | 2.6% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 50 | 110.1 | 3.19 | 7.3% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 48 | 103.6 | 3.91 | 6.9% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 8.7 | 2.02 | 3.9% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 41 | 39.3 | 1.14 | 2.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 54 | 121.8 | 2.82 | 8.1% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 55 | 109.4 | 2.69 | 7.2% |
| bench50 | chrome-worker | ts-reduced | step | 6 | 6.1 | 1.10 | 2.7% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 40 | 43.6 | 3.43 | 2.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 51 | 103.8 | 2.49 | 6.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 51 | 131.3 | 3.57 | 8.7% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 30.1 | 23.64 | 12.1% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 42 | 86.5 | 28.42 | 5.8% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 52 | 133.8 | 6.03 | 8.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 53 | 123.6 | 2.77 | 8.2% |
| bench50 | node | ts-full | step | 24 | 16.0 | 1.11 | 5.2% |
| bench50 | node | ts-full | resim_k8 | 113 | 110.9 | 2.32 | 7.4% |
| bench50 | node | ts-full | rollback_k8 | 115 | 194.8 | 5.12 | 12.9% |
| bench50 | node | ts-full | rollback_k30 | 133 | 178.3 | 3.15 | 11.8% |
| bench50 | node | ts-reduced | step | 23 | 16.6 | 0.84 | 5.8% |
| bench50 | node | ts-reduced | resim_k8 | 123 | 86.0 | 1.10 | 5.7% |
| bench50 | node | ts-reduced | rollback_k8 | 131 | 166.3 | 4.91 | 11.1% |
| bench50 | node | ts-reduced | rollback_k30 | 137 | 182.0 | 3.41 | 12.1% |
| bench50_fire | chrome-worker | ts-full | step | 11 | 12.8 | 1.29 | 3.2% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 38 | 43.8 | 2.79 | 2.9% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 42 | 129.0 | 15.74 | 8.6% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 47 | 115.2 | 4.96 | 7.6% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 11.4 | 1.36 | 3.1% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 42 | 45.2 | 1.55 | 3.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 101.9 | 3.09 | 6.8% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 53 | 109.1 | 2.88 | 7.2% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 12.3 | 1.38 | 3.1% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 40 | 49.0 | 1.46 | 3.3% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 48 | 98.8 | 2.76 | 6.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 50 | 113.6 | 4.06 | 7.5% |
| bench50_fire | chrome-worker | ts-reduced | step | 11 | 12.0 | 1.30 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 38 | 53.8 | 2.69 | 3.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 46 | 125.7 | 4.99 | 8.3% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 50 | 112.8 | 2.85 | 7.5% |
| bench50_fire | node | ts-full | step | 42 | 53.5 | 2.00 | 9.7% |
| bench50_fire | node | ts-full | resim_k8 | 114 | 108.3 | 1.49 | 7.2% |
| bench50_fire | node | ts-full | rollback_k8 | 124 | 199.8 | 4.22 | 13.3% |
| bench50_fire | node | ts-full | rollback_k30 | 136 | 195.2 | 3.19 | 12.9% |
| bench50_fire | node | ts-reduced | step | 39 | 44.3 | 2.62 | 8.8% |
| bench50_fire | node | ts-reduced | resim_k8 | 105 | 191.4 | 3.40 | 12.7% |
| bench50_fire | node | ts-reduced | rollback_k8 | 115 | 230.4 | 7.68 | 15.3% |
| bench50_fire | node | ts-reduced | rollback_k30 | 138 | 197.2 | 3.02 | 12.9% |
| dense50 | chrome-worker | ts-full | step | 31 | 55.5 | 6.84 | 4.9% |
| dense50 | chrome-worker | ts-full | resim_k8 | 39 | 62.6 | 4.96 | 4.1% |
| dense50 | chrome-worker | ts-full | rollback_k8 | 43 | 112.7 | 9.02 | 7.5% |
| dense50 | chrome-worker | ts-full | rollback_k30 | 53 | 120.7 | 4.81 | 6.7% |
| dense50 | chrome-worker | ts-reduced | step | 30 | 44.8 | 7.21 | 4.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 42 | 51.3 | 1.72 | 3.4% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 47 | 104.4 | 4.36 | 6.9% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 51 | 96.7 | 3.19 | 6.2% |
| dense50 | chrome-worker | ts-reduced | step | 30 | 33.1 | 1.36 | 3.3% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 41 | 56.5 | 1.72 | 3.7% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 47 | 94.5 | 3.86 | 6.3% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 51 | 89.9 | 2.53 | 5.7% |
| dense50 | chrome-worker | ts-reduced | step | 31 | 38.5 | 1.54 | 3.8% |
| dense50 | chrome-worker | ts-reduced | resim_k8 | 42 | 57.6 | 1.66 | 3.8% |
| dense50 | chrome-worker | ts-reduced | rollback_k8 | 46 | 115.3 | 3.23 | 7.7% |
| dense50 | chrome-worker | ts-reduced | rollback_k30 | 49 | 96.1 | 3.45 | 6.2% |
| dense50 | node | ts-full | step | 119 | 113.1 | 3.59 | 7.7% |
| dense50 | node | ts-full | resim_k8 | 104 | 212.0 | 3.96 | 14.1% |
| dense50 | node | ts-full | rollback_k8 | 109 | 271.4 | 6.11 | 17.9% |
| dense50 | node | ts-full | rollback_k30 | 193 | 374.6 | 5.23 | 15.2% |
| dense50 | node | ts-reduced | step | 110 | 207.0 | 3.07 | 13.8% |
| dense50 | node | ts-reduced | resim_k8 | 118 | 164.8 | 2.18 | 10.9% |
| dense50 | node | ts-reduced | rollback_k8 | 122 | 203.1 | 4.48 | 13.5% |
| dense50 | node | ts-reduced | rollback_k30 | 188 | 319.4 | 5.46 | 13.9% |
| bench110 | chrome-worker | ts-full | step | 19 | 21.7 | 1.43 | 3.0% |
| bench110 | chrome-worker | ts-full | resim_k8 | 37 | 44.1 | 1.87 | 2.9% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 44 | 105.3 | 5.80 | 7.0% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 46 | 106.2 | 3.32 | 7.0% |
| bench110 | chrome-worker | ts-reduced | step | 19 | 21.8 | 1.55 | 3.2% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 39 | 46.3 | 2.57 | 3.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 48 | 113.3 | 3.76 | 7.5% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 50 | 110.6 | 3.59 | 7.3% |
| bench110 | chrome-worker | ts-reduced | step | 19 | 20.5 | 1.32 | 3.1% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 37 | 50.9 | 2.52 | 3.4% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 47 | 109.7 | 4.70 | 7.3% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 50 | 132.0 | 3.13 | 8.6% |
| bench110 | chrome-worker | ts-reduced | step | 19 | 27.7 | 3.35 | 3.9% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 39 | 56.2 | 1.64 | 3.7% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 45 | 151.6 | 15.61 | 10.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 48 | 118.0 | 5.98 | 7.8% |
| bench110 | node | ts-full | step | 70 | 73.2 | 1.72 | 7.6% |
| bench110 | node | ts-full | resim_k8 | 116 | 134.1 | 1.59 | 8.9% |
| bench110 | node | ts-full | rollback_k8 | 114 | 289.2 | 8.93 | 19.2% |
| bench110 | node | ts-full | rollback_k30 | 146 | 253.5 | 5.40 | 14.3% |
| bench110 | node | ts-reduced | step | 67 | 69.0 | 1.67 | 7.8% |
| bench110 | node | ts-reduced | resim_k8 | 117 | 155.1 | 2.14 | 10.3% |
| bench110 | node | ts-reduced | rollback_k8 | 123 | 228.9 | 12.33 | 15.2% |
| bench110 | node | ts-reduced | rollback_k30 | 139 | 263.4 | 3.69 | 15.9% |
| dense110 | chrome-worker | ts-full | step | 43 | 63.6 | 4.62 | 4.2% |
| dense110 | chrome-worker | ts-full | resim_k8 | 42 | 55.2 | 1.66 | 3.7% |
| dense110 | chrome-worker | ts-full | rollback_k8 | 47 | 96.1 | 2.42 | 6.3% |
| dense110 | chrome-worker | ts-full | rollback_k30 | 126 | 252.7 | 4.38 | 6.2% |
| dense110 | chrome-worker | ts-reduced | step | 44 | 71.6 | 9.43 | 4.8% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 44 | 63.7 | 1.71 | 4.2% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 45 | 100.3 | 5.21 | 6.7% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 123 | 247.0 | 5.00 | 6.5% |
| dense110 | chrome-worker | ts-reduced | step | 43 | 64.1 | 3.90 | 4.3% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 42 | 69.2 | 1.89 | 4.6% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 46 | 107.2 | 2.78 | 7.1% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 123 | 238.9 | 4.07 | 6.3% |
| dense110 | chrome-worker | ts-reduced | step | 43 | 65.1 | 5.63 | 4.3% |
| dense110 | chrome-worker | ts-reduced | resim_k8 | 39 | 91.1 | 6.15 | 6.0% |
| dense110 | chrome-worker | ts-reduced | rollback_k8 | 46 | 136.5 | 3.64 | 9.0% |
| dense110 | chrome-worker | ts-reduced | rollback_k30 | 123 | 277.5 | 3.29 | 7.0% |
| dense110 | node | ts-full | step | 116 | 130.4 | 2.28 | 8.7% |
| dense110 | node | ts-full | resim_k8 | 145 | 350.2 | 8.30 | 16.3% |
| dense110 | node | ts-full | rollback_k8 | 166 | 496.1 | 4.77 | 20.1% |
| dense110 | node | ts-full | rollback_k30 | 476 | 1109.5 | 8.95 | 17.5% |
| dense110 | node | ts-reduced | step | 117 | 231.7 | 2.76 | 15.4% |
| dense110 | node | ts-reduced | resim_k8 | 142 | 290.1 | 3.16 | 15.6% |
| dense110 | node | ts-reduced | rollback_k8 | 164 | 575.6 | 6.12 | 21.8% |
| dense110 | node | ts-reduced | rollback_k30 | 467 | 1402.8 | 8.50 | 19.7% |
| bench200 | chrome-worker | ts-full | step | 34 | 46.2 | 8.00 | 3.6% |
| bench200 | chrome-worker | ts-full | resim_k8 | 39 | 73.5 | 4.23 | 4.9% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 45 | 116.5 | 3.03 | 7.7% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 67 | 172.4 | 4.49 | 7.9% |
| bench200 | chrome-worker | ts-reduced | step | 33 | 34.7 | 1.39 | 3.1% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 40 | 56.5 | 4.35 | 3.7% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 109.6 | 2.96 | 7.3% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 65 | 175.4 | 5.84 | 8.5% |
| bench200 | chrome-worker | ts-reduced | step | 33 | 33.4 | 1.23 | 2.9% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 40 | 58.2 | 3.92 | 3.9% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 107.5 | 2.77 | 7.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 65 | 146.2 | 3.75 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 34 | 46.3 | 1.68 | 4.0% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 38 | 88.3 | 2.86 | 5.9% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 48 | 209.4 | 34.83 | 13.4% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 65 | 191.0 | 6.29 | 9.2% |
| bench200 | node | ts-full | step | 103 | 133.6 | 3.91 | 8.9% |
| bench200 | node | ts-full | resim_k8 | 100 | 216.5 | 6.56 | 14.1% |
| bench200 | node | ts-full | rollback_k8 | 121 | 308.8 | 3.50 | 20.4% |
| bench200 | node | ts-full | rollback_k30 | 254 | 732.7 | 9.99 | 20.3% |
| bench200 | node | ts-reduced | step | 105 | 207.7 | 6.14 | 13.8% |
| bench200 | node | ts-reduced | resim_k8 | 125 | 190.6 | 2.64 | 12.6% |
| bench200 | node | ts-reduced | rollback_k8 | 122 | 303.7 | 7.37 | 20.2% |
| bench200 | node | ts-reduced | rollback_k30 | 245 | 642.2 | 7.22 | 19.8% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- **DISAGREES** bench10: rollbackTo 654 µs (p99 2560) vs rollback_k8 530 µs (23%)
- bench110: rollbackTo 8344 µs (p99 15935) vs rollback_k8 8127 µs (3%)
- bench200: rollbackTo 16745 µs (p99 31242) vs rollback_k8 15025 µs (11%)
- bench50: rollbackTo 2620 µs (p99 6305) vs rollback_k8 2415 µs (9%)
- bench50_fire: rollbackTo 3619 µs (p99 6923) vs rollback_k8 4255 µs (-15%)
- dense110: rollbackTo 34004 µs (p99 57446) vs rollback_k8 34390 µs (-1%)
- dense50: rollbackTo 10687 µs (p99 18895) vs rollback_k8 10631 µs (1%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 817.8 KiB | 279.4 KiB | 215.8 KiB |
| wasm-simd | 962.5 KiB | 299.2 KiB | 230.6 KiB |
| wasm | 969.3 KiB | 300.0 KiB | 230.3 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 12.4 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 12.0 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 9.6 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 9.2 | true | 8 |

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
