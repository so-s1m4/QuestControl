import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { parseInventoryQr } from "./inventory-counts.js";
import {
  ComplianceReportError, auditChecks, auditReportFields, auditReportFilename, auditReportJson,
  createComplianceReportWorker, findAuditReportRecipient,
} from "./compliance-audit-reports.js";

const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4;
const MAX_PHOTOS = 20;
const MAX_EVIDENCE_BYTES = 30 * 1024 * 1024;
const eligibleRoles = ["OWNER", "ADMIN", "OPERATOR", "TECHNICIAN"];
const managerRoles = ["OWNER", "ADMIN"];
const id = z.string().uuid();
const date = z.string().date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const shortText = z.string().trim().min(1).max(250);
const longText = z.string().trim().min(1).max(6000);
const safeText = schema => schema.refine(value => !value.includes("\0"), "Invalid text");
const supportedDocumentTypes = ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
const supportedPhotoTypes = ["image/jpeg", "image/png", "image/webp"];
const evidenceTypes = z.enum(["PHOTO", "QR", "READING", "FILE", "COMMENT"]);
const captureTypes = z.enum(["PHOTO", "QR", "FILE"]);
const submittableStatuses = ["OPEN", "REWORK", "NONCOMPLIANT"];
const rejectedPhotoVerdicts = ["NONCOMPLIANT", "REWORK"];

function canOverridePhotoVerdict(check, submission) {
  if (!rejectedPhotoVerdicts.includes(check.status) || !submission || submission.reviewedAt
    || submission.reviewComment || submission.checkedOn < check.opensOn) return false;
  const provided = new Set(submission.evidence.map(item => item.type));
  const photos = submission.evidence.filter(item => item.type === "PHOTO");
  return check.requirement.evidenceTypes.every(type => provided.has(type))
    && photos.length >= (check.requirement.minPhotos ?? 1)
    && (submission.photoReview ? rejectedPhotoVerdicts.includes(submission.photoReview.verdict)
      : photos.some(item => rejectedPhotoVerdicts.includes(item.verdict)));
}

const fileInput = {
  filename: z.string().min(1).max(255).regex(/^[^\x00-\x1f\x7f/\\]+$/),
  mimeType: z.string().min(3).max(150).regex(/^[\w.+-]+\/[\w.+-]+$/),
  contentBase64: z.string().min(4).max(MAX_BASE64_CHARS),
};

const documentInput = z.object({ ...fileInput, mimeType: z.enum(supportedDocumentTypes) });
const requirementFields = {
  title: safeText(shortText),
  sourceReference: safeText(z.string().trim().max(250)).transform(value => value || null).nullable().optional(),
  instructions: safeText(longText),
  expectedResult: safeText(longText),
  evidenceTypes: z.array(evidenceTypes).min(1).max(5).transform(values => [...new Set(values)]).default(["COMMENT"]),
  scheduleKind: z.enum(["MONTHLY", "WEEKLY", "INTERVAL", "FIXED"]).default("MONTHLY"),
  weeklyDueDay: z.number().int().min(1).max(7).optional(),
  intervalMonths: z.number().int().min(1).max(120).nullable().optional(),
  fixedDate: date.nullable().optional(),
  fixedWindowStart: date.nullable().optional(),
  photoCriteria: z.array(safeText(shortText)).max(20).nullish().transform(value => value ?? []),
  minPhotos: z.number().int().min(1).max(MAX_PHOTOS).optional(),
};
const draftRequirement = z.object(requirementFields);
const requirementConfig = z.object({
  ...requirementFields,
  assigneeId: id.nullable().optional(),
  zoneId: id.nullable().optional(),
  escalationUserId: id.nullable().optional(),
  lastCheckedOn: date.nullable().optional(),
  baselineEvidence: safeText(longText).nullable().optional(),
  requiresReview: z.boolean().default(false),
  expectedQrCode: safeText(shortText).nullable().optional(),
  expectedAssetId: id.nullable().optional(),
  reminderTime: clock.default("09:00"),
  reminderOffsetsDays: z.array(z.number().int().min(1).max(90)).max(10).transform(values => [...new Set(values)]).default([7, 1]),
  repeatHours: z.number().int().min(1).max(168).default(6),
  escalateAfterDays: z.number().int().min(0).max(60).default(2),
  monthlyDueDay: z.number().int().min(1).max(31).default(31),
});
const requirementStatus = z.enum(["DRAFT", "ACTIVE", "RETIRED"]);
const createRequirementInput = requirementConfig.extend({
  locationId: id, versionId: id.nullable().optional(), status: requirementStatus.optional(),
});
const updateRequirementInput = requirementConfig.partial().extend({ status: requirementStatus.optional() });
const captureSelectionInput = z.object({ checkId: id.nullable() }).strict();
const captureRevision = z.number().int().nonnegative().safe();
const auditCaptureInput = captureSelectionInput.extend({ locationId: id, month });
const auditCaptureUpdate = captureSelectionInput.extend({ revision: captureRevision.positive().optional() });
const auditCaptureNext = captureSelectionInput.extend({ revision: captureRevision });
const captureUploadSelection = { checkId: id.optional(), revision: captureRevision.optional() };
const photoUpload = z.object({ type: z.literal("PHOTO"), uploadId: id.optional(), ...captureUploadSelection, ...fileInput }).strict();
const captureEvidenceInput = z.discriminatedUnion("type", [
  photoUpload,
  z.object({ type: z.literal("FILE"), ...captureUploadSelection, ...fileInput }).strict(),
  z.object({ type: z.literal("QR"), ...captureUploadSelection, value: safeText(longText) }).strict(),
]);
const capturePhotoRemoval = z.object({ ...captureUploadSelection, photoId: id }).strict();
const submissionInput = z.object({
  checkedOn: date,
  evidence: z.array(z.object({
    type: evidenceTypes,
    value: safeText(longText).optional(),
    filename: fileInput.filename.optional(),
    mimeType: fileInput.mimeType.optional(),
    contentBase64: fileInput.contentBase64.optional(),
    captureEvidenceId: id.optional(),
  }).refine(item => !item.captureEvidenceId || !(item.value || item.filename || item.mimeType || item.contentBase64),
    "A capture reference cannot be combined with inline evidence")).min(1).max(MAX_PHOTOS + 4),
});
const extractedRequirements = z.object({
  requirements: z.array(draftRequirement).max(300),
  unreadableSections: z.array(safeText(shortText)).max(300).default([]),
});
const photoVerdict = z.object({
  verdict: z.enum(["ACCEPTED", "REWORK", "NONCOMPLIANT"]),
  explanation: safeText(longText),
});

class AuditError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function decodeFile(value) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) throw new AuditError(400, "INVALID_FILE_CONTENT");
  const data = Buffer.from(value, "base64");
  if (!data.length || data.length > MAX_FILE_BYTES) throw new AuditError(400, "INVALID_FILE_SIZE");
  return data;
}

function validateFileSignature(mimeType, data) {
  const header = data.subarray(0, 12);
  const valid = {
    "application/pdf": () => header.subarray(0, 5).toString() === "%PDF-",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": () => header.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])),
    "image/png": () => header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": () => header.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    "image/webp": () => header.subarray(0, 4).toString() === "RIFF" && header.subarray(8, 12).toString() === "WEBP",
  }[mimeType];
  if (valid && !valid()) throw new AuditError(400, "INVALID_FILE_CONTENT");
}

function captureTokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

const asDate = value => value.toISOString().slice(0, 10);
const utc = value => new Date(`${value}T00:00:00Z`);

export function addAuditMonths(value, months, preferredDay = Number(value.slice(8, 10))) {
  const next = utc(value.slice(0, 8) + "01");
  next.setUTCMonth(next.getUTCMonth() + months);
  const monthEnd = new Date(next);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  next.setUTCDate(Math.min(preferredDay, monthEnd.getUTCDate()));
  return asDate(next);
}

function addDays(value, days) {
  const next = utc(value);
  next.setUTCDate(next.getUTCDate() + days);
  return asDate(next);
}

function laterDate(first, second) {
  return first > second ? first : second;
}

function monthlyPeriod(start, config) {
  return { auditMonth: start, opensOn: start, dueDate: addAuditMonths(start, 0, config.monthlyDueDay) };
}

function weeklyPeriod(week, config, activatedOn) {
  const dueDate = addDays(week, (config.weeklyDueDay ?? 5) - 1);
  const opens = laterDate(week, activatedOn);
  const opensOn = opens < dueDate ? opens : dueDate;
  const firstReminder = addDays(dueDate, -Math.max(0, ...config.reminderOffsetsDays));
  return { week, dueDate, opensOn, scheduleFrom: firstReminder < opensOn ? firstReminder : opensOn };
}

function getWeeklyDates(config, activatedOn, lastWeek) {
  const dueDay = (config.weeklyDueDay ?? 5) - 1;
  const activationDay = (utc(activatedOn).getUTCDay() + 6) % 7;
  const firstWeek = addDays(activatedOn, -activationDay + (dueDay < activationDay ? 7 : 0));
  const week = lastWeek ? laterDate(firstWeek, addDays(lastWeek, 7)) : firstWeek;
  return weeklyPeriod(week, config, activatedOn);
}

function getStandaloneDates({ configuration: config, last_fixed: latestFixedDate, activated_on: activatedOn, last_week: lastWeek }) {
  if (config.scheduleKind === "WEEKLY") return getWeeklyDates(config, activatedOn, lastWeek);
  const leadDays = Math.max(0, ...config.reminderOffsetsDays);
  if (config.scheduleKind === "INTERVAL" && config.lastCheckedOn && config.intervalMonths) {
    const dueDate = addAuditMonths(config.lastCheckedOn, config.intervalMonths);
    const opensOn = laterDate(addDays(dueDate, -leadDays), addDays(config.lastCheckedOn, 1));
    return { dueDate, opensOn, scheduleFrom: opensOn };
  }
  if (config.scheduleKind !== "FIXED" || !config.fixedDate) return null;
  if (latestFixedDate && !config.intervalMonths && config.fixedDate <= latestFixedDate) return null;
  let months = 0;
  if (latestFixedDate && config.intervalMonths) {
    const base = utc(config.fixedDate);
    const latest = utc(latestFixedDate);
    const elapsed = (latest.getUTCFullYear() - base.getUTCFullYear()) * 12 + latest.getUTCMonth() - base.getUTCMonth();
    if (config.fixedDate <= latestFixedDate) months = (Math.floor(elapsed / config.intervalMonths) + 1) * config.intervalMonths;
  }
  const dueDate = addAuditMonths(config.fixedDate, months);
  const opensOn = config.fixedWindowStart ? addAuditMonths(config.fixedWindowStart, months) : addDays(dueDate, -leadDays);
  const firstReminder = addDays(dueDate, -leadDays);
  return { dueDate, opensOn, scheduleFrom: opensOn < firstReminder ? opensOn : firstReminder };
}

function serializedRequirement(row) {
  return {
    id: row.id, locationId: row.location_id, versionId: row.version_id, status: row.status,
    ...row.configuration,
    zoneId: row.configuration.zoneId ?? null, zoneName: row.configuration.zoneName ?? null,
  };
}

function compareRequirements(before, after) {
  const available = new Set(before);
  const pairs = after.map(current => {
    const currentTitle = current.configuration.title.toLowerCase();
    const candidates = [...available].filter(row => row.configuration.title.toLowerCase() === currentTitle);
    const source = current.configuration.sourceReference;
    const exact = candidates.filter(row => row.configuration.sourceReference === source);
    const previous = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
    if (previous) available.delete(previous);
    return { previous, current };
  });
  return { pairs, removed: [...available] };
}

function samePolicy(before, after) {
  const properties = ["instructions", "expectedResult", "evidenceTypes", "scheduleKind", "weeklyDueDay", "intervalMonths", "fixedDate", "fixedWindowStart", "photoCriteria", "minPhotos"];
  return properties.every(property => {
    const value = config => Array.isArray(config[property]) ? [...config[property]].sort() : config[property] ?? null;
    return JSON.stringify(value(before)) === JSON.stringify(value(after));
  });
}

function configurationForWrite(input, status) {
  const config = requirementConfig.parse(input);
  if (!config.evidenceTypes.includes("PHOTO") || config.minPhotos === 1) delete config.minPhotos;
  if (config.scheduleKind === "WEEKLY") config.weeklyDueDay ??= 5;
  else delete config.weeklyDueDay;
  if (config.scheduleKind === "INTERVAL" && !config.intervalMonths && status === "ACTIVE") {
    throw new AuditError(400, "INTERVAL_MONTHS_REQUIRED");
  }
  if (config.scheduleKind === "FIXED") {
    if (!config.fixedDate && status === "ACTIVE") throw new AuditError(400, "FIXED_DATE_REQUIRED");
    if (config.fixedWindowStart && (!config.fixedDate || config.fixedWindowStart > config.fixedDate)) {
      throw new AuditError(400, "INVALID_CHECK_WINDOW");
    }
  }
  return config;
}

async function transaction(db, fn) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function localDate(db, locationId) {
  return (await db.query("SELECT to_char(now() AT TIME ZONE timezone,'YYYY-MM-DD') AS today FROM locations WHERE id=$1", [locationId])).rows[0]?.today;
}

