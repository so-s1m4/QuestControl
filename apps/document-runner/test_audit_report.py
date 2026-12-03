import base64
import io
import json
import unittest

from PIL import Image

from audit_report import (
    MAX_REPORT_BODY,
    AuditReportError,
    AuditReportTooLarge,
    read_audit_report,
    render_audit_report,
)


def proof(color):
    output = io.BytesIO()
    Image.new("RGB", (40, 50), color).save(output, format="PNG")
    return {
        "type": "PHOTO",
        "filename": f"{color}.png",
        "photoBase64": base64.b64encode(output.getvalue()).decode(),
        "mimeType": "image/png",
        "verdict": "ACCEPTED",
        "explanation": "Требование выполнено.",
    }


class AuditReportTest(unittest.TestCase):
    def test_renders_all_photos_and_long_check_text(self):
        checks = [
            {"title": "Аварийный выход", "instructions": "<Маркировка видна> " * 250,
             "evidence": [proof("olive")]},
            {"title": "Звуковое оборудование", "zoneName": "Зал № 2", "evidence": [proof("navy")]},
        ]
        payload = {"location": "Проверка локации", "month": "2026-11",
                   "finalizedAt": "2026-11-28T13:00:00Z", "checks": checks}
        raw = json.dumps(payload, ensure_ascii=False).encode()
        self.assertEqual(read_audit_report(io.BytesIO(raw), len(raw)), payload)
        report = render_audit_report(payload)
        self.assertTrue(report.startswith(b"%PDF-"))
        self.assertEqual(report.count(b"/Subtype /Image"), 2)
        self.assertGreater(report.count(b"/Type /Page\n"), 1)

    def test_rejects_incomplete_or_oversized_json(self):
        with self.assertRaises(AuditReportTooLarge):
            read_audit_report(io.BytesIO(), MAX_REPORT_BODY + 1)
        with self.assertRaises(AuditReportError):
            read_audit_report(io.BytesIO(b"{}"), 3)
        with self.assertRaises(AuditReportError):
            read_audit_report(io.BytesIO(b"{}X"), 3)

    def test_renders_more_than_ten_photos_on_one_check(self):
        photos = [proof((i * 13, 30, 50)) for i in range(12)]
        report = render_audit_report({"checks": [{"title": "Фотографии проверки", "evidence": photos}]})
        self.assertEqual(report.count(b"/Subtype /Image"), len(photos))

    def test_rejects_missing_and_disguised_photo(self):
        for entry in ({"type": "PHOTO"}, {**proof("orange"), "mimeType": "image/jpeg"}):
            with self.subTest(entry=entry):
                with self.assertRaises(AuditReportError):
                    render_audit_report({"checks": [{"title": "Фото", "evidence": [entry]}]})


if __name__ == "__main__":
    unittest.main()
