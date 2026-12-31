# The Sky Below · Image record

[Design plan](README.md) · [Visual studies](plates.html)

The three PNGs are concept paintings made on 30 December 2026 with the built-in ImageGen tool (`image_gen`, opaque output). The masters stay here. Only the doorway has a runtime export for the menu. From the repository root run `cwebp -quiet -q 84 -m 6 docs/ongoing-projects/the-sky-below/doorway.png -o public/menu/doorway.webp`. The 1672 × 941 export is 176,194 bytes, SHA-256 `69d5485668b48526524cc789b2abf1e7d9de94b9f21ca2d69d9579d47d70ad54`. The three Final Fantasy Tactics references supplied for discussion are excluded from the repository and from all image inputs.

| File | Source | Pixels | Bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| [aqueduct.png](aqueduct.png) | Text only | 1672 × 941 | 2962981 | `d2c8a14f889d2194b785176ffd999e3bf42214a81d3d9b1bfe25c287f5864418` |
| [silverpoint.png](silverpoint.png) | Original map diagram in the visual studies | 1670 × 941 | 2185467 | `f10184f4400d30866f86eac26e49c65996ab60fc191e5843364837def28841bf` |
| [doorway.png](doorway.png) | Landscape reinterpretation of [Dawn](../../../public/menu/dawn.webp) | 1672 × 941 | 2237587 | `f8df4a62b884df696c2ae5c2acc0c333c546fd4bf4ff3b8e9944f7b2dfb3e12f` |

Dawn is the project's [existing menu art](../../main-menu.md), 269424 bytes, SHA-256 `5520cba31b303811e6e6bb39a92fa480ee850e426dcbe38d06e835ef1e0900f0`. The three generated files were copied unchanged with PowerShell `Copy-Item -LiteralPath $generatedFile -Destination $studyFile`. No retouching or resampling of the source files. The [study sheet](plates.html) draws its own typography, leaf, layout and exploratory map diagram in HTML, CSS and SVG. It references the existing [wordmark](../../../public/menu/title.webp) and [portraits](../../../public/battle/portraits/) in place. Its sample positions and numbers illustrate hierarchy only.

## Battle prompt

> Create one edge-to-edge widescreen 16:9 original art-direction painting for an illustrated tactical RPG called "The Sky Below" (internal concept name, absolutely no text in the image). This is a playable view from high above. Aim for the exceptional art of a hand-painted animation feature, with a clear, consistent axonometric 2:1 isometric camera, crisp exquisite miniature figures against calm areas of brushwork, confident broad shapes, silvery humid daylight. A surprising sense of immense vertical scale.
>
> The battle takes place ON the broken crown of a vast medieval limestone aqueduct at the top of a mountain forest after rain. The crown takes up the central two thirds of the frame. The playable ground is a broad square meadow seen as a diamond of about twelve by twelve equal grid cells, entirely in view. It has distinct connected raised terraces, a low grassy bank to the left, a higher rectangular group of wet worn limestone paving stones in the center rear, broken flanks of two courses of fitted masonry, a narrow worn earth path and a shallow irregular rain pool of silver sky near the right front. Softened rectilinear terrace edges and a few fine diamond seams in the moss imply the playable grid. The top faces are quiet and luminous with room to play. No checkerboard. The slopes and shadows read immediately. Two small clumps of wind bent pines mark the back edges. No roofs on the playing field.
>
> On the left side of the play area three distinct small illustrated adventurers seen from behind in three-quarter view face toward the right, spaced well apart: a brown-haired swordsman with a steel shield, a ranger with a longbow in a moss hood with an ivory scarf, a blue-cloaked mage in a pointed hat. Opposite them on the right three small, wiry forest goblins in rust leather, one with a staff. All six figures clear silhouettes standing firmly and separately on the ground. Figures about one grid cell tall. No hero closeup.
>
> Make the vertical drop astonishing. Directly under the FRONT edge of the grass, enormous mossy stone bridge arches descend out of frame into luminous low cloud, deeply in shadow underneath. We can see distant pine crowns far below THROUGH the arches. A waterfall breaking into fine spray curves UPWARD against the outer stone under the front left lip. A tiny handful of pale silver-backed leaves rise with it catching light. At the far left a broken arch beyond the board bears one long wind-torn oxblood swallowtail pennant lifting in the same gust. In the distance in the upper right another stretch of arched bridge disappears in cloud into a barely glimpsed castle on a sunlit crag, small, with many layers of receding mountains, seen looking DOWN into a deep mist valley. No horizon. The outer left and right edges are soft and quiet and low contrast for future interface. Sun has broken through from upper left leaving a single diagonal shaft of pale apricot light on the exposed lip and the archer, deep warm graphite and umber shadows, pearl-grey rain, silver spray, nuanced yellow-green and olive moss, weathered oyster limestone, warm clay earth. Rich natural local color. Precise dry-brush detail where the eye rests, lost edges in the atmosphere. No blue-orange color grade, no purple, neon, teal, sparkles, gold ornament, black void or flat backdrop. Absolutely no UI, text, logos, symbols, margins, labels, overlays, banners with lettering, or frame. No pixel art, block voxels, toy plastic, anime chibi or photoreal 3D render.

