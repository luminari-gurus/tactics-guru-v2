# Design

## Context

The combined Worker dry run on #1138 pins nine game migrations. The logout recovery increment for #1134 adds one required game table.

## Decisions

Use the tracked migration set and the emitted esbuild graph together. Preserve the nine-file check on the earlier Worker. Require the tenth file when the logout module ships, and hash every file in the receipt. Keep delivery disabled.
