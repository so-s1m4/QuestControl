"""Printable electronics inventory, using the same typography and layout as audits."""

import io
from collections import Counter
from functools import partial
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import (
    BaseDocTemplate, CondPageBreak, Frame, Image as PdfImage, KeepTogether, PageTemplate, Spacer, Table, TableStyle,
)

from audit_report import (
    AuditReportError, CONTENT_WIDTH, HEIGHT, LINE, MARGIN, PALE, TEAL, WIDTH,
    _encode_photo, _joined, _page, _pairs, _paragraph, _register_fonts, _styles, _text, _timestamp,
)

STATUSES = {"FOUND": "Найден", "MOVED": "В другом месте", "MISSING": "Отсутствует"}
METHODS = {"QR": "QR", "MANUAL": "Вручную"}


def _summary(payload, counts, total, styles):
    zone = ZoneInfo(_text(payload.get("timezone")))
    fields = [
        [
            _pairs((("Период", payload.get("period")),), styles["body"]),
            _pairs((("Завершено", _timestamp(payload.get("completedAt"), zone)),), styles["body"]),
        ],
        [
            _pairs((("Всего", total), ("Найдено", counts["FOUND"] + counts["MOVED"])), styles["body"]),
            _pairs((("В другом месте", counts["MOVED"]), ("Отсутствует", counts["MISSING"])), styles["body"]),
        ],
    ]
    if payload.get("closedBy"):
        fields.append([_pairs((("Закрыл проверку", payload["closedBy"]),), styles["body"]), ""])
    table = Table(fields, colWidths=[CONTENT_WIDTH * 0.47, CONTENT_WIDTH * 0.53])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return table


def _inventory_table(entries, styles):
    cell = ParagraphStyle("InventoryCell", parent=styles["body"], fontSize=8.7, leading=11.5)
    header = ParagraphStyle("InventoryHeader", parent=cell, fontName=styles["caption"].fontName, textColor=colors.white)
    rows = [[_paragraph(title, header) for title in ("Предмет", "Зона и место хранения", "Результат", "Проверка и комментарий")]]
    for entry in entries:
        note = "\n".join(filter(None, [_joined((_text(entry.get("checkedBy")), METHODS.get(entry.get("method")))), _text(entry.get("note"))]))
        place = _joined((_text(entry.get("zone")) or "Без зоны", _text(entry.get("expected"))))
        if entry["status"] == "MOVED":
            place += "\nНайдено: " + _text(entry.get("actual"))
        rows.append([_paragraph(value, cell) for value in (entry["name"], place, STATUSES[entry["status"]], note or "-")])
    table = Table(rows, colWidths=[137, 156, 81, CONTENT_WIDTH - 374], repeatRows=1, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), TEAL),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, PALE]),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, -1), (-1, -1), 0.5, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return table


def _signature_cell(label, signer, styles):
    signer = signer or {}
    items = [_paragraph(label, styles["caption"]), _paragraph(signer.get("name") or "______________________", styles["body"])]
    if signer.get("photoBase64"):
        try:
            data, (width, height) = _encode_photo(signer, 160_000)
        except AuditReportError:
            items.append(_paragraph("Изображение подписи недоступно", styles["meta"]))
        else:
            scale = min(158 / width, 59 / height, 1)
            items.append(PdfImage(data, width=width * scale, height=height * scale, hAlign="LEFT"))
    else:
        items.extend([Spacer(1, 14), _paragraph("______________________", styles["meta"])])
    return items


def render_inventory_report(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
        raise AuditReportError("Invalid inventory report")
    entries = payload["entries"]
    if any(not isinstance(entry, dict) or entry.get("status") not in STATUSES for entry in entries):
        raise AuditReportError("Invalid inventory entry")
    counts = Counter(entry["status"] for entry in entries)
    _register_fonts()
    styles = _styles()
    heading = ParagraphStyle("InventoryHeading", parent=styles["zone"], keepWithNext=False)
    story = [
        _paragraph("ИНВЕНТАРИЗАЦИЯ ЭЛЕКТРОНИКИ", styles["kicker"]),
        _paragraph("Итоговый отчёт", styles["title"]),
        _paragraph(payload.get("location") or "Локация", styles["location"]),
        _summary(payload, counts, len(entries), styles),
    ]
    missing = [entry for entry in entries if entry["status"] == "MISSING"]
    found = [entry for entry in entries if entry["status"] != "MISSING"]
    story.append(_paragraph(f"Отсутствующие предметы · {len(missing)}", heading))
    story.append(_inventory_table(missing, styles) if missing else _paragraph("Нет", styles["meta"]))

    signature_row = Table([[
        _signature_cell("Техник / исполнитель", payload.get("technician"), styles),
        _signature_cell("Администратор", payload.get("administrator"), styles),
    ]], colWidths=[CONTENT_WIDTH / 2] * 2)
    signature_row.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEABOVE", (0, 0), (-1, 0), 0.6, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 9),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
    ]))
    story.append(KeepTogether([_paragraph("Подписи", heading), signature_row]))
    story.append(CondPageBreak(82))
    story.append(_paragraph(f"Найденные предметы · {len(found)}", heading))
    story.append(_inventory_table(found, styles) if found else _paragraph("Нет", styles["meta"]))
    output = io.BytesIO()
    document = BaseDocTemplate(output, pagesize=(WIDTH, HEIGHT), pageCompression=1,
                               title="Отчёт по инвентаризации QuestControl", author="QuestControl")
    frame = Frame(MARGIN, 61, CONTENT_WIDTH, HEIGHT - 128, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    document.addPageTemplates(PageTemplate(id="Inventory", frames=[frame], onPage=partial(
        _page, heading="ОТЧЁТ ИНВЕНТАРИЗАЦИИ", footer="QuestControl · Закрытая инвентаризация",
    )))
    document.build(story)
    return output.getvalue()
