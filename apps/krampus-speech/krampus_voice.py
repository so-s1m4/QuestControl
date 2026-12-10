"""Local Krampus speech with the approved speaker reference and one quiet vowel accent."""
from functools import lru_cache
import json
from pathlib import Path
import subprocess

import numpy as np
import onnxruntime as ort
from piper_tts import PiperVoice, SynthesisConfig
from piper_tts.config import PiperConfig

RATE = 22050
VOICE_MODELS = {
    "de": "de_DE-thorsten_emotional-medium",
    "ru": "ru_RU-denis-medium",
    "en": "en_US-joe-medium",
}
VOWELS = frozenset("aeiouyɑɐɒæɛɜɞɘəɤɚɝɨɪɔɵœøɶʊʌɯʏ")


def session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


@lru_cache(maxsize=1)
def load_voice(language, directory):
    path = Path(directory) / (VOICE_MODELS[language] + ".onnx")
    config = PiperConfig.from_dict(json.loads(Path(str(path) + ".json").read_text()))
    return PiperVoice(session=session(path), config=config)


def spectrum(samples):
    # OpenVoice expects a periodic Hann window and 384 samples of reflection padding.
    padded = np.pad(samples, 384, mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, 1024)[::256]
    energy = np.abs(np.fft.rfft(frames * np.hanning(1025)[:-1])) ** 2
    return np.ascontiguousarray(np.sqrt(energy + 1e-6).T[None], dtype=np.float32)


@lru_cache(maxsize=1)
def character(directory):
    with np.load(Path(__file__).with_name('krampus-reference.npz'), allow_pickle=False) as data:
        return (session(Path(directory) / 'ref_encoder.onnx'), session(Path(directory) / 'converter.onnx'),
                data['speaker'], data['grain'])


def convert(samples, encoder, converter, target, rng):
    spec = spectrum(samples)
    source = encoder.run(None, {'spec': spec.transpose(0, 2, 1).copy()})[0][..., None]
    noise = rng.standard_normal((1, 192, spec.shape[2]), dtype=np.float32)
    converted = converter.run(None, {'spec': spec, 'src_se': source, 'tgt_se': target, 'noise': noise})[0][0, 0]
    # The upper band carries consonants. Keep it from the original articulation.
    dry = samples[:len(converted)]
    dry = dry * (np.linalg.norm(converted) / max(np.linalg.norm(dry), 1e-8))
    freq = np.fft.rfftfreq(len(dry), 1 / RATE)
    body = 1 / (1 + (freq / 1600) ** 10)
    return (dry + np.fft.irfft(np.fft.rfft(converted - dry) * body, n=len(dry))).astype(np.float32)


def accent_position(alignments, offset):
    """Find one primary-stressed vowel. Prefer the approved /ɔ/ in German Sockel."""
    best = None
    phones = [p.phoneme for p in alignments]
    for i, phone in enumerate(alignments):
        width = int(phone.num_samples)
        if i and phones[i - 1] == 'ˈ' and phone.phoneme in VOWELS and width >= RATE * .025:
            sockel = phones[max(0, i - 2):i + 2] == ['z', 'ˈ', 'ɔ', 'k']
            candidate = (sockel, width, offset)
            if best is None or candidate[:2] > best[:2]:
                best = candidate
        offset += width
    return best


def speak_samples(text, language, directory):
    voice = load_voice(language, directory)
    encoder, converter, target, grain = character(directory)
    config = SynthesisConfig(speaker_id=4 if language == 'de' else None, length_scale=1.05)
    rng = np.random.default_rng(116)
    parts, offset, best = [], 0, None
    for chunk in voice.synthesize(text, syn_config=config, include_alignments=True):
        if len(chunk.audio_float_array) < 256:
            continue
        converted = convert(chunk.audio_float_array, encoder, converter, target, rng)
        candidate = accent_position(chunk.phoneme_alignments or [], offset)
        if candidate and (best is None or candidate[:2] > best[:2]):
            best = candidate
        pause = np.zeros(round(RATE * .12), np.float32)
        parts.extend((converted, pause))
        offset += len(converted) + len(pause)
    if not parts:
        raise ValueError('No speech in hint')
    audio = np.concatenate(parts)
    if best:
        _, width, start = best
        n = min(len(grain), width)
        start += (width - n) // 2
        vowel = audio[start:start+n]
        if len(vowel) == n:
            # Apply the recorded grain within the vowel, with 15 ms cosine fades.
            texture = grain[:n].copy()
            fade = min(round(.015 * RATE), n // 2)
            ramp = np.sin(np.linspace(0, np.pi / 2, fade)) ** 2
            texture[:fade] *= ramp
            texture[-fade:] *= ramp[::-1]
            vowel += texture * (10 ** (-18 / 20) * np.linalg.norm(vowel) / max(np.linalg.norm(texture), 1e-8))
    return audio


def encode(samples, frost=False):
    filters = 'highpass=f=48,equalizer=f=2450:t=q:w=.85:g=1.3,loudnorm=I=-17:TP=-1.5:LRA=8'
    if frost:
        filters = 'atempo=.95,' + filters
    return subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'f32le', '-ar', str(RATE), '-ac', '1',
                           '-i', 'pipe:0', '-af', filters, '-ar', '44100', '-b:a', '160k', '-f', 'mp3', 'pipe:1'],
                          input=samples.astype('<f4').tobytes(), capture_output=True, check=True, timeout=15).stdout


def render_voice(text, language, frost=False, directory='/voices'):
    return encode(speak_samples(text, language, directory), frost)
