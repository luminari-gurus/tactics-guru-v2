# Dungeon floors

**Dungeon tutorial** on the main menu or in a saved Dungeon opens a separate
practice save (`?game=dungeon&tutorial=1`). Scouts have secured one marker.
Follow the eastward approach to Normal, collect the Healing Draught, then
defeat the Guardian and take the stairs. Markers stay put in practice.
Return through Dungeon tutorial to resume or restart; New Game and Continue
still use the regular save. Practice never enters ranked play or device records.

Source audit: `b343ab02ae033a57f8c5f613f07883764f0752c0`, extended by qualified Shaman source `f4616ae301da4be133455334d4c2b38e3583c8f7`. Current save/reward compatibility and growing-floor integration are tracked in [PR #279](https://github.com/luminari-gurus/tactics-guru-v2/pull/279), including source-specific qualification and retained failures. Historical evidence retains its original revision and test limits.

Issue #159 supplies the encounter foundation in `content/dungeonEncounters.ts` and `domain/dungeonEncounters.ts`, integrated with durable dungeon floors. [Hero progression](hero-progression.md) adds level/XP/HP carryover and versioned saves. The catalog admits existing Forest Ruins (with one dungeon-only access step at 4,2), Woodland Crossing, Ruined Approach and generated Desert rosters, including a goblin guardian. Every pairing passes the existing reachability/survivor/fallback checks. The original standalone and short-run maps remain unchanged. The summary shows the saved biome and depth, and the battle heading also shows the encounter kind. Undiscovered POIs remain hidden. Exploration uses existing Forest/Desert treatment; prior games retain Grassland. Missing or failed legacy artwork uses Simple fallback, including Desert's currently unavailable legacy art.

The new policy `dungeon-encounters-v1` seed-selects Forest/Desert first, then alternates by depth. Slots are normal, equally weighted elite/vault, then boss. Versioned biome/kind/map/composition streams use stable sorted IDs and do not consume existing battle/reward/terrain/exploration RNG. Guardian means full-roster victory, with no named-boss abilities or extra loot. `enemy-depth-v1` projects baseline enemy HP/power/accuracy/AC: nearest rounding (half toward positive infinity) of baseline × `(depth+9)/10`, clamped to current bounds; vault then rounds × `6/5` and clamps again. Elite and boss have no extra multiplier. Zero remains zero and signed accuracy saturates at its lower bound. Maximum safe-integer depths saturate before multiplication. Enemy scaling does not modify heroes. Hero HP and Mage caster level follow [hero progression](hero-progression.md); non-HP class stats, movement and resources retain their baselines. Repeated projection always starts from the immutable baseline; it never scales saved damage or a previous projection. Visited floors keep their saved scaling policy. The original party-scaled encounters use `enemy-party-v1`: each cleared floor supplies a surviving hero at least 175 XP (normal, elite and boss). At the entrance to floors one through five the expected levels are one through five. Enemy HP and power grow 10% per expected level above one, with the existing vault modifier. Accuracy and armor class stay at their authored values because hero leveling does not raise those stats. After the hero level cap, power stops growing. Only HP continues to increase, tapering toward an extra 20% of base HP with half that allowance reached four floors after the cap. Projected enemy HP and power also reflect the starting party: 25% is fixed and each living hero supplies up to 25% more, half for being present and half proportional to their remaining HP. A healthy trio faces the full projection. The starting party stays fixed during combat and resume. Fresh encounters use `enemy-party-v2`. Beyond the floor where guaranteed XP reaches the last configured hero threshold, extra HP is base HP × 0.1 × log₂(1 + extra floors / 4), rounded to the nearest integer. This grows without a late-game ceiling while preserving the damage and party-health rules. Adding an XP threshold automatically moves the transition. Whole-number rounding can give adjacent depths the same stats.

Current contract: issues #155, #157, #158 and #159. The continuation plan and QA reports distinguish pure/domain proof from browser route acceptance and identify tested revisions.

#166 adds `forest_ruins_shaman_v1` only to the dungeon Forest Ruins choice. Spawn 6
becomes a Goblin Shaman at the same coordinates; other IDs/coordinates and the
existing dungeon access step remain unchanged. The dungeon-local map carries that
same roster to satisfy authored battlefield admission. Canonical standalone,
authored-run and generated Desert rosters remain unchanged. Map/biome selection
streams and scaling arithmetic are preserved; the encounter catalog identity
changes deliberately. Shaman power affects Hex DC after ordinary depth projection.

Start or continue saved dungeons through the main menu at the configured base root (`/?game=dungeon`, or `/prototype/?game=dungeon`). Direct `/dungeon`, `/battle`, `/run` and `/map` are isolated testing entries; they never inspect, hydrate or change saved games. Testing dungeons support normal exploration, encounters and stairs in memory, with a fresh layout on restart/reload and no save recovery or unsaved-departure prompt. The durable behavior below applies to menu play. Existing direct-route bookmarks now enter testing; return to menu Continue to recover their existing saves. No slot or format is migrated.

Each fresh floor saves three selected encounters, including source/roster, map/composition/pool IDs, biome, kind, guardian reference, scaling depth/policy and resolved battlefield hash. Resume validates these facts against their versioned definitions without drawing a new selection. The same projected catalog supplies initial HP, inspection, preview, AI, resolution and replay. Active saves retain damage. New-format games using the legacy opponent policy keep fixed opponents and unscaled enemy stats, including on unvisited floors. Pre-progression saves require recovery/export and their originating build. Exploration geometry, stairs and POIs remain independent of battle selection. The first floor uses the existing 20×20 Rooms layout; new deeper floors grow by four cells per side to 36×36 on floor five, then by one row per depth (36×37, 36×38, and so on), using a deterministic sector graph or Arena profile selected from the floor seed. Previously visited floors, including square 36×36 floors below depth five, retain their saved geometry. New descriptors retain size and profile identity; unknown or inconsistent versions are rejected. A previous build cannot necessarily read newly generated floor descriptors. Further content expansion remains #170.

Legacy fixed-policy floor plans may defer their derived battlefield with `battlefield: null`: formats 1/2 never stored per-slot battlefield geometry. Normalization retains fixed source/roster/depth facts and resolves the deterministic map only at battle entry, avoiding three full graph validations per historical floor. Active battle geometry and RNG still validate exactly. Existing format-3 legacy plans with full descriptors remain supported and validated; new-policy plans always require their resolved battlefield facts. Save identities, byte/floor limits, read-only inspection and raw-backup preservation remain unchanged.

Cold format-3 reads validate all saved selection/source identities, then fully verify only the current floor's battlefield geometry. Historical hashes remain saved exactly; switching to a historical floor verifies those hashes before travel can be saved or published. A bad historical geometry hash therefore blocks that travel without changing the current floor or durable save. This removes cold-start graph work proportional to history and keeps the admission cache at a bounded 128-entry working set. Descriptor shapes, source/map IDs and layout seeds still reject immediately on every floor.

Attempt a cardinal step onto an uncleared encounter marker to review that fight. Confirm starts the selected encounter. Cancel or Escape returns to exploration on the same tile. Encounters may be cleared in any order. Battle starts before the party moves: the accepted state keeps the origin, the enemy's actual contact cell and its encounter slot. Entering battle does not visit or reveal the destination, increment exploration move counts, or advance enemies. The party stays at that origin through victory or defeat. A cleared marker never relaunches. An explicit Enter encounter control remains available for a legacy save whose party is already on an available encounter cell; that path preserves the occupied-cell state without inventing an earlier origin. Each new victory generates one seeded item, quantity one, on the defeated enemy’s actual contact cell. XP, encounter completion and the third-victory descent unlock are awarded immediately; collecting loot is optional. The party returns to exploration at the origin with no reward picker or claim/decline gate. Auto-collect loot defaults on and may complete that single interrupted step after the return presentation; turning it off leaves the party at the origin until normal input. Previously saved floors that were already cleared remain ready for descent. A party wipe ends the dungeon. Start new dungeon requires confirmation and replaces only the dungeon namespace. It restores the full starting party and empty inventory. A cancelled choice does nothing.

Auto-collect loot is an accessible checkbox in main-menu Settings. Its description
is: “After victory, automatically move onto the defeated enemy's square and collect
its loot.” The independent `tactics-guru:auto-collect-loot` preference stores `on`
or `off` across runs; absent or unrecognized values default on. If browser storage
refuses the write, the choice applies for the current visit and Settings explains
that limit. Changing the preference affects subsequent victories and never moves
the party, sweeps existing piles, or changes another preference.

A newly accepted origin/contact victory can capture one transient intent. After
the battle return presentation finishes, active exploration shows the original
position and ground loot for 400 milliseconds before attempting that step. The
intent is never encoded in the save and cannot be reconstructed by loading,
rendering, changing Settings or restoring visibility. An existing active battle
resumed before its real victory can earn a new intent normally; restoring an
already finished battle or ready ground-loot state cannot.

Immediately before committing, inside the exclusive save boundary, automatic
collection rechecks the dungeon ID, depth, revision, original party position,
adjacent destination, cleared encounter slot, exact remaining loot identity,
capacity and active interaction state. A live encounter, blocked or stale target,
failed victory save, or available stair cancels the automatic step without
redirecting the party. If nothing fits, the party remains at the origin with
brief capacity feedback. If anything fits, the ordinary movement/pickup reducer
collects eligible contents, records one ordinary move, runs the usual enemy
update once, and saves the accepted transition; the exact remainder stays on
the ground. Once all roaming encounters are cleared, that ordinary enemy update is a
no-op, just as it is for a manual step.

Fresh movement, preparation or other exploration input cancels pending automatic
movement. Recovery, restart, navigation, hidden documents, scene disposal and
incompatible dialogs also invalidate it, including while it waits for a save
lock. Held or queued combat input cannot resume a route. Outcome cutscenes own
the return callback, so completion, Skip, disabled scenes and reduced-motion
bypass all reach the same single scheduling boundary. Hiding the page cancels
an intent; becoming visible does not recreate it. A reload before the step
restores the saved origin and pile, while a reload afterward restores the one
accepted pickup without repeating it.

Ascend is unavailable on floor 1. Travel is unavailable during a battle or an older saved pending reward choice. Descend requires all three required encounters to be cleared; ordinary ground loot does not block it. Moving onto an available matching stair automatically ascends or descends in the same accepted movement revision; no separate activation is required. Arrival, rendering and restoring a saved position on stairs never trigger travel. Move off and back onto the stair to travel again; remote stair requests are rejected. Travel retains the departing position and enters the retained position on the destination floor (new floors start upstairs). Revisit restores geometry, position, revealed/visited cells, POIs, completion, stair state and each remaining or depleted loot record, and cannot restart cleared encounters or grant rewards again. Party HP, defeated heroes, inventory and equipment carry through travel. New encounters reset battle-local movement/actions/Guarded state; reload preserves the accepted active battle instead. Equipment is projected once from the immutable base catalog. Healing Draught can heal a living hero during preparation or as an ordinary hero action in an active battle; it cannot revive a defeated hero. Revive Kit is a preparation action for a fallen hero while the dungeon remains active, and cannot undo a final party wipe.

New ordinary local dungeons use `dungeon-encounters-v11`. The Mage starts with **13 armor class** instead of 11 and still has 11 HP. A Warding Charm brings the Mage to 14 armor class. The scoped feat mode and ranked v2 and v3 use v7; ranked v1 uses v6. The tutorial keeps its fixed v1 encounters. Existing saves keep the policy they were created with.

The unpublished ranked v3 ruleset adds seeded material drops and gathering nodes to v2, without victory recovery. Materials stay on the ground. Workshops and recipes are tracked separately.

### Workshops

On some floors of a new signed-out Dungeon, **W** marks a workshop. Stand on it and choose **Craft at workshop**. Confirming spends all the listed materials, even on a weaker result. Make space for either outcome first.

| Recipe | Leather Scrap | Arcane Dust | Success | Fallback |
| --- | ---: | ---: | --- | --- |
| Healing Draught | 2 | 1 | 70% for two draughts | One draught |
| Warding Charm | 4 | 2 | 50% for a Rare charm | Common charm |

Draughts and Common charms last for this run. A Rare charm you keep goes to the stash when the run ends. If delivery is interrupted, continue the same run before starting a new game or signing in. Continue or reopening the workshop checks your paid orders without charging again. Clear space first if your pack is full. End Run checks the local account for paid orders. If the account is unavailable or you have signed in, return signed out on this device to complete that check.

### Material shops

A new saved, signed-out journey can have one merchant per floor. Look for
**S** on revealed ground. Walk onto the tile and choose **Trade at shop**.
Choose a material, review the price and balance, then confirm or cancel.
Selling one common, uncommon or rare material yields 1, 2 or 4 silver
respectively. Buying costs twice the selling price. Each stack holds up to
99. Materials and silver stay with the account after the journey ends.

Only a confirmed exchange changes the account. A changed balance or stale save
requires a fresh offer. If confirmation fails, check the balance before trading
again. Earlier dungeons keep their original floor rules. Testing routes and the
tutorial cannot trade. See [ranked support and rollback](ongoing-projects/issue-897-shops.md)
for the separate, unpublished ranked contract.

### Loot by encounter

In new local dungeons, each victory drops one item with odds set by the encounter kind (#174):

| Encounter | Healing Draught | Revive Kit | Equipment |
| --- | --- | --- | --- |
| Normal | 50% | 10% | 40% |
| Elite | 30% | 20% | 50% |
| Vault | 0% | 30% | 70% |
| Guardian | 20% | 40% | 40% |

Dungeons started before this change, feat dungeons and ranked dungeons give all four items equal odds. The save reader recalculates each drop, so changing a number in `src/content/dungeonLootTiers.ts` needs a new table version.

### Class gear

Each hero can wear one weapon, one armor and one charm (#173). An equipment drop is one of the two charms any hero can wear or one of these nine class items, all equally likely:

| Hero | Weapon | Armor | Charm |
| --- | --- | --- | --- |
| Fighter | Training Blade (+1 power), Iron Sword (+2 power) | Padded Cuirass (+1 armor class) | Whetstone (+1 power) |
| Ranger | Practice Bow (+1 accuracy) | Leather Jerkin (+1 armor class) | Trail Kit (+1 movement) |
| Mage | Apprentice Focus (+1 power) | Traveling Garb (+2 max HP) | – |

Putting on Traveling Garb does not heal. Taking it off can lower current HP. A hero's saved `maxHp` includes the bonus, and the save reader checks it against the worn equipment. Changing `classGearCatalog` needs a new class gear version. Dungeons started before class gear, feat dungeons and ranked dungeons drop only the original items.

### Class stats

In new local dungeons, heroes gain accuracy and Will as they level (#185). [Class stat progression](class-stat-progression.md) has the table and its sources. Dungeons started before this feature, feat dungeons, ranked dungeons and the tutorial keep level 1 accuracy and Will.

### Guardian blessings

Each guardian beaten in a new local dungeon lets the party take one blessing (#174). It costs one consumable, or one piece of equipment nobody is wearing. The offer stays open between fights until it is used.

| Blessing | Effect |
| --- | --- |
| Field Medicine | Restore every hero to full HP now, including defeated heroes. Offered only when someone is hurt. |
| Blessing of Aim | +1 accuracy for every hero |
| Blessing of Warding | +1 armor class for every hero |

Each blessing can be taken once per run. Dungeons started before this feature, feat dungeons, ranked dungeons and the tutorial have no blessings.

### Scouting, caches and traps

Each floor of a new local dungeon hides up to one item cache and up to two traps (#175). They sit on open tiles away from stairs and starting encounters. Their random stream is separate from maps, battles and loot.

- **Finding them:** the party notices a site when it stands next to it. **Scout floor** shows every site on the current floor. It is free, works once per floor and does not move enemies.
- **Markers:** `■` is a cache, `▲` is an armed trap and `✓` is a finished site. The scouting notes beside the party list what is known on this floor.
- **Caches:** stepping on one collects its item: a Healing Draught, a Revive Kit, a Warding Charm or an Aiming Charm. An item that does not fit stays until there is room.
- **Disarming:** a living Ranger can try to disarm a trap directly next to the party. A d20 roll of 7 or more succeeds. The roll is fixed for each trap, so reloading cannot change it.
- **Setting one off:** a failed try, or stepping on an armed trap, costs each living hero 2 HP but leaves at least 1. The game asks before stepping onto a known trap, and automatic loot pickup never does.

A trap is finished after one try. Changing where sites appear, what caches hold or how rolls work needs a new `exploration-sites` version. Dungeons started before this feature, feat dungeons, ranked dungeons and the tutorial have no sites.

### Enemy lessons

New local dungeons let a hero learn a tactic from an enemy group the party has beaten (#641). The lesson button appears beside the party between fights. One Fighter or Ranger can learn each lesson, and keeps it for the rest of that dungeon only.

| Lesson | Beat first | Effect |
| --- | --- | --- |
| Formation Fighting | Hobgoblin formation | +1 accuracy while a living ally is on an adjacent tile |
| Exploit Opening | Goblin Shaman ruins | +1 accuracy against a Taunted, Pinned or Snared enemy |

Dungeons started before this feature, feat dungeons, ranked dungeons and the tutorial have no lessons.

Quarry spike beds and Ember Wastes lava fords remain available from v10 onward. To roll back, in `src/domain/dungeonEncounters.ts`, set `CURRENT_DUNGEON_ENCOUNTER_POLICY` to `HAZARD_ENCOUNTER_POLICY` (v10) to undo only the armor change. The v9 policy also removes hazards, and v8 removes the alternate Quarry patrol. Keep the newer readers and battle rules. An older build cannot resume saves created under a newer policy.

In policies v7–v11, the normal encounter, elite and guardian unlock descent. On seeds and depths that previously selected a vault, a stationary fourth marker offers an optional battle through the same entry confirmation. It awards the existing vault XP and one seeded ground item on victory. A skipped vault remains available on a return trip. The saved policy and cleared slots preserve the encounter rules and rewards across reload. Older dungeons and ranked v1 replays retain their original policy for their full run. The leaderboard keeps results separate by ruleset.

In newly started local dungeons, each fallen hero revives at **1 HP** after a win. A fallen hero earns no XP for that encounter. Living heroes gain XP first, then recover one quarter of their missing HP, rounded up, after any level-up heal. For example, a Ranger who finishes at 5 of 17 HP without leveling up enters the next fight at 8 HP. The victory notice names each hero who revived or recovered health. The Party shows their saved HP, which carries through Continue and into the next battle. A full party wipe ends the run.

Earlier local saves keep their original recovery rule. Under survivor-only recovery, fallen heroes still need a Revive Kit. Ranked v1 and v2 carry battle HP forward as played, including when a ranked journey continues locally after abandonment. A fresh local journey started after a failed ranked start uses the new rule.

Exploration and save recovery render before the battle engine is loaded. Entering or resuming an encounter locks repeated entry while its engine loads. Recovery, restart, visibility and page disposal prevent a late load from reviving an abandoned encounter; a failed load retains the saved encounter and offers recovery or reload. A loaded engine is reused for later encounters in the same page.

Exploration uses a single cardinal step per arrow or WASD press while exploration is active, adjacent-cell pointer/touch activation, or a labeled direction button (at least 44×44 CSS pixels). The map’s Enable WASD movement checkbox turns letter shortcuts off and saves the preference in this browser when storage is available. Diagonal, blocked, remote, stale or repeated key input cannot move the player. Keyboard navigation of other controls retains its usual behavior. Battles, older pending reward choices, defeat and dialogs block movement. Ground loot is traversable and does not block exploration or another encounter. Each completed exploration step advances the remaining enemy movement cadence once using a separate deterministic movement RNG; enemies avoid visible stairs. Living encounters hold position when an accepted player step ends cardinally adjacent, giving the player a reliable next step onto the marker; their cells remain reserved against other enemies. Farther away, enemy 1 wanders, enemy 2 chases into the player’s previous cell when that cell is reachable (including when the pursuer is already adjacent to it), and enemy 3 blocks toward the resulting cell and stays when already adjacent. Actual occupancy remains authoritative for both pursuit targets; chase ignores an invalid or out-of-range previous cell and never occupies the player’s current cell. Confirming a step onto an enemy starts its battle before movement, pickup or an exploration tick. The prompt preserves the reviewed tile and encounter through the existing save boundary. Cancel and refused confirmations leave gameplay progress unchanged. Waiting, rejected commands, rendering and reload do not advance enemies. Each command binds dungeon ID, floor and revision; a step and its enemy movement or battle entry are saved in one revision.

Each initial/accepted position reveals a Manhattan-radius-two diamond, including through walls; this is awareness, not combat LOS. Revealed/visited cell indices are bounded, sorted and unique. Visible uncleared encounters use `N` (Normal), `E` (Elite), `V` (Vault) or `G` (Guardian). Adjacent encounters also show a direction and short roster name. Cleared encounters retain `✓` and remaining loot uses `◆`. A small loot overlay remains visible when the party, a live encounter or a stair shares that cell. The same full tile is the interaction target. Visible text identifies pile contents, including beneath the party, without requiring hover. Upstairs markers appear only on floors 2 and above. Downstairs markers appear after the floor’s last required encounter is cleared, independently of uncollected ground loot. A legacy pending choice retains its original restriction until resolved once. Both stairs still require discovery: unlocking descent does not reveal its cell. These presentation rules are derived again on reload and return travel; travel validation remains unchanged. Completion derives from the existing encounter boundary. Exploration POIs are seeded without replacement from legal cells excluding both stairs, with stable enemy-1/2/3 IDs and slots. Their exploration-v1 seed is independent of terrain, battle, reward and encounter-selection streams. On a newly descended floor, if a marker would occupy a cardinal neighbor of the arrival stair, placement is redrawn deterministically with all those neighbors reserved. Adjusted positions are stored in the movable exploration format so the party can step off the landing before engaging. Reused guardian rosters and existing rewards do not imply new named-boss abilities or vault loot.

Journeys using encounter policies v7–v11 use safe placement on the
first floor and every newly generated floor. All hostile markers start outside a
Manhattan radius of three from arrival. A player step and a wandering enemy step
can close that distance by two tiles, leaving at least two tiles of separation.
Chasing and blocking profiles can detect farther away, so they hold on the first
accepted exploration step. The saved movement counter resumes normal pursuit on
the next step, including after reload. A deliberate step onto an enemy still
uses the ordinary encounter confirmation.

The guardian starts at the legal tile with the longest shortest walkable route
from arrival, with ties settled by row-major tile order. Both stairs and the
spawn buffer are reserved. Even the smallest valid geometry has enough connected
tiles for this buffer after excluding both stairs, including the generator's
bounded fallback. Other encounter placements draw from the remaining tiles
using the independent `dungeon-spawn-v1` stream. Optional vault placement keeps
all other walkable tiles connected even while the vault occupies its tile. If
the generated layout has no such tile outside the spawn buffer, the floor uses
the rectangular fallback and recalculates its stairs and encounter positions.

The encounter policy in each save pins its exploration behavior. Existing
compatible saves and ranked-dungeon-v1 attempts keep their original placement
and pursuit rules. Older builds cannot admit v7 journeys. A ranked rollout
requires a separate ranked ruleset that pins v7, with replay support for both
boards during the transition.

Simple/Legacy 8-bit art is view-local. Art changes, delayed/failed image loading and rotation preserve authoritative state and RNG; unavailable artwork uses Simple fallback. `/map` retains its independent generator/biome/art inspection controls.

`dungeon-seeds-v1` hashes the run seed, positive safe-integer depth, purpose and encounter slot. Floor, battle and reward purposes are separate. No mutable battle RNG is consumed by floor generation, rendering, travel or previews. Floor descriptors retain template/generator/biome versions and the map hash. Battle descriptors retain their own source identity/hash. Changes to rules, RNG, catalog or templates invalidate compatibility rather than silently rerolling saved progress.

**Settings → Advanced → Starting floor layout** selects Rooms (default), Sector graph, or Arena for Floor 1 of a new local Dungeon. The browser saves this preference separately from dungeon progress. Ranked runs and later floors follow their prescribed layouts. A saved or exported floor records its floor seed, generator version and map hash in its descriptor, so Continue and return visits use the generated layout recorded there.

Ground rewards use `<dungeon-id>:floor:<depth>:reward:<completion-index>:loot`.
Each record keeps its encounter slot, actual contact cell, seeded item, original
quantity one and remaining quantity zero or one. The completion index uses the
existing independent reward seed stream. A single draw from the existing sorted
eligible catalog replaces the two-option offer; no weighting, pity, extra reward
occasion, automatic healing or item-quantity change is introduced. Loading and
validation preserve that saved result; presentation and pickup consume no combat
RNG. Depleted records remain saved and cannot be recreated by reload or revisit.

A normal legal move onto loot picks up every item that fits before advancing
enemies or entering available stairs. Same-cell encounter records remain separate;
pickup proceeds in ascending completion index, skipping a full item category so
other eligible records can still fit. Existing limits remain nine of each
consumable and six equipment instances. Full or partial piles retain their exact
remainder and report brief nonblocking capacity feedback. An occupied pile starts
the live encounter first and cannot be collected by pretending movement occurred.
A successful inventory action while standing on an unoccupied pile retries pickup
without movement, an enemy tick or an extra revision beyond the inventory action. Collection never equips gear,
heals a hero, replaces owned equipment or consumes items.

Preparation Discard retains its explicit named-item confirmation and removes the
instance and any assignment. That freed slot can immediately receive a waiting
item from a pile beneath the party, without equipping it. A repeated or stale
command cannot discard or collect twice. Ownership, HP changes and pile depletion
are persisted and read back together before an inventory transition is published;
a failed write keeps the prior accepted state and exposes recovery. Ground pickup
and movement use the same transaction rule.

Older pending two-option offers remain exact one-time compatibility boundaries,
with their original `<dungeon-id>:floor:<depth>:reward:<completion-index>:option:<ordinal>`
identity. Claim or decline resolves the saved offer; neither rerolls it nor grants
both options. Such a legacy offer cannot coexist with a ground record for the same
completion index. Subsequent spatial encounters use ground loot. Shared standalone
and three-battle reward rules remain unchanged.


The UI retains at most three resolved floor geometries. A separate bounded 256-entry cache reuses frozen geometry during domain validation and movement; keys include seed, generator and size, and never contain floor progress. All visited-floor descriptors, positions and completion facts remain in the durable snapshot; evicted geometry is regenerated and checked against its saved hash on entry. There is no gameplay depth endpoint. Safe-integer overflow, an encoded 1 MiB UTF-8 envelope limit and actual browser quotas are engineering failures, never victory conditions. Collection validation has a conservative 8,192-floor allocation bound; the byte limit is reached earlier for this descriptor format. No visited-floor history is pruned to fit. Browser storage is finite.

Saves with [wall-aware exploration](dungeon-exploration-visibility.md) use envelope format 14, or 15 with an active Healing Draught ledger. Saves containing only legacy exploration use format 10 or 11 respectively. These formats bind the current encounter, item, scaling, exploration and progression identities with a canonical checksum. Formats 11 and 15 require that active ledger. The reader also accepts format 9 with its previous catalog identity, preserving its pending reward and active battle under the legacy rules; it rejects a version-2 reward or draught ledger in that legacy envelope. Formats 1–8 remain incompatible. Inspection/Continue preserve raw bytes for recovery/export and do not reconstruct XP, reset heroes or write a replacement. The next accepted save uses the current writer format. Current-format legacy exploration remains readable and gains movement state only on an accepted step. Existing `rooms-v1` floors retain their saved 20×20 geometry at every depth; newly visited floors follow the growing-size policy. Older builds cannot be assumed to read newly generated descriptors or current item/battle state. Incompatible saves remain available for export and continuation in their originating build; explicit replacement retains the existing confirmation safeguards.

New local dungeons use envelope format 24. It is format 20 plus the rules only these dungeons use, and its identity names each of those rules, so a new rule needs no new format. The reader accepts those rules only with the current victory recovery policy and without crafting. Format 23, the unreleased gear rarity format, stays rejected. Older builds report format 24 as incompatible.

Older local dungeons with victory recovery keep envelope format 20. Its identity binds the saved party to either the original survivor-only policy (`quarter-missing-hp-v1`) or the policy with revival (`quarter-missing-hp-revive-at-one-v2`) for primary and backup Continue. A build that predates the saved policy reports that save as incompatible. Use Save recovery to export it and reopen it in a build that supports the policy.

A pending third reward or a charm earned from it uses a new save identity. The reader accepts existing saves and earlier preview saves, and writes the new identity only while the state requires third-reward support. An older build reports those saves as incompatible. The storage adapter retains an available compatible backup from the same dungeon while a third-reward save would replace it. After rolling back, export the newer primary before removing it through Save recovery, then continue the compatible backup. That backup reflects an earlier point in the run. Return to the updated build to use the newer save.

New encounters with a captured origin/contact contract use format 18 and the
`origin-contact-v1` identity through their active battle when no floor has ground loot. Previously written format-18 pending rewards remain readable.
The record binds the current floor position to a walkable origin and its actual
adjacent encounter marker; a mismatched slot, moved contact or nonadjacent entry
is rejected. The contract survives active-battle save/resume exactly. Format 18
supports current optional statistics, sight and Healing Draught state, and cannot
be relabeled as an older format. Victory or defeat removes the completed entry record without moving the party. A preserved format-18 reward removes it after its original claim or decline. Saves without a captured entry or ground loot retain their prior envelope formats.

Older active-battle saves and pending two-option offers keep their existing
position, battle, offer, ownership, XP and completion facts. Loading them does
not infer a missing pre-battle origin, replay completion, reroll a reward or
write a migration. They can finish their existing reward flow once. Saves that
were already incompatible continue through the existing recovery/export path.
While format-18 progress would replace an available same-dungeon backup without
the new entry contract, storage retains that earlier checkpoint for rollback.
It does not project an active encounter onto a fabricated historical position.

Any floor with ground loot, including fully depleted records, uses format 19 with
an identity binding the one-item reward policy and existing catalog. This format
can also preserve a subsequent active encounter’s origin/contact contract. It
cannot be relabeled as an older format. Saves validate record order, unique
encounter/reward identities, cleared contact locations, seeded content and exact
equipment provenance; uncollected equipment cannot also be owned. Per-floor
records survive leaving and returning to the floor. Loading never schedules a
pickup or movement. Once ground progress is saved, subsequent backups preserve
its exact format-19 snapshot; they do not strip loot to imitate an older build or
apply an unnecessary older-sight projection.

When saving a battle with a Healing Draught ledger, the adapter retains an existing non-ledger checkpoint for the same dungeon, depth and encounter-completion boundary when available. Otherwise it writes a preparation checkpoint in format 10 before writing the format-11 or format-15 primary. Later ledger-bearing saves do not rotate that primary over the checkpoint. Both written slots require readback verification. This preserves a recovery boundary for a build that understands the checkpoint's format and descriptors; it does not make new floor profiles readable by older builds. Normal saves preserve the previous primary as backup, keeping exact bytes for a legacy envelope. For a wall-aware primary, the backup omits the sight version and adds the legacy radius-two discovery around the saved position on each affected floor. The current reader uses a checksummed record tied to the rollback bytes to restore the exact sight version and remembered cells. Missing, stale, or corrupt checkpoint metadata leaves the legacy backup readable. Recovery can export both forms. If the rollback projection exceeds the save limit, storage keeps an existing legacy backup when available.

Primary and backup keys remain `tactics-guru:phaser:dungeon:{primary,backup}:v1`. The single bounded snapshot includes party/items, every floor's selections/progress/loot, any legacy pending reward and at most one active battle. No floor history is evicted to fit. A movement, spatial encounter-entry or automatic stair-travel candidate is published only after primary write/readback succeeds. Stair entry and travel are saved together; a failed travel save retains the pre-step position and floor. Entry failure never launches a detached battle. Battle controls can accept the next command while the previous save is pending. The saved confirmation marks the battle state that a reload can restore. Subsequent accepted battle commands retain visible unsaved/recovery semantics if a save fails; resolved commands are not rolled back. Failed or uncertain writes retain the current in-memory floor, block silent retries and offer recovery. If an uncertain write committed, **Continue primary dungeon** adopts that inspected durable state; **Retry saving current progress** explicitly chooses current in-memory state. After Continue backup, the first write checks the reviewed backup and its checkpoint as well as the primary. It verifies the new primary before rotating the backup. Retry refuses to reopen a dungeon recorded as defeated in either slot. The storage adapter keeps at most two privately cloned, validated states keyed by their exact save bytes; inspection still rereads each slot and clones cached values so callers cannot alter later checks. A bounded 128-entry cache stores SHA-256 keys of verified current-floor encounter facts. Historical geometry is verified before that floor becomes current, avoiding the former whole-history scan and sequential-eviction cascade. The cache stores no geometry or progress and cannot grant completion, select opponents or preserve changed facts under an old key; save and floor limits remain unchanged.

If Retry would displace a different saved dungeon or different saved progress, Save recovery asks for confirmation. This covers a valid primary or the only remaining valid backup. Cancel preserves both slots and returns to Continue and export. Confirmation applies to the reviewed bytes in both slots. If another tab saves again while that prompt is open, review the slots again before replacing them.

Startup is read-only. Invalid/incompatible saves stay exportable and are never automatically removed. Save recovery exports the exact saved bytes. After a dungeon starts, it also exports current progress. New Game verifies the replacement while a recovery slot is still available. Recovery retains exportable copies across replacement and reviewed removal. Removing one slot does not remove another mode's data. Quota/security/unavailable errors are visible. Explicit unsaved play permits exploration and battle progress but blocks stair travel until saving is restored. Export before closing an unsaved tab; in-memory recovery copies do not survive navigation. Storage operations are synchronous best effort; a changed primary save blocks a stale tab from silently overwriting progress.

Implementation boundaries: `domain/dungeon.ts` owns transitions and battle validation, `dungeonSaveEnvelope.ts` owns encoding, `persistence/dungeonStorage.ts` owns effects/readback, and `app/DungeonSession.ts` owns the live battle and accepted callbacks. `BattleSession`/`BattleScene` remain the shared battle engine and presentation. `ui/dungeon.ts` renders exploration/items/stairs and `ui/dungeonMap.ts` owns map input and view-local art; `startDungeonApp.ts` owns route lifecycle/recovery. Device evidence uses Playwright emulation; no physical-device testing is claimed.

The persistent, menu-entered dungeon (`?game=dungeon`) uses the shared analytics and error-report adapter ([#422](https://github.com/luminari-gurus/tactics-guru-v2/issues/422)); the transient `/dungeon` testing entry does not collect. It sends the document-entry event, sanitized dungeon failures, and accepted run start, Continue, floor travel, floor-cleared, encounter, ground-loot and ending (defeat, End Run, replacement) events. There is no terminal dungeon victory, so clearing floors or leaving the dungeon never reports an ending. See [telemetry](telemetry.md#dungeon-collection) for the failure taxonomy and privacy boundaries. Telemetry never blocks or reorders dungeon saves, and the Privacy & analytics control in exploration tools stops collection immediately.
