# The Sky Below · Implementation handoff

[Tracking issue #1047](https://github.com/luminari-gurus/tactics-guru-v2/issues/1047) · [Plan](README.md) · [Offline comparison](plates.html)

## Current checkpoint

The design and three studies are ready for review. They use the real wordmark and portraits with illustrated terrain and example UI. No production changes in this increment.

- **Outcome** — prove depth, a quieter decision interface and responsive weather on playable Forest Ruins. Use Desert as a dry control.
- **Non-goals** — keep the existing isometric projection and authoritative preview, input, save, combat and replay paths. Avoid a renderer migration or a second combat HUD. Coordinate the left queue with [#1045](https://github.com/luminari-gurus/tactics-guru-v2/pull/1045).
- **Files** — keep the source studies here. Extend the existing Phaser board, UI theme and their tests under OpenSpec change `sky-below-battle-study`.
- **Proof** — compare matched game captures and real input at desktop and phone sizes. Check reduced motion, cancellation, missed assets and action pacing. Record each PR and remaining work here. Leave the wider rollout for the player comparison in the plan.

## Evidence

The offline sheet was exercised in Playwright Chromium and WebKit at 1440 × 1050, 1280 × 720, 390 × 844 and 844 × 390. Three views, grayscale, hidden UI, enlargement and grid toggling passed. Checked 87 local references, image hashes, six opaque contrast pairs and whitespace. The sheet is a desktop study at every width. These results do not certify gameplay.

Next, compare identical baseline encounters, build the static forest and check fit and selection before adding weather.
