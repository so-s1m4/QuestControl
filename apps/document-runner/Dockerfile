FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt ./
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libreoffice-writer poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng tesseract-ocr-rus fonts-liberation tzdata \
  && rm -rf /var/lib/apt/lists/* \
  && pip install --no-cache-dir -r requirements.txt
COPY server.py ./
COPY audit_report.py inventory_report.py escapers-report-logo.png /usr/local/lib/python3.12/site-packages/
USER 65534:65534
EXPOSE 8080
CMD ["python", "-I", "server.py"]
