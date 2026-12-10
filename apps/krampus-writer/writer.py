"""Constrain the character voice to approved clue content and harmless forms of address."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from llama_cpp import Llama, LlamaGrammar

model = Llama(model_path="/model.gguf", n_ctx=2048, n_threads=2, verbose=False)
grammar = LlamaGrammar.from_string('root ::= [0-2]', verbose=False)


class Writer(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers["Content-Length"])
            if self.path != "/phrase" or not 1 <= length <= 12000:
                return self.send_error(400)
            request = json.loads(self.rfile.read(length))
            # The decoder can only select a rendering of the supplied level.
            prompt = ("<|im_start|>system\nYou write short fairytale hints as Krampus. Select the most fitting "
                      "rendering for this team, avoiding repetition. Reply with its index 0, 1 or 2.<|im_end|>\n"
                      "<|im_start|>user\n" + json.dumps(request, ensure_ascii=False) +
                      "<|im_end|>\n<|im_start|>assistant\n")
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
