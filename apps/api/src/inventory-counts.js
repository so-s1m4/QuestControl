import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { inventoryReportAdmin, inventoryReportPayload, inventoryReportSigners } from "./inventory-count-report.js";

const qrPattern = /^qc-inventory:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
export function parseInventoryQr(value) {
  return typeof value === "string" ? value.trim().match(qrPattern)?.[1].toLowerCase() ?? null : null;
}

const id = z.string().uuid();
const storage = z.string().trim().min(1).max(250);
const assetName = z.string().trim().min(1).max(120).refine(value => !value.includes("\0"));
const categoryInput = z.object({ locationId: id, name: z.string().trim().min(1).max(80).refine(value => !value.includes("\0")) });
const imageLimit = 5 * 1024 * 1024;
const verdicts = ["ACCEPTED", "REWORK", "NONCOMPLIANT"];
const assetStorageFields = {
  expectedStorage: storage, zoneId: id.nullable().optional(), categoryId: id.nullable().optional(),
  registrationPhotoRequired: z.boolean().optional(), countPhotoRequired: z.boolean().optional(),
};
const assetInput = z.union([
  z.object({ locationId: id, name: assetName, ...assetStorageFields }),
  z.object({ itemId: id, ...assetStorageFields }),
]);
const editAssetInput = z.object({ name: assetName, ...assetStorageFields }).partial()
  .refine(value => Object.keys(value).length > 0);
const scanInput = z.object({ code: z.string().max(100) });
const photoInput = z.object({
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  base64: z.string().min(4).max(Math.ceil(imageLimit / 3) * 4),
  photoCode: z.string().max(100).optional(),
});
const photoVerdict = z.object({ verdict: z.enum(verdicts), explanation: z.string().trim().min(1).max(2000) });
const scheduleInput = z.object({
  assigneeId: id, startDay: z.number().int().min(1).max(31), dueDay: z.number().int().min(1).max(31),
  reminderHour: z.number().int().min(0).max(23), enabled: z.boolean().default(true),
}).refine(value => value.dueDay >= value.startDay);
const entryInput = z.object({
  status: z.enum(["FOUND", "MOVED", "MISSING"]),
  actualStorage: storage.optional(),
  note: z.string().trim().min(1).max(500).optional(),
});
const managers = ["OWNER", "ADMIN"];
const inventoryRoles = [...managers, "TECHNICIAN", "OPERATOR"];
const manageAssets = role => [...managers, "TECHNICIAN"].includes(role);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const phoneTokenHash = token => createHash("sha256").update(token).digest("hex");
const phoneLinkFields = 'id,expires_at AS "expiresAt",(connected_at IS NOT NULL) AS connected';

function countQr(body) {
  const qr = parseInventoryQr(scanInput.parse(body).code);
  if (!qr) fail(400, "INVALID_INVENTORY_QR");
  return qr;
}

const hasPhotoSql = "EXISTS (SELECT 1 FROM inventory_count_photos p WHERE p.count_id=e.count_id AND p.asset_id=e.asset_id)";

async function saveCountPhoto(client, countId, entry, userId, body) {
  if (body.base64 === undefined && body.mimeType === undefined) return entry.has_photo;
  const input = photoInput.parse(body);
  await client.query(`INSERT INTO inventory_count_photos(count_id,asset_id,mime_type,photo,submitted_by)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(count_id,asset_id) DO NOTHING`,
  [countId, entry.asset_id, input.mimeType, readPhoto(input), userId]);
  return true;
}

async function recordCountQr(client, countId, body, userId) {
  const qr = countQr(body);
  const { rows: [entry] } = await client.query(`SELECT e.asset_id,e.status,e.item_name,e.count_photo_required,${hasPhotoSql} AS has_photo
    FROM inventory_count_entries e JOIN inventory_assets a ON a.id=e.asset_id
    WHERE e.count_id=$1 AND a.qr_token=$2 AND a.retired_at IS NULL FOR UPDATE OF e`, [countId, qr]);
  if (!entry) fail(404, "QR_NOT_IN_COUNT");
  const hasPhoto = await saveCountPhoto(client, countId, entry, userId, body);
  if (entry.count_photo_required && !hasPhoto) {
    return { requiresPhoto: true, assetId: entry.asset_id, itemName: entry.item_name, alreadyCounted: false, status: entry.status };
  }
  if (entry.status !== "MOVED") {
    await client.query(`UPDATE inventory_count_entries SET status='FOUND',method='QR',
      actual_storage=CASE WHEN status='FOUND' THEN actual_storage ELSE expected_storage END,
      note=CASE WHEN status='FOUND' THEN note END,checked_by=$3,checked_at=now()
      WHERE count_id=$1 AND asset_id=$2 AND (status<>'FOUND' OR method='MANUAL')`,
    [countId, entry.asset_id, userId]);
  }
  return {
    assetId: entry.asset_id, itemName: entry.item_name, alreadyCounted: ["FOUND", "MOVED"].includes(entry.status),
    status: entry.status === "MOVED" ? "MOVED" : "FOUND",
  };
}

async function updateCountEntry(client, countId, assetId, body, userId) {
  const input = entryInput.parse(body);
  if (input.status === "MOVED" && !input.actualStorage) fail(400, "ACTUAL_STORAGE_REQUIRED");
  const { rows: [entry] } = await client.query(`SELECT asset_id,status,method,expected_storage,count_photo_required,
      ${hasPhotoSql} AS has_photo FROM inventory_count_entries e
    WHERE count_id=$1 AND asset_id=$2 FOR UPDATE OF e`,
    [countId, assetId]);
  if (!entry) fail(404, "COUNT_ENTRY_NOT_FOUND");
  const recordedByQr = entry.method === "QR" && input.status !== "MISSING";
  if (!recordedByQr && input.status !== "MISSING" && !input.note) fail(400, "MANUAL_REASON_REQUIRED");
  if (input.status !== "MISSING") {
    const hasPhoto = await saveCountPhoto(client, countId, entry, userId, body);
    if (entry.count_photo_required && !hasPhoto) fail(409, "COUNT_PHOTO_REQUIRED");
  }
  await client.query(`UPDATE inventory_count_entries SET status=$3,method=$4,actual_storage=$5,note=$6,
      checked_by=$7,checked_at=now() WHERE count_id=$1 AND asset_id=$2`,
  [countId, assetId, input.status, recordedByQr ? "QR" : "MANUAL",
    input.status === "FOUND" ? entry.expected_storage : input.status === "MOVED" ? input.actualStorage : null,
    input.note || null, userId]);
}

