# Menu and battlefield score

Original instrumental cues for #1137, one 64-second source per setting from ElevenLabs Music v2. The generation IDs identify the takes in the project workspace. Each basename below maps to `public/audio/themes/<basename>.mp3`. Only the mastered loops ship.

| File | Title | Musical direction | Seconds | Bytes | Generation ID |
| --- | --- | --- | ---: | ---: | --- |
| `menu` | A Map of Stars | Horn and harp waltz for the first glimpse of the valley | 50.033 | 601076 | `6JnVhIUZ0SIJeuhFagLw` |
| `grassland` | Sunlit Charge | Open horn fifths and cantering fiddle | 51.98 | 624404 | `Uq9pZ9ojz08aMpIPJZgq` |
| `forest` | Between the Pines | Uneven woodwind pulse and plucked strings | 54.552 | 655220 | `mMOHqmdFEjKZOyXC8ZRV` |
| `desert` | The Brass Mirage | Oud, ney and dry hand drums | 49.981 | 600500 | `Jg1x3C5UHClq7iRg3Fmb` |
| `wetlands` | Reed Snare | Lurching clay drum and sliding strings | 55.823 | 670484 | `eXPVoY25NyvBCdl7dIxi` |
| `underdeep-caverns` | The Crystal Fault | Crystalline echoes above a low heartbeat | 57.612 | 692084 | `0Q4sx8of3pG1HbgVwldk` |
| `quarry` | Nine Hammer Blows | Heavy stone percussion and short brass accents | 54.036 | 649172 | `b4hyNmR53P1rqg872TqD` |
| `graveyard` | Pale Procession | A crooked funeral dance with bells | 60.105 | 722036 | `aAOhvdL8jcRkfkgUq4c4` |
| `ember-wastes` | Black Kiln | Rushing strings, growling brass and toms | 61.782 | 742196 | `FEvISFIpYGB5KE1r94Sb` |
| `winter-tundra` | White Standard | Exposed harmonics and bowed lyre | 55.188 | 662996 | `bI4IfGClQajCDTQ2Khd8` |
| `storm-coast` | Breakers | Tumbling fiddle and concertina over rolling drums | 50.319 | 604532 | `Kl9np1XfMYBwo3fREhd6` |
| `shattered-citadel` | Broken Oath | A broken march for organ and low brass | 50.18 | 602804 | `BgnHN0sbXpmoJwDI2IUM` |
| `forest-ruins` | Mossbound | Mandolin pulse under a watchful reed call | 59.458 | 714260 | `GZAN3YD9t6M4kSi4KfY7` |
| `woodland-crossing` | Ford at Dawn | Rippling harp and a quick jig across the ford | 57.951 | 696116 | `Mn7UodBQHoLFJE2Ituwh` |
| `ruined-approach` | The Last Stair | Rising brass over a five-beat siege rhythm | 50.176 | 602804 | `0Y0MPvY8YMdMdBUy5UXb` |
| `pyramid` | Skip a Step | Springy kalimba, square waves and pizzicato | 56.251 | 675668 | `wmGgDllmkxl3yfLUJTou` |

## Selection

The generated biome takes precedence over the encounter name. Different generator versions and hazard variants share a setting. Older patrols and guardians follow the same terrain mapping as the scenery. Forest Ruins, Woodland Crossing and Ruined Approach have individual themes. The Hobgoblin formation reuses Woodland Crossing's board. Unknown locations stay silent. The [exploration pieces](dungeon-music.md) remain separate.

## Mastering

Decode to 48 kHz stereo and high-pass at 32 Hz. Match sections near opposite ends by their spectral bands and rhythmic accents, refine the alignment by waveform correlation, then overlap 800 ms with equal-power fades. Rotate the loop to a quiet spot away from the overlap and taper its endpoints over 2 ms. Set integrated loudness to −23.5 LUFS before encoding with FFmpeg 9.0.2, libmp3lame at 96 kb/s with a Xing header.

Decoded masters measure −23.94 to −23.90 LUFS with sample peaks at or below −7.23 dBFS. All 16 preserve the selected frame counts in FFmpeg. Native media loops can still have device-dependent gaps. Each selected download fits the 768 KiB music allowance. The existing 32 KiB limit on short battle effects is independent.

Run `npm run test:unit -- tests/unit/battleMusic.test.ts` for coverage of generated profiles, older board IDs, file inventory, distinct recordings and byte limits.
