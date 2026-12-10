## Decisions

Start on the Dungeon exploration grid in both art styles. All eleven biomes use their own existing open/blocked colors or tile pairs, with shaded, plain and highlighted patches. Storm Coast keeps its shore/surf palette and shared desert/wetland art. Shattered Citadel keeps its stone palette and shared quarry art. The standalone overworld has its own renderer.

Derive a presentation seed from the generated floor seed, biome version and a separate decoration version. Sample a four-cell lattice by coordinate, interpolating the four neighboring hash values. Quantize this field into three tones. A floor visit can sample any cell directly, including a newly discovered cell on a long sparse floor. Store only the current presentation seed and already rendered cells. Bump the decoration version if the patch recipe changes.

Use one amber lantern carried by the party. Its source, near and outer bands cover Manhattan distances zero, one and two. Intersect with discovered terrain and the current wall-aware sight set. The first wall face can catch light. Enclosed corners and cells directly behind an opaque wall stay dark. Recompute from the current sight and source on draw, including cells that remain visible across a step. Immutable floor geometry already identifies opacity changes.

The existing DOM terrain, marker glyphs, memory hatch and focus ring provide the base presentation. CSS layers place the effects beneath marker text. Keep light static, omit reflected passes and use the existing image decode fallback. There is no animation, effect timer, additional image or user setting to maintain.

rot.js Lighting supports many emitters, FOV and reflection caches, and Simplex initializes a permutation through its shared RNG. The existing visibility projection already supplies this lantern's complete footprint. Coordinate value noise supplies the patches with no permutation, adapter or dependency. [Lighting](https://github.com/ondras/rot.js/blob/master/src/lighting.ts), [Simplex](https://github.com/ondras/rot.js/blob/master/src/noise/simplex.ts)

The effects use original CSS and arithmetic. Legacy PNG exports and their existing provenance continue to apply, including the recorded license gap for the three original procedural tiles. [Art inventory](../../../docs/art/issue-98/README.md)

## Verification

Exercise wall faces, opaque corners, falloff, deterministic patches, retained terrain and state identity. Walk, switch art, revisit floors and reload through the Dungeon UI. Check the existing route budget of 400,000 gzip code bytes, 1,500,000 observed asset bytes and 2,500 ms cold readiness. Preserve the existing 16.7/20 ms idle p50/p95 and 33.4 ms step p95 limits on desktop and emulated mobile.
