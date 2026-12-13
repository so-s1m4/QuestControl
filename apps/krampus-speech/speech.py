"""Private speech service with independent recognition and synthesis workers. Audio stays in bounded process memory."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
import json
import re
import subprocess
from krampus_voice import render_voice
from sturm_voice import MAX_PCM_BYTES, render_sturm
import numpy as np
import sherpa_onnx
import langid
from faster_whisper import WhisperModel
from faster_whisper.tokenizer import Tokenizer
from faster_whisper.vad import get_speech_timestamps, VadOptions

recognition = Lock()
synthesis = Lock()

languages = {"de", "ru", "en"}
vocabulary = {
    "ru": "решётка, прутья, маска, верёвка, медведь, подставка, руны, стол, котёл",
    "de": "Gitter, Gitterstäbe, Maske, Seil, Bär, Sockel, Runen, Tisch, Kessel, Sternbilder, Sternkarte, Buch, Kelch",
    "en": "gate, bars, mask, rope, bear, stand, runes, table, cauldron",
}
model = WhisperModel("/models", device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
german_context = "Deutsch in Österreich. " + vocabulary["de"]
long_speech = sherpa_onnx.OfflineRecognizer.from_transducer(
    encoder="/parakeet/encoder.int8.onnx", decoder="/parakeet/decoder.int8.onnx",
    joiner="/parakeet/joiner.int8.onnx", tokens="/parakeet/tokens.txt",
    model_type="nemo_transducer", num_threads=2)
# Load the text language classifier before accepting the first radio transmission.
langid.classify("Welche Sprache sprechen wir?")


def decode(encoded, tokenizer, vocabulary_hint):
    prompt = model.get_prompt(tokenizer, tokenizer.encode(" " + vocabulary_hint), without_timestamps=True)
    result = model.model.generate(encoded, [prompt], beam_size=3, max_length=160,
                                  no_repeat_ngram_size=4, length_penalty=.8,
                                  return_scores=True, return_no_speech_prob=True)[0]
    return tokenizer.decode(result.sequences_ids[0]).strip(), result.scores[0], result.no_speech_prob


def transcribe_original(samples):
    stream = long_speech.create_stream()
    stream.accept_waveform(16000, np.pad(samples, (1600, 4800)))
    long_speech.decode_stream(stream)
    return stream.result.text.strip()


def recognize(pcm, language):
    unknown = {"text": "", "unclear": True, "language": None}
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    original = samples
    if len(samples) < 4000:
        return unknown
    # Estimate the background over 20 ms frames, ignoring digital silence before push-to-talk.
    frames = samples[:len(samples)//320*320].reshape(-1, 320)
    energy = np.mean(frames**2, axis=1)
    active = energy[energy > 1e-8]
    if not len(active):
        return unknown
    noisy = np.quantile(active, .15) > .02 * np.quantile(active, .9)
    if not noisy:
        # Xiph RNNoise, converted for FFmpeg's arnndn. Keep some original signal for consonants.
        enhanced = run(["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "16000", "-ac", "1",
                        "-i", "pipe:0", "-af", "aresample=48000,arnndn=m=/app/rnnoise.rnnn:mix=0.85,aresample=16000",
                        "-f", "s16le", "pipe:1"], pcm)
        if len(enhanced) >= 8000:
            samples = np.frombuffer(enhanced, dtype="<i2").astype(np.float32) / 32768
    # Lift quiet handset recordings before voice detection, with bounded gain.
    peak = np.percentile(np.abs(samples), 99.5)
    samples = np.clip(samples * min(12, .5 / max(.001, peak)), -1, 1)
    speech = get_speech_timestamps(samples, VadOptions(threshold=.4, min_speech_duration_ms=120,
                                                       min_silence_duration_ms=400, speech_pad_ms=250))
    if not speech:
        return unknown
    # Push-to-talk already bounds the recording. Keep lead-in words even when
    # the detector only marks the louder, final half of a dialect question.
    detected_speech = samples[speech[0]["start"]:speech[-1]["end"]]
    samples = original
    features = model.feature_extractor(np.pad(samples, (3200, max(8000, 80000 - len(samples)))))
    encoded = model.encode(features)
    candidate = ""
    if language == "auto":
        ranked = [(token[2:-2], probability) for token, probability in model.model.detect_language(encoded)[0]]
        supported = [(lang, prob) for lang, prob in ranked if lang in languages]
        language, best = supported[0]
        if best < .15 or best < ranked[0][1] * .7 or best < supported[1][1] * 1.5:
            if language != "de":
                return unknown
            candidate = transcribe_original(original)
            if len(candidate.split()) < 4 or langid.classify(candidate)[0] != "de":
                return unknown
    if language == "de" and len(samples) >= 5 * 16000:
        candidate = candidate or transcribe_original(original)
        if len(candidate.split()) >= 3 and langid.classify(candidate)[0] == "de" and not noisy:
            return {"text": candidate, "language": "de", "unclear": False}
    if language != "de":
        features = model.feature_extractor(np.pad(detected_speech, (3200, max(8000, 80000 - len(detected_speech)))))
        encoded = model.encode(features)
    tokenizer = Tokenizer(model.hf_tokenizer, multilingual=True, task="transcribe", language=language)
    text, score, silence = decode(encoded, tokenizer, german_context if language == "de" else vocabulary[language])
    ambiguous = False
    if language == "de" and noisy and score < -.55:
        # Reuse the acoustic features. A second reading can catch a prop name or a lost negation.
        other, other_score, other_silence = decode(encoded, tokenizer, vocabulary["de"])
        words = set(re.findall(r"\w+", text.casefold()))
        alternative = set(re.findall(r"\w+", other.casefold()))
        negation = {"nicht", "nichts", "nie", "kein", "keine", "keinen", "keinem", "keiner"}
        ambiguous = (bool(words & negation) != bool(alternative & negation) or
                     len(words & alternative) < .45 * max(len(words), len(alternative)))
        # A weak recording must not acquire extra words from the character's example sentences.
        if ambiguous or max(score, other_score) < -1 or other_score + .15 >= score:
            text, score, silence = other, other_score, other_silence
    if noisy and candidate and langid.classify(candidate)[0] == "de":
        common = lambda value: set(re.findall(r"\w+", value.casefold()))
        left, right = common(text), common(candidate)
        # Retain the multilingual fallback when the German decoders disagree about a noisy turn.
        if len(left & right) >= .65 * max(len(left),len(right)) and not ambiguous:
            text = candidate
    return {"text": text, "language": language,
            "unclear": ambiguous or not text or score < -1 or silence > .7}


def run(args, data):
    return subprocess.run(args, input=data, capture_output=True, timeout=15, check=True).stdout


class Speech(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            op, lang = self.path.strip("/").split("/")
            size = int(self.headers["Content-Length"])
            limit = MAX_PCM_BYTES if op == "sturm" else 1500000
            if (lang not in languages and not (lang == "auto" and op in ("hear", "hear-pcm"))) or not 0 < size <= limit:
                return self.send_error(400)
            data = self.rfile.read(size)
            if op in ("hear", "hear-pcm"):
                if op == "hear-pcm":
                    if size % 2 or size > 469 * 1024:
                        return self.send_error(400)
                    pcm = data
                else:
                    pcm = run(["ffmpeg", "-v", "error", "-protocol_whitelist", "pipe", "-i", "pipe:0", "-t", "20",
                           "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"], data)
                with recognition:
                    body = json.dumps(recognize(pcm, lang)).encode()
                mime = "application/json"
            elif op == "sturm" or (op in ("speak", "frost") and size < 2400):
                if not synthesis.acquire(timeout=3):
                    return self.send_error(503, "Voice busy")
                try:
                    if op == "sturm":
                        body = render_sturm(data)
                    else:
                        body = render_voice(data.decode("utf-8"), lang, frost=op == "frost")
                finally:
                    synthesis.release()
                mime = "audio/mpeg"
            else:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, KeyError, subprocess.SubprocessError, RuntimeError):
            self.send_error(422)

if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8082), Speech).serve_forever()
