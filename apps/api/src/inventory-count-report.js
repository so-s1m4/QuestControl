export async function inventoryReportAdmin(db, count) {
  if (count.report_admin_id) return count.report_admin_id;
  if (!count.completed_by) return null;
  const { rows: [admin] } = await db.query(
    "SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=$1 AND r.name IN ('ADMIN','OWNER')",
    [count.completed_by],
  );
  return admin?.id ?? null;
}

export async function inventoryReportPayload(db, count) {
  const adminId = await inventoryReportAdmin(db, count);
  const assigneeId = count.assignee_id === adminId && count.completed_by !== adminId
    ? count.completed_by : count.assignee_id;
  const { rows: [summary] } = await db.query(`SELECT l.name AS location,closer.display_name AS "closedBy"
      FROM locations l LEFT JOIN users closer ON closer.id=$2 WHERE l.id=$1`, [count.location_id, count.completed_by]);
  const { rows: signers } = await db.query(`SELECT u.id,u.display_name AS name,s.content_type,s.image_data
      FROM users u LEFT JOIN user_signatures s ON s.user_id=u.id WHERE u.id=ANY($1::uuid[])`,
  [[assigneeId, adminId].filter(Boolean)]);
  const { rows: entries } = await db.query(`SELECT e.item_name AS name,e.expected_zone_name AS zone,e.expected_storage AS expected,
      e.actual_storage AS actual,e.status,e.method,e.note,u.display_name AS "checkedBy"
      FROM inventory_count_entries e LEFT JOIN users u ON u.id=e.checked_by WHERE e.count_id=$1
      ORDER BY lower(e.expected_zone_name) NULLS LAST,lower(e.expected_storage),lower(e.item_name),e.asset_id`, [count.id]);
  const signature = (userId, includeImage = true) => {
    const user = signers.find(signer => signer.id === userId);
    if (!user) return null;
    return {
      name: user.name, ...(user.image_data && includeImage ? {
        mimeType: user.content_type, photoBase64: Buffer.from(user.image_data).toString("base64"),
      } : {}),
    };
  };
  return {
    ...summary, completedAt: count.completed_at, period: count.period.slice(0, 7), timezone: count.timezone, entries,
    technician: signature(assigneeId, assigneeId !== adminId), administrator: signature(adminId),
  };
}

export function createInventoryReportRenderer(url, fetcher = fetch) {
  return async payload => {
    const response = await fetcher(new URL("/inventory-report", url), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) throw new Error("Inventory report renderer failed");
    const pdf = Buffer.from(await response.arrayBuffer());
    if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new Error("Invalid inventory report PDF");
    return pdf;
  };
}