## Title prompt

The sole image input was `public/menu/dawn.webp`.

> Extend this existing vertical Tactics Guru landscape painting into a full-width 16:9 horizontal title screen painting for the same original game. It will be a bookend to a battle set atop one of the bridge arches in this image. No text or UI is allowed in the art. Use the supplied Dawn painting as the source for the castle, bridge over waterfalls, banners, ivy, pine forests, low clouds, distant hills, golden morning sky and sense of immense depth. Preserve its identity, painterly quality and architecture, rendered like a lavish animated feature background with skillful, selective, visible brushwork.
>
> The composition must be strongly asymmetric. We are still standing in the ruin, but shift the view sideways so that we look through a vast broken arch on the RIGHT TWO THIRDS of the picture. The bright cliff castle in the upper right, pale sun near the center, tiers of mist threading through distant conifers far down between the cliffs, the long unmistakable stone aqueduct with high arches across the gorge at mid-height. Include one tiny, long, split-tailed oxblood pennant above the distant bridge, spray lifting off a waterfall in an updraft and just a few silver-backed leaves catching morning light above the drop. A timeworn shield and sword with the device from the source resting against the shaded stone pier just to the left of the opening, at about half the width of the picture. Natural framing, ivy hanging into the top right, steps descending out of view at bottom right.
>
> Essential: the entire LEFT 40 percent should be a beautifully painted deep warm charcoal interior shadow in a nearly unlit stone alcove. Aim for a very quiet, extremely dark and low-contrast surface throughout the left for later typesetting, softly legible old masonry with dim ivy and a suggestion of hanging wine-dark cloth. Make this negative space feel as much a part of the composition as the sunlight. The edge of the arch is organic, asymmetric, with reflected light receding into the dark. No graphic vertical divider, no boxes, no panels or added gradients. Natural colors: pearl-grey shadows in the valley, smoked umber foreground, a delicate warm apricot sky, pale sunlit limestone, olive ivy and muted verdigris foliage. Cool distance without electric blue, subtly colored shadows without purple. Avoid orange and teal grading, fantasy glitter, neon and oversaturation. An atmospheric, very deep, inhabited place. No people, no letters, no title, no logo, no writing, no watermark, no trim, no frames, no interface.

## Exploration prompt

The only input was an earlier rendering of the map diagram in [the study](plates.html), captured locally with Playwright Chromium at a 1742 × 1100 viewport. Choose **Exploration → Grid study → Hide interface** for the equivalent composition. The diagram includes a faint wash of `aqueduct.png` at the outer edges. The intermediate `page.locator('.passage .frame').screenshot({ path: 'tmp/sky-proof/map-model.png' })` was 1672 × 942, 915486 bytes, SHA-256 `ff19cbf57632ed6b520869126154e33bc7781845b41e7dd80f09660ee1c0b931`. It is a scratch file. The painting fits the same diagram in the sheet with a two-pixel difference in source width.