async function confirmCheck(client, check, checkedOn) {
  await client.query(
    "UPDATE compliance_checks SET status='COMPLETED',checked_on=$2,completed_at=now() WHERE id=$1",
    [check.id, checkedOn],
  );
  await client.query(
    `UPDATE compliance_requirements SET configuration=jsonb_set(configuration,'{lastCheckedOn}',to_jsonb($2::text)),updated_at=now()
     WHERE id=$1 AND COALESCE(configuration->>'lastCheckedOn','')<$2`,
    [check.requirement_id, checkedOn],
  );
}

function requireManager(req) {
  if (!managerRoles.includes(req.user.role)) throw new AuditError(403, "COMPLIANCE_MANAGER_REQUIRED");
}

const checkActive = "(c.status NOT IN ('COMPLETED','SUPERSEDED'))";
const visibleAuditChecks = `c.location_id=$1 AND (NOT $4::boolean OR c.assignee_id=$5)
  AND (c.status<>'SUPERSEDED' OR NOT EXISTS(SELECT 1 FROM compliance_requirements r
    WHERE r.id=c.requirement_id AND r.removed_at IS NOT NULL))
  AND ((c.due_date >= $2 AND c.due_date < $3) OR ($6::boolean AND c.due_date<$2 AND ${checkActive}))`;
const auditCheckOrder = "c.due_date,c.snapshot->>'title',c.id";

function auditCheckScope(locationId, requestedMonth, today, user) {
  const monthStart = requestedMonth + "-01";
  return [locationId, monthStart, addAuditMonths(monthStart, 1),
    !managerRoles.includes(user.role), user.sub, requestedMonth === today.slice(0, 7)];
}

const standalonePointer = `
  to_char(COALESCE(r.activated_at,r.created_at) AT TIME ZONE l.timezone,'YYYY-MM-DD') AS activated_on,
  (SELECT max(c.due_date)::text FROM compliance_checks c JOIN compliance_requirements prior ON prior.id=c.requirement_id
    WHERE prior.series_id=r.series_id AND c.occurrence_key LIKE 'FIXED:%' AND c.status='COMPLETED') AS last_fixed,
  CASE WHEN r.configuration->>'scheduleKind'='WEEKLY' THEN
    (SELECT max(substr(c.occurrence_key,8)) FROM compliance_checks c JOIN compliance_requirements prior ON prior.id=c.requirement_id
      WHERE prior.series_id=r.series_id AND c.occurrence_key LIKE 'WEEKLY:%' AND (prior.id=r.id OR c.status<>'SUPERSEDED'))
  END AS last_week,
  EXISTS (SELECT 1 FROM compliance_checks c WHERE c.requirement_id=r.id AND c.audit_id IS NULL AND ${checkActive}) AS has_open,
  (SELECT max(a.month)::text FROM compliance_checks c JOIN compliance_monthly_audits a ON a.id=c.audit_id
    JOIN compliance_requirements prior ON prior.id=c.requirement_id
    WHERE prior.series_id=r.series_id AND c.status<>'SUPERSEDED') AS last_month`;

const lockScheduler = client => client.query("SELECT pg_advisory_xact_lock(hashtext('questcontrol-compliance-scheduler'))");

async function monthlyAuditId(client, locationId, monthStart) {
  return (await client.query(
    `INSERT INTO compliance_monthly_audits(location_id,month) VALUES($1,$2)
     ON CONFLICT(location_id,month) DO UPDATE SET month=excluded.month
     WHERE NOT EXISTS (SELECT 1 FROM compliance_audit_reports r WHERE r.audit_id=compliance_monthly_audits.id)
     RETURNING id`, [locationId, monthStart],
  )).rows[0]?.id ?? null;
}

function occurrenceKey(config, period) {
  return `${config.scheduleKind}:${period.auditMonth ?? period.week ?? period.dueDate}`;
}

function datePolicy(config) {
  switch (config.scheduleKind) {
    case "MONTHLY": return ["MONTHLY", config.monthlyDueDay];
    case "WEEKLY": return ["WEEKLY", config.weeklyDueDay ?? 5];
    case "INTERVAL":
      return ["INTERVAL", config.lastCheckedOn ?? null, config.intervalMonths, Math.max(0, ...(config.reminderOffsetsDays ?? []))];
    case "FIXED":
      return ["FIXED", config.fixedDate, config.fixedWindowStart ?? null, config.intervalMonths ?? null,
        Math.max(0, ...(config.reminderOffsetsDays ?? []))];
  }
}

async function writeCheckDates(client, check, period, auditId, key) {
  if (check.opens_on === period.opensOn && check.due_date === period.dueDate
    && check.audit_id === auditId && check.occurrence_key === key) return false;
  await client.query(
    "UPDATE compliance_checks SET opens_on=$2,due_date=$3,audit_id=$4,occurrence_key=$5 WHERE id=$1",
    [check.id, period.opensOn, period.dueDate, auditId, key],
  );
  return true;
}

export async function rescheduleOpenAuditChecks(client, requirement, previousConfig, today) {
  const config = requirement.configuration;
  const { rows: checks } = await client.query(
    `SELECT c.id,c.audit_id,c.occurrence_key,c.snapshot,c.opens_on::text,c.due_date::text,a.month::text AS audit_month
     FROM compliance_checks c LEFT JOIN compliance_monthly_audits a ON a.id=c.audit_id
     WHERE c.requirement_id=$1 AND ${checkActive}
     ORDER BY (c.opens_on<=$2::date) DESC,CASE WHEN c.opens_on<=$2::date THEN c.due_date END DESC,c.due_date,c.id
     FOR UPDATE OF c`, [requirement.id, today],
  );
  const policy = JSON.stringify(datePolicy(config));
  if (!checks.length || (policy === JSON.stringify(datePolicy(previousConfig))
    && checks.every(check => policy === JSON.stringify(datePolicy(check.snapshot))))) return [];

  const recurringCalendar = ["MONTHLY", "WEEKLY"].includes(config.scheduleKind);
  const sameCalendar = recurringCalendar && checks.every(check => check.occurrence_key.startsWith(`${config.scheduleKind}:`));
  if (sameCalendar) {
    const changed = [];
    for (const check of checks) {
      const period = config.scheduleKind === "MONTHLY" ? monthlyPeriod(check.audit_month ?? check.occurrence_key.slice(8), config)
        : weeklyPeriod(check.occurrence_key.slice(7), config, check.opens_on);
      if (await writeCheckDates(client, check, period, check.audit_id, check.occurrence_key)) changed.push(check.id);
    }
    return changed;
  }

  const { rows: [schedule] } = await client.query(
    `SELECT r.configuration, ${standalonePointer} FROM compliance_requirements r JOIN locations l ON l.id=r.location_id WHERE r.id=$1`,
    [requirement.id],
  );
  let auditId = null;
  let period;
  if (config.scheduleKind === "MONTHLY") {
    const thisMonth = today.slice(0, 7) + "-01";
    let start = schedule.last_month ? laterDate(thisMonth, addAuditMonths(schedule.last_month, 1)) : thisMonth;
    do {
      period = monthlyPeriod(start, config);
      auditId = await monthlyAuditId(client, requirement.location_id, start);
      if (!auditId) start = addAuditMonths(start, 1);
    } while (!auditId);
  } else {
    period = getStandaloneDates(schedule);
  }
  // An initial interval check can be set up manually to obtain the first baseline proof.
  if (!period && config.scheduleKind === "INTERVAL" && previousConfig.scheduleKind === "INTERVAL"
    && !previousConfig.lastCheckedOn && !config.lastCheckedOn) return [];

  const key = period && occurrenceKey(config, period);
  const existing = key && (await client.query(
    "SELECT id,status FROM compliance_checks WHERE requirement_id=$1 AND occurrence_key=$2",
    [requirement.id, key],
  )).rows[0];
  const current = period && existing?.status !== "COMPLETED"
    ? checks.find(check => check.occurrence_key === key) ?? checks[0] : null;
  const superseded = checks.filter(check => check.id !== current?.id).map(check => check.id);
  if (superseded.length) {
    await client.query("UPDATE compliance_checks SET status='SUPERSEDED' WHERE id=ANY($1::uuid[])", [superseded]);
  }
  if (!current) return superseded;
  if (existing?.status === "SUPERSEDED") {
    await client.query("UPDATE compliance_checks SET occurrence_key='SUPERSEDED:'||id::text WHERE id=$1", [existing.id]);
  }
  const changed = await writeCheckDates(client, current, period, auditId, key);
  return changed ? [...superseded, current.id] : superseded;
}

export async function scheduleComplianceChecks(db) {
  await transaction(db, async client => {
    await lockScheduler(client);
    const { rows } = await client.query(
      `SELECT r.*, to_char(now() AT TIME ZONE l.timezone,'YYYY-MM-DD') AS today, ${standalonePointer}
       FROM compliance_requirements r JOIN locations l ON l.id=r.location_id
       WHERE r.status='ACTIVE' ORDER BY r.id FOR UPDATE OF r`,
    );
    for (const requirement of rows) {
      const config = requirement.configuration;
      let periods = [];
      if (config.scheduleKind === "MONTHLY") {
        const current = requirement.today.slice(0, 7) + "-01";
        const activationMonth = requirement.activated_on.slice(0, 7) + "-01";
        const firstMonth = requirement.last_month ? laterDate(addAuditMonths(requirement.last_month, 1), activationMonth) : activationMonth;
        for (let start = firstMonth;
          start <= current; start = addAuditMonths(start, 1)) {
          periods.push(monthlyPeriod(start, config));
        }
      } else if (config.scheduleKind === "WEEKLY") {
        let period = getStandaloneDates(requirement);
        while (period.scheduleFrom <= requirement.today) {
          periods.push(period);
          period = getWeeklyDates(config, requirement.activated_on, period.week);
        }
      } else if (!requirement.has_open) {
        const dates = getStandaloneDates(requirement);
        if (dates && dates.scheduleFrom <= requirement.today) periods = [dates];
      }

      for (const period of periods) {
        const auditId = period.auditMonth ? await monthlyAuditId(client, requirement.location_id, period.auditMonth) : null;
        if (period.auditMonth && !auditId) continue;
        await client.query(
          `INSERT INTO compliance_checks(requirement_id,location_id,audit_id,occurrence_key,snapshot,assignee_id,opens_on,due_date)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(requirement_id,occurrence_key) DO NOTHING`,
          [requirement.id, requirement.location_id, auditId, occurrenceKey(config, period), serializedRequirement(requirement),
            config.assigneeId ?? requirement.created_by, period.opensOn, period.dueDate],
        );
      }
    }
    await client.query(
      `INSERT INTO compliance_monthly_audits(location_id,month)
       SELECT DISTINCT r.location_id, date_trunc('month',now() AT TIME ZONE l.timezone)::date
       FROM compliance_requirements r JOIN locations l ON l.id=r.location_id WHERE r.status='ACTIVE'
       ON CONFLICT(location_id,month) DO NOTHING`,
    );
  });
}

async function queueNotifications(db) {
  await db.query(
    `INSERT INTO compliance_notifications(audit_id,recipient_id,event_key,message)
     SELECT DISTINCT a.id,COALESCE((r.configuration->>'assigneeId')::uuid,r.created_by),a.id||':monthly',
       'Начался ежемесячный аудит QuestControl · '||l.name||' · '||to_char(a.month,'YYYY-MM')
     FROM compliance_monthly_audits a JOIN compliance_requirements r ON r.location_id=a.location_id AND r.status='ACTIVE'
     JOIN locations l ON l.id=a.location_id
     WHERE a.month=date_trunc('month',now() AT TIME ZONE l.timezone)::date
       AND (now() AT TIME ZONE l.timezone)::time >= '09:00'::time
       AND COALESCE((r.configuration->>'assigneeId')::uuid,r.created_by) IS NOT NULL
     ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  );
  await db.query(
    `WITH reminders AS (
       SELECT c.id,l.name,c.due_date,c.status,c.assignee_id,c.snapshot,
         now() AT TIME ZONE l.timezone AS local_now,
         c.due_date+(c.snapshot->>'reminderTime')::time AS local_due
       FROM compliance_checks c JOIN locations l ON l.id=c.location_id
       WHERE ${checkActive} AND (c.assignee_id IS NOT NULL OR c.snapshot->>'escalationUserId' IS NOT NULL)
     ), due_events AS (
       SELECT r.*, choice.recipient_id, choice.event, choice.message_type
       FROM reminders r
       CROSS JOIN LATERAL (
         SELECT r.assignee_id AS recipient_id, 'repeat:'||
           floor(extract(epoch FROM r.local_now-r.local_due)/((r.snapshot->>'repeatHours')::integer*3600)) AS event,
           CASE WHEN r.local_now::date>r.due_date THEN 'Проверка просрочена'
           ELSE 'Срок проверки наступил' END AS message_type
         WHERE r.local_now>=r.local_due AND r.assignee_id IS NOT NULL
         UNION ALL
         SELECT r.assignee_id, 'lead:'||offset_day, 'Скоро срок проверки'
         FROM jsonb_array_elements_text(r.snapshot->'reminderOffsetsDays') AS offsets(offset_day)
         WHERE r.due_date-offset_day::integer=r.local_now::date
           AND r.local_now::time >= r.local_due::time AND r.assignee_id IS NOT NULL
         UNION ALL
         SELECT (r.snapshot->>'escalationUserId')::uuid, 'escalated', 'Проверка просрочена'
         WHERE r.snapshot->>'escalationUserId' IS NOT NULL AND r.local_now>=
           r.local_due+make_interval(days => (r.snapshot->>'escalateAfterDays')::integer)
       ) AS choice
     )
     INSERT INTO compliance_notifications(check_id,recipient_id,event_key,message)
     SELECT id,recipient_id,id||':'||event||COALESCE(':'||(snapshot->>'reminderRevision'),''),
       message_type||' · '||name||' · '||(snapshot->>'title')||' · '||to_char(local_due,'DD.MM.YYYY HH24:MI')
     FROM due_events ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  );
}

