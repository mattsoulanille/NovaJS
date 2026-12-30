# Rust-core benchmark (combat2 stage)

2026-12-23T19:33:00.138Z · AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 threads, governor performance) · load before 1.39 1.52 1.84 · after 1.28 1.41 1.46
Node v22.22.0 (V8 12.4.254.21-node.33) · HeadlessChrome/159.0.8154.112 (V8 15.9.128.73, worker cross-origin isolated: true, timer 5.0 µs) · rustc 1.100.1 (20ddd0171 2026-11-25) · git e1c0495692 (DIRTY: see dirty.diff)
Params: {} (defaults in bench/protocol.mjs). Times are MEANS in µs per rep (total timed time / reps, GC pauses included); p99 in parentheses (of single reps when a rep is ≥ 100 µs, else of batch means). Chrome passes over the headline pair: 3.

## Headline: wasm in Chrome's worker vs the reduced TS world in Chrome's worker

rollback = restore K ticks back on the same timeline, then K × (inputs + step + snapshot): what RollbackSimulation.rollbackTo does, so this is the figure for the decision rule. resim = the same without the per-tick snapshot (secondary). wasm includes the boundary: inputs written into wasm memory every tick and display_state() copied out once at the end; TS includes no display encode. Speedup = ratio of means; with several passes, the median ratio [min–max over passes]. Times are from pass 1.

| scene | K | TS rollback | wasm rollback | **speedup** | TS resim | wasm resim | speedup | wasm-simd rollback |
|---|---|---|---|---|---|---|---|---|
| bench10 | 1 | 117 (245) | 7.47 (11.6) | **15.7× [15.5–16.5]** | 96.1 (278) | 6.78 (12.1) | 14.2× [13.6–14.3] | 7.24 (16.2×) |
| bench10 | 8 | 373 (2500) | 46.3 (63.2) | **8.1× [6.9–8.2]** | 276 (835) | 40.9 (56.0) | 6.6× [5.8–6.7] | 46.3 (8.1×) |
| bench10 | 30 | 1153 (3080) | 170 (240) | **6.6× [6.6–6.8]** | 779 (2015) | 150 (215) | 5.1× [5.0–5.2] | 171 (6.7×) |
| bench10 | 60 | 2211 (4405) | 345 (470) | **6.4× [6.2–6.4]** | 1550 (3055) | 307 (425) | 5.0× [4.8–5.1] | 350 (6.3×) |
| bench50 | 1 | 493 (4135) | 30.2 (49.4) | **16.4× [16.3–17.1]** | 422 (3500) | 26.4 (44.7) | 16.0× [15.4–16.2] | 29.5 (16.7×) |
| bench50 | 8 | 1797 (4555) | 198 (280) | **9.3× [9.1–9.6]** | 1251 (3265) | 169 (240) | 7.7× [7.4–7.9] | 255 (7.0×) |
| bench50 | 30 | 5591 (8765) | 881 (1235) | **7.1× [6.3–7.5]** | 3674 (5750) | 783 (1470) | 5.5× [4.7–5.7] | 876 (6.4×) |
| bench50 | 60 | 10744 (14710) | 1845 (2445) | **6.8× [5.8–6.9]** | 7056 (9645) | 1429 (1780) | 5.0× [4.9–5.1] | 1808 (5.9×) |
| bench50_fire | 1 | 869 (4910) | 50.2 (78.7) | **16.7× [15.6–17.3]** | 700 (4365) | 43.1 (67.6) | 16.0× [15.3–16.2] | 49.3 (17.6×) |
| bench50_fire | 8 | 2935 (6690) | 352 (510) | **8.3× [8.3–8.3]** | 2099 (4810) | 294 (435) | 7.1× [7.1–7.2] | 337 (8.7×) |
| bench50_fire | 30 | 8603 (13165) | 1437 (1940) | **6.2× [6.0–6.2]** | 6307 (9380) | 1226 (1670) | 5.1× [5.1–5.2] | 1402 (6.1×) |
| bench50_fire | 60 | 17291 (21715) | 2864 (3665) | **6.0× [5.8–6.0]** | 12774 (17670) | 2459 (3150) | 4.9× [4.8–5.2] | 2810 (6.2×) |
| bench110 | 1 | 1720 (6560) | 107 (195) | **17.0× [16.1–17.1]** | 1432 (5505) | 91.5 (174) | 16.1× [15.7–17.1] | 105 (16.4×) |
| bench110 | 8 | 5672 (9145) | 699 (820) | **8.1× [8.1–8.2]** | 4040 (6370) | 574 (685) | 7.1× [7.0–7.2] | 701 (8.1×) |
| bench110 | 30 | 16499 (19230) | 2678 (3115) | **6.3× [6.2–6.5]** | 12048 (14565) | 2193 (2650) | 5.4× [5.4–5.5] | 2636 (6.3×) |
| bench110 | 60 | 31982 (42675) | 5330 (6645) | **6.1× [6.0–6.1]** | 22169 (26255) | 4300 (5040) | 5.2× [5.1–5.2] | 5189 (6.2×) |
| bench200 | 1 | 3624 (8530) | 200 (400) | **15.5× [15.2–18.1]** | 2476 (7450) | 176 (375) | 14.5× [14.1–15.8] | 200 (18.1×) |
| bench200 | 8 | 9929 (14775) | 1313 (1680) | **7.6× [7.4–7.6]** | 7181 (10950) | 1122 (1480) | 6.4× [6.4–6.4] | 1301 (7.6×) |
| bench200 | 30 | 29703 (67760) | 4685 (5680) | **5.9× [5.8–6.3]** | 21103 (28730) | 3992 (4825) | 5.1× [5.0–5.3] | 4624 (6.4×) |
| bench200 | 60 | 53988 (67210) | 9203 (11750) | **5.8× [5.8–5.9]** | 38042 (50235) | 7839 (10005) | 4.9× [4.8–4.9] | 9134 (5.9×) |

