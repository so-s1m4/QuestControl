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
            if self.path not in ("/phrase", "/topic", "/topics/prepare", "/guide", "/conversation") or not 1 <= length <= limit:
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
            if self.path == "/conversation":
                history = request.get("dialogue", [])
                last = next((t for t in reversed(history) if t.get("role") == "krampus"), None)
                intents = [
                    {"id":"observation","examples":["Here is what we see in the room.", "Ich sehe eine Öffnung.", "Вижу предмет."]},
                    {"id":"change","examples":["We want to ask about something else.", "Jetzt sind wir bei einer anderen Aufgabe."]},
                    {"id":"done","examples":["We already tried that.", "Das haben wir schon gemacht.", "Уже пробовали именно это."]},
                    {"id":"stuck","examples":["I still don't understand your hint.", "Ich komme damit nicht weiter.", "Не понимаю твою подсказку."]},
                    {"id":"reply","examples":["No, nothing special.", "Nein, sonst nichts.", "Да, это уже есть."]}
                ]
                intent = matcher.match(request["question"], intents)
                # A reference to earlier speech can only point to a real, delivered or displayed turn.
                topic = last.get("puzzle") if last and intent in ("stuck","reply","done") else None
                if not topic:
                    # Associate player descriptions with the topic of the next spoken reply.
                    # Never treat a unilateral claim as a completed physical step.
                    examples, observations = {}, []
                    allowed = {c["id"] for c in request.get("book", [])}
                    for turn in history:
                        if turn.get("role") == "player":
                            if turn.get("text") and turn["text"] != request["question"]:
                                observations.append(turn["text"])
                        else:
                            key = turn.get("puzzle")
                            if key in allowed and turn.get("delivery") != "interrupted":
                                examples.setdefault(key, []).extend(observations)
                            observations = []
                    contexts = [{"id":key,"examples":list(dict.fromkeys(rows))}
                                for key, rows in examples.items() if rows]
                    if contexts:
                        topic = matcher.match(request["question"], contexts)
                        if topic:
                            intent = "revisit"
                return self.reply({"intent":intent,"puzzle":topic})
            if self.path == "/guide":
                steps = request["steps"]
                cards = [{"id": str(i), "examples": list(row.values())} for i, row in enumerate(steps)]
                cards.append({"id": "stuck", "examples": [
                    "I still cannot work out what to do. Can you explain that hint?",
                    "Aber wie soll mir das weiterhelfen?", "Mir ist noch immer nicht klar, wie es weitergeht.",
                    "Нам всё ещё непонятно, подскажи подробнее.", "И что мне теперь с этим делать?"]})
                cards.append({"id": "other", "examples": [
                    "What time is it?", "We want to talk about something else.",
                    "Wir haben eine Frage zu einer anderen Aufgabe.", "Мы спрашиваем о другой загадке."]})
                if request["previous"] and request["mode"] == "ask":
                    cards.extend([
                        {"id":"yes","examples":["Yes, we already did that.", "Das haben wir schon erledigt.", "Да, это уже сделали."]},
                        {"id":"no","examples":["No, we have not done that yet.", "So weit sind wir noch nicht.", "Нет, мы этого ещё не делали."]}])
                match = matcher.match(request.get("report") or request["question"], cards)
                if match == "yes":
                    return self.reply({"done":request["step"]})
                if match == "no":
                    return self.reply({"intent":"detail"})
                if match == "stuck" and request["previous"]:
                    return self.reply({"intent":"stuck"})
                if match and match.isdigit() and request.get("report"):
                    return self.reply({"done":int(match)})
                return self.reply({})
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
