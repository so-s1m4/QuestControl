"""Constrain the character voice to approved clue content and harmless forms of address."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from llama_cpp import Llama, LlamaGrammar

model = Llama(model_path="/model.gguf", n_ctx=2048, n_threads=2, n_threads_batch=2, verbose=False)
grammar = LlamaGrammar.from_string('root ::= [0-2]', verbose=False)


prefix = ("<|im_start|>system\nKrampus: choose an address. 0 plain, 1 listen carefully, 2 travellers. "
          "Avoid repetition. Reply with one digit.<|im_end|>\n<|im_start|>user\n")
model(prefix + "{}<|im_end|>\n<|im_start|>assistant\n", grammar=grammar, max_tokens=1, temperature=0)


class Writer(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers["Content-Length"])
            if self.path != "/phrase" or not 1 <= length <= 12000:
                return self.send_error(400)
            request = json.loads(self.rfile.read(length))
            # The decoder can only select a rendering of the supplied level.
            context = {k: request[k] for k in ("question", "puzzle", "facts", "struggle", "previous") if k in request}
            context["hint"] = request["options"][0]
            prompt = prefix + json.dumps(context, ensure_ascii=False) + "<|im_end|>\n<|im_start|>assistant\n"
            result = model(prompt, grammar=grammar, max_tokens=1, temperature=0)
            choice = int(result["choices"][0]["text"].strip())
            body = json.dumps({"answer": request["options"][choice]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, KeyError, IndexError, RuntimeError):
            self.send_error(422)

HTTPServer(("0.0.0.0", 8083), Writer).serve_forever()