Against the rule (rollback, median ratio over passes; ≥5× = clears, 3–5× = in the band, <3× = below):
- bench10: K=1 15.7× clears · K=8 8.1× clears · K=30 6.6× clears · K=60 6.4× clears
- bench50: K=1 16.4× clears · K=8 9.3× clears · K=30 7.1× clears · K=60 6.8× clears
- bench50_fire: K=1 16.7× clears · K=8 8.3× clears · K=30 6.2× clears · K=60 6.0× clears
- bench110: K=1 17.0× clears · K=8 8.1× clears · K=30 6.3× clears · K=60 6.1× clears
- bench200: K=1 15.5× clears · K=8 7.6× clears · K=30 5.9× clears · K=60 5.8× clears

Memory with the 360-snapshot rollback ring full: wasm linear memory vs the TS heap after the run (Node, ts-reduced, after a forced GC if --expose-gc): bench10 wasm 13 MiB / TS 24 MiB · bench50 wasm 39 MiB / TS 56 MiB · bench50_fire wasm 51 MiB / TS 80 MiB · bench110 wasm 83 MiB / TS 138 MiB · bench200 wasm 134 MiB / TS 207 MiB

## Every engine (means, µs; pass 1)

Native pays no JS boundary (inputs from the parsed log, no display readout). ts-full = all systems, NOT comparable (the Rust slice does not have them).

