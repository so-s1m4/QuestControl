"""Match a question against the operator's descriptions. Return only a book ID."""
from functools import lru_cache

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class TopicMatcher:
    def __init__(self, model_file, tokenizer_file):
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.model = ort.InferenceSession(model_file, options, providers=["CPUExecutionProvider"])
        self.tokenizer = Tokenizer.from_file(tokenizer_file)
        self.tokenizer.enable_truncation(64)
        self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")

    def encode(self, texts):
        rows = self.tokenizer.encode_batch(texts)
        mask = np.array([row.attention_mask for row in rows], dtype=np.int64)
        inputs = {"input_ids": np.array([row.ids for row in rows], dtype=np.int64),
                  "attention_mask": mask, "token_type_ids": np.zeros_like(mask)}
        output = self.model.run(None, inputs)[0]
        pooled = (output * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1, keepdims=True)
        return pooled / np.linalg.norm(pooled, axis=1, keepdims=True).clip(min=1e-8)

    @lru_cache(maxsize=256)
    def descriptions(self, texts):
        return np.concatenate([self.encode(list(texts[i:i+8])) for i in range(0,len(texts),8)])

    def match(self, question, cards):
        query = self.encode([question])[0]
        scores = []
        for card in cards:
            examples = tuple(card["examples"])
            if examples:
                scores.append((float((self.descriptions(examples) @ query).max()), card["id"]))
        scores.sort(reverse=True)
        if not scores:
            return None
        best, topic = scores[0]
        runner_up = scores[1][0] if len(scores) > 1 else 0
        return topic if best >= .58 and best - runner_up >= .075 else None
