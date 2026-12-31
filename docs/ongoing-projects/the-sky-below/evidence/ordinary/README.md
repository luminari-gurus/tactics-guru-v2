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

## First renderer fix

[Preview aa3e702a](https://25dda02d.tactics-guru-v2.pages.dev/) on the same Windows host.
Full Chromium [raw](fix-gpu.json.gz) and [evaluation](fix-gpu-gates.json) passed
18/18. Max cold code was 390,426 bytes. Highest idle median was 8.4 ms, highest p95
9.3 ms. One cold load took 1,868.8 ms. The shell [raw](fix-soft.json.gz) and
[evaluation](fix-soft-gates.json) passed 6/18. Desktop idle medians recovered to
16.6–16.8 ms. Two desktop samples still missed idle p95. All twelve failed rows
included movement, primarily during enemy startup. One load took 4,320 ms with
the first document byte at 2,808 ms. This exceeded the entire load budget before
the game script could run.

## Isolate the first move

Each local iteration used a fresh shell Pixel 7 context and the same first enemy move
with identical request interception on all variants. These are diagnostics from
the working tree, separate from the full gate. The raw objects record the base
revision, dirty state, omitted file and every move interval.

- [Original projection](startup.json). Unmodified picture p95 91 and 82 ms.
  Excluding only the arch gave 40 and 43 ms. Skipping just ground gave 54 and
  70 ms. Skipping the valley gave 49 and 50 ms.
- [Baked faces and asynchronous decode](projected.json). Both sides of the arch
  now share one texture. Complete picture trials reached 35 and 29 ms.
- [One new texture per frame](paced.json). Six complete trials reached 21, 21,
  38, 23, 25 and 25 ms. One still missed 33.4 ms. No input waits for an upload.
  Only the pending board owns these callbacks. A destroyed board cannot install
  them on another map.

## Complete review build

The [cumulative preview](https://6cf785c7.tactics-guru-v2.pages.dev/) reported clean
commit `ee48a5d6`. The same script, route, workload, thresholds, profiles and
Windows host were used. The tool observes real post-render intervals. Earlier
isolated experiments are diagnostics only. Each link below retains the entire
run, including slow loads. The code and asset columns report the maximum cold
transfer in bytes. Idle columns report the highest p50 and p95 in milliseconds.

| Browser | Pass | Worst usable | Cold code | Assets | Idle p50 / p95 | Raw | Evaluation |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Full Chromium | 18/18 | 1032.5 | 392185 | 1104972 | 8.4 / 12.0 | [raw](release-gpu.json.gz) | [gates](release-gpu-gates.json) |
| Chromium shell | 1/18 | 3915.5 | 392209 | 1104972 | 23.7 / 33.3 | [raw](release-soft.json.gz) | [gates](release-soft-gates.json) |

Full Chromium recorded one load warning. Its worst opening movement p95 was
27.4 ms. The worst p95 after selecting and confirming a move was 17.5 ms. Both
are below 33.4 ms. Shell recorded five warnings and missed loading, idle,
movement, pan and zoom limits. Other work on the host included concurrent browser
jobs. Repeated desktop cold warnings remain visible in the data.

### Back-to-back software comparison

The [title-only preview](https://00ed9d20.tactics-guru-v2.pages.dev/) at
`39c1bfbb` has an identical Git tree to the original production control
`c2157f43`. Compare it with the full preview on the same host. The control
and candidate are both Cloudflare previews here. The network and deployment
configuration can differ from the production hostname.

| Browser | Pass | Worst usable | Cold code | Assets | Idle p50 / p95 | Raw | Evaluation |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Original shell | 0/18 | 1904.5 | 395568 | 925620 | 26.0 / 40.9 | [raw](matched-base-soft.json.gz) | [gates](matched-base-soft-gates.json) |
| Candidate shell | 0/18 | 1264.9 | 392209 | 1104972 | 23.0 / 35.2 | [raw](matched-review-soft.json.gz) | [gates](matched-review-soft-gates.json) |

These two runs used the same Windows device, default Playwright shell,
ordinary destination, cache protocol and browser settings. Both reported zero
capture errors. Both missed frame limits in every sample, including some
movement, zoom and pan windows. There were eight original load warnings and
nine candidate warnings. The candidate stayed within both transfer budgets.

This was a shared host. The one-minute Linux-subsystem load average went
from 29.46 to 32.49 during the control, then 32.49 to 37.41 during the
candidate, with 16 logical processors visible to that subsystem. This records
other activity, not the percentage of CPU used by either game. Do not infer
a relative speedup or certify software performance from those timings.
Both the multisample and opening-upload costs have measured remedies.
The remaining software qualification needs an idle host. Preserve every
run here and repeat the two URLs using the same collector on that host.
Check all 18 individual evaluations before clearing this risk.

### Reverse-order repeat with less competing work

On the next quieter window, run the same two deployments in reverse order.
No other Chromium jobs were visible in the Linux subsystem at the checks
on either side of this pair. The one-minute load was 4.93 at the beginning,
4.36 at the changeover and 4.02 at the end. Other work was still running.

| Shell | Pass | Worst usable | Cold code | Assets | Idle p50 / p95 | Raw | Evaluation |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Candidate first | 8/18 | 3796.9 | 392209 | 1104972 | 19.3 / 27.8 | [raw](lighter-review-soft.json.gz) | [gates](lighter-review-soft-gates.json) |
| Original second | 7/18 | 1348.6 | 395537 | 925620 | 27.1 / 39.8 | [raw](lighter-base-soft.json.gz) | [gates](lighter-base-soft-gates.json) |

The earlier desktop slowdown did not recur in this pair. All six desktop
samples on both builds still missed idle and initial movement limits. The
highest desktop idle median moved from 27.1 ms on the original to 19.3 ms
on the candidate. The highest desktop opening movement p95 was 195.3 ms
on the original and 105.2 ms on the candidate. The candidate had no pan
or zoom violations. One selected desktop move reached 34.5 ms p95 against
the 33.4 ms budget. Emulated mobile passed eight of twelve candidate samples.

The candidate had four load warnings. First document response on the slow
cold load was 2813.1 ms after navigation, already beyond the 2500 ms budget.
The application cannot render before that response. The original had three
warnings. All 36 samples had valid captures. Keep the earlier trials intact.
This comparison does not qualify software WebGL for release.

### Idle-host recheck

The Linux subsystem's one-minute load fell to 0.21 before the original,
0.30 at the changeover and 0.59 after the candidate. Both runs recorded
all 18 samples with zero capture errors. Neither qualified.

| Shell | Pass | Worst usable | Cold code | Assets | Idle p50 / p95 | Raw | Evaluation |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Original | 11/18 | 3902.0 | 395533 | 925620 | 18.3 / 25.2 | [raw](idle-base-soft.json.gz) | [gates](idle-base-soft-gates.json) |
| Candidate | 8/18 | 1007.3 | 392179 | 1104972 | 16.7 / 20.0 | [raw](idle-review-soft.json.gz) | [gates](idle-review-soft-gates.json) |

The candidate passed transfer, loading and pan limits. The highest p95 for
the player-confirmed move fell from 31.9 to 21.7 ms. The remaining
regression is in the complete sample count. Both builds missed the opening
enemy move on all six desktop samples. Three cold mobile openings on the
candidate also missed movement. Two candidate zoom windows missed p95
(desktop 85 ms and portrait 61.3 ms). One initial mobile idle median
exceeded the budget at 16.8 ms. The table uses the later idle window.
Keep 4.1 open. Review the initial enemy movement and zoom traces separately
from the confirmed move.

Two local experiments used the same production sources at `ee48a5d6`
on loopback with temporary variants in forward and reverse order.
[Holding uploads until motion settled](settled.json) increased opening desktop
p95 from about 51 to 63 ms and mobile from about 22 to 36 ms. Camera clipping
did not recover the loss. [Reusing a contact texture and preparing the move
mark early](contact-check.json) still missed every desktop opening, with no
consistent mobile gain. Neither experiment ships. Keep the clock, geometry
and measurements unchanged.