| scene | host | engine | step | snapshot | restore_k8 | resim_k1 | resim_k8 | resim_k30 | resim_k60 | rollback_k1 | rollback_k8 | rollback_k30 | rollback_k60 | resim_k8 vs TS-reduced (same host) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench10 | native | native-cpu | 4.09 | 0.47 | 0.58 | 4.21 | 29.0 | 106 | 216 | 4.63 | 32.5 | 120 | 243 | 9.5× (vs Chrome TS) |
| bench10 | native | native-default | 4.37 | 0.54 | 0.62 | 4.48 | 30.7 | 114 | 229 | 4.93 | 34.5 | 127 | 258 | 9.0× (vs Chrome TS) |
| bench10 | node | ts-full | 34.3 | 18.4 | 53.3 | 165 | 440 | 1219 | 2348 | 203 | 654 | 1962 | 3664 | not comparable |
| bench10 | node | ts-reduced | 30.3 | 13.5 | 45.0 | 131 | 348 | 987 | 1941 | 160 | 546 | 1621 | 3120 | 1× |
| bench10 | node | wasm | 7.04 | 0.60 | 0.91 | 7.14 | 44.7 | 164 | 337 | 7.97 | 51.0 | 188 | 382 | 7.8× |
| bench10 | node | wasm-opt | 6.89 | 0.78 | 0.92 | 7.04 | 43.7 | 162 | 332 | 7.82 | 49.8 | 184 | 376 | 8.0× |
| bench10 | node | wasm-simd | 7.09 | 0.88 | 0.90 | 7.23 | 45.2 | 166 | 340 | 8.05 | 51.4 | 188 | 394 | 7.7× |
| bench10 | chrome-worker | ts-full | 26.8 | 9.68 | 39.5 | 118 | 325 | 938 | 1832 | 141 | 449 | 1369 | 2667 | not comparable |
| bench10 | chrome-worker | ts-reduced | 23.9 | 7.43 | 36.8 | 94.1 | 265 | 774 | 1605 | 120 | 377 | 1245 | 2302 | 1× |
| bench10 | chrome-worker | ts-reduced | 21.9 | 9.95 | 35.3 | 93.8 | 269 | 769 | 1477 | 119 | 377 | 1128 | 2226 | 1× |
| bench10 | chrome-worker | ts-reduced | 22.4 | 8.26 | 35.1 | 96.1 | 276 | 779 | 1550 | 117 | 373 | 1153 | 2211 | 1× |
| bench10 | chrome-worker | wasm | 6.53 | 0.49 | 0.80 | 6.93 | 46.1 | 155 | 314 | 7.71 | 54.4 | 188 | 372 | 6.0× |
| bench10 | chrome-worker | wasm | 6.49 | 0.66 | 0.79 | 6.57 | 41.0 | 152 | 309 | 7.22 | 46.2 | 171 | 350 | 6.7× |
| bench10 | chrome-worker | wasm | 6.45 | 0.49 | 0.78 | 6.78 | 40.9 | 150 | 307 | 7.47 | 46.3 | 170 | 345 | 6.7× |
| bench10 | chrome-worker | wasm-opt | 6.53 | 0.75 | 0.79 | 6.60 | 41.5 | 152 | 311 | 7.28 | 46.7 | 172 | 355 | 6.7× |
| bench10 | chrome-worker | wasm-simd | 6.46 | 0.63 | 0.74 | 6.56 | 41.1 | 151 | 308 | 7.24 | 46.3 | 171 | 350 | 6.7× |
| bench50 | native | native-cpu | 17.5 | 1.17 | 2.65 | 17.7 | 123 | 476 | 997 | 20.3 | 144 | 556 | 1162 | 10.2× (vs Chrome TS) |
| bench50 | native | native-default | 18.5 | 1.98 | 2.70 | 18.6 | 129 | 495 | 1047 | 21.3 | 154 | 576 | 1213 | 9.7× (vs Chrome TS) |
| bench50 | node | ts-full | 164 | 55.8 | 233 | 655 | 2136 | 5443 | 10179 | 874 | 2905 | 8321 | 15373 | not comparable |
| bench50 | node | ts-reduced | 138 | 46.3 | 197 | 585 | 1801 | 4879 | 9211 | 752 | 2576 | 7379 | 13951 | 1× |
| bench50 | node | wasm | 25.8 | 2.83 | 3.94 | 27.9 | 182 | 719 | 1497 | 32.2 | 211 | 832 | 1720 | 9.9× |
| bench50 | node | wasm-opt | 25.1 | 2.09 | 3.97 | 27.1 | 175 | 693 | 1455 | 32.4 | 207 | 809 | 1687 | 10.3× |
| bench50 | node | wasm-simd | 25.3 | 2.06 | 3.75 | 27.5 | 179 | 709 | 1479 | 31.9 | 212 | 819 | 1701 | 10.0× |
| bench50 | chrome-worker | ts-full | 122 | 43.8 | 172 | 501 | 1430 | 4749 | 8159 | 600 | 2072 | 6716 | 12549 | not comparable |
| bench50 | chrome-worker | ts-reduced | 110 | 35.3 | 162 | 403 | 1345 | 3724 | 7296 | 511 | 1874 | 5793 | 10884 | 1× |
| bench50 | chrome-worker | ts-reduced | 111 | 34.2 | 154 | 424 | 1299 | 3786 | 7042 | 492 | 1827 | 5469 | 11045 | 1× |
| bench50 | chrome-worker | ts-reduced | 109 | 34.1 | 158 | 422 | 1251 | 3674 | 7056 | 493 | 1797 | 5591 | 10744 | 1× |
| bench50 | chrome-worker | wasm | 24.1 | 2.81 | 3.50 | 26.2 | 170 | 675 | 1418 | 29.9 | 196 | 774 | 1611 | 7.4× |
| bench50 | chrome-worker | wasm | 23.9 | 2.81 | 3.56 | 26.1 | 169 | 666 | 1404 | 30.1 | 196 | 768 | 1602 | 7.4× |
| bench50 | chrome-worker | wasm | 23.9 | 2.10 | 3.49 | 26.4 | 169 | 783 | 1429 | 30.2 | 198 | 881 | 1845 | 7.4× |
| bench50 | chrome-worker | wasm-opt | 24.2 | 2.12 | 3.48 | 25.8 | 169 | 668 | 1400 | 30.6 | 214 | 773 | 1724 | 7.4× |
| bench50 | chrome-worker | wasm-simd | 24.6 | 1.99 | 3.28 | 25.9 | 194 | 674 | 1439 | 29.5 | 255 | 876 | 1808 | 6.5× |
| bench50_fire | native | native-cpu | 28.9 | 2.00 | 3.15 | 29.1 | 205 | 830 | 1683 | 34.7 | 249 | 992 | 2009 | 10.2× (vs Chrome TS) |
| bench50_fire | native | native-default | 30.7 | 2.64 | 3.41 | 30.6 | 214 | 866 | 1759 | 36.3 | 261 | 1037 | 2098 | 9.8× (vs Chrome TS) |
| bench50_fire | node | ts-full | 252 | 61.2 | 318 | 1040 | 3388 | 9170 | 16940 | 1493 | 4593 | 13160 | 25008 | not comparable |
| bench50_fire | node | ts-reduced | 235 | 56.7 | 298 | 899 | 2971 | 8237 | 15259 | 1178 | 3904 | 11604 | 22280 | 1× |
| bench50_fire | node | wasm | 44.0 | 3.07 | 4.89 | 44.7 | 310 | 1289 | 2585 | 53.3 | 371 | 1516 | 3021 | 9.6× |
| bench50_fire | node | wasm-opt | 43.5 | 3.00 | 4.96 | 44.0 | 300 | 1271 | 2559 | 51.8 | 361 | 1490 | 3000 | 9.9× |
| bench50_fire | node | wasm-simd | 43.5 | 2.94 | 4.69 | 44.2 | 304 | 1273 | 2556 | 52.3 | 363 | 1489 | 3003 | 9.8× |
| bench50_fire | chrome-worker | ts-full | 217 | 40.3 | 268 | 834 | 2469 | 7024 | 15893 | 971 | 3352 | 10479 | 23740 | not comparable |
| bench50_fire | chrome-worker | ts-reduced | 186 | 32.5 | 232 | 694 | 2127 | 6274 | 11981 | 798 | 2879 | 8808 | 16482 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 194 | 33.6 | 230 | 652 | 2096 | 6389 | 11996 | 839 | 2884 | 8846 | 17184 | 1× |
| bench50_fire | chrome-worker | ts-reduced | 190 | 33.4 | 227 | 700 | 2099 | 6307 | 12774 | 869 | 2935 | 8603 | 17291 | 1× |
| bench50_fire | chrome-worker | wasm | 41.4 | 2.72 | 4.24 | 43.3 | 295 | 1224 | 2472 | 51.2 | 349 | 1423 | 2837 | 7.1× |
| bench50_fire | chrome-worker | wasm | 41.6 | 2.73 | 4.20 | 42.7 | 295 | 1231 | 2470 | 50.2 | 346 | 1424 | 2860 | 7.1× |
| bench50_fire | chrome-worker | wasm | 46.7 | 2.60 | 4.25 | 43.1 | 294 | 1226 | 2459 | 50.2 | 352 | 1437 | 2864 | 7.1× |
| bench50_fire | chrome-worker | wasm-opt | 41.6 | 2.69 | 4.24 | 42.8 | 292 | 1239 | 2466 | 49.4 | 342 | 1429 | 2876 | 7.2× |
| bench50_fire | chrome-worker | wasm-simd | 41.2 | 2.55 | 3.99 | 42.4 | 289 | 1215 | 2451 | 49.3 | 337 | 1402 | 2810 | 7.3× |
| bench110 | native | native-cpu | 51.4 | 4.20 | 7.53 | 63.3 | 403 | 1539 | 3066 | 75.3 | 516 | 1948 | 3874 | 10.0× (vs Chrome TS) |
| bench110 | native | native-default | 53.6 | 4.80 | 7.29 | 64.7 | 427 | 1620 | 3220 | 78.9 | 542 | 2050 | 4074 | 9.5× (vs Chrome TS) |
| bench110 | node | ts-full | 502 | 160 | 655 | 3020 | 7971 | 17686 | 34237 | 5102 | 11668 | 26795 | 50895 | not comparable |
| bench110 | node | ts-reduced | 432 | 145 | 581 | 2133 | 6636 | 16226 | 30080 | 2920 | 8641 | 26192 | 46318 | 1× |
| bench110 | node | wasm | 74.8 | 7.45 | 11.6 | 93.3 | 599 | 2273 | 4520 | 109 | 743 | 2817 | 5619 | 11.1× |
| bench110 | node | wasm-opt | 73.3 | 7.70 | 10.7 | 90.8 | 593 | 2228 | 4410 | 107 | 731 | 2730 | 5399 | 11.2× |
| bench110 | node | wasm-simd | 73.7 | 7.56 | 10.2 | 92.2 | 593 | 2253 | 4417 | 108 | 743 | 2768 | 5444 | 11.2× |
| bench110 | chrome-worker | ts-full | 368 | 100 | 468 | 1653 | 4856 | 13383 | 24792 | 2198 | 6614 | 19051 | 36273 | not comparable |
| bench110 | chrome-worker | ts-reduced | 414 | 98.4 | 467 | 1562 | 4162 | 11729 | 22214 | 1825 | 5752 | 16798 | 32256 | 1× |
| bench110 | chrome-worker | ts-reduced | 340 | 87.0 | 431 | 1438 | 4129 | 11725 | 22285 | 1801 | 5781 | 17253 | 31763 | 1× |
| bench110 | chrome-worker | ts-reduced | 359 | 90.4 | 467 | 1432 | 4040 | 12048 | 22169 | 1720 | 5672 | 16499 | 31982 | 1× |
| bench110 | chrome-worker | wasm | 71.6 | 6.75 | 9.73 | 91.4 | 574 | 2180 | 4315 | 106 | 709 | 2655 | 5292 | 7.0× |
| bench110 | chrome-worker | wasm | 71.4 | 6.69 | 9.83 | 89.6 | 579 | 2173 | 4299 | 106 | 702 | 2646 | 5224 | 7.0× |
| bench110 | chrome-worker | wasm | 71.5 | 6.62 | 9.84 | 91.5 | 574 | 2193 | 4300 | 107 | 699 | 2678 | 5330 | 7.0× |
| bench110 | chrome-worker | wasm-opt | 70.7 | 6.50 | 9.74 | 89.7 | 567 | 2144 | 4222 | 107 | 704 | 2616 | 5168 | 7.1× |
| bench110 | chrome-worker | wasm-simd | 72.9 | 6.44 | 9.53 | 93.6 | 583 | 2202 | 4332 | 105 | 701 | 2636 | 5189 | 6.9× |
| bench200 | native | native-cpu | 93.7 | 6.78 | 12.3 | 122 | 780 | 2835 | 5599 | 143 | 945 | 3462 | 6832 | 9.2× (vs Chrome TS) |
| bench200 | native | native-default | 96.8 | 5.39 | 11.7 | 128 | 810 | 2941 | 5752 | 148 | 986 | 3587 | 7000 | 8.9× (vs Chrome TS) |
| bench200 | node | ts-full | 907 | 268 | 1129 | 4878 | 13032 | 34221 | 59532 | 6031 | 18501 | 47573 | 92021 | not comparable |
| bench200 | node | ts-reduced | 818 | 230 | 1007 | 4241 | 10841 | 28718 | 52972 | 5080 | 16013 | 42500 | 79952 | 1× |
| bench200 | node | wasm | 137 | 10.4 | 17.8 | 179 | 1155 | 4130 | 8132 | 207 | 1364 | 4879 | 9656 | 9.4× |
| bench200 | node | wasm-opt | 133 | 9.91 | 17.3 | 180 | 1143 | 4069 | 7957 | 207 | 1355 | 4824 | 9451 | 9.5× |
| bench200 | node | wasm-simd | 134 | 9.98 | 16.5 | 178 | 1143 | 4075 | 7976 | 206 | 1357 | 4816 | 9455 | 9.5× |
| bench200 | chrome-worker | ts-full | 658 | 195 | 796 | 2978 | 8146 | 23328 | 42574 | 3512 | 10855 | 31742 | 59487 | not comparable |
| bench200 | chrome-worker | ts-reduced | 607 | 166 | 708 | 2816 | 7143 | 20248 | 38533 | 3155 | 9994 | 27782 | 53470 | 1× |
| bench200 | chrome-worker | ts-reduced | 605 | 171 | 713 | 2548 | 7045 | 19994 | 37675 | 3066 | 9693 | 27239 | 53321 | 1× |
| bench200 | chrome-worker | ts-reduced | 587 | 166 | 737 | 2476 | 7181 | 21103 | 38042 | 3624 | 9929 | 29703 | 53988 | 1× |
| bench200 | chrome-worker | wasm | 130 | 8.63 | 15.6 | 178 | 1116 | 3990 | 7999 | 203 | 1322 | 4698 | 9219 | 6.4× |
| bench200 | chrome-worker | wasm | 130 | 9.36 | 15.7 | 175 | 1104 | 3975 | 7743 | 201 | 1306 | 4702 | 9227 | 6.5× |
| bench200 | chrome-worker | wasm | 131 | 8.72 | 15.3 | 176 | 1122 | 3992 | 7839 | 200 | 1313 | 4685 | 9203 | 6.4× |
| bench200 | chrome-worker | wasm-opt | 131 | 8.51 | 15.3 | 171 | 1107 | 3988 | 7860 | 197 | 1286 | 4666 | 9199 | 6.5× |
| bench200 | chrome-worker | wasm-simd | 129 | 10.8 | 14.0 | 173 | 1109 | 3938 | 7726 | 200 | 1301 | 4624 | 9134 | 6.5× |

