"""Render a finalized QuestControl audit as a printable, photo-bearing PDF."""

import base64
import binascii
import io
import re
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import ijson
from PIL import Image, ImageOps, UnidentifiedImageError
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    HRFlowable,
    Image as PdfImage,
    KeepTogether,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

MAX_REPORT_BODY = 96 * 1024 * 1024
MAX_REPORT_PDF = 45 * 1024 * 1024
MAX_PHOTO_BYTES = 6 * 1024 * 1024
MAX_PHOTO_PIXELS = 24_000_000
PHOTO_MIME_TYPES = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
EVIDENCE_LABELS = {
    "PHOTO": "Фотография",
    "QR": "Сканирование QR-кода",
    "READING": "Показания",
    "FILE": "Файл",
    "COMMENT": "Комментарий",
}
VERDICT_LABELS = {
    "ACCEPTED": "Принято",
    "REWORK": "На доработку",
    "NONCOMPLIANT": "Не соответствует",
}
WIDTH, HEIGHT = A4
MARGIN = 48
CONTENT_WIDTH = WIDTH - 2 * MARGIN
INK = colors.HexColor("#142D32")
TEAL = colors.HexColor("#066652")
MUTED = colors.HexColor("#40565B")
LINE = colors.HexColor("#C9D9D7")
PALE = colors.HexColor("#EDF5F2")
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
DASHES = str.maketrans({"‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-"})
LOCAL_FONT = "AuditSans"
LOCAL_BOLD = "AuditSans-Bold"


class AuditReportError(ValueError):
    """The report input cannot be used."""


class AuditReportTooLarge(AuditReportError):
    """The report exceeds a transport or resource limit."""


class _RequestBody:
    def __init__(self, stream, length):
        self.stream = stream
        self.remaining = length

    def read(self, size=-1):
        size = self.remaining if size < 0 else min(size, self.remaining)
        data = self.stream.read(size)
        self.remaining -= len(data)
        return data


def read_audit_report(stream, length):
    if length < 1:
        raise AuditReportError("Report body is missing")
    if length > MAX_REPORT_BODY:
        raise AuditReportTooLarge("Report body exceeds 96 MiB")
    # Parsing directly from the stream avoids retaining the full UTF-8 body,
    # a second UTF-16 string for Cyrillic JSON, and the parsed photos at once.
    reader = _RequestBody(stream, length)
    try:
        items = ijson.items(reader, "", use_float=True)
        payload = next(items)
        if next(items, None) is not None or reader.remaining:
            raise AuditReportError("Report body is incomplete or invalid")
    except (ijson.JSONError, StopIteration, UnicodeError) as error:
        raise AuditReportError("Report body is not valid JSON") from error
    return payload


