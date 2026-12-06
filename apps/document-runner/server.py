import base64
import json
import os
import re
import resource
import subprocess
import sys
import tempfile
import time
import zipfile
from threading import BoundedSemaphore
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.shared import Inches
from docx.table import Table

from audit_report import AuditReportError, AuditReportTooLarge, prepare_audit_photos, read_audit_report, render_audit_report
from inventory_report import render_inventory_report

MAX_BODY = 20_000_000
MAX_SCRIPT = 300_000
MAX_OUTPUT = 2_000_000
PLACEHOLDER = re.compile(r"{{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*}}")
SOFFICE_BINARY = os.environ.get("SOFFICE_BINARY", "soffice")

HARNESS = '''import json, runpy, sys
context = json.loads(sys.stdin.read())
module = runpy.run_path(sys.argv[1], run_name="user_document_script")
run = module.get("run")
if not callable(run):
    raise RuntimeError("Python script must define run(context)")
result = run(context)
if not isinstance(result, dict):
    raise RuntimeError("run(context) must return a JSON object")
print(json.dumps(result, ensure_ascii=False, default=str))
'''

def child_limits():
    limits = [
        (resource.RLIMIT_CPU, 5, 6),
        (resource.RLIMIT_AS, 256 * 1024 * 1024, 256 * 1024 * 1024),
        (resource.RLIMIT_FSIZE, 12 * 1024 * 1024, 12 * 1024 * 1024),
        (resource.RLIMIT_NOFILE, 32, 32),
        (getattr(resource, "RLIMIT_NPROC", None), 12, 12),
    ]
    for limit, soft, hard in limits:
        if limit is None:
            continue
        try:
            resource.setrlimit(limit, (soft, hard))
        except (ValueError, OSError):
            pass