> Turn this precise schematic into an original, extraordinarily beautiful exploration map painting for a tactical game. Keep the same 16:9 framing. It is a plan view of an illustrated silverpoint drawing on deep charcoal-black paper, seen straight from above. Preserve the location, footprint and scale of the little known region in the middle EXACTLY. Keep the angular silhouette. Preserve the position and spacing of the square cells and the light patch at the right centre. Leave generous quiet dark margins on ALL sides for an interface that will be placed later.
>
> Creative idea: The party is drawing the land by the light of their lantern. The remembered country, now shown as grey hatched squares, should be an extraordinarily fine landscape etching, drawn with silver-white metalpoint over graphite and deeply textured charcoal. Fill those grey areas with tiny exquisite depictions of pine groves, mossy stone ruins, one small arched aqueduct crossing a mountain gorge, miniature hand-drawn switchbacks, faint topographical contours. Layers of silvery cross hatching and fine linework receding into the page like memory. Hint of small worn stone steps in the top left of the explored shape. Keep the light grid in ghost fine strokes, visible but subordinate to the illustration. Remove the dashed technical black line. The tiny pale illuminated region on the right near 55 percent of image width and 42 percent of height is where the lantern brings the etched map to life in fine local watercolour. Warm pale limestone path through the clearing, yellow-green moss and four tiny dark groups of windswept conifers in place of the tree symbols. Preserve each square. Leave the very centre of that pale area a light, quiet empty patch with room for a future marker. Important: surrounding country is TOTALLY unknown and BLANK. Lose the pencil pressure into inky charcoal along the outer edge of the explored area, retain this sense of islands of knowledge coming to life out of blackness. Soft pools of atmospheric light and physical surface grain on the surrounding dark charcoal. At the extreme edges only, a few elegant loose studies of pressed ivy leaves and silvered, wind-blown seed pods on the page, one small silver drawing stylus near the bottom, all disappearing into shadow. A master printmaker at work. Delicate, handcrafted, atmospheric, inviting, legible. No tan parchment, gold, bright glow, sparkles, typography, handwriting, interface, graphic symbols, markers, compass, decorative frame, figures, words or labels.

## Dungeon engravings

[Master](engravings.png) · 1254 × 1254 · SHA-256 `b1e0d1654eb561367b493a2e7b4d32e9369e47e741de4801d93e895705f5bbb9`. Keep it outside the build. Four rows of four square cuts, three for impassable relief and one for paths. [Runtime atlas](../../../src/ui/engravings.webp) · 384 × 384 · 94,248 bytes · SHA-256 `825b464350f7b1f3432c04a5ea4af00bbf6801e3e06792213e59bd553cb13bcb`. Its strokes sit on clear paper, which gives the same result over a tile as a screen blend. The live blend and masks pushed WebKit map steps past the 33.4 ms budget. The three other exports are empty paper and marginal leaves from [silverpoint](silverpoint.png). They never cover the grid with the sample map. Reproduce from this directory with ImageMagick 6 and cwebp.

```sh
out=../../../src/ui
# Strokes are opaque, paper is clear, and the inner fades are part of the files.
convert engravings.png -colorspace Gray -resize 384x384 cut.png
convert -size 384x384 xc:white cut.png -alpha off -compose CopyOpacity -composite PNG32:cut.png
cwebp -q 85 -m 6 -alpha_q 80 cut.png -o "$out/engravings.webp"
side() { # name, crop, fade
  convert \( -size "${2%%x*}x1" xc: -fx "$3" -scale "${2%%+*}!" \) \
    \( silverpoint.png -crop "$2" +repage -colorspace Gray -level 9.8%,78.4% \) \
    -compose Multiply -composite -alpha off cut.png
  convert -size "${2%%+*}" xc:'#d4c8b4' cut.png -compose CopyOpacity -composite -resize 75% PNG32:cut.png
  cwebp -q 85 -m 6 -alpha_q 60 cut.png -o "$out/$1.webp"
}
side ivy 448x940+0+0 'i/w<.64?1:(1-i/w)/.36'
side seeds 410x810+1260+0 'i/w>.36?1:i/w/.36'
rm cut.png
cwebp -crop 40 270 320 320 -q 94 -m 6 silverpoint.png -o "$out/charcoal.webp"
```

Built-in ImageGen, opaque, 31 December 2026. No external input images. Final generation prompt follows.

> A single perfectly square original game art sprite atlas made by a master engraver. Exact layout FOUR columns by FOUR rows of sixteen equally sized square cells touching side by side without margins, absolutely no borders and no gutters. Designed to be sliced. Pure monochrome, solid near black paper with beautifully distinct silver-white engraved strokes like old mountain cartography, densely hatched with selective broad gleaming cuts, just black and white no colour. Each square is one separate extremely clear, chunky pictorial map texture, reads at 24px. Fill each square almost to edges without crossing them. No perspective boxes, no grid lines, no isolated UI symbols, no text or lettering anywhere, no cartouches. View is high oblique carved terrain relief for an illuminated atlas, not a modern icon sheet. No humans, no roads, no gameplay hints, no labels or writing.
> ROW ONE of 4 paintings, left to right: a dense stand of dark silver-edged pine trees; wind-swept sharply cut chalk bluff with long grass; a sharp crescent high sand dune and drifting sand striations; dense tuft of rushes growing in shimmering still water.
> ROW TWO: deep cavern with stalagmites and angular calcite; quarry cut sheer blocky stone benches; shadowy spires of cypress trees with bare branches; broken jagged basalt hillside cooling lava fissures.
> ROW THREE: jagged glacier crests in the wind; a solitary rugged crag in churning ocean foam; collapsed ancient fortress masonry and half of a tiny pointed vault; dark pine grove variation.
> BOTTOM ROW all four very quiet sparse open flat terrain swatches. Only a few short delicate etched horizontal hatch marks, scattered tiny pebbles on black, grass tufts on black, wind swept sandy silver lines on black, soft ink crosshatching on black. No hills in bottom row. These are ground textures, mostly black. Keep every swatch and row precisely aligned in its own equal square, every square clean to cut apart. Stunning silverpoint illustrations on rich dense black paper.

