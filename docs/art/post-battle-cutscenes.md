# Post-battle cutscenes

The two clips are four-second silent H.264 MP4s downloaded on demand before playback. The full dungeon campaign requests one clip when the deciding action resolves, usually during its final animation. The cutscene opens only after the clip has downloaded. If it is not ready within two seconds, or the download fails, the result is shown directly instead of an empty cutscene. With routine cutscenes disabled or reduced motion enabled, the existing result is shown directly. Continuing a completed save also goes directly to the result. Both clips are routine. There are no story or progression clips in this release.

| Clip | Illustration source SHA-256 | Runtime MP4 SHA-256 |
| --- | --- | --- |
| Victory | `b727396c2a5d6afb1be664a1027f03cc13e723a3cf5126d6a1e3d0cf789f084d` | `a866c4251df75f7bc7bce30d14adf5e48f0875bf687a8982c200952b8ee00a93` |
| Defeat | `15da410fecb12c205946a18ab2d48de0b9b73377c10b247bd2d4ec9aa3e001d9` | `053937a7df18e398268be7495cc313a1b4e9085485cc1ea431755129dc0e9afe` |

The illustrations were generated for this project with OpenAI ImageGen on November 13, 2026 (Eastern time), using text prompts and no reference images. FFmpeg crops them to 16:9 and adds a slow camera move and short fades at 960×540, 24 fps. The clips have no audio tracks. The imagery was generated for this project without supplying third-party assets or claiming a third-party license.

## Victory prompt

Wide 16:9 landscape illustration for the victory cinematic of Tactics Guru, an isometric medieval fantasy tactics RPG. Rich subtly textured hand-painted fantasy game concept art with broad painterly shapes, earthy gold and deep forest green. A generic party of three adult adventurers (sword-and-shield fighter, hooded ranger with a bow and robed mage carrying a staff) celebrating their victory at twilight in a forest ruin, striking a joyous toast around a small campfire, visibly exuberant body language. Medium-wide cinematic composition with the group in the central area, atmospheric hills and stone walls layered in depth. Warm lantern and fire light. Polished readable silhouette at small display size. Edge-to-edge image, no text, logos, borders, lettering or UI. This is the base art for a slow camera push-in.

## Defeat prompt

Wide 16:9 landscape illustration for the defeat cinematic of Tactics Guru, an isometric medieval fantasy tactics RPG. Rich subtly textured hand-painted fantasy game concept art with broad painterly shapes, smoky slate blue and muted ochre. A generic party of three surviving adult adventurers (sword-and-shield fighter, hooded ranger with a bow and robed mage carrying a staff) retreating to a camp from stormy forest ruins, weary upright silhouettes seen from behind walking away along a muddy path. Ranger helps fighter walk. A warm distant lantern implies safety ahead. Medium-wide cinematic composition with the group in the central area, atmospheric hills and stone walls layered in depth. Somber, quiet, safe for all ages. Edge-to-edge image, no text, logos, borders, lettering or UI, no grave markers, bodies or blood. This is the base art for a slow camera push-in.
