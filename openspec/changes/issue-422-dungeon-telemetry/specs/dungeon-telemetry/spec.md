# Spec Delta

## Purpose

Defines when persistent dungeon runs collect anonymous analytics and error reports, which dungeon context may leave the browser, and how dungeon failures are reported without affecting gameplay or persistence.

## ADDED Requirements

### Requirement: Dungeon route eligibility
The game SHALL start telemetry collection for the persistent, menu-entered dungeon entry (`?game=dungeon` at the configured base path) when every existing collection gate allows it, and SHALL start it before the dungeon application loads. The transient `/dungeon` testing entry, the main menu and the `/qbert` prototype SHALL NOT collect.

#### Scenario: Persistent dungeon entry collects
- **WHEN** a configured build with collection permitted opens `?game=dungeon` at its base path
- **THEN** exactly one `app_entered` event is sent with `route` equal to `dungeon` and `phase` equal to `entry`

#### Scenario: Excluded entries do not collect
- **WHEN** the same build opens `/dungeon`, the main menu, or `/qbert`
- **THEN** no analytics or error request is sent

#### Scenario: Existing gates still apply
- **WHEN** the persistent dungeon entry is opened with collection unconfigured, Do Not Track or Global Privacy Control set, a stored opt-out, or an unopted development/automated environment
- **THEN** no analytics or error request is sent and gameplay is unaffected

### Requirement: Allowlisted dungeon context
Dungeon events and error reports SHALL carry only allowlisted context: `route` (`dungeon`), `phase` (`entry`, `exploration`, `battle`, `reward`, `defeat`), `visibility`, release/build identity, failure code and the bounded `save_issue` value. Dungeon, run and loot identifiers, seeds, coordinates, geometry, party or inventory contents, save/export contents, raw URLs, raw reason or error text and personal data SHALL NOT be transmitted.

#### Scenario: Unknown properties are dropped
- **WHEN** a dungeon event or failure is reported with extra properties or a disallowed value
- **THEN** the sent payload contains only allowlisted keys with allowlisted values

#### Scenario: Phase follows the dungeon lifecycle
- **WHEN** the dungeon moves between exploration, battle, reward and defeat
- **THEN** subsequent reports carry the corresponding `phase` value

### Requirement: Sanitized dungeon failure reports
The game SHALL report dungeon load, encounter start, save read, save write, save removal and save reset failures, uncaught errors and unhandled rejections as sanitized error reports with a bounded failure code, deduplicated and capped per document. Save failures SHALL include a bounded `save_issue` classification.


#### Scenario: Save write refused for exclusive access
- **WHEN** a dungeon save cannot obtain exclusive access
- **THEN** one `$exception` report is sent with failure `save_write`, `route` `dungeon` and `save_issue` `exclusive_access`, and no raw reason text

#### Scenario: Damaged save inspected
- **WHEN** dungeon save inspection finds a damaged or unavailable save
- **THEN** a `save_read` failure is reported once for that inspection outcome

#### Scenario: Encounter load fails
- **WHEN** a dungeon encounter's battle runtime or scene fails to load
- **THEN** a `scene_load` failure is reported with `phase` `battle`


### Requirement: Ordinary interactions are not errors
Blocked moves, canceled dialogs and rejected player commands SHALL NOT be reported as errors.

#### Scenario: Canceled replacement
- **WHEN** the player cancels a Start new dungeon confirmation
- **THEN** no error report is sent

#### Scenario: Blocked move is not an error
- **WHEN** the player attempts a blocked move or cancels a dialog
- **THEN** no error report is sent

### Requirement: Telemetry failure isolation in dungeons
Dungeon telemetry SHALL NOT block, delay or alter gameplay, save writes, write-lock ordering, RNG or save formats. Transport, parser or ingestion failure SHALL be silent and nonfatal, and opting out SHALL stop dungeon collection immediately, including in other open tabs.

#### Scenario: Ingestion blocked
- **WHEN** ingestion requests fail or the parser chunk cannot load during a dungeon run
- **THEN** the dungeon remains playable and saves normally with no visible error