async function recordMissing(client, countId, assetId, userId) {
  const { rows: [entry] } = await client.query(`SELECT asset_id,status FROM inventory_count_entries
    WHERE count_id=$1 AND asset_id=$2`, [countId, assetId]);
  if (!entry) fail(404, "COUNT_ENTRY_NOT_FOUND");
  if (entry.status === "MISSING") return;
  if (entry.status !== "UNACCOUNTED") fail(409, "COUNT_ENTRY_ALREADY_FOUND");
  await client.query(`UPDATE inventory_count_entries SET status='MISSING',method='MANUAL',checked_by=$3,checked_at=now()
    WHERE count_id=$1 AND asset_id=$2`, [countId, assetId, userId]);
}

function readPhoto({ mimeType, base64 }) {
  const photo = Buffer.from(base64, "base64");
  const jpeg = photo[0] === 0xff && photo[1] === 0xd8 && photo[2] === 0xff;
  const png = photo.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const webp = photo.toString("ascii", 0, 4) === "RIFF" && photo.toString("ascii", 8, 12) === "WEBP";
  const matches = { "image/jpeg": jpeg, "image/png": png, "image/webp": webp };
  if (photo.length > imageLimit || photo.toString("base64") !== base64 || !matches[mimeType]) fail(400, "INVALID_PHOTO");
  return photo;
}

