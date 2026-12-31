# Ordinary battle frame measurements

Compare the visible menu destination `/?game=battle&entry=new` on [production](https://tactics-guru-v2.pages.dev/) at `c2157f43` and [the battle preview](https://ecd1ed81.tactics-guru-v2.pages.dev/) at `82a52a2f`. Both served clean builds, measured 31 December 2026. The public hostname can move. Verify the measured commit before reusing evidence.

## Full captures before the fix

Each row has three cold and warm pairs per profile across desktop, emulated Pixel 7 portrait and landscape. Values are maxima across the run, in milliseconds or bytes. Pass counts use the individual samples. Frame summaries do not replace movement, zoom, pan and first-response thresholds. The evaluations list every violation.

| Revision and browser | Pass | Worst usable | Cold code | Assets | Idle p50 / p95 | Raw | Evaluation |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Production full Chromium | 9/18 | 995.9 | 403574 | 925620 | 8.4 / 10.7 | [raw](base-gpu.json.gz) | [gates](base-gpu-gates.json) |
| Battle full Chromium | 18/18 | 1104.9 | 392080 | 1138176 | 8.4 / 11.1 | [raw](board-gpu.json.gz) | [gates](board-gpu-gates.json) |
| Production shell, invalid | — | 3843.3 | 403626 | 925620 | 17.2 / 21.4 | [raw](base-soft.json.gz) | [errors](base-soft-gates.json) |
| Production shell retry | 5/18 | 1168.1 | 403565 | 925620 | 17.2 / 21.7 | [raw](base2-soft.json.gz) | [gates](base2-soft-gates.json) |
| Battle shell | 6/18 | 1051.0 | 392028 | 1138176 | 24.4 / 27.7 | [raw](board-soft.json.gz) | [gates](board-soft-gates.json) |

Production missed the code budget on every cold load. The first software capture also logged HTTP 500 for `audio/battle/unit-defeat.mp3`. Its errors remain recorded. The complete retry had no request errors. The new board regressed desktop software rendering and some move intervals despite improving total pass counts. The two desktop cold load warnings on the shell warrant attention. Retain the original [budgets](../../../../../openspec/specs/battle-frame-performance/spec.md).

## Isolated experiments

For these diagnostics only, rebuild `82a52a2f` with Vite for each variant on loopback, launch Windows Playwright's default Chromium shell (ANGLE SwiftShader) at 1280 × 720, enter the same standalone battle and collect the game’s post-render idle timings. Run each sequence forwards and backwards. The scratch builds include experimental edits and local build outputs. Their recorded dirty flags are intentional. The extra animation-frame intervals measure browser cadence, which can mask slow rendering. Compare the game’s own median in `idle`.

| Experiment | Forward / reverse median, ms |
| --- | --- |
| Unchanged board | 23.6 / 23.9 |
| Keep base, hide distant painting | 19.8 / 19.7 |
| Skip moving surface tint updates | 23.8 / 23.5 |
| Crop camera to drawable rectangle | 22.3 / 21.5 |
| Camera clear instead of the base quad | 23.8 / 24.0 |
| Crop plus clear | 21.4 / 21.8 |
| Second control | 22.7 / 24.5 |
| Disable WebGL multisampling only | **16.7 / 16.6** |
| Disable multisampling and crop | 16.8 / 16.6 |
| Disable multisampling, crop and clear | 16.7 / 16.6 |

[Layers](ablation.json) and [multisampling](samples-aa.json). Keep only the last independent improvement. Phaser retains normal texture filtering. Thin geometry such as rain may have harder edges. Camera coordinates, native resolution and the scene clock stay unchanged.

## Reproduction

Use a temporary copy of the five `scripts/measure-fit*.ts` files. In that copy of `measure-fit-options.ts`, guard the call setting the scene query with `if (url.searchParams.get('game') !== 'battle')`. This gives the exact ordinary battle destination while preserving the collector's battle workload. The embedded collector hashes reflect that single difference. Use the repository evaluator unchanged. No special parameter or override ships to players.

```sh
node --experimental-strip-types tmp/sky/measure/measure-fit.ts capture.json --scene battle --url 'https://ecd1ed81.tactics-guru-v2.pages.dev/?game=battle&entry=new'
node --experimental-strip-types scripts/evaluate-fit.ts capture.json evaluation.json
```

For the full Chromium run set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to Playwright's `chromium.executablePath()`. Unset it for the shell. Rerun on the reviewed preview, then on the actual deployed build. Leave simulated devices labelled as emulation.