def _register_fonts():
    if LOCAL_FONT in pdfmetrics.getRegisteredFontNames():
        return
    font_pairs = (
        ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
         "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
        ("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
         "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf"),
        ("/System/Library/Fonts/Supplemental/Arial.ttf",
         "/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
    )
    for regular, bold in font_pairs:
        if Path(regular).is_file() and Path(bold).is_file():
            pdfmetrics.registerFont(TTFont(LOCAL_FONT, regular))
            pdfmetrics.registerFont(TTFont(LOCAL_BOLD, bold))
            pdfmetrics.registerFontFamily(LOCAL_FONT, normal=LOCAL_FONT, bold=LOCAL_BOLD)
            return
    raise RuntimeError("Cyrillic audit report fonts are unavailable")


def _styles():
    base = ParagraphStyle(
        "Body", fontName=LOCAL_FONT, fontSize=10.4, leading=15, alignment=TA_LEFT,
        textColor=INK, splitLongWords=True,
    )
    return {
        "body": base,
        "kicker": ParagraphStyle("Kicker", parent=base, fontName=LOCAL_BOLD, fontSize=10,
                                 leading=14, textColor=TEAL, spaceAfter=8, keepWithNext=True),
        "title": ParagraphStyle("Title", parent=base, fontName=LOCAL_BOLD, fontSize=35,
                                leading=39, spaceAfter=8, keepWithNext=True),
        "location": ParagraphStyle("Location", parent=base, fontName=LOCAL_FONT, fontSize=18,
                                   leading=23, spaceAfter=14, keepWithNext=True),
        "zone": ParagraphStyle("Zone", parent=base, fontName=LOCAL_BOLD, fontSize=13,
                              leading=17, textColor=TEAL, spaceBefore=12, spaceAfter=5, keepWithNext=True),
        "check": ParagraphStyle("Check", parent=base, fontName=LOCAL_BOLD, fontSize=17,
                                leading=21, spaceBefore=3, spaceAfter=7, keepWithNext=True),
        "field": ParagraphStyle("Field", parent=base, fontName=LOCAL_BOLD, fontSize=9.6,
                                leading=13, spaceBefore=9, spaceAfter=3, keepWithNext=True),
        "fieldBody": ParagraphStyle("FieldBody", parent=base, spaceBefore=7),
        "meta": ParagraphStyle("Meta", parent=base, textColor=MUTED, fontSize=9.4,
                               leading=13.5, spaceAfter=5),
        "proof": ParagraphStyle("Proof", parent=base, fontSize=9.7, leading=13.5, spaceAfter=4),
        "caption": ParagraphStyle("Caption", parent=base, fontName=LOCAL_BOLD, fontSize=9.4,
                                  leading=13, spaceBefore=4, spaceAfter=5),
    }


def _text(value):
    if value is None:
        return ""
    if not isinstance(value, (str, int, float)):
        raise AuditReportError("Report field has an invalid type")
    result = CONTROL_CHARS.sub("", str(value).translate(DASHES)).strip()
    if len(result) > 12_000:
        raise AuditReportTooLarge("Report field exceeds the text limit")
    return result


def _safe(value):
    return escape(_text(value)).replace("\n", "<br/>")


def _paragraph(value, style):
    return Paragraph(_safe(value), style)


def _joined(values):
    return " · ".join(part for part in values if part)


def _pairs(pairs, style):
    return Paragraph(_joined(
        f"<b>{_safe(label)}</b> {_safe(value)}" for label, value in pairs if _text(value)
    ), style)


def _date(value):
    text = _text(value)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        year, month, day = text.split("-")
        return f"{day}.{month}.{year}"
    return text


def _timestamp(value, zone):
    text = _text(value)
    if not text:
        return ""
    try:
        instant = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return text
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=zone)
    return instant.astimezone(zone).strftime("%d.%m.%Y, %H:%M %Z")


