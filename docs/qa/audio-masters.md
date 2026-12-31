# Audio masters for #1122

The [score](../dungeon-music.md) plays during exploration. In battle,
[the manifest](../../src/audio/battleCues.ts) maps committed events to the
eight mono MP3s below. The existing player plays one at a time at half gain.
The bank uses 32,320 of 32,768 bytes. Durations below are decoded lengths,
excluding encoder padding. The playback watchdog also checks the browser's
actual duration.

| Cue | ms | Bytes | Peak dBFS | SHA-256 |
| --- | ---: | ---: | ---: | --- |
| move | 168 | 2,180 | -7.7 | `67db53129466926c6cc27a4299bfe9ac8018987b1a2a5018e7c98ce2368e79e1` |
| miss | 180 | 2,420 | -7 | `49787621ddf1e70a935e613b849d7a1576aafbbe9e5e86ac6788598661ffc94c` |
| hit | 185 | 2,420 | -2.9 | `b27fd450628ce8eec6f7dc9c79f62b7db20e5e43ffe3383b667f55262e640940` |
| critical | 272 | 4,052 | -5.4 | `51587ca555ba1458abba8c51939526baa5c91d69f9b61f028c3145a5bb77e6d4` |
| magic | 296 | 4,340 | -5.3 | `f37cdaa93f381e581eb80d68a39b745e6dc1487d725aa88bdf8159339c362d90` |
| unit-defeat | 294 | 3,620 | -5.6 | `6a70453fbd9433759285b5999e0c6a61c0ae25b32d242128ef6155bda04a5c7c` |
| victory | 495 | 6,644 | -6.6 | `c8c918d48f78a2577af8668754a3d5d170b2d1efdb8637ab68fc5cc63ae93185` |
| loss | 495 | 6,644 | -6.8 | `41e8c3492989d7db8198048afd8020bc904f16c658b763a9f7408482fb8d932c` |

A quiet boot and buckle mark movement. Miss has air without contact. Hit
has a dry wood crack, while a critical adds a bright steel ring. Magic rises
through three glass pitches. A staggered armor fall separates a defeated unit
from the ending. Victory answers with a bright chord and loss drops into a
lower string register. The same glass strike ties the pitched cues together.

## Sources

Original sound design, 2026-12-31. The tables identify the source bytes used
for editing. Only the mastered exports belong in the repository. No provider
is contacted by the game, tests or build.

<details>
<summary>Sound source takes, 48 kHz stereo WAV</summary>

| Take | Bytes | SHA-256 | Generation description |
| --- | ---: | --- | --- |
| step | 153,644 | `0d5a22009322ca62c610f17632447a4d16e531ae3349857ab7ebf0623b0d7396` | Close isolated studio foley, a single adventurer boot takes one firm soft footstep onto a gritty stone tile with the faint leather gear creak and a tiny buckle jingle. One tight contact immediately at the start, low heel body, crisp dusty scuff. No ambience, music or voice. |
| swish | 153,644 | `50c95632a72e82a6a6b18a38d6c8350510a8e79d66805e77f81cc6c86dfa07b9` | Extremely quick single sword swing cutting cleanly through air right past the listener, a sharp whispered metallic swish swooping downward with no contact, very fast attack at start and sweet thin air tail, isolated dry game foley on silence. No impact or ringing, no voice, no music. |
| strike | 153,644 | `85aad0ed44b8fb7f6d7c0ed5f062cc2e33c64077bb19141b0de126794e1957e0` | Single punchy melee hit, close dry studio foley of an iron mace striking a hard leather shield reinforced with wood. A fast sharp woody crack and solid weighty deep thwack at once, metallic edge tick, quick decay to silence. One impact, no echo, no voices, no music. |
| steel | 153,644 | `82959461d1119ee8fd8dca0cebdf02d8a67eef9deaea0f1e32b48ac5ea36bf5e` | One very bright, acute steel-on-steel sword clash already striking at time zero. Hard percussive metallic crunch with a clear little ringing zing and short gritty shatter decay, close dry cinematic fight foley, no voice, no music. |
| spell | 153,644 | `eaea7a9673427e2cf791aacc4a2f811f7272b9ef2c468c4e0936bc9ffed93d08` | One fast magical projectile fires immediately. Tiny compressed glass crystals and a bright whistling upward zip of electric air, accelerating rapidly with little sparkling particles trailing, crisp soft fizz, clean short decay. Isolated dry stereo fantasy spell sound, no music, no voice. |
| fall | 153,644 | `d9b66ec9bad40696fbbde92afd3db36617058b08a0b7eddf8f3dd90b9cdd9d7e` | One armored figure falls onto stone, a low double thud with loose plate mail giving a small rattle of metal on rock at the end. Close single dry cinematic armor foley, starts immediately, weighty, brief and final. No voice, no music. |
| win | 422,444 | `b2fb763f6ed390f72a3088316ca79525529ba38220d65eacc673456d63a5e7e9` | Instrumental music, an exuberant short acoustic fantasy RPG victory fanfare. Strong bright punchy staccato orchestral D major chord hit at the very start! Plucked harp and a ringing hammered dulcimer play an upward flourish with triumphant French horns and one skin drum accent, ending on a ringing high note. Very quick clean major cadence with a short natural hall decay. Warm cinematic stereo, no voices. |
| loss | 230,444 | `2485d4fd3df4cfc8d0ce48b668dbd330115f58ac5017798fa176053ef22f962c` | Original compact musical sting, the sound of a lost battle in a fantasy tactics game. A low bowed cello and mournful muted horn play a short downward two-note gesture, landing on a dark minor chord with a soft drum underneath. Immediate attack at start, solemn and resolved within half a second, then decay into silence. Intimate cinematic studio recording. Instrumental only. |
| unlock | 153,644 | `2ef4a59d15535bc89f8ff1ab34af0062fad737db54b3eff1fcf7c0fb589b5286` | An isolated single delicate struck glass bell, soft felt mallet, like a small enchanted crystal being touched. Warm body with a brief airy high sparkle, clear attack right at the beginning and a quick sweet natural decay. Close up studio foley on silence, no background or voice, no music. |

