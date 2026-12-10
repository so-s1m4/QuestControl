"""Private, single-worker speech service. Audio stays in bounded process memory."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import audioop
import json
import subprocess
from vosk import Model, KaldiRecognizer, SetLogLevel

SetLogLevel(-1)
versions = {"ru": "small-ru-0.22", "de": "small-de-0.15"}


# Load each supported language before opening the service port.
models = {lang: Model("/models/vosk-model-" + version) for lang, version in versions.items()}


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
            if lang not in versions or not 0 < size <= 1500000:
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
                pcm = trim_quiet_edges(pcm)
                rec = KaldiRecognizer(models[lang], 16000)
                rec.SetWords(True)
                segments = []
                for i in range(0, len(pcm), 8000):
                    if rec.AcceptWaveform(pcm[i:i+8000]):
                        segments.extend(json.loads(rec.Result()).get("result", []))
                segments.extend(json.loads(rec.FinalResult()).get("result", []))
                body = json.dumps({"text": " ".join(w["word"] for w in segments),
                                   "unclear": not segments or any(w["conf"] < .55 for w in segments)}).encode()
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
