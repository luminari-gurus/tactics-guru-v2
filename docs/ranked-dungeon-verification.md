# Ranked dungeon replay verification

[The headless verifier](../src/domain/rankedDungeonReplay.ts) takes replay JSON, an issued attempt and the authenticated player ID. Format 1 carries the ruleset, rules version, RNG version, content fingerprint, encounter policy, run ID and seed. The verifier checks this identity against the supported build and the issued attempt before generating the initial dungeon.

The initial dungeon comes from the ruleset (`freshRankedDungeon`): `ranked-dungeon-v3` adds seeded crafting material drops and gathering nodes, which never change legal inputs or the score. The ruleset's crafting pins must match the dungeon's flags for scoring and capture.

Each accepted spatial step, item choice and player battle command is replayed through the dungeon and battle domain. Enemy commands come from the shared planner. This includes the actual step for automatic or manual ground-loot collection. Combat reload markers encode and decode the verifier's own state at a player decision boundary and reset transient undo history. Defeat must be the last boundary. The verifier derives the score from completed encounter slots and cleared floors and rejects envelopes containing supplied totals or snapshots.

A missing input fails when it leaves an encounter or run unfinished or makes a later action illegal. If a shortened transcript is itself a complete legal run, its independently derived outcome is valid for that transcript. Proving fidelity to the original capture over an otherwise legal alternative requires a server-acknowledged input history. Attempt issuance and capture bind a browser journal to the save boundary. The API queues a frozen terminal transcript for bounded verification.

## Reproduction

```sh
npm run test:unit -- tests/unit/rankedDungeon.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonVerifier.test.ts tests/unit/rankedDungeonCheckpoints.test.ts
node --test tests/tooling/ranked-dungeon-browser.test.mjs
node scripts/measure-ranked-dungeon-replay.mjs fixture
node scripts/measure-ranked-dungeon-replay.mjs long
node scripts/measure-ranked-dungeon-replay.mjs walk-limit
node scripts/measure-ranked-dungeon-replay.mjs fixture incremental
node scripts/measure-ranked-dungeon-replay.mjs long incremental
node scripts/measure-ranked-dungeon-replay.mjs walk-limit incremental
```

