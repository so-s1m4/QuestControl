"""Neural character voice used by the speech service and its prepared hint audio."""
from functools import lru_cache
import json
from pathlib import Path
import subprocess

import numpy as np

import onnxruntime as ort
from piper_tts import PiperVoice, SynthesisConfig
from piper_tts.config import PiperConfig

VOICE_MODELS = {
    "de": "de_DE-thorsten_emotional-medium",
    "ru": "ru_RU-denis-medium",
    "en": "en_US-joe-medium",
}


@lru_cache(maxsize=1)
def load_voice(language, directory):
    # Keep one narrator resident alongside Whisper, within the room service's CPU quota.
    model = Path(directory) / (VOICE_MODELS[language] + ".onnx")
    config = PiperConfig.from_dict(json.loads(Path(str(model) + ".json").read_text()))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    return PiperVoice(session=session, config=config)


def process_audio(samples, rate, filters, output_format="f32le"):
    output = ["-ar", str(rate)] if output_format == "f32le" else ["-ar", "44100", "-b:a", "160k"]
    return subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1",
         "-i", "pipe:0", "-af", filters, *output, "-f", output_format, "pipe:1"],
        input=np.asarray(samples, dtype="<f4").tobytes(), capture_output=True, check=True, timeout=15,
    ).stdout


def shape_sentence(samples, rate, frost, rng):
    # The approved question lifts slightly before falling on its final stressed word.
    active = np.flatnonzero(np.abs(samples) > .008)
    if not active.size:
        return np.empty(0)
    samples = samples[max(0, active[0] - 900):active[-1] + 1500]
    contour = np.array([.95, .90, .96, .84]) - (.025 if frost else 0)
    anchors = np.linspace(0, len(samples) / contour.mean(), len(contour))
    positions = np.cumsum(np.interp(np.arange(int(len(samples) / contour.min()) + 1), anchors, contour))
    voice = np.interp(positions[positions < len(samples)], np.arange(len(samples)), samples)

    def filtered(signal, filters):
        return np.frombuffer(process_audio(signal, rate, filters), dtype="<f4")

    # The growl follows the energy in voiced syllables, leaving consonants clear.
    low = filtered(voice, "highpass=f=65,lowpass=f=480")
    window = min(360, len(low))
    envelope = np.sqrt(np.convolve(low ** 2, np.ones(window) / window, "same"))
    time = np.arange(len(voice)) / rate
    knots = np.arange(0, time[-1] + .12, .10)
    drift = np.interp(time, knots, rng.uniform(-1, 1, len(knots)))
    frequency = 49 + 6 * np.sin(2 * np.pi * 1.35 * time) + 8 * drift + 13 * np.minimum(envelope, .45)
    cycles = np.cumsum(frequency / rate)
    pulses = np.exp(-(cycles % 1) * 12) * (1 - .49 * (np.floor(cycles) % 2))
    texture = pulses * (1 + .42 * np.sin(2 * np.pi * 29 * time)) + .037 * rng.normal(size=len(time))
    throat = filtered(texture, "highpass=f=60,equalizer=f=245:t=q:w=1.6:g=7,equalizer=f=690:t=q:w=2:g=9,lowpass=f=1450")
    lead = filtered(voice, "highpass=f=59,equalizer=f=320:t=q:w=1:g=-2,equalizer=f=2750:t=q:w=1:g=2")
    return lead + 1.65 * envelope * np.tanh(3.4 * throat)


def render_voice(text, language, frost=False, directory="/voices"):
    voice = load_voice(language, directory)
    rate = voice.config.sample_rate
    performance = SynthesisConfig(speaker_id=4 if language == "de" else None,
                                  length_scale=1.09 if frost else 1.05, noise_scale=.64, noise_w_scale=.62)
    rng = np.random.default_rng(116)
    parts = []
    for chunk in voice.synthesize(text, syn_config=performance):
        sentence = shape_sentence(chunk.audio_float_array, rate, frost, rng)
        if sentence.size:
            parts.extend([sentence, np.zeros(round(rate * .20))])
    if not parts:
        raise ValueError("No speech in hint")
    return process_audio(np.concatenate(parts), rate, "loudnorm=I=-16:TP=-1.5:LRA=8", "mp3")
