# Class feats through level 20

**Implementation plan, not shipped rules.** [Tracker #721](https://github.com/luminari-gurus/tactics-guru-v2/issues/721).
Baseline: [hero progression](../hero-progression.md), [signatures](../signature-abilities.md),
[XP definitions](../../src/content/progression.ts) and [projection/reader](../../src/domain/progression.ts)
at `af01c7a9`. Today XP determines all learned actions; merely extending the level validator
would give heroes every eligible ability and make old saves disagree with the reader.

## Player contract

- Fresh Fighter, Ranger and Mage keep Guarded Strike, High Shot and Magic Missile respectively, alongside their ordinary commands. No level-1 choice. On the new rules, replace later automatic grants, do not add choices on top. The five former grants appear as choices, not retroactive freebies.
- Each hero earns one run-only pick at **2, 4, 6, 8, 10, 12, 14, 16, 18, 20**. At each milestone add two distinct, more capable class options. Retain unchosen earlier options and exclude already learned ones. Picking on time means two choices at L2, three at L4, up to eleven at L20. A fully advanced hero has chosen ten of twenty, not all twenty.
- Earn on the accepted victory transition for living participants, not from opening a modal or claiming loot. Store a tier-ordered choice ledger independently for each hero. A deferred L2 pick is still limited to L2 options even if the hero is now L8. Offer the oldest outstanding pick first. No duplicates, auto-selection, respec, cross-hero transfer or persistent account unlocks.
- Offer after combat and from a safe party/preparation screen. Explain each option, what changes, and whether it is an action or passive. Selection previews only; Confirm commits exactly once against the current revision. Cancel/Not now and Continue leave pending choices intact. Never change the catalog mid-battle, spend combat RNG for selection or replay a level-up on load.
- Keep current awards (normal 30 / elite 55 / vault 70 / boss 90) and L1–5 cumulative thresholds (0, 60, 180, 360, 600). Proposed pacing above L5: add 240 for each level, reaching **4,200 XP** at L20. Cap hero XP and advancement there; do not terminate or otherwise cap dungeon play. Three required v7 encounters yield 175 XP per floor; optional vault adds 70. A surviving hero reaches L20 after 24 no-vault floors, or during floor 18 if every floor had a cleared vault. These are bounds, not a playtest result. The short run's 30+30+90 reaches L2 after its second accepted victory for a hero who survives both; standalone stays L1.
- Keep ordinary HP growth/heal and defeated-hero XP rules. Under today's linear growth the projected L20 unequipped base max HP is 132/107/87 for Fighter/Ranger/Mage; Magic Missile reaches five missiles at L9 and stays there. Model those HP projections against late encounters rather than treating them as proof of balanced play. No change here to global attack/save progressions, class attributes, enemy scaling or actions per turn. Link, do not close, [#185](https://github.com/luminari-gurus/tactics-guru-v2/issues/185).

## Feat picker UX and acceptance

Use a single picker design with route-specific launchers; these are proposed labels, not new routes. Anchors are the Dungeon overworld **Party** roster and its character-sheet dialog ([Dungeon view](../../src/ui/dungeon.ts)), and the short-run **Choose one reward** / **Party items** preparation views ([short-run view](../../src/ui/runItems.ts)). Reuse the normal encounter and reward flow rather than replacing it with the picker.

| Step | Player sees / can do |
| --- | --- |
| Earn | On accepted victory, announce “Feat picks available” once and update a persistent text count on **Party** and each eligible hero. After victory/cutscene completion use an optional **Choose feats** entry in the returned overworld/preparation view, alongside existing rewards or history. Do not open a modal unasked, hold loot hostage, or block leaving, descending, or starting the next encounter. No new announcement for an old pending pick on reload. |
| Reopen | From the Party launcher, list heroes and their remaining pick counts; from a character sheet, open that hero directly. The short run exposes the same picker in reward/preparation after the second victory can earn L2, before encounter three; a completed short run does not allow mutation or transfer of a leftover pick. No learn launcher during active combat, in standalone, or for legacy rules. |
| Compare | Show the hero, the oldest unspent earned tier, and remaining pick count. Group cards into new-at-this-tier and earlier eligible choices; do not show future or already learned cards as selectable. Each card gives the name, tier, a plain-language tactical effect, active/passive label, action/trigger, legal target/range and cost, duration or limit where applicable. Explain distinctive restrictions; “Active” is not a promise it can be used against every target. Switching heroes or highlighting a card never spends a pick. |
| Confirm | Start with nothing selected. Keyboard/pointer selection previews a draft and enables **Confirm [feat]** for that hero and tier. State that the confirmed choice is permanent for this run. Submit once, disable repeated confirm during the write, announce success only after durable acceptance, and refresh the count and list. Keep a pending next tier explicit rather than auto-selecting the next card. |
| Defer / retry | **Not now**, Close, and Escape dismiss without spending; focus returns to the invoking control or nearest stable Party target if it vanished. After reload, reopen from Party with the earned entitlement, not an unconfirmed preview. On failed save, keep a still-legal preview for retry and show a readable status. On stale revision, refresh canonical state; if another tab spent this tier or entered combat, discard the invalid draft and explain why. Never auto-submit against the new revision. |
| Use | Show a confirmed passive and its trigger/effect on the sheet, without a disabled faux action. Show a confirmed active ability in the supported battle action pickers with its normal targeting/confirmation; unpicked alternatives never appear as commands. Battle inspection stays read-only. |

For keyboard, use a labelled dialog and semantic single-select group, with a clear initial focus, visible focus, reachable Confirm/Not now, bounded scroll and focus return. Announce changes in selected hero/tier, acceptance and failure without announcing every repaint. For touch, use full-width cards on narrow screens and minimum 44 × 44 CSS px actionable targets; keep the confirmation controls reachable in portrait and landscape without hiding descriptions or trapping page scroll. Check text-size/zoom wrapping and keep labels/status readable without relying on color. Prefer the existing character-sheet/reward conventions over introducing a second interaction style.

Use the existing test runners and dependencies. Prefer focused domain, session,
storage and DOM tests for progression, option eligibility, summaries and passive
inspection, cancellation, save/resume, duplicate confirmation, two-tab revision
contention and retry. Cover route wiring in those tests too: the second short-run
victory can earn L2, deferring leaves the third encounter available, and legacy
and standalone runs never expose the chooser.

Keep Playwright to the minimum browser-only evidence the verification policy
requires. Reuse one shared Dungeon picker path for real focus, keyboard and
narrow touch/viewport behavior. Extend an existing resume journey for a representative
deferred-choice reload only if lower-level fixtures cannot prove the browser
integration. Reuse or parameterize the shared case on the affected profiles;
do not add a separate browser journey per class, card or rules permutation.
Repository-required checks and any genuinely new affected browser behavior
remain in scope.

C1a under [#736](https://github.com/luminari-gurus/tactics-guru-v2/issues/736)
adds the isolated [shared picker](../../src/ui/featPicker.ts). Its dialog
options apply only while the picker is open: Tab enters its radio group once,
arrows preview without committing, and Escape cannot dismiss an in-flight write.
A rejected save can be retried explicitly; an uncertain save must be checked
before retry. C1b1 wires the Dungeon Party roster, individual character sheet,
and saved-reward panel through an optional trusted view port. With no port,
or for ranked/combat/non-matching state, Dungeon exposes no feat launcher.
Party and reward actions reopen the current hero list; the sheet can open that
hero directly, and focus returns to the current launcher or Party roster
after a rerender. Normal reward and loot actions stay available.

C1b2 adds the same optional chooser to the Party section of short-run **Choose one reward**
and **Party items**. It is available only at the second victory reward or the preparation
before encounter three, against an independently supplied tagged save revision.
Neither game startup supplies a port. An announcement driven by a real accepted
victory (not reload), actual port provisioning after gated
new-run initialization, and the one shared browser witness remain separate.
Learned actions and passives remain C2.

## Candidate class catalog

The [candidate ledger](../../src/content/classFeatCandidates.ts) gives these concepts
stable `class-feat:<class>:<slug>` IDs and source/adaptation notes. Its catalog
version and IDs are independent of live abilities, save formats and replay pins.
An entry marked `candidate` is not available to play and has no command or effect
definition. Keep the ID stable if a name changes; changing the underlying concept
requires explicitly reviewing its identity before any gameplay or save references it.

These are **candidates, not an approved spell implementation or a promise of tabletop parity**. Preserve the three starting signatures and ten tiers; refine or replace a candidate with a same-tier, source-linked alternative in its class issue if it cannot support legal choices, useful counterplay or a bounded implementation. "Better" means an increase in meaningful impact, scope or tactical flexibility, not a strictly superior replacement in every situation.

| Hero level | Fighter | Ranger | Mage (Wizard) |
| --- | --- | --- | --- |
| 2 | Second Wind / Taunt | Mark Target / Pinning Shot | Frost Snare / Shield |
| 4 | Power Attack / Total Defense | Point Blank Shot / Rapid Shot | Scorching Ray / False Life |
| 6 | Cleave / Driving Bash (bull rush) | Manyshot / Entangle | Fireball / Haste |
| 8 | Weapon Specialization / Tripping Strike | Barkskin / Spike Growth | Ice Storm / Solid Fog |
| 10 | Improved Critical / Spring Attack | Far Shot / Cure Light Wounds | Cone of Cold / Dimension Door |
| 12 | Greater Weapon Specialization / Disarming Strike | Improved Precise Shot / Cure Moderate Wounds | Chain Lightning / Greater Heroism |
| 14 | Great Cleave / Combat Reflexes | Camouflage / Wind Wall | Delayed Blast Fireball / Spell Turning |
| 16 | Whirlwind Attack / Overrunning Assault | Freedom of Movement / Cure Serious Wounds | Polar Ray / Greater Shout |
| 18 | Relentless Assault / Readied Intercept | Hide in Plain Sight / Summon Nature's Ally IV | Meteor Swarm / Foresight |
| 20 | Fourfold Assault / Guardian Circle | Master Volley / Master Hunter | Time Stop / Prismatic Sphere |

**Rules sources and adjustments:**

- [Fighter](https://www.d20srd.org/srd/classes/fighter.htm), [feats](https://www.d20srd.org/srd/feats.htm), [special attacks](https://www.d20srd.org/srd/combat/specialAttacks.htm), [full attacks and total defense](https://www.d20srd.org/srd/combat/actionsInCombat.htm), [readying an action](https://www.d20srd.org/srd/combat/specialInitiativeActions.htm). Driving Bash, Tripping Strike, Disarming Strike and Overrunning Assault adapt bull rush, trip, disarm and overrun. Relentless/Fourfold Assault adapt stationary iterative attacks with declining attack bonuses; they do not grant extra turns. Readied Intercept and Guardian Circle are game designs based on readying and threatened squares, not named SRD feats.
- [Ranger class and combat style](https://www.d20srd.org/srd/classes/ranger.htm), [Ranger spells](https://www.d20srd.org/srd/spellLists/rangerSpells.htm) and [Greater Manyshot](https://www.d20srd.org/srd/psionic/psionicFeats.htm#greaterManyshot). Master Volley adapts Greater Manyshot; Master Hunter adapts the level-20 favored-enemy improvement. Use Ranger-specific spell ranks and half-class-level caster scaling, subject to explicitly recorded game adaptations. In the SRD at Ranger L8, 2nd-level entries are bonus-slot-only; the Barkskin/Spike Growth choices there therefore use the game’s encounter resource instead of pretending that a standard 2nd-level slot is granted. Do not add tracking, unseen enemies, a general summoning engine or stat allocation implicitly.
- [Wizard class](https://www.d20srd.org/srd/classes/sorcererWizard.htm) and [spell levels and schools](https://www.d20srd.org/srd/spellLists/sorcererWizardSpells.htm). L2–18 progress from 1st- to 9th-level spell concepts; L20 offers additional 9th-level options, not epic spells. For example, [Shield](https://www.d20srd.org/srd/spells/shield.htm) is not just extra HP; [Time Stop](https://www.d20srd.org/srd/spells/timeStop.htm) is not free direct damage to frozen enemies. Fireball can contribute to [#406](https://github.com/luminari-gurus/tactics-guru-v2/issues/406), but only verified area targeting, preview, cancellation and damage satisfy that independent issue.
- The two-level pick cadence is a game rule for all three classes. Second Wind, Taunt, Mark Target, Pinning Shot, Frost Snare and existing signatures retain their documented game identities; do not relabel them as exact SRD feats. Default to class + minimum tier eligibility, not an invented Strength score or mandatory prior pick. Where a higher technique draws on a feat chain, implement its bounded effect without silently granting predecessor feats, stacking the same bonus twice or offering a permanently disabled option.
- Before coding each pair, record source, prerequisites and spell rank vs. class level, in-game effect and action cost, target/LOS/range, dice/saves/friendly fire, resource and duration caps, timing/stacking and cancellation. Explicitly distinguish tabletop spell slots, rests, armor restrictions, round lengths and grid scale from encounter-based adaptations. Quantify a representative benefit and counterexample against earlier picks; late area, summon and reaction abilities need explicit target/actor/event bounds. Do not copy SRD prose into the player UI. Preserve existing RNG/action behavior outside accepted new actions.

### Mage L10 Dimension Door: rules prototype

[Dimension Door](https://www.d20srd.org/srd/spells/dimensionDoor.htm) is a
4th-level Wizard spell in 3.5e and prevents further actions before the next
turn. The approved L10 game adaptation trades the tabletop range and
passengers for precise self-only repositioning. Use one standard action,
once per encounter, to land on an empty walkable tile 1–4 Manhattan tiles
away in battle line of sight. Crossing a visible gap or passing over an
enemy is allowed; solid terrain and fog still block sight, and the landing
tile cannot be the present square or contain a living unit. A prior normal
move is permitted, but casting ends the Mage's turn, so there is no
follow-up move or spell. This rules-only planner does not advance initiative
or issue any ability, replay command, earned choice, or release flag.

Follow with isolated cast and turn/replay verification, then a separate
destination preview and feedback pass, and finally independent earned
selection/reload and combat evidence for both Mage L10 choices. The approved
pair here is a plan, not a candidate-ledger or player-access change.

The synthetic board pass uses the same landing preview for board marks,
keyboard choices, and planned moves. Review names the landing tile and
warns that the Mage's turn ends; cancelling does not execute either leg.
On acceptance, the caster snaps to the landing tile and short, distinct
departure and arrival rings mark only the recorded endpoints. Reduced motion
holds the rings still until they clear. This does not make the spell
selectable in an ordinary run.

## Isolated progression ledger

The [pure ledger](../../src/domain/classFeatProgression.ts) under
[#726](https://github.com/luminari-gurus/tactics-guru-v2/issues/726) pins a
progression revision and a candidate catalog revision, then stores a hero ID,
capped XP and the ordered prefix of spent tiers. It derives the level, oldest
pending tier and candidate pool rather than storing them. The reader checks
structural provenance; an authoritative session or replay must still prove XP
and choices came from accepted transitions, enforce the current phase and
revision, and qualify implemented abilities. These pure transitions can record
candidate IDs in design fixtures only. They grant no live actions or effects,
and are not an opt-in saved game or replay format.

### Save component boundary

The [feat ledger codec](../../src/domain/classFeatSaveEnvelope.ts) has a separate tag
and format for opt-in local dungeons and short runs. It validates exactly three
class ledgers against an independently validated enclosing policy, mode, run ID,
revision and per-hero XP projection. Its 4 Ki-code-unit bound covers even all thirty
picks at cap. Accept only the codec's canonical bytes; duplicate or shadowed
JSON keys are invalid even if the parsed values match the checksum. The checksum
detects corruption, not proof of a legal transition.
The codec is not connected to live readers, storage keys or ranked pins. No old
run is migrated by decoding or by reaching its existing XP cap.

The [choice transaction](../../src/domain/classFeatChoice.ts) validates the
current safe phase, run, revision, hero and oldest pending pick against a trusted
snapshot. An independent admission check must affirm that the option is implemented
and active. Its compare-and-swap adapter must bind the exact enclosing snapshot and
admission policy to a checkpoint. Under the writer lock, recheck that checkpoint,
the expected run/phase and the exact selected option's admission, then commit the
revision and updated component
together. Known refusals preserve the pending choice; uncertain readback requires
a fresh read before retrying and never counts as success. B2b proves this with
one fake atomic writer.

B2c1 adds a [Dungeon reviewed-write seam](../../src/persistence/reviewedDungeonRevision.ts):
the exact reviewed primary, effective backup and restored rollback checkpoint
(if exposed by inspection) are checked under both existing Dungeon locks. The
trusted caller must confirm local admission before and after preparing the
proposal, using synchronous, non-reentrant callbacks. The existing writer
handles rotation and readback, including underlying backup sidecars. Dungeon snapshots currently use localStorage under these locks;
the account IndexedDB store is not a game-save authority. The seam has no
production caller or opt-in issuer. Its unit witnesses use synthetic, existing
codec snapshots and a test-only admission, not persisted feat choices.

B2c2a adds an isolated [local Dungeon resting snapshot](../../src/domain/localDungeonFeatEnvelope.ts)
for fresh feat-policy runs. One tagged document contains the world, ordered hero
XP/current HP, and a feat component bound to that run ID, revision and party.
Only the level-one action set is projected: the reader neither grants candidates
nor invents past XP. Ready/reward world validation reuses the existing floor,
encounter, loot and reward checks with a non-persisted party liveness view; no
active battle or ranked snapshot can be resumed through this path. The format
is not a migration, storage key, replay proof or user-accessible entry point.

B2c2b binds the feat-choice transaction to a [codec-bound revision handle](../../src/persistence/localDungeonFeatAuthority.ts)
on the existing Dungeon authority. Under both writer locks, it revalidates the
exact primary and backup, local admission, and the selected choice; then it
writes the entire new primary and verifies readback before rotating backup.
No success is announced on an unverified write. Tests reload synthetic saves
to reconcile pending or accepted picks. Only already-tagged compatible slots
are supported; the legacy path, mixed slots, and retained rollback sidecars
are not rewritten. Fresh-run storage entry, backup recovery UX, active-battle
serialization and action qualification remain gated before playable rollout.

B2c3a adds a [separately tagged short-run resting codec](../../src/domain/shortRunFeatEnvelope.ts):
confirmed level-two entitlement first appears after the second victory, and
the enclosing save revision advances independently of the encounter boundary.
Preparation/reward validate against the existing seeded offer and inventory
rules without persisting a legacy hero projection or resuming active combat.
B2c3b connects the [short-run choice authority](../../src/persistence/shortRunFeatAuthority.ts)
to the existing short-run slots and origin lock. It admits only tagged resting
saves, verifies the reviewed pair and selected option under the lock, and keeps
the prior primary in backup before writing and verifying one complete new
primary. Reward options, inventory and encounter boundary do not change.
Test-only synthetic saves cover stale writers and reconciliation after uncertain
writes. There is no new writable location or initializer; app startup,
qualified content and the player-facing entry/rollout remain gated. Do not add a parallel writable slot or
activate the chooser on a legacy, ranked, standalone or active-combat path.

### Isolated local Dungeon cold start

The [test provisioning seam](../../src/persistence/localDungeonFeatAuthority.ts)
builds the canonical revision-zero L1 world and empty ledgers from a pinned
run ID and seed. It is default-off: a development build, independent host
approval for that exact scope, and an owned disposable in-memory store are
all required. The ordinary browser provider cannot use the initializer. No
query parameter, saved tag, or old run supplies permission.

The existing Dungeon writer's two nonwaiting locks protect one verified
primary write, with no backup rotation or deletion. The approval is checked
again after lock acquisition. Any existing byte in that isolated store blocks
the start, including legacy/ranked data, backup-only or mixed slots and
auxiliary receipts. This deliberately does not replace a reviewed existing
run, migrate, or pick a fallback slot.

A unit reload supplies the ordinary tagged authority and shared combat
projection at L1: Fighter, Ranger and Mage keep their signatures, with zero
XP, no picks, and no player-facing entry. This L1 start exposes no partially
implemented feat tier and never connects to ranked or live storage.

### Bounded encounter proof (isolated development only)

The canonical start issues an in-memory grant to the same isolated store
handle. Copied/tagged bytes, including bytes written by a generic storage
initializer, are not enough. From an exact resting checkpoint, the encounter
proof replays a bounded cardinal approach, uses the real contact
and seeded map/roster, and rebuilds battle entry from the chosen-only catalog.
It accepts player commands only and regenerates enemy turns with the existing
deterministic policy. A caller cannot supply a terminal snapshot, XP, HP,
reward, or any intermediate combat authority. It uses ordinary reward XP,
living-hero eligibility, level-up healing and quarter-missing-HP recovery.
It records the real cleared slot and ground loot. Revision and ledger updates
are one existing-writer transaction; the exact prior resting snapshot rotates
to backup.

The initial proof earned L2 and stopped before L3. The first-floor L3 bridge
originally stopped below the L4 threshold. The three mandatory battles alone award 175 XP, short of L3
(180 XP). In the reviewed seed-32 witness, the optional vault, normal
encounter and boss give survivors 190 XP on the same floor. The remounted
Party retains the Shield choice saved after the vault, while untaken legacy
L3 actions do not appear. A fourth, seeded Elite encounter uses that saved
Shield from the L3 roster and picks up existing ground loot during approach.
Living heroes reach 245 XP; defeated heroes keep their prior XP.

The floor-two bridge under [#726](https://github.com/luminari-gurus/tactics-guru-v2/issues/726)
accepts the real unlocked downward stair step only as part of the bounded
approach to a floor-two encounter. The crossing, new floor, settled loot,
XP and preserved picks publish together only after the replayed victory,
in one revision under the existing two locks. No travel-only snapshot,
active save or ascent is admitted. In the seed-110
witness, floor one ends at 245 XP for the Fighter and Ranger; the first
two floor-two wins give them 275 then 365 XP/L4. The Party preserves
Second Wind and saves Total Defense. The same issued host remount uses
Total Defense in the next vault victory and finishes floor two at 490 XP.
The preview exposes only a deeply frozen exact issued catalog when a
selected scoped L4 effect needs its live grant; the host cannot mutate
adjudication content. This does not enable any unsupported pairs.

The same earned journey now descends to floor three using the same atomic
crossing and completes an elite (545 XP) and a boss (635 XP). The surviving
Fighter reaches L5 at full 42 HP; the defeated Ranger stays at L4/545 XP.
Reloaded Party shows the same Fighter choices, no new L5 choice, and XP toward
L6 rather than the legacy 600-XP cap. The Mage can also be inspected at a
supported L5 checkpoint; the qualification of any Mage pair is separate.
The isolated bridge can enter an encounter through floor six and stops
at the **first L8 resting checkpoint**. It now uses the tagged resting world
and true projected hero HP for exploration and geometry. It does not cap
temporary legacy XP or construct a legacy battle/save for preview. The
same scoped battle replay and tagged ledger still own combat and XP.
Only a verified win on the existing exact checkpoint can
publish depth, loot, recovery and earned XP together. Travel alone, a seventh
floor, or an encounter after reaching L8 cannot write; no active battle
snapshot is persisted.

The full seed-73 isolated witness starts at zero and takes 14 legal wins
including three vaults. A Fighter defeated in the first vault stays at 0 XP;
Ranger and Mage complete floor three at 665 XP (L5) and reach 880 XP (L6)
in the floor-four vault. The earned checkpoint can present the qualified
Ranger pair after earlier picks; Mage L6 remains inspectable but cannot
offer an unimplemented pair. The next five wins clear the last floor-four
fight and the four fights on floor five. Ranger and Mage end at 1,155 XP
(L7) and 42/35 HP; the defeated Fighter remains at 0. Ranger's learned
Manyshot works on continuation, and Mage's selected L4 spell still works
without admitting any Mage L6 choice. Exact issued L6 catalogs stay
frozen even if the party spent its L4 slots on older options.

The same run continues through the four floor-six encounters and earns L8
at 1,400 XP. Ranger and Mage recover to 47/39 HP, with the Fighter still
defeated and unchanged. Both can inspect their L8 sheets; Ranger's L8
pair and Mage's unimplemented slots remain unavailable. A separate staged
L7 Fighter wins a real floor-six battle, earns the L8 pick and remounts
with Weapon Specialization. The Fighter's two L8 mechanics still have
their independent scoped tests; this is not a zero-start Fighter run.
No battle opens after reaching L8, including after a saved Fighter pick.

The permanent tests retain the earned L5 path and the near-threshold L6
settlement, then cover staged floor-five/L7 and floor-six/L8 victories,
remount, and refusals at floor seven and after L8. The full zero-start
receipt is one-off QA, not a second long CI journey or a playable rollout.

The shared [encounter geometry query](../../src/domain/dungeon.ts) only needs
the validated floor plan and ordered hero ID, current HP and maximum HP. It
can resolve living placement and the true injured-party strength without
legacy XP, learned actions or a battle snapshot. The old battle wrapper
still owns gear, initiative and active-state validation. The world-only
step query can distinguish a live contact from movement and an eligible
stair, returning the same visit, pickup and enemy-tick candidate without a
party, revision update, arrival floor or active battle. The separate
stair-arrival query takes that world on the source stair and returns only
the new depth and floors. It seeds a floor only on first descent, keeps
saved floors and loot on revisits, and adds no second step, pickup or enemy
tick. Once the caller verifies a contact victory, a world-only projection
can clear that slot and place the existing seeded ground reward on the
contact tile without moving the party or advancing exploration. It does
not adjudicate the battle, update the party or ownership, or admit a save.
The ordinary Dungeon wrappers still validate their transitions and own
revision updates. The isolated bridge uses these queries internally while
retaining its existing tagged reader, grant and two-lock writer. The
seed-110 crossing compares against the ordinary wrappers and the pinned
pre-switch initial state, replay and primary/backup bytes. The original
legacy and ranked limits remain unchanged.

An uncommitted preview is disposable. A malformed replay, defeat, stale
checkpoint or lost grant leaves the last resting save alone. A duplicate
victory cannot award twice; after an uncertain writer result a future host
must reread the tagged checkpoint before offering a retry. No live start,
public flag, ranked identity, active save/resume or browser journey is added.

### Isolated local Party and chooser

The explicit [development host](../../src/persistence/localDungeonFeatEncounter.ts) mounts
the existing Dungeon Party, character sheet and chooser from the freshly
decoded tagged checkpoint. It accepts one mount per issued disposable store;
the exact grant/seed and resting state are required. It suppresses choices
throughout an encounter preview and pending writes, checks the exact reviewed
checkpoint again on Confirm and under the existing writer locks, and renders
the result from storage. Defer is read-only. Character sheets show only
confirmed active actions and starting signatures, not legacy auto-unlocks or
design candidates. The original witness qualified Fighter/Ranger; F1c below
adds the complete Mage pair to this same development-only path.

The common Party/reward launcher port uses the actual saved phase; a reward
can supply a character sheet but not a combat start. The current proof
currently produces ground loot, so the earned DOM witness exercises the
reachable Party and sheet paths, not a fabricated pending reward. The host's
map and legacy item/navigation actions are inspect-only; an injected dev
controller supplies the existing cardinal-approach/encounter preview. Closing
that uncommitted preview or remounting resumes the last resting checkpoint,
not active combat. No URL flag, public entry or live storage is introduced.
The [shared browser witness](../qa/issue-736-local-feat-picker-browser.md)
verified dialog focus, keyboard traversal, touch defer/confirm and remount
through the genuinely earned local Party path in Chromium mobile emulation.
It does not qualify a production launch or persisted active combat.

## Fighter mechanics, first increment

D1a under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740)
qualifies the two level-two Fighter choices together in an isolated
[local combat projection](../../src/domain/classFeatBattle.ts). These retain
the existing [Fighter game effects](../signature-abilities.md#fighter-progression-163),
not named tabletop feats. Prerequisites are Fighter and an earned pick at level
two or later; there is no spell level, attribute prerequisite or prior feat.
Guarded Strike remains the starting signature.

- **Second Wind:** one action and one use per battle; self only, no dice/LOS or
  revival. Heal the missing HP up to `4 + projected power`: seven at base Fighter
  power when at least seven HP are missing. It cannot protect a nearby ally,
  and full HP or a used action/charge refuses without spending anything.
- **Taunt:** one action, one living adjacent enemy with LOS, no dice, damage or
  limited charges. It imposes the existing exclusive hostile targeting toward
  the Fighter until that target's next accepted turn end, or until source or
  target defeat. Reapplication replaces, not stacks. This can protect an ally
  from a grunt about to act, but does not heal, stop ordinary movement, or keep
  enemies at range engaged. Neither effect automatically ends the turn.

An independently reviewed, matching tagged local Dungeon ready or short-run
preparation snapshot supplies the exact saved pick. Only learned mapped active
actions are present in the new battle catalog; the current legacy level-three
Taunt and all other legacy unlocks remain unchanged. The catalog's new-only
content identity distinguishes scope even when existing mechanics match.
This increment does not issue a gate, provision the remaining classes,
promote a resting snapshot to a saved active battle, certify a replay, or wire
a production launch or picker. The focused witness confirms the pick through
the existing short-run choice authority, reloads it and executes only the
chosen action through shared preview and dispatch. The actual player/HUD
journey remains required before rollout.

### Fighter L4: Power Attack / Total Defense

The 3.5E SRD's [Power Attack](https://www.d20srd.org/srd/feats.htm#powerAttack)
declares a melee attack penalty before rolling and adds the same amount to
melee damage, bounded by base attack bonus. It requires Strength 13 and has
different weapon-grip and light-weapon rules. This game has no corresponding
attributes, base attack bonus, grip or melee weapon categories. The Fighter's
L4 pick stands in for those unavailable prerequisites; either L2 pick can
precede it. Use one standard melee action against one living adjacent enemy
with ordinary targeting. Choosing Power Attack fixes the trade at **−2
accuracy / +2 damage** before the existing d20 roll. The existing critical
multiplier applies to the resulting damage. No toggle, unpenalized bonus,
additional roll, persistent modifier, or weapon-specific multiplier. Basic
Attack and Guarded Strike remain distinct choices: the two-point trade can
lose a hit near the AC boundary, but adds two damage when both strikes hit.

The SRD's [Total Defense](https://www.d20srd.org/srd/combat/actionsInCombat.htm#totalDefense)
is one standard action, self only, giving **+4 dodge AC** immediately for one
round. Translate that to until the start of the Fighter's next turn, or defeat
if earlier, not the global round counter. It consumes the attack action,
does not stack with Guarded Strike, and neither heals nor stops automatic-hit
damage. The SRD excludes opportunity attacks while defending; the game has
no opportunity-attack subsystem to modify here. It can protect against
several attacks, but spends the turn's attack on defense.

D1b1 and D1b2 under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740)
proved the actions separately in synthetic local Dungeon catalogs while
keeping selection disabled. D1b3 replaces those two witnesses with the same
reviewed tagged local Dungeon choice and combat path used for L2. Both L4
profiles must be available together: a custom catalog owning either reserved
action ID disables the pair without overriding that catalog. The chooser's
oldest earned tier and carry-forward rules still apply: an L4 pick can also
select the remaining L2 option, and the other L4 option can be picked at L6.
Only saved choices add actions. Both actions require an issued, version-bound
catalog tied to the selected ledger; a serialized battle tag alone confers
nothing. Unit witnesses confirm and reload each choice under both Dungeon
writer locks, then use its original deterministic combat behavior. No app
startup, short-run L4 access, production player UI, save migration or ranked
admission is enabled.

### Fighter L6: Cleave

D1c1 under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740)
adapts the 3.5e SRD's [Cleave](https://www.d20srd.org/srd/feats.htm#cleave): an
immediate extra melee strike after the Fighter personally defeats a creature.
An earned L6 pick stands in for tabletop Strength/Power Attack prerequisites;
Cleave works with Basic Attack, Guarded Strike, or an independently learned
Power Attack. There is no added command, weapon switch, movement between the
strikes, or opportunity-attack subsystem. The existing one-action Fighter
turn bounds the effect to one trigger per round; a second kill never chains.

If a hit defeats the first target, the lowest-ID living hostile on a legal
cardinal-adjacent tile to the Fighter receives the follow-up. Use the same
weapon profile, tradeoffs and d20 damage rules; recalculate any target-specific
height, Mark or AC from that foe. Guarded Strike grants its stance only once.
A miss, nonlethal hit, or lack of a second legal target consumes no extra die.
When a follow-up is owed, draw in first-then-second order and commit both or
neither if the random stream is exhausted. Settle victory after both strikes.

Only an exact issued selected-ledger catalog runs this passive. No new
battle state or public content is authored.

### Fighter L6: Driving Bash

D1c2 adapts [3.5e Bull Rush](https://www.d20srd.org/srd/combat/specialAttacks.htm#bullRush)
as a damage-free standard action on a living cardinal-adjacent hostile.
There is no charge or entry into the occupied cell: the Fighter can approach
using ordinary movement, stays put while bashing, and keeps any unspent move.
The game has no separate Strength, size, charge, stability, or opportunity
attack rules. Use opposed **d20 + each unit's own Power**, attacker first,
with ties resisting. A legal attempt spends the standard action even when
resisted; natural 1/20 do not override contest totals.

On a win, shared forced movement pushes the target one cell straight away.
An edge, non-walkable or occupied destination, uphill step, or drop of more
than one level rejects before spending dice or the action. No collision or
fall damage, shove chain, extra movement, hazard effects, or new battle
state. Resolve both draws atomically before updating either unit; this
control check does not consume Mark or trigger Cleave.

The skill is issued only by an exact selected-ledger local battle and
cannot be executed with a copied catalog.

D1c3 qualifies both choices together under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740).
The tagged local Dungeon writer rechecks the current slot, prior roster,
starter strikes, earlier Fighter pairs and free reserved action ID before
saving. An unused lower-tier option can spend the L6 slot instead. The
isolated dev Party compares a passive with an active action and lists
learned Cleave separately from battle actions. The qualification units
use a canonical L6 resting fixture in a disposable store, then confirm and
reload through the actual chooser/writer and exercise each selected effect
through seeded legal combat. That Fighter fixture is staged, not an earned
Fighter L6 journey. The separate seed-73 proof above earns L6 on different
heroes; neither test changes any public, short-run or ranked mode.

### Fighter L8: Weapon Specialization mechanics

D2a under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740)
adapts [3.5e Weapon Specialization](https://www.d20srd.org/srd/feats.htm#weaponSpecialization)
to the Fighter's existing sword. There is no weapon slot or Weapon Focus tree;
the L8 choice stands in for the prerequisites, without requiring an earlier
feat. The same adjacent sword strikes recognized for Cleave qualify: Fighter
Basic Attack, Guarded Strike and Power Attack if learned. An actual Cleave
follow-up is another strike with the same sword. Other units' copies of Basic
Attack, control/push actions and spells do not qualify.

Add +2 to the damage of a hit before the existing critical and applicable
physical modifiers, without changing damage type. There is no accuracy bonus,
extra critical rule, extra die, action, charge or stacking with itself. Power
Attack's trade remains unchanged. The passive has no command or new equipment.
Later Greater Weapon Specialization must not double-count the earlier choice.

The original mechanics witness used an explicitly staged L8 selected ledger
and a distinct issued local catalog. The complete pair qualification below
reuses that scoped effect without changing the weapon rules or earned
progression boundary.

### Fighter L8: Tripping Strike mechanics

D2b under [#740](https://github.com/luminari-gurus/tactics-guru-v2/issues/740)
adapts the 3.5e SRD's [Trip](https://www.d20srd.org/srd/combat/specialAttacks.htm#trip)
and [Prone](https://www.d20srd.org/srd/conditionSummary.htm#prone). An earned
Fighter L8 choice can spend one standard action per encounter on one living
cardinal-adjacent hostile with clear line of sight. It deals no damage and
retains any unused move. Instead of adding touch AC, creature-size/stability
classes, counter-trips or opportunity attacks, roll attacker first:
`d20 + Fighter Power` against `d20 + max(target Power, target Dexterity)`.
Ties resist; natural 1/20 have no special effect. A legal attempt spends the
action and charge even if resisted. Invalid, already-prone or broader
debuff-immune targets reject before any action or die is spent. There is no
free attack or Mark consumption from the contest.

On a win the target is **Prone**, with **−4 AC against rolled melee attacks**
until entering its next turn. This uses the authored one-cell weapon profile,
not proximity alone: ranged attacks and spells (including an adjacent ray
or Magic Missile) are unchanged. On entering its next turn the target stands
automatically, using its movement without losing its attack/action. Target
defeat and battle end clear the condition; the Fighter's defeat does not
undo a completed trip in an ongoing battle. There is no push, crawl, melee
follow-up, new ranged modifier or separate stand command.

D2c qualifies both L8 choices through the existing isolated development
Dungeon Party. A staged canonical L8 Fighter can pick Weapon Specialization
(passive), Tripping Strike (active), or a still-eligible lower alternative.
Both reserved L8 identities, supported starter/preceding choices and the
whole saved roster must remain valid at confirmation and under both existing
writer locks. Only the saved choice projects through the refreshed scoped
catalog. Unit witnesses confirm and remount each alternative, check backup
bytes and exact revision, and exercise the selected effect in a disposable
seeded fight. Melee damage, initiative, and Prone mechanics retain their
reviewed behavior. The actual earned development route still stops at its
first L6 checkpoint and cannot start an encounter from L8. This neither
certifies earning L8 nor enables any public, active-save, short-run or
ranked route.

## Ranger mechanics, first increment

E1a under [#742](https://github.com/luminari-gurus/tactics-guru-v2/issues/742)
qualifies **Mark Target** and **Pinning Shot** together through the same reviewed
local combat projection. They retain the existing
[Ranger game effects](../signature-abilities.md#ranger-progression-164) rather
than claiming new named SRD feats. The Ranger may choose either with an earned
level-two pick and no preceding feat, attribute, spell rank or equipment
requirement. High Shot remains the unchanged starting signature.

Both options spend one action on a living hostile at Manhattan range 2–5
with line of sight. Neither hits for damage, rolls dice, adds a use cap, or ends
the turn. Reject invalid targets or spent actions without applying an effect.

- **Mark Target:** one non-stacking Mark per enemy. The next accepted player
  attack roll against that enemy gains +2 accuracy and consumes the Mark,
  even on a miss. This can add up to two hit faces on a d20 attack,
  but gain nothing from an automatic hit like Magic Missile. No turn countdown;
  the original source/target defeat cleanup still applies.
- **Pinning Shot:** block ordinary movement through the enemy's next accepted
  turn end, or until source/target defeat. An already blocked target cannot be
  refreshed or stacked. This can deny a melee approach for a turn, but does
  not prevent legal in-place attacks or grant immunity to forced movement.

Only the confirmed option joins the scoped combat catalog. Both approved
profiles must still qualify when the choice is written; losing support for
either refuses the pair rather than exposing a one-option decision. Legacy
Mark remains an automatic level-two grant and legacy Pin stays at level
three. The saved-confirmation/reload witness resolves both effects through
the existing battle path, including Mark consumption and Pin expiry. No
startup, HUD, active-battle save, or ranked integration is enabled.

### Ranger L4: Point Blank Shot / Rapid Shot

The 3.5E SRD's [Point Blank Shot](https://www.d20srd.org/srd/feats.htm#pointBlankShot)
improves ranged attack and damage rolls by one within 30 feet. This game uses
Manhattan range bands, not a universal physical distance per tile (see the
[Magic Missile range adaptation](../signature-abilities.md#magic-missile-replaces-ember-burst)).
For High Shot's existing range of 2–5, call the nearer half **2–3 tiles**.
This trades safer range at 4–5 for a one-point close-shot improvement. It
does not waive bow minimum range, hostile targeting, clear LOS or action cost.

Point Blank Shot is a Ranger-only passive, not a command or additional roll.
On a legal close High Shot, or on each close Rapid Shot arrow if both feats
are learned, add +1 accuracy before the d20 and +1 damage on a hit, using
the existing critical multiplier. High Shot still gets its own elevation
modifiers. Mark contributes its existing one-time
+2 accuracy independently and is consumed on the accepted attack roll.
Do not add the bonus to melee, automatic-hit spells or no-roll controls such
as Mark Target and Pinning Shot. The bonus never stacks with itself.

E1b1 under [#742](https://github.com/luminari-gurus/tactics-guru-v2/issues/742)
proves the passive from an already-selected synthetic local Dungeon ledger.

The 3.5E SRD's [Rapid Shot](https://www.d20srd.org/srd/feats.htm#rapidShot)
adds a ranged attack during a full attack and penalizes each attack by two.
Its normal Dexterity/Point Blank Shot prerequisite does not become a forced
path here; either independently viable choice can spend the L4 slot.
**E1b2** adapts this to one stationary action using both the movement and
action budgets: the Ranger must not have moved already and cannot move after
the shot. No five-foot-step, extra turn, or system for variable attack counts.
Choose one living hostile at High Shot's ordinary Manhattan range 2–5 and
clear LOS. Fire two ordinary bow arrows in order at **−2 accuracy each**.
They use normal Power and critical damage, plus ordinary elevation accuracy,
but not High Shot's signature higher-ground damage bonus. High Shot remains
the safer hit at a narrow threshold and can combine with movement.

Preflight both seeded d20s before consuming a budget or changing the board.
Mark bonuses apply once, to arrow one, and a miss still consumes Mark. If
arrow one defeats the target, do not retarget, damage, log another attack, or
duplicate the defeat; the second reserved draw remains consumed. If the RNG
cannot supply both rolls, reject the entire command unchanged.

E1b3 replaces the isolated Ranger witnesses with the reviewed tagged local
Dungeon path. Both L4 mechanics and the exact L2 predecessor profiles must
qualify together. An unsupported previously saved choice blocks a Ranger L4
write, including the writer's independent recheck under both locks. The oldest
earned tier and carry-forward rules still apply: an unchosen L2 option can
use the L4 pick, or a remaining L4 option can be taken at L6. There is never
a Point Blank Shot command. Only confirmed selections affect scoped combat
catalogs; the issued scope is required to use or replay those effects.
No game startup, short-run L4 unlock, raw content rules, or ranked admission
changes are included.

### Ranger L6: Manyshot

E2a under [#742](https://github.com/luminari-gurus/tactics-guru-v2/issues/742)
adapts the [3.5e SRD’s Manyshot](https://www.d20srd.org/srd/feats.htm#manyshot)
at the first archery-style tier. Two normal bow arrows target the same living
hostile, with clear LOS and the established close band of 2–3 Manhattan
tiles. The game has no universal feet-to-tile scale. Spend one standard
action, keeping normal movement, and roll one d20 at −4 accuracy for both
arrows. By comparison, Rapid Shot uses both budgets for two rolls at −2,
can reach 4–5 tiles, and either arrow can hit when the other misses.

Use ordinary bow power, elevation accuracy and two separate damage packets.
No High Shot signature height damage applies. On a critical roll only arrow
one uses the ordinary critical multiplier; arrow two deals regular damage.
Both are released simultaneously, so even a first packet that depletes HP
does not cancel or redirect the other. Resolve target defeat and any terminal
battle outcome once. An existing Mark applies to and is consumed by the one
roll, even on a miss; separately selected Point Blank Shot adds +1 to that
roll and +1 to each arrow’s damage. No variable base attack bonus, precision
or damage reduction system is added, and later tiers do not increase this
arrow count. A valid L6 choice stands in for tabletop stat and feat
prerequisites; no earlier choice is required.

The effect requires the exact issued selected-ledger catalog. E2a
originally qualified only the isolated mechanics; E2c below connects the
complete pair to the tagged local Dungeon writer.

### Ranger L6: Entangle

E2b under [#742](https://github.com/luminari-gurus/tactics-guru-v2/issues/742)
adapts [3.5e Entangle](https://www.d20srd.org/srd/spells/entangle.htm), a first-rank
Ranger spell with a partial Reflex save. Spend one standard action and one
use per encounter. Choose visible grass or grass-path ground at Manhattan
range 1–4. The center and its eligible cardinal neighbors form a cross of
at most five cells. The caster, allies and enemies occupying that foliage
are all affected. Preview the exact cells and every affected creature, and
warn before committing if the caster or allies are included.

Roll one d20 + the recipient’s existing Dexterity, DC 12, in ascending
unit ID order; equality saves, with no special natural faces under the
game’s save convention. A failed save blocks ordinary movement; a save
halves move points rounded down. Effects are movement-only and expire on
that recipient’s next accepted end turn, on source/target defeat or on
battle end. Attacks, normal action availability and forced movement are
unchanged. There is no continuing plant zone, terrain replacement, spell
slot engine, recurring check, separate escape action or effect on units
entering after the cast. Pinning Shot and Frost Snare remain separate,
enemy-only movement blocks. Exact replay stages all the saves before
spending the action/use or changing a unit.

The chooser discloses **requires vegetation** before a permanent pick.
A battlefield with no grass or grass path (including generated sand/rock
desert) has no legal cast; no action, use or dice are spent. Empty foliage
(no living creature in the affected cross) also rejects without spending.
The effect requires the exact issued selected-ledger catalog.

### Ranger L6: paired qualification

E2c under [#742](https://github.com/luminari-gurus/tactics-guru-v2/issues/742)
qualifies Manyshot and Entangle together in the tagged development-only
Dungeon Party, using the existing two-lock writer. The current slot and
whole prior roster must still project; drift or an occupied reserved
action ID blocks both. Unused L2/L4 choices can spend the L6 slot instead.
The same isolated Party exposes the already qualified L4 pair, and lists
selected Point Blank Shot as a passive instead of an action. Only the
persisted selection is learned when the host remounts.

The units stage an explicitly labelled canonical L6 resting fixture in an
issued disposable store, choose each alternative separately, and exercise
only the saved choice with legal seeded commands from its reread catalog.
The earned encounter bridge still stops before L5: this does not verify
earning L6, and does not enable public, short-run or ranked access.

### Ranger L8: Barkskin

The 3.5e SRD's [Barkskin](https://www.d20srd.org/srd/spells/barkskin.htm) is
a harmless standard-action touch spell granting a natural armor enhancement.
At Ranger L8 its half-level [caster level](https://www.d20srd.org/srd/classes/ranger.htm)
starts at +2. This adaptation keeps that fixed bonus and uses one cast per
encounter instead of a slot or minutes of duration. Target the Ranger or
one living cardinal-adjacent ally in line of sight. It spends the action,
not movement, and rolls no dice. Preview actual adjacency after a planned
move and show the destination ally without a friendly-fire warning.

The target gains +2 natural armor AC against rolled attacks, in addition
to distinct equipment, active Shield or permitted dodge bonuses. It
does not absorb damage, grant temporary HP, or stop automatic attacks
such as Magic Missile. The bonus doesn't stack with itself. It survives
caster defeat but ends with target defeat or the encounter, and the used
cast cannot be reclaimed when a protected ally falls.

Only the selected Ranger ledger and matching issued checkpoint can
project this profile. The initial synthetic scenario is now covered by
the same paired tagged-dev admission as Spike Growth. Public, legacy,
ranked and short-run paths remain unchanged.

## Mage mechanics, first increment

F1a under [#744](https://github.com/luminari-gurus/tactics-guru-v2/issues/744)
exercises **Frost Snare** only from an already-selected, reviewed synthetic
local ledger. It retains the prior [Mage game adaptation](../signature-abilities.md#mage-progression-165),
not a named SRD spell. It uses one action on one living hostile at Manhattan
range 2–4 with clear line of sight. No damage, hit/save roll, cooldown or limited
use applies. Target movement is blocked until its next accepted turn end or
until source/target defeat. It cannot stack or refresh an existing movement
block, and the target can still attack or Wait. This can stop a charging
opponent, but provides no protection against an enemy already in attack range.
Magic Missile remains the unchanged starting spell.

An unpicked Mage receives no Frost Snare from level alone under the new policy,
and both Mage L2 options remain unadmitted by the write authority. Normal
combat projection also refuses this incomplete tier; the explicit synthetic
witness has a separate content identity. It does not authorize a choice,
provide a picker, or start a real game. Legacy Frost Snare still unlocks
automatically at L3. The next increment defines Shield's mechanics; a separate
qualification is still required before either is offered or persisted as a new
player choice.

### Mage L2: Shield mechanics

F1b follows the 3.5e SRD's [Shield](https://www.d20srd.org/srd/spells/shield.htm)
for a personal standard action, a non-stacking +4 shield bonus to AC, and
negation of [Magic Missile](https://www.d20srd.org/srd/spells/magicMissile.htm)
aimed at the protected Mage. The game adapts the tabletop duration to once per
encounter, expiring at the start of the Mage's second subsequent turn. It
spends the action, not movement or RNG. It never grants HP, cover, or a bonus
to another unit. Defeat ends protection; the spent use lasts through an ongoing
battle and the next encounter starts clean.

The ordinary range, line-of-effect and living-target checks still apply to
shielded targets. Negation is per missile; unprotected targets keep the damage
roll from their original assignment. The game reserves one die per assigned
missile to preserve deterministic slot order and later RNG, but a negated
missile reports a block rather than a rolled result or damage. A synthetic
enemy-caster fixture exercises the actual engine without giving any production
enemy the spell.

The initial mechanics witness casts and reads Shield only in a separately
issued synthetic selected-ledger battle. It changes neither authored content
nor ranked identity.

### Mage L2: qualified local Dungeon pair

F1c offers **Frost Snare** and **Shield** together through the existing issued
development Dungeon's Party/character-sheet picker. It requires the exact
pinned Frost Snare and starting Magic Missile profiles, an available Shield
action ID, a valid unspent Mage L2 entitlement, and an otherwise supported
roster. Losing either profile between preview and the locked save refuses
both. The approved Mage pick is persisted atomically with the run revision;
reopening the same resting checkpoint projects Magic Missile and only the
selected action. A later slot cannot spend a second Mage L2 option in this
slice, and the ordinary short-run authority still disallows both.

The shared encounter projection issues Shield against the final catalog,
after encounter geometry, progression and equipment are applied. Its deeply
immutable detached view supports preview and deterministic command execution;
arbitrary copies cannot read or cast Shield. Each test run earns L2 through
the two seeded encounters, spends a different Mage choice, rereads the saved
ledger, and resolves only that option during the next victory. The existing
synthetic incoming-caster witness retains the split/all-blocked missile proof.
No public start, saved active fight, legacy or ranked identity is changed.

### Mage L4: Scorching Ray mechanics

F2a follows the [3.5e SRD spell](https://www.d20srd.org/srd/spells/scorchingRay.htm)
for one standard action, a close-range ray with an attack roll, and 4d6 fire
on a hit, without a saving throw. The initial game adaptation uses one cast
per encounter against one living hostile at Manhattan range 1–4 with line of
sight. It uses regular AC and the existing accuracy, elevation, Mark, and
natural-1/natural-20 rules instead of touch AC. It spends no movement. The
single ray deals no damage on a miss, which still spends the use. A hit rolls
exactly four seeded d6 in order; a critical doubles that total. Flat Power and
height damage do not add to the spell, and this increment adds no resistance
rules, extra rays, or split targeting.

The initial mechanics witness required an exact previously selected L4 Ray in a
synthetic local Dungeon ledger with a valid L2 Mage pick. It keeps the Mage's selected L2
spell and existing Magic Missile level scaling. An unpicked Mage cannot cast
it. That witness added no choice or battle entry point.

### Mage L4: False Life mechanics

F2b adapts the [3.5e SRD spell](https://www.d20srd.org/srd/spells/falseLife.htm)
and its [temporary HP rule](https://www.d20srd.org/srd/combat/injuryandDeath.htm#temporaryHitPoints).
The Mage spends one standard action, once per fight, to gain one seeded d10
plus Mage level (bonus capped at +10). This is personal, costs no movement,
and ends when depleted or the fight ends. The pool is separate from normal
HP, cannot heal or revive, cannot be restored by healing, and is not carried
into saves, rewards, XP or recovery. Its spent use stays spent at zero.

Independently selected Shield can coexist, but takes its own action. AC and
Shield missile negation resolve before a landed packet; any remaining hit
depletes temporary HP in attack/missile order before normal HP or defeat.
A fully absorbed attack is still a hit: for example, an existing valid Shield
Bash still pushes. The approved example starts with 8 temporary HP, absorbs
all 6 from the first hit (2 left), then absorbs 2 from a 5-point hit and loses
3 normal HP. Presentation reports absorption separately from a miss or Shield
block. Legacy attacks retain their original state and event shapes.

The initial witness used a synthetic selected ledger, not a player start or
new active-save format.

### Mage L4: qualified local Dungeon pair

F2c qualifies **Scorching Ray** and **False Life** together through the existing
isolated development Dungeon Party and its atomic tagged choice writer. It
checks the exact scoped current slot and preceding party roster on read and
again under both locks. A reserved profile collision or missing required
predecessor refuses the full offer, including carried alternatives. An unused
L2 spell can spend the L4 slot instead. The next L6 slot stays unqualified.

An exact local battle catalog retains Magic Missile and the prior saved L2
choice, and grants only the selected L4 spell. A separate hashed checkpoint
marker binds the chosen L4 spell without replacing the ordinary local scope
for existing abilities. The two canonical staged L4 witnesses each choose in
Party, commit and remount, and use their distinct spell in a real seeded
detached encounter and its accepted victory. The False Life witness also
casts its previously chosen Shield, while the Ray witness retains previously
chosen Frost Snare. This does not claim to earn Mage L4 from a fresh run or
add active saves, public starts, short-run or ranked admission.

## First player test: choices through L10

**Verify through L10 in development → confirm players can select and retain
feats in a controlled test → resume L12–20 work.** This changes delivery
order, not the final level cap.
At [#812](https://github.com/luminari-gurus/tactics-guru-v2/pull/812),
**11/30 class tiers** qualified in tagged development: all three through L6,
plus Fighter and Ranger L8. That counts complete pairs, not natural journeys
or visual sign-off. Mage L8 and all three L10 pairs bring the first set to
**15/30 tiers (30 options)**. The picker is not live.

1. **Finish the first set in dev.** Qualify both options and carry-forward
   choices at every included tier. Record each option’s player-visible feedback
   and test evidence in [#815](https://github.com/luminari-gurus/tactics-guru-v2/issues/815).
   Reuse attack/cast animations or hit cues
   when they explain the result. Show ongoing effects with readable status badges
   and durations, area hazards with board overlays, and passives on the sheet
   and where they affect a preview or result. For example, distinguish Shield
   from Total Defense while active. Check expiry, reload and reduced motion.
   A log line alone is insufficient; custom art for every feat is unnecessary.
   Remove misleading automatic unlock hints in feat battles
   ([#814](https://github.com/luminari-gurus/tactics-guru-v2/issues/814)).
2. **Prove the journey.** Replace the isolated six-floor/first-L8 stop safely
   before counting L10 as verified. From fresh L1 unranked Dungeon starts, earn
   L10 (1,800 XP) for each class via legal victories. Defer, reload, confirm once
   from Party, then enter and resolve a real subsequent encounter with the
   selected effect and resume its saved outcome. Staged checkpoints and detached
   battles supplement, never replace, these receipts. Keep long journeys out of
   routine CI; prefer focused unit fixtures and reuse the shared picker smoke.
3. **Build the player path only after that proof.** In separate PRs, wire the
   victory notice, Party counts, accessible chooser, sheet and battle controls
   to a default-off, explicitly opted-in **fresh local unranked Dungeon** start.
   Recheck eligibility and empty storage under both locks. Never overwrite,
   migrate or sidestep an existing, mixed, unreadable or backup-only save.
   Prove recovery and stale-tab refusal. Resume both at rest and mid-battle
   through the real app. Preserve ordinary starts, short runs, standalone,
   legacy saves and ranked v1/v2 replay results exactly.
4. **Keep playing past L10.** Pin this test’s offer set to L2–10. XP, HP and
   encounters continue normally to the L20 hero cap and dungeon play continues
   beyond it. Derive higher entitlements from XP but do not spend or advertise
   them. Apply the same eligibility check to notices, counts, chooser and commit.
   Test L11 and L12 after reload both with and without a deferred L10 pick:
   allow the older pick, never an empty prompt, L12 choice or blocked encounter.
5. **Launch separately.** Require independent review, exact-head checks, a
   player-path smoke and release-owner go/no-go for the test cohort. Rehearse
   turning off new test starts while keeping the exact reader and rules needed
   to resume and finish already-issued opt-in runs, both at rest and mid-battle.
   Do not roll back to a build that cannot read those saves or silently move
   them to the L12+ offer set when later tiers ship. Preserve recovery/export if
   validation fails. Pause on save loss, incorrect offers or replay drift.
   Confirm testers can select and retain picks before resuming higher tiers.
   This plan authorizes no flag change or deployment; new ranked admission
   remains a separate decision.

### L2–10 offer policy

The isolated offer policy pins only the 30 qualified candidate IDs to
`class-feat-local-dungeon-l10-playtest-v1`. It gates the pending count,
oldest offer and pure choice together, so XP above level 10 cannot surface
a new offer or block a deferred L10 selection. It does not change XP,
the L20 cap, the general ledger, or any existing mode. No production
caller issues this policy yet. Composite selected combat catalogs,
tagged save/resume, app admission and rollback are separate increments.

The pure mixed-party projection turns each validated ledger into a recipe of
its selected action profiles, passives, starter replacements and compound
intents. Far Shot replaces High Shot rather than adding a second action.
The recipe can retain lower-tier selections alongside all three classes'
L10 choices. It is not an executable battle catalog, does not bind any
DEV witness scope, and has no app or save caller.

The separate playtest save codec describes the bytes for the existing Dungeon
slot; it creates no storage location and has no caller. It pins the first
cohort, policy, rules, each Optional Vault v7 encounter variant (including
regional terrain), items and selected-mechanic recipes, and
validates the current ordered ledger against the exact run and party. Ready,
reward and defeat round-trip; malformed and unsupported tagged bytes are
rejected without invoking the legacy reader. Active battles are deliberately
not accepted until a versioned executable catalog and exact replay/resume
proof are available. The later same-slot router must preserve rejected bytes
and must never treat a rejected tagged save as legacy or a fresh start.

The isolated executable proof derives a mixed catalog from one exact ready
checkpoint and its pinned authored encounter descriptor. The existing
mechanics accept a separate, exact-object scope for this proof, not a cloned
catalog and not a DEV Party grant. No app calls it; actual encounter entry,
persistence and active replay/resume still require independent proof.

## Compatibility and rollout boundary

1. Create an explicit new progression policy and separate legacy admission/projection **before** enabling the catalog. Existing active local/short-run games must continue with their old saves, learned actions, XP cap and legal commands. Preserve primary/backup bytes and recovery/export on read/validation failure; never "repair" by removing earned actions or auto-choosing replacements. New standing records, direct standalone starts and old ranked replays do not share a mutable global policy.
2. The current [dungeon envelopes](../../src/domain/dungeonSaveEnvelope.ts) derive identities from content/progression. The [ranked verifier](../../src/domain/rankedDungeonReplay.ts) also compares its *built* versions to the [v1/v2 pins](../../src/domain/rankedDungeonVersions.ts). Changing a version string alone cannot preserve the old simulation. Freeze/select compatible content, reducers, identity and checkpoint validation end to end; prove old inputs produce identical results. Version new saves and ranked input/capture/admission explicitly.
3. Record the earned-tier/hero/option decision, not UI navigation or client-computed stats. Both client and worker derive entitlement from prior verified history. Reject pick inputs with missing fields and future, duplicated, tampered or wrong-version picks atomically; allow intentionally deferred picks. Test old and new pending-finish outboxes, replay bounds, contention, backup/import and stale tabs using fixtures, never live scores.
4. Initially keep new rules opt-in for development/tests. Enable only the complete, verified set for the admitted ruleset (L2–10 for the first player test). New ranked admission is a separate release gate: API, client and worker must agree, leaderboards must not compare incompatible scores, old pins must continue verifying, and rollback must stop new starts without stranding active attempts. Required witnesses: resume and reload a legacy capped L5/600-XP fixture with its old actions and exact current HP; capped history contains no recoverable extra XP and earns no retroactive picks. In a new ruleset, defer a pick, reload, reopen it from Party, confirm once and use only the selected option. Check Magic Missile at L5/7/9/20 gives 3/4/5/5 with individual seeded damage order preserved. Do not deploy, modify infrastructure or submit live scores as implementation tests. If actual rollout evidence or approval is unavailable, leave new ranked admission off and report the gate.

## Issues, incremental PRs and acceptance

Create linked implementation issues when their prerequisites are ready. Every issue has more than one safe-to-merge increment; separate high-impact mechanics further rather than combining a class rewrite in one PR. Independent primitives remain unexposed until tested with a real consumer.

| Issue slice | PR sequence / dependency | Evidence before closing |
| --- | --- | --- |
| A. Rules and catalog contract | A1 this design; A2 separate inactive catalog schema, structural checks and test data. | Validate ten bands and distinct options per class as each catalog becomes complete; existing runtime/IDs unchanged. |
| B. Progression and storage (after A) | B1 pure XP/choice projection and legacy-policy selection; B2a tagged codec and compatibility fixtures; B2b isolated atomic choice transaction; B2c1 Dungeon writer seam; B2c2 separately tagged Dungeon snapshot and opt-in adapter; B2c3 short-run adapter. | Threshold neighbors, multi-level awards, cap/revival, no auto-learn; old bytes and new ledger round trips, stale writes and duplicate inputs. |
| C. Choice and inspection (after B) | C1 safe picker and sheet; C2 learned action/passive HUD and resume witnesses in the opt-in mode. | Use the focused unit and shared browser coverage above; keep active combat inspection read-only. |
| D/E/F. Fighter, Ranger, Mage (after A/B) | One issue per class. Deliver L2/4, 6/8 and 10 first. Pause for H1 before L12, 14/16 and 18/20. Split each band by pair, engine primitive or effect if needed; shared primitives land once, with an identified consumer. | Both options at every tier usable without any particular prior pick; preview and resolution agree. Representative high-level fixtures, seeded balance and old-mode regressions; reuse a legal HUD witness for changed browser behavior where policy calls for it. |
| G. Ranked replay (after B; qualification after D/E/F) | G1 lock legacy v1/v2 replay results and isolate old simulation; G2 new pinned choice inputs and worker checkpoints; G3 admission/capability, standings separation and rollback rehearsal, new routing off. | Old attempts, outboxes and archived scores stay valid; new choice ordering and exact hashes survive reload/worker continuation. No live score. |
| H. Release in stages | H1 first player test after C–F through L10 and compatibility checks. Then finish C–F through L20 and qualify fresh short-run and full Dungeon selection separately. H2 new ranked activation only after G and matched deployed verifier proof or release-owner coordination. | First-test gates above, then complete mode journeys and old-save fixtures; exact-head CI, peer review and policy-approved ranked rollout. |

Whenever implementation or review reveals a confirmed bug or a concrete enhancement outside this feature, search existing issues first. File each new finding separately with minimal reproducible evidence/expected vs. actual for bugs, or a concrete use case for enhancements; link the existing or new issue from the relevant feature work. Fix feature regressions in their originating PR, rather than treating a filed issue as resolution. Keep unrelated enhancements out of the PR, exclude sensitive material from public reports and use private reporting for any security-sensitive vulnerability.

For every increment use `Refs #<issue>` until its last acceptance criterion passes.
Follow [AGENTS.md](../../AGENTS.md) and the [verification policy](../verification-policy.md).
Open a draft if independent review or verification is outstanding; send the actual PR to a **separate reviewer** to review, fix and re-review each changed head until ready. Do not label or otherwise trigger early auto-merge, bypass branch protections or substitute an agent for a required maintainer approval. Merge the verified increment when permitted and rebase the next on merged main. Docs-only: check paths, links, tables and numerical claims. Gameplay changes: run focused unit/content, both type checks/builds and only the affected browser evidence required by the policy; save/engine changes also require the policy's lifecycle, old/new resume and exact-head replay checks. Record failures and limitations, and do not claim that a green fast PR check alone verifies all sixty options.

#### Ranger L8 Spike Growth: scoped mechanics

[Spike Growth (3.5e SRD)](https://www.d20srd.org/srd/spells/spikeGrowth.htm) is a
standard Ranger spell that damages creatures crossing spiked natural ground;
a Reflex save governs the slowdown, not the damage. The game limits the spell to
one action and use per encounter and keeps ordinary movement. Choose a visible
grass or grass-path center 1–4 cells away; the patch includes its walkable
vegetated cardinal neighbors. Empty patches are useful, but dry or bare maps may
offer no cast. It deals no immediate damage to occupants.

The patch lasts two initiative circuits, including the caster's slot if defeated.
Each voluntary entered tile charges a seeded 1d4 piercing packet to friend or foe;
the starting tile, standing still and forced pushes do not trigger it. A surviving
mover rolls one Dexterity save against DC 12 after all packets. On failure its next
own turn has half movement rounded down, with no additive slowdown or change to
the already validated path. Piercing traits and temporary HP apply per packet;
lethal damage stops the path and skips further draws, handing off to the next
living actor or ending the battle without a second recorded command.

The isolated dev battle board previews the cast's exact ground patch, then marks
the active tiles with thorns until they expire. Rail and radial controls warn
before casts and risky walks; risky moves must resolve separately from an
ability and cannot be undone, even when False Life absorbs the whole packet.
The read-only Danger view uses upcoming initiative (including expiration),
without predicting dice; it rules out routes a mover cannot possibly survive.
Barkskin and Spike Growth are both available at the tagged dev Party's
earned L8 slot, which may also spend an earlier unchosen option. Both profiles
and the preceding roster must remain supported at confirmation and under the
existing writer locks. Remount issues only the saved action, with its exact
checkpoint identity. Choice disclosure notes that dry terrain may leave Spike
Growth without a legal cast.

The floor-six checkpoint is still inspect-and-choose only once the first hero
reaches L8. A fresh seed 73 replay reaches Ranger L8 through normal wins and
confirms Barkskin through the actual Party picker; a focused floor-six victory
also earns and selects Spike Growth. The saved choices each run in detached,
tagged combat on vegetated test terrain. An actual post-L8 dungeon encounter
requires a separate bounded progression increment and is not certified here.

#### Mage L6 Fireball: scoped mechanics

The [3.5e SRD spell](https://www.d20srd.org/srd/spells/fireball.htm) is a
standard, instantaneous area fire spell with a Reflex save for half damage.
The game instead uses one cast per encounter, with a normal action and no loss
of movement. It aims at an unobstructed visible battlefield cell 1–5 tiles away.
The footprint expands at most two cardinal steps from that center through
nonopaque tiles. Walls and open air break the footprint; a diagonal cannot
leak through two blocked sides. The same marked cells and living occupants are
reported in preview, including any ally or the caster.

Roll one seeded 4d6 fire pool, then one Dexterity save per affected living unit
in stable ID order. DC 12 ties save; floor half damage for a successful save.
This is neither an attack roll nor Magic Missile: armor, Shield, physical
traits, critical hits and Mark do not modify it. False Life absorbs damage as
usual. All packets apply simultaneously for turn and outcome purposes, even if
the caster is defeated. A lethal caster advances to the next living turn in the
same command, or ends the battle; simultaneous defeat of the whole party and
all foes counts as a loss, just as the ordinary outcome rule specifies. There
is no early projectile impact, resistance system, object damage or terrain
change. Preview and cancellation consume no action or RNG.

Only a checkpoint-issued Fireball selection enables the board controls. The rail and radial menu preview the same clipped tiles and named
occupants as the command, including after a planned move. Every cast requires
explicit confirmation, even on empty ground. An ally or caster in the blast
adds a friendly-fire warning. Danger advances passive turns in initiative
order rather than rewinding an enemy into the round before the Mage cast.

A focused synthetic board check covered desktop keyboard review, Escape and
focus return, portrait and landscape touch cancellation, and the confirmed
burst matching the preview. `tests/fireball-targeting.spec.ts` now keeps that
check, with both control styles on Chromium and WebKit, for #406. The rules are
summarized in [signature abilities](../signature-abilities.md#mage-area-attack-fireball-406).
This is not a public start. Fireball alone did not open the Mage L6 slot.

#### Mage L6 Haste: scoped mechanics

The [3.5e SRD spell](https://www.d20srd.org/srd/spells/haste.htm) grants
speed and one extra weapon attack on a full attack, not an extra action.
Adapt it to one standard action once per encounter, retaining movement. Choose
self or one living ally within four cardinal steps and line of sight. No roll.
Starting at the recipient's next initiative slot, add two movement points
(before slow), +1 on attack rolls and +1 AC. Keep the bonuses through their
second turn and the intervening turns; expire on entry to their third turn.
No bonus to saves or damage. Caster defeat does not cancel a cast on an ally;
recipient defeat ends the bonus, and the cast stays spent until battle end.

On each affected turn a basic attack with movement unspent leaves a choice:
move normally, wait, or explicitly spend movement on one more basic attack
against any legal target. A miss still counts. A plain repeated command never
trades movement. The extra attack cannot trigger Cleave. Moving first, casting,
using an item, or using any special does not grant this choice. The ordinary
action stays spent in all cases.

The mechanics first ran in a synthetic checkpoint-only witness, before the
board controls and whole-pair qualification.

Scoped board controls reuse the same ally/self preview and allow Haste after a
legal planned move. The battle HUD names the recipient and announces when the
effect is waiting, on its first or second turn, expired, or ended by defeat.
After a qualifying basic attack, the rail offers a separate Haste strike
action (H). In the radial, the normally spent Special slot offers Haste
strike for a legal enemy; a normal attack remains unavailable and the strike
is never the default gesture. Both routes ask for explicit confirmation that
movement is lost even on a miss. Closing that confirmation, including with
Escape, leaves the movement option intact.


#### Mage L6: whole-pair qualification in tagged development

The earned local Party slot offers Fireball, Haste and still-available
earlier options. Both spells and the preceding roster must qualify before
any choice, including a carry-forward, and are rechecked under both writer
locks. A single choice spends the slot. Remount retains the older choices
and only the selected spell. Tagged combat uses the exact issued catalog;
neither single-spell prototype bypass is needed.

A fresh seed 73 witness replayed 14 legal victories from XP zero, matching
every prior checkpoint digest through 880 Mage XP and 31 HP on floor four.
In two independent copies of that journey, the real Party saved and
remounted Fireball or Haste. Each spell was cast from the board controls in
the next legal encounter, which settled at 910 Mage XP with the pick intact.
Haste's optional movement trade is covered separately by its focused engine
and board tests; it was not used in the fresh run. The shorter permanent
choice tests use staged L6 checkpoints but finish genuine tagged victories.

The tagged six-floor/first-L8 boundary stays unchanged. Legacy, untagged,
short-run, ranked and public admissions are unchanged; Mage L8 is not open.

#### Mage L8: Ice Storm rules only (#744)

[Ice Storm](https://www.d20srd.org/srd/spells/iceStorm.htm) is a fourth-rank
Wizard spell. Our adaptation trades Fireball's larger area for a no-save
burst and one round of difficult terrain. Once per encounter, spend the
standard action without spending or restoring movement. Aim 1–5 cardinal
steps away with line of sight. The center can be occupied. Solid sight
blockers and void cannot be centers and are omitted from the four adjacent
cardinal tiles. Spacing, cover and avoiding the affected tiles matter.

Roll one seeded pool, even on empty ground. The first three d6 are
bludgeoning, the last two cold. Modify only the physical part for each
target's damage traits before combining for temporary HP and normal HP.
All living occupants, including allies and caster, are hit in ID order;
caster defeat does not cancel later hits. No further damage on movement.
Entering each affected tile doubles the normal step cost including ascent,
not the movement budget, through the instant before the caster's next
initiative slot, even if skipped. Leaving for unaffected ground is normal.
Expiry does not refund the cast.

This increment tests pure rules only. Next: bind a learned synthetic profile,
validate and replay commands, settle hits and expiry, and route voluntary
movement through the entry cost. Then add board targeting, friendly-fire
warnings, impact and duration cues. Keep the earned L8 picker closed until
Solid Fog has separate approval and implementation, and both choices pass
the tagged Party, persistence, reload and encounter checks. No change to
public, legacy, short-run or ranked play.

The synthetic runtime increment permits only an exact local, earned L8
Ice Storm ledger in the explicit witness projection. The ordinary roster and
picker still reject that tier. Live commands, move previews, enemy reach
and replay share the same entry cost and expiry calculation. A terminal
outcome clears the terrain; a defeated caster does not, and the expiry
emits once as initiative crosses that slot. No board control, badge,
animation or player-facing admission is added here.

The witness board increment supports rail and radial ground selection, with
the same preview after a legal planned move. Confirm the clipped footprint
even on an empty tile, and name every affected living unit with ally, enemy
or caster attribution. The resolved cross flashes once (stationary with
reduced motion) while normal damage and defeat labels show actual outcomes.
Marked icy tiles remain until exact expiry; the tile inspector and board
legend explain the doubled entry cost and the combat log announces expiry.
No new runtime route issues the witness; Mage L8 is still closed to players.

#### Mage L8: Solid Fog rules only (#744)

[Solid Fog](https://www.d20srd.org/srd/spells/solidFog.htm) is a fourth-rank
Wizard spell that obscures sight and greatly slows movement. The adaptation
uses a stationary cardinal cross like Ice Storm: cast on visible ground
1–5 tiles away and clip out walls and void. Occupants do not bar the center.
Spend one standard action and the single encounter use, without changing
the move budget. The cast and cloud deal no damage, require no save, and
draw no dice.

Both sides pay double the existing edge cost (including ascent) when they
enter fog, even if starting inside it. Exiting onto clear ground is normal.
Overlapping ice and fog double the edge once, not twice. Fog blocks sight
for both sides beyond cardinal adjacency whenever either endpoint or a
sampled tile on the existing sight trace touches the cloud. Check fog
symmetrically; ordinary terrain sight is unchanged. Adjacent and self
targeting bypass only fog. No attack penalties, ray exception, wind rules,
or flight mechanics. Step clear of the cloud or close to cardinal adjacency
to regain sight where the base terrain allows it.

The cloud lasts until the caster's slot two initiative rounds later, even
if skipped, or battle end. Expiry doesn't refund the cast. This increment
contains only tested rules. Next wire the synthetic learned action, battle
state, deterministic replay, and shared LOS/movement (resolution, AI and
forecasts). Then add distinct board targeting, scope and expiry feedback.
Before opening the Mage L8 earned slot in tagged dev, independently earn,
pick, reload, cast, settle, and persist both Ice Storm and Solid Fog on
legal fresh journeys. Legacy, public, ranked, and short-run admission keep
their current behavior.

The synthetic action/state increment issues Solid Fog only for an exact
local checkpoint containing the earned choice through the explicit witness
projection. Dispatch keeps HP, RNG and room geometry unchanged and records
the cast footprint. The cast survives defeat, expires once as initiative
crosses the second slot, and is cleared on battle end. The action can be
replayed from the scoped initial snapshot. The targeting and movement effects
are intentionally **not active yet**: the next runtime increment must wire
them through every common engine path before the board can expose the action.
Ordinary roster/picker admission is unchanged.

The synthetic effects increment applies the existing cast's footprint to
battle LOS, movement, previewed plans, hover reach, and enemy planning and
forecasts. It uses the same active-round decision for direct and projected
positions; map-only LOS and terrain validation are unchanged. Voluntary
entry doubles the edge once, even for uphill or overlapping ice and fog;
reverse enemy pursuit still charges the forward destination. No active fog
means the usual reach and shot behavior. No board action is exposed in this
increment; visible scope and expiry cues are the next slice.

The witness board increment uses the same ground selection and confirmed
preview on rail, radial and planned moves. The preview names every clipped
tile and explains the two-sided sight and movement effects without suggesting
damage or a save. Stationary horizontal fog bands contrast with Ice Storm
crystals and Spike Growth thorns. The tile inspector explains costs, the
legend counts caster initiative slots to expiry, and the log announces expiry.
The stationary marker works the same with reduced motion; no damage-style
flash or screen motion is added. This change issues no new witness or mode
admission, and does not qualify the earned Mage L8 pair.

#### Mage L8: earned Party selection witness (#744)

In two isolated seed 73 replays, start with revision-zero XP and earn 23
legal victories across six floors. Each battle's accepted player transcript
is replayed by the tagged provider with deterministic enemies and exact
checkpoint digests. The final resting checkpoint is revision 28, with the
Mage at 1,400 XP and 39 HP. Use the real Party to spend the deferred L6
pick on Haste, then select either Ice Storm or Solid Fog at the newly
visible L8 slot. Each branch commits one choice under both locks, retains
Shield, False Life and Haste, and remounts the exact saved bytes with only
the selected L8 action on the sheet.

This is an **earned pick-and-reload witness**, not a post-pick combat
qualification. The tagged encounter owner intentionally stops entry at
1,320 XP and never descends beyond floor six; the seed's L8 checkpoint is
past those entry bounds. Ordinary combat projection still rejects either
new ledger. The prior synthetic command, board and expiration witnesses
remain separate evidence. Before advancing the release, consider a
separately reviewed one-battle dev-only checkpoint after L8: bind entry to
the earned revision and one selected spell, permit at most one new legal
contact, validate AI, cast and settlement using tagged replay, and keep the
normal save schema, ordinary/public/ranked/short admissions and level
thresholds unchanged. Do not count a synthetic grant or loosen the global
bounds to stand in for that evidence.

The detached cast verification uses the exact revision-30 checkpoint read
after the Party remount in each seed 73 branch. An explicitly test-only
wrapper delegates to the same roster, equipment and catalog projection as
an encounter, with no save, URL, provider or gameplay call site. Its arena
is separately authored and uses battle seed 19. The unselected spell is
absent. The board confirms the exact wall-clipped cross and the engine
replays it; Ice Storm damages the Ranger, Mage, and the near enemy and
leaves the expected one-round terrain. Solid Fog deals no damage, consumes
no RNG, obstructs both sight directions beyond adjacency, and marks the
terrain for exactly two caster slots. Both double entry cost and emit the
exact expiry footprint. No primary or backup bytes change in this detached
phase. The ordinary projection and the real encounter provider still
reject these post-cap checkpoints. This confirms casts from actual earned,
reloaded picks on test terrain, **not** a natural subsequent victory or
permission to open the existing cap.

#### Fighter L10: Improved Critical mechanics only (#740)

[Improved Critical](https://www.d20srd.org/srd/feats.htm#improvedCritical)
doubles the threat range for one trained weapon and does not stack with
other expansions. Tactics Guru keeps the existing single attack roll rather
than introducing tabletop's separate [confirmation roll](https://www.d20srd.org/srd/combat/actionsInCombat.htm#criticalHits).
A natural 19 is critical only if the total meets AC; natural 20 remains an
automatic critical and natural 1 still misses. The same multiplier and
damage packet apply without another RNG draw. Weapon Specialization still
adds its existing damage bonus, not another threat expansion.

The scoped passive applies to the Fighter's actual sword Basic Attack,
Guarded Strike and Power Attack, including a legal Cleave or Haste follow-up
using those weapons. It does not grant an extra strike or alter the conditions
for those actions. Shields, bash, trip, ranged attacks and spells don't
benefit. The first synthetic learned-checkpoint witness checks attack and
replay; the ordinary Fighter L10 pair, feedback review and natural L10
continuation remain gated. Spring Attack is not changed.

#### Fighter L10: Spring Attack plan only (#740)

[Spring Attack](https://www.d20srd.org/srd/feats.htm#springAttack) splits
movement around a melee attack within one speed budget. In Tactics Guru,
once per encounter, the Fighter must move at least one cardinal step,
make one legal cardinal Basic Attack with the sword, and retreat at least
one cardinal step. Both legs share the movement budget after current speed
effects, including terrain and ascent costs. The move and standard action
are spent even on a miss. No extra Cleave or Haste strike, damage bonus,
attacks of opportunity, or new armor rules. The ordinary Basic Attack is
still available when no valid retreat exists.

This first increment checks pure previews only. Both route legs use the
ordinary deterministic move validator. A retreat may return to the initial
tile but cannot depend on killing the target to free a tile. A leg that
would enter damaging Spike Growth is unavailable until ordered hazard
resolution is reviewed; the user can select another approach or retreat.
No accepted command, turn/use marker, picker, or player rollout is added.
Next: an atomic learned, scoped action and deterministic replay, then
accessible board review of both routes. Keep the tier closed until the
whole pair and natural L10 journey qualify.

The separate synthetic execution witness issues an exact learned permit and
only then accepts the compound intent. One accepted command commits the two
validated moves and one sword roll; a miss still retreats and spends both
budgets plus the encounter use. A lethal final strike leaves the planned
retreat in the transcript before battle end. The Basic Attack uses normal
attack math and damage without creating a Cleave or Haste follow-up. If
either leg is unavailable or dangerous, nothing is spent or rolled.
The board controls, real earned tier and natural journey are still gated.

The first witness UI provides a Spring Attack review button in both control
skins. Choose approach, target and retreat in order with native selectors.
Review the exact paths and final tile, plus movement cost out of the shared
budget. Cancellation never prepares or spends the command. The once-used
button is unavailable for the rest of the encounter; Basic Attack retains
its normal controls. Playback shows the approach, the single sword result, then the retreat.
Reduced motion or interruption snaps to the accepted final board; the
combat log records both movements in order in every case.
No change to who can earn the feat or enter a real run.


#### Ranger L10: Cure Light Wounds mechanics only (#721)

The [3.5e SRD spell](https://www.d20srd.org/srd/spells/cureLightWounds.htm)
provides touch healing; a level-10 Ranger's caster level is five. The scoped
version heals 1d8 + 5 ordinary HP, up to the recipient's max HP. Once per
encounter, a Ranger may use their action on themself or a wounded living
cardinally adjacent ally in sight and retain unused movement. It never revives,
creates temporary HP, heals outside a fight, or targets hostile creatures.
Only the selected synthetic fixture can cast it. Preview uses no RNG; one
accepted cast records its actual heal and spends one die. The synthetic rail
and radial controls show eligible direct or planned targets, a capped heal
range, remaining use, and the actual HP gained on the recipient. Reduced
motion keeps the readable, stationary heal label. Far Shot and the earned
pair are separate; normal Party,
ranked, short and live admission remain unchanged.


#### Ranger L10: Far Shot scoped range (#721)

The [3.5e SRD feat](https://www.d20srd.org/srd/feats.htm#farShot) extends bow
range. Here it extends only the Ranger’s existing High Shot from 2–5 to 2–6
tiles; it does not add an action or change accuracy, damage, sight, Manyshot,
Rapid Shot, marking, or control. Point Blank Shot is not a prerequisite; its
usual close bonus still works if already learned. Only the exact selected
synthetic catalog can use the wider profile. Earned Party selection and
post-pick combat, presentation, and player rollout are separate increments.

#### Mage L10: Cone of Cold rules prototype

A standard action once per encounter, preserving any unused movement. Aim in
one cardinal direction from the Mage: one, three, then five tiles in the next
three rows. A blocked first tile stops the cone; the second-row center gates
the far center and each open shoulder gates the matching two far side tiles.
Walls, void and map edges clip the footprint; height and occupants do not
block it. It can hit living allies and enemies, not the casting Mage.

Roll one shared 6d6 cold pool, then one d20 + Dexterity Reflex save per living
target in unit-ID order. The proposed DC is 13 (Fireball uses 12); meeting DC
halves damage, rounded down, before normal temporary HP absorption. No slow,
persistent area, or repeat damage. The pure rules slice does not issue a
battle command, catalog, UI entry, or earned choice.

Next: issue this spell in an isolated dev battle, with separate direction and
ally-warning previews plus truthful damage/motion feedback. Keep Dimension Door
as a separate increment: self only, once per encounter, standard action to a
visible empty walkable tile within four tiles; crossing gaps and enemies is
allowed, but line of sight and landing restrictions still apply. It ends the
Mage's turn, with no follow-up cast and no allied transport. Only qualify the
Mage pair once each is separately earned, selected, reloaded, and exercised in
a lawful subsequent dev encounter. No ordinary/ranked/short or player rollout
in the rules slice.

### C2b synthetic ranked finish settlement

In an isolated fixture database, pass the frozen replay from `readIssuedFinish`
to [submitIssuedFeatFinish](../../src/server/leaderboard/issuedFeatFinish.ts).
Only the first server receipt must precede `finishBy`. Retry the same bytes
to recover the receipt. The local defeat timestamp cannot extend that window.

`processIssuedFeatFinish` leases one job for this board and replays the opening
victory, Second Wind choice and terminal defeat at the stored receipt time.
A lost lease permits full replay after 60 seconds. Pending evidence expires
after seven days. The queue commits the terminal receipt, attempt closure and
one immutable score per verified run together. This grants no additional XP,
items or currency. [Local tests](../../tests/unit/issuedFeatFinish.test.ts)
cover rollback and restart through the personal Records projection.

Keep these entry points out of live admission, upload and worker dispatch.
A separate increment must connect the outbox to a fixture transport and
exercise receipt recovery through the client before considering rollout.

### C2c local client receipt recovery

Run `npm run test:unit -- tests/unit/issuedFeatFinish.test.ts`. The fixture
connects a fresh `RankedDungeonCapture` to the isolated SQLite queue through
`connectIssuedFinishTestOnly`. It exercises `flushFinishes`, `finishStatuses`
and the ordinary `PlayerAccount.rankedDungeonFinish` method with an in-memory
request substitute. No HTTP, authentication, enrollment or picker is enabled.

Only a committed defeat enters this fixture outbox. Save repair stays with
`recoverIssuedFinish`. The journal and commit remain byte-identical. Local
receipt state is stored separately by namespace, owner, run and journal hash.
Until acceptance is known, retry the frozen POST even after the cutoff.
A lost reply can hide a timely receipt. Once pending is acknowledged, poll
by GET only. The ordinary seven-day client age limit also switches to lookup
only. A terminal receipt stops retries across reloads. Neither receipt path
changes the party, inventory or currency.

The ordinary worker skips this reserved board. The fixture worker claims only
this board. Keep the fixture transport isolated. Before live qualification,
address retained local evidence and the cost of revalidating the two encounters
when reading status, then qualify authenticated transport and worker dispatch.
