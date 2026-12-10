# Dungeon floor treatment verification

The Dungeon grid paints seeded patches in Simple and Legacy 8-bit art. A single amber lantern follows the party out to two cardinal steps. Beveled edges identify walls. Hatching identifies remembered terrain.

| Simple · discovered Forest | Legacy 8-bit · current sight |
| --- | --- |
| ![Forest patches, hatched memory and the lantern around the party](forest-simple.png) | ![Party and encounter glyphs over the lit legacy tiles](forest-legacy.png) |

## Conditions

The literal base was `75d10dd0dc7e08a4a276ca6a1b4073ee1e31b0df`. The initial Chromium route baseline used `032cd7bca4f6ae7c70ae3b7a879367a09120d447`, which added only the issue design. The final production build used clean `346f92e7826724423624f620a04846d0b5b1b5fd`. Its application-load manifest SHA-256 was `2a4279bf969f7374484d14bcfc44d007ff8933341bef8c6984d38af9425c2ad0`.

All builds used the same lockfile, Node 24.15.0 and Vite 8.3.5. Playwright 1.64.1 ran one worker with zero retries against local root previews on port 4262. The issue-local config inherited the projects and exclusions from the regression and exploration configs and changed the preview location and output directories. Chromium 156.0.8078.4 and WebKit 27.2 ran on shared WSL2 x86_64. Touch profiles used Pixel 7 and iPhone 13 emulation in both orientations.

## Performance

| Route measure | Baseline | Final |
| --- | ---: | ---: |
| Route JS/CSS gzip bytes | 165,244 | 165,758 |
| Observed route asset body bytes | 2,576 | 2,576 |
| All emitted JS/CSS gzip bytes | 465,578 | 466,113 |
| Cold menu → Dungeon → Legacy art, transferred HTML/JS/CSS bytes | 201,717 | 202,240 |
| Images on that cold journey, transferred bytes | 424,144 | 424,144 |

The cold transfer probe used Chromium's `Network.loadingFinished.encodedDataLength` in a fresh Pixel 7 context, pinning the entropy fixture to seed 13. It includes HTTP overhead and the menu images. The repository route test separately gzips the requested code and measures asset body bytes after resuming a structural seed-13 floor. Its limits are 400,000 and 1,500,000 bytes respectively.

| Final profile | Floor creation through visible map (ms) | Idle p50 / p95 (ms) | Accepted movement frame p95 (ms) | 36-column movement frame p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| desktop | 335 | 16.7 / 16.8 | 16.7 | 16.7 |
| mobile-portrait | 234 | 16.7 / 16.7 | 16.8 | 16.8 |
| mobile-landscape | 287 | 16.7 / 16.8 | 16.7 | 16.7 |
| desktop-webkit | 1416 | 16.1 / 17 | 18 | 20 |
| portrait-webkit | 1621 | 16.1 / 17 | 27 | 21 |
| landscape-webkit | 1785 | 16.1 / 17 | 27 | 27 |

The creation interval includes a real New Game click and visible-map readiness. A separate Node microbenchmark on the first implementation (the patch functions are byte-identical in the final build) seeded the Forest treatment and sampled every cell, even though the renderer samples only discovered cells. Over 100 runs after 10 warmups, p95 was 0.064 ms for 20 × 20 and 0.440 ms for 36 × 36. Both used seed 19.

The six profiles above passed the existing 16.7/20 ms idle and 33.4 ms movement limits. WebKit used a four-CPU allocation (`taskset -c 8-11`) and two Mesa software-rendering threads (`LP_NUM_THREADS=2`). In a separate run without CPU/thread limits, five of six final WebKit performance cases and four of six literal-base cases failed. On the initial implementation `0a58b18b275e0950b508c55e651add1086b351c9`, all six unrestricted WebKit performance cases failed and the 250-floor cold history took 2,716 ms against 2,500 ms. The bounded initial implementation passed five of six and the bounded base passed three of six. Host load varied between runs. These observations do not isolate a cause for the unrestricted misses.

[Raw measurements, fixture identities, assertions and earlier failures](samples.json.gz)

## Behavior exercised

The initial final-renderer Chromium selection passed 12 of 13 UI cases. One assertion sampled the grid before an asynchronous save published the move. Test commit `1515abb5b71f9faf0f05e6d0497625bf89573186` waits for the expected rendered position. The repaired Chromium case passed three consecutive runs against the same build. One WebKit UI command was interrupted before printing its summary. The complete replacement passed all 13 selected WebKit UI cases.

- A pinned patch grid and reverse-order sampling on all eleven biomes cover determinism and seed separation. Existing map, exploration and save tests cover layout identity, walls, closed corners, movement and legacy exploration data.
- The visibility witness moves live encounters into and out of sight, checks every lit band, preserves the saved bytes when switching art and restores the same treatment on reload. Stair traversal checks the arrival footprint, remembered patches and keyboard, compass and cell inputs after a return trip.
- Desktop and emulated touch cases cover marker glyphs, focus and pointer targets, narrow layouts, blocked tile downloads and Simple fallback. A deferred real image decode completes after the pagehide disposal handler, with the old grid unchanged.
- A legal battle victory precedes repeated moves on a structural five-floor history. A separate 250-floor structural save resumed on portrait WebKit in 1,285 ms against the 2,500 ms limit. These histories isolate deep-floor presentation.

To repeat the UI and timing selection against a production root build, use the following commands. Run the Chromium and WebKit invocations sequentially.

```sh
npm run build
ui='map markers respect stair|live markers follow current sight|stairs travel once|map-edge direction controls|map input stays inert|finishing a tile decode|exploration keeps the map first'
perf='records route transfer|maximum-size floor step responsiveness'
npm run test:unit -- --maxWorkers=2 tests/unit/dungeonFloorTreatment.test.ts tests/unit/exploration.test.ts tests/unit/overworldMap.test.ts
npm run test:regression -- tests/dungeon-exploration.spec.ts -g "$ui|$perf" --workers=1 --retries=0
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-exploration.spec.ts -g "$ui" --workers=1 --retries=0
LP_NUM_THREADS=2 taskset -c 8-11 npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-exploration.spec.ts -g 'records route transfer|^.* maximum-size floor step responsiveness meets the established budget$' --workers=1 --retries=0
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-exploration.spec.ts -g 'cold progression-format Continue' --project=portrait-webkit --workers=1 --retries=0
```
