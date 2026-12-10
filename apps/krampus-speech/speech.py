"""Private, single-worker speech service. Audio stays in bounded process memory."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import audioop
import json
import subprocess
import numpy as np
from faster_whisper import WhisperModel

languages = {"de", "ru", "en"}
model = WhisperModel("/models", device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)


def recognize(pcm, language):
    samples = np.frombuffer(trim_quiet_edges(pcm), dtype="<i2").astype(np.float32) / 32768
    if len(samples) < 4000:
        return {"text": "", "unclear": True, "language": None}
    segments, info = model.transcribe(samples, language=None if language == "auto" else language,
                                      beam_size=2, condition_on_previous_text=False, vad_filter=True,
                                      vad_parameters={"min_silence_duration_ms": 400})
    if info.language not in languages or info.duration_after_vad < .25 or info.language_probability < .5:
        return {"text": "", "unclear": True, "language": None}
    parts = list(segments)
    text = " ".join(s.text.strip() for s in parts).strip()
    return {"text": text, "language": info.language,
            "unclear": not text or any(s.avg_logprob < -1 or s.no_speech_prob > .7 for s in parts)}


def trim_quiet_edges(pcm):
    frame = 640  # 20 ms of mono s16le at 16 kHz
    voiced = [i for i in range(0, len(pcm), frame) if audioop.rms(pcm[i:i+frame], 2) >= 70]
    if not voiced:
        return b""
    return pcm[max(0, voiced[0]-12*frame):voiced[-1]+13*frame]


def run(args, data):
    return subprocess.run(args, input=data, capture_output=True, timeout=15, check=True).stdout


class Speech(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            op, lang = self.path.strip("/").split("/")
            size = int(self.headers["Content-Length"])
            if (lang not in languages and not (lang == "auto" and op in ("hear", "hear-pcm"))) or not 0 < size <= 1500000:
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
                body = json.dumps(recognize(pcm, lang)).encode()
                mime = "application/json"
            elif op in ("speak", "frost") and size < 2400:
                wav = run(["espeak-ng", "--stdout", "-v", lang, "-p", "16" if op == "frost" else "26", "-s", "138", "--stdin"], data)
                body = run(["ffmpeg", "-v", "error", "-i", "pipe:0", "-af", "aecho=0.85:0.65:38:0.18",
                            "-f", "mp3", "-b:a", "64k", "pipe:1"], wav)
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

HTTPServer(("0.0.0.0", 8082), Speech).serve_forever()
