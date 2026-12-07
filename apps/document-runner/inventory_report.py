"""Escapers' printable German protocol for a completed electronics inventory."""

import io
import re
from collections import Counter
from datetime import datetime
from functools import partial
from pathlib import Path
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import (
    BaseDocTemplate, CondPageBreak, Frame, Image as PdfImage, KeepTogether, PageTemplate, Spacer, Table, TableStyle,
)

from audit_report import AuditReportError, LOCAL_FONT, _encode_photo, _paragraph, _register_fonts, _text

STATUSES = {"FOUND": "Vorhanden", "MOVED": "Anderer Lagerort", "MISSING": "Fehlt"}
METHODS = {"QR": "QR-Scan", "MANUAL": "Manuell"}
LOCATION_NAMES = {"Escapers_Peolten": "St. Pölten"}
WIDTH, HEIGHT = A4
MARGIN = 55
CONTENT_WIDTH = WIDTH - 2 * MARGIN
LOGO = Path(__file__).with_name("escapers-report-logo.png")
ABSENT_STORAGE = {"", "-", "Место хранения не указано"}


def _styles():
    body = ParagraphStyle("InventoryBody", fontName=LOCAL_FONT, fontSize=9, leading=12.5)
    return {
        "body": body,
        "title": ParagraphStyle("InventoryTitle", parent=body, fontSize=17, leading=23, alignment=TA_CENTER),
        "subtitle": ParagraphStyle("InventorySubtitle", parent=body, fontSize=9, alignment=TA_CENTER, spaceAfter=11),
        "section": ParagraphStyle("InventorySection", parent=body, fontSize=11, leading=15, spaceBefore=12, spaceAfter=6),
        "cell": ParagraphStyle("InventoryCell", parent=body, fontSize=8.4, leading=11),
        "label": ParagraphStyle("InventoryLabel", parent=body, fontSize=8.5, alignment=TA_CENTER),
        "value": ParagraphStyle("InventoryValue", parent=body, alignment=TA_CENTER),
    }