## wasm boundary cost (Chrome worker)

| scene | variant | inputs in (µs/tick) | display_state out (µs) | resim K=30, display every tick − display at end (µs/tick) |
|---|---|---|---|---|
| bench10 | wasm | 0.03 | 0.38 | 1.03 |
| bench10 | wasm | 0.03 | 0.37 | 0.70 |
| bench10 | wasm | 0.04 | 0.44 | 0.74 |
| bench10 | wasm-opt | 0.03 | 0.42 | 0.70 |
| bench10 | wasm-simd | 0.04 | 0.38 | 0.70 |
| bench50 | wasm | 0.04 | 1.53 | 1.54 |
| bench50 | wasm | 0.04 | 1.50 | 1.78 |
| bench50 | wasm | 0.04 | 1.56 | -1.22 |
| bench50 | wasm-opt | 0.04 | 1.52 | 1.65 |
| bench50 | wasm-simd | 0.04 | 1.56 | 2.14 |
| bench50_fire | wasm | 0.04 | 2.23 | 2.42 |
| bench50_fire | wasm | 0.04 | 2.20 | 2.97 |
| bench50_fire | wasm | 0.04 | 2.86 | 2.95 |
| bench50_fire | wasm-opt | 0.04 | 2.25 | 2.22 |
| bench50_fire | wasm-simd | 0.04 | 2.51 | 2.53 |
| bench110 | wasm | 0.53 | 4.15 | 5.76 |
| bench110 | wasm | 0.53 | 4.12 | 4.43 |
| bench110 | wasm | 0.55 | 3.84 | 4.79 |
| bench110 | wasm-opt | 0.53 | 3.88 | 5.10 |
| bench110 | wasm-simd | 0.53 | 3.68 | 5.64 |
| bench200 | wasm | 0.04 | 6.54 | 9.45 |
| bench200 | wasm | 0.03 | 6.84 | 6.41 |
| bench200 | wasm | 0.03 | 5.90 | 7.43 |
| bench200 | wasm-opt | 0.03 | 5.86 | 7.01 |
| bench200 | wasm-simd | 0.03 | 5.78 | 6.42 |

