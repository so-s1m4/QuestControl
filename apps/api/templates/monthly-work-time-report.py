from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo


def to_local(value, timezone):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(ZoneInfo(timezone))


def time_value(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def compact_note(value, limit=9):
    """Keep the 31-row form on a single A4 page without growing table rows."""
    value = " ".join(str(value or "").split())
    value = value if len(value) <= limit else value[:limit - 1].rstrip() + "…"
    # A non-breaking space prevents Word from making a second table line.
    return value.replace(" ", "\u00a0")


def run(context):
    timezones = {item["id"]: item.get("timezone", "Europe/Vienna") for item in context.get("locations", [])}
    records = {day: {"d": str(day), "s": "00:00", "e": "00:00", "ps": "00:00", "pe": "00:00", "h": "00:00", "n": "", "intervals": [], "notes": []} for day in range(1, 32)}

    for entry in context["report_rows"]:
        timezone = timezones.get(entry["location_id"], "Europe/Vienna")
        start = to_local(entry["arrived_at"], timezone)
        end = to_local(entry["left_at"], timezone)
        note = compact_note(entry.get("booking_customer") or entry.get("booking_product") or "")
        while start.timestamp() < end.timestamp():
            midnight = datetime.combine(start.date() + timedelta(days=1), time(), start.tzinfo)
            part_end = midnight if midnight.timestamp() < end.timestamp() else end
            row = records[start.day]
            row["intervals"].append((start.timestamp(), part_end.timestamp(), start, part_end))
            if note and note not in row["notes"]:
                row["notes"].append(note)
            start = part_end

    result = {}
    for day, row in records.items():
        merged = []
        for start, end, local_start, local_end in sorted(row.pop("intervals"), key=lambda item: (item[0], item[1])):
            if merged and start <= merged[-1][1]:
                if end > merged[-1][1]:
                    merged[-1][1], merged[-1][3] = end, local_end
            else:
                merged.append([start, end, local_start, local_end])
        if merged:
            row["s"] = merged[0][2].strftime("%H:%M")
            end = merged[-1][3]
            row["e"] = "24:00" if end.day != day else end.strftime("%H:%M")
        if len(merged) == 2:
            row["ps"] = merged[0][3].strftime("%H:%M")
            row["pe"] = merged[1][2].strftime("%H:%M")
        row["h"] = time_value(round(sum(end - start for start, end, _, _ in merged) / 60))
        row["n"] = compact_note(", ".join(row.pop("notes")))
        result[f"r{day:02d}"] = row
    return result