## Regional landscapes

[Master](distances.png) · 1672 × 941 · SHA-256 `be454228ed5ae060b5448b3abf916e9715e97c7971b8a708db087805192ab4f4`. Nine independent 548 × 304 exports in [the renderer](../../../src/phaser/sky/). The interior crop leaves the adjoining panel outside each image. A soft distant plane behind live geometry needs less texture detail than a playable tile at maximum zoom. Run from this directory.

```sh
i=0
for name in grassland wetlands underdeep-caverns quarry graveyard ember-wastes winter-tundra storm-coast shattered-citadel
do
  cwebp -crop $((4+i%3*558)) $((4+i/3*314)) 548 304 -m 6 -q 84 distances.png -o "../../../src/phaser/sky/$name.webp"
  i=$((i+1))
done
```

Woodland Crossing and generated Forest share the existing valley. Only Forest Ruins mounts its stone arches. Ruined Approach shares the vaults of Shattered Citadel. Desert keeps its dry painting. The generated biome in the saved descriptor takes priority over the map name.

Built-in ImageGen, opaque, 31 December 2026. No external input images. Final generation prompt follows.

> Generate ONE wide 16:9 production background sprite atlas for an original hand-painted tactical role-playing game. Strict 3 by 3 grid, NINE separate equal-sized horizontal landscape background panels precisely flush against each other, one per cell, occupying exactly one third of the width and height, no gutters, no gaps, no borders, no frames, no text, no people, no UI. Each painting fills its rectangle to the bleed. This sheet is for slicing. Evocative richly detailed painterly animation feature matte paintings in tempera, precise silhouette drawing, atmospheric, fine tooth paper, colours taken from physical pigments, light from upper left. All panels look down from a great height into a breathtaking world far BELOW the viewer, no visible foreground ground or chessboard, almost no sky. Several planes and shafts of light, loose weather, a quiet area of softened air and fog in center, unmistakable silhouetted landmarks towards the edges. Clear distinct color hierarchy between each scene.
> TOP LEFT: high summer grassland, patchwork of windswept ochre and sage fields folding into chalk cliffs in morning haze, tiny stands of poplar. TOP MIDDLE: wetlands, shining silver sky reflected between islands of dark reed beds, willow tips, branching waterways. TOP RIGHT: Underdeep, looking down a deep underground cavern of rock galleries, one exquisite chalk white diagonal daylight shaft striking pale calcite against warm charcoal darkness.
> MIDDLE LEFT: a rust and ochre stone quarry, precisely cut immense terraces in receding dust, a delicate faraway wooden lifting derrick at far left with a thin hanging cable. MIDDLE CENTER: autumn graveyard, rhythmic ink-black yews interspersed with leaning pale carved headstones on a slope, silver mist and mauve shadows. MIDDLE RIGHT: volcanic wastes, stacked broken basalt ridges rise in a pale bone sky, ash veils and subtle tiny vermilion fissures below.
> BOTTOM LEFT: winter, high glacier with pale powdered snow cornices and blue-grey ice fissures, distant white peaks in powder. BOTTOM MIDDLE: storm coast, dark sea stacks pierce swelling grey-green ocean high above foamy breakers, scudding sea squall and diagonal spray. BOTTOM RIGHT: shattered citadel, huge gothic ribbed vaults and stone arches descending into honey-colored dusty light, torn oxblood pennant against a sunbeam on the far right, cool shadow.
> These are complete separate scenic paintings with immense vertical depth all in one 3x3 tightly touching grid. Original high-end game art. No modern elements, neon gradients, artificial glow, isometric tiles, banners with text, labels or borders.
