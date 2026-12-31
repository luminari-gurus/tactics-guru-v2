# Optional dungeon music (#180)

## Policy and provenance

Settings stores independent `tactics-guru:audio:music` and `tactics-guru:audio:sfx`
keys outside saves. Both channels are on until the player turns one off. On write failure Settings reports
tab storage or, if that also fails, a page-only change. An enabled channel
does not unlock media by itself. Exploration music waits for a map gesture and SFX still uses the
existing Phaser unlock, Retry sound and no-backlog path.

On the exploration map, odd `(run seed XOR floor depth)` selects **Lantern**;
even selects **Hollow**. Adjacent floors alternate, and revisiting or resuming
uses the same track. No RNG calls or persisted variant fields. Dialogs, hidden
pages and blur pause the loop. Leaving exploration releases it, including during
loading, battles, rewards and page teardown. The [menu and battle score](battlefield-music.md) shares the music setting.
Map inspection remains silent. Failure or a 6.5-second startup timeout
offers a gesture retry rather than blocking play.

## Exploration score (#1122)

Both pieces are original instrumental performances generated with Sound on
2026-12-31. Each starts from a 64 s, 48 kHz stereo WAV (12,288,044 bytes).
Only the mastered MP3s in `public/audio/music` ship. The budget is 768 KiB
per selected track, separate from the 32 KiB combined battle budget. The
browser may issue several byte-range requests for one URL. There is no menu
preload or second simultaneous track.

| Floor variant | Sound | Loop | Bytes | SHA-256 |
| --- | --- | ---: | ---: | --- |
| Lantern | Plucked strings and answering flute | 59.82 s | 718,580 | `046a84d44474216999b06dfed5269bb7182f7b401cc02e530502418f38ccd349` |
| Hollow | Sparse low drum, flute and bowed strings | 60 s | 720,596 | `3e4d59dc70fac7499d0138f8b829d7e03a55ba9f655330dcabf62a7c4725c387` |

<details>
<summary>Source and mastering record</summary>

**Lantern** · WAV SHA-256 `a5029a278f60dba51a288765a5e3f23f9536b157728a47df2d2c188296898966`

> Original instrumental fantasy tactics RPG exploration soundtrack "Lantern". Intimate live chamber ensemble in a warm stone gallery, a little brave and curious, soft flowing 4/4 at 80 bpm. Steady but spacious, 20 bars of gently interlocking finger-picked gut string lute, rounded pizzicato cello, breathy wooden alto flute and soft viola harmonics. A small ascending three-note question in D dorian is answered by a descending turn. D minor add9, G over D, C major 7, back to an open D fifth. A few quiet hammered dulcimer glints catch the light over a soft low string pulse, exchanging lines with the flute, long rests, nuanced natural live dynamics and a lovely wide stereo room. A looping piece: already moving on the first beat, vary the motif through the middle, return to the opening D figure for the last two bars, steady level and open ending for a seamless repeat. Clear warm acoustic texture, no vocals, no sound effects, no drum kit, no big climaxes.

**Hollow** · WAV SHA-256 `98c81872c3b90f7ba213f2c857e4f0b04b05a75c593773dd590e49206a70124b`

> Original instrumental fantasy tactics RPG exploration score "Hollow". You are exploring a flooded underground cathedral full of moonlight. Haunting and gently suspenseful, beautiful instead of scary. A restrained live acoustic chamber group in rich natural stereo, deep warm bowed cello and viola harmonics, hushed bass flute, rippling soft plucked lute harmonics and delicate glassy dulcimer touches. 64 bpm, four beats per bar. Open D drone; D minor to B flat major seven, G minor, A sus4, D minor. A little falling three-note flute figure floats over plucked syncopation, then moves to the cello, long spaces between phrases. Quiet low frame drum heartbeat played with fingers. Consistent soft energy, expressive bow detail, uncluttered with air and shadow. Already in motion from the very first beat, evolving middle, return to that open D fifth and pulse near the end to repeat seamlessly. No vocals, no effects, no dramatic ending, no trailer hits, no synth beat, no fade out.

Offline processing used a second-order Butterworth high-pass at 35 Hz, with
Lantern's side signal multiplied by 0.83. Wrap the tail beyond the loop point
under the start with an equal-power fade (320 ms for Lantern, 430 ms for Hollow).
Rotate right by 4,050 and 3,588 samples respectively to put the file boundary
at a quiet point before the beat. Taper both edges over 2 ms with squared sine
ramps. Match each to −23.5 LUFS before 24-bit PCM export. Encode with FFmpeg 9.0.2
in the scratch directory for each basename.

```sh
ffmpeg -i "$name.wav" -map_metadata -1 -c:a libmp3lame -b:a 96k -write_xing 1 -bitexact "$name.mp3"
```

Decoded exports measure −23.94 LUFS each. Sample peaks are −8.10 dBFS
and −3.77 dBFS respectively. Both retain the intended frame counts with
gapless decoding. The decoded repeat joins were auditioned separately.
Native playback may still introduce a device-dependent gap.

</details>

## Historical measurements for the previous score (#180)

The original 14.4 s mono loops were 29,169 bytes each. The measurements
below cover that version only.

Compared `d9100fe1` with runtime `ad30e0a8` in Vite production preview on the same
Linux host, Chromium 156.0.8078.4, four cold contexts per route, alternating order,
HTTP cache disabled, pinned seed 28. Startup is milliseconds to the first animation
frame following menu/map insertion. Resource Timing transfer bytes exclude HTML.
Used JS heap in bytes comes from Chromium after GC 450 ms later. For music, the
same page then received a mouse click on Enable music and was measured again
450 ms after playback started.

| Route / revision | Requests | Transfer | Startup samples (ms) | Used JS heap samples (bytes) |
| --- | ---: | ---: | --- | --- |
| Menu / main | 23 | 498210 | 302, 224, 172, 165 | 2413504, 2413840, 2398660, 2413672 |
| Menu / candidate | 23 | 498670 | 186, 267, 180, 161 | 2414424, 2422016, 2414424, 2399540 |
| Dungeon / main | 29 | 244675 | 305, 465, 313, 769 | 2939240, 2937564, 2937560, 2938420 |
| Dungeon / candidate | 29 | 245712 | 278, 342, 474, 571 | 2946124, 2951212, 2945920, 2976656 |
| Dungeon / playing | 30 | 275181 | same document | 3002288, 3007368, 3002060, 3032796 |

No music bytes at startup. The extra request transferred 29,469 bytes including
headers; enabling cost about 56 KB of JS heap including interaction. Native media
buffers are not part of that measurement (one complete 16-bit mono PCM loop would
be 460,800 bytes). Startup medians were 198 → 183 ms for menu and 389 → 408 ms
for dungeon on a contended host; these samples do not establish a speedup or
certify frame budgets. An earlier locator-driven probe included the automation
helper's heap, so the table uses direct mouse input instead. Browser playback
and emulated touch are not physical-device audibility tests.
