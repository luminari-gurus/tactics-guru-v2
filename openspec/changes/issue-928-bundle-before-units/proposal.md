# Proposal

## Why

The browser journeys in `npm run verify:pr` time out intermittently on the CI runner (#928). Host samples from [run 51460249422](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51460249422) show why. The `bundle` stage copies `public/` into `dist/`, about 460 MB, in roughly a second. The runner's disk then takes about 16s to finish that write. The journeys start inside that window, so the first Chromium WebGL context waits on the disk and can exceed its 15s limit. No data was read, memory was free, and the graphics process was idle.

## What Changes

- `verify:pr` runs `bundle` directly after `tooling`, so the write drains during the units stage, which takes minutes and does not depend on it.

## Capabilities

No product behavior changes, so `skip_specs: true` applies.

## Impact

`scripts/verify-pr.mjs`, its tooling test and `docs/verification-policy.md`. Every stage, assertion, time limit, budget and retry setting stays the same. No later stage writes to `dist/`, so the journeys test the same bundle. A change that fails units or typechecking now also spends about 1.5s bundling first.

The leaderboard tests run alongside the units but already keep their files in memory on CI, so the write does not reach them.