The browser test uses Playwright Chromium by default. Set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` for an installed Chromium executable or select
`RANKED_REPLAY_BROWSER=webkit` on a host with Playwright WebKit dependencies.
The test serves only a fixture page and exercises the production battle and
dungeon owners without rendering the UI. It compares the Node result, the
browser result, the saved combat boundary, the persisted state after a real
page reload and uninterrupted browser play. In Chromium 158.0.8127.0 and Node
24.22.3, all five terminal battle hashes and the terminal dungeon hash matched.
Seed 64 reached defeat on floor 2 with 1 floor cleared and 4 battles won.

## Runtime and checkpoint budgets

The benchmark bundles the verifier for Node, generates inputs in a separate
process and measures each replay in a fresh process with cold dungeon caches.
CPU time is user plus system time. Peak RSS includes Node, the bundled content
and the replay, with a 57–60 MiB baseline. The
measurements are single runs from a Linux x64 AMD EPYC 9V74 workspace with Node
24.22.3. Startup, fixture generation and bundling are outside the CPU and wall
timer. The four-floor trace uses the existing Fighter acceptance policy and
reaches defeat after 10 legal battles. The movement stress case adds 7,600 legal
steps to this same run and keeps the combat mix fixed.

| Trace | Accepted inputs | Payload bytes | CPU | Wall time | Peak RSS | Largest reload save |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Seed 64 fixture, five battles | 208 | 8,882 | 9.67 s | 8.40 s | 162 MiB | 11,723 B |
| Four-floor run, ten battles | 426 | 17,111 | 14.51 s | 13.35 s | 161 MiB | 23,300 B |
| Four-floor run near movement limit | 8,026 | 47,537 | 15.98 s | 14.62 s | 229 MiB | 23,302 B |

The current verifier rejects inputs above 256 KiB of UTF-8 JSON, 8,192
primitive player inputs, 12,288 resolved battle commands, 32 generated floors
or 64 reloads. These bounds limit the proof and apply regardless of client
claims. The four-floor trace does not qualify the maximum floor depth,
combat count, reload frequency, concurrency or deployment host.

## Incremental Node verification

[The Node worker](../src/server/rankedDungeonVerification.ts) performs up to 24
actions per job. Exploration steps, item choices, player commands, derived
enemy commands and explicit reloads each consume one work unit. Every job
revalidates the issued attempt and replay bounds. An unfinished job returns
only an authenticated continuation and the work count. A successful terminal
job returns the same defeat proof as the one-pass verifier.

The continuation binds the checkpoint format, exact replay text, account,
run, seed and ruleset. It preserves the verified input position and state,
the undo move boundary, the enemy command queue and the accumulated verification
receipts. A browser reload clears undo history as part of the game rules. A
worker restart restores it so changing job boundaries cannot change action
legality. The checkpoint format is independent of the player replay format.
Incompatible verifier state changes require a checkpoint format bump.

Persist only the latest continuation for an attempt in server storage. A
worker replica uses the same dedicated signing secret and the same immutable
replay text. Retry a job from its original checkpoint if its result is lost.
Use a conditional update against the original checkpoint when publishing its
replacement, so a late retry cannot overwrite a newer job. Publish terminal
results once per issued attempt. Checkpoints are HMAC-authenticated and should
remain private to the worker and its store. Production job scheduling,
conditional persistence and result publication live in the leaderboard API.

### Comparative benchmark

Each strategy ran in a fresh Linux x64 Node 24.22.3 process on the same
AMD EPYC 9V74 workspace. The incremental process exercised encoding,
authentication and restoration on every job. The timing excludes process and
bundle startup, fixture generation and external storage or queue latency.
Each pair produced the same terminal state hash, battle score and browser
reload checkpoint sizes.

| Trace | Strategy | Jobs | Total CPU | Total wall | Peak RSS | Slowest job CPU | Largest signed checkpoint |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Seed 64 | Full | 1 | 8.68 s | 7.57 s | 167 MiB | 8.68 s | — |
| Seed 64 | Incremental | 14 | 8.16 s | 7.26 s | 158 MiB | 0.98 s | 17,919 B |
| Four floors | Full | 1 | 13.76 s | 12.68 s | 163 MiB | 13.76 s | — |
| Four floors | Incremental | 27 | 13.45 s | 12.37 s | 163 MiB | 1.02 s | 33,838 B |
| Near movement limit | Full | 1 | 14.49 s | 13.26 s | 233 MiB | 14.49 s | — |
| Near movement limit | Incremental | 344 | 15.47 s | 14.19 s | 237 MiB | 1.02 s | 33,882 B |

The work count is a deterministic cap on accepted actions, with one atomic
action potentially doing more work than another. Use a dedicated Node worker
for production submissions and qualify a 2 CPU-second job target, a 384 MiB
RSS budget per worker and the implemented 256 KiB signed-checkpoint ceiling
on the deployment host. These measurements cover serial execution in one
process. They leave upper-depth workloads, concurrent attempts and storage
round trips for deployment qualification.

## Private L2–10 journey from New Game

**Blocked before the first save** on main at `2092528a54bbcad51ea42da54218c2291515d73d`.
The two [browser witnesses](../tests/ranked-finish-witness.spec.ts) establish separate facts.

- #990 starts an ordinary v2 attempt and wins through the controls. The first victory earns 70 XP per hero. The test computes Tier 2 offers in a separate read-only replay. The browser journal and verified result remain v2 throughout.
- #989 uses the real Party picker in the [issued fixture](../tests/fixtures/issued-feat/main.ts). Its helper creates the initial journal, plays the opening replay and resumes with Continue. Fixture controls drive subsequent combat. This cannot demonstrate ordinary New Game or ordinary action selection.

### Why changing the fictional response cannot join them

1. [New Game](../src/app/startDungeonApp.ts) calls [PlayerAccount.startRankedDungeon](../src/accounts/playerAccount.ts) for both start and recovery. An open attempt with the correct owner and exact private pins still fails [isRankedDungeonAdmission](../src/domain/rankedDungeonAdmission.ts). The [ordinary resolver](../src/domain/rankedDungeonVersions.ts) deliberately leaves `ranked-dungeon-feats-l10-v1` unresolved. The account throws `rankedAdmissionUnavailable` before returning an admission.
2. [DungeonSession.replaceNow](../src/app/DungeonSession.ts) and [RankedDungeonCapture.begin](../src/persistence/rankedDungeonCapture.ts) independently require ordinary admission. The fixture's `admitIssuedFeatsTestOnly` hook cannot authorize a fresh start. Relabeling a v2 journal would also change replay format from 1 to 2 and lose the original issuance guarantee.
3. Ordinary startup passes no feat entry to `renderDungeon`. Only the fixture wires the picker, issued combat and private finish transport. A successful start alone would still leave those integrations unproved.

Reproduce the admission boundary and the separate party replay with
`npm run test:unit -- tests/unit/rankedDungeonFeatPolicy.test.ts tests/unit/issuedParty.test.ts`.
The isolation case checks ordinary v1/v2 acceptance and private rejection, including replay preparation.

### Next checkpoint requiring design approval

First agree on an isolated test entry that mounts the shared New Game, Party and battle controls. Keep the production entry and its validators unchanged. The test entry would own the fictional issuer and use [issuedRankedDungeonFeats](../src/domain/rankedDungeonFeatPolicy.ts) consistently for private issuance and resume. Share save installation and journal creation after validation. Keep this entry out of the production bundle and unreachable by URL flags, storage settings or account responses in the shipped app.

Prove one click creates one attempt and a matching empty journal through the app. Check owner, run ID, seed, pins and deadlines against the issuer. Reject a wrong owner, altered pins and new starts at enrollment close without replacing an active save. Preserve ordinary v1/v2 resume. Stop there if the app needs a prewritten save or a substituted validator.

Then extend that same attempt through the following checkpoints.

- Use ordinary movement and combat to earn Tier 2. Confirm Second Wind in Party and assert one Fighter choice in the journal. Reload, close enrollment, Continue before the finish deadline and check the retained choice and outstanding party picks.
- Use Second Wind from the battle controls while injured. Verify healing, victory and reward collection. Finish through ordinary play and check one on-time submission, a verified receipt and one matching result after retry using the [private queue](../tests/helpers/issuedQueue.ts).
- Repeat for Ranger and Mage and cover the other choices and tiers 4, 6, 8 and 10. Prove a complete run with retained choices and settlement. The [issued encounter guard](../src/domain/issuedDungeonEncounter.ts) currently bounds entry to ten battles and hero levels up to four with specific choice requirements. Later progression needs separate design and validation. Keep existing limits and the #992 timing investigation separate.

## Dormant L2–10 decision replay

[The separate domain reducer](../src/domain/rankedProductionFeatReplay.ts) reads format 3 under the frozen production feat descriptor. Only unit fixtures call it. It accepts an independently supplied run ID, seed, enrollment window and observation time. Enrollment must precede close and replay may continue until the exclusive finish deadline. This clock comparison confers no admission or ownership.

The decoder checks pins, byte size and group framing. Each choice costs one input alongside individual cells, decisions, reloads and items. Replay starts from fresh v2 geometry and uses the ordinary combat stepper and its command and reload limits. After a win, surviving heroes earn the encounter award on a separate 4,200 XP ledger. A later revival cannot recover missed XP. A choice during the ready phase spends the oldest remaining tier for that hero, including an earlier unchosen option. Deferral survives movement, items and battles. Picks stop at five even when XP continues.

### Dormant encounter continuation

The unregistered `ranked-dungeon-production-feats-l10-v3` descriptor identifies settlement through 4,200 XP. The previous dormant v2 stopped at 600 XP. The replay layout remains format 3. Replay and checkpoint readers reject the previous ID and require the running rules, RNG, content, mechanics and progression to match the pinned versions. [Encounter projection](../src/domain/rankedProductionEncounter.ts) builds every combat catalog from starter actions, earned choices and equipment. Second Wind, Taunt, Mark Target, Pinning Shot, Frost Snare and Point Blank Shot are available. The replay rejects the other 24 recipes at selection. The pure ledger can still model all five tiers.

[Projected world format 1](../src/domain/rankedProductionSave.ts) uses the separate `tactics-guru:ranked-feat-world` envelope. It pins the descriptor and encounter projection, stores hero HP and XP alongside the ordered ledgers, and reconstructs the roster and equipment effects. It shares Dungeon movement, stairs, item changes, floor and ownership validation, contact settlement and battle checks. Only this projection uses survivor progression through level 20 at 4,200 XP. Published v1/v2 saves retain their formats, automatic abilities and 600 XP cap.

Ready and defeat have no battle. Contact requires the exact seeded opening. Active saves carry the ongoing fight and its matching command boundary. Each accepted command advances the world revision once, so subtracting the command count recovers the contact revision for the catalog. Replay reconstructs from canonical bytes on entering combat, at reload markers and after settlement. The standalone world does not establish replay provenance or include the command cursor, prior receipts or replay budget.

[Unit coverage](../tests/unit/rankedDungeonProductionFeats.test.ts) uses fictional v2 routes and recorded player commands with added feat decisions. The engine resolves enemy turns, wins the vault, equips its charm, uses Second Wind in both the elite and normal fights and settles the results. With an additional reload immediately after healing, the same battle receipts, party and world result through the third fight. A longer history includes revivals and defeat. Higher XP and Point Blank Shot checks use synthetic setup.

The synthetic cases start the fighter at 785, 4,145 or 4,200 XP. Recorded combat awards 55 XP subject to the cap, reloads after Second Wind, settles ground loot and reaches the next normal contact. These cases demonstrate level transitions and saturation. They do not establish an earned journey to level 20.

A local Playwright Chromium smoke check used a disposable origin and fictional recording. After the vault win and charm equip, it saved the elite fight immediately after Second Wind to local storage. A page reload restored the active fight, and the remaining decisions produced a ready save. A second reload and the recorded walk reached the normal encounter with two clears, the charm, Second Wind, no Taunt, 125 XP each and HP 24/17/2. This exercised domain modules with a test-owned storage key and externally retained replay cursor. The application has no projected slot, enrollment or resume flow.

### Dormant replay checkpoint

[Checkpoint format 1](../src/domain/rankedProductionFeatReplay.ts) stores one canonical value under the separate kind `tactics-guru:ranked-feat-checkpoint`. It includes the format 1 world, the consumed format 3 recording, group and decision indices, cumulative combat command count and ordered battle and reload receipts. The complete value must fit the 1 MiB save limit. The recording retains the 256 KiB limit and all input, floor, command and reload limits across appends.

Opening replays the prefix from scratch under the independently supplied run, seed and clock and requires byte equality with the reconstructed checkpoint. This costs a full prefix replay on each reopen or append. Only then does processing continue from the saved world and cursor with new groups. A final combat group can pause immediately after an accepted reload marker, which clears queued enemy commands and move undo history. If enemy actions alone finish combat after the marker, writing and reopening both settle the result. Otherwise the checkpoint keeps the exact marker position and the first new combat group extends that same group. Other incomplete groups fail. Reload receipts still measure the inner world bytes.

The fictional file test earns 70 XP in the vault, picks Second Wind, equips the charm and closes the file after using Second Wind in the elite fight. Fresh module loads reopen that file and the subsequent victory save. The elite award brings all three heroes to 125 XP and leaves one revive kit. Repeating the combat suffix fails. After the normal battle the complete checkpoint matches uninterrupted processing byte for byte, including the same reload markers, receipts and survivor XP of 155/155/125.

A follow-up should demonstrate an earned crossing beyond 600 XP and preserve the distinction from synthetic high-XP tests. Remaining combat choices, ordinary ranked admission and Party controls, complete ranked finish and safe pause qualification are separate work. This fixture establishes neither player storage integration nor activation readiness.