</details>

<details>
<summary>ElevenLabs Foley takes, 44.1 kHz MP3</summary>

Each source uses `eleven_text_to_sound_v3`, 0.5 seconds, prompt influence
0.42, loop off and `mp3_44100_128`. Each returned 8,820 bytes, audio/mpeg,
with a character cost of 5.

| Take | SHA-256 | Generation description |
| --- | --- | --- |
| estep | `296c295735a41a258c8b0763352fe4f703bed09a0b7e7f5d208816a7e58dcfa0` | One firm leather boot lands on gritty flagstone, a short detailed crunch with a tiny buckle tick. Close dry medieval footstep, immediate contact, clean silence after. |
| eswish | `385da5e332cc2e7af280fa6ef022d284eeac056b44f84411b787b5699e331754` | One quick sharp air slice of a longsword barely missing the listener, metallic hiss with a lower swishing tail. Dry isolated foley. No contact or impact. |
| estrike | `fe32db5ff00fb0ab11ea921b0d40564287fbc8c66fd7bd6188b80a0855d5812b` | One hard powerful sword strike into a thick wooden shield. Immediate tight splintering crack over a bassy punch, very short dry tail. Close studio fight foley. |
| esteel | `759005d7311bd5aaa6dba522cb53d2747ff0680519fbfcc4566f037f1bb24aac` | Single crisp cut of a steel sword biting through plate armor. Loud metallic slash, very sharp bright ringing edge, tiny sharp debris. Tight dry impact at the start, no voice. |
| espell | `8ce04c665919e5ba0e16bdbd1c2e2d97644e8c97ad87ba8c11adc1b47d40972b` | An arcane magic bolt launches instantly with a pitched up fizzing crystalline whoosh and a tiny shower of glittering sparks, compact magical projectile, no music. |
| efall | `71e4d0663743366091212a59665550b4911086a218067f323cf455fe168855b5` | Single heavy piece of chainmail armor collapses in a heap onto a stone floor. Compact falling metallic clatter, low dull thump, dry isolated foley, no voice. |

</details>

## Offline edit

Downmix to mono and resample the 44.1 kHz takes to 48 kHz (polyphase 160/147).
Trim each source, change speed by Fourier resampling, then apply a second-order
Butterworth bandpass. Peak-normalize each layer to its weight and fade in for
2.5 ms. The first loss layer is trimmed to 188 ms with a 35 ms fade. The buckle
in move lasts 93 ms with the same fade.

<details>
<summary>Layer settings for each cue</summary>

In order, each row gives the source, trim from start (ms), offset in mix (ms),
speed multiplier, weight, low and high cutoff (Hz), then optional length (ms).

```text
move
  estep 14 0 1.04 0.85 88 6500
  step 402 4 1 0.95 120 10300
  efall 46 46 1.38 0.23 3400 10500 93
miss
  swish 164 0 0.95 0.79 180 12500
  eswish 115 7 1.11 0.53 640 11400
  swish 169 4 0.62 0.64 90 5500
hit
  strike 49 2 0.95 1 61 13700
  estrike 0 0 1.04 0.79 110 10600
  estep 21 10 0.71 0.44 65 620
critical
  strike 47 0 0.78 1 60 13500
  steel 37 0 0.93 0.73 340 12500
  esteel 25 11 0.83 0.65 390 12100
  estrike 0 4 0.69 0.61 75 2100
magic
  spell 127 0 1.16 0.73 250 14800
  espell 0 0 1.19 0.69 95 8800
  unlock 18 16 0.75 0.22 500 7800
  unlock 18 75 1.123 0.3 580 8600
  unlock 18 124 1.497 0.21 570 8400
unit-defeat
  fall 39 0 0.84 0.98 55 8600
  efall 16 50 0.81 0.45 235 10500
  estep 15 116 0.77 0.94 50 940
  step 403 184 0.68 0.77 95 3200
victory
  win 12 0 1 1 70 14200
  unlock 17 23 0.84 0.15 540 6500
  unlock 17 95 1.122 0.19 500 7200
  unlock 17 165 1.413 0.14 500 8900
loss
  loss 23 0 1 0.98 53 12100 188
  loss 279 143 0.75 1 57 11100
  loss 263 157 0.5 0.27 70 4100
  espell 0 144 0.65 0.37 50 290
```

</details>

Sum to the cue duration, high-pass at 52 Hz and soft-limit with
`tanh(1.52 × sample / peak)`. Apply a 4 ms attack and a squared cosine release
over the last 30% of each effect or 47% for the two endings. Set RMS targets
in table order to -19.4, -21.5, -16.6, -16.7, -18.4, -17.6, -17.7, -17.8 dBFS with a
0.77 sample peak ceiling. Export 24-bit PCM and encode with FFmpeg 9.0.2.
Use 96k for critical, magic, victory and loss and 80k for the others.

```sh
ffmpeg -i "$name.wav" -map_metadata -1 -c:a libmp3lame -b:a "$rate" -write_xing 1 -bitexact "$name.mp3"
```

Checked each decoded export for duration, onset and peak, then listened to
the effects singly and in sequences including a critical, defeat and victory.
The highest four-times oversampled peak was −2.9 dBFS before game gain.
