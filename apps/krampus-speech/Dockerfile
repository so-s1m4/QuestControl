FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng curl unzip && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir vosk==0.3.45
RUN mkdir /models && cd /models && for model in small-de-0.15 small-ru-0.22; do curl -fsSL --retry 3 "https://alphacephei.com/vosk/models/vosk-model-$model.zip" -o model.zip && unzip -q model.zip && rm model.zip || exit 1; done
COPY speech.py /app/speech.py
ENV OPENBLAS_NUM_THREADS=1
USER nobody
CMD ["python","/app/speech.py"]
