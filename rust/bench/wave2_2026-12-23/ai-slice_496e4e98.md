# Rust-core benchmark (ai stage)

2026-12-23T21:32:51.324Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 0.70 0.99 1.09 · after 1.00 1.20 1.19
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git 496e4e98d9
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 103 (180) | 6.79 (9.48) | **15.1× [14.8–15.4]** | 82.9 (125) | 6.14 (9.24) | 13.5× [13.3–13.5] | 6.62 (15.5×) |
| bench10 | 8 | 343 (2410) | 41.3 (56.7) | **8.2× [8.0–8.3]** | 245 (335) | 36.1 (49.8) | 6.6× [6.5–6.8] | 40.7 (8.4×) |
| bench10 | 30 | 1061 (3085) | 151 (215) | **7.0× [6.7–7.0]** | 727 (1950) | 131 (185) | 5.4× [5.4–5.5] | 148 (7.2×) |
| bench10 | 60 | 2075 (4240) | 307 (425) | **6.5× [6.5–6.8]** | 1451 (2970) | 267 (375) | 5.2× [5.1–5.4] | 302 (6.9×) |
| bench50 | 1 | 451 (4100) | 28.4 (46.5) | **15.3× [15.0–15.9]** | 355 (3330) | 24.3 (40.7) | 14.6× [14.3–15.0] | 27.8 (16.3×) |
| bench50 | 8 | 1714 (4915) | 180 (255) | **9.0× [8.9–9.5]** | 1127 (2925) | 152 (220) | 7.6× [7.4–7.6] | 177 (9.7×) |
| bench50 | 30 | 4914 (8020) | 709 (970) | **6.9× [6.9–7.2]** | 3350 (5385) | 593 (805) | 5.7× [5.7–5.7] | 692 (7.1×) |
| bench50 | 60 | 9486 (13025) | 1469 (1835) | **6.5× [6.3–6.6]** | 6343 (8705) | 1259 (1540) | 5.1× [5.0–5.2] | 1447 (6.6×) |
| bench50_fire | 1 | 708 (4210) | 46.7 (70.3) | **15.2× [15.1–15.2]** | 606 (3325) | 39.1 (64.6) | 14.7× [14.5–15.5] | 46.3 (15.3×) |
| bench50_fire | 8 | 2677 (6130) | 314 (470) | **8.1× [8.1–8.5]** | 1911 (4175) | 259 (400) | 7.4× [7.3–7.4] | 320 (8.4×) |
| bench50_fire | 30 | 8206 (11775) | 1306 (1770) | **6.2× [6.1–6.3]** | 5784 (8535) | 1109 (1520) | 5.2× [5.2–5.3] | 1315 (6.2×) |
| bench50_fire | 60 | 15492 (19595) | 2644 (3380) | **5.8× [5.7–5.9]** | 11376 (15020) | 2249 (2885) | 4.9× [4.7–5.1] | 2627 (5.9×) |
| bench110 | 1 | 1798 (5740) | 100 (181) | **15.3× [14.9–17.9]** | 1279 (4630) | 83.7 (170) | 14.9× [14.4–15.3] | 98.7 (18.2×) |
| bench110 | 8 | 5369 (9215) | 657 (770) | **7.6× [7.6–8.2]** | 3747 (5805) | 521 (630) | 7.2× [7.1–7.3] | 641 (8.4×) |
| bench110 | 30 | 16130 (20845) | 2452 (2800) | **6.0× [5.8–6.6]** | 11285 (13390) | 1955 (2225) | 5.4× [5.4–5.8] | 2420 (6.7×) |
| bench110 | 60 | 30946 (91105) | 4856 (5605) | **6.0× [5.9–6.4]** | 20460 (23495) | 3875 (4505) | 5.3× [5.3–5.3] | 4770 (6.5×) |
| bench200 | 1 | 3148 (8530) | 190 (390) | **14.4× [14.4–16.6]** | 2282 (6555) | 168 (365) | 13.6× [13.5–14.1] | 188 (16.8×) |
| bench200 | 8 | 9080 (13535) | 1211 (1585) | **7.4× [7.2–7.5]** | 6606 (10075) | 1020 (1355) | 6.3× [6.3–6.5] | 1193 (7.6×) |
| bench200 | 30 | 27118 (32690) | 4329 (5205) | **6.0× [5.9–6.3]** | 19798 (23020) | 3628 (4385) | 5.2× [5.2–5.5] | 4264 (6.4×) |
| bench200 | 60 | 50193 (62190) | 8484 (10875) | **5.7× [5.7–5.9]** | 35660 (43740) | 7098 (9205) | 5.0× [5.0–5.1] | 8384 (6.0×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 15.1× clears · K=8 8.2× clears · K=30 7.0× clears · K=60 6.5× clears
- bench50: K=1 15.3× clears · K=8 9.0× clears · K=30 6.9× clears · K=60 6.5× clears
- bench50_fire: K=1 15.2× clears · K=8 8.1× clears · K=30 6.2× clears · K=60 5.8× clears
- bench110: K=1 15.3× clears · K=8 7.6× clears · K=30 6.0× clears · K=60 6.0× clears
- bench200: K=1 14.4× clears · K=8 7.4× clears · K=30 6.0× clears · K=60 5.7× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 13 MiB / TS 25 MiB · bench50 wasm 42 MiB / TS 56 MiB · bench50_fire wasm 54 MiB / TS 77 MiB · bench110 wasm 84 MiB / TS 130 MiB · bench200 wasm 140 MiB / TS 185 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 3.50 | 0.51 | 0.66 | 3.82 | 25.5 | 93.0 | 189 | 4.26 | 29.1 | 107 | 217 | 9.6× (vs Chrome TS) |
| bench10 | native | native-default | 3.71 | 0.37 | 0.74 | 4.12 | 27.2 | 98.9 | 200 | 4.62 | 31.3 | 114 | 232 | 9.0× (vs Chrome TS) |
| bench10 | node | ts-full | 34.0 | 19.1 | 54.5 | 168 | 439 | 1199 | 2338 | 210 | 663 | 1907 | 3704 | not comparable |
| bench10 | node | ts-reduced | 26.1 | 15.2 | 41.3 | 117 | 315 | 896 | 1747 | 141 | 487 | 1474 | 2826 | 1× |
| bench10 | node | wasm | 6.08 | 0.49 | 1.03 | 6.57 | 39.4 | 143 | 290 | 7.41 | 45.9 | 167 | 339 | 8.0× |
| bench10 | node | wasm-opt | 5.95 | 0.64 | 1.03 | 6.55 | 38.9 | 141 | 287 | 7.32 | 45.2 | 166 | 336 | 8.1× |
| bench10 | node | wasm-simd | 6.07 | 0.86 | 1.00 | 6.67 | 39.6 | 144 | 294 | 7.49 | 46.6 | 170 | 347 | 8.0× |
| bench10 | chrome-worker | ts-full | 26.9 | 10.0 | 39.6 | 116 | 325 | 946 | 1806 | 146 | 454 | 1360 | 2670 | not comparable |
| bench10 | chrome-worker | ts-reduced | 20.8 | 6.08 | 33.1 | 81.5 | 236 | 707 | 1376 | 103 | 340 | 1032 | 2007 | 1× |
| bench10 | chrome-worker | ts-reduced | 21.0 | 8.08 | 32.9 | 79.7 | 234 | 704 | 1392 | 98.3 | 330 | 1048 | 2001 | 1× |
| bench10 | chrome-worker | ts-reduced | 22.2 | 8.67 | 34.1 | 82.9 | 245 | 727 | 1451 | 103 | 343 | 1061 | 2075 | 1× |
| bench10 | chrome-worker | wasm | 5.56 | 0.69 | 0.89 | 6.02 | 36.2 | 131 | 269 | 6.73 | 41.5 | 153 | 310 | 6.8× |
| bench10 | chrome-worker | wasm | 5.47 | 0.44 | 0.89 | 5.99 | 35.7 | 130 | 266 | 6.66 | 41.1 | 151 | 306 | 6.9× |
| bench10 | chrome-worker | wasm | 5.51 | 0.54 | 0.96 | 6.14 | 36.1 | 131 | 267 | 6.79 | 41.3 | 151 | 307 | 6.8× |
| bench10 | chrome-worker | wasm-opt | 5.47 | 0.69 | 0.90 | 5.97 | 35.5 | 129 | 265 | 6.62 | 40.7 | 149 | 304 | 6.9× |
| bench10 | chrome-worker | wasm-simd | 5.40 | 0.64 | 0.83 | 5.94 | 35.6 | 129 | 264 | 6.62 | 40.7 | 148 | 302 | 6.9× |
| bench50 | native | native-cpu | 15.6 | 1.30 | 2.86 | 16.5 | 111 | 422 | 898 | 19.3 | 134 | 513 | 1062 | 10.2× (vs Chrome TS) |
| bench50 | native | native-default | 16.4 | 1.81 | 3.25 | 17.6 | 118 | 450 | 945 | 20.6 | 140 | 535 | 1120 | 9.6× (vs Chrome TS) |
| bench50 | node | ts-full | 153 | 52.6 | 230 | 690 | 2087 | 5369 | 10243 | 901 | 2931 | 8240 | 15459 | not comparable |
| bench50 | node | ts-reduced | 127 | 71.2 | 190 | 484 | 1621 | 4462 | 8558 | 606 | 2257 | 6680 | 12590 | 1× |
| bench50 | node | wasm | 23.0 | 2.20 | 4.56 | 26.1 | 164 | 639 | 1348 | 30.7 | 196 | 773 | 1592 | 9.9× |
| bench50 | node | wasm-opt | 22.4 | 2.83 | 4.82 | 25.4 | 160 | 629 | 1322 | 30.5 | 194 | 747 | 1561 | 10.2× |
| bench50 | node | wasm-simd | 22.5 | 2.81 | 4.34 | 25.6 | 161 | 626 | 1330 | 30.5 | 194 | 751 | 1559 | 10.1× |
| bench50 | chrome-worker | ts-full | 121 | 44.1 | 170 | 491 | 1474 | 4159 | 7850 | 608 | 2073 | 6203 | 12025 | not comparable |
| bench50 | chrome-worker | ts-reduced | 98.5 | 28.1 | 156 | 360 | 1148 | 3382 | 6474 | 435 | 1613 | 4909 | 9705 | 1× |
| bench50 | chrome-worker | ts-reduced | 97.3 | 27.8 | 146 | 346 | 1140 | 3366 | 6406 | 427 | 1635 | 5073 | 9301 | 1× |
| bench50 | chrome-worker | ts-reduced | 101 | 27.4 | 147 | 355 | 1127 | 3350 | 6343 | 451 | 1714 | 4914 | 9486 | 1× |
| bench50 | chrome-worker | wasm | 21.8 | 1.98 | 3.85 | 24.1 | 150 | 593 | 1255 | 28.4 | 181 | 709 | 1479 | 7.5× |
| bench50 | chrome-worker | wasm | 21.8 | 2.45 | 3.85 | 24.3 | 150 | 592 | 1252 | 28.5 | 181 | 701 | 1470 | 7.5× |
| bench50 | chrome-worker | wasm | 21.9 | 1.94 | 3.89 | 24.3 | 152 | 593 | 1259 | 28.4 | 180 | 709 | 1469 | 7.4× |
| bench50 | chrome-worker | wasm-opt | 21.8 | 2.40 | 3.87 | 23.8 | 149 | 586 | 1254 | 28.1 | 178 | 699 | 1475 | 7.6× |
| bench50 | chrome-worker | wasm-simd | 21.7 | 2.28 | 3.64 | 23.7 | 150 | 588 | 1247 | 27.8 | 177 | 692 | 1447 | 7.5× |
| bench50_fire | native | native-cpu | 25.9 | 1.71 | 3.61 | 27.4 | 186 | 758 | 1542 | 32.8 | 233 | 924 | 1866 | 10.3× (vs Chrome TS) |
| bench50_fire | native | native-default | 27.3 | 2.18 | 4.17 | 29.0 | 196 | 785 | 1605 | 35.1 | 246 | 981 | 1967 | 9.7× (vs Chrome TS) |
| bench50_fire | node | ts-full | 255 | 62.8 | 335 | 1069 | 3454 | 9195 | 16892 | 1475 | 4521 | 12996 | 24919 | not comparable |
| bench50_fire | node | ts-reduced | 216 | 79.1 | 286 | 820 | 2771 | 7582 | 14091 | 1150 | 3628 | 10558 | 20213 | 1× |
| bench50_fire | node | wasm | 41.4 | 3.39 | 5.54 | 42.4 | 285 | 1189 | 2393 | 50.8 | 344 | 1421 | 2854 | 9.7× |
| bench50_fire | node | wasm-opt | 40.2 | 4.60 | 5.57 | 41.4 | 281 | 1175 | 2363 | 49.8 | 344 | 1393 | 2843 | 9.9× |
| bench50_fire | node | wasm-simd | 40.3 | 4.46 | 5.37 | 42.2 | 286 | 1190 | 2400 | 51.0 | 345 | 1409 | 2851 | 9.7× |
| bench50_fire | chrome-worker | ts-full | 210 | 37.7 | 262 | 785 | 2398 | 6972 | 13241 | 932 | 3186 | 9906 | 19381 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 177 | 28.4 | 219 | 581 | 1906 | 5856 | 11036 | 719 | 2601 | 8181 | 15407 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 179 | 29.1 | 216 | 575 | 1934 | 5813 | 10696 | 722 | 2603 | 8156 | 15409 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 172 | 29.6 | 214 | 606 | 1911 | 5784 | 11376 | 708 | 2677 | 8206 | 15492 | 1× |
| bench50_fire | chrome-worker | wasm | 37.8 | 2.36 | 4.87 | 39.5 | 261 | 1114 | 2252 | 47.2 | 319 | 1325 | 2665 | 7.3× |
| bench50_fire | chrome-worker | wasm | 38.4 | 2.37 | 4.63 | 39.7 | 263 | 1126 | 2275 | 47.7 | 321 | 1336 | 2690 | 7.3× |
| bench50_fire | chrome-worker | wasm | 37.8 | 2.36 | 4.57 | 39.1 | 259 | 1109 | 2249 | 46.7 | 314 | 1306 | 2644 | 7.4× |
| bench50_fire | chrome-worker | wasm-opt | 38.1 | 2.31 | 4.66 | 39.5 | 260 | 1119 | 2270 | 47.1 | 316 | 1322 | 2676 | 7.3× |
| bench50_fire | chrome-worker | wasm-simd | 37.7 | 2.20 | 4.33 | 39.0 | 260 | 1108 | 2239 | 46.3 | 320 | 1315 | 2627 | 7.3× |
| bench110 | native | native-cpu | 46.5 | 3.78 | 8.25 | 58.3 | 369 | 1394 | 2774 | 72.1 | 486 | 1826 | 3631 | 10.1× (vs Chrome TS) |
| bench110 | native | native-default | 49.0 | 4.91 | 8.49 | 61.3 | 385 | 1458 | 2909 | 76.3 | 511 | 1927 | 3842 | 9.7× (vs Chrome TS) |
| bench110 | node | ts-full | 506 | 153 | 671 | 2590 | 6982 | 18656 | 32836 | 3343 | 9994 | 26888 | 51153 | not comparable |
| bench110 | node | ts-reduced | 407 | 117 | 565 | 1920 | 5452 | 14725 | 26727 | 2577 | 7909 | 21486 | 40994 | 1× |
| bench110 | node | wasm | 68.5 | 8.29 | 12.4 | 87.8 | 552 | 2074 | 4099 | 106 | 699 | 2625 | 5186 | 9.9× |
| bench110 | node | wasm-opt | 66.6 | 7.27 | 12.6 | 86.5 | 541 | 2031 | 4016 | 104 | 684 | 2579 | 5102 | 10.1× |
| bench110 | node | wasm-simd | 67.4 | 7.12 | 11.7 | 87.0 | 546 | 2056 | 4056 | 105 | 688 | 2592 | 5106 | 10.0× |
| bench110 | chrome-worker | ts-full | 374 | 106 | 485 | 1652 | 4607 | 12968 | 25223 | 2001 | 6338 | 18639 | 35679 | not comparable |
| bench110 | chrome-worker | ts-reduced | 315 | 77.3 | 419 | 1230 | 3719 | 10628 | 20509 | 1535 | 4972 | 14749 | 29183 | 1× |
| bench110 | chrome-worker | ts-reduced | 315 | 76.5 | 421 | 1275 | 3815 | 10698 | 20670 | 1499 | 5025 | 14387 | 29057 | 1× |
| bench110 | chrome-worker | ts-reduced | 325 | 79.1 | 431 | 1279 | 3747 | 11285 | 20460 | 1798 | 5369 | 16130 | 30946 | 1× |
| bench110 | chrome-worker | wasm | 65.0 | 5.91 | 10.1 | 85.5 | 522 | 1958 | 3888 | 100 | 655 | 2461 | 4868 | 7.2× |
| bench110 | chrome-worker | wasm | 65.2 | 5.95 | 10.0 | 85.4 | 523 | 1966 | 3898 | 101 | 658 | 2463 | 4884 | 7.2× |
| bench110 | chrome-worker | wasm | 64.8 | 5.97 | 10.2 | 83.7 | 521 | 1955 | 3875 | 100 | 657 | 2452 | 4856 | 7.2× |
| bench110 | chrome-worker | wasm-opt | 64.5 | 6.48 | 10.6 | 82.3 | 510 | 1951 | 3861 | 99.4 | 646 | 2446 | 4828 | 7.4× |
| bench110 | chrome-worker | wasm-simd | 64.1 | 6.21 | 9.79 | 82.4 | 514 | 1934 | 3824 | 98.7 | 641 | 2420 | 4770 | 7.3× |
| bench200 | native | native-cpu | 84.3 | 8.31 | 13.5 | 114 | 704 | 2557 | 5011 | 134 | 871 | 3181 | 6280 | 9.4× (vs Chrome TS) |
| bench200 | native | native-default | 88.9 | 8.08 | 14.2 | 122 | 747 | 2702 | 5304 | 144 | 932 | 3364 | 6611 | 8.8× (vs Chrome TS) |
| bench200 | node | ts-full | 903 | 273 | 1119 | 4876 | 12791 | 34275 | 59478 | 5991 | 18042 | 48137 | 90925 | not comparable |
| bench200 | node | ts-reduced | 767 | 234 | 920 | 3528 | 10295 | 28878 | 48738 | 4555 | 13414 | 38751 | 73644 | 1× |
| bench200 | node | wasm | 125 | 10.7 | 20.3 | 173 | 1078 | 3829 | 7498 | 201 | 1303 | 4604 | 9078 | 9.5× |
| bench200 | node | wasm-opt | 122 | 14.7 | 19.6 | 169 | 1052 | 3735 | 7318 | 200 | 1270 | 4485 | 8697 | 9.8× |
| bench200 | node | wasm-simd | 123 | 10.9 | 19.1 | 171 | 1056 | 3779 | 7352 | 196 | 1277 | 4524 | 8930 | 9.7× |
| bench200 | chrome-worker | ts-full | 660 | 186 | 803 | 2818 | 7932 | 22074 | 42007 | 3468 | 10678 | 31182 | 58326 | not comparable |
| bench200 | chrome-worker | ts-reduced | 567 | 142 | 675 | 2396 | 6467 | 18786 | 35748 | 2730 | 8946 | 25474 | 48881 | 1× |
| bench200 | chrome-worker | ts-reduced | 568 | 144 | 691 | 2247 | 6448 | 18797 | 36077 | 2789 | 8722 | 25945 | 48893 | 1× |
| bench200 | chrome-worker | ts-reduced | 562 | 143 | 717 | 2282 | 6606 | 19798 | 35660 | 3148 | 9080 | 27118 | 50193 | 1× |
| bench200 | chrome-worker | wasm | 119 | 12.1 | 16.6 | 170 | 1024 | 3628 | 7089 | 190 | 1210 | 4338 | 8529 | 6.4× |
| bench200 | chrome-worker | wasm | 119 | 12.3 | 16.5 | 167 | 1020 | 3613 | 7115 | 194 | 1216 | 4340 | 8520 | 6.5× |
| bench200 | chrome-worker | wasm | 120 | 11.9 | 16.7 | 168 | 1020 | 3628 | 7098 | 190 | 1211 | 4329 | 8484 | 6.5× |
| bench200 | chrome-worker | wasm-opt | 119 | 12.1 | 16.9 | 162 | 1009 | 3595 | 7030 | 186 | 1196 | 4284 | 8448 | 6.5× |
| bench200 | chrome-worker | wasm-simd | 121 | 11.7 | 15.5 | 166 | 1015 | 3580 | 7076 | 188 | 1193 | 4264 | 8384 | 6.5× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.04 | 0.37 | 0.66 |
| bench10 | wasm | 0.04 | 0.41 | 0.69 |
| bench10 | wasm | 0.03 | 0.39 | 0.73 |
| bench10 | wasm-opt | 0.03 | 0.38 | 0.71 |
| bench10 | wasm-simd | 0.03 | 0.38 | 0.66 |
| bench50 | wasm | 0.03 | 1.39 | 1.86 |
| bench50 | wasm | 0.03 | 1.48 | 1.81 |
| bench50 | wasm | 0.04 | 1.43 | 1.99 |
| bench50 | wasm-opt | 0.04 | 1.43 | 2.03 |
| bench50 | wasm-simd | 0.04 | 1.40 | 1.77 |
| bench50_fire | wasm | 0.04 | 2.25 | 2.35 |
| bench50_fire | wasm | 0.04 | 2.08 | 2.32 |
| bench50_fire | wasm | 0.04 | 2.13 | 2.23 |
| bench50_fire | wasm-opt | 0.04 | 2.12 | 2.50 |
| bench50_fire | wasm-simd | 0.04 | 2.16 | 2.38 |
| bench110 | wasm | 0.53 | 3.78 | 4.42 |
| bench110 | wasm | 0.54 | 3.85 | 4.77 |
| bench110 | wasm | 0.53 | 3.59 | 4.42 |
| bench110 | wasm-opt | 0.52 | 3.74 | 4.32 |
| bench110 | wasm-simd | 0.54 | 3.88 | 4.81 |
| bench200 | wasm | 0.03 | 6.08 | 6.42 |
| bench200 | wasm | 0.03 | 6.15 | 6.33 |
| bench200 | wasm | 0.03 | 5.92 | 5.85 |
| bench200 | wasm-opt | 0.03 | 5.79 | 6.35 |
| bench200 | wasm-simd | 0.03 | 5.84 | 6.29 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 47 | 38.6 | 1.52 | 2.6% |
| bench10 | chrome-worker | ts-full | resim_k8 | 25 | 42.3 | 2.17 | 5.2% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 41 | 85.2 | 2.68 | 7.7% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 54 | 93.6 | 2.69 | 6.2% |
| bench10 | chrome-worker | ts-reduced | step | 56 | 52.4 | 1.76 | 3.5% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 28.9 | 1.72 | 5.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 32 | 64.3 | 2.53 | 8.1% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 63 | 102.7 | 2.07 | 6.8% |
| bench10 | chrome-worker | ts-reduced | step | 57 | 47.8 | 1.52 | 3.2% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 27.3 | 1.65 | 5.0% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 31 | 61.8 | 2.43 | 8.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 62 | 104.5 | 2.36 | 7.0% |
| bench10 | chrome-worker | ts-reduced | step | 55 | 58.3 | 1.26 | 3.9% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 19 | 29.3 | 1.85 | 5.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 32 | 67.4 | 3.13 | 8.6% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 61 | 104.3 | 3.15 | 7.0% |
| bench10 | node | ts-full | step | 139 | 65.8 | 1.91 | 4.4% |
| bench10 | node | ts-full | resim_k8 | 100 | 95.7 | 1.75 | 8.3% |
| bench10 | node | ts-full | rollback_k8 | 140 | 199.8 | 2.08 | 13.3% |
| bench10 | node | ts-full | rollback_k30 | 140 | 159.1 | 1.77 | 10.6% |
| bench10 | node | ts-reduced | step | 160 | 73.8 | 1.99 | 4.9% |
| bench10 | node | ts-reduced | resim_k8 | 79 | 70.0 | 1.82 | 8.7% |
| bench10 | node | ts-reduced | rollback_k8 | 138 | 186.9 | 2.17 | 14.8% |
| bench10 | node | ts-reduced | rollback_k30 | 169 | 212.3 | 1.91 | 14.1% |
| bench50 | chrome-worker | ts-full | step | 8 | 6.0 | 0.84 | 2.4% |
| bench50 | chrome-worker | ts-full | resim_k8 | 42 | 74.9 | 2.27 | 5.0% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 51 | 123.2 | 3.46 | 8.2% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 53 | 120.0 | 2.67 | 7.9% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 5.9 | 0.89 | 2.9% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 48 | 76.9 | 2.24 | 5.1% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 57 | 132.5 | 2.77 | 8.8% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 58 | 118.5 | 2.71 | 7.9% |
| bench50 | chrome-worker | ts-reduced | step | 7 | 5.2 | 0.83 | 2.6% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 48 | 70.6 | 2.26 | 4.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 56 | 133.3 | 2.91 | 8.9% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 58 | 124.0 | 3.08 | 8.3% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 6.7 | 0.95 | 3.2% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 48 | 79.2 | 2.18 | 5.3% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 52 | 160.4 | 23.76 | 10.7% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 58 | 132.6 | 4.17 | 8.8% |
| bench50 | node | ts-full | step | 28 | 13.7 | 0.68 | 4.4% |
| bench50 | node | ts-full | resim_k8 | 118 | 152.6 | 2.66 | 10.2% |
| bench50 | node | ts-full | rollback_k8 | 130 | 184.7 | 2.39 | 12.3% |
| bench50 | node | ts-full | rollback_k30 | 141 | 175.8 | 3.08 | 11.7% |
| bench50 | node | ts-reduced | step | 26 | 13.2 | 0.70 | 5.1% |
| bench50 | node | ts-reduced | resim_k8 | 131 | 145.9 | 2.48 | 9.7% |
| bench50 | node | ts-reduced | rollback_k8 | 144 | 182.1 | 3.55 | 12.1% |
| bench50 | node | ts-reduced | rollback_k30 | 157 | 176.1 | 2.88 | 11.7% |
| bench50_fire | chrome-worker | ts-full | step | 13 | 15.8 | 2.73 | 3.7% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 40 | 76.3 | 2.82 | 5.1% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 48 | 111.8 | 3.43 | 7.4% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 50 | 108.9 | 2.94 | 7.3% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 12.4 | 1.57 | 3.5% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 46 | 77.7 | 2.20 | 5.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 52 | 122.8 | 3.19 | 8.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 57 | 113.0 | 2.92 | 7.5% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 11.8 | 1.30 | 3.3% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 46 | 73.6 | 2.71 | 4.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 51 | 115.2 | 2.90 | 7.7% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 56 | 108.9 | 2.49 | 7.2% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 11.0 | 1.06 | 3.2% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 45 | 84.6 | 2.11 | 5.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 51 | 137.3 | 6.82 | 9.1% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 54 | 142.2 | 19.60 | 9.5% |
| bench50_fire | node | ts-full | step | 48 | 25.8 | 0.71 | 5.0% |
| bench50_fire | node | ts-full | resim_k8 | 114 | 189.7 | 2.67 | 12.6% |
| bench50_fire | node | ts-full | rollback_k8 | 129 | 226.0 | 4.20 | 15.0% |
| bench50_fire | node | ts-full | rollback_k30 | 142 | 189.2 | 3.19 | 12.5% |
| bench50_fire | node | ts-reduced | step | 43 | 29.8 | 0.90 | 6.8% |
| bench50_fire | node | ts-reduced | resim_k8 | 126 | 167.0 | 4.25 | 11.0% |
| bench50_fire | node | ts-reduced | rollback_k8 | 136 | 207.3 | 4.57 | 13.8% |
| bench50_fire | node | ts-reduced | rollback_k30 | 153 | 167.2 | 2.86 | 11.0% |
| bench110 | chrome-worker | ts-full | step | 23 | 21.0 | 1.06 | 2.8% |
| bench110 | chrome-worker | ts-full | resim_k8 | 41 | 80.6 | 2.42 | 5.3% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 47 | 120.4 | 2.93 | 8.0% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 50 | 111.9 | 3.51 | 7.4% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 22.2 | 1.16 | 3.5% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 44 | 72.6 | 2.07 | 4.8% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 52 | 117.1 | 3.94 | 7.8% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 55 | 115.0 | 3.05 | 7.5% |
| bench110 | chrome-worker | ts-reduced | step | 22 | 20.6 | 1.27 | 3.2% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 43 | 75.4 | 2.47 | 5.0% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 52 | 117.4 | 3.43 | 7.8% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 54 | 112.4 | 3.14 | 7.5% |
| bench110 | chrome-worker | ts-reduced | step | 22 | 24.9 | 1.83 | 3.8% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 44 | 78.5 | 2.14 | 5.2% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 148.3 | 3.85 | 9.9% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 53 | 136.5 | 10.73 | 9.0% |
| bench110 | node | ts-full | step | 86 | 83.4 | 1.63 | 8.1% |
| bench110 | node | ts-full | resim_k8 | 115 | 205.0 | 2.37 | 13.6% |
| bench110 | node | ts-full | rollback_k8 | 121 | 284.7 | 4.88 | 18.7% |
| bench110 | node | ts-full | rollback_k30 | 167 | 279.9 | 4.09 | 14.6% |
| bench110 | node | ts-reduced | step | 80 | 48.1 | 1.02 | 5.8% |
| bench110 | node | ts-reduced | resim_k8 | 128 | 183.7 | 1.87 | 12.2% |
| bench110 | node | ts-reduced | rollback_k8 | 132 | 269.0 | 5.84 | 17.9% |
| bench110 | node | ts-reduced | rollback_k30 | 149 | 228.4 | 4.94 | 14.8% |
| bench200 | chrome-worker | ts-full | step | 43 | 41.1 | 3.05 | 3.1% |
| bench200 | chrome-worker | ts-full | resim_k8 | 43 | 77.3 | 2.13 | 5.1% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 49 | 132.0 | 3.29 | 8.7% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 76 | 168.9 | 4.29 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 40 | 38.8 | 3.39 | 3.4% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 46 | 73.5 | 2.03 | 4.9% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 51 | 130.3 | 5.01 | 8.7% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 68 | 146.0 | 4.65 | 7.7% |
| bench200 | chrome-worker | ts-reduced | step | 40 | 45.2 | 3.55 | 3.9% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 47 | 76.0 | 1.89 | 5.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 51 | 128.7 | 6.14 | 8.6% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 69 | 152.8 | 4.08 | 8.1% |
| bench200 | chrome-worker | ts-reduced | step | 39 | 39.1 | 1.35 | 3.4% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 45 | 81.9 | 2.48 | 5.4% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 139.8 | 3.77 | 9.3% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 69 | 292.0 | 79.52 | 14.2% |
| bench200 | node | ts-full | step | 135 | 98.4 | 2.63 | 6.6% |
| bench200 | node | ts-full | resim_k8 | 122 | 258.6 | 3.38 | 17.0% |
| bench200 | node | ts-full | rollback_k8 | 118 | 348.3 | 3.89 | 23.1% |
| bench200 | node | ts-full | rollback_k30 | 294 | 586.9 | 6.85 | 17.4% |
| bench200 | node | ts-reduced | step | 144 | 201.3 | 2.05 | 13.4% |
| bench200 | node | ts-reduced | resim_k8 | 133 | 223.1 | 5.06 | 14.8% |
| bench200 | node | ts-reduced | rollback_k8 | 139 | 308.8 | 3.00 | 20.4% |
| bench200 | node | ts-reduced | rollback_k30 | 264 | 478.3 | 6.91 | 17.4% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- **DISAGREES** bench10: rollbackTo 605 µs (p99 2742) vs rollback_k8 487 µs (24%)
- bench110: rollbackTo 7471 µs (p99 13250) vs rollback_k8 7909 µs (-6%)
- bench200: rollbackTo 14134 µs (p99 26370) vs rollback_k8 13414 µs (5%)
- bench50: rollbackTo 2340 µs (p99 5208) vs rollback_k8 2257 µs (4%)
- bench50_fire: rollbackTo 3720 µs (p99 7910) vs rollback_k8 3628 µs (3%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 764.9 KiB | 255.0 KiB | 200.4 KiB |
| wasm-simd | 905.9 KiB | 274.5 KiB | 214.1 KiB |
| wasm | 913.5 KiB | 275.5 KiB | 214.1 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 10.4 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 10.8 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 8.1 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 8.2 | true | 8 |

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
