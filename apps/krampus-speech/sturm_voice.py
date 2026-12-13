"""The spoken Krampus preset from Die offene Tür, without the scene soundtrack."""
import subprocess

import numpy as np
import parselmouth as pm
from parselmouth.praat import call


RATE = 24000
MAX_PCM_BYTES = 45 * RATE * 2
RATE_FACTOR = .887
SPEED = 1.18


def band(x, lo, hi):
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    window = (1 - 1 / (1 + (f / lo)**6)) / (1 + (f / hi)**6)
    return np.fft.irfft(np.fft.rfft(x) * window, len(x))


def average(x, seconds):
    n = int(seconds * RATE / 2)
    sums = np.cumsum(np.pad(x, (n + 1, n)))
    return (sums[2*n + 1:] - sums[:-2*n - 1]) / (2*n + 1)


def pitch_line(samples):
    # Keep local inflections while bringing sustained vowels back to the same bass.
    sound = pm.Sound(samples, RATE)
    manipulation = call(sound, "To Manipulation", .008, 64, 315)
    tier = call(manipulation, "Extract pitch tier")
    indices = range(1, 1 + call(tier, "Get number of points"))
    times = np.array([call(tier, "Get time from index", i) for i in indices])
    values = np.array([call(tier, "Get value at index", i) for i in indices])
    if not len(values):
        raise ValueError("No voiced speech")
    call(tier, "Remove points between", 0, sound.duration)
    for at, hz in zip(times, values):
        center = np.median(values[np.abs(times - at) < .30])
        target = 76 * (center / 105)**.36 * (hz / center)**.69
        call(tier, "Add point", at, np.clip(target, 61, 126) / RATE_FACTOR)
    call([tier, manipulation], "Replace pitch tier")
    return call(manipulation, "Get resynthesis (overlap-add)").values.astype("<f4").tobytes()


def ffmpeg(data, rate, filters, *output):
    return subprocess.run([
        "ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1",
        "-i", "pipe:0", "-af", filters, *output, "pipe:1"
    ], input=data, capture_output=True, timeout=15, check=True).stdout


def mix(samples):
    raw = ffmpeg(pitch_line(samples), round(RATE * RATE_FACTOR),
                 f"aresample={RATE},atempo={SPEED/RATE_FACTOR}", "-f", "f32le")
    x = np.frombuffer(raw, "<f4").astype(float)
    x *= .54 / max(.02, np.percentile(np.abs(x), 99.5))
    voiced = np.flatnonzero(np.abs(x) > .004)
    if not len(voiced):
        raise ValueError("Silent line")
    x = np.pad(x[:voiced[-1] + int(.14 * RATE)], (0, int(.32 * RATE)))

    # Restrict the subharmonic and rasp to voiced portions so consonants stay clear.
    t = np.arange(len(x)) / RATE
    pitch = pm.Sound(x, RATE).to_pitch(.007, 53, 210)
    freq = pitch.selected_array["frequency"]
    mask = freq > 0
    if not mask.any():
        raise ValueError("No voiced speech")
    f0 = np.interp(t, pitch.xs()[mask], freq[mask])
    voice = average(np.interp(t, pitch.xs(), mask.astype(float), left=0, right=0), .034)
    rng = np.random.default_rng(433)
    chest = band(x, 62, 860)
    body = np.tanh(5 * chest) * .225
    env = np.sqrt(np.maximum(0, average(chest**2, .035)))
    flutter = band(rng.standard_normal(len(x)), 3, 17)
    phase = np.cumsum(np.pi * f0 * (1 + .11 * flutter / np.std(flutter)) / RATE)
    scrape = band(rng.standard_normal(len(x)), 240, 1600)
    rasp = (.65*np.sin(phase) + .24*np.sin(phase*.67 + 2) + .18*np.sin(phase*1.52)) * body
    rasp += .14 * env * (scrape / np.std(scrape))
    x += .24 * body + .43 * voice * rasp
    x += .08 * band(np.tanh(x * 8) - 2*x, 270, 2400)

    # Short, repeatable room reflections from the original recording preset.
    ir = rng.standard_normal(int(RATE * .32)) * np.exp(-np.arange(int(RATE * .32)) / (.061 * RATE))
    ir[:int(.014 * RATE)] = 0
    ir /= np.linalg.norm(ir)
    for ms, gain in [(19, .47), (32, -.35), (51, .28), (80, .17)]:
        ir[int(ms * .001 * RATE)] += gain
    n = len(x) + len(ir)
    x += .075 * np.fft.irfft(np.fft.rfft(band(x, 155, 3500), n) * np.fft.rfft(ir, n), n)[:len(x)]
    return x


def render_sturm(data):
    if not RATE // 5 <= len(data) <= MAX_PCM_BYTES or len(data) % 2:
        raise ValueError("Invalid 24 kHz mono PCM")
    x = mix(np.frombuffer(data, "<i2").astype(float) / 32768)
    return ffmpeg(x.astype("<f4").tobytes(), RATE,
                  "highpass=f=49,equalizer=f=255:t=q:w=1:g=-2.3,equalizer=f=3100:t=q:w=0.8:g=3,"
                  "acompressor=threshold=0.095:ratio=2:attack=7:release=90,loudnorm=I=-16:TP=-1.7:LRA=7",
                  "-ar", "44100", "-b:a", "192k", "-f", "mp3")