def _grid(rows, widths, repeat=0, row_heights=None):
    table = Table(rows, colWidths=widths, rowHeights=row_heights, repeatRows=repeat, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.55, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return table


def _overview(payload, location, styles):
    instant = datetime.fromisoformat(_text(payload["completedAt"]).replace("Z", "+00:00"))
    stamp = instant.astimezone(ZoneInfo(_text(payload.get("timezone")))).strftime("%d.%m.%Y, %H:%M")
    year, month = _text(payload["period"]).split("-")
    technician = payload.get("technician") or {}
    fields = [
        ["Standort", "Prüfdatum"],
        [location, stamp + " Uhr"],
        ["Geprüft von", "Prüfzeitraum"],
        [technician.get("name") or "-", f"{month}/{year}"],
    ]
    return _grid([
        [_paragraph(value, styles["label" if i % 2 == 0 else "value"]) for value in row]
        for i, row in enumerate(fields)
    ], [CONTENT_WIDTH / 2] * 2, row_heights=[20, None, 20, None])


def _inventory_table(entries, styles):
    rows = [[_paragraph(title, styles["label"]) for title in ("Gerät", "Bereich / Lagerort", "Status", "Prüfung / Anmerkung")]]
    for entry in entries:
        name = _text(entry.get("name"))
        code = re.match(r"^([A-Za-z]{1,6}\d{1,8})\s+·\s+(.+)$", name)
        if code:
            name = code[1] + "\n" + code[2]
        elif entry.get("id"):
            name = _text(entry["id"])[:8] + "\n" + name
        if name.endswith(" · резерв"):
            name = name.removesuffix(" · резерв") + " · Reserve"
        zone = _text(entry.get("zone"))
        expected = _text(entry.get("expected"))
        places = [zone, "Lagerort nicht angegeben" if expected in ABSENT_STORAGE else expected]
        if entry["status"] == "MOVED":
            places.append("Gefunden: " + _text(entry.get("actual")))
        checked = " · ".join(filter(None, [_text(entry.get("checkedBy")), METHODS.get(entry.get("method"))]))
        notes = "\n".join(filter(None, [checked, _text(entry.get("note"))]))
        values = [name, "\n".join(filter(None, places)), STATUSES[entry["status"]], notes or "-"]
        rows.append([_paragraph(value, styles["cell"]) for value in values])
    return _grid(rows, [136, 141, 72, CONTENT_WIDTH - 349], repeat=1)


def _signature_cell(signer, styles):
    signer = signer or {}
    items = [_paragraph(signer.get("name") or "", styles["body"])]
    if signer.get("photoBase64"):
        try:
            data, (width, height) = _encode_photo(signer, 160_000)
        except AuditReportError:
            items.append(_paragraph("Unterschriftsbild nicht verfügbar", styles["cell"]))
        else:
            scale = min(158 / width, 54 / height, 1)
            items.append(PdfImage(data, width=width * scale, height=height * scale, hAlign="LEFT"))
    else:
        items.append(Spacer(1, 38))
    return items


def _page(canvas, doc, location):
    canvas.saveState()
    canvas.setFillColor(colors.black)
    canvas.setFont(LOCAL_FONT, 9.5)
    canvas.drawString(MARGIN, HEIGHT - 31, "Escapers GmbH")
    if doc.page == 1:
        canvas.drawString(MARGIN, HEIGHT - 45, "Vorgartenstraße 150/II")
        canvas.drawString(MARGIN, HEIGHT - 59, "1020 Wien")
        canvas.drawImage(str(LOGO), WIDTH / 2 - 43, HEIGHT - 75, width=86, height=60, mask="auto")
    else:
        canvas.drawCentredString(WIDTH / 2, HEIGHT - 31, "Prüfprotokoll · Inventur der Elektronik")
    short_location = location if len(location) <= 56 else location[:53] + "..."
    canvas.drawRightString(WIDTH - MARGIN, HEIGHT - 31, f"Standort: {short_location}")
    canvas.setFont(LOCAL_FONT, 8)
    canvas.drawRightString(WIDTH - MARGIN, 33, f"Seite {doc.page}")
    canvas.restoreState()


def render_inventory_report(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
        raise AuditReportError("Invalid inventory report")
    entries = payload["entries"]
    if any(not isinstance(entry, dict) or entry.get("status") not in STATUSES for entry in entries):
        raise AuditReportError("Invalid inventory entry")
    counts = Counter(entry["status"] for entry in entries)
    location = _text(payload.get("location")) or "-"
    location = LOCATION_NAMES.get(location, location)
    _register_fonts()
    styles = _styles()
    story = [
        _paragraph("Prüfprotokoll", styles["title"]),
        _paragraph("Inventur der Elektronik", styles["title"]),
        _paragraph("Interner Inventurnachweis", styles["subtitle"]),
        _overview(payload, location, styles),
        _paragraph("Ergebnis", styles["section"]),
        _grid([
            [_paragraph(label, styles["label"]) for label in ("Geräte gesamt", "Vorhanden", "Davon anderer Lagerort", "Fehlen")],
            [_paragraph(value, styles["value"]) for value in (len(entries), counts["FOUND"] + counts["MOVED"], counts["MOVED"], counts["MISSING"])],
        ], [CONTENT_WIDTH / 4] * 4),
    ]
    missing = [entry for entry in entries if entry["status"] == "MISSING"]
    found = [entry for entry in entries if entry["status"] != "MISSING"]
    story.append(_paragraph(f"Fehlende Geräte ({len(missing)})", styles["section"]))
    story.append(_inventory_table(missing, styles) if missing else _paragraph("Keine fehlenden Geräte.", styles["body"]))
    signatures = _grid([
        [_paragraph(title, styles["label"]) for title in ("Unterschrift Technik / prüfende Person", "Unterschrift Administration")],
        [_signature_cell(payload.get("technician"), styles), _signature_cell(payload.get("administrator"), styles)],
    ], [CONTENT_WIDTH / 2] * 2, row_heights=[20, None])
    story.append(KeepTogether([_paragraph("Unterschriften", styles["section"]), signatures]))
    if found:
        story.append(CondPageBreak(66))
        story.append(_paragraph(f"Vorhandene Geräte ({len(found)})", styles["section"]))
        story.append(_inventory_table(found, styles))

    output = io.BytesIO()
    document = BaseDocTemplate(output, pagesize=A4, pageCompression=1,
                               title="Prüfprotokoll - Inventur der Elektronik", author="Escapers GmbH")
    frame = Frame(MARGIN, 50, CONTENT_WIDTH, HEIGHT - 135, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    document.addPageTemplates(PageTemplate(id="Inventory", frames=[frame], onPage=partial(_page, location=location)))
    document.build(story)
    return output.getvalue()
