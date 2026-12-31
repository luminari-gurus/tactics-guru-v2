# Dungeon exploration visibility

Dungeon exploration uses a Manhattan radius of two cells. The player's cell and each
in-bounds adjacent cardinal cell are visible, including the face of a wall. A wall
blocks the cell directly behind it. A diagonal cell is visible if either adjoining
cardinal cell is open. Two adjoining walls close the corner. The dungeon domain
computes this bounded rule from floor geometry and the committed player position.
The general-purpose rot.js PreciseShadowcasting algorithm casts angular shadows
over successive rings. The two-cell rules fit a small pure function and require no
dependency or adapter. Combat targeting and enemy movement keep their own rules.

The current floor shows blank unexplored cells, hatched remembered terrain, and
unhatched terrain in current sight. Discovered stairs and cleared encounters persist
in memory, subject to the existing stair availability and marker priority rules.
Live encounter markers and their accessible descriptions use current sight. The
map does not keep last-seen enemy locations.

Saves with wall-aware floors use envelope format 14, or 15 during an active battle
with a Healing Draught ledger. Saves containing only legacy floors still write
format 10 or 11. The content identity remains the same. The floor's
optional `sightVersion: "wall-sight-v1"` explicitly identifies the wall-aware discovery
rule in both fixed and movable encounter records. Existing floor records without
this field use the original admission checks and keep every revealed and visited
cell. Their first accepted step adds the field and accumulates only the new
position's sight. New floors start with the field and wall-aware memory. This is
forward compatibility for existing saves. Older clients recognize formats 14 and 15 as unsupported and can recover through the legacy-compatible backup. Earlier fog preview saves using 12 or 13 remain readable when their payload contains wall-aware floors.

Current sight is derived on display and is never stored. Floor transitions and
battle returns use the committed floor and position. Art loading and style changes
only repaint known terrain. Rejected commands leave both discovery and RNG unchanged.

## Floor appearance

A steady pool of light sits on the party and fades over two steps. The small
folded leaf belongs to the player cell. In Simple mode each known square samples
a [silverpoint cut](../src/ui/engravings.webp) over local colour. A raised face
and a terrain-specific impression identify obstacles. Passable ground uses one
of four lighter strokes. Memory dries to umber and carries directional hatching.
If the sheet is missing the same open and blocked fills, edges and glyphs survive.

The charcoal, ivy and seeds contain no map geometry. A hidden cell has no
terrain, cut, lantern band or live enemy. An allowed scouted site can show
its own mark on bare charcoal. Large sparse floors use the same background
without allocating placeholders. [Sources and exports](ongoing-projects/the-sky-below/art-notes.md).

All eleven Dungeon biomes have shaded, plain and highlighted patches in Simple
and Legacy 8-bit art. The view derives the patch at each coordinate from the
floor seed, biome version and `dungeon-patches-v1`. Switching art or revisiting
the floor reproduces the same patches. Failed tile loads show the Simple terrain
under the same light and markers. [Design decisions](../openspec/changes/issue-262-dungeon-floor-treatment/design.md) and [verification](qa/issue-262/README.md).
