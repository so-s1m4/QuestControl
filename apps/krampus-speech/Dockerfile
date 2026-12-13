FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng curl libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir faster-whisper==1.2.1
RUN mkdir /models && cd /models && for asset in config.json model.bin tokenizer.json vocabulary.txt; do \
    curl -fsSL --retry 3 "https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/$asset" -o "$asset" || exit 1; done
RUN pip install --no-cache-dir piper-tts==1.9.0 onnx==1.20.1
ARG VOICE_REV=3aa81dc90fa03bbac332095ba85e1f705d495d13
RUN mkdir /voices && cd /voices && for spec in de/de_DE/thorsten_emotional/medium ru/ru_RU/denis/medium en/en_US/joe/medium; do \
    name=$(echo "$spec" | cut -d/ -f2-4 | tr / -); \
    for ext in onnx onnx.json; do curl -fsSL --retry 3 "https://huggingface.co/rhasspy/piper-voices/resolve/$VOICE_REV/$spec/$name.$ext" -o "$name.$ext" || exit 1; done; \
    python -m piper_tts.patch_voice_with_alignment "$name.onnx" || exit 1; \
    curl -fsSL --retry 3 "https://huggingface.co/rhasspy/piper-voices/resolve/$VOICE_REV/$spec/MODEL_CARD" -o "$name.MODEL_CARD" || exit 1; done
COPY prepare_cpu_models.py /app/
ARG OPENVOICE_REV=1be2e319a10a88ff2d268eb1ec2977740df729f2
RUN cd /voices && for graph in converter ref_encoder; do \
    curl -fsSL --retry 3 "https://huggingface.co/moonbox-dev/OpenVoiceV2-ONNX/resolve/$OPENVOICE_REV/fp16/$graph.onnx" -o "$graph.onnx" || exit 1; done && \
    echo '22a79ab872d1fd3b9da5853f7725b97fddac1a6eee18f8478ea5d010973fa4c3  converter.onnx' | sha256sum -c - && \
    echo '50742432520f98aabe70148674109fbe66a33f3a73fa5cd014edd600830b6321  ref_encoder.onnx' | sha256sum -c - && \
    python /app/prepare_cpu_models.py converter.onnx ref_encoder.onnx
COPY OpenVoice.LICENSE /voices/
COPY rnnoise.rnnn RNNoise.LICENSE /app/
RUN pip install --no-cache-dir sherpa-onnx==1.12.39 langid==1.1.6
ARG PARAKEET_REV=ed5d745623472f97cfc2e6c2916ee248798fc5a8
RUN mkdir /parakeet && cd /parakeet && for f in encoder.int8.onnx decoder.int8.onnx joiner.int8.onnx tokens.txt README.md; do \
    curl -fsSL --retry 3 "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/$PARAKEET_REV/$f" -o "$f" || exit 1; done && \
    echo '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479  encoder.int8.onnx' | sha256sum -c - && \
    echo '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5  decoder.int8.onnx' | sha256sum -c - && \
    echo 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98  joiner.int8.onnx' | sha256sum -c - && \
    echo 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d  tokens.txt' | sha256sum -c -
RUN pip install --no-cache-dir praat-parselmouth==0.4.7
COPY speech.py krampus_voice.py sturm_voice.py krampus-reference.npz /app/
ENV OPENBLAS_NUM_THREADS=1
USER nobody
CMD ["python","/app/speech.py"]
