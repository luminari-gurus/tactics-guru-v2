# Optional dungeon music (#180)

## Policy and provenance

Settings stores independent `tactics-guru:audio:music` and `tactics-guru:audio:sfx`
keys outside saves. Both channels are on until the player turns one off. On write failure Settings reports
tab storage or, if that also fails, a page-only change. An enabled channel
does not unlock media by itself. Music waits for a map gesture and SFX still uses the
existing Phaser unlock, Retry sound and no-backlog path.

On the exploration map, odd `(run seed XOR floor depth)` selects **Lantern**;
even selects **Hollow**. Adjacent floors alternate, and revisiting or resuming
uses the same track. No RNG calls or persisted variant fields. Dialogs, hidden
pages and blur pause the loop. Leaving exploration releases it, including during
loading, battles, rewards and page teardown. Menu, map inspection, standalone
battles and short runs have no music. Failure or a 6.5-second startup timeout
offers a gesture retry rather than blocking play.

The two original 14.4-second pieces use only synthesized fifths and bells.
Run `python3 scripts/generate-dungeon-music.py` with FFmpeg/libmp3lame to rebuild
them from the included score. No samples, legacy tracks or new runtime packages.
Each mono 16 kHz MP3 is 29,169 bytes (58,338 total); only one is requested on
activation. The eight battle cues remain 11,741 bytes together (32 KiB cap).

## Local measurements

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
