const HOUR_MS = 3_600_000;

function reportInterval(entry) {
  return {
    entry,
    start: Math.max(new Date(entry.arrived_at).getTime(), entry.period_start ? new Date(entry.period_start).getTime() : -Infinity),
    end: Math.min(new Date(entry.left_at).getTime(), entry.period_end ? new Date(entry.period_end).getTime() : Infinity),
  };
}

function countedRow(entry, start, end) {
  const { period_start, period_end, ...row } = entry;
  return { ...row,
    source_arrived_at: row.source_arrived_at ?? row.arrived_at,
    source_left_at: row.source_left_at ?? row.left_at,
    arrived_at: new Date(start).toISOString(), left_at: new Date(end).toISOString(), hours: (end - start) / HOUR_MS,
  };
}

// Work schedules count the union of a person's intervals. Documents must use
// the same time, rather than counting every overlapping booking as a shift.
export function prepareDocumentWorkTime(entries, maxHours) {
  const intervals = entries.map(reportInterval)
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a.start - b.start || b.end - a.end || String(a.entry.id).localeCompare(String(b.entry.id)));
  const actualRows = [];
  let coveredUntil = -Infinity;
  for (const { entry, start, end } of intervals) {
    const uncoveredStart = Math.max(start, coveredUntil);
    if (end <= uncoveredStart) continue;
    actualRows.push(countedRow(entry, uncoveredStart, end));
    coveredUntil = end;
  }
  // Pick complete source entries using their additional time as the cost.
  // Remove overlaps only after selection, without trimming to fill the limit.
  const reportRows = [];
  let selectedMs = 0, selectedUntil = -Infinity;
  for (const { entry, start, end } of intervals) {
    const uncoveredStart = Math.max(start, selectedUntil);
    const duration = end - uncoveredStart;
    if (duration <= 0 || selectedMs + duration > maxHours * HOUR_MS) continue;
    reportRows.push(countedRow(entry, uncoveredStart, end));
    selectedMs += duration;
    selectedUntil = end;
  }
  // Keep all actual time not represented by the selected source entries
  // available for inspection. This is never assigned to another employee.
  const overflowRows = [];
  for (const row of actualRows) {
    let cursor = new Date(row.arrived_at).getTime();
    const end = new Date(row.left_at).getTime();
    for (const included of reportRows) {
      const includedStart = new Date(included.arrived_at).getTime(), includedEnd = new Date(included.left_at).getTime();
      if (includedEnd <= cursor) continue;
      if (includedStart >= end) break;
      if (includedStart > cursor) overflowRows.push(countedRow(row, cursor, includedStart));
      cursor = Math.max(cursor, includedEnd);
      if (cursor >= end) break;
    }
    if (cursor < end) overflowRows.push(countedRow(row, cursor, end));
  }
  const actualMs = actualRows.reduce((total, row) => total + (new Date(row.left_at) - new Date(row.arrived_at)), 0);
  return { reportRows, overflowRows, summary: {
    source: "work_time_entries",
    source_entry_count: entries.length,
    actual_hours: actualMs / HOUR_MS,
    report_hours: selectedMs / HOUR_MS,
    excluded_hours: (actualMs - selectedMs) / HOUR_MS,
    remaining_hours: Math.max(0, maxHours - selectedMs / HOUR_MS),
  } };
}

export async function documentWorkTime(db, input, user) {
  const scope = user.role === "OWNER" ? "TRUE" : "e.location_id IN (SELECT location_id FROM user_locations WHERE user_id=$4)";
  const values = [input.userId, input.from, input.to];
  if (user.role !== "OWNER") values.push(user.sub);
  const { rows } = await db.query(`SELECT e.id,e.arrived_at,e.left_at,e.note,l.id location_id,l.name location_name,
      COALESCE(b.id::text,e.booking_snapshot->>'reference') booking_id,
      COALESCE(b.customer_name,e.booking_snapshot->>'customerName','Без брони') booking_customer,
      COALESCE(b.product_name,e.booking_snapshot->>'productName') booking_product,
      COALESCE(r.name,e.booking_snapshot->>'roomName') room_name,
      ($2::date::timestamp AT TIME ZONE l.timezone) period_start,
      (($3::date+1)::timestamp AT TIME ZONE l.timezone) period_end
    FROM work_time_entries e JOIN locations l ON l.id=e.location_id
      LEFT JOIN bookings b ON b.id=e.booking_id LEFT JOIN rooms r ON r.id=b.room_id
    WHERE e.user_id=$1
      AND e.arrived_at<(($3::date+1)::timestamp AT TIME ZONE l.timezone)
      AND e.left_at>($2::date::timestamp AT TIME ZONE l.timezone)
      AND ${scope}
    ORDER BY e.arrived_at,e.left_at DESC,e.id`, values);
  const entries = rows.map(row => ({ ...row, hours: (new Date(row.left_at) - new Date(row.arrived_at)) / HOUR_MS }));
  const prepared = prepareDocumentWorkTime(entries, input.maxHours);
  return { ...prepared, entries: entries.map(({ period_start, period_end, ...entry }) => entry) };
}
