FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng curl libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir faster-whisper==1.2.1
RUN mkdir /models && cd /models && for asset in config.json model.bin tokenizer.json vocabulary.txt; do \
    curl -fsSL --retry 3 "https://huggingface.co/Systran/faster-whisper-base/resolve/ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66/$asset" -o "$asset" || exit 1; done
COPY speech.py /app/speech.py
ENV OPENBLAS_NUM_THREADS=1
USER nobody
CMD ["python","/app/speech.py"]