const retryDelayMinutes = attempts => Math.min(60, 2 ** Math.min(attempts, 6));

async function claimVersion(db) {
  const claim = randomUUID();
  return (await db.query(
    `UPDATE compliance_document_versions v
     SET extraction_status='PROCESSING',extraction_error=NULL,claim_token=$1,next_attempt_at=now()+interval '20 minutes',attempts=attempts+1
     WHERE v.id=(SELECT id FROM compliance_document_versions
       WHERE extraction_status IN ('QUEUED','PROCESSING') AND next_attempt_at<=now()
       ORDER BY next_attempt_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING v.*, (SELECT location_id FROM compliance_documents WHERE id=v.document_id) AS location_id`,
    [claim],
  )).rows[0];
}

async function extractDocument(db, runAi) {
  const job = await claimVersion(db);
  if (!job) return;
  const extendLease = setInterval(() => {
    void db.query(
      "UPDATE compliance_document_versions SET next_attempt_at=now()+interval '20 minutes' WHERE id=$1 AND claim_token=$2",
      [job.id, job.claim_token],
    ).catch(() => {});
  }, 60_000).unref();
  try {
    const result = extractedRequirements.parse(await runAi("extractRequirements", {
      filename: job.filename, mimeType: job.mime_type, base64: job.content.toString("base64"),
    }));
    await transaction(db, async client => {
      const version = (await client.query(
        "SELECT id FROM compliance_document_versions WHERE id=$1 AND claim_token=$2 FOR UPDATE",
        [job.id, job.claim_token],
      )).rows[0];
      if (!version) return;
      for (const item of result.requirements) {
        const config = configurationForWrite(item, "DRAFT");
        await client.query(
          `INSERT INTO compliance_requirements(location_id,version_id,status,configuration,created_by)
           VALUES($1,$2,'DRAFT',$3,$4)`,
          [job.location_id, job.id, config, job.created_by],
        );
      }
      await client.query(
        `UPDATE compliance_document_versions SET extraction_status='READY',extraction_error=NULL,
         unreadable_sections=$2,claim_token=NULL WHERE id=$1`,
        [job.id, JSON.stringify(result.unreadableSections)],
      );
    });
  } catch (error) {
    let reason = "AGENT_UNAVAILABLE";
    if (error instanceof z.ZodError || error instanceof AuditError || error?.code === "AI_ROUTER_INVALID_RESULT") {
      reason = "INVALID_AGENT_RESULT";
    } else if (["AI_ROUTER_TIMEOUT", "DOCUMENT_EXTRACTION_FAILED"].includes(error?.code)) {
      reason = error.code;
    }
    await db.query(
      `UPDATE compliance_document_versions SET extraction_status=$3,extraction_error=$4,claim_token=NULL,
       next_attempt_at=now()+make_interval(mins => $5) WHERE id=$1 AND claim_token=$2`,
      [job.id, job.claim_token, job.attempts < 6 ? "QUEUED" : "FAILED", reason, retryDelayMinutes(job.attempts)],
    );
  } finally {
    clearInterval(extendLease);
  }
}

async function claimPhoto(db) {
  const claim = randomUUID();
  return (await db.query(
    `UPDATE compliance_evidence e
     SET claim_token=$1,next_attempt_at=now()+interval '20 minutes',attempts=attempts+1
     WHERE e.id=(SELECT photo.id FROM compliance_evidence photo
       JOIN compliance_submissions s ON s.id=photo.submission_id JOIN compliance_checks c ON c.id=s.check_id
       WHERE photo.type='PHOTO' AND photo.next_attempt_at<=now() AND c.status='PENDING_AI'
        AND s.photo_review->>'verdict' IS NULL
        AND photo.id=(SELECT first.id FROM compliance_evidence first WHERE first.submission_id=s.id AND first.type='PHOTO' ORDER BY first.id LIMIT 1)
        AND (photo.verdict IS NULL OR EXISTS(SELECT 1 FROM compliance_evidence other
          WHERE other.submission_id=s.id AND other.type='PHOTO' AND other.id<>photo.id))
        AND s.id=(SELECT latest.id FROM compliance_submissions latest WHERE latest.check_id=c.id
          ORDER BY latest.submitted_at DESC,latest.id DESC LIMIT 1)
       ORDER BY photo.next_attempt_at FOR UPDATE OF photo SKIP LOCKED LIMIT 1)
     RETURNING e.*`,
    [claim],
  )).rows[0];
}

async function evaluateEvidence(db, runAi) {
  const job = await claimPhoto(db);
  if (!job) return false;
  let group = false;
  try {
    const check = (await db.query(
      `SELECT c.*,s.checked_on::text AS submitted_check_date FROM compliance_submissions s
       JOIN compliance_checks c ON c.id=s.check_id WHERE s.id=$1`,
      [job.submission_id],
    )).rows[0];
    if (!check) return true;
    const { rows: proof } = await db.query(
      "SELECT type,value,mime_type,content FROM compliance_evidence WHERE submission_id=$1 AND type IN ('PHOTO','COMMENT') ORDER BY id",
      [job.submission_id],
    );
    const photos = proof.filter(item => item.type === "PHOTO").map(item => ({
      mimeType: item.mime_type, base64: item.content.toString("base64"),
    }));
    group = photos.length > 1;
    const criteria = check.snapshot.photoCriteria.length ? check.snapshot.photoCriteria : [check.snapshot.expectedResult];
    const result = photoVerdict.parse(group ? await runAi("evaluatePhotoSet", {
      images: photos, criteria, title: check.snapshot.title, instructions: check.snapshot.instructions,
      expectedResult: check.snapshot.expectedResult,
      comments: proof.filter(item => item.type === "COMMENT").map(item => item.value).join("\n").slice(0, 6000),
    }) : await runAi("evaluatePhoto", { ...photos[0], title: check.snapshot.title, criteria }));
    await transaction(db, async client => {
      await client.query("SELECT id FROM compliance_requirements WHERE id=$1 FOR UPDATE", [check.requirement_id]);
      const pendingCheck = (await client.query(
        `SELECT c.id FROM compliance_checks c WHERE c.id=$1 AND c.status='PENDING_AI' AND $2=(
           SELECT s.id FROM compliance_submissions s WHERE s.check_id=c.id ORDER BY s.submitted_at DESC,s.id DESC LIMIT 1
         ) FOR UPDATE`,
        [check.id, job.submission_id],
      )).rows[0];
      if (!pendingCheck) return;
      const updated = group ? await client.query(
        "UPDATE compliance_evidence SET claim_token=NULL WHERE id=$1 AND claim_token=$2", [job.id, job.claim_token],
      ) : await client.query(
        "UPDATE compliance_evidence SET verdict=$3,explanation=$4,claim_token=NULL WHERE id=$1 AND claim_token=$2",
        [job.id, job.claim_token, result.verdict, result.explanation],
      );
      if (!updated.rowCount) return;
      if (group) await client.query("UPDATE compliance_submissions SET photo_review=$2 WHERE id=$1", [job.submission_id, result]);
      const status = result.verdict === "ACCEPTED" ? (check.snapshot.requiresReview ? "UNDER_REVIEW" : "COMPLETED") : result.verdict;
      if (status === "COMPLETED") {
        await confirmCheck(client, check, check.submitted_check_date);
      } else {
        await client.query("UPDATE compliance_checks SET status=$2 WHERE id=$1", [check.id, status]);
      }
    });
  } catch {
    await db.query(
      `WITH released AS (
         UPDATE compliance_evidence SET claim_token=NULL,explanation=CASE WHEN $4::boolean THEN explanation ELSE $5 END,
         next_attempt_at=now()+make_interval(mins => $3) WHERE id=$1 AND claim_token=$2 RETURNING submission_id
       ) UPDATE compliance_submissions s SET photo_review=jsonb_build_object('verdict',NULL,'explanation',$5::text)
       FROM released r, compliance_checks c WHERE $4::boolean AND s.id=r.submission_id AND c.id=s.check_id AND c.status='PENDING_AI'
         AND s.photo_review->>'verdict' IS NULL`,
      [job.id, job.claim_token, retryDelayMinutes(job.attempts), group, "Ожидает повторной проверки агентом."],
    );
  }
  return true;
}

async function deliverNotifications(db, sendNotification) {
  if (!sendNotification) return;
  const claim = randomUUID();
  const { rows } = await db.query(
    `UPDATE compliance_notifications n
     SET claim_token=$1,next_attempt_at=now()+interval '5 minutes',attempts=attempts+1
     WHERE n.id IN (SELECT pending.id FROM compliance_notifications pending
       JOIN telegram_connections t ON t.user_id=pending.recipient_id
       LEFT JOIN compliance_checks c ON c.id=pending.check_id
       WHERE pending.sent_at IS NULL AND pending.next_attempt_at<=now()
         AND (c.id IS NULL OR ${checkActive})
       ORDER BY pending.created_at FOR UPDATE OF pending SKIP LOCKED LIMIT 10)
     RETURNING n.*,(SELECT chat_id FROM telegram_connections WHERE user_id=n.recipient_id) AS chat_id`,
    [claim],
  );
  await Promise.all(rows.map(async entry => {
    try {
      const pending = await db.query(
        `SELECT 1 FROM compliance_notifications n LEFT JOIN compliance_checks c ON c.id=n.check_id
         WHERE n.id=$1 AND n.claim_token=$2 AND (c.id IS NULL OR ${checkActive})`, [entry.id, claim],
      );
      if (!pending.rowCount) return;
      const sent = await sendNotification(entry.chat_id, entry.message);
      if (sent === false) throw new Error("Telegram unavailable");
      await db.query("UPDATE compliance_notifications SET sent_at=now(),claim_token=NULL WHERE id=$1 AND claim_token=$2", [entry.id, claim]);
    } catch {
      await db.query(
        `UPDATE compliance_notifications SET claim_token=NULL,next_attempt_at=now()+make_interval(mins => $3)
         WHERE id=$1 AND claim_token=$2`,
        [entry.id, claim, retryDelayMinutes(entry.attempts)],
      );
    }
  }));
}

