import { randomUUID } from "node:crypto";

const MAX_REPORT_INPUT_BYTES = 96 * 1024 * 1024;
const MAX_TELEGRAM_DOCUMENT_BYTES = 50_000_000;

export class ComplianceReportError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const auditReportFields = `audit_id,status,telegram_status,recipient_id,generated_at,sent_at,error`;

export function auditReportJson(row) {
  return row ? {
    status: row.status, telegramStatus: row.telegram_status, recipientId: row.recipient_id,
    generatedAt: row.generated_at, sentAt: row.sent_at, error: row.error,
  } : null;
}

export function auditReportFilename(audit) {
  return `questcontrol-audit-${audit.month.slice(0, 7)}-${audit.id.slice(0, 8)}.pdf`;
}

export async function findAuditReportRecipient(db, userId, locationId) {
  if (!userId) return null;
  return (await db.query(
    `SELECT u.display_name,t.chat_id FROM users u JOIN roles r ON r.id=u.role_id
     LEFT JOIN telegram_connections t ON t.user_id=u.id
     WHERE u.id=$1 AND u.is_active AND u.deleted_at IS NULL AND r.name IN ('OWNER','ADMIN')
       AND (r.name='OWNER' OR EXISTS (SELECT 1 FROM user_locations ul WHERE ul.user_id=u.id AND ul.location_id=$2))`,
    [userId, locationId],
  )).rows[0] || null;
}

export async function auditChecks(db, audit, today) {
  return (await db.query(
    `SELECT c.id,c.status,c.due_date::text AS "dueDate" FROM compliance_checks c
     WHERE c.location_id=$1 AND c.due_date >= $2::date AND c.due_date < $2::date+interval '1 month'
       AND (c.opens_on <= $3::date OR c.status='COMPLETED')
       AND c.status<>'SUPERSEDED' ORDER BY c.due_date,c.id`,
    [audit.location_id, audit.month, today],
  )).rows;
}

async function claimReport(db) {
  return (await db.query(
    `UPDATE compliance_audit_reports r SET claim_token=$1,next_attempt_at=now()+interval '10 minutes',
       status=CASE WHEN r.pdf IS NULL THEN 'RENDERING' ELSE r.status END,attempts=r.attempts+1
     WHERE r.audit_id=(SELECT pending.audit_id FROM compliance_audit_reports pending
       WHERE pending.next_attempt_at<=now() AND (pending.status IN ('QUEUED','RENDERING')
         OR (pending.status='READY' AND pending.telegram_status IN ('PENDING','WAITING_LINK')))
       ORDER BY pending.next_attempt_at,pending.finalized_at FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING r.*`,
    [randomUUID()],
  )).rows[0];
}