## TS garbage collection during the timed regions

| scene | host | engine | measurement | GCs | total ms | max ms | share of timed time |
|---|---|---|---|---|---|---|---|
| bench10 | chrome-worker | ts-full | step | 47 | 38.7 | 1.22 | 2.6% |
| bench10 | chrome-worker | ts-full | resim_k8 | 23 | 38.4 | 1.89 | 5.0% |
| bench10 | chrome-worker | ts-full | rollback_k8 | 41 | 86.1 | 2.54 | 7.9% |
| bench10 | chrome-worker | ts-full | rollback_k30 | 55 | 98.1 | 2.47 | 6.5% |
| bench10 | chrome-worker | ts-reduced | step | 49 | 49.8 | 1.46 | 3.3% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 21 | 32.8 | 1.81 | 5.1% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 36 | 72.5 | 2.35 | 7.9% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 54 | 116.5 | 3.51 | 7.8% |
| bench10 | chrome-worker | ts-reduced | step | 54 | 43.6 | 1.40 | 2.9% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 20 | 32.5 | 1.93 | 5.2% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 35 | 77.0 | 2.60 | 8.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 60 | 103.0 | 2.08 | 6.9% |
| bench10 | chrome-worker | ts-reduced | step | 54 | 43.2 | 1.16 | 2.9% |
| bench10 | chrome-worker | ts-reduced | resim_k8 | 22 | 38.2 | 3.24 | 5.8% |
| bench10 | chrome-worker | ts-reduced | rollback_k8 | 36 | 74.2 | 2.49 | 8.4% |
| bench10 | chrome-worker | ts-reduced | rollback_k30 | 60 | 98.8 | 1.81 | 6.6% |
| bench10 | node | ts-full | step | 139 | 77.9 | 2.05 | 5.2% |
| bench10 | node | ts-full | resim_k8 | 102 | 96.6 | 1.67 | 8.4% |
| bench10 | node | ts-full | rollback_k8 | 144 | 202.0 | 1.96 | 13.4% |
| bench10 | node | ts-full | rollback_k30 | 140 | 166.0 | 2.04 | 11.1% |
| bench10 | node | ts-reduced | step | 143 | 84.7 | 1.77 | 5.6% |
| bench10 | node | ts-reduced | resim_k8 | 85 | 73.7 | 1.83 | 8.3% |
| bench10 | node | ts-reduced | rollback_k8 | 137 | 192.8 | 2.16 | 14.4% |
| bench10 | node | ts-reduced | rollback_k30 | 150 | 175.6 | 1.77 | 11.7% |
| bench50 | chrome-worker | ts-full | step | 8 | 6.2 | 0.86 | 2.5% |
| bench50 | chrome-worker | ts-full | resim_k8 | 43 | 78.1 | 2.25 | 5.2% |
| bench50 | chrome-worker | ts-full | rollback_k8 | 52 | 128.3 | 2.99 | 8.5% |
| bench50 | chrome-worker | ts-full | rollback_k30 | 49 | 111.0 | 2.98 | 7.4% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 6.0 | 0.79 | 2.6% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 44 | 87.5 | 5.77 | 5.8% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 53 | 142.5 | 3.29 | 9.5% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 53 | 133.3 | 5.49 | 8.8% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 6.3 | 0.89 | 2.7% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 46 | 75.4 | 2.12 | 5.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 54 | 136.7 | 2.90 | 9.1% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 55 | 117.4 | 2.51 | 7.8% |
| bench50 | chrome-worker | ts-reduced | step | 8 | 6.2 | 0.90 | 2.8% |
| bench50 | chrome-worker | ts-reduced | resim_k8 | 46 | 100.0 | 18.53 | 6.6% |
| bench50 | chrome-worker | ts-reduced | rollback_k8 | 50 | 150.7 | 24.68 | 10.0% |
| bench50 | chrome-worker | ts-reduced | rollback_k30 | 55 | 127.4 | 4.16 | 8.5% |
| bench50 | node | ts-full | step | 29 | 24.2 | 4.21 | 7.2% |
| bench50 | node | ts-full | resim_k8 | 117 | 168.3 | 2.92 | 11.2% |
| bench50 | node | ts-full | rollback_k8 | 132 | 195.7 | 3.97 | 13.0% |
| bench50 | node | ts-full | rollback_k30 | 140 | 176.9 | 3.74 | 11.7% |
| bench50 | node | ts-reduced | step | 27 | 13.5 | 0.75 | 4.8% |
| bench50 | node | ts-reduced | resim_k8 | 129 | 155.3 | 3.09 | 10.3% |
| bench50 | node | ts-reduced | rollback_k8 | 138 | 189.5 | 2.58 | 12.6% |
| bench50 | node | ts-reduced | rollback_k30 | 148 | 179.5 | 3.06 | 11.9% |
| bench50_fire | chrome-worker | ts-full | step | 14 | 15.9 | 2.42 | 3.6% |
| bench50_fire | chrome-worker | ts-full | resim_k8 | 39 | 74.4 | 3.22 | 5.0% |
| bench50_fire | chrome-worker | ts-full | rollback_k8 | 47 | 113.8 | 2.96 | 7.6% |
| bench50_fire | chrome-worker | ts-full | rollback_k30 | 49 | 121.2 | 3.02 | 8.0% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 10.5 | 0.99 | 2.8% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 77.3 | 3.14 | 5.1% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 112.0 | 2.80 | 7.4% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 54 | 110.3 | 2.38 | 7.3% |
| bench50_fire | chrome-worker | ts-reduced | step | 14 | 16.1 | 2.63 | 4.1% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 74.1 | 2.82 | 4.9% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 50 | 113.4 | 2.94 | 7.6% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 52 | 108.0 | 2.77 | 7.2% |
| bench50_fire | chrome-worker | ts-reduced | step | 12 | 13.8 | 1.39 | 3.6% |
| bench50_fire | chrome-worker | ts-reduced | resim_k8 | 43 | 90.3 | 2.26 | 6.0% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k8 | 49 | 153.1 | 7.66 | 10.2% |
| bench50_fire | chrome-worker | ts-reduced | rollback_k30 | 52 | 135.0 | 2.92 | 9.0% |
| bench50_fire | node | ts-full | step | 48 | 25.8 | 0.72 | 5.1% |
| bench50_fire | node | ts-full | resim_k8 | 116 | 207.3 | 2.38 | 13.8% |
| bench50_fire | node | ts-full | rollback_k8 | 128 | 240.4 | 4.24 | 16.0% |
| bench50_fire | node | ts-full | rollback_k30 | 143 | 194.8 | 2.94 | 12.9% |
| bench50_fire | node | ts-reduced | step | 47 | 35.1 | 3.37 | 7.4% |
| bench50_fire | node | ts-reduced | resim_k8 | 121 | 184.1 | 4.21 | 12.2% |
| bench50_fire | node | ts-reduced | rollback_k8 | 137 | 195.7 | 5.15 | 13.0% |
| bench50_fire | node | ts-reduced | rollback_k30 | 148 | 183.7 | 3.04 | 12.2% |
| bench110 | chrome-worker | ts-full | step | 23 | 22.2 | 1.47 | 3.0% |
| bench110 | chrome-worker | ts-full | resim_k8 | 40 | 95.0 | 2.55 | 6.3% |
| bench110 | chrome-worker | ts-full | rollback_k8 | 46 | 136.5 | 5.17 | 9.1% |
| bench110 | chrome-worker | ts-full | rollback_k30 | 49 | 116.3 | 3.41 | 7.7% |
| bench110 | chrome-worker | ts-reduced | step | 22 | 29.3 | 2.00 | 3.5% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 42 | 77.8 | 3.44 | 5.2% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 128.5 | 3.90 | 8.5% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 53 | 112.8 | 2.79 | 7.5% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 22.7 | 1.29 | 3.3% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 43 | 80.6 | 2.45 | 5.3% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 135.3 | 4.91 | 9.0% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 52 | 117.9 | 4.18 | 7.8% |
| bench110 | chrome-worker | ts-reduced | step | 23 | 29.2 | 1.72 | 4.0% |
| bench110 | chrome-worker | ts-reduced | resim_k8 | 44 | 84.8 | 2.22 | 5.6% |
| bench110 | chrome-worker | ts-reduced | rollback_k8 | 49 | 151.1 | 3.44 | 10.1% |
| bench110 | chrome-worker | ts-reduced | rollback_k30 | 52 | 117.0 | 2.60 | 7.8% |
| bench110 | node | ts-full | step | 88 | 67.3 | 2.60 | 6.6% |
| bench110 | node | ts-full | resim_k8 | 99 | 238.2 | 2.68 | 15.8% |
| bench110 | node | ts-full | rollback_k8 | 105 | 303.8 | 6.78 | 20.2% |
| bench110 | node | ts-full | rollback_k30 | 166 | 283.2 | 4.90 | 14.9% |
| bench110 | node | ts-reduced | step | 82 | 60.2 | 1.05 | 6.9% |
| bench110 | node | ts-reduced | resim_k8 | 113 | 250.9 | 3.31 | 16.7% |
| bench110 | node | ts-reduced | rollback_k8 | 128 | 274.2 | 5.40 | 18.2% |
| bench110 | node | ts-reduced | rollback_k30 | 155 | 340.2 | 4.00 | 18.3% |
| bench200 | chrome-worker | ts-full | step | 42 | 38.2 | 3.35 | 2.9% |
| bench200 | chrome-worker | ts-full | resim_k8 | 42 | 86.7 | 2.38 | 5.7% |
| bench200 | chrome-worker | ts-full | rollback_k8 | 48 | 132.7 | 3.63 | 8.7% |
| bench200 | chrome-worker | ts-full | rollback_k30 | 77 | 171.1 | 4.15 | 7.5% |
| bench200 | chrome-worker | ts-reduced | step | 41 | 37.9 | 3.03 | 3.1% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 44 | 74.5 | 2.01 | 5.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 134.3 | 5.09 | 8.9% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 72 | 159.4 | 4.07 | 7.8% |
| bench200 | chrome-worker | ts-reduced | step | 41 | 43.2 | 3.63 | 3.5% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 46 | 78.5 | 2.13 | 5.2% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 160.8 | 24.11 | 10.7% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 71 | 150.2 | 4.14 | 7.4% |
| bench200 | chrome-worker | ts-reduced | step | 40 | 37.0 | 1.47 | 3.1% |
| bench200 | chrome-worker | ts-reduced | resim_k8 | 44 | 90.1 | 2.37 | 6.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k8 | 49 | 151.9 | 4.30 | 10.0% |
| bench200 | chrome-worker | ts-reduced | rollback_k30 | 71 | 197.8 | 12.11 | 9.3% |
| bench200 | node | ts-full | step | 132 | 95.4 | 2.98 | 6.4% |
| bench200 | node | ts-full | resim_k8 | 119 | 245.6 | 3.06 | 16.0% |
| bench200 | node | ts-full | rollback_k8 | 113 | 353.1 | 3.93 | 23.1% |
| bench200 | node | ts-full | rollback_k30 | 290 | 565.2 | 7.18 | 16.8% |
| bench200 | node | ts-reduced | step | 139 | 133.7 | 3.41 | 8.9% |
| bench200 | node | ts-reduced | resim_k8 | 132 | 228.4 | 2.34 | 15.1% |
| bench200 | node | ts-reduced | rollback_k8 | 123 | 334.8 | 3.36 | 22.2% |
| bench200 | node | ts-reduced | rollback_k30 | 274 | 503.1 | 6.87 | 16.8% |

