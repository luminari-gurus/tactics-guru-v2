# Design

Extract the existing pure short-run item effect formatter into a UI-only module and call it from both renderers. Show the text beside the Dungeon Revive Kit claim button, associated with aria-describedby, and below the owned item label whether or not there is a valid target. Reuse native text and existing styling. Keep preparationItemTarget as the sole source of exact HP, and keep confirmation, cancel, focus, and command handling intact.

Ablation: no tooltip, generic reward component, extra styling system, or duplicated rule. Keep both surfaces because each supports a distinct player decision.