async function assembleReport(db, report, audit) {
  const { rows } = await db.query(
    `SELECT c.id,c.snapshot->>'title' AS title,c.snapshot->>'sourceReference' AS "sourceReference",
       COALESCE(c.snapshot->>'zoneName',zone.name) AS "zoneName",
       c.snapshot->>'instructions' AS instructions,c.snapshot->>'expectedResult' AS "expectedResult",
       COALESCE($3::jsonb->>c.id::text,c.due_date::text) AS "dueDate",c.checked_on::text AS "checkedOn",
       c.completed_at AS "completedAt",($3::jsonb ? c.id::text) AS overdue,
       doc.title AS "documentTitle",version.version_number AS "documentVersion",
       assignee.display_name AS "assigneeName",submitter.display_name AS "submittedBy",
       reviewer.display_name AS "reviewerName",submission.review_comment AS "reviewComment",submission.photo_review AS "photoReview",
       (SELECT count(*)::integer FROM compliance_submissions WHERE check_id=c.id) AS "submissionCount",
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'value',e.value,'filename',e.filename,
          'mimeType',e.mime_type,'verdict',e.verdict,'explanation',e.explanation,
          'photoBytes',CASE WHEN e.type='PHOTO' THEN octet_length(e.content) ELSE 0 END) ORDER BY e.id)
          FROM compliance_evidence e WHERE e.submission_id=submission.id),'[]') AS evidence
     FROM compliance_checks c
     JOIN compliance_requirements r ON r.id=c.requirement_id
     LEFT JOIN rooms zone ON zone.id::text=c.snapshot->>'zoneId' AND zone.location_id=c.location_id
     LEFT JOIN compliance_document_versions version ON version.id=r.version_id
     LEFT JOIN compliance_documents doc ON doc.id=version.document_id
     LEFT JOIN users assignee ON assignee.id=c.assignee_id
     LEFT JOIN LATERAL (SELECT s.* FROM compliance_submissions s WHERE s.check_id=c.id AND NOT ($3::jsonb ? c.id::text)
       ORDER BY s.submitted_at DESC,s.id DESC LIMIT 1) submission ON true
     LEFT JOIN users submitter ON submitter.id=submission.submitted_by
     LEFT JOIN users reviewer ON reviewer.id=submission.reviewer_id
     WHERE c.id=ANY($1::uuid[]) AND c.location_id=$2
     ORDER BY "zoneName" NULLS FIRST,c.due_date,title,c.id`,
    [report.check_ids, audit.location_id, report.overdue_due_dates || {}],
  );
  if (rows.length !== report.check_ids.length) throw new ComplianceReportError(422, "AUDIT_REPORT_INVALID");
  const photos = rows.flatMap(check => check.evidence.filter(evidence => evidence.type === "PHOTO"));
  const metadataBytes = Buffer.byteLength(JSON.stringify(rows));
  const imageBytes = photos.reduce((total, photo) => total + 4 * Math.ceil((photo.photoBytes || 0) / 3), 0);
  if (metadataBytes + imageBytes + 512 * (photos.length + 1) > MAX_REPORT_INPUT_BYTES) {
    throw new ComplianceReportError(413, "AUDIT_REPORT_TOO_LARGE");
  }

  // Fetch bytes after verifying the aggregate size of the accepted photos.
  const attachments = photos.length ? (await db.query(
    "SELECT id,content FROM compliance_evidence WHERE id=ANY($1::uuid[])",
    [photos.map(photo => photo.id)],
  )).rows : [];
  const dataById = new Map(attachments.map(attachment => [attachment.id, attachment.content]));
  const checks = rows.map(({ id: _id, evidence, ...check }) => check.overdue ? {
    title: check.title, zoneName: check.zoneName, dueDate: check.dueDate, overdue: true,
  } : {
    ...check,
    evidence: evidence.map(({ id, photoBytes: _photoBytes, ...item }) => {
      if (item.type !== "PHOTO") return item;
      const bytes = dataById.get(id);
      if (!bytes?.length) throw new ComplianceReportError(422, "AUDIT_REPORT_INVALID");
      return { ...item, ...(check.photoReview && { verdict: null, explanation: null }), photoBase64: Buffer.from(bytes).toString("base64") };
    }),
  });
  return {
    location: audit.name, timezone: audit.timezone, month: audit.month.slice(0, 7),
    finalizedAt: report.finalized_at, finalizedBy: audit.finalized_by_name, checks,
  };
}

export function createAuditReportRenderer(documentRunnerUrl, fetcher = fetch) {
  return async (payload) => {
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_REPORT_INPUT_BYTES) throw new ComplianceReportError(413, "AUDIT_REPORT_TOO_LARGE");
    const response = await fetcher(new URL("/audit-report", documentRunnerUrl), {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) {
      const known = response.status === 413 ? "AUDIT_REPORT_TOO_LARGE"
        : response.status === 422 ? "AUDIT_REPORT_INVALID" : "AUDIT_REPORT_RENDER_FAILED";
      throw new ComplianceReportError(response.status, known);
    }
    const pdf = Buffer.from(await response.arrayBuffer());
    if (pdf.subarray(0, 5).toString() !== "%PDF-") {
      throw new ComplianceReportError(502, "AUDIT_REPORT_RENDER_FAILED");
    }
    return pdf;
  };
}