Cross-check with the real driver (Node): RollbackSimulation.rollbackTo at the protocol's 8 points, K=8, 50 single reps each, vs the protocol's Node rollback_k8 (both means; flagged if they differ by more than 20%):
- bench10: rollbackTo 613 µs (p99 2176) vs rollback_k8 546 µs (12%)
- bench110: rollbackTo 8403 µs (p99 14336) vs rollback_k8 8641 µs (-3%)
- bench200: rollbackTo 15598 µs (p99 28185) vs rollback_k8 16013 µs (-3%)
- bench50: rollbackTo 2641 µs (p99 5432) vs rollback_k8 2576 µs (3%)
- bench50_fire: rollbackTo 3723 µs (p99 6890) vs rollback_k8 3904 µs (-5%)

## wasm size and build time

| variant | raw | gzip -9 | brotli 11 |
|---|---|---|---|
| wasm-opt | 712.0 KiB | 241.4 KiB | 190.0 KiB |
| wasm-simd | 844.2 KiB | 259.2 KiB | 203.2 KiB |
| wasm | 851.7 KiB | 260.3 KiB | 203.4 KiB |

| build | RUSTFLAGS | seconds | clean | -j |
|---|---|---|---|---|
| native-default (-p bench_native) | `(none)` | 9.9 | true | 8 |
| native-cpu (-p bench_native) | `-C target-cpu=native` | 10.3 | true | 8 |
| wasm (-p sim_wasm --target wasm32-unknown-unknown) | `(none)` | 7.8 | true | 8 |
| wasm-simd (-p sim_wasm --target wasm32-unknown-unknown) | `-C target-feature=+simd128` | 7.7 | true | 8 |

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
