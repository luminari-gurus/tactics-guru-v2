# Private feat journeys

Part of [#726](https://github.com/luminari-gurus/tactics-guru-v2/issues/726) and [#736](https://github.com/luminari-gurus/tactics-guru-v2/issues/736). Public enrollment and ranked play remain outside this test. See the [release gates](issue-721-class-feats-plan.md).

## Rehearse on a disposable local origin

Use one dedicated origin without a configured leaderboard API. Leave the regular deployment configuration alone. The switch is a Vite build input. A URL alone cannot activate it.

```sh
npm ci
npm run typecheck
VITE_LOCAL_FEAT_PLAYTEST=start npm run build:bundle -- --outDir tmp/feat-start
VITE_LOCAL_FEAT_PLAYTEST=resume npm run build:bundle -- --outDir tmp/feat-resume
npm run preview -- --port 4287 --strictPort --outDir tmp/feat-start
```

- [Local Dungeon](http://127.0.0.1:4287/?game=dungeon&feats=local) starts the versioned optional-vault rules. Each hero earns a pick at every even level through 10. Earlier unchosen options carry forward. XP continues to the level-20 cap without exposing unfinished choices.
- [Short run](http://127.0.0.1:4287/?game=run&entry=new&feats=local) offers the first tier after two survived victories. Defer or confirm from the second reward or the next preparation. The normal reward is still available.
- Start requires explicit consent and an empty pair of slots for that mode. Both modes reuse their existing keys. A current or ended primary, backup-only state, mixed records or unfamiliar bytes never start a replacement. Review shows export controls. Only a validated, unfinished backup with no primary can be restored after confirmation. An occupied primary is never promoted over.
- Continue checks the same reviewed pair again. In combat wait for the saved status before leaving. Active saves bind the exact resting origin, contact, initial battle identity and bounded accepted commands. Rehydration reconstructs the encounter and validates the replay. Rejected or ambiguous writes require another review. Only a confirmed choice gets a learned message.
- For rollback, stop the preview and serve `tmp/feat-resume` on the **same origin**. Reopen the same links. New starts are paused. Existing games can finish and backups remain reviewable. Keep the compatible reader available while these saves exist. Removing the build flag entirely restores ordinary startup, which cannot continue playtest saves.

## Automated checks

Stop the interactive preview before running these commands. Playwright owns port 4287 and isolated browser contexts. The special config keeps the long journeys out of regular PR discovery.

```sh
npm run test:unit -- --config vitest.pr-unit.config.ts tests/unit/featPlaytestStore.test.ts tests/unit/featPlaytestPicker.test.ts tests/unit/dungeonFeatJourney.test.ts tests/unit/shortFeatJourney.test.ts
npm run test:browser -- -c playwright.feat-playtest.config.ts --diagnostics
FEAT_RESUME_ONLY=1 npm run test:browser -- -c playwright.feat-playtest.config.ts --project=desktop --project=portrait-webkit --project=landscape-webkit --diagnostics
npm run verify:pr
```

The [browser journeys](../../tests/feat-playtest.probe.ts) use the rail controls, reduced motion, Chromium and WebKit on desktop and emulated portrait and landscape touch profiles. The [cached-history case](../../tests/feat-history.probe.ts) uses actual desktop Chromium back/forward cache restoration. No live account or score is needed.

## Review notes

The ordinary build has no playtest startup chunk. The two opt-in builds use the same selected catalogs and save reader. Versioned short-run and Dungeon records reject each other. The short-run codec uses its seeded item and reward validation view only for inventory and boundary checks. Battle grants and displayed skills come from the chosen roster. The short-run ending remains a read-only terminal replay.

The browser checks found a race when reviewing the short-run lock immediately after its callback. The store now waits for release before rechecking. An initial 24-case matrix had three failures because the two-tab fixture requested a second review before both documents had reached Continue. It now waits for both independent reviews before trying two different picks. A separate regression reproduced a stale Party handler after a walk and verifies a lost acknowledgement without a second spend.

This is private engineering evidence. The release owner still decides when to offer a player cohort. Do not switch an issued run to a later set of choices. New ranked admission, real scores, account entitlements and changes to ordinary saves require their own review.

## Evidence from this stack

WSL Linux x64, Node 24.22.3, Playwright 1.64.1 (Chromium 1248 and WebKit 2370), one browser worker and zero retries. The lockfile SHA-256 is `3dcf2ce0318b9718b0d538a37035fd70d0f05dda2a405231ed2e67b3daae002b`. Other local work and cache warmth were not controlled. Timings describe these runs only.

- e143b779 passed the corrected 25-case private run and seven resume-only cases. On e00565d0 the deferred-pick and lost-acknowledgement probes brought these to 31 and ten, all passing. The history check observed a real Chromium page restoration. The short-run reward survived a Mage choice, a Fighter choice in preparation and continuation during the boss. A second browser tab could not spend the same pick or promote a backup over a changed primary.
- The subsequent statistics change in #1176 required another run. On c4304c86, the default build passed `npm run verify:pr` in 260.7 seconds including 3,084 unit cases, leaderboard integration, both TypeScript scopes, both builds and all five core journeys. The affected ordinary journeys passed 14 Chromium, six WebKit exploration and seven WebKit menu cases. Later test additions verified an early defeat, a boss victory at 24/17/7 HP with two unused draughts and a second Dungeon combat counter. The final sheet change separates long passives and keeps modal actions reachable. It does not change the validated inputs to combat, persistence or replay.
- An extended local check on 2a1427c7 used the repository's Fighter seed 110 and Mage/Ranger seed 73 decisions, the real AI and the paired store with in-memory slots and simulated locks. It started at XP zero, reloaded after every accepted action, compared active states with uninterrupted play, earned 1,820 XP on floor eight, spent the tenth-level choice and resolved a floor-nine encounter at 1,875 XP. The three runs ended at revisions 2,123 (Improved Critical), 1,681 (Far Shot) and 1,673 (Cone of Cold). The largest reviewed primary in these samples was 73,960 characters. These are natural journeys, not a worst-case bound. Combat rules and Dungeon locking for this route match c4304c86. The integrated store adds a publication receipt and changes short-run lock release ordering.
- A separate desktop Chromium check used that earned Fighter checkpoint, selected Improved Critical on the character sheet, confirmed the learned passives after reload, played the floor-nine battle through the rail controls and reopened the result with 75 accumulated kills. The checkpoint was earned outside the browser. The six-profile browser matrix starts the shorter vault journey through the actual private entry.

The short-run test initially assumed that every hero in seed 13 would survive both opening battles. Only the Fighter did. Seed 90 supplies a legal three-survivor route. It exposed a real issue with the short-run Shield grant. A copied catalog still fails admission after the fix. Tests also caught incorrect automatic-unlock hints, missing statistics and a discrepancy in the synthetic DOM's text-node ordering. The last sheet adjustment at 34404196 passed 92 targeted cases and both type scopes, followed by another successful floor-nine browser journey. The later unit assertions and sheet markup leave battle physics, save handling, stage inputs and test selection for the ordinary five journeys unchanged.

The final review also checked a delayed Dungeon writer. On the first application revision the browser observed Saved after command one although command two had already been accepted. With the fix, three controlled Chromium trials observed only the two-command acknowledgement. Each immediately reloaded and recovered the accepted position, HP and turn. The committed history probe adds this case to the desktop project. Review save now waits for the entire queue and ignores a superseded battle.

Combat enables Review save when the scene is ready. A player can request review while a write is pending. The button stays disabled during the flush and Continue rechecks the pair before restoring the turn. Both modes failed the initial disabled-button check. One WebKit run then missed the test delay, so the test now explicitly observes the delayed lock request before activating review. Both modes passed on all six profiles with the controlled delay, including keyboard and touch. These two cases run in the dedicated config only.

A winning animation has a separate owner. The final-turn regression holds its write, requests review at lock acquisition and checks the returned Party. Before the fix, review stopped the scene and suppressed the notice. The outcome now owns that return, including when the command becomes terminal during a flush. A later Continue retains the pending pick without repeating the announcement.

The verified encounter now passes its resolved battlefield descriptor to the scene on entry and resume. Both generated desert encounters and the authored third map are covered by unit checks. Twelve pending-write cases across six browser profiles compare the opening and restored descriptors in Dungeon and the short run. Two additional desktop checks cover the delayed queue and victory return. An extra local probe on 4cccd416 also held the winning write at the second short-run reward and in Dungeon on all six profiles. All 12 retained the notice on first return and the pick after Continue.
