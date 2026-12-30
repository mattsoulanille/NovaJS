# Quick native baselines

One `quick_native.sh` results file per merge into experiment/rust-core, named
`<merge sha>_<what>.tsv`. At the next merge run
`bench/quick_native.sh --compare bench/quick_baselines/<latest>.tsv` and check in
the new file. Note the load: a run made while agents work on the box (the spread
line in the log) is noisier; a lone 3–5% flag on snapshot or restore is noise.
- `466f47ed_wave3-end.tsv`: wave 3 end (A, B, C merged, oracle 6ea1ade8), union stage, 7 rounds; baseline for the dense performance pass.
- `1bdbf5de_dense-perf_ab-vs-ea78be1a.tsv`: the dense performance pass, union and ai stages, 5 interleaved rounds against its start (`base` ea78be1a, `tip` 1bdbf5de).
- `c8c4a3ce_real-fight_ab-vs-54568eb1.tsv`: wave 4 track R (the real fight's features), union and ai stages, 5 interleaved rounds against its start (`old` 54568eb1, `new` c8c4a3ce), load about 8.
- `e06ac294_fullperf_ab-vs-70a658bf.tsv`: the full-simulation pass, union, ai and (wings110) missions stages, 5 interleaved rounds against 70a658bf (`new` e06ac294), load 2 to 6.
- `99b6dffe_neon_ab-vs-bde654ee.tsv`: the Neon pass (Gemini 4 Neon), union, ai and (wings110) missions stages, 5 interleaved rounds against bde654ee (`neon` 99b6dffe), load 1.0 to 1.5.
