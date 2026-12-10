"""Neural character voice used by the speech service and its prepared hint audio."""
from functools import lru_cache
import io
import json
from pathlib import Path
import subprocess
import wave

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


def render_voice(text, language, frost=False, directory="/voices"):
    voice = load_voice(language, directory)
    # The German recording set includes performed emotions. Use the actor's stern
    # delivery for winter and his quieter, neutral delivery for frost.
    speaker = (4 if frost else 1) if language == "de" else None
    performance = SynthesisConfig(speaker_id=speaker, length_scale=1.12 if frost else 1.07,
                                  sentence_silence=.25 if frost else .19)
    wav = io.BytesIO()
    with wave.open(wav, "wb") as output:
        voice.synthesize_wav(text, output, syn_config=performance)
    # Shift the resonances and pitch together, then restore the actor's pacing.
    # Leave the consonants in front of the low voice; no echo or doubled speech.
    pitch = {"de": .86, "ru": .94, "en": .92}[language] - (.045 if frost else 0)
    rate = round(voice.config.sample_rate * pitch)
    filters = (f"asetrate={rate},aresample=44100,atempo={1/pitch:.5f},highpass=f=58,bass=g=2:f=145,"
               "equalizer=f=270:t=q:w=1:g=-2,equalizer=f=2700:t=q:w=1:g=2,"
               "alimiter=limit=0.93:level=false:latency=true")
    return subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "wav", "-i", "pipe:0",
                           "-af", filters, "-ac", "1", "-f", "mp3", "-b:a", "96k", "pipe:1"],
                          input=wav.getvalue(), capture_output=True, check=True, timeout=15).stdout
