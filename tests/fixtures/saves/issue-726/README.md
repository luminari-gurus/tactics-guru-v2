# Class-feat save boundary fixtures

- `legacy-capped-active-dungeon.json`: unedited canonical output from the existing
  dungeon encoder at `341d4ec1ee9d567137c6293ce4ef93c96de4ee68`. Synthetic,
  reader-valid active encounter: create dungeon `class-feat-legacy-capped` with seed
  190, project each hero at 600 XP with current HP 9/7/4, then enter an encounter
  using the test fixture helper. It is not a live save or a full-playthrough receipt.
- `class-feats-local-dungeon-v1.json`: isolated codec output for run
  `class-feat-codec-test`, revision 42. XP is 4200/59/360 for Fighter/Ranger/Mage.
  Fighter spends tier 2 on Second Wind and Mage spends tier 2 on Shield; Ranger
  has not earned tier 2. Pending or spent picks grant no runtime abilities here.
  The unit fixture supplies expected outer mode, ID, revision and XP independently.