def _encode_photo(source, target_bytes):
    media_type = source.get("mimeType")
    expected = PHOTO_MIME_TYPES.get(media_type) if isinstance(media_type, str) else None
    encoded = source.get("photoBase64")
    if not expected or not isinstance(encoded, str) or not encoded:
        raise AuditReportError("Accepted photo evidence is missing or unsupported")
    if len(encoded) > ((MAX_PHOTO_BYTES + 2) // 3) * 4:
        raise AuditReportTooLarge("Photo evidence exceeds 6 MiB")
    try:
        data = base64.b64decode(encoded, validate=True)
        if len(data) > MAX_PHOTO_BYTES:
            raise AuditReportTooLarge("Photo evidence exceeds 6 MiB")
        with Image.open(io.BytesIO(data)) as photo:
            if photo.format != expected:
                raise AuditReportError("Photo format is unsupported")
            photo.draft("RGB", (1800, 1800))
            if photo.width * photo.height > MAX_PHOTO_PIXELS:
                raise AuditReportError("Photo resolution is unsupported")
            photo.thumbnail((1700, 1700), Image.Resampling.LANCZOS)
            ImageOps.exif_transpose(photo, in_place=True)
            if "A" in photo.getbands() or "transparency" in photo.info:
                rgb = Image.new("RGB", photo.size, "white")
                rgba = photo.convert("RGBA")
                rgb.paste(rgba, mask=rgba.getchannel("A"))
            else:
                rgb = photo.convert("RGB")
    except (binascii.Error, UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as error:
        raise AuditReportError("Accepted photo evidence could not be decoded") from error

    max_side = max(rgb.size)
    while True:
        for quality in (86, 75, 63, 50):
            output = io.BytesIO()
            rgb.save(output, format="JPEG", quality=quality, optimize=True)
            if output.tell() <= target_bytes:
                output.seek(0)
                return output, rgb.size
        if max_side <= 400:
            raise AuditReportTooLarge("Photo evidence cannot fit the report size limit")
        max_side = max(400, int(max_side * 0.78))
        rgb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)


def prepare_audit_photos(images):
    if not isinstance(images, list) or not 2 <= len(images) <= 20 or any(not isinstance(item, dict) for item in images):
        raise AuditReportError("Invalid photo set")
    target_bytes = (5 * 1024 * 1024) // len(images)
    prepared = []
    for image in images:
        photo, _ = _encode_photo({"mimeType": image.get("mimeType"), "photoBase64": image.get("base64")}, target_bytes)
        prepared.append({"mimeType": "image/jpeg", "base64": base64.b64encode(photo.getvalue()).decode("ascii")})
    return {"images": prepared}


def _photo(source, target_bytes):
    output, (width, height) = _encode_photo(source, target_bytes)
    scale = min(345 / width, 246 / height, 1)
    rendered = PdfImage(output, width=width * scale, height=height * scale)
    rendered.hAlign = "LEFT"
    return rendered


def _append_evidence(story, evidence, styles, target_bytes, heading=None):
    proof_type = evidence.get("type")
    if not isinstance(proof_type, str) or proof_type not in EVIDENCE_LABELS:
        raise AuditReportError("Unsupported evidence type")
    label = EVIDENCE_LABELS[proof_type]
    filename = _text(evidence.get("filename"))
    value = _text(evidence.get("value"))
    raw_verdict = evidence.get("verdict")
    verdict = None
    if raw_verdict is not None:
        if not isinstance(raw_verdict, str) or raw_verdict not in VERDICT_LABELS:
            raise AuditReportError("Unknown agent verdict")
        verdict = _pairs((("Оценка агента", VERDICT_LABELS[raw_verdict]),), styles["proof"])

    if proof_type == "PHOTO":
        caption = _paragraph(_joined((label, filename)), styles["caption"])
        picture = [item for item in (heading, caption, _photo(evidence, target_bytes), verdict) if item is not None]
        story.extend([KeepTogether(picture), Spacer(1, 4)])
    else:
        if heading is not None:
            story.append(heading)
        if proof_type == "QR":
            detail = f"Инвентарная метка · последние символы {value[-4:]}" if len(value) >= 12 else "Инвентарная метка подтверждена"
        else:
            detail = _joined((filename, value)) or "Приложено при проверке"
        story.append(_pairs(((label, detail),), styles["proof"]))
        if verdict is not None:
            story.append(verdict)
    if evidence.get("explanation"):
        story.append(_paragraph(evidence["explanation"], styles["meta"]))


def _append_check(story, check, styles, zone, target_bytes, zone_name=None):
    if zone_name is not None:
        story.append(_paragraph(zone_name or "Вся локация", styles["zone"]))
    else:
        rule = HRFlowable(width="100%", thickness=0.6, color=LINE, spaceBefore=11, spaceAfter=9)
        rule.keepWithNext = True
        story.append(rule)
    story.append(_paragraph(check.get("title") or "Проверка", styles["check"]))

    source = _joined((_text(check.get("documentTitle")),
                      f"версия {_text(check.get('documentVersion'))}" if check.get("documentVersion") else "",
                      _text(check.get("sourceReference"))))
    if source:
        story.append(_pairs((("Источник", source),), styles["meta"]))
    story.append(_pairs((
        ("Срок", _date(check.get("dueDate"))),
        ("Проведено", _date(check.get("checkedOn"))),
        ("Принято", _timestamp(check.get("completedAt"), zone)),
    ), styles["meta"]))
    story.append(_pairs((
        ("Ответственный", check.get("assigneeName")),
        ("Отправил", check.get("submittedBy")),
        ("Принял", check.get("reviewerName")),
        ("Попыток", check.get("submissionCount")),
    ), styles["meta"]))

    for label, key in (("Что проверяли", "instructions"), ("Критерий", "expectedResult"),
                       ("Комментарий проверяющего", "reviewComment")):
        if check.get(key):
            story.append(Paragraph(
                f'<font size="9.6"><b>{_safe(label)}</b></font><br/>{_safe(check[key])}',
                styles["fieldBody"],
            ))

    photo_review = check.get("photoReview")
    if isinstance(photo_review, dict) and photo_review.get("verdict") in VERDICT_LABELS:
        story.append(_pairs((("Оценка комплекта фото", VERDICT_LABELS[photo_review["verdict"]]),), styles["proof"]))
        if photo_review.get("explanation"):
            story.append(_paragraph(photo_review["explanation"], styles["meta"]))

    for index, proof in enumerate(check.get("evidence", [])):
        heading = _paragraph("Доказательства", styles["field"]) if index == 0 else None
        _append_evidence(story, proof, styles, target_bytes, heading)


def _overview(story, payload, checks, styles, zone):
    story.append(_paragraph("ЕЖЕМЕСЯЧНЫЙ АУДИТ", styles["kicker"]))
    story.append(_paragraph("Итоговый отчёт", styles["title"]))
    story.append(_paragraph(payload.get("location") or "Локация", styles["location"]))
    reading = _joined((_text(payload.get("month")), f"Проверок {len(checks)}"))
    cells = [
        [_pairs((("Период", reading),), styles["body"]),
         _pairs((("Сформирован", _timestamp(payload.get("finalizedAt"), zone)),), styles["body"])],
        [_pairs((("Ответственный за закрытие", payload.get("finalizedBy")),), styles["body"]),
         _pairs((("Получатель", payload.get("recipientName")),), styles["body"])],
    ]
    if not payload.get("finalizedBy") and not payload.get("recipientName"):
        cells.pop()
    summary = Table(cells, colWidths=[CONTENT_WIDTH * 0.47, CONTENT_WIDTH * 0.53], hAlign="LEFT")
    summary.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 13),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    story.extend([summary, Spacer(1, 6)])


