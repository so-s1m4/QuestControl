"""Constrain the character voice to approved clue content and harmless forms of address."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from llama_cpp import Llama, LlamaGrammar
from topics import TopicMatcher

matcher = TopicMatcher("/topics/model_quint8_avx2.onnx", "/topics/tokenizer.json")
model = Llama(model_path="/model.gguf", n_ctx=2048, n_threads=2, n_threads_batch=2, verbose=False)
grammar = LlamaGrammar.from_string('root ::= [0-2]', verbose=False)


prefix = ("<|im_start|>system\nKrampus: choose an address. 0 plain, 1 listen carefully, 2 travellers. "
          "Avoid repetition. Reply with one digit.<|im_end|>\n<|im_start|>user\n")
model(prefix + "{}<|im_end|>\n<|im_start|>assistant\n", grammar=grammar, max_tokens=1, temperature=0)


class Writer(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers["Content-Length"])
            limit = 128000 if self.path == "/phrase" else 4 * 1024 * 1024
            if self.path not in ("/phrase", "/topic", "/topics/prepare") or not 1 <= length <= limit:
                return self.send_error(400)
            request = json.loads(self.rfile.read(length))
            if self.path == "/topics/prepare":
                for card in request["cards"]:
                    if card["examples"]:
                        matcher.descriptions(tuple(card["examples"]))
                return self.reply({"ready": True})
            if self.path == "/topic":
                topic = matcher.match(request["question"], request["cards"])
                return self.reply({"id": topic})
            # The decoder can only select a rendering of the supplied level.
            context = {k: request[k] for k in ("question", "puzzle", "facts", "scene", "sensorEvidence", "struggle", "previous") if k in request}
            context["hint"] = request["options"][0]
            prompt = prefix + json.dumps(context, ensure_ascii=False) + "<|im_end|>\n<|im_start|>assistant\n"
            result = model(prompt, grammar=grammar, max_tokens=1, temperature=0)
            choice = int(result["choices"][0]["text"].strip())
            self.reply({"answer": request["options"][choice]})
        except (ValueError, KeyError, IndexError, RuntimeError):
            self.send_error(422)

    def reply(self, result):
        body = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

HTTPServer(("0.0.0.0", 8083), Writer).serve_forever()