async function inTransaction(db, process) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await process(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const lockCountCreation = client => client.query("SELECT pg_advisory_xact_lock(hashtext('questcontrol-inventory-counts'))");

export async function createDueInventoryCounts(db, now = new Date()) {
  return inTransaction(db, async client => {
    // Take the lock before reading a snapshot so registration and count creation see each other's commits.
    await lockCountCreation(client);
    return client.query(`WITH periods AS (
      SELECT s.*,l.timezone,month_start::date AS period
      FROM inventory_count_schedules s JOIN locations l ON l.id=s.location_id
      CROSS JOIN LATERAL generate_series(GREATEST(s.start_month::timestamp, (
          SELECT max(c.period) + interval '1 month' FROM inventory_counts c WHERE c.location_id=s.location_id
        )),
        date_trunc('month',$1::timestamptz AT TIME ZONE l.timezone),interval '1 month') AS month_start
      WHERE s.enabled AND s.assignee_id IS NOT NULL
    ), planned AS (
      SELECT *, (period + LEAST(start_day-1, (period + interval '1 month')::date-period-1))::timestamp
          AT TIME ZONE timezone AS starts_at,
        (period + LEAST(due_day, (period + interval '1 month')::date-period))::timestamp
          AT TIME ZONE timezone AS due_at
      FROM periods
    ), created AS (
      INSERT INTO inventory_counts(location_id,assignee_id,period,timezone,starts_at,due_at,reminder_hour)
      SELECT location_id,assignee_id,period,timezone,starts_at,due_at,reminder_hour
      FROM planned WHERE starts_at <= $1::timestamptz
      ON CONFLICT(location_id,period) DO NOTHING
      RETURNING id,location_id,period,timezone
    )
    INSERT INTO inventory_count_entries(count_id,asset_id,item_name,expected_storage,expected_zone_id,expected_zone_name,count_photo_required)
    SELECT c.id,a.id,a.name,a.expected_storage,z.id,z.name,a.count_photo_required
    FROM created c JOIN inventory_assets a ON a.location_id=c.location_id AND a.retired_at IS NULL
    LEFT JOIN rooms z ON z.id=a.zone_id AND z.location_id=a.location_id
    WHERE a.created_at < (c.period + interval '1 month') AT TIME ZONE c.timezone`,
      [now],
    );
  });
}

async function checkInventoryZone(client, locationId, zoneId) {
  if (zoneId == null) return null;
  const { rows: [zone] } = await client.query("SELECT name FROM rooms WHERE id=$1 AND location_id=$2 FOR SHARE", [zoneId, locationId]);
  if (!zone) fail(400, "ZONE_NOT_IN_LOCATION");
  return zone.name;
}

// Printed inventory IDs live at the start of legacy item names as well as new ones.
async function checkLabelId(client, locationId, name, except = null) {
  const match = name?.match(/^([a-z]{1,6}\d{1,8})\s+·\s+/i);
  if (!match) return;
  const { rowCount } = await client.query(`SELECT 1 FROM inventory_assets WHERE location_id=$1
    AND retired_at IS NULL AND id IS DISTINCT FROM $3::uuid
    AND upper(substring(name from '^([A-Za-z]{1,6}[0-9]{1,8})[[:space:]]+·[[:space:]]+'))=$2 LIMIT 1`,
    [locationId, match[1].toUpperCase(), except]);
  if (rowCount) fail(409, "INVENTORY_ID_ALREADY_EXISTS");
}

async function requireAssetLocation(client, req, access, locationId) {
  if (!await access(req, locationId, client)) fail(403, "LOCATION_FORBIDDEN");
  const location = await client.query("SELECT 1 FROM locations WHERE id=$1 FOR KEY SHARE", [locationId]);
  if (!location.rowCount) fail(404, "LOCATION_NOT_FOUND");
}

async function checkInventoryCategory(client, locationId, categoryId) {
  if (categoryId == null) return;
  const { rows } = await client.query(
    "SELECT id FROM inventory_asset_categories WHERE id=$1 AND location_id=$2 FOR KEY SHARE", [categoryId, locationId],
  );
  if (!rows.length) fail(400, "CATEGORY_NOT_IN_LOCATION");
}

async function scopedAsset(client, req, access, assetId, lock = false) {
  const { rows } = await client.query(
    `SELECT a.* FROM inventory_assets a
     WHERE a.id=$1 AND a.retired_at IS NULL ${lock ? "FOR UPDATE OF a" : ""}`,
    [assetId],
  );
  const asset = rows[0];
  if (!asset) fail(404, "ASSET_NOT_FOUND");
  if (!await access(req, asset.location_id, client)) fail(403, "LOCATION_FORBIDDEN");
  return asset;
}

async function scopedCount(client, req, access, countId, lock = false) {
  const { rows } = await client.query(
    `SELECT id,location_id,assignee_id,period::text,timezone,starts_at,due_at,reminder_hour,completed_at,completed_by,report_admin_id
     FROM inventory_counts WHERE id=$1 ${lock ? "FOR UPDATE" : ""}`, [countId],
  );
  const count = rows[0];
  if (!count) fail(404, "INVENTORY_COUNT_NOT_FOUND");
  if (!await access(req, count.location_id, client)) fail(403, "LOCATION_FORBIDDEN");
  if (!managers.includes(req.user.role) && count.assignee_id !== req.user.sub) fail(403, "COUNT_ASSIGNMENT_REQUIRED");
  if (lock && count.completed_at) fail(409, "COUNT_ALREADY_CLOSED");
  return count;
}

async function processPendingPhotos(db, runAi) {
  // A lease permits another process to retry a request after a worker dies.
  for (let index = 0; index < 3; index += 1) {
    const { rows: [check] } = await db.query(
      `WITH next_check AS (
        SELECT ch.id,a.name AS title
        FROM inventory_asset_checks ch JOIN inventory_assets a ON a.id=ch.asset_id
        WHERE ch.verdict IS NULL AND ch.retry_at<=now() AND (ch.lease_until IS NULL OR ch.lease_until<now())
          AND a.qr_token=ch.qr_token AND a.retired_at IS NULL
        ORDER BY ch.retry_at FOR UPDATE OF ch SKIP LOCKED LIMIT 1
      )
      UPDATE inventory_asset_checks ch
      SET lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes',attempts=attempts+1
      FROM next_check n WHERE ch.id=n.id
      RETURNING ch.id,ch.lease_token,ch.mime_type,ch.photo,ch.attempts,n.title`,
    );
    if (!check) return;
    try {
      const result = photoVerdict.parse(await runAi("evaluatePhoto", {
        mimeType: check.mime_type,
        base64: Buffer.from(check.photo).toString("base64"),
        title: check.title,
        criteria: [
          `На фотографии целиком виден предмет, соответствующий типу «${check.title}».`,
          "На предмете видна приклеенная этикетка с QR-кодом. Оцени только видимые признаки.",
        ],
      }));
      await db.query(
        `UPDATE inventory_asset_checks SET verdict=$3,explanation=$4,evaluated_at=now(),lease_token=NULL,lease_until=NULL
         WHERE id=$1 AND lease_token=$2`, [check.id, check.lease_token, result.verdict, result.explanation],
      );
    } catch {
      const retryMinutes = Math.min(15, 2 ** Math.min(check.attempts - 1, 4));
      await db.query(
        `UPDATE inventory_asset_checks SET retry_at=now()+($3::integer * interval '1 minute'),lease_token=NULL,lease_until=NULL
         WHERE id=$1 AND lease_token=$2`, [check.id, check.lease_token, retryMinutes],
      );
    }
  }
}

async function sendCountReminders(db, sendTelegram) {
  const { rows: due } = await db.query(
    `SELECT c.id,c.assignee_id,l.name AS location_name,t.chat_id,c.period::text,c.due_at<=now() AS overdue,
       (now() AT TIME ZONE c.timezone)::date::text AS local_day,
       ((c.due_at AT TIME ZONE c.timezone)::date-1)::text AS due_day
     FROM inventory_counts c JOIN locations l ON l.id=c.location_id
     JOIN users u ON u.id=c.assignee_id AND u.is_active
     JOIN telegram_connections t ON t.user_id=c.assignee_id
     LEFT JOIN inventory_count_reminders r ON r.count_id=c.id AND r.recipient_id=c.assignee_id
       AND r.local_day=(now() AT TIME ZONE c.timezone)::date
     WHERE c.completed_at IS NULL AND c.starts_at<=now() AND r.sent_at IS NULL
       AND (r.claim_until IS NULL OR r.claim_until<now())
       AND EXTRACT(HOUR FROM now() AT TIME ZONE c.timezone)>=c.reminder_hour
       AND (r.local_day IS NOT NULL OR (c.starts_at AT TIME ZONE c.timezone)::date=(now() AT TIME ZONE c.timezone)::date
         OR ((c.due_at AT TIME ZONE c.timezone)::date-1)<=(now() AT TIME ZONE c.timezone)::date
         OR NOT EXISTS (SELECT 1 FROM inventory_count_reminders prev WHERE prev.count_id=c.id
           AND prev.recipient_id=c.assignee_id AND prev.sent_at IS NOT NULL))
     ORDER BY c.due_at LIMIT 50`,
  );
  for (const count of due) {
    const { rows: [claim] } = await db.query(
      `INSERT INTO inventory_count_reminders(count_id,recipient_id,local_day,claim_token,claim_until)
       VALUES($1,$2,$3,gen_random_uuid(),now()+interval '2 minutes')
       ON CONFLICT (count_id,recipient_id,local_day) DO UPDATE
       SET claim_token=EXCLUDED.claim_token,claim_until=EXCLUDED.claim_until
       WHERE inventory_count_reminders.sent_at IS NULL AND inventory_count_reminders.claim_until<now()
       RETURNING claim_token`, [count.id, count.assignee_id, count.local_day],
    );
    if (!claim) continue;
    try {
      const title = count.overdue ? "Инвентаризация электроники просрочена" : "Проведите инвентаризацию электроники";
      const location = count.location_name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      await sendTelegram(count.chat_id, `<b>${title}</b>\n${location} · ${count.period.slice(0, 7)}\nСрок: ${count.due_day}\nОткройте «Инвентарь → Инвентаризации» в QuestControl.`);
      await db.query(
        "UPDATE inventory_count_reminders SET sent_at=now(),claim_token=NULL,claim_until=NULL WHERE count_id=$1 AND recipient_id=$2 AND local_day=$3 AND claim_token=$4",
        [count.id, count.assignee_id, count.local_day, claim.claim_token],
      );
    } catch {
      // The short lease also spaces retries when Telegram is temporarily unavailable.
    }
  }
}

export function registerInventoryCounts(app, { db, auth, locationAllowed, audit, runAi, telegramEnabled, sendTelegram, renderReport }) {
  const use = handler => (req, res, next) => Promise.resolve().then(() => {
    if (!inventoryRoles.includes(req.user?.role)) fail(403, "FORBIDDEN");
    res.set("Cache-Control", "no-store");
    return handler(req, res);
  }).catch(next);
  let scheduling = false;
  let evaluating = false;
  async function runPhotoQueue() {
    if (evaluating) return;
    evaluating = true;
    try { await processPendingPhotos(db, runAi); }
    catch (error) { console.error("Inventory photo queue failed", error.code || error.name); }
    finally { evaluating = false; }
  }

  app.get("/inventory/electronics", auth, use(async (req, res) => {
    const locationId = id.parse(req.query.locationId);
    if (!await locationAllowed(req, locationId)) fail(403, "LOCATION_FORBIDDEN");
    const management = managers.includes(req.user.role);
    const [assets, categories, counts, schedules, assignees] = await Promise.all([
      db.query(`SELECT a.id,a.item_id,a.name AS item_name,a.expected_storage,a.qr_token,a.label_scanned_at,a.registration_photo_required,a.count_photo_required,
        z.id AS zone_id,z.name AS zone_name,ca.id AS category_id,ca.name AS category_name,
        ch.id AS check_id,ch.verdict,ch.explanation,ch.submitted_at,ch.evaluated_at
        FROM inventory_assets a
        LEFT JOIN rooms z ON z.id=a.zone_id AND z.location_id=a.location_id
        LEFT JOIN inventory_asset_categories ca ON ca.id=a.category_id AND ca.location_id=a.location_id
        LEFT JOIN LATERAL (SELECT ch.id,ch.verdict,ch.explanation,ch.submitted_at,ch.evaluated_at
          FROM inventory_asset_checks ch WHERE ch.asset_id=a.id AND ch.qr_token=a.qr_token
          ORDER BY ch.submitted_at DESC,ch.id DESC LIMIT 1) ch ON true
        WHERE a.location_id=$1 AND a.retired_at IS NULL
        ORDER BY lower(z.name) NULLS LAST,lower(a.expected_storage),lower(a.name),a.created_at`, [locationId]),
      db.query("SELECT id,name FROM inventory_asset_categories WHERE location_id=$1 ORDER BY lower(name),id", [locationId]),
      db.query(`SELECT c.id,c.assignee_id,u.display_name AS assignee_name,c.period::text,c.due_at,c.completed_at,c.timezone,
          count(e.asset_id)::integer AS item_count,count(e.asset_id) FILTER (WHERE e.status<>'UNACCOUNTED')::integer AS checked_count
        FROM inventory_counts c LEFT JOIN inventory_count_entries e ON e.count_id=c.id LEFT JOIN users u ON u.id=c.assignee_id
        WHERE c.location_id=$1 AND ($2::boolean OR c.assignee_id=$3)
        GROUP BY c.id,u.display_name ORDER BY c.completed_at IS NOT NULL,c.period DESC LIMIT 48`,
      [locationId, management, req.user.sub]),
      management ? db.query("SELECT assignee_id,start_day,due_day,reminder_hour,enabled FROM inventory_count_schedules WHERE location_id=$1", [locationId]) : { rows: [] },
      management ? db.query(`SELECT u.id,u.display_name FROM users u JOIN roles r ON r.id=u.role_id
        WHERE u.is_active AND r.name IN ('OWNER','ADMIN','TECHNICIAN','OPERATOR') AND (
          r.name='OWNER' OR EXISTS (SELECT 1 FROM user_locations ul WHERE ul.user_id=u.id AND ul.location_id=$1))
        ORDER BY lower(u.display_name)`, [locationId]) : { rows: [] },
    ]);
    res.json({
      assets: assets.rows.map(({ qr_token, ...asset }) => ({
        ...asset, ...(manageAssets(req.user.role) ? { qr_code: `qc-inventory:${qr_token}` } : {}),
      })),
      categories: categories.rows, counts: counts.rows, schedule: schedules.rows[0] || null, assignees: assignees.rows,
      canManageSchedule: management, canManageAssets: manageAssets(req.user.role),
    });
  }));

  app.post("/inventory/electronics/categories", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const { locationId, name } = categoryInput.parse(req.body);
    const category = await inTransaction(db, async client => {
      await requireAssetLocation(client, req, locationAllowed, locationId);
      const { rows: [row] } = await client.query(
        `INSERT INTO inventory_asset_categories(location_id,name) VALUES($1,$2)
         ON CONFLICT (location_id, lower(name)) DO NOTHING RETURNING id,name`,
        [locationId, name],
      );
      if (!row) fail(409, "CATEGORY_ALREADY_EXISTS");
      return row;
    });
    await audit(req, "inventory.asset.category.create", "inventory_asset_category", category.id, null, { locationId, name: category.name });
    res.status(201).json(category);
  }));

  app.post("/inventory/electronics/assets", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const input = assetInput.parse(req.body);
    const asset = await inTransaction(db, async client => {
      await lockCountCreation(client);
      const identity = "itemId" in input ? (await client.query(
        'SELECT location_id AS "locationId",name FROM inventory_items WHERE id=$1 AND is_active FOR SHARE', [input.itemId],
      )).rows[0] : input;
      if (!identity) fail(404, "ITEM_NOT_FOUND");
      await requireAssetLocation(client, req, locationAllowed, identity.locationId);
      await checkLabelId(client, identity.locationId, identity.name);
      const zoneName = await checkInventoryZone(client, identity.locationId, input.zoneId);
      await checkInventoryCategory(client, identity.locationId, input.categoryId);
      const { rows: [row] } = await client.query(
        `INSERT INTO inventory_assets(location_id,name,expected_storage,created_by,zone_id,category_id,registration_photo_required,count_photo_required)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,location_id,name,expected_storage,qr_token,zone_id,category_id,registration_photo_required,count_photo_required`,
        [identity.locationId, identity.name, input.expectedStorage, req.user.sub, input.zoneId ?? null, input.categoryId ?? null, input.registrationPhotoRequired ?? false, input.countPhotoRequired ?? false],
      );
      await client.query(
        `WITH latest_open AS (
           SELECT id FROM inventory_counts WHERE location_id=$1 AND completed_at IS NULL
           ORDER BY period DESC LIMIT 1 FOR UPDATE
         )
         INSERT INTO inventory_count_entries(count_id,asset_id,item_name,expected_storage,expected_zone_id,expected_zone_name,count_photo_required)
         SELECT id,$2,$3,$4,$5,$6,$7 FROM latest_open`,
        [row.location_id, row.id, row.name, row.expected_storage, row.zone_id, zoneName, input.countPhotoRequired ?? false],
      );
      return row;
    });
    await audit(req, "inventory.asset.create", "inventory_asset", asset.id, null,
      { locationId: asset.location_id, name: asset.name, expectedStorage: asset.expected_storage, zoneId: asset.zone_id, categoryId: asset.category_id, registrationPhotoRequired: asset.registration_photo_required, countPhotoRequired: asset.count_photo_required });
    res.status(201).json({ id: asset.id, qr_code: `qc-inventory:${asset.qr_token}`, registration_photo_required: asset.registration_photo_required, count_photo_required: asset.count_photo_required });
  }));

  app.patch("/inventory/electronics/assets/:assetId", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const asset = await scopedAsset(db, req, locationAllowed, id.parse(req.params.assetId));
    const { name, expectedStorage, zoneId, categoryId, registrationPhotoRequired, countPhotoRequired } = editAssetInput.parse(req.body);
    const updated = await inTransaction(db, async client => {
      await lockCountCreation(client);
      if (name && name !== asset.name) await checkLabelId(client, asset.location_id, name, asset.id);
      await checkInventoryZone(client, asset.location_id, zoneId);
      await checkInventoryCategory(client, asset.location_id, categoryId);
      const { rows: [row] } = await client.query(
        `UPDATE inventory_assets SET name=COALESCE($2,name),expected_storage=COALESCE($3,expected_storage),
           zone_id=CASE WHEN $4::boolean THEN $5::uuid ELSE zone_id END,
           category_id=CASE WHEN $6::boolean THEN $7::uuid ELSE category_id END,
           registration_photo_required=COALESCE($8,registration_photo_required),count_photo_required=COALESCE($9,count_photo_required)
         WHERE id=$1 AND retired_at IS NULL RETURNING name,expected_storage,zone_id,category_id,registration_photo_required,count_photo_required`,
        [asset.id, name, expectedStorage, zoneId !== undefined, zoneId ?? null, categoryId !== undefined, categoryId ?? null, registrationPhotoRequired ?? null,countPhotoRequired ?? null],
      );
      if (!row) fail(404, "ASSET_NOT_FOUND");
      if (countPhotoRequired !== undefined) {
        await client.query(`UPDATE inventory_count_entries e SET count_photo_required=$2 FROM inventory_counts c
          WHERE e.count_id=c.id AND e.asset_id=$1 AND c.completed_at IS NULL AND e.status='UNACCOUNTED'`, [asset.id, countPhotoRequired]);
      }
      return row;
    });
    await audit(req, "inventory.asset.storage", "inventory_asset", asset.id,
      { name: asset.name, expectedStorage: asset.expected_storage, zoneId: asset.zone_id, categoryId: asset.category_id, registrationPhotoRequired: asset.registration_photo_required, countPhotoRequired: asset.count_photo_required },
      { name: updated.name, expectedStorage: updated.expected_storage, zoneId: updated.zone_id, categoryId: updated.category_id, registrationPhotoRequired: updated.registration_photo_required, countPhotoRequired: updated.count_photo_required });
    res.status(204).end();
  }));

  app.delete("/inventory/electronics/assets/:assetId", auth, use(async (req, res) => {
    if (!managers.includes(req.user.role)) fail(403, "FORBIDDEN");
    const assetId = id.parse(req.params.assetId);
    const reason = z.string().trim().max(500).optional().parse(req.body?.reason);
    const { rows: removed } = await inTransaction(db, async client => {
      await lockCountCreation(client);
      const asset = await scopedAsset(client, req, locationAllowed, assetId, true);
      await client.query("UPDATE inventory_assets SET retired_at=now() WHERE id=$1", [asset.id]);
      return client.query(
        `WITH open_counts AS (
           SELECT c.id FROM inventory_counts c JOIN inventory_count_entries e ON e.count_id=c.id
           WHERE c.location_id=$1 AND c.completed_at IS NULL AND e.asset_id=$2
           ORDER BY c.period FOR UPDATE OF c
         )
         DELETE FROM inventory_count_entries e USING open_counts c
         WHERE e.count_id=c.id AND e.asset_id=$2 AND e.status='UNACCOUNTED'
         RETURNING e.count_id`, [asset.location_id, asset.id],
      );
    });
    await audit(req, "inventory.asset.retire", "inventory_asset", assetId, null,
      { reason, removedFromOpenCounts: removed.map(row => row.count_id) });
    res.status(204).end();
  }));

  app.post("/inventory/electronics/assets/:assetId/reissue", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const asset = await scopedAsset(db, req, locationAllowed, id.parse(req.params.assetId));
    const { rows: [row] } = await db.query(`UPDATE inventory_assets SET qr_token=gen_random_uuid(),label_scanned_at=NULL
      WHERE id=$1 AND qr_token=$2 RETURNING qr_token`, [asset.id, asset.qr_token]);
    if (!row) fail(409, "LABEL_CHANGED");
    await audit(req, "inventory.asset.reissue", "inventory_asset", asset.id, null, null);
    res.json({ qr_code: `qc-inventory:${row.qr_token}` });
  }));

  app.post("/inventory/electronics/assets/:assetId/scan", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const asset = await scopedAsset(db, req, locationAllowed, id.parse(req.params.assetId));
    if (parseInventoryQr(scanInput.parse(req.body).code) !== asset.qr_token) fail(409, "LABEL_MISMATCH");
    const { rows: [row] } = await db.query(`UPDATE inventory_assets SET label_scanned_at=COALESCE(label_scanned_at,now())
      WHERE id=$1 AND retired_at IS NULL AND qr_token=$2 RETURNING label_scanned_at,registration_photo_required`, [asset.id, asset.qr_token]);
    if (!row) fail(409, "LABEL_CHANGED");
    res.json(row);
  }));

  app.post("/inventory/electronics/assets/:assetId/photo", auth, use(async (req, res) => {
    if (!manageAssets(req.user.role)) fail(403, "FORBIDDEN");
    const assetId = id.parse(req.params.assetId);
    const input = photoInput.parse(req.body);
    const photo = readPhoto(input);
    const check = await inTransaction(db, async client => {
      const asset = await scopedAsset(client, req, locationAllowed, assetId, true);
      if (!asset.label_scanned_at) fail(409, "LABEL_SCAN_REQUIRED");
      if (input.photoCode && parseInventoryQr(input.photoCode) !== asset.qr_token) fail(409, "PHOTO_LABEL_MISMATCH");
      const pending = await client.query(`SELECT id FROM inventory_asset_checks
        WHERE asset_id=$1 AND qr_token=$2 AND verdict IS NULL`, [asset.id, asset.qr_token]);
      if (pending.rows.length) fail(409, "PHOTO_ALREADY_PENDING");
      const { rows: [row] } = await client.query(`INSERT INTO inventory_asset_checks(asset_id,qr_token,mime_type,photo,submitted_by)
        VALUES($1,$2,$3,$4,$5) RETURNING id`, [asset.id, asset.qr_token, input.mimeType, photo, req.user.sub]);
      return row;
    });
    res.status(202).json(check);
    void runPhotoQueue();
  }));

  app.get("/inventory/electronics/assets/:assetId/checks", auth, use(async (req, res) => {
    const asset = await scopedAsset(db, req, locationAllowed, id.parse(req.params.assetId));
    const { rows } = await db.query(`SELECT id,submitted_at,evaluated_at,verdict,explanation FROM inventory_asset_checks
      WHERE asset_id=$1 ORDER BY submitted_at DESC LIMIT 100`, [asset.id]);
    res.json(rows);
  }));

  app.get("/inventory/electronics/assets/:assetId/checks/:checkId/photo", auth, use(async (req, res) => {
    const asset = await scopedAsset(db, req, locationAllowed, id.parse(req.params.assetId));
    const { rows: [row] } = await db.query("SELECT mime_type,photo FROM inventory_asset_checks WHERE asset_id=$1 AND id=$2",
      [asset.id, id.parse(req.params.checkId)]);
    if (!row) fail(404, "PHOTO_NOT_FOUND");
    res.type(row.mime_type).send(Buffer.from(row.photo));
  }));

  app.put("/inventory/electronics/schedule/:locationId", auth, use(async (req, res) => {
    if (!managers.includes(req.user.role)) fail(403, "FORBIDDEN");
    const locationId = id.parse(req.params.locationId);
    if (!await locationAllowed(req, locationId)) fail(403, "LOCATION_FORBIDDEN");
    const input = scheduleInput.parse(req.body);
    const { rows: [assignee] } = await db.query(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
      WHERE u.id=$1 AND u.is_active AND r.name IN ('OWNER','ADMIN','TECHNICIAN','OPERATOR')
        AND (r.name='OWNER' OR EXISTS (SELECT 1 FROM user_locations ul WHERE ul.user_id=u.id AND ul.location_id=$2))`,
      [input.assigneeId, locationId]);
    if (!assignee) fail(400, "INVALID_ASSIGNEE");
    await inTransaction(db, async client => {
      const saved = await client.query(`INSERT INTO inventory_count_schedules(location_id,assignee_id,start_month,start_day,due_day,reminder_hour,enabled)
        SELECT id,$2,date_trunc('month',now() AT TIME ZONE timezone)::date,$3,$4,$5,$6 FROM locations WHERE id=$1
        ON CONFLICT (location_id) DO UPDATE SET assignee_id=EXCLUDED.assignee_id,
          start_month=CASE WHEN inventory_count_schedules.enabled=false AND EXCLUDED.enabled THEN EXCLUDED.start_month
            ELSE inventory_count_schedules.start_month END,
          start_day=EXCLUDED.start_day,due_day=EXCLUDED.due_day,reminder_hour=EXCLUDED.reminder_hour,enabled=EXCLUDED.enabled
        RETURNING location_id`,
        [locationId, input.assigneeId, input.startDay, input.dueDay, input.reminderHour, input.enabled]);
      if (!saved.rows.length) fail(404, "LOCATION_NOT_FOUND");
      await client.query(`UPDATE inventory_counts SET assignee_id=$2,reminder_hour=$3
        WHERE location_id=$1 AND completed_at IS NULL AND (assignee_id IS DISTINCT FROM $2 OR reminder_hour<>$3)`,
        [locationId, input.assigneeId, input.reminderHour]);
    });
    await audit(req, "inventory.count.schedule", "location", locationId, null, input);
    await createDueInventoryCounts(db);
    res.status(204).end();
  }));

  app.get("/inventory/electronics/counts/:countId", auth, use(async (req, res) => {
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    const [{ rows: entries }, { rows: [phoneLink] }] = await Promise.all([
      db.query(`SELECT e.*,${hasPhotoSql} AS has_photo,u.display_name AS checked_by_name
        FROM inventory_count_entries e LEFT JOIN users u ON u.id=e.checked_by
        WHERE e.count_id=$1
        ORDER BY lower(e.expected_zone_name) NULLS LAST,lower(e.expected_storage),lower(e.item_name),e.asset_id`, [count.id]),
      count.completed_at ? { rows: [] } : db.query(`SELECT ${phoneLinkFields} FROM inventory_count_phone_links
        WHERE count_id=$1 AND user_id=$2 AND expires_at>now()`, [count.id, req.user.sub]),
    ]);
    const canSignReport = Boolean(count.completed_at && managers.includes(req.user.role) && !await inventoryReportAdmin(db, count));
    res.json({ count, entries, phoneLink: phoneLink || null, canSignReport });
  }));

  app.get("/inventory/electronics/counts/:countId/report-signers", auth, use(async (req, res) => {
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    const prospective = count.completed_at ? count : {
      ...count, completed_by: req.user.sub, report_admin_id: managers.includes(req.user.role) ? req.user.sub : null,
    };
    res.set("Cache-Control", "private, no-store");
    res.json(await inventoryReportSigners(db, prospective, { includeImages: Boolean(count.completed_at) }));
  }));

  app.get("/inventory/electronics/counts/:countId/report", auth, use(async (req, res) => {
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    if (!count.completed_at) fail(409, "INVENTORY_REPORT_COUNT_OPEN");
    const payload = await inventoryReportPayload(db, count);
    let pdf;
    try { pdf = await renderReport(payload); }
    catch { fail(503, "INVENTORY_REPORT_UNAVAILABLE"); }
    res.type("application/pdf").attachment(`Escapers_Pruefprotokoll_Inventur_${payload.period}_${count.id.slice(0, 8)}.pdf`).send(pdf);
  }));

  app.post("/inventory/electronics/counts/:countId/report-signature", auth, use(async (req, res) => {
    if (!managers.includes(req.user.role)) fail(403, "FORBIDDEN");
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    if (!count.completed_at) fail(409, "INVENTORY_REPORT_COUNT_OPEN");
    const signer = await inventoryReportAdmin(db, count);
    if (signer === req.user.sub) return res.status(204).end();
    if (signer) fail(409, "INVENTORY_REPORT_ALREADY_SIGNED");
    const { rows: [signed] } = await db.query(`UPDATE inventory_counts SET report_admin_id=$2
      WHERE id=$1 AND report_admin_id IS NULL
        AND EXISTS(SELECT 1 FROM user_signatures WHERE user_id=$2) RETURNING id`, [count.id, req.user.sub]);
    if (!signed) {
      const current = await scopedCount(db, req, locationAllowed, count.id);
      if (current.report_admin_id === req.user.sub) return res.status(204).end();
      if (current.report_admin_id) fail(409, "INVENTORY_REPORT_ALREADY_SIGNED");
      fail(409, "INVENTORY_REPORT_SIGNATURE_REQUIRED");
    }
    await audit(req, "inventory.count.report.sign", "inventory_count", count.id, null, null);
    res.status(204).end();
  }));

  app.post("/inventory/electronics/counts/:countId/missing/:assetId", auth, use(async (req, res) => {
    const assetId = id.parse(req.params.assetId);
    await inTransaction(db, async client => {
      const count = await scopedCount(client, req, locationAllowed, id.parse(req.params.countId), true);
      await recordMissing(client, count.id, assetId, req.user.sub);
    });
    res.status(204).end();
  }));

  app.post("/inventory/electronics/counts/:countId/scan", auth, use(async (req, res) => {
    const countId = id.parse(req.params.countId);
    res.json(await inTransaction(db, async client => {
      await scopedCount(client, req, locationAllowed, countId, true);
      return recordCountQr(client, countId, req.body, req.user.sub);
    }));
  }));

  app.post("/inventory/electronics/counts/:countId/phone-link", auth, use(async (req, res) => {
    const countId = id.parse(req.params.countId);
    const token = randomBytes(32).toString("base64url");
    const link = await inTransaction(db, async client => {
      await scopedCount(client, req, locationAllowed, countId, true);
      const { rows: [created] } = await client.query(`INSERT INTO inventory_count_phone_links(count_id,user_id,token_hash,expires_at)
        VALUES($1,$2,$3,now()+interval '12 hours')
        ON CONFLICT(count_id,user_id) DO UPDATE SET id=gen_random_uuid(),token_hash=EXCLUDED.token_hash,
          expires_at=EXCLUDED.expires_at,connected_at=NULL RETURNING ${phoneLinkFields}`,
      [countId, req.user.sub, phoneTokenHash(token)]);
      return created;
    });
    res.status(201).json({ ...link, token });
  }));

  app.delete("/inventory/electronics/counts/:countId/phone-link/:linkId", auth, use(async (req, res) => {
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    await db.query("DELETE FROM inventory_count_phone_links WHERE count_id=$1 AND user_id=$2 AND id=$3",
      [count.id, req.user.sub, id.parse(req.params.linkId)]);
    res.status(204).end();
  }));

  const usePhone = (handler, allowPreview = false) => (req, res, next) => Promise.resolve().then(async () => {
    res.set("Cache-Control", "private, no-store");
    const token = req.get("X-Inventory-Phone-Token");
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(410, "PHONE_LINK_EXPIRED");
    const hash = phoneTokenHash(token);
    const result = await inTransaction(db, async client => {
      const { rows: [link] } = await client.query(`SELECT p.id,p.count_id,p.user_id,r.name AS role
        FROM inventory_count_phone_links p JOIN users u ON u.id=p.user_id AND u.is_active JOIN roles r ON r.id=u.role_id
        WHERE p.token_hash=$1 AND p.expires_at>now()`, [hash]);
      if (!link || !inventoryRoles.includes(link.role)) fail(410, "PHONE_LINK_EXPIRED");
      const user = { sub: link.user_id, role: link.role };
      const count = await scopedCount(client, { user }, locationAllowed, link.count_id, true);
      // Recheck the token after locking the count, preserving lock order with rotation and close.
      const { rows: [activeLink] } = await client.query(`SELECT id FROM inventory_count_phone_links
        WHERE id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE`, [link.id, hash]);
      if (!activeLink) fail(410, "PHONE_LINK_EXPIRED");
      if (!allowPreview || req.query.preview !== "1") {
        await client.query("UPDATE inventory_count_phone_links SET connected_at=now() WHERE id=$1 AND connected_at IS NULL", [link.id]);
      }
      return handler(client, count, user, req);
    });
    res.json(result);
  }).catch(next);

  app.get("/inventory/electronics/phone", usePhone(async (client, count) => {
    const { rows: [location] } = await client.query("SELECT name FROM locations WHERE id=$1", [count.location_id]);
    const { rows: zones } = await client.query("SELECT id,name FROM rooms WHERE location_id=$1 ORDER BY name,id", [count.location_id]);
    const { rows: entries } = await client.query(`SELECT asset_id,item_name,expected_zone_id,expected_zone_name,expected_storage,status,actual_storage,count_photo_required,${hasPhotoSql} AS has_photo
      FROM inventory_count_entries e WHERE count_id=$1
      ORDER BY lower(expected_zone_name) NULLS LAST,lower(expected_storage),lower(item_name),asset_id`, [count.id]);
    return {
      locationName: location.name, period: count.period, zones, entries,
      foundCount: entries.filter(entry => ["FOUND","MOVED"].includes(entry.status)).length,
      missingCount: entries.filter(entry => entry.status === "MISSING").length,
      checkedCount: entries.filter(entry => entry.status !== "UNACCOUNTED").length,
      totalCount: entries.length, remaining: entries.filter(entry => ["UNACCOUNTED", "MISSING"].includes(entry.status)),
    };
  }, true));

  app.post("/inventory/electronics/phone/scan", usePhone((client, count, user, req) =>
    recordCountQr(client, count.id, req.body, user.sub),
  ));

  app.post("/inventory/electronics/phone/missing/:assetId", usePhone(async (client, count, user, req) => {
    await recordMissing(client, count.id, id.parse(req.params.assetId), user.sub);
    return { status: "MISSING" };
  }));

  app.post("/inventory/electronics/phone/entry/:assetId", usePhone(async (client, count, user, req) => {
    const assetId = id.parse(req.params.assetId);
    z.enum(["FOUND", "MOVED"]).parse(req.body.status);
    await updateCountEntry(client, count.id, assetId, req.body, user.sub);
    return { assetId, status: req.body.status };
  }));

  app.get("/inventory/electronics/counts/:countId/entries/:assetId/photo", auth, use(async (req, res) => {
    const count = await scopedCount(db, req, locationAllowed, id.parse(req.params.countId));
    const { rows: [row] } = await db.query("SELECT mime_type,photo FROM inventory_count_photos WHERE count_id=$1 AND asset_id=$2",
      [count.id, id.parse(req.params.assetId)]);
    if (!row) fail(404, "PHOTO_NOT_FOUND");
    res.type(row.mime_type).send(Buffer.from(row.photo));
  }));

  app.patch("/inventory/electronics/counts/:countId/entries/:assetId", auth, use(async (req, res) => {
    const countId = id.parse(req.params.countId);
    const assetId = id.parse(req.params.assetId);
    await inTransaction(db, async client => {
      await scopedCount(client, req, locationAllowed, countId, true);
      await updateCountEntry(client, countId, assetId, req.body, req.user.sub);
    });
    res.status(204).end();
  }));

  app.post("/inventory/electronics/counts/:countId/close", auth, use(async (req, res) => {
    const countId = id.parse(req.params.countId);
    await inTransaction(db, async client => {
      const count = await scopedCount(client, req, locationAllowed, countId, true);
      const { rows } = await client.query("SELECT 1 FROM inventory_count_entries WHERE count_id=$1 AND status='UNACCOUNTED' LIMIT 1", [count.id]);
      if (rows.length) fail(409, "UNACCOUNTED_ITEMS");
      await client.query("UPDATE inventory_counts SET completed_at=now(),completed_by=$2,report_admin_id=$3 WHERE id=$1",
        [count.id, req.user.sub, managers.includes(req.user.role) ? req.user.sub : null]);
    });
    await audit(req, "inventory.count.close", "inventory_count", countId, null, null);
    res.status(204).end();
  }));

  return {
    async runOnce() {
      if (scheduling) return;
      scheduling = true;
      void runPhotoQueue();
      try {
        await createDueInventoryCounts(db);
        await db.query("DELETE FROM inventory_count_phone_links WHERE expires_at<=now()");
        if (telegramEnabled()) await sendCountReminders(db, sendTelegram);
      } catch (error) {
        console.error("Inventory count scheduler failed", error.code || error.name);
      } finally {
        scheduling = false;
      }
    },
  };
}
