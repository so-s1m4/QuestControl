FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 curl && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL --retry 3 https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf -o /model.gguf
RUN pip install --no-cache-dir 'https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.38/llama_cpp_python-0.3.38-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl#sha256=9a27213ff2b65614f3a25d87cf1721829588ed475650e84ded16a8dedb033426' && python -c 'from llama_cpp import Llama'
RUN pip install --no-cache-dir onnxruntime==1.23.2 tokenizers==0.22.1
ARG TOPIC_REV=e8f8c211226b894fcb81acc59f3b34ba3efd5f42
RUN mkdir /topics && cd /topics && for asset in onnx/model_quint8_avx2.onnx tokenizer.json; do \
    curl -fsSL --retry 3 "https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/$TOPIC_REV/$asset" -o "$(basename "$asset")" || exit 1; done && \
    echo '98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f  model_quint8_avx2.onnx' | sha256sum -c - && \
    echo '2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8  tokenizer.json' | sha256sum -c -
COPY writer.py topics.py /app/
ENV OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1
USER nobody
CMD ["python","/app/writer.py"]
