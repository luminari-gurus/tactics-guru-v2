# The Sky Below · First playable review

**Build** `00bb9b3deff019f1161c2f2614d98ce63724a02c` · [PR #1056](https://github.com/luminari-gurus/tactics-guru-v2/pull/1056) · [Implementation handoff](progress.md)

[Play the shower](https://9119454e.tactics-guru-v2.pages.dev/?scene=battle&sky=1) · [Still](https://9119454e.tactics-guru-v2.pages.dev/?scene=battle&sky=still) · [Original](https://9119454e.tactics-guru-v2.pages.dev/?scene=battle)

These links use one Cloudflare branch preview. Each starts a standalone Forest Ruins battle. The opening unit depends on initiative. The repeatable Dungeon tests start with the Ranger. The desktop left-hand queue remains a separate [layout PR](https://github.com/luminari-gurus/tactics-guru-v2/pull/1045).

## Five-player comparison

Player responses have **not been collected**. Keep the treatment opt-in. Use the same device, browser and controls for each player's two runs. Include critics of the last design. Alternate the starting version, using fresh pages. Avoid introducing the metaphor or highlighting a particular improvement first.

1. Give each frame five seconds. Ask who acts, who goes next, which approach is higher and what the selected order does. Note wrong answers before giving hints.
2. Ask for a reachable move, an unavailable target, a legal attack preview and a cancellation. Record seconds and incorrect inputs from the first actionable frame. Use the same fixture for both. Observe whether art suggests a false path.
3. Let the player watch the weather break and try the still switch. Ask when the action felt finished and whether any motion distracted from a decision. Then ask which version feels deeper, which fits the portraits, and which they would play for an hour. Keep the actual reasons for dissent.
4. Only after playing, mix the [title](doorway.png), [map](silverpoint.png) and [battle](aqueduct.png) with alternatives. Ask what belongs together and why. Keep conclusions about those drawings separate from feedback on live play.

Record one anonymous row per player with device and order, task times/errors for both, depth choice, cohesion choice, preference over an hour and a short observation. Leave undecided votes undecided. The [proposed threshold](README.md#decide-whether-it-is-better) is four of five preferring the study for depth and cohesion, without higher median task time or more errors. Review the results and unresolved performance limits on #1047 before expansion.

## Live checks

- Opened the immutable preview in Playwright Chromium and WebKit. Confirmed the served commit, six actors, all five study images, an accepted move, restart and a single weather control on the fresh board. No page errors or failed image requests. The test route restarts directly. An earlier probe waited for a dialog belonging to a different route.
- On a local production build of that commit, delayed all five optional responses across restart and released them during a real move. [The resulting picture](evidence/late.jpg) showed six units, six arch spans and one weather control, with every unit anchor error below 0.001 px. No stale callback error.
- The small-height fix in #1051 preserves the original responsive rule below 280 px. A 640 × 240 check put Attack at y 6–50 and Plan at 194–238, with all five controls inside the viewport.
- Clean Linux checkout of the commit, Node 24.22.3, locked dependencies. `npm run verify:pr` passed in 235.9 seconds including tooling, root and prefix builds, 2,929 unit tests, leaderboard, both TypeScript scopes and five core browser journeys. All 24 focused cases passed again on the clean commit using the two step 1 commands in [the handoff](progress.md).

## Measured cost

**The GPU comparison passed. Software rendering remains a limitation.** These are automated browser measurements on one Windows host, including phone emulation. They do not certify physical devices. The [original collector attempt](evidence/fit/existing.json.gz) stopped on an obsolete confirmation selector. [PR #1059](https://github.com/luminari-gurus/tactics-guru-v2/pull/1059) fixes that control path and selects Rail consistently, including on touch.

Each row below covers 18 samples using three cold and warm pairs on desktop, Pixel 7 portrait and 915 × 412 landscape. Both versions use the same clean production build, differing only in the URL option. Each sample measures the opening, idle windows and actual zoom, pan, selection and movement. Times in milliseconds. Each p95 column shows the **worst per-sample** p95 for that measure, using the final idle snapshot and the interactive windows after startup. The gate also checks initial idle and startup movement.

| Browser and view | Passing | Slowest usable | Idle p95 | Pan p95 | Zoom p95 | Move p95 | Raw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [GPU · original](evidence/fit/control-hardware-gates.json) | 18/18 | 874.1 | 11.7 | 11.2 | 15.5 | 12.6 | [Capture](evidence/fit/control-hardware.json.gz) |
| [GPU · shower](evidence/fit/motion-hardware-gates.json) | 18/18 | 849.6 | 10.2 | 13.4 | 12.0 | 9.5 | [Capture](evidence/fit/motion-hardware.json.gz) |
| [SwiftShader · original](evidence/fit/control-v1-gates.json) | 9/18 | 951.4 | 35.8 | 38.2 | 39.0 | 40.6 | [Capture](evidence/fit/control-v1.json.gz) |
| [SwiftShader · shower](evidence/fit/motion-v1-gates.json) | 1/18 | 968.4 | 41.9 | 45.0 | 45.5 | 52.2 | [Capture](evidence/fit/motion-v1.json.gz) |
| [Canvas · shower experiment](evidence/fit/motion-canvas-gates.json) | 2/18 | 848.2 | 29.0 | 34.2 | 31.0 | 33.1 | [Capture](evidence/fit/motion-canvas.json.gz) |

The study required 1,149,928 cold asset bytes versus 925,620 for the control, an increase of 224,308 bytes. Both used 391,000 transferred code bytes. That leaves only 9,000 bytes under the current code limit. The control includes the study's code. It does **not** measure a bundle from before the series.

The full Chromium executable used Intel Arc Direct3D 11. Playwright's default shell used ANGLE SwiftShader. Separate renderer probes with the same launch settings identified those backends. In a short shell comparison under load, the original, still and moving study had idle medians of 28.7, 33.8 and 34.1 ms. Disabling just the weather did little to recover the difference. Forcing Canvas reduced desktop cost but missed budgets in 16 samples and lost WebGL tint. Keep Phaser's existing selection. Do not choose a renderer from the browser name, weaken the gate or claim equivalent headroom on low-end devices. Profile the full-screen layers under constrained rendering before any default rollout.

### Reproduction

Use a clean checkout of the build above to run `npm ci`, `npm run build:bundle` and `npm run preview -- --host 127.0.0.1 --port 4219 --strictPort`. In the collector checkout at `ffdd325d`, use the matching lockfile and installed Playwright Chromium. Run separately with unique output files. Example in PowerShell for the GPU study and control

```powershell
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE = node -p "require('playwright').chromium.executablePath()"
node --experimental-strip-types scripts/measure-fit.ts tmp/shower.json --scene battle --url 'http://127.0.0.1:4219/?sky=1'
node --experimental-strip-types scripts/measure-fit.ts tmp/control.json --scene battle --url 'http://127.0.0.1:4219/'
node --experimental-strip-types scripts/evaluate-fit.ts tmp/shower.json tmp/shower-gates.json
node --experimental-strip-types scripts/evaluate-fit.ts tmp/control.json tmp/control-gates.json
```

For the shell, omit the executable override in a fresh terminal. Its two captures precede the collector commit and record a dirty collector base `14bf3025` with the same five collector hashes as the GPU runs. The separate Canvas experiment used a scratch copy of the repaired collector with `args: ['--disable-webgl']` in the Chromium launch options. Each raw file is the original JSON compressed with gzip. Keep the gate output and any failed samples with future comparisons.