#### Scenario: Opt-out mid-run
- **WHEN** the player disables analytics from the dungeon Privacy & analytics control
- **THEN** no further analytics or error requests are sent from that tab or other open tabs

### Requirement: Dungeon entry and floor progression events
The game SHALL send `dungeon_started` for an accepted fresh run, `dungeon_continued` for each accepted Continue, `dungeon_floor_entered` after published stair travel and `dungeon_floor_cleared` when an accepted victory unlocks a floor's descent, each from the authoritative session transition with only bounded properties (`floor_band`, `slot`, `mode`, `persistence`, `direction`, `first_visit`).

#### Scenario: Refused actions are not progress
- **WHEN** a replacement is canceled or refused, a Continue is stale or rejected, or a travel save is refused
- **THEN** no start, Continue or floor event is sent

#### Scenario: First arrival versus revisit
- **WHEN** the party descends to a new floor, ascends, and descends again
- **THEN** one `dungeon_floor_entered` with `first_visit` true is sent, followed by revisits with `first_visit` false

#### Scenario: Reload does not replay progress
- **WHEN** the page reloads and the saved dungeon resumes
- **THEN** a new `dungeon_continued` is sent and no floor event is replayed

### Requirement: Dungeon encounter and loot events
The game SHALL send `dungeon_encounter_started` for a published fresh encounter entry, `dungeon_encounter_resumed` when a restored active battle is opened, `dungeon_encounter_outcome` for an accepted victory or defeat using the actual encounter slot, `dungeon_loot_dropped` when an accepted victory creates ground loot and `dungeon_loot_collected` when a published state collects it, with `pickup_mode` distinguishing manual, automatic and stair pickups.

#### Scenario: Unpublished pickups are not collected
- **WHEN** an automatic collection is canceled or stale, the inventory is full, or the pickup's save is refused
- **THEN** no `dungeon_loot_collected` event is sent until a later publication actually collects the loot

#### Scenario: Restored battle outcome is not double counted
- **WHEN** a decided battle is resumed again after a reload
- **THEN** a new `dungeon_encounter_resumed` is sent and the outcome and dropped loot are not sent again

#### Scenario: Re-fight after a backup rollback is counted
- **WHEN** a player continues from a backup made before an encounter they already decided and fights that encounter again
- **THEN** the new `dungeon_encounter_started`, its `dungeon_encounter_outcome` and any loot it drops or the player collects are sent

#### Scenario: Legacy reward claims invent no loot
- **WHEN** a saved legacy reward offer is claimed
- **THEN** no ground-loot event is sent

### Requirement: Dungeon ending events
The game SHALL send `dungeon_ended` with `ending` `defeat` when the dungeon accepts a party defeat, `ended` when an End Run is committed, and `replaced` for each run that had not already ended and is discarded by a successful New Game replacement, before the new run's `dungeon_started`. It SHALL NOT manufacture an ending for floor clears, closing or backgrounding the tab, returning to the menu or abandoning only ranked eligibility, because the dungeon has no terminal victory.

#### Scenario: Defeat ends the run once
- **WHEN** a party defeat is accepted and the decided battle is later resumed after a failed save
- **THEN** one `dungeon_ended` with `ending=defeat` is sent, after the defeat outcome

#### Scenario: A run ends at most once per tab
- **WHEN** a run's defeat was reported but its save failed, or it was ended locally without an end receipt, and a later New Game in the same tab discards the stored copy of that run
- **THEN** no second `dungeon_ended` with `ending=replaced` is sent

#### Scenario: Refused or canceled endings send nothing
- **WHEN** End Run or a replacement is canceled, refused by storage or refused for exclusive access
- **THEN** no `dungeon_ended` is sent

#### Scenario: Replacing a defeated run is not a second ending
- **WHEN** a New Game replacement discards a run that already ended in defeat
- **THEN** only the new run's `dungeon_started` is sent

#### Scenario: Leaving the dungeon is not an ending
- **WHEN** the player clears a floor, returns to the menu or closes the tab
- **THEN** no `dungeon_ended` is sent