async function releaseForRetry(db, report, { status, telegramStatus, code, delay }) {
  await db.query(
    `UPDATE compliance_audit_reports SET status=$3,telegram_status=$4,error=$5,claim_token=NULL,
       next_attempt_at=now()+make_interval(mins=>$6)
     WHERE audit_id=$1 AND claim_token=$2`,
    [report.audit_id, report.claim_token, status, telegramStatus, code, delay],
  );
}

export function createComplianceReportWorker({ db, renderReport, sendReport }) {
  if (!renderReport) return null;
  let running = false;

  async function processReport() {
    const report = await claimReport(db);
    if (!report) return;
    const audit = (await db.query(
      `SELECT a.id,a.location_id,a.month::text,l.name,l.timezone,u.display_name AS finalized_by_name
       FROM compliance_monthly_audits a JOIN locations l ON l.id=a.location_id
       LEFT JOIN users u ON u.id=$2 WHERE a.id=$1`,
      [report.audit_id, report.finalized_by],
    )).rows[0];
    if (!audit) return;

    let pdf = report.pdf;
    const retryDelay = Math.min(60, 2 ** Math.min(report.attempts, 6));
    if (!pdf) {
      try {
        pdf = await renderReport(await assembleReport(db, report, audit));
        const saved = await db.query(
          `UPDATE compliance_audit_reports SET status='READY',pdf=$3,generated_at=now(),error=NULL,attempts=0
           WHERE audit_id=$1 AND claim_token=$2`, [report.audit_id, report.claim_token, pdf],
        );
        if (!saved.rowCount) return;
        report.attempts = 0;
      } catch (error) {
        const permanent = error instanceof ComplianceReportError && [413, 422].includes(error.status);
        await releaseForRetry(db, report, {
          status: permanent || report.attempts >= 6 ? "FAILED" : "QUEUED", telegramStatus: "PENDING",
          code: error instanceof ComplianceReportError ? error.code : "AUDIT_REPORT_RENDER_FAILED", delay: retryDelay,
        });
        return;
      }
    }

    const recipient = await findAuditReportRecipient(db, report.recipient_id, audit.location_id);
    if (!recipient) {
      return releaseForRetry(db, report, { status: "READY", telegramStatus: "FAILED", code: "INVALID_REPORT_RECIPIENT", delay: 0 });
    }
    if (!recipient.chat_id || !sendReport) {
      return releaseForRetry(db, report, { status: "READY", telegramStatus: "WAITING_LINK", code: null, delay: 5 });
    }
    if (pdf.length > MAX_TELEGRAM_DOCUMENT_BYTES) {
      return releaseForRetry(db, report, { status: "READY", telegramStatus: "FAILED", code: "TELEGRAM_REPORT_TOO_LARGE", delay: 0 });
    }

    try {
      const month = audit.month.slice(0, 7);
      const message = await sendReport(recipient.chat_id, pdf, auditReportFilename(audit),
        `Итог аудита QuestControl · ${audit.name.slice(0, 300)} · ${month}`);
      if (!message) {
        return releaseForRetry(db, report, { status: "READY", telegramStatus: "PENDING", code: "TELEGRAM_UNAVAILABLE", delay: 5 });
      }
      await db.query(
        `UPDATE compliance_audit_reports SET telegram_status='SENT',sent_at=now(),telegram_message_id=$3,
           claim_token=NULL,error=NULL WHERE audit_id=$1 AND claim_token=$2`,
        [report.audit_id, report.claim_token, message.message_id ?? null],
      );
    } catch (error) {
      const permanent = [400, 403, 413].includes(error?.code);
      await releaseForRetry(db, report, {
        status: "READY", telegramStatus: permanent || report.attempts >= 6 ? "FAILED" : "PENDING",
        code: "TELEGRAM_REPORT_SEND_FAILED", delay: retryDelay,
      });
    }
  }

  return async () => {
    if (running) return;
    running = true;
    try { await processReport(); } finally { running = false; }
  };
}
