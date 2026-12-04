## Context

The overworld and battle grid both call `requestEndRun`. Its playtime flush can wait on a pending save before the end itself requests the primary lock. The existing receipt write makes retirement durable before slot cleanup, history and ranked acknowledgement.

## Goals / Non-Goals

Keep the pending dialog responsive and report the receipt's actual outcome. The change is confined to End Run, with the same receipt format, save comparison, history and ranked outbox.

## Decisions

- Use one abort signal per confirmation. Dismissal clears the dialog immediately. Checks after the flush and inside the serialized callback prevent delayed writes. The existing nonwaiting primary-lock option keeps a contended end from owning the writer admission lock indefinitely.
- Read the existing per-run receipt again after an inconclusive read. If still uncertain, offer an explicit read-only recheck. An already committed end goes through existing menu and ranked reconciliation, which use the authoritative receipt.
- Preserve the ordinary save and playtime ordering. A canceled End Run leaves any previously accepted save queued with its original guards.

## Risks / Trade-offs

- An older callback can settle after a dialog has reopened. Check request identity before applying dialog results.
- Slot cleanup or acknowledgement can fail after commit. The receipt still seals Continue and powers the existing reconciliation paths.

## Migration Plan

The ordinary frontend deployment delivers the repair. Existing receipts remain valid across deployment or rollback.