export function registerComplianceAudits(app, { db, auth, locationAllowed, audit, runAi, sendNotification, renderReport, sendReport }) {
  const runReports = createComplianceReportWorker({ db, renderReport, sendReport });
  const handle = handler => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof AuditError || error instanceof ComplianceReportError) return res.status(error.status).json({ error: error.code });
      return next(error);
    }
  };
  const route = handler => [auth, handle(async (req, res) => {
    if (!eligibleRoles.includes(req.user.role)) throw new AuditError(403, "COMPLIANCE_ACCESS_DENIED");
    await handler(req, res);
  })];

  async function requireLocation(req, locationId, client = db) {
    if (!await locationAllowed(req, locationId, client)) throw new AuditError(403, "LOCATION_FORBIDDEN");
    const today = await localDate(client, locationId);
    if (!today) throw new AuditError(404, "LOCATION_NOT_FOUND");
    return today;
  }

  async function verifyAssignee(client, userId, locationId) {
    if (!userId) return;
    const { rows } = await client.query(
      `SELECT 1 FROM users u JOIN roles r ON r.id=u.role_id
       WHERE u.id=$1 AND u.is_active AND u.deleted_at IS NULL AND r.name=ANY($3::text[])
       AND (r.name='OWNER' OR EXISTS (SELECT 1 FROM user_locations WHERE user_id=u.id AND location_id=$2))`,
      [userId, locationId, eligibleRoles],
    );
    if (!rows.length) throw new AuditError(400, "INVALID_COMPLIANCE_ASSIGNEE");
  }

  async function findVersion(versionId, client = db, includeFile = false) {
    const row = (await client.query(
      `SELECT v.id,v.document_id,v.version_number,v.filename,d.location_id,d.active_version_id
       ${includeFile ? ",v.content" : ""} FROM compliance_document_versions v
       JOIN compliance_documents d ON d.id=v.document_id WHERE v.id=$1`,
      [versionId],
    )).rows[0];
    if (!row) throw new AuditError(404, "DOCUMENT_VERSION_NOT_FOUND");
    return row;
  }

  async function locateQr(client, value, locationId) {
    const qrToken = parseInventoryQr(value);
    if (!qrToken) throw new AuditError(400, "INVALID_INVENTORY_QR");
    const asset = (await client.query(
      "SELECT id FROM inventory_assets WHERE qr_token=$1 AND location_id=$2 AND retired_at IS NULL",
      [qrToken, locationId],
    )).rows[0];
    if (!asset) throw new AuditError(400, "QR_ASSET_NOT_FOUND_IN_LOCATION");
    return asset.id;
  }

  async function configForRequest(client, input, status, locationId, today, prior) {
    const config = configurationForWrite(input, status);
    if (config.lastCheckedOn && config.lastCheckedOn > today) throw new AuditError(400, "CHECK_DATE_IN_FUTURE");
    if (config.lastCheckedOn && config.lastCheckedOn !== prior?.lastCheckedOn && !config.baselineEvidence) {
      throw new AuditError(400, "BASELINE_EVIDENCE_REQUIRED");
    }
    await verifyAssignee(client, config.assigneeId, locationId);
    await verifyAssignee(client, config.escalationUserId, locationId);
    if (config.zoneId) {
      const zone = (await client.query("SELECT name FROM rooms WHERE id=$1 AND location_id=$2 FOR SHARE", [config.zoneId, locationId])).rows[0];
      if (!zone) throw new AuditError(400, "INVALID_COMPLIANCE_ZONE");
      config.zoneName = zone.name;
    } else {
      config.zoneId = null;
      config.zoneName = null;
    }

    delete config.expectedQrCode;
    delete config.expectedAssetId;
    if (input.expectedQrCode) {
      config.expectedAssetId = prior?.expectedQrCode === input.expectedQrCode && prior.expectedAssetId
        ? prior.expectedAssetId : await locateQr(client, input.expectedQrCode, locationId);
      config.expectedQrCode = input.expectedQrCode;
    }
    return config;
  }

  async function storeVersion(client, documentId, versionNumber, input, actorId) {
    const content = decodeFile(input.contentBase64);
    validateFileSignature(input.mimeType, content);
    return (await client.query(
      `INSERT INTO compliance_document_versions(document_id,version_number,filename,mime_type,content,created_by)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [documentId, versionNumber, input.filename, input.mimeType, content, actorId],
    )).rows[0].id;
  }

  function sendFile(res, file) {
    res.set("Cache-Control", "private, no-store");
    res.attachment(file.filename);
    res.set("Content-Type", "application/octet-stream");
    res.send(file.content);
  }

  app.get("/compliance/documents", ...route(async (req, res) => {
    requireManager(req);
    const locationId = id.parse(req.query.locationId);
    await requireLocation(req, locationId);
    const { rows } = await db.query(
      `SELECT d.id,d.title,d.kind,d.active_version_id AS "activeVersionId",
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'versionNumber',v.version_number,'filename',v.filename,
         'mimeType',v.mime_type,'extractionStatus',v.extraction_status,'extractionError',v.extraction_error,
         'unreadableSections',v.unreadable_sections,'createdAt',v.created_at) ORDER BY v.version_number DESC)
        FROM compliance_document_versions v WHERE v.document_id=d.id),'[]') AS versions
       FROM compliance_documents d WHERE d.location_id=$1 ORDER BY d.created_at DESC`,
      [locationId],
    );
    res.json({ documents: rows });
  }));

  app.post("/compliance/documents", ...route(async (req, res) => {
    requireManager(req);
    const input = documentInput.extend({
      locationId: id, title: safeText(shortText), kind: z.enum(["LICENSE", "INTERNAL"]),
    }).parse(req.body);
    await requireLocation(req, input.locationId);
    const result = await transaction(db, async client => {
      const documentId = (await client.query(
        "INSERT INTO compliance_documents(location_id,title,kind,created_by) VALUES($1,$2,$3,$4) RETURNING id",
        [input.locationId, input.title, input.kind, req.user.sub],
      )).rows[0].id;
      const versionId = await storeVersion(client, documentId, 1, input, req.user.sub);
      return { documentId, versionId, extractionStatus: "QUEUED" };
    });
    await audit(req, "compliance.document.create", "compliance_document", result.documentId, null, result);
    res.status(201).json(result);
  }));

  app.post("/compliance/documents/:id/versions", ...route(async (req, res) => {
    requireManager(req);
    const documentId = id.parse(req.params.id);
    const input = documentInput.parse(req.body);
    const target = (await db.query("SELECT location_id FROM compliance_documents WHERE id=$1", [documentId])).rows[0];
    if (!target) throw new AuditError(404, "DOCUMENT_NOT_FOUND");
    await requireLocation(req, target.location_id);
    const result = await transaction(db, async client => {
      const document = (await client.query("SELECT * FROM compliance_documents WHERE id=$1 FOR UPDATE", [documentId])).rows[0];
      if (!document) throw new AuditError(404, "DOCUMENT_NOT_FOUND");
      const versionNumber = (await client.query(
        "SELECT COALESCE(max(version_number),0)+1 AS next FROM compliance_document_versions WHERE document_id=$1",
        [documentId],
      )).rows[0].next;
      const versionId = await storeVersion(client, documentId, versionNumber, input, req.user.sub);
      return { documentId, versionId, extractionStatus: "QUEUED" };
    });
    await audit(req, "compliance.document.version", "compliance_document", documentId, null, result);
    res.status(201).json(result);
  }));

  app.get("/compliance/versions/:id/file", ...route(async (req, res) => {
    const version = await findVersion(id.parse(req.params.id), db, true);
    await requireLocation(req, version.location_id);
    if (!managerRoles.includes(req.user.role)) {
      const visible = (await db.query(
        `SELECT 1 FROM compliance_checks c JOIN compliance_requirements r ON r.id=c.requirement_id
         WHERE r.version_id=$1 AND c.assignee_id=$2 LIMIT 1`,
        [version.id, req.user.sub],
      )).rowCount;
      if (!visible) throw new AuditError(403, "DOCUMENT_ACCESS_FORBIDDEN");
    }
    sendFile(res, version);
  }));

  app.post("/compliance/versions/:id/extract", ...route(async (req, res) => {
    requireManager(req);
    const version = await findVersion(id.parse(req.params.id));
    await requireLocation(req, version.location_id);
    const updated = await db.query(
      `UPDATE compliance_document_versions SET extraction_status='QUEUED',extraction_error=NULL,attempts=0,next_attempt_at=now()
       WHERE id=$1 AND extraction_status IN ('FAILED','QUEUED')`, [version.id],
    );
    if (!updated.rowCount) throw new AuditError(409, "EXTRACTION_ALREADY_RUNNING_OR_COMPLETE");
    res.json({ versionId: version.id, extractionStatus: "QUEUED" });
  }));

  app.get("/compliance/versions/:id/changes", ...route(async (req, res) => {
    requireManager(req);
    const version = await findVersion(id.parse(req.params.id));
    await requireLocation(req, version.location_id);
    const baselineVersionId = (await db.query(
      `SELECT id FROM compliance_document_versions WHERE document_id=$1 AND version_number<$2
       ORDER BY (id=$3) DESC NULLS LAST,version_number DESC LIMIT 1`,
      [version.document_id, version.version_number, version.active_version_id],
    )).rows[0]?.id ?? null;
    const { rows } = await db.query(
      "SELECT * FROM compliance_requirements WHERE version_id IN ($1,$2) AND removed_at IS NULL ORDER BY id",
      [version.id, baselineVersionId],
    );
    const { pairs, removed } = compareRequirements(
      rows.filter(row => row.version_id === baselineVersionId && row.status !== "DRAFT"),
      rows.filter(row => row.version_id === version.id && row.status !== "RETIRED"),
    );
    const added = pairs.filter(({ previous }) => !previous).map(({ current }) => serializedRequirement(current));
    const modified = pairs.filter(({ previous, current }) => previous && (
      !samePolicy(previous.configuration, current.configuration) ||
      previous.configuration.sourceReference !== current.configuration.sourceReference
    )).map(({ previous, current }) => ({ before: serializedRequirement(previous), after: serializedRequirement(current) }));
    res.json({ baselineVersionId, added, modified, removed: removed.map(serializedRequirement) });
  }));

  app.post("/compliance/versions/:id/activate", ...route(async (req, res) => {
    requireManager(req);
    const version = await findVersion(id.parse(req.params.id));
    const { requirementIds } = z.object({ requirementIds: z.array(id).max(300).transform(values => [...new Set(values)]) }).parse(req.body);
    const today = await requireLocation(req, version.location_id);
    await transaction(db, async client => {
      await lockScheduler(client);
      const document = (await client.query("SELECT * FROM compliance_documents WHERE id=$1 FOR UPDATE", [version.document_id])).rows[0];
      const requirements = (await client.query(
        "SELECT * FROM compliance_requirements WHERE version_id=$1 AND id=ANY($2::uuid[]) AND removed_at IS NULL ORDER BY id FOR UPDATE",
        [version.id, requirementIds],
      )).rows;
      if (requirements.length !== requirementIds.length) throw new AuditError(400, "REQUIREMENT_VERSION_MISMATCH");
      const priorRequirements = document.active_version_id === version.id ? [] : (await client.query(
        "SELECT * FROM compliance_requirements WHERE version_id=$1 AND status='ACTIVE' ORDER BY id FOR UPDATE",
        [document.active_version_id],
      )).rows;
      for (const { previous, current } of compareRequirements(priorRequirements, requirements).pairs) {
        const config = { ...current.configuration };
        if (previous && samePolicy(previous.configuration, config)) {
          const priorConfig = previous.configuration;
          config.lastCheckedOn ??= priorConfig.lastCheckedOn;
          config.baselineEvidence ??= priorConfig.baselineEvidence;
          config.assigneeId ??= priorConfig.assigneeId;
          await client.query("UPDATE compliance_requirements SET series_id=$2 WHERE id=$1", [current.id, previous.series_id]);
        }
        const validated = await configForRequest(client, config, "ACTIVE", version.location_id, today, config);
        await client.query("UPDATE compliance_requirements SET configuration=$2 WHERE id=$1", [current.id, validated]);
      }
      const previous = (await client.query(
        `UPDATE compliance_requirements SET status='RETIRED',updated_at=now()
         WHERE status='ACTIVE' AND (version_id=$1 OR version_id=$2) AND NOT (id=ANY($3::uuid[])) RETURNING id`,
        [document.active_version_id, version.id, requirementIds],
      )).rows.map(row => row.id);
      await client.query(
        "UPDATE compliance_checks SET status='SUPERSEDED' WHERE requirement_id=ANY($1::uuid[]) AND status<>'COMPLETED'",
        [previous],
      );
      await client.query(
        `UPDATE compliance_requirements SET status='ACTIVE',updated_at=now(),
         activated_at=CASE WHEN status='ACTIVE' THEN activated_at ELSE now() END WHERE id=ANY($1::uuid[])`,
        [requirementIds],
      );
      await client.query("UPDATE compliance_documents SET active_version_id=$2 WHERE id=$1", [version.document_id, version.id]);
    });
    await audit(req, "compliance.document.activate", "compliance_document", version.document_id, null, { versionId: version.id, requirementIds });
    res.json({ versionId: version.id });
  }));

  app.get("/compliance/requirements", ...route(async (req, res) => {
    requireManager(req);
    const locationId = id.parse(req.query.locationId);
    await requireLocation(req, locationId);
    const { rows } = await db.query(
      `SELECT * FROM compliance_requirements WHERE location_id=$1 AND removed_at IS NULL
       ORDER BY CASE status WHEN 'ACTIVE' THEN 0 WHEN 'DRAFT' THEN 1 ELSE 2 END,created_at DESC`,
      [locationId],
    );
    res.json({ requirements: rows.map(serializedRequirement) });
  }));

  app.get("/compliance/assignees", ...route(async (req, res) => {
    requireManager(req);
    const locationId = id.parse(req.query.locationId);
    await requireLocation(req, locationId);
    const { rows } = await db.query(
      `SELECT u.id,u.display_name AS "displayName",r.name AS role,(t.user_id IS NOT NULL) AS "telegramLinked"
       FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN telegram_connections t ON t.user_id=u.id
       WHERE u.is_active AND u.deleted_at IS NULL AND r.name=ANY($2::text[])
        AND (r.name='OWNER' OR EXISTS (SELECT 1 FROM user_locations ul WHERE ul.user_id=u.id AND ul.location_id=$1))
       ORDER BY lower(u.display_name),u.id`,
      [locationId, eligibleRoles],
    );
    res.json({ assignees: rows });
  }));

  app.post("/compliance/requirements/draft", ...route(async (req, res) => {
    requireManager(req);
    const input = z.object({ locationId: id, description: safeText(longText) }).parse(req.body);
    await requireLocation(req, input.locationId);
    let result;
    try {
      result = z.object({ requirement: draftRequirement }).parse(await runAi("draftRequirement", { description: input.description }));
    } catch {
      throw new AuditError(503, "COMPLIANCE_DRAFT_AGENT_UNAVAILABLE");
    }
    res.json(result);
  }));

  app.post("/compliance/requirements", ...route(async (req, res) => {
    requireManager(req);
    const input = createRequirementInput.parse(req.body);
    const today = await requireLocation(req, input.locationId);
    const status = input.status ?? (input.versionId ? "DRAFT" : "ACTIVE");
    const row = await transaction(db, async client => {
      if (input.versionId) {
        const version = await findVersion(input.versionId, client);
        if (version.location_id !== input.locationId) throw new AuditError(400, "REQUIREMENT_VERSION_MISMATCH");
        if (status === "ACTIVE" && version.active_version_id !== version.id) {
          throw new AuditError(409, "DOCUMENT_VERSION_NOT_ACTIVE");
        }
      }
      const config = await configForRequest(client, input, status, input.locationId, today);
      return (await client.query(
        `INSERT INTO compliance_requirements(location_id,version_id,status,configuration,created_by,activated_at)
         VALUES($1,$2,$3,$4,$5,CASE WHEN $3='ACTIVE' THEN now() END) RETURNING *`,
        [input.locationId, input.versionId ?? null, status, config, req.user.sub],
      )).rows[0];
    });
    await audit(req, "compliance.requirement.create", "compliance_requirement", row.id, null, { locationId: row.location_id, status });
    res.status(201).json(serializedRequirement(row));
  }));

  app.patch("/compliance/requirements/:id", ...route(async (req, res) => {
    requireManager(req);
    const requirementId = id.parse(req.params.id);
    const input = updateRequirementInput.parse(req.body);
    const target = (await db.query("SELECT location_id FROM compliance_requirements WHERE id=$1 AND removed_at IS NULL", [requirementId])).rows[0];
    if (!target) throw new AuditError(404, "REQUIREMENT_NOT_FOUND");
    const today = await requireLocation(req, target.location_id);
    const row = await transaction(db, async client => {
      await lockScheduler(client);
      const before = (await client.query("SELECT * FROM compliance_requirements WHERE id=$1 AND removed_at IS NULL FOR UPDATE", [requirementId])).rows[0];
      if (!before) throw new AuditError(404, "REQUIREMENT_NOT_FOUND");
      const status = input.status ?? before.status;
      if (status === "ACTIVE" && before.version_id) {
        const version = await findVersion(before.version_id, client);
        if (version.active_version_id !== version.id) throw new AuditError(409, "DOCUMENT_VERSION_NOT_ACTIVE");
      }
      const config = await configForRequest(client, { ...before.configuration, ...input }, status, before.location_id, today, before.configuration);
      const { rows: [updated] } = await client.query(
        `UPDATE compliance_requirements SET configuration=$2,status=$3,updated_at=now(),
         activated_at=CASE WHEN $3='ACTIVE' AND (status<>'ACTIVE' OR
           (configuration->>'scheduleKind') IS DISTINCT FROM ($2::jsonb->>'scheduleKind'))
           THEN now() ELSE activated_at END WHERE id=$1 RETURNING *`,
        [requirementId, config, status],
      );
      if (status !== "ACTIVE") {
        await client.query(
          "UPDATE compliance_checks SET status='SUPERSEDED' WHERE requirement_id=$1 AND status<>'COMPLETED'", [requirementId],
        );
        return updated;
      }

      const changed = key => JSON.stringify(config[key] ?? null) !== JSON.stringify(before.configuration[key] ?? null);
      const proofKeys = ["instructions", "expectedResult", "photoCriteria", "minPhotos", "requiresReview", "evidenceTypes", "expectedQrCode", "expectedAssetId"];
      const remindersChanged = ["reminderTime", "reminderOffsetsDays", "repeatHours", "escalateAfterDays"].some(changed);
      const rescheduled = await rescheduleOpenAuditChecks(client, updated, before.configuration, today);
      const { rows: reopened } = await client.query(
        `UPDATE compliance_checks c SET status='REWORK' WHERE c.requirement_id=$1
         AND (c.status IN ('PENDING_AI','UNDER_REVIEW') OR (c.status IN ('REWORK','NONCOMPLIANT') AND EXISTS (
           SELECT 1 FROM (
             SELECT id,reviewed_at,review_comment,photo_review FROM compliance_submissions WHERE check_id=c.id
             ORDER BY submitted_at DESC,id DESC LIMIT 1
           ) latest
           WHERE latest.reviewed_at IS NULL AND latest.review_comment IS NULL
             AND (latest.photo_review->>'verdict' IN ('REWORK','NONCOMPLIANT') OR EXISTS (
               SELECT 1 FROM compliance_evidence e WHERE e.submission_id=latest.id AND e.type='PHOTO' AND e.verdict IN ('REWORK','NONCOMPLIANT')))
         ))) AND (
           EXISTS(SELECT 1 FROM unnest($2::text[]) AS fields(key)
             WHERE NULLIF(c.snapshot->fields.key,'null') IS DISTINCT FROM NULLIF($3::jsonb->fields.key,'null'))
           OR (c.id=ANY($4::uuid[]) AND c.opens_on>
             (SELECT s.checked_on FROM compliance_submissions s WHERE s.check_id=c.id ORDER BY s.submitted_at DESC,s.id DESC LIMIT 1)))
         RETURNING c.id`,
        [requirementId, proofKeys, config, rescheduled],
      );
      if (reopened.length) {
        await client.query(
          `UPDATE compliance_submissions s SET review_comment=$2 FROM (
             SELECT DISTINCT ON (check_id) id FROM compliance_submissions WHERE check_id=ANY($1::uuid[])
             ORDER BY check_id,submitted_at DESC,id DESC
           ) latest WHERE s.id=latest.id`,
          [reopened.map(check => check.id), "Требование изменилось. Отправьте доказательства по актуальным условиям."],
        );
      }

      await client.query(
        `DELETE FROM compliance_capture_evidence e USING compliance_capture_sessions s,compliance_checks c
         WHERE e.session_id=s.id AND s.check_id=c.id AND c.requirement_id=$1 AND ${checkActive}
           AND (NOT (e.type=ANY($2::text[])) OR (e.type='QR' AND (
             c.snapshot->>'expectedQrCode' IS DISTINCT FROM $3::text OR c.snapshot->>'expectedAssetId' IS DISTINCT FROM $4::text)))`,
        [requirementId, config.evidenceTypes, config.expectedQrCode ?? null, config.expectedAssetId ?? null],
      );
      await client.query(
        `UPDATE compliance_checks c SET assignee_id=$2,snapshot=$3::jsonb ||
           jsonb_strip_nulls(jsonb_build_object('reminderRevision',
             CASE WHEN $4::boolean OR c.id=ANY($5::uuid[]) THEN $6::text ELSE c.snapshot->>'reminderRevision' END))
         WHERE c.requirement_id=$1 AND ${checkActive}`,
        [requirementId, config.assigneeId ?? updated.created_by, serializedRequirement(updated), remindersChanged, rescheduled, randomUUID()],
      );
      await client.query(
        `DELETE FROM compliance_notifications n USING compliance_checks c
         WHERE n.check_id=c.id AND c.requirement_id=$1 AND n.sent_at IS NULL
           AND (c.id=ANY($2::uuid[]) OR (${checkActive} AND ($3::boolean OR
             (n.recipient_id IS DISTINCT FROM c.assignee_id AND n.recipient_id IS DISTINCT FROM $4::uuid))))`,
        [requirementId, rescheduled, remindersChanged || changed("title"), config.escalationUserId ?? null],
      );
      return updated;
    });
    await audit(req, "compliance.requirement.update", "compliance_requirement", row.id, null, { locationId: row.location_id, status: row.status });
    res.json(serializedRequirement(row));
  }));

  app.delete("/compliance/requirements/:id", ...route(async (req, res) => {
    requireManager(req);
    const requirementId = id.parse(req.params.id);
    const result = await transaction(db, async client => {
      await lockScheduler(client);
      const requirement = (await client.query(
        `SELECT location_id,removed_at,COALESCE((configuration->>'assigneeId')::uuid,created_by) AS recipient_id
         FROM compliance_requirements WHERE id=$1 FOR UPDATE`, [requirementId],
      )).rows[0];
      if (!requirement) throw new AuditError(404, "REQUIREMENT_NOT_FOUND");
      await requireLocation(req, requirement.location_id, client);
      if (requirement.removed_at) return { disposition: "retired", requirement };

      const hasChecks = (await client.query(
        "SELECT 1 FROM compliance_checks WHERE requirement_id=$1 LIMIT 1", [requirementId],
      )).rowCount > 0;
      if (hasChecks) {
        await client.query(
          "UPDATE compliance_requirements SET status='RETIRED',removed_at=now(),updated_at=now() WHERE id=$1", [requirementId],
        );
        await client.query(
          `UPDATE compliance_checks c SET status='SUPERSEDED' WHERE c.requirement_id=$1 AND ${checkActive}`, [requirementId],
        );
        await client.query(
          `DELETE FROM compliance_notifications n USING compliance_checks c
           WHERE n.check_id=c.id AND c.requirement_id=$1 AND n.sent_at IS NULL`, [requirementId],
        );
      } else {
        await client.query("DELETE FROM compliance_requirements WHERE id=$1", [requirementId]);
      }
      await client.query(
        `DELETE FROM compliance_notifications n USING compliance_monthly_audits a
         WHERE n.audit_id=a.id AND a.location_id=$1 AND n.recipient_id=$2 AND n.sent_at IS NULL
           AND NOT EXISTS(SELECT 1 FROM compliance_requirements r WHERE r.location_id=$1 AND r.status='ACTIVE'
             AND COALESCE((r.configuration->>'assigneeId')::uuid,r.created_by)=$2)`,
        [requirement.location_id, requirement.recipient_id],
      );
      return { disposition: hasChecks ? "retired" : "deleted", requirement };
    });
    if (!result.requirement.removed_at) {
      await audit(req, "compliance.requirement.delete", "compliance_requirement", requirementId, null,
        { locationId: result.requirement.location_id, disposition: result.disposition });
    }
    res.json({ disposition: result.disposition });
  }));

  async function lockCheck(client, checkId) {
    await client.query(
      `SELECT r.id FROM compliance_requirements r JOIN compliance_checks c ON c.requirement_id=r.id WHERE c.id=$1 FOR UPDATE OF r`,
      [checkId],
    );
    const check = (await client.query(
      "SELECT *,opens_on::text AS opens_on_text FROM compliance_checks WHERE id=$1 FOR UPDATE", [checkId],
    )).rows[0];
    if (!check) throw new AuditError(404, "COMPLIANCE_CHECK_NOT_FOUND");
    return check;
  }

  async function requireCheck(req, checkId) {
    const check = (await db.query(
      "SELECT location_id,assignee_id FROM compliance_checks WHERE id=$1", [checkId],
    )).rows[0];
    if (!check) throw new AuditError(404, "COMPLIANCE_CHECK_NOT_FOUND");
    const today = await requireLocation(req, check.location_id);
    if (!managerRoles.includes(req.user.role) && check.assignee_id !== req.user.sub) {
      throw new AuditError(403, "CHECK_ASSIGNEE_REQUIRED");
    }
    return { check, today };
  }

  async function normalizeEvidence(client, item, check) {
    if (item.type === "PHOTO" || item.type === "FILE") {
      if (!item.filename || !item.mimeType || !(item.content || item.contentBase64)) {
        throw new AuditError(400, "EVIDENCE_FILE_REQUIRED");
      }
      if (item.type === "PHOTO" && !supportedPhotoTypes.includes(item.mimeType)) {
        throw new AuditError(400, "UNSUPPORTED_EVIDENCE_PHOTO");
      }
      const data = item.content ? Buffer.from(item.content) : decodeFile(item.contentBase64);
      validateFileSignature(item.mimeType, data);
      return { type: item.type, value: item.value, filename: item.filename, mimeType: item.mimeType, data };
    }
    if (!item.value) throw new AuditError(400, "EVIDENCE_VALUE_REQUIRED");
    if (item.type === "QR") {
      const assetId = await locateQr(client, item.value, check.location_id);
      if (check.snapshot.expectedAssetId && assetId !== check.snapshot.expectedAssetId) {
        throw new AuditError(400, "QR_ASSET_MISMATCH");
      }
    }
    return { type: item.type, value: item.value };
  }

  async function captureState(client, checkId, userId) {
    const { rows: [state] } = await client.query(
      `SELECT s.expires_at AS "expiresAt",COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'filename',e.filename,
           'mimeType',e.mime_type,'value',e.value,'updatedAt',e.updated_at) ORDER BY e.type,e.updated_at,e.id)
         FROM compliance_capture_evidence e WHERE e.session_id=s.id
       ),'[]'::jsonb) AS items
       FROM compliance_capture_sessions s WHERE s.check_id=$1 AND s.user_id=$2 AND s.draft_expires_at>now()`,
      [checkId, userId],
    );
    return state ?? { items: [], expiresAt: null };
  }

  const captureRoute = handler => route(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const checkId = id.parse(req.params.id);
    const { today } = await requireCheck(req, checkId);
    await handler(req, res, checkId, today);
  });

  app.get("/compliance/checks/:id/capture", ...captureRoute(async (req, res, checkId) => {
    res.json(await captureState(db, checkId, req.user.sub));
  }));

  app.post("/compliance/checks/:id/capture", ...captureRoute(async (req, res, checkId, today) => {
    const token = randomBytes(32).toString("base64url");
    const state = await transaction(db, async client => {
      const check = await lockCheck(client, checkId);
      if (!submittableStatuses.includes(check.status) || today < check.opens_on_text) {
        throw new AuditError(409, "CHECK_NOT_ACCEPTING_SUBMISSIONS");
      }
      if (!managerRoles.includes(req.user.role) && check.assignee_id !== req.user.sub) {
        throw new AuditError(403, "CHECK_ASSIGNEE_REQUIRED");
      }
      if (!check.snapshot.evidenceTypes.some(type => captureTypes.options.includes(type))) {
        throw new AuditError(400, "CAPTURE_EVIDENCE_NOT_REQUIRED");
      }
      await client.query(
        "DELETE FROM compliance_capture_sessions WHERE check_id=$1 AND user_id=$2 AND draft_expires_at<=now()",
        [checkId, req.user.sub],
      );
      await client.query(
        `INSERT INTO compliance_capture_sessions(check_id,user_id,token_hash,expires_at,draft_expires_at)
         VALUES($1,$2,$3,now()+interval '30 minutes',now()+interval '7 days')
         ON CONFLICT(check_id,user_id) DO UPDATE SET token_hash=excluded.token_hash,
           expires_at=excluded.expires_at,draft_expires_at=excluded.draft_expires_at`,
        [checkId, req.user.sub, captureTokenHash(token)],
      );
      return captureState(client, checkId, req.user.sub);
    });
    res.json({ ...state, token });
  }));

  app.put("/compliance/checks/:id/capture/photo", ...captureRoute(async (req, res, checkId, today) => {
    const input = photoUpload.required({ uploadId: true }).parse(req.body);
    res.json(await transaction(db, async client => {
      const check = await lockCheck(client, checkId);
      if (!managerRoles.includes(req.user.role) && check.assignee_id !== req.user.sub) {
        throw new AuditError(403, "CHECK_ASSIGNEE_REQUIRED");
      }
      if (!submittableStatuses.includes(check.status) || today < check.opens_on_text) {
        throw new AuditError(409, "CHECK_NOT_ACCEPTING_SUBMISSIONS");
      }
      if (!check.snapshot.evidenceTypes.includes("PHOTO")) throw new AuditError(400, "CAPTURE_EVIDENCE_NOT_REQUIRED");
      const draftId = await ensureCaptureDraft(client, checkId, req.user.sub);
      await storeCapturedEvidence(client, draftId, check, ["PHOTO"], input);
      return captureState(client, checkId, req.user.sub);
    }));
  }));

  app.delete("/compliance/checks/:id/capture/:type", ...captureRoute(async (req, res, checkId) => {
    const type = captureTypes.parse(req.params.type);
    const { expectedId } = z.object({ expectedId: id.optional() }).parse(req.query);
    res.json(await transaction(db, async client => {
      await lockCheck(client, checkId);
      await deleteCapturedEvidence(client, checkId, req.user.sub, type, expectedId);
      return captureState(client, checkId, req.user.sub);
    }));
  }));

  async function deleteCapturedEvidence(client, checkId, userId, type, expectedId) {
    const { rowCount } = await client.query(
      `DELETE FROM compliance_capture_evidence e USING compliance_capture_sessions s
       WHERE e.session_id=s.id AND s.check_id=$1 AND s.user_id=$2 AND e.type=$3 AND s.draft_expires_at>now()
         AND ($4::uuid IS NULL OR e.id=$4)`,
      [checkId, userId, type, expectedId ?? null],
    );
    if (expectedId && !rowCount) throw new AuditError(409, "CAPTURE_EVIDENCE_CHANGED");
  }

  app.get("/compliance/checks/:id/capture/:type/file", ...captureRoute(async (req, res, checkId) => {
    const type = z.enum(["PHOTO", "FILE"]).parse(req.params.type);
    const { expectedId } = z.object({ expectedId: id.optional() }).parse(req.query);
    const { rows: [file] } = await db.query(
      `SELECT e.filename,e.mime_type,e.content FROM compliance_capture_evidence e
       JOIN compliance_capture_sessions s ON e.session_id=s.id
       WHERE s.check_id=$1 AND s.user_id=$2 AND e.type=$3 AND s.draft_expires_at>now()
         AND ($4::uuid IS NULL OR e.id=$4) ORDER BY e.updated_at DESC,e.id LIMIT 1`,
      [checkId, req.user.sub, type, expectedId ?? null],
    );
    if (!file && expectedId) throw new AuditError(409, "CAPTURE_EVIDENCE_CHANGED");
    if (!file) throw new AuditError(404, "EVIDENCE_FILE_NOT_FOUND");
    if (type === "PHOTO" && supportedPhotoTypes.includes(file.mime_type)) {
      res.set("X-Content-Type-Options", "nosniff").type(file.mime_type).send(Buffer.from(file.content));
    } else {
      sendFile(res, file);
    }
  }));

  async function checkForAudit(client, checkId, locationId, requestedMonth, today, user) {
    if (!checkId) return null;
    return (await client.query(
      `SELECT c.id,c.location_id,c.status,c.snapshot,c.opens_on::text AS opens_on_text,c.due_date::text AS due_on
       FROM compliance_checks c WHERE ${visibleAuditChecks} AND c.id=$7`,
      [...auditCheckScope(locationId, requestedMonth, today, user), checkId],
    )).rows[0] ?? null;
  }

  async function nextAuditCheck(client, pair, user, current) {
    return (await client.query(
      `SELECT c.id,c.status,c.snapshot,c.opens_on::text AS opens_on_text,c.due_date::text AS due_on
       FROM compliance_checks c WHERE ${visibleAuditChecks} AND c.opens_on<=$7::date AND c.status=ANY($8::text[])
       AND c.due_date >= $7::date
       AND ($11::uuid IS NULL OR (c.due_date,c.snapshot->>'title',c.id)>($9::date,$10::text,$11::uuid))
       ORDER BY ${auditCheckOrder} LIMIT 1`,
      [...auditCheckScope(pair.location_id, pair.month, pair.today, user), pair.today, submittableStatuses,
        current?.due_on ?? null, current?.snapshot.title ?? null, current?.id ?? null],
    )).rows[0] ?? null;
  }

  async function requireAuditSelection(client, checkId, locationId, requestedMonth, today, user) {
    if (checkId && !await checkForAudit(client, checkId, locationId, requestedMonth, today, user)) {
      throw new AuditError(404, "COMPLIANCE_CHECK_NOT_FOUND");
    }
  }

  const auditCaptureRoute = handler => route(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    await handler(req, res);
  });
  const pairNotFound = () => new AuditError(404, "AUDIT_CAPTURE_NOT_FOUND");
  const captureExpired = () => new AuditError(410, "CAPTURE_LINK_EXPIRED");
  const captureChanged = () => new AuditError(409, "CAPTURE_CHECK_CHANGED");

  app.post("/compliance/audit-capture", ...auditCaptureRoute(async (req, res) => {
    const { locationId, month: requestedMonth, checkId } = auditCaptureInput.parse(req.body);
    const token = randomBytes(32).toString("base64url");
    const pair = await transaction(db, async client => {
      const today = await requireLocation(req, locationId, client);
      await requireAuditSelection(client, checkId, locationId, requestedMonth, today, req.user);
      return (await client.query(
        `INSERT INTO compliance_audit_capture_pairs(location_id,audit_month,user_id,current_check_id,token_hash,expires_at)
         VALUES($1,$2,$3,$4,$5,now()+interval '8 hours')
         ON CONFLICT(location_id,audit_month,user_id) DO UPDATE SET id=excluded.id,
           current_check_id=excluded.current_check_id,selection_revision=0,
           token_hash=excluded.token_hash,expires_at=excluded.expires_at
         RETURNING id,current_check_id AS "checkId",expires_at AS "expiresAt",selection_revision::float8 AS revision`,
        [locationId, requestedMonth + "-01", req.user.sub, checkId, captureTokenHash(token)],
      )).rows[0];
    });
    res.json({ ...pair, token });
  }));

  async function readDesktopPair(client, pairId, userId, lock = false) {
    const { rows: [pair] } = await client.query(
      `SELECT location_id,to_char(audit_month,'YYYY-MM') AS month,current_check_id AS "checkId",
        expires_at AS "expiresAt",selection_revision::float8 AS revision FROM compliance_audit_capture_pairs
       WHERE id=$1 AND user_id=$2 AND expires_at>now() ${lock ? "FOR UPDATE" : ""}`, [pairId, userId],
    );
    if (!pair) throw pairNotFound();
    return pair;
  }

  app.get("/compliance/audit-capture/:id", ...auditCaptureRoute(async (req, res) => {
    const pairId = id.parse(req.params.id);
    const { location_id, checkId, expiresAt, revision } = await readDesktopPair(db, pairId, req.user.sub);
    await requireLocation(req, location_id);
    res.json({ id: pairId, checkId, expiresAt, revision });
  }));

  app.patch("/compliance/audit-capture/:id", ...auditCaptureRoute(async (req, res) => {
    const pairId = id.parse(req.params.id);
    const { checkId, revision } = auditCaptureUpdate.parse(req.body);
    const pair = await transaction(db, async client => {
      const current = await readDesktopPair(client, pairId, req.user.sub, true);
      const today = await requireLocation(req, current.location_id, client);
      const nextRevision = revision ?? Math.min(current.revision + 1, Number.MAX_SAFE_INTEGER);
      if (nextRevision <= current.revision) {
        return { id: pairId, checkId: current.checkId, expiresAt: current.expiresAt, revision: current.revision };
      }
      await requireAuditSelection(client, checkId, current.location_id, current.month, today, req.user);
      return (await client.query(
        `UPDATE compliance_audit_capture_pairs SET current_check_id=$2,selection_revision=$3 WHERE id=$1
         RETURNING id,current_check_id AS "checkId",expires_at AS "expiresAt",selection_revision::float8 AS revision`,
        [pairId, checkId, nextRevision],
      )).rows[0];
    });
    res.json(pair);
  }));

  app.delete("/compliance/audit-capture/:id", ...auditCaptureRoute(async (req, res) => {
    const { rows } = await db.query(
      "DELETE FROM compliance_audit_capture_pairs WHERE id=$1 AND user_id=$2 RETURNING id",
      [id.parse(req.params.id), req.user.sub],
    );
    if (!rows.length) throw pairNotFound();
    res.status(204).end();
  }));

  function capturableEvidence(check, today) {
    if (!check || !submittableStatuses.includes(check.status) || today < check.opens_on_text) return [];
    return check.snapshot.evidenceTypes.filter(type => captureTypes.options.includes(type));
  }

  async function readMobilePair(client, hash, lockPair) {
    return (await client.query(
      `SELECT p.id,p.user_id,p.location_id,p.current_check_id AS "checkId",p.expires_at AS "expiresAt",
         p.selection_revision::float8 AS revision,
         to_char(p.audit_month,'YYYY-MM') AS month,r.name AS role,l.name AS "locationName",
         to_char(now() AT TIME ZONE l.timezone,'YYYY-MM-DD') AS today
       FROM compliance_audit_capture_pairs p JOIN users u ON u.id=p.user_id JOIN roles r ON r.id=u.role_id
       JOIN locations l ON l.id=p.location_id WHERE p.token_hash=$1 AND p.expires_at>now()
       AND u.is_active AND u.deleted_at IS NULL ${lockPair ? "FOR UPDATE OF p" : ""}`, [hash],
    )).rows[0] ?? null;
  }

  async function ensureCaptureDraft(client, checkId, userId) {
    await client.query(
      "DELETE FROM compliance_capture_sessions WHERE check_id=$1 AND user_id=$2 AND draft_expires_at<=now()",
      [checkId, userId],
    );
    const { rows: [draft] } = await client.query(
      `INSERT INTO compliance_capture_sessions(check_id,user_id,token_hash,expires_at,draft_expires_at)
       VALUES($1,$2,$3,now(),now()+interval '7 days')
       ON CONFLICT(check_id,user_id) DO UPDATE SET draft_expires_at=excluded.draft_expires_at RETURNING id`,
      [checkId, userId, captureTokenHash(randomBytes(32))],
    );
    return draft.id;
  }

  async function authorizeMobilePair(client, pair) {
    const user = { sub: pair.user_id, role: pair.role };
    if (!eligibleRoles.includes(user.role) || !await locationAllowed({ user }, pair.location_id, client)) throw captureExpired();
    return user;
  }

  async function mobilePairState(client, pair, user, check, nextCheck) {
    const evidenceTypes = capturableEvidence(check, pair.today);
    const items = evidenceTypes.length ? (await captureState(client, check.id, user.sub)).items : [];
    const photoSubmission = check?.snapshot.evidenceTypes.includes("PHOTO") ? (await client.query(
      `SELECT s.photo_review AS "photoReview",COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'verdict',e.verdict,'explanation',e.explanation,'filename',e.filename) ORDER BY e.id)
        FROM compliance_evidence e WHERE e.submission_id=s.id AND e.type='PHOTO'),'[]') AS feedback
       FROM compliance_submissions s WHERE s.check_id=$1 ORDER BY s.submitted_at DESC,s.id DESC LIMIT 1`, [check.id],
    )).rows[0] : null;
    const feedback = photoSubmission?.feedback ?? [];
    const showSetReview = feedback.length > 1 && (photoSubmission.photoReview || check.status === "PENDING_AI");
    return {
      checkId: check?.id ?? null, title: check?.snapshot.title ?? null, locationName: pair.locationName,
      photoCriteria: evidenceTypes.includes("PHOTO") ? check.snapshot.photoCriteria ?? [] : [], evidenceTypes, items,
      ...(check?.snapshot.minPhotos ? { minPhotos: check.snapshot.minPhotos } : {}),
      expiresAt: pair.expiresAt, pairRevision: pair.revision, checkStatus: check?.status ?? null,
      canAdvance: Boolean(nextCheck) && pair.revision < Number.MAX_SAFE_INTEGER,
      ...(showSetReview && { photoCount: feedback.length, photoReview: photoSubmission.photoReview }),
      photoFeedback: showSetReview ? [] : feedback.length > 1 ? feedback : feedback.map(({ verdict, explanation }) => ({ verdict, explanation })),
    };
  }

  async function mobileAuditCapture(client, pair, input) {
    const user = await authorizeMobilePair(client, pair);
    if (input) {
      if (!input.checkId || input.checkId !== pair.checkId || (input.revision !== undefined && input.revision !== pair.revision)) {
        throw captureChanged();
      }
      await lockCheck(client, pair.checkId);
    }
    const check = await checkForAudit(client, pair.checkId, pair.location_id, pair.month, pair.today, user);
    if (input) {
      const evidenceTypes = capturableEvidence(check, pair.today);
      if (!check || !evidenceTypes.length) throw captureChanged();
      if (input.photoId) {
        await deleteCapturedEvidence(client, check.id, user.sub, "PHOTO", input.photoId);
      } else {
        const draftId = await ensureCaptureDraft(client, check.id, user.sub);
        await storeCapturedEvidence(client, draftId, check, evidenceTypes, input);
      }
    }
    return mobilePairState(client, pair, user, check, await nextAuditCheck(client, pair, user, check));
  }

  async function advanceMobileAuditCapture(client, pair, input) {
    const user = await authorizeMobilePair(client, pair);
    if (input.revision !== pair.revision) throw captureChanged();
    const check = await checkForAudit(client, pair.checkId, pair.location_id, pair.month, pair.today, user);
    if (input.checkId !== (check?.id ?? null)) throw captureChanged();
    const next = await nextAuditCheck(client, pair, user, check);
    if (!next || pair.revision >= Number.MAX_SAFE_INTEGER) return mobilePairState(client, pair, user, check, null);
    const revision = pair.revision + 1;
    await client.query(
      "UPDATE compliance_audit_capture_pairs SET current_check_id=$2,selection_revision=$3 WHERE id=$1",
      [pair.id, next.id, revision],
    );
    return mobilePairState(client, { ...pair, revision }, user, next, await nextAuditCheck(client, pair, user, next));
  }

  const mobileCapture = (mode = "read") => handle(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const token = /^Capture ([A-Za-z0-9_-]{43})$/i.exec(req.get("authorization") || "")?.[1];
    if (!token) throw captureExpired();
    const hash = captureTokenHash(token);
    const data = await transaction(db, async client => {
      const pair = await readMobilePair(client, hash, mode !== "read");
      if (mode === "advance") {
        if (!pair) throw captureExpired();
        return advanceMobileAuditCapture(client, pair, auditCaptureNext.parse(req.body));
      }
      const input = mode === "upload" ? captureEvidenceInput.parse(req.body)
        : mode === "remove" ? capturePhotoRemoval.parse(req.body) : null;
      if (pair) return mobileAuditCapture(client, pair, input);
      const { rows: [link] } = await client.query(
        "SELECT check_id FROM compliance_capture_sessions WHERE token_hash=$1 AND expires_at>now()", [hash],
      );
      if (!link) throw captureExpired();
      const check = await lockCheck(client, link.check_id);
      // Rotation, uploads and submission acquire the same check lock before modifying its capture drafts.
      const { rows: [session] } = await client.query(
        `SELECT s.id,s.user_id,r.name AS role,l.name AS "locationName",to_char(now() AT TIME ZONE l.timezone,'YYYY-MM-DD') AS today
         FROM compliance_capture_sessions s JOIN users u ON u.id=s.user_id JOIN roles r ON r.id=u.role_id
         JOIN locations l ON l.id=$2 WHERE s.token_hash=$1 AND s.check_id=$3 AND s.expires_at>now()
         AND u.is_active AND u.deleted_at IS NULL`,
        [hash, check.location_id, check.id],
      );
      if (!session || !eligibleRoles.includes(session.role) || (!managerRoles.includes(session.role) && check.assignee_id !== session.user_id)
        || !await locationAllowed({ user: { sub: session.user_id, role: session.role } }, check.location_id, client)) throw captureExpired();
      const evidenceTypes = capturableEvidence(check, session.today);
      if (!evidenceTypes.length) throw captureExpired();
      if (input) {
        if (input.checkId && input.checkId !== check.id) throw captureChanged();
        if (input.photoId) await deleteCapturedEvidence(client, check.id, session.user_id, "PHOTO", input.photoId);
        else await storeCapturedEvidence(client, session.id, check, evidenceTypes, input);
      }
      return {
        ...await captureState(client, check.id, session.user_id),
        checkId: check.id, title: check.snapshot.title, locationName: session.locationName,
        photoCriteria: check.snapshot.photoCriteria ?? [], evidenceTypes,
        ...(check.snapshot.minPhotos ? { minPhotos: check.snapshot.minPhotos } : {}),
      };
    });
    res.json(data);
  });

  app.get("/compliance/capture", mobileCapture());
  app.put("/compliance/capture", mobileCapture("upload"));
  app.delete("/compliance/capture", mobileCapture("remove"));
  app.post("/compliance/capture/next", mobileCapture("advance"));

  async function storeCapturedEvidence(client, sessionId, check, evidenceTypes, input) {
    if (!evidenceTypes.includes(input.type)) throw new AuditError(400, "CAPTURE_EVIDENCE_NOT_REQUIRED");
    const item = await normalizeEvidence(client, input, check);
    if (item.type === "PHOTO") {
      const { rows: photos } = await client.query(
        "SELECT id,octet_length(content) AS bytes FROM compliance_capture_evidence WHERE session_id=$1 AND type='PHOTO' ORDER BY updated_at DESC,id DESC",
        [sessionId],
      );
      if (photos.some(photo => photo.id === input.uploadId)) return;
      const replaced = input.uploadId ? null : photos[0];
      if (!replaced && photos.length >= MAX_PHOTOS) throw new AuditError(400, "TOO_MANY_PHOTOS");
      const bytes = photos.reduce((sum, photo) => sum + photo.bytes, 0) - (replaced?.bytes ?? 0);
      if (bytes + item.data.length > MAX_EVIDENCE_BYTES - MAX_FILE_BYTES) throw new AuditError(400, "EVIDENCE_FILES_TOO_LARGE");
      if (replaced) await client.query("DELETE FROM compliance_capture_evidence WHERE id=$1", [replaced.id]);
      const inserted = await client.query(
        `INSERT INTO compliance_capture_evidence(id,session_id,type,filename,mime_type,content)
         VALUES($1,$2,'PHOTO',$3,$4,$5) ON CONFLICT(id) DO NOTHING`,
        [input.uploadId ?? randomUUID(), sessionId, item.filename, item.mimeType, item.data],
      );
      if (!inserted.rowCount) throw new AuditError(409, "CAPTURE_EVIDENCE_CHANGED");
    } else {
      await client.query(
        `INSERT INTO compliance_capture_evidence(session_id,type,value,filename,mime_type,content) VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(session_id,type) WHERE type <> 'PHOTO' DO UPDATE SET id=excluded.id,value=excluded.value,
           filename=excluded.filename,mime_type=excluded.mime_type,content=excluded.content,updated_at=now()`,
        [sessionId, item.type, item.value ?? null, item.filename ?? null, item.mimeType ?? null, item.data ?? null],
      );
    }
    await client.query("UPDATE compliance_capture_sessions SET draft_expires_at=now()+interval '7 days' WHERE id=$1", [sessionId]);
  }

  app.get("/compliance/checks", ...route(async (req, res) => {
    const input = z.object({ locationId: id, month: month.optional() }).parse(req.query);
    const today = await requireLocation(req, input.locationId);
    const requestedMonth = input.month ?? today.slice(0, 7);
    const currentMonth = requestedMonth === today.slice(0, 7);
    const restrictToUser = !managerRoles.includes(req.user.role);
    const params = auditCheckScope(input.locationId, requestedMonth, today, req.user);
    const auditRecord = (await db.query(
      `SELECT id,location_id,month::text AS month,created_at AS "createdAt" FROM compliance_monthly_audits WHERE location_id=$1 AND month=$2`,
      params.slice(0, 2),
    )).rows[0] ?? null;
    const checks = (await db.query(
      `SELECT c.id,c.requirement_id AS "requirementId",c.assignee_id AS "assigneeId",c.status,
       c.due_date::text AS "dueDate",c.opens_on::text AS "opensOn",c.checked_on::text AS "checkedOn",
       c.completed_at AS "completedAt",c.snapshot AS requirement,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'checkedOn',s.checked_on,'submittedAt',s.submitted_at,
         'submittedBy',s.submitted_by,'reviewedAt',s.reviewed_at,'reviewerId',s.reviewer_id,'reviewComment',s.review_comment,'photoReview',s.photo_review,
         'evidence',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'value',e.value,'filename',e.filename,
           'mimeType',e.mime_type,'verdict',e.verdict,'explanation',e.explanation) ORDER BY e.id)
           FROM compliance_evidence e WHERE e.submission_id=s.id),'[]')) ORDER BY s.submitted_at DESC,s.id DESC)
         FROM compliance_submissions s WHERE s.check_id=c.id),'[]') AS submissions
       FROM compliance_checks c WHERE ${visibleAuditChecks}
       ORDER BY ${auditCheckOrder}`,
      params,
    )).rows.map(check => ({
      ...check,
      canOverridePhotoVerdict: !restrictToUser && canOverridePhotoVerdict(check, check.submissions[0]),
      overdue: check.dueDate < today && !["COMPLETED", "SUPERSEDED"].includes(check.status),
      completedLate: check.checkedOn !== null && check.checkedOn > check.dueDate,
    }));
    const next = currentMonth ? (await db.query(
      `SELECT r.*, ${standalonePointer},
         COALESCE((SELECT jsonb_agg(jsonb_build_object('checkId',c.id,'dueDate',c.due_date,'opensOn',c.opens_on) ORDER BY c.due_date,c.id)
           FROM compliance_checks c WHERE c.requirement_id=r.id AND c.audit_id IS NULL AND ${checkActive}
             AND c.due_date >= $4::date AND (NOT $2::boolean OR c.assignee_id=$3)), '[]') AS future_checks
       FROM compliance_requirements r JOIN locations l ON l.id=r.location_id
       WHERE r.location_id=$1 AND r.status='ACTIVE'
       AND r.configuration->>'scheduleKind'<>'MONTHLY'
       AND (NOT $2::boolean OR COALESCE((r.configuration->>'assigneeId')::uuid,r.created_by)=$3)`,
      [input.locationId, restrictToUser, req.user.sub, params[2]],
    )).rows : [];
    const upcoming = next.flatMap(row => {
      const summary = {
        requirementId: row.id, title: row.configuration.title, lastCheckedOn: row.configuration.lastCheckedOn ?? null,
        zoneId: row.configuration.zoneId ?? null, zoneName: row.configuration.zoneName ?? null,
      };
      const futureChecks = row.future_checks.map(check => ({ ...summary, ...check, status: "UPCOMING" }));
      if (row.has_open && row.configuration.scheduleKind !== "WEEKLY") return futureChecks;
      const dates = getStandaloneDates(row);
      if (dates) return [...futureChecks, { ...summary, dueDate: dates.dueDate, opensOn: dates.opensOn, status: "UPCOMING" }];
      if (row.configuration.scheduleKind === "INTERVAL" && !row.configuration.lastCheckedOn) {
        return [{ ...summary, dueDate: null, status: "BASELINE_REQUIRED" }];
      }
      if (row.configuration.scheduleKind === "FIXED" && row.last_fixed) {
        return [{ ...summary, dueDate: null, status: "COMPLETED" }];
      }
      return [];
    });
    const notifications = (await db.query(
      `SELECT n.id,n.check_id AS "checkId",n.audit_id AS "auditId",n.message,n.created_at AS "createdAt",
        n.sent_at AS "telegramSentAt"
       FROM compliance_notifications n
       LEFT JOIN compliance_checks c ON c.id=n.check_id
       LEFT JOIN compliance_monthly_audits a ON a.id=n.audit_id
       WHERE n.recipient_id=$1 AND COALESCE(c.location_id,a.location_id)=$2
         AND (c.id IS NULL OR c.due_date >= $3::date OR NOT ${checkActive})
       ORDER BY n.created_at DESC LIMIT 50`,
      [req.user.sub, input.locationId, today],
    )).rows;
    let monthlyAudit = auditRecord && { id: auditRecord.id, month: auditRecord.month, createdAt: auditRecord.createdAt };
    if (monthlyAudit && !restrictToUser) {
      const report = (await db.query(
        `SELECT ${auditReportFields} FROM compliance_audit_reports WHERE audit_id=$1`, [monthlyAudit.id],
      )).rows[0];
      monthlyAudit = { ...monthlyAudit, report: auditReportJson(report),
        reportCanFinalize: !report && (await auditReportReadiness(db, auditRecord, today)).ready };
    }
    res.json({ month: requestedMonth, audit: monthlyAudit, checks, upcoming, notifications });
  }));

  async function auditReportReadiness(client, monthlyAudit, today) {
    const checks = await auditChecks(client, monthlyAudit, today);
    const incomplete = checks.filter(check => check.status !== "COMPLETED");
    const overdueDueDates = Object.fromEntries(incomplete.filter(check => check.dueDate < today)
      .map(check => [check.id, check.dueDate]));
    if (!checks.length || incomplete.some(check => check.dueDate >= today)) {
      return { ready: false, checks, overdueDueDates };
    }
    const upcoming = (await client.query(
      `SELECT r.*, ${standalonePointer} FROM compliance_requirements r JOIN locations l ON l.id=r.location_id WHERE r.location_id=$1
       AND r.status='ACTIVE' AND r.configuration->>'scheduleKind'<>'MONTHLY'`, [monthlyAudit.location_id],
    )).rows;
    const nextMonth = addAuditMonths(monthlyAudit.month, 1);
    const awaitingSchedule = upcoming.filter(row => !row.has_open || row.configuration.scheduleKind === "WEEKLY").some(row => {
      const dates = getStandaloneDates(row);
      return dates && dates.opensOn <= today && dates.dueDate >= today
        && dates.dueDate >= monthlyAudit.month && dates.dueDate < nextMonth;
    });
    return { ready: !awaitingSchedule, checks, overdueDueDates };
  }

  async function requireMonthlyAudit(req) {
    requireManager(req);
    const auditId = id.parse(req.params.id);
    const record = (await db.query(
      "SELECT id,location_id,month::text FROM compliance_monthly_audits WHERE id=$1", [auditId],
    )).rows[0];
    if (!record) throw new AuditError(404, "AUDIT_NOT_FOUND");
    await requireLocation(req, record.location_id);
    return record;
  }

  app.post("/compliance/audits/:id/finalize", ...route(async (req, res) => {
    const monthlyAudit = await requireMonthlyAudit(req);
    const { recipientId = req.user.sub } = z.object({ recipientId: id.optional() }).strict().parse(req.body);
    // Materialize checks due now before freezing the finished period.
    await scheduleComplianceChecks(db);
    const result = await transaction(db, async client => {
      await lockScheduler(client);
      await client.query("SELECT id FROM compliance_monthly_audits WHERE id=$1 FOR UPDATE", [monthlyAudit.id]);
      const existing = (await client.query(
        `SELECT ${auditReportFields} FROM compliance_audit_reports WHERE audit_id=$1`, [monthlyAudit.id],
      )).rows[0];
      if (existing) return { report: existing, created: false };
      const recipient = await findAuditReportRecipient(client, recipientId, monthlyAudit.location_id);
      if (!recipient) throw new AuditError(400, "INVALID_REPORT_RECIPIENT");
      const today = await localDate(client, monthlyAudit.location_id);
      const { checks, ready, overdueDueDates } = await auditReportReadiness(client, monthlyAudit, today);
      if (!checks.length) throw new AuditError(409, "AUDIT_EMPTY");
      if (!ready) throw new AuditError(409, "AUDIT_CHECKS_INCOMPLETE");
      const report = (await client.query(
        `INSERT INTO compliance_audit_reports (audit_id,check_ids,finalized_by,recipient_id,telegram_status,overdue_due_dates)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING ${auditReportFields}`,
        [monthlyAudit.id, checks.map(check => check.id), req.user.sub, recipientId,
          recipient.chat_id ? "PENDING" : "WAITING_LINK", overdueDueDates],
      )).rows[0];
      return { report, created: true };
    });
    if (result.created) await audit(req, "compliance.audit.finalize", "compliance_audit", monthlyAudit.id, null, auditReportJson(result.report));
    res.status(result.created ? 202 : 200).json(auditReportJson(result.report));
  }));

  app.get("/compliance/audits/:id/report", ...route(async (req, res) => {
    const monthlyAudit = await requireMonthlyAudit(req);
    const file = (await db.query(
      "SELECT pdf FROM compliance_audit_reports WHERE audit_id=$1 AND status='READY'", [monthlyAudit.id],
    )).rows[0];
    if (!file) throw new AuditError(409, "AUDIT_REPORT_NOT_READY");
    res.set("Cache-Control", "private, no-store").type("application/pdf").attachment(auditReportFilename(monthlyAudit)).send(Buffer.from(file.pdf));
  }));

  app.post("/compliance/audits/:id/report/retry", ...route(async (req, res) => {
    const monthlyAudit = await requireMonthlyAudit(req);
    const input = z.object({ recipientId: id.optional() }).strict().parse(req.body);
    const changed = await transaction(db, async client => {
      const before = (await client.query(
        `SELECT audit_id,status,telegram_status,recipient_id,(claim_token IS NOT NULL AND next_attempt_at>now()) AS busy
         FROM compliance_audit_reports WHERE audit_id=$1 FOR UPDATE`, [monthlyAudit.id],
      )).rows[0];
      if (!before) throw new AuditError(404, "AUDIT_REPORT_NOT_FOUND");
      if (before.telegram_status === "SENT") throw new AuditError(409, "REPORT_ALREADY_SENT");
      if (before.busy) throw new AuditError(409, "REPORT_BUSY");
      const recipientId = input.recipientId ?? before.recipient_id;
      const recipient = await findAuditReportRecipient(client, recipientId, monthlyAudit.location_id);
      if (!recipient) throw new AuditError(400, "INVALID_REPORT_RECIPIENT");
      const after = (await client.query(
        `UPDATE compliance_audit_reports SET status=CASE WHEN pdf IS NULL THEN 'QUEUED' ELSE 'READY' END,
         telegram_status=$2,recipient_id=$3,error=NULL,attempts=0,claim_token=NULL,next_attempt_at=now()
         WHERE audit_id=$1 RETURNING ${auditReportFields}`,
        [monthlyAudit.id, recipient.chat_id ? "PENDING" : "WAITING_LINK", recipientId],
      )).rows[0];
      return after;
    });
    await audit(req, "compliance.audit.report_retry", "compliance_audit", monthlyAudit.id, null, auditReportJson(changed));
    res.status(202).json(auditReportJson(changed));
  }));

  app.post("/compliance/checks/:id/submit", ...route(async (req, res) => {
    const checkId = id.parse(req.params.id);
    const input = submissionInput.parse(req.body);
    const { today } = await requireCheck(req, checkId);
    const result = await transaction(db, async client => {
      const check = await lockCheck(client, checkId);
      if (!submittableStatuses.includes(check.status)) {
        throw new AuditError(409, "CHECK_NOT_ACCEPTING_SUBMISSIONS");
      }
      if (!managerRoles.includes(req.user.role) && check.assignee_id !== req.user.sub) {
        throw new AuditError(403, "CHECK_ASSIGNEE_REQUIRED");
      }
      if (input.checkedOn > today || input.checkedOn < check.opens_on_text) {
        throw new AuditError(400, "CHECK_DATE_OUTSIDE_WINDOW");
      }
      const provided = new Set(input.evidence.map(evidence => evidence.type));
      if ([...provided].some(type => !check.snapshot.evidenceTypes.includes(type))) {
        throw new AuditError(409, "CHECK_EVIDENCE_CHANGED");
      }
      if (check.snapshot.evidenceTypes.some(type => !provided.has(type))) throw new AuditError(400, "REQUIRED_EVIDENCE_MISSING");
      const photoCount = input.evidence.filter(item => item.type === "PHOTO").length;
      if (photoCount > MAX_PHOTOS) throw new AuditError(400, "TOO_MANY_PHOTOS");
      if (provided.has("PHOTO") && photoCount < (check.snapshot.minPhotos ?? 1)) throw new AuditError(400, "MORE_PHOTOS_REQUIRED");
      const captureIds = input.evidence.flatMap(item => item.captureEvidenceId ? [item.captureEvidenceId] : []);
      const captures = captureIds.length ? (await client.query(
        `SELECT e.id,e.type,e.value,e.filename,e.mime_type AS "mimeType",e.content FROM compliance_capture_evidence e
         JOIN compliance_capture_sessions s ON s.id=e.session_id
         WHERE e.id=ANY($1::uuid[]) AND s.check_id=$2 AND s.user_id=$3 AND s.draft_expires_at>now()`,
        [captureIds, checkId, req.user.sub],
      )).rows : [];
      const capturesById = new Map(captures.map(item => [item.id, item]));
      let totalFileBytes = 0;
      const evidence = [];
      for (const item of input.evidence) {
        let source = item;
        if (item.captureEvidenceId) {
          source = capturesById.get(item.captureEvidenceId);
          if (source?.type !== item.type || !check.snapshot.evidenceTypes.includes(item.type)) {
            throw new AuditError(409, "CAPTURE_EVIDENCE_CHANGED");
          }
          capturesById.delete(item.captureEvidenceId);
        }
        const proof = await normalizeEvidence(client, source, check);
        totalFileBytes += proof.data?.length ?? 0;
        if (totalFileBytes > MAX_EVIDENCE_BYTES) throw new AuditError(400, "EVIDENCE_FILES_TOO_LARGE");
        evidence.push(proof);
      }
      const submissionId = (await client.query(
        "INSERT INTO compliance_submissions(check_id,submitted_by,checked_on) VALUES($1,$2,$3) RETURNING id",
        [checkId, req.user.sub, input.checkedOn],
      )).rows[0].id;
      for (const item of evidence) {
        await client.query(
          "INSERT INTO compliance_evidence(submission_id,type,value,filename,mime_type,content) VALUES($1,$2,$3,$4,$5,$6)",
          [submissionId, item.type, item.value ?? null, item.filename ?? null, item.mimeType ?? null, item.data ?? null],
        );
      }
      const status = provided.has("PHOTO") ? "PENDING_AI" : check.snapshot.requiresReview ? "UNDER_REVIEW" : "COMPLETED";
      if (status === "COMPLETED") await confirmCheck(client, check, input.checkedOn);
      else await client.query("UPDATE compliance_checks SET status=$2 WHERE id=$1", [checkId, status]);
      await client.query("DELETE FROM compliance_capture_sessions WHERE check_id=$1", [checkId]);
      return { checkId, submissionId, status };
    });
    await audit(req, "compliance.check.submit", "compliance_check", checkId, null, result);
    res.status(201).json(result);
  }));

  app.post("/compliance/checks/:id/review", ...route(async (req, res) => {
    requireManager(req);
    const checkId = id.parse(req.params.id);
    const input = z.object({
      accept: z.boolean(), comment: safeText(longText).optional(), photoOverrideSubmissionId: id.optional(),
    }).parse(req.body);
    if (!input.accept && !input.comment) throw new AuditError(400, "REVIEW_COMMENT_REQUIRED");
    if (!input.accept && input.photoOverrideSubmissionId) throw new AuditError(400, "INVALID_PHOTO_OVERRIDE");
    await requireCheck(req, checkId);
    const result = await transaction(db, async client => {
      const check = await lockCheck(client, checkId);
      const override = Boolean(input.photoOverrideSubmissionId);
      if (!override && check.status !== "UNDER_REVIEW") throw new AuditError(409, "CHECK_NOT_AWAITING_REVIEW");
      const submission = (await client.query(
        `SELECT id,checked_on::text AS "checkedOn",reviewed_at AS "reviewedAt",review_comment AS "reviewComment",photo_review AS "photoReview"
         FROM compliance_submissions WHERE check_id=$1 ORDER BY submitted_at DESC,id DESC LIMIT 1`,
        [checkId],
      )).rows[0];
      if (override) {
        if (submission?.id !== input.photoOverrideSubmissionId) throw new AuditError(409, "PHOTO_OVERRIDE_UNAVAILABLE");
        const { rows: evidence } = await client.query(
          "SELECT type,value,verdict FROM compliance_evidence WHERE submission_id=$1", [submission.id],
        );
        if (!canOverridePhotoVerdict({ status: check.status, opensOn: check.opens_on_text, requirement: check.snapshot },
          { ...submission, evidence })) throw new AuditError(409, "PHOTO_OVERRIDE_UNAVAILABLE");
        for (const item of evidence.filter(item => item.type === "QR")) await normalizeEvidence(client, item, check);
      }
      await client.query(
        "UPDATE compliance_submissions SET reviewer_id=$2,review_comment=$3,reviewed_at=now() WHERE id=$1",
        [submission.id, req.user.sub, input.comment ?? null],
      );
      if (input.accept) await confirmCheck(client, check, submission.checkedOn);
      else await client.query("UPDATE compliance_checks SET status='REWORK' WHERE id=$1", [checkId]);
      return { checkId, submissionId: submission.id, status: input.accept ? "COMPLETED" : "REWORK",
        ...(override ? { photoVerdictOverridden: true } : {}) };
    });
    await audit(req, "compliance.check.review", "compliance_check", checkId, null, result);
    res.json(result);
  }));

  app.get("/compliance/evidence/:id/file", ...route(async (req, res) => {
    const proof = (await db.query(
      `SELECT e.filename,e.content,s.check_id FROM compliance_evidence e JOIN compliance_submissions s ON s.id=e.submission_id
       WHERE e.id=$1 AND e.content IS NOT NULL`,
      [id.parse(req.params.id)],
    )).rows[0];
    if (!proof) throw new AuditError(404, "EVIDENCE_FILE_NOT_FOUND");
    await requireCheck(req, proof.check_id);
    sendFile(res, proof);
  }));

  let scheduling = false;
  let extracting = false;
  let evaluating = false;
  async function reviewPhotoQueue() {
    for (let count = 0; count < 8; count++) {
      if (!await evaluateEvidence(db, runAi)) break;
    }
  }

  async function runOnce({ drainPhotos = false } = {}) {
    const pending = [];
    if (!scheduling) {
      scheduling = true;
      pending.push(scheduleComplianceChecks(db).then(() => transaction(db, async client => {
        // Serialize reminder creation with requirement deletion and its reminder cleanup.
        await lockScheduler(client);
        await queueNotifications(client);
      }))
        .then(() => deliverNotifications(db, sendNotification))
        .then(() => db.query("DELETE FROM compliance_capture_sessions WHERE draft_expires_at<=now()"))
        .then(() => db.query("DELETE FROM compliance_audit_capture_pairs WHERE expires_at<=now()"))
        .finally(() => { scheduling = false; }));
    }
    if (!extracting) {
      extracting = true;
      pending.push(extractDocument(db, runAi).finally(() => { extracting = false; }));
    }
    if (!evaluating) {
      evaluating = true;
      const photoJobs = drainPhotos ? Array.from({ length: 2 }, reviewPhotoQueue) : [evaluateEvidence(db, runAi)];
      pending.push(Promise.allSettled(photoJobs).then(results => {
        const failed = results.find(item => item.status === "rejected");
        if (failed) throw failed.reason;
      }).finally(() => { evaluating = false; }));
    }
    if (runReports) pending.push(runReports());
    const results = await Promise.allSettled(pending);
    const failed = results.find(item => item.status === "rejected");
    if (failed) throw failed.reason;
  }

  return { runOnce };
}
