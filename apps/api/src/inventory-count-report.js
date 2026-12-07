export async function inventoryReportAdmin(db, count) {
  if (count.report_admin_id) return count.report_admin_id;
  if (!count.completed_by) return null;
  const { rows: [admin] } = await db.query(
    "SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=$1 AND r.name IN ('ADMIN','OWNER')",
    [count.completed_by],
  );
  return admin?.id ?? null;
}

// Before completion only availability is disclosed. A completed protocol may display
// the same signer images as the downloadable document.
export async function inventoryReportSigners(db, count, { includeImages = false } = {}) {
  const adminId = await inventoryReportAdmin(db, count);
  const technicianId = count.assignee_id === adminId && count.completed_by !== adminId
    ? count.completed_by : count.assignee_id;
  const { rows } = await db.query(`SELECT u.id,u.display_name AS name,s.user_id IS NOT NULL AS uploaded
      ${includeImages ? ",s.content_type,s.image_data" : ""}
      FROM users u LEFT JOIN user_signatures s ON s.user_id=u.id WHERE u.id=ANY($1::uuid[])`,
    [[technicianId, adminId].filter(Boolean)]);
  const signer = (id, useImage = true) => {
    const row = rows.find(user => user.id === id);
    if (!row) return null;
    return {
      name: row.name, uploaded: useImage && row.uploaded,
      ...(useImage && row.image_data ? {
        mimeType: row.content_type, photoBase64: Buffer.from(row.image_data).toString("base64"),
      } : {}),
    };
  };
  return { technician: signer(technicianId, technicianId !== adminId), administrator: signer(adminId) };
}

export async function inventoryReportPayload(db, count) {
  const { technician, administrator } = await inventoryReportSigners(db, count, { includeImages: true });
  const forDocument = signer => {
    if (!signer) return null;
    const { uploaded, ...signature } = signer;
    return signature;
  };
  const { rows: [summary] } = await db.query(`SELECT l.name AS location,closer.display_name AS "closedBy"
      FROM locations l LEFT JOIN users closer ON closer.id=$2 WHERE l.id=$1`, [count.location_id, count.completed_by]);
  const { rows: entries } = await db.query(`SELECT e.asset_id AS id,e.item_name AS name,e.expected_zone_name AS zone,e.expected_storage AS expected,
      e.actual_storage AS actual,e.status,e.method,e.note,u.display_name AS "checkedBy"
      FROM inventory_count_entries e LEFT JOIN users u ON u.id=e.checked_by WHERE e.count_id=$1
      ORDER BY lower(e.expected_zone_name) NULLS LAST,lower(e.expected_storage),lower(e.item_name),e.asset_id`, [count.id]);
  return {
    ...summary, completedAt: count.completed_at, period: count.period.slice(0, 7), timezone: count.timezone, entries,
    technician: forDocument(technician), administrator: forDocument(administrator),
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
