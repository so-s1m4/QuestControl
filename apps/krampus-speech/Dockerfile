FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng curl libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir faster-whisper==1.2.1
RUN mkdir /models && cd /models && for asset in config.json model.bin tokenizer.json vocabulary.txt; do \
    curl -fsSL --retry 3 "https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/$asset" -o "$asset" || exit 1; done
RUN pip install --no-cache-dir piper-tts==1.9.0
ARG VOICE_REV=3aa81dc90fa03bbac332095ba85e1f705d495d13
RUN mkdir /voices && cd /voices && for spec in de/de_DE/thorsten_emotional/medium ru/ru_RU/denis/medium en/en_US/joe/medium; do \
    name=$(echo "$spec" | cut -d/ -f2-4 | tr / -); \
    for ext in onnx onnx.json; do curl -fsSL --retry 3 "https://huggingface.co/rhasspy/piper-voices/resolve/$VOICE_REV/$spec/$name.$ext" -o "$name.$ext" || exit 1; done; \
    curl -fsSL --retry 3 "https://huggingface.co/rhasspy/piper-voices/resolve/$VOICE_REV/$spec/MODEL_CARD" -o "$name.MODEL_CARD" || exit 1; done
COPY speech.py krampus_voice.py /app/
ENV OPENBLAS_NUM_THREADS=1
USER nobody
CMD ["python","/app/speech.py"]