def _page(canvas, doc, heading="ОТЧЁТ АУДИТА", footer="QuestControl · Закрытый аудит"):
    canvas.saveState()
    canvas.setFillColor(TEAL)
    canvas.setFont(LOCAL_BOLD, 12)
    canvas.drawString(MARGIN, HEIGHT - 43, "QuestControl")
    canvas.setFillColor(MUTED)
    canvas.setFont(LOCAL_FONT, 9)
    canvas.drawRightString(WIDTH - MARGIN, HEIGHT - 43, heading)
    canvas.setStrokeColor(LINE)
    canvas.setLineWidth(0.6)
    canvas.line(MARGIN, HEIGHT - 54, WIDTH - MARGIN, HEIGHT - 54)
    canvas.line(MARGIN, 48, WIDTH - MARGIN, 48)
    canvas.drawString(MARGIN, 33, footer)
    canvas.drawRightString(WIDTH - MARGIN, 33, f"Страница {doc.page}")
    canvas.restoreState()


def render_audit_report(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("checks"), list):
        raise AuditReportError("Report must contain a checklist")
    checks = payload["checks"]
    if not 1 <= len(checks) <= 1500:
        raise AuditReportError("Report must contain 1 to 1500 checks")
    photo_count = 0
    for check in checks:
        if not isinstance(check, dict):
            raise AuditReportError("Invalid check in report")
        evidence = check.get("evidence", [])
        if not isinstance(evidence, list) or len(evidence) > 24 or any(not isinstance(item, dict) for item in evidence):
            raise AuditReportError("Invalid evidence list")
        photo_count += sum(item.get("type") == "PHOTO" for item in evidence)
    if photo_count > 800:
        raise AuditReportTooLarge("Report contains more than 800 photos")
    # Allow enough space for ReportLab's PDF image encoding and the body text.
    target_bytes = min(230_000, (30 * 1024 * 1024) // max(1, photo_count))

    try:
        zone = ZoneInfo(_text(payload.get("timezone")) or "Europe/Vienna")
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise AuditReportError("Report timezone is invalid") from error

    _register_fonts()
    styles = _styles()
    story = []
    _overview(story, payload, checks, styles, zone)
    groups = {}
    overdue = []
    for check in checks:
        if check.get("overdue") is True:
            overdue.append(check)
            continue
        zone_name = _text(check.get("zoneName"))
        groups.setdefault(zone_name, []).append(check)
    for zone_name, zone_checks in groups.items():
        for index, check in enumerate(zone_checks):
            _append_check(story, check, styles, zone, target_bytes, zone_name if index == 0 else None)
    if overdue:
        story.append(_paragraph("Просроченные проверки", styles["zone"]))
        for check in overdue:
            story.append(_paragraph(_joined((check.get("title"), check.get("zoneName"),
                                             _date(check.get("dueDate")))), styles["meta"]))

    output = io.BytesIO()
    document = BaseDocTemplate(
        output, pagesize=A4, pageCompression=1, title="Итоговый аудит QuestControl", author="QuestControl",
    )
    frame = Frame(MARGIN, 61, CONTENT_WIDTH, HEIGHT - 128, leftPadding=0, rightPadding=0,
                  topPadding=0, bottomPadding=0)
    document.addPageTemplates(PageTemplate(id="Audit", frames=[frame], onPage=_page))
    document.build(story)
    if output.tell() > MAX_REPORT_PDF:
        raise AuditReportTooLarge("PDF exceeds the report delivery limit")
    return output.getvalue()
