const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Time to Grow resolves effective dates and exceptions in the club's local calendar.
export async function fetchClubHours(request, clubId, month, grid = false) {
  const first = new Date(month + "-01T00:00:00Z");
  const end = new Date(first);
  if (grid) {
    // Match the six Monday-first weeks rendered by the booking calendar.
    first.setUTCDate(1 - (first.getUTCDay() + 6) % 7);
    end.setTime(first.getTime() + 41 * 86400000);
  } else {
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
  }
  const start = first.toISOString().slice(0, 10);
  const last = end.toISOString().slice(0, 10);
  const query = new URLSearchParams({ start, end: last });
  const response = await request(`/api/admin/clubs/${encodeURIComponent(clubId)}/work-hours/schedule?${query}`);
  if (!response.ok) throw new Error("Schedule unavailable");
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Invalid schedule");
  const result = {};
  for (const row of rows) {
    const date = row?.date;
    if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date < start || date > last) continue;
    const closed = ["non-working", "weekend"].includes(row.status);
    const { start: from, end: to } = row.workingHours || {};
    if (!closed && (row.status !== "working" || !clock.test(from) || !(clock.test(to) || to === "24:00"))) continue;
    result[date] = { start: closed ? null : from, end: closed ? null : to, exception: !!row.exception };
  }
  return result;
}
