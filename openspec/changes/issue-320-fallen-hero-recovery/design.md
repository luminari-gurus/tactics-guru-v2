## Decisions

Apply revival in the existing victory reducer after XP. A hero who falls misses that encounter's XP and returns at 1 HP. Each injured survivor retains the existing quarter-missing-HP recovery after any level-up heal. A party wipe still ends the run.

Use the saved recovery policy to select the rule. Format 20 already stores this field and hashes its value into the content identity. Bind each supported identity to its own policy, so an earlier build can recognize an incompatible save and an existing run continues with its original settlement. Ranked v1/v2 use the original unmarked state. The separate class-feat preview pins its own existing recovery contract.

Report revival from the settlement that actually awarded HP. The Party, save retry, Continue and next battle already read the settled party. Inventory, encounter selection and combat commands keep their existing rules.
