const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Time to Grow resolves effective dates and exceptions in the club's local calendar.
export async function fetchClubHours(request, clubId, month) {
  const start = month + "-01";
  const end = new Date(Date.parse(start) + 32 * 86400000);
  end.setUTCDate(0);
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
