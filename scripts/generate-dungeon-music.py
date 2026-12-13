"""Original exploration loops. Run python3 scripts/generate-dungeon-music.py
from the repository root with ffmpeg/libmp3lame. No samples or external music.
"""
import math
from pathlib import Path
import struct
import subprocess

RATE = 16000
BEAT = .90
# Four slow bars of bowed fifths and soft plucked bells (MIDI pitches).
SCORES = {
    'lantern': [(50, 69, 74, 76), (45, 76, 72, 69), (48, 67, 72, 74), (43, 71, 69, 62)],
    'hollow':  [(40, 71, 67, 64), (48, 64, 67, 74), (43, 69, 62, 59), (47, 66, 64, 59)],
}


def note(pitch, elapsed, bowed=False):
    if elapsed < 0:
        return 0
    phase = math.tau * 440 * 2 ** ((pitch - 69) / 12) * elapsed
    if bowed:
        envelope = max(0, min(1, elapsed / .40, (4 * BEAT - elapsed) / .75))
        return .045 * envelope * (math.sin(phase) + .28 * math.sin(2 * phase))
    envelope = min(1, elapsed / .018) * math.exp(-2.6 * elapsed)
    return .075 * envelope * (math.sin(phase) + .23 * math.sin(phase * 2.01))


out = Path('public/audio/music')
out.mkdir(parents=True, exist_ok=True)
for title, bars in SCORES.items():
    samples = bytearray()
    for root, a, b, c in bars:
        for i in range(round(4 * BEAT * RATE)):
            t = i / RATE
            pad = note(root, t, True) + .6 * note(root + 7, t, True)
            bells = note(a, t) + note(b, t - 1.5 * BEAT) + note(c, t - 2.5 * BEAT)
            sample = pad + bells * min(1, (4 * BEAT - t) / .2)
            samples.extend(struct.pack('<h', round(sample * 32767)))
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 's16le',
                    '-ar', str(RATE), '-ac', '1', '-i', 'pipe:0', '-map_metadata', '-1',
                    '-c:a', 'libmp3lame', '-b:a', '16k', '-write_xing', '1',
                    str(out / f'{title}.mp3')], input=samples, check=True)