def run_script(source_code, context, workdir):
    if len(source_code.encode("utf-8")) > MAX_SCRIPT:
        raise ValueError("Script is too large")
    script = Path(workdir) / "script.py"
    harness = Path(workdir) / "harness.py"
    script.write_text(source_code, encoding="utf-8")
    harness.write_text(HARNESS, encoding="utf-8")
    result = subprocess.run(
        [sys.executable, "-I", str(harness), str(script)],
        input=json.dumps(context, ensure_ascii=False), text=True, cwd=workdir,
        env={"PATH": "/usr/local/bin:/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True, timeout=7, preexec_fn=child_limits,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "Script failed").strip()[-600:]
        raise ValueError(detail)
    if len(result.stdout.encode("utf-8")) > MAX_OUTPUT:
        raise ValueError("Script result is too large")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise ValueError("Script must print a JSON object only") from error

def resolve(data, path):
    value = data
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return ""
        value = value[part]
    return value

def all_paragraphs(parent):
    for paragraph in parent.paragraphs:
        yield paragraph
    for table in parent.tables:
        for row in table.rows:
            for cell in row.cells:
                yield from all_paragraphs(cell)

def add_centered_signature_overlay(paragraph, image_path):
    """Place a signature over its caption instead of consuming a text line."""
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run()
    # The signature needs to remain legible when printed, without pushing the
    # caption or creating a second line in the document.
    inline = run.add_picture(str(image_path), height=Inches(0.60))

    # Word represents regular pictures as ``wp:inline``. Converting that one
    # drawing to a floating anchor lets the transparent signature sit above the
    # caption ("Unterschrift …") while the caption stays selectable text.
    anchor = OxmlElement("wp:anchor")
    for key, value in {
        "distT": "0", "distB": "0", "distL": "0", "distR": "0",
        "simplePos": "0", "relativeHeight": "251659264", "behindDoc": "0",
        "locked": "0", "layoutInCell": "1", "allowOverlap": "1",
    }.items():
        anchor.set(key, value)
    simple_pos = OxmlElement("wp:simplePos")
    simple_pos.set("x", "0")
    simple_pos.set("y", "0")
    position_h = OxmlElement("wp:positionH")
    position_h.set("relativeFrom", "column")
    align_h = OxmlElement("wp:align")
    align_h.text = "center"
    position_h.append(align_h)
    position_v = OxmlElement("wp:positionV")
    position_v.set("relativeFrom", "line")
    offset_v = OxmlElement("wp:posOffset")
    # Keep the signature centred over the caption, with its body above the
    # text rather than crossing through its middle.
    # The template reserves a dedicated signature line above its caption, so
    # the mark can sit inside its own cell rather than over the dates or text.
    offset_v.text = "0"
    position_v.append(offset_v)
    wrap_none = OxmlElement("wp:wrapNone")
    inline_xml = inline._inline
    anchor.extend([simple_pos, position_h, position_v, inline_xml.extent, wrap_none, inline_xml.docPr, inline_xml.graphic])
    drawing = inline_xml.getparent()
    drawing.replace(inline_xml, anchor)

def replace_in_paragraph(paragraph, values, temp_dir):
    text = paragraph.text
    if not PLACEHOLDER.search(text):
        return
    image_matches = []
    for match in PLACEHOLDER.finditer(text):
        value = resolve(values, match.group(1))
        if isinstance(value, dict) and value.get("_type") == "image":
            image_matches.append((match, value))
    if image_matches:
        # Signature tags are deliberately kept alone in their paragraph in the supplied template.
        match, image = image_matches[0]
        before, after = text[:match.start()], text[match.end():]
        content_type = image.get("content_type", "image/png")
        extension = ".jpg" if content_type == "image/jpeg" else ".png"
        image_path = Path(temp_dir) / ("signature" + extension)
        image_path.write_bytes(base64.b64decode(image["data_base64"], validate=True))
        for run in paragraph.runs:
            run.text = ""
        paragraph.add_run(before)
        add_centered_signature_overlay(paragraph, image_path)
        paragraph.add_run(after)
        return
    rendered = PLACEHOLDER.sub(lambda match: str(resolve(values, match.group(1)) or ""), text)
    if paragraph.runs:
        paragraph.runs[0].text = rendered
        for run in paragraph.runs[1:]:
            run.text = ""
    else:
        paragraph.add_run(rendered)

def render_docx(template_data, values, temp_dir):
    template_path = Path(temp_dir) / "template.docx"
    output_path = Path(temp_dir) / "result.docx"
    template_path.write_bytes(template_data)
    doc = Document(str(template_path))
    for paragraph in all_paragraphs(doc):
        replace_in_paragraph(paragraph, values, temp_dir)
    doc.save(str(output_path))
    return output_path.read_bytes()

def convert_docx_to_pdf(document_data, temp_dir):
    source_path = Path(temp_dir) / "generated.docx"
    output_dir = Path(temp_dir) / "pdf"
    profile_dir = Path(temp_dir) / "office-profile"
    output_dir.mkdir()
    profile_dir.mkdir()
    source_path.write_bytes(document_data)
    result = subprocess.run(
        [SOFFICE_BINARY, f"-env:UserInstallation=file://{profile_dir}", "--headless", "--convert-to", "pdf", "--outdir", str(output_dir), str(source_path)],
        capture_output=True, text=True, timeout=12, env={**os.environ, "HOME": temp_dir, "TMPDIR": temp_dir},
    )
    output_path = output_dir / "generated.pdf"
    if result.returncode != 0 or not output_path.exists():
        raise ValueError("Unable to convert DOCX to PDF")
    document = output_path.read_bytes()
    if not document.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF output")
    return document

DOCUMENT_PROCESSING_SLOT = BoundedSemaphore(1)
MAX_EXTRACTED_CHARACTERS = 400_000
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def extract_pdf(path):
    info = subprocess.run(["pdfinfo", str(path)], check=True, capture_output=True, text=True, timeout=8)
    match = re.search(r"^Pages:\s+(\d+)$", info.stdout, re.MULTILINE)
    if not match:
        raise ValueError("PDF page count is unavailable")
    page_count = int(match.group(1))
    inspected = min(page_count, 100)
    deadline = time.monotonic() + 85
    text_path = path.with_suffix(".txt")
    subprocess.run(["pdftotext", "-f", "1", "-l", str(inspected), "-layout", str(path), str(text_path)],
                   check=True, capture_output=True, timeout=15)
    if text_path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError("PDF contains too much extracted text")
    pages = text_path.read_text(encoding="utf8", errors="replace").split("\f")
    sections, unreadable = [], []
    for page in range(1, inspected + 1):
        reference = f"Страница {page}"
        text = pages[page - 1].strip() if page <= len(pages) else ""
        if len(text) < 32 and time.monotonic() < deadline:
            image = path.parent / "ocr"
            try:
                subprocess.run(["pdftoppm", "-f", str(page), "-l", str(page), "-singlefile", "-scale-to", "2000",
                                "-png", str(path), str(image)], check=True, capture_output=True, timeout=5)
                ocr = subprocess.run(["tesseract", str(image.with_suffix(".png")), "stdout", "-l", "deu+eng+rus"],
                                     check=True, capture_output=True, text=True, timeout=8)
                if len(ocr.stdout.strip()) > len(text):
                    text = ocr.stdout.strip()
            except (subprocess.SubprocessError, OSError):
                unreadable.append(reference)
        if text:
            sections.append({"reference": reference, "text": text})
        elif reference not in unreadable:
            unreadable.append(reference)
    if page_count > inspected:
        unreadable.append(f"Страницы {inspected + 1}–{page_count}")
    return sections, unreadable


def extract_docx(path):
    with zipfile.ZipFile(path) as archive:
        if sum(item.file_size for item in archive.infolist()) > 20 * 1024 * 1024:
            raise ValueError("Expanded DOCX exceeds the document limit")
    document = Document(path)
    reference, paragraphs, sections = "Начало документа", [], []
    for block in document.iter_inner_content():
        if isinstance(block, Table):
            paragraphs.extend(" | ".join(cell.text.strip() for cell in row.cells) for row in block.rows)
            continue
        content = block.text.strip()
        if not content:
            continue
        if block.style and block.style.name.startswith("Heading"):
            if paragraphs:
                sections.append({"reference": reference, "text": "\n".join(paragraphs)})
            reference, paragraphs = content[:200], [content]
        else:
            paragraphs.append(content)
    if paragraphs:
        sections.append({"reference": reference, "text": "\n".join(paragraphs)})
    unreadable = []
    if document.inline_shapes:
        unreadable.append("Изображения внутри DOCX требуют ручной проверки")
    if not sections and not unreadable:
        unreadable.append("Текст документа отсутствует")
    return sections, unreadable


def extract_compliance_document(payload):
    mime = payload["mimeType"]
    data = base64.b64decode(payload["base64"], validate=True)
    if not data or len(data) > 6 * 1024 * 1024:
        raise ValueError("Document exceeds the upload limit")
    if (mime, data[:4]) not in {("application/pdf", b"%PDF"), (DOCX_MIME, b"PK\x03\x04")}:
        raise ValueError("Expected a PDF or DOCX document")
    with tempfile.TemporaryDirectory(prefix="compliance-") as workdir:
        path = Path(workdir) / ("document.pdf" if mime == "application/pdf" else "document.docx")
        path.write_bytes(data)
        sections, unreadable = extract_pdf(path) if mime == "application/pdf" else extract_docx(path)
    remaining = MAX_EXTRACTED_CHARACTERS
    accepted = []
    for section in sections:
        text = section["text"]
        if remaining:
            accepted.append({**section, "text": text[:remaining]})
        if len(text) > remaining:
            unreadable.append(f'{section["reference"]} — превышен лимит обработки текста')
        remaining = max(0, remaining - len(text))
    return {"sections": accepted, "unreadableSections": unreadable}


class Handler(BaseHTTPRequestHandler):
    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self.send_json(200, {"ok": True})
        self.send_json(404, {"error": "NOT_FOUND"})

    def do_POST(self):
        if self.path == "/audit-report":
            return self.send_pdf_report(render_audit_report, "AUDIT_REPORT")
        if self.path == "/inventory-report":
            return self.send_pdf_report(render_inventory_report, "INVENTORY_REPORT")
        if self.path == "/prepare-audit-photos":
            if not DOCUMENT_PROCESSING_SLOT.acquire(blocking=False):
                return self.send_json(503, {"error": "PHOTO_PREPARATION_BUSY"})
            try:
                self.connection.settimeout(30)
                size = int(self.headers.get("Content-Length", "0"))
                if size <= 0 or size > 35 * 1024 * 1024:
                    return self.send_json(413, {"error": "PHOTOS_TOO_LARGE"})
                payload = json.loads(self.rfile.read(size))
                return self.send_json(200, prepare_audit_photos(payload["images"]))
            except (AuditReportError, KeyError, ValueError, TypeError, TimeoutError):
                return self.send_json(422, {"error": "PHOTO_PREPARATION_FAILED"})
            finally:
                DOCUMENT_PROCESSING_SLOT.release()
        if self.path == "/extract-compliance":
            if not DOCUMENT_PROCESSING_SLOT.acquire(blocking=False):
                return self.send_json(503, {"error": "EXTRACTION_BUSY"})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size <= 0 or size > 9 * 1024 * 1024:
                    raise ValueError("Invalid request size")
                return self.send_json(200, extract_compliance_document(json.loads(self.rfile.read(size))))
            except (ValueError, TypeError, KeyError, OSError, zipfile.BadZipFile, subprocess.SubprocessError):
                return self.send_json(422, {"error": "DOCUMENT_EXTRACTION_FAILED"})
            finally:
                DOCUMENT_PROCESSING_SLOT.release()
        if self.path != "/generate":
            return self.send_json(404, {"error": "NOT_FOUND"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size <= 0 or size > MAX_BODY:
                raise ValueError("Invalid request size")
            payload = json.loads(self.rfile.read(size))
            source = payload["sourceCode"]
            context = payload["context"]
            defaults = payload.get("defaults", {})
            output_format = payload.get("outputFormat", "docx")
            template_data = base64.b64decode(payload["templateDataBase64"], validate=True)
            if not isinstance(source, str) or not isinstance(context, dict) or not isinstance(defaults, dict) or output_format not in {"docx", "pdf"}:
                raise ValueError("Invalid request")
            if len(template_data) > 8_000_000 or not template_data.startswith(b"PK"):
                raise ValueError("Invalid DOCX template")
            with tempfile.TemporaryDirectory(prefix="document-") as workdir:
                result = run_script(source, context, workdir)
                values = {**defaults, **result}
                document = render_docx(template_data, values, workdir)
                if output_format == "pdf":
                    document = convert_docx_to_pdf(document, workdir)
            self.send_json(200, {"documentBase64": base64.b64encode(document).decode("ascii"), "outputFormat": output_format})
        except subprocess.TimeoutExpired:
            self.send_json(422, {"error": "SCRIPT_TIMEOUT", "message": "Script exceeded the 7 second limit"})
        except (ValueError, KeyError, UnicodeDecodeError, OSError) as error:
            self.send_json(422, {"error": "DOCUMENT_GENERATION_FAILED", "message": str(error)[:700]})
        except Exception:
            self.send_json(500, {"error": "DOCUMENT_GENERATION_FAILED", "message": "Unable to generate document"})

    def send_pdf_report(self, render, error_prefix):
        if not DOCUMENT_PROCESSING_SLOT.acquire(blocking=False):
            return self.send_json(503, {"error": f"{error_prefix}_BUSY"})
        try:
            try:
                size = int(self.headers.get("Content-Length", "0"))
                self.connection.settimeout(30)
                data = render(read_audit_report(self.rfile, size))
            except AuditReportTooLarge:
                return self.send_json(413, {"error": f"{error_prefix}_TOO_LARGE"})
            except (ValueError, TimeoutError):
                return self.send_json(422, {"error": f"{error_prefix}_INVALID"})
            except Exception:
                return self.send_json(500, {"error": f"{error_prefix}_FAILED"})
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        finally:
            DOCUMENT_PROCESSING_SLOT.release()

    def log_message(self, _format, *_args):
        pass

if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
