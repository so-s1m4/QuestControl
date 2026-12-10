import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { DatePipe } from "@angular/common";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { afterRenderEffect, Component, computed, DestroyRef, ElementRef, effect, inject, signal, untracked, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, Router } from "@angular/router";
import { firstValueFrom, timeout } from "rxjs";
import { QrScannerComponent } from "../../shared/qr-scanner.component";
import { LocationScopeService } from "../../core/location-scope.service";
import { AuditCapturePanelComponent, type CaptureItem } from "./audit-capture-panel.component";
import { AuditPhoneLinkComponent } from "./audit-phone-link.component";
import { maxAuditPhotos } from "./audit-photo-upload";

type EvidenceType = "PHOTO" | "QR" | "READING" | "FILE" | "COMMENT";
type ScheduleKind = "MONTHLY" | "WEEKLY" | "INTERVAL" | "FIXED";
type RequirementStatus = "DRAFT" | "ACTIVE" | "RETIRED";
type Zone = { id: string; name: string; kind: string };
type Zoned = { zoneId?: string | null; zoneName?: string | null };
type Assignee = { id: string; displayName: string; role: string; telegramLinked?: boolean };
type Upload = { filename: string; mimeType: string; contentBase64: string };
type Version = {
  id: string; filename: string; versionNumber: number; extractionStatus: string;
  extractionError?: string; unreadableSections: string[];
};
type SourceDocument = { id: string; title: string; kind: "LICENSE" | "INTERNAL"; activeVersionId: string | null; versions: Version[] };
type Requirement = Zoned & {
  id: string; versionId: string | null; title: string; sourceReference: string | null;
  instructions: string; expectedResult: string; evidenceTypes: EvidenceType[]; photoCriteria: string[]; minPhotos?: number;
  scheduleKind: ScheduleKind; intervalMonths: number | null; fixedDate: string | null;
  fixedWindowStart: string | null; lastCheckedOn: string | null; monthlyDueDay: number; weeklyDueDay?: number;
  expectedQrCode: string | null; expectedAssetId?: string | null; assigneeId: string | null;
  escalationUserId: string | null; requiresReview: boolean; baselineEvidence: string | null;
  reminderTime: string; reminderOffsetsDays: number[]; repeatHours: number;
  escalateAfterDays: number; status: RequirementStatus;
};
type SubmittedEvidence = {
  id: string; type: EvidenceType; filename?: string; mimeType?: string; value?: string; verdict?: string | null; explanation?: string | null;
};
type Submission = {
  id: string; checkedOn: string; submittedAt: string; reviewedAt?: string | null; reviewerId?: string | null;
  reviewComment?: string | null; photoReview?: { verdict: string | null; explanation: string } | null; evidence: SubmittedEvidence[];
};
type Check = {
  id: string; requirementId: string; assigneeId: string | null; status: string; dueDate: string;
  opensOn: string; checkedOn: string | null; overdue: boolean; completedLate: boolean;
  requirement: Requirement; submissions: Submission[]; canOverridePhotoVerdict?: boolean;
};
type PhotoReview = { check: Check; submissionId: string; photos: SubmittedEvidence[] };
type AuditReport = {
  status: "QUEUED" | "RENDERING" | "READY" | "FAILED";
  telegramStatus: "PENDING" | "WAITING_LINK" | "SENT" | "FAILED";
  recipientId: string | null;
  generatedAt: string | null;
  sentAt: string | null;
  error: string | null;
};
type MonthlyAudit = { id: string; month: string; report: AuditReport | null; reportCanFinalize: boolean };
type UpcomingCheck = Zoned & {
  requirementId: string; title: string; dueDate: string | null; opensOn?: string; checkId?: string;
  status: string; lastCheckedOn?: string | null;
};
type ChecksResponse = {
  audit: MonthlyAudit | null;
  checks: Check[]; upcoming: UpcomingCheck[];
  notifications: { id?: string; checkId?: string; message?: string; title?: string }[];
};
type VersionChanges = {
  baselineVersionId: string | null; added: Requirement[]; removed: Requirement[];
  modified: { before: Requirement; after: Requirement }[];
};
type EvidenceDraft = { type: EvidenceType; value?: string; file?: File };
type CheckDraft = { checkedOn: string; evidence: EvidenceDraft[]; reviewComment: string; qrTarget: string | null };
type AiOperation = "creation" | "photo";
type AiModelSelection = Record<AiOperation, string | null>;
type AiSettings = {
  configured: boolean;
  models: Record<AiOperation, { defaultModel: string | null; models: string[] }>;
  selection: AiModelSelection;
};

const api = "/api/compliance";
const aiSettingsApi = "/api/settings/compliance-ai";
const evidenceLabels: Record<EvidenceType, string> = {
  PHOTO: "Фото", QR: "QR-код", READING: "Показания", FILE: "Файл или протокол", COMMENT: "Письменное подтверждение",
};
const statusLabels: Record<string, string> = {
  OPEN: "Открыто", PENDING_AI: "Агент проверяет", UNDER_REVIEW: "На приёмке", REWORK: "На доработку",
  NONCOMPLIANT: "Не соответствует", COMPLETED: "Выполнено", SUPERSEDED: "Заменено",
  DRAFT: "Черновик", ACTIVE: "Действует", RETIRED: "Архив",
  QUEUED: "В очереди", PROCESSING: "Извлекаем требования", READY: "Обработано", FAILED: "Ошибка обработки",
  ACCEPTED: "Принято", UPCOMING: "Предстоит", BASELINE_REQUIRED: "Нужна последняя проверка",
};
const reportLabels: Record<AuditReport["status"], string> = {
  QUEUED: "В очереди", RENDERING: "Формируется", READY: "Готов", FAILED: "Не удалось сформировать",
};
const deliveryLabels: Record<AuditReport["telegramStatus"], string> = {
  PENDING: "Ожидает отправки", WAITING_LINK: "Получателю нужно привязать Telegram",
  SENT: "Отправлен", FAILED: "Не удалось отправить",
};
const errors: Record<string, string> = {
  INVALID_FILE_CONTENT: "Проверьте формат и содержимое файла.",
  INVALID_FILE_SIZE: "Размер вложений превышает лимит.",
  EVIDENCE_FILES_TOO_LARGE: "Общий размер вложений должен быть до 30 МБ.",
  MORE_PHOTOS_REQUIRED: "Добавьте минимальное количество фотографий, указанное в проверке.",
  TOO_MANY_PHOTOS: `В один пункт можно добавить до ${maxAuditPhotos} фотографий.`,
  CAPTURE_EVIDENCE_CHANGED: "Вложения с телефона изменились. Проверьте их и отправьте доказательства снова.",
  CHECK_EVIDENCE_CHANGED: "Требования к доказательствам изменились. Проверьте обновлённый список и отправьте их снова.",
  PHOTO_OVERRIDE_UNAVAILABLE: "Доказательства или требования изменились. Откройте актуальную проверку.",
  REQUIRED_EVIDENCE_MISSING: "Добавьте все обязательные доказательства.",
  QR_MISMATCH: "QR-код не соответствует устройству из задания.",
  QR_ASSET_MISMATCH: "QR-код не соответствует устройству из задания.",
  EVIDENCE_FILE_REQUIRED: "Приложите запрошенный файл или фотографию.",
  REQUIREMENT_NOT_FOUND: "Требование уже удалено или недоступно. Обновите список.",
  DOCUMENT_EXTRACTION_FAILED: "Не удалось прочитать документ. Проверьте, открывается ли файл.",
  INVALID_AGENT_RESULT: "Агент вернул результат в неожиданном формате.",
  AGENT_UNAVAILABLE: "Агент временно недоступен. Обработка будет повторена.",
  AI_ROUTER_TIMEOUT: "AI Router не успел обработать документ. Задача будет повторена.",
  BASELINE_EVIDENCE_REQUIRED: "Укажите подтверждение предыдущей проверки.",
  AI_ROUTER_NOT_CONFIGURED: "AI Router пока не настроен.",
  AI_ROUTER_UNAVAILABLE: "AI Router временно недоступен. Повторите попытку.",
  MODEL_NOT_ALLOWED: "Выбранная модель больше недоступна. Обновите список моделей.",
  AUDIT_CHECKS_INCOMPLETE: "Завершите открытые проверки этого месяца, срок которых ещё не истёк.",
  AUDIT_EMPTY: "В этом месяце нет проверок для итогового отчёта.",
  INVALID_REPORT_RECIPIENT: "Выберите владельца или администратора с доступом к этой локации.",
  REPORT_BUSY: "Отчёт уже обрабатывается. Статус обновится автоматически.",
  REPORT_ALREADY_SENT: "Отчёт уже отправлен в Telegram.",
  AUDIT_REPORT_TOO_LARGE: "Объём доказательств превышает лимит формирования PDF.",
  AUDIT_REPORT_INVALID: "Не удалось обработать доказательства для PDF.",
  TELEGRAM_REPORT_TOO_LARGE: "PDF превышает лимит Telegram. Его можно скачать в QuestControl.",
  TELEGRAM_UNAVAILABLE: "Telegram временно недоступен. Отправка будет повторена.",
  INVALID_COMPLIANCE_ZONE: "Выберите зону этой локации.",
};
const emptyAudit = (): ChecksResponse => ({ audit: null, checks: [], upcoming: [], notifications: [] });
const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const defaultWeeklyDueDay = 5;

function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function blankRequirement(): Requirement {
  return {
    id: "", versionId: null, title: "", sourceReference: null, instructions: "", expectedResult: "", zoneId: null,
    evidenceTypes: ["COMMENT"], photoCriteria: [], scheduleKind: "MONTHLY", intervalMonths: null,
    fixedDate: null, fixedWindowStart: null, lastCheckedOn: null, expectedQrCode: null, assigneeId: null,
    escalationUserId: null, requiresReview: false, baselineEvidence: null, reminderTime: "09:00",
    reminderOffsetsDays: [7, 1], repeatHours: 6, escalateAfterDays: 2, monthlyDueDay: 31,
    weeklyDueDay: defaultWeeklyDueDay, status: "ACTIVE",
  };
}

async function encode(file: File): Promise<Upload> {
  const mimeType = file.type || (file.name.toLowerCase().endsWith(".docx")
    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    : file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
  const contentBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { filename: file.name, mimeType, contentBase64 };
}

@Component({
  selector: "app-compliance",
  imports: [EditorDrawerComponent, DatePipe, FormsModule, QrScannerComponent, AuditCapturePanelComponent, AuditPhoneLinkComponent],
  templateUrl: "./compliance.component.html",
  styleUrl: "./compliance.component.css",
})
export class ComplianceComponent {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private scope = inject(LocationScopeService);
  private readonly user = this.sessionUser();
  readonly userId = this.user?.sub || "";
  private request = 0;
  private refreshingChecks = false;
  readonly locations = this.scope.locations;
  readonly zones = signal<Zone[]>([]);
  readonly zonesError = signal("");
  readonly zoneId = signal(this.route.snapshot.queryParamMap.get("zoneId") || "");
  readonly wholeLocation = "whole-location";
  readonly assignees = signal<Assignee[]>([]);
  readonly documents = signal<SourceDocument[]>([]);
  readonly requirements = signal<Requirement[]>([]);
  readonly audit = signal<ChecksResponse>(emptyAudit());
  readonly checkGroups = computed(() => this.groupByZone(this.audit().checks.filter(check => !check.overdue), check => check.requirement));
  readonly overdueChecks = computed(() => this.audit().checks.filter(check => check.overdue && this.matchesZone(check.requirement)));
  readonly requirementGroups = computed(() => this.groupByZone(this.requirements(), requirement => requirement));
  readonly upcoming = computed(() => this.audit().upcoming.filter(check => this.matchesZone(check)));
  readonly busy = signal(false);
  readonly loading = signal(false);
  readonly error = signal("");
  readonly notice = signal("");
  readonly changes = signal<{ versionId: string; result: VersionChanges } | null>(null);
  readonly evidenceLabels = evidenceLabels;
  readonly evidenceTypes = Object.keys(evidenceLabels) as EvidenceType[];
  readonly maxPhotos = maxAuditPhotos;
  readonly capturePanel = viewChild(AuditCapturePanelComponent);
  readonly weeklyDays = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
  readonly selected = signal<Check | null>(null);
  readonly phoneLinked = signal(false);
  readonly latestPhotos = computed(() => this.selected()?.submissions[0]?.evidence.filter(item => item.type === "PHOTO") ?? []);
  readonly latestPhotoReview = computed(() => this.selected()?.submissions[0]?.photoReview);
  readonly evaluatingPhotoSet = computed(() => this.latestPhotos().length > 1 && this.selected()?.status === "PENDING_AI");
  readonly latestPhotosNeedWork = computed(() => {
    const review = this.latestPhotoReview();
    if (review || this.evaluatingPhotoSet()) return review?.verdict === "REWORK" || review?.verdict === "NONCOMPLIANT";
    return this.latestPhotos().some(item => item.verdict === "REWORK" || item.verdict === "NONCOMPLIANT");
  });
  readonly photoReview = signal<PhotoReview | null>(null);
  readonly photoReviewUrls = signal<Record<string, string>>({});
  readonly loadedReviewPhotos = signal<string[]>([]);
  readonly photoReviewLoadError = signal(false);
  readonly photoReviewIsCurrent = computed(() => {
    const review = this.photoReview();
    const check = this.selected();
    return !!(review && check?.canOverridePhotoVerdict && check.id === review.check.id
      && check.submissions[0]?.id === review.submissionId);
  });
  private readonly photoReviewDialog = viewChild<ElementRef<HTMLDialogElement>>("photoReviewDialog");
  photoReviewComment = "";
  private readonly capturedEvidence = signal<{ checkId: string; items: CaptureItem[] } | null>(null);
  private readonly checkDrafts = new Map<string, CheckDraft>();
  private phoneSelection = 0;
  readonly edited = signal<Requirement | null>(null);
  readonly deletionTarget = signal<Requirement | null>(null);
  private readonly deletionDialog = viewChild<ElementRef<HTMLDialogElement>>("deletionDialog");
  readonly manager = this.user?.role === "OWNER" || this.user?.role === "ADMIN";
  readonly reportRecipients = computed(() => this.assignees().filter(person => person.role === "OWNER" || person.role === "ADMIN"));
  readonly reportLabels = reportLabels;
  readonly deliveryLabels = deliveryLabels;
  readonly aiSettings = signal<AiSettings | null>(null);
  readonly aiSettingsLoading = signal(false);
  readonly aiSettingsSaving = signal(false);
  readonly aiSettingsError = signal("");
  readonly aiSettingsNotice = signal("");
  readonly aiOperations = [
    { key: "creation", label: "Модель для извлечения и создания требований" },
    { key: "photo", label: "Модель для проверки фотографий" },
  ] as const;
  aiModelSelection: AiModelSelection = { creation: null, photo: null };
  locationId = this.route.snapshot.queryParamMap.get("locationId") || "";
  month = this.route.snapshot.queryParamMap.get("month") || today().slice(0, 7);
  tab: "checks" | "documents" | "requirements" | "settings" = "checks";
  reportRecipientId = "";
  checkedOn = today();
  evidence: EvidenceDraft[] = [];
  reviewComment = "";
  documentTitle = "";
  documentKind: SourceDocument["kind"] = "LICENSE";
  documentId = "";
  documentFile: File | null = null;
  aiDescription = "";
  reminderDays = "";
  photoCriteria = "";
  skippedDrafts: Record<string, boolean> = {};
  private focusedCheck = this.route.snapshot.queryParamMap.get("check");

  constructor() {
    afterRenderEffect(() => {
      const confirming = this.deletionTarget() !== null;
      const deletion = this.deletionDialog()?.nativeElement;
      if (!confirming) this.setDialogOpen(deletion, false);
      if (confirming) this.setDialogOpen(deletion, true);
      this.setDialogOpen(this.photoReviewDialog()?.nativeElement, this.photoReview() !== null);
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const zoneId = params.get("zoneId") || "";
      if (zoneId !== this.zoneId()) {
        this.zoneId.set(zoneId);
        this.rememberCheckDraft();
        this.selected.set(null);
      }
    });
    effect(() => {
      if (!this.scope.ready()) return;
      const id = this.scope.locationId() || this.locations()[0]?.id || "";
      untracked(() => {
        if (this.request && id === this.locationId) return;
        if (this.request && this.route.snapshot.queryParamMap.get("locationId") !== id) this.zoneId.set("");
        this.locationId = id;
        this.zones.set([]);
        this.changeScope();
        void this.loadZones();
      });
    });
    const poll = setInterval(() => {
      if (this.loading() || this.busy() || document.hidden) return;
      const documentsPending = this.documents().some(doc => doc.versions.some(version => ["QUEUED", "PROCESSING"].includes(version.extractionStatus)));
      const photoPending = this.audit().checks.some(check => check.status === "PENDING_AI");
      const report = this.audit().audit?.report;
      const reportPending = report && (["QUEUED", "RENDERING"].includes(report.status)
        || (report.status === "READY" && report.telegramStatus === "PENDING"));
      const selected = this.selected();
      const openSelected = this.tab === "checks" && selected && !["COMPLETED", "SUPERSEDED"].includes(selected.status);
      if (documentsPending || reportPending) void this.reload();
      else if (photoPending || openSelected) void this.refreshChecks();
    }, 10_000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(poll);
      this.clearPhotoReview();
    });
  }

  private sessionUser(): { role?: string; sub?: string } | null {
    try {
      const payload = (sessionStorage.getItem("access_token") || "").split(".")[1];
      return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    } catch {
      return null;
    }
  }

  async reload() {
    if (!this.locationId || !this.month) return;
    const currentRequest = ++this.request;
    const params = { locationId: this.locationId };
    this.loading.set(true);
    this.error.set("");
    try {
      const [audit, documents, requirements, assignees] = await Promise.all([
        firstValueFrom(this.http.get<ChecksResponse>(api + "/checks", { params: { ...params, month: this.month } })),
        this.manager ? firstValueFrom(this.http.get<{ documents: SourceDocument[] }>(api + "/documents", { params })) : null,
        this.manager ? firstValueFrom(this.http.get<{ requirements: Requirement[] }>(api + "/requirements", { params })) : null,
        this.manager ? firstValueFrom(this.http.get<{ assignees: Assignee[] }>(api + "/assignees", { params })) : null,
      ]);
      if (currentRequest !== this.request) return;
      this.documents.set(documents?.documents || []);
      this.requirements.set(requirements?.requirements || []);
      this.assignees.set(assignees?.assignees || []);
      this.applyAudit(audit);
    } catch (error) {
      if (currentRequest === this.request) this.report(error);
    } finally {
      if (currentRequest === this.request) this.loading.set(false);
    }
  }

  private async refreshChecks() {
    if (this.refreshingChecks || !this.locationId || !this.month) return;
    const request = this.request;
    const params = { locationId: this.locationId, month: this.month };
    this.refreshingChecks = true;
    try {
      const audit = await firstValueFrom(this.http.get<ChecksResponse>(api + "/checks", { params }).pipe(timeout(8000)));
      if (request === this.request && !this.busy() && params.locationId === this.locationId && params.month === this.month) {
        this.applyAudit(audit);
      }
    } catch { /* The next refresh retries without interrupting the open form. */ }
    finally { this.refreshingChecks = false; }
  }

  private applyAudit(audit: ChecksResponse) {
    const previousAudit = this.audit().audit;
    this.audit.set(audit);
    if (this.manager) this.restoreReportRecipient(previousAudit, audit.audit);
    const current = this.selected();
    const selectedId = current?.id || this.focusedCheck;
    const updated = audit.checks.find(check => check.id === selectedId && this.matchesZone(check.requirement));
    if (current && updated) {
      this.evidence = this.reconcileEvidence(updated, this.evidence, this.qrTarget(current));
      if (this.captureKey(updated) !== this.captureKey(current)) this.capturedEvidence.set(null);
      if (current.status === "UNDER_REVIEW" && updated.status !== "UNDER_REVIEW") this.reviewComment = "";
      this.selected.set(updated);
    } else if (updated) {
      this.openCheck(updated);
    } else if (current) {
      this.rememberCheckDraft();
      this.selected.set(null);
      this.capturedEvidence.set(null);
    }
    this.focusedCheck = null;
  }

  changeScope() {
    this.phoneSelection++;
    this.checkDrafts.clear();
    this.selected.set(null);
    this.edited.set(null);
    this.deletionTarget.set(null);
    this.changes.set(null);
    this.documentId = "";
    this.reportRecipientId = "";
    this.audit.set(emptyAudit());
    void this.reload();
  }

  async loadZones() {
    const locationId = this.locationId;
    if (!locationId) return;
    this.zonesError.set("");
    try {
      const { zones = [] } = await firstValueFrom(this.http.get<{ zones: Zone[] }>(`/api/locations/${locationId}/zones`));
      if (locationId !== this.locationId) return;
      this.zones.set(zones);
      const zoneId = this.zoneId();
      if (zoneId && zoneId !== this.wholeLocation && !zones.some(zone => zone.id === zoneId)) {
        this.changeZone("");
      }
    } catch {
      if (locationId === this.locationId) this.zonesError.set("Не удалось загрузить зоны этой локации.");
    }
  }

  changeLocation(locationId: string) {
    this.scope.select(locationId);
  }

  openUpcoming(item: UpcomingCheck) {
    if (!item.checkId || !item.dueDate) return;
    this.month = item.dueDate.slice(0, 7);
    this.focusedCheck = item.checkId;
    this.changeScope();
    void this.router.navigate([], {
      relativeTo: this.route, queryParams: { month: this.month, check: item.checkId },
      queryParamsHandling: "merge", replaceUrl: true,
    });
  }

  changeZone(zoneId: string) {
    this.phoneSelection++;
    this.rememberCheckDraft();
    this.zoneId.set(zoneId);
    this.selected.set(null);
    void this.router.navigate([], {
      relativeTo: this.route, queryParams: { zoneId: zoneId || null, check: null },
      queryParamsHandling: "merge", replaceUrl: true,
    });
  }

  zoneName(scope: Zoned) {
    if (!scope.zoneId) return "Вся локация";
    return this.zones().find(zone => zone.id === scope.zoneId)?.name || scope.zoneName || "Недоступная зона";
  }

  hasZone(zoneId: string) {
    return this.zones().some(zone => zone.id === zoneId);
  }

  private selectedZoneForNewRequirement() {
    const zoneId = this.zoneId();
    return this.hasZone(zoneId) ? zoneId : null;
  }

  private matchesZone(scope: Zoned) {
    const filter = this.zoneId();
    return !filter || (filter === this.wholeLocation ? !scope.zoneId : scope.zoneId === filter);
  }

  private groupByZone<T>(items: T[], scopeOf: (item: T) => Zoned) {
    const groups = new Map<string, { key: string; name: string; items: T[] }>();
    for (const item of items) {
      const scope = scopeOf(item);
      if (!this.matchesZone(scope)) continue;
      const key = scope.zoneId ?? this.wholeLocation;
      const group = groups.get(key);
      if (group) group.items.push(item);
      else groups.set(key, { key, name: this.zoneName(scope), items: [item] });
    }
    return [...groups.values()];
  }

  private restoreReportRecipient(previous: MonthlyAudit | null, current: MonthlyAudit | null) {
    const recipients = this.reportRecipients();
    const recipient = current?.report?.recipientId;
    if (previous?.id === current?.id && previous?.report?.recipientId === recipient
      && recipients.some(person => person.id === this.reportRecipientId)) return;
    this.reportRecipientId = recipients.find(person => person.id === recipient)?.id
      ?? recipients.find(person => person.id === this.user?.sub)?.id ?? "";
  }

  reportMonth(period: string) {
    return monthFormat.format(new Date(period.slice(0, 7) + "-01T12:00:00"));
  }

  canRetryReport(report: AuditReport) {
    return report.status === "FAILED" || (report.status === "READY"
      && ["WAITING_LINK", "FAILED"].includes(report.telegramStatus));
  }

  reportIssue(report: AuditReport) {
    return report.error ? errors[report.error] || "" : "";
  }

  async finalizeAudit(audit: MonthlyAudit) {
    if (!this.manager || !audit.reportCanFinalize || audit.report || !this.reportRecipientId) return;
    await this.updateReport(audit, "finalize", "Аудит завершён. PDF поставлен в очередь.");
  }

  async retryAuditReport(audit: MonthlyAudit) {
    if (!this.manager || !audit.report || !this.canRetryReport(audit.report) || !this.reportRecipientId) return;
    await this.updateReport(audit, "report/retry", "Отчёт поставлен в очередь повторно.");
  }

  private async updateReport(audit: MonthlyAudit, action: "finalize" | "report/retry", message: string) {
    await this.perform(async () => {
      let report: AuditReport;
      try {
        report = await firstValueFrom(this.http.post<AuditReport>(api + `/audits/${audit.id}/${action}`, {
          recipientId: this.reportRecipientId,
        }));
      } catch (error) {
        if (error instanceof HttpErrorResponse && error.status === 409) await this.reload();
        throw error;
      }
      this.audit.update(current => current.audit?.id === audit.id
        ? { ...current, audit: { ...current.audit, report, reportCanFinalize: false } }
        : current);
    }, message);
  }

  async downloadAuditReport(audit: MonthlyAudit) {
    if (!this.manager || audit.report?.status !== "READY") return;
    await this.download(`/audits/${audit.id}/report`, `questcontrol-audit-${audit.month.slice(0, 7)}.pdf`);
  }

  openAiSettings() {
    if (!this.manager) return;
    this.tab = "settings";
    if (!this.aiSettings()) void this.loadAiSettings();
  }

  async loadAiSettings() {
    if (!this.manager || this.aiSettingsLoading() || this.aiSettingsSaving()) return;
    this.aiSettingsLoading.set(true);
    this.aiSettingsError.set("");
    this.aiSettingsNotice.set("");
    try {
      this.applyAiSettings(await firstValueFrom(this.http.get<AiSettings>(aiSettingsApi)));
    } catch (error) {
      this.aiSettings.set(null);
      this.reportAiSettingsError(error, "Не удалось загрузить настройки ИИ.");
    } finally {
      this.aiSettingsLoading.set(false);
    }
  }

  unavailableAiModel(settings: AiSettings, operation: AiOperation) {
    const selected = this.aiModelSelection[operation];
    return selected !== null && !settings.models[operation].models.includes(selected) ? selected : null;
  }

  canSaveAiSettings(settings: AiSettings) {
    return settings.configured && !this.aiSettingsLoading() && !this.aiSettingsSaving()
      && this.aiOperations.every(({ key }) => !this.unavailableAiModel(settings, key))
      && this.aiOperations.some(({ key }) => this.aiModelSelection[key] !== settings.selection[key]);
  }

  async saveAiSettings() {
    const settings = this.aiSettings();
    if (!this.manager || !settings || !this.canSaveAiSettings(settings)) return;
    this.aiSettingsSaving.set(true);
    this.aiSettingsError.set("");
    this.aiSettingsNotice.set("");
    try {
      const updated = await firstValueFrom(this.http.put<AiSettings>(aiSettingsApi, { ...this.aiModelSelection }));
      this.applyAiSettings(updated);
      this.aiSettingsNotice.set("Модели ИИ сохранены.");
    } catch (error) {
      this.reportAiSettingsError(error, "Не удалось сохранить настройки ИИ.");
    } finally {
      this.aiSettingsSaving.set(false);
    }
  }

  private applyAiSettings(settings: AiSettings) {
    this.aiModelSelection = { ...settings.selection };
    this.aiSettings.set(settings);
  }

  private reportAiSettingsError(value: unknown, fallback: string) {
    const code = value instanceof HttpErrorResponse ? value.error?.error : null;
    this.aiSettingsError.set(errors[code] || fallback);
  }

  label(value: string) { return statusLabels[value] || value; }
  message(value: string) { return errors[value] || value; }

  assignedName(id: string | null) {
    return this.assignees().find(person => person.id === id)?.displayName || "";
  }

  schedule(requirement: Requirement) {
    switch (requirement.scheduleKind) {
      case "INTERVAL": return requirement.intervalMonths ? `Интервал в месяцах · ${requirement.intervalMonths}` : "Интервал не указан";
      case "FIXED": return [requirement.fixedWindowStart, requirement.fixedDate].filter(Boolean).join(" → ") || "Фиксированный срок";
      case "MONTHLY": return "Ежемесячно";
      case "WEEKLY": return `Еженедельно · ${this.weeklyDays[(requirement.weeklyDueDay ?? defaultWeeklyDueDay) - 1].toLowerCase()}`;
    }
  }

  getDrafts(versionId: string) {
    return this.requirements().filter(item => item.versionId === versionId && item.status === "DRAFT");
  }

  openCheck(check: Check) {
    if (this.selected()?.id === check.id) return;
    this.phoneSelection++;
    this.rememberCheckDraft();
    this.selected.set(check);
    this.capturedEvidence.set(null);
    const saved = this.checkDrafts.get(check.id);
    this.checkedOn = saved?.checkedOn ?? today();
    this.evidence = this.reconcileEvidence(check, saved?.evidence ?? [], saved?.qrTarget ?? null);
    this.reviewComment = saved?.reviewComment ?? "";
  }

  async followPhoneCheck(checkId: string | null) {
    const selection = ++this.phoneSelection;
    if (checkId === this.selected()?.id) return;
    if (!checkId) {
      this.rememberCheckDraft();
      this.selected.set(null);
      this.capturedEvidence.set(null);
      return;
    }

    let check = this.audit().checks.find(item => item.id === checkId);
    if (!check) {
      await this.reload();
      if (selection !== this.phoneSelection) return;
      check = this.audit().checks.find(item => item.id === checkId);
    }
    if (!check) return;
    if (!this.matchesZone(check.requirement)) {
      this.zoneId.set("");
      void this.router.navigate([], {
        relativeTo: this.route, queryParams: { zoneId: null, check: null },
        queryParamsHandling: "merge", replaceUrl: true,
      });
    }
    this.openCheck(check);
  }

  private rememberCheckDraft() {
    const check = this.selected();
    if (check && (this.canSubmit(check) || check.status === "UNDER_REVIEW")) {
      this.checkDrafts.set(check.id, {
        checkedOn: this.checkedOn, evidence: this.evidence, reviewComment: this.reviewComment, qrTarget: this.qrTarget(check),
      });
    }
  }

  private qrTarget(check: Check) {
    return check.requirement.expectedAssetId ?? check.requirement.expectedQrCode?.trim().toLowerCase() ?? null;
  }

  private reconcileEvidence(check: Check, entries: EvidenceDraft[], previousQrTarget: string | null) {
    const qrTarget = this.qrTarget(check);
    return check.requirement.evidenceTypes.filter(type => type !== "PHOTO").map(type => {
      const entry = entries.find(item => item.type === type);
      if (type === "QR" && qrTarget && qrTarget !== previousQrTarget && entry?.value
        && entry.value.trim().toLowerCase() !== check.requirement.expectedQrCode?.trim().toLowerCase()) return { type };
      return entry ?? { type };
    });
  }

  captureKey(check: Check) {
    return `${check.id}/${check.requirement.evidenceTypes.join(",")}/${this.qrTarget(check) ?? ""}`;
  }

  canSubmit(check: Check) {
    return ["OPEN", "REWORK", "NONCOMPLIANT"].includes(check.status) && today() >= check.opensOn;
  }

  supportsPhoneCapture(check: Check) {
    return check.requirement.evidenceTypes.some(type => type === "PHOTO" || type === "QR" || type === "FILE");
  }

  updateCaptureItems(state: { checkId: string; items: CaptureItem[] }, captureKey: string) {
    const check = this.selected();
    if (check?.id === state.checkId && this.captureKey(check) === captureKey) {
      this.capturedEvidence.set({ ...state, items: state.items.filter(item => check.requirement.evidenceTypes.includes(item.type)) });
    }
  }

  captureItem(checkId: string, type: EvidenceType) {
    const captured = this.capturedEvidence();
    return captured?.checkId === checkId ? captured.items.find(item => item.type === type) : undefined;
  }

  minimumPhotos(check: Check) {
    return check.requirement.evidenceTypes.includes("PHOTO") ? check.requirement.minPhotos ?? 1 : 0;
  }

  photoNumber(submission: Submission, id: string) {
    return submission.evidence.filter(item => item.type === "PHOTO").findIndex(item => item.id === id) + 1;
  }

  private attachedPhotos(check: Check) {
    const captured = this.capturedEvidence();
    return this.minimumPhotos(check) && captured?.checkId === check.id
      ? captured.items.filter(item => item.type === "PHOTO") : [];
  }

  hasRequiredPhotos(check: Check) { return this.attachedPhotos(check).length >= this.minimumPhotos(check); }

  file(event: Event) {
    return (event.target as HTMLInputElement).files?.[0] || null;
  }

  async submitEvidence(check: Check) {
    if (!this.canSubmit(check) || this.capturePanel()?.working()) return;
    const checkedOn = this.checkedOn;
    const photos = this.attachedPhotos(check);
    if (photos.length < this.minimumPhotos(check)) {
      this.error.set(errors["MORE_PHOTOS_REQUIRED"]);
      return;
    }
    const entries = this.evidence.map(item => ({ ...item, captured: this.captureItem(check.id, item.type) }));
    const total = entries.reduce((size, item) => size + (item.file?.size || 0), 0);
    if (total > 6 * 1024 * 1024) { this.error.set("Размер файла должен быть до 6 МБ."); return; }
    if (entries.some(item => !(item.value?.trim() || item.file || item.captured))) {
      this.error.set("Заполните все обязательные поля и приложите доказательства.");
      return;
    }
    await this.perform(async () => {
      const evidence = await Promise.all(entries.map(async ({ type, file, value, captured }) => {
        if (file) return { type, ...await encode(file) };
        if (value?.trim()) return { type, value: value.trim() };
        return { type, captureEvidenceId: captured?.id };
      }));
      evidence.push(...photos.map(photo => ({ type: photo.type, captureEvidenceId: photo.id })));
      try {
        await firstValueFrom(this.http.post(api + `/checks/${check.id}/submit`, { checkedOn, evidence }));
      } catch (error) {
        if (error instanceof HttpErrorResponse
          && ["CHECK_EVIDENCE_CHANGED", "REQUIRED_EVIDENCE_MISSING", "MORE_PHOTOS_REQUIRED", "QR_ASSET_MISMATCH"].includes(error.error?.error)) {
          await this.reload();
        }
        throw error;
      }
      this.checkDrafts.delete(check.id);
      if (this.selected()?.id === check.id) {
        this.capturedEvidence.set(null);
        this.evidence = this.reconcileEvidence(check, [], null);
      }
    }, "Доказательства отправлены.");
  }

  async review(check: Check, accept: boolean) {
    if (!accept && !this.reviewComment.trim()) { this.error.set("Укажите, что надо доработать."); return; }
    await this.perform(() => firstValueFrom(this.http.post(api + `/checks/${check.id}/review`, {
      accept, comment: this.reviewComment.trim() || undefined,
    })), accept ? "Проверка принята." : "Проверка возвращена на доработку.");
  }

  async openPhotoReview(check: Check) {
    const submission = check.submissions[0];
    if (!this.manager || !check.canOverridePhotoVerdict || !submission || this.busy()) return;
    const photos = submission.evidence.filter(item => item.type === "PHOTO");
    if (!photos.length) return;
    this.clearPhotoReview();
    this.error.set("");
    const review = { check, submissionId: submission.id, photos };
    this.photoReview.set(review);
    try {
      const blobs = await Promise.all(photos.map(photo => firstValueFrom(this.http.get(
        api + `/evidence/${photo.id}/file`, { responseType: "blob" },
      ).pipe(timeout(15000)))));
      if (this.photoReview() !== review) return;
      this.photoReviewUrls.set(Object.fromEntries(photos.map((photo, index) => [
        photo.id, URL.createObjectURL(new Blob([blobs[index]], { type: photo.mimeType })),
      ])));
    } catch {
      if (this.photoReview() === review) this.photoReviewLoadError.set(true);
    }
  }

  markReviewPhotoLoaded(id: string) {
    this.loadedReviewPhotos.update(ids => ids.includes(id) ? ids : [...ids, id]);
  }

  cancelPhotoReview(event?: Event) {
    event?.preventDefault();
    if (this.busy()) return;
    this.clearPhotoReview();
    this.error.set("");
  }

  private clearPhotoReview() {
    this.photoReview.set(null);
    Object.values(this.photoReviewUrls()).forEach(url => URL.revokeObjectURL(url));
    this.photoReviewUrls.set({});
    this.loadedReviewPhotos.set([]);
    this.photoReviewLoadError.set(false);
    this.photoReviewComment = "";
  }

  async confirmPhotoReview(review: PhotoReview) {
    if (this.photoReview() !== review || !this.photoReviewIsCurrent() || this.photoReviewLoadError()
      || this.loadedReviewPhotos().length !== review.photos.length) return;
    await this.perform(async () => {
      try {
        await firstValueFrom(this.http.post(api + `/checks/${review.check.id}/review`, {
          accept: true, photoOverrideSubmissionId: review.submissionId, comment: this.photoReviewComment.trim() || undefined,
        }));
      } catch (error) {
        if (error instanceof HttpErrorResponse && error.status === 409) await this.reload();
        throw error;
      }
      this.clearPhotoReview();
    }, "Выполнение подтверждено администратором.");
  }

  readonly uploadOpen = signal(false);
  readonly aiRequirementOpen = signal(false);

  openUpload() {
    this.error.set("");
    this.uploadOpen.set(true);
  }

  openAiRequirement() {
    this.error.set("");
    this.aiRequirementOpen.set(true);
  }

  async uploadDocument() {
    const file = this.documentFile;
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) { this.error.set("Загрузите документ размером до 6 МБ."); return; }
    await this.perform(async () => {
      const upload = await encode(file);
      if (this.documentId) {
        await firstValueFrom(this.http.post(api + `/documents/${this.documentId}/versions`, upload));
      } else {
        await firstValueFrom(this.http.post(api + "/documents", {
          ...upload, locationId: this.locationId, title: this.documentTitle.trim(), kind: this.documentKind,
        }));
      }
      this.closeUpload();
      this.documentTitle = "";
      this.documentId = "";
    }, "Документ добавлен в очередь обработки.");
  }

  closeUpload() {
    this.uploadOpen.set(false);
    this.documentFile = null;
  }

  async compareVersion(version: Version) {
    if (this.changes()?.versionId === version.id) { this.changes.set(null); return; }
    await this.perform(async () => {
      const result = await firstValueFrom(this.http.get<VersionChanges>(api + `/versions/${version.id}/changes`));
      this.changes.set({ versionId: version.id, result });
    }, "", false);
  }

  async retryVersion(version: Version) {
    await this.perform(() => firstValueFrom(this.http.post(api + `/versions/${version.id}/extract`, {})), "Обработка поставлена в очередь.");
  }

  async activateVersion(version: Version) {
    const requirementIds = this.getDrafts(version.id).filter(item => !this.skippedDrafts[item.id]).map(item => item.id);
    if (!requirementIds.length) return;
    await this.perform(() => firstValueFrom(this.http.post(api + `/versions/${version.id}/activate`, { requirementIds })), "Версия и выбранные требования утверждены.");
  }

  openRequirements() {
    this.tab = "requirements";
    if (!this.busy() && !this.loading()) void this.reload();
  }

  editRequirement(requirement?: Requirement) {
    const form = requirement ?? { ...blankRequirement(), zoneId: this.selectedZoneForNewRequirement() };
    this.error.set("");
    this.edited.set({ ...form, evidenceTypes: [...form.evidenceTypes], minPhotos: form.minPhotos ?? 1,
      weeklyDueDay: form.weeklyDueDay ?? defaultWeeklyDueDay });
    this.reminderDays = (form.reminderOffsetsDays || []).join(", ");
    this.photoCriteria = (form.photoCriteria || []).join("\n");
  }

  closeRequirementEditor(event?: Event) {
    event?.preventDefault();
    if (this.busy()) return;
    this.edited.set(null);
    this.error.set("");
  }

  confirmRequirementDeletion(requirement: Requirement) {
    if (!requirement.id || this.busy()) return;
    this.error.set("");
    this.deletionTarget.set(this.requirements().find(item => item.id === requirement.id) ?? requirement);
  }

  cancelRequirementDeletion(event?: Event) {
    event?.preventDefault();
    if (this.busy()) return;
    this.deletionTarget.set(null);
    this.error.set("");
  }

  async deleteRequirement(requirement: Requirement) {
    if (this.deletionTarget()?.id !== requirement.id) return;
    await this.perform(async () => {
      await firstValueFrom(this.http.delete(api + `/requirements/${requirement.id}`));
      this.requirements.update(items => items.filter(item => item.id !== requirement.id));
      delete this.skippedDrafts[requirement.id];
      if (this.selected()?.requirementId === requirement.id) this.selected.set(null);
      if (this.edited()?.id === requirement.id) this.edited.set(null);
      this.deletionTarget.set(null);
    }, "Требование удалено из аудитов.");
  }

  private setDialogOpen(dialog: HTMLDialogElement | undefined, open: boolean) {
    if (!dialog || dialog.open === open) return;
    if (open) dialog.showModal();
    else dialog.close();
  }

  toggleEvidence(form: Requirement, type: EvidenceType) {
    form.evidenceTypes = form.evidenceTypes.includes(type)
      ? form.evidenceTypes.filter(value => value !== type) : [...form.evidenceTypes, type];
  }

  async draftRequirement() {
    const description = this.aiDescription.trim();
    if (!description) return;
    await this.perform(async () => {
      const result = await firstValueFrom(this.http.post<{ requirement: Partial<Requirement> }>(api + "/requirements/draft", {
        locationId: this.locationId, description,
      }));
      this.aiRequirementOpen.set(false);
      this.editRequirement({
        ...blankRequirement(), zoneId: this.selectedZoneForNewRequirement(), ...result.requirement, status: "DRAFT",
      });
    }, "Агент подготовил черновик. Проверьте его перед сохранением.", false);
  }

  async saveRequirement(form: Requirement) {
    if (!form.evidenceTypes.length) { this.error.set("Выберите хотя бы один вид доказательства."); return; }
    const minPhotos = form.minPhotos ?? 0;
    if (form.evidenceTypes.includes("PHOTO") && (!Number.isInteger(minPhotos) || minPhotos < 1 || minPhotos > maxAuditPhotos)) {
      this.error.set(`Укажите целое число фотографий от 1 до ${maxAuditPhotos}.`);
      return;
    }
    const reminderOffsetsDays = this.reminderDays.split(/[,\s]+/).filter(Boolean).map(Number);
    if (reminderOffsetsDays.some(days => !Number.isInteger(days) || days < 1 || days > 90)) {
      this.error.set("Предварительные напоминания задаются целыми днями от 1 до 90.");
      return;
    }
    const { id, ...fields } = form;
    const payload = {
      ...fields, reminderOffsetsDays,
      photoCriteria: this.photoCriteria.split("\n").map(value => value.trim()).filter(Boolean),
      intervalMonths: form.scheduleKind === "INTERVAL" || form.scheduleKind === "FIXED" ? form.intervalMonths : null,
      weeklyDueDay: form.scheduleKind === "WEEKLY" ? form.weeklyDueDay ?? defaultWeeklyDueDay : undefined,
      fixedDate: form.scheduleKind === "FIXED" ? form.fixedDate || null : null,
      fixedWindowStart: form.scheduleKind === "FIXED" ? form.fixedWindowStart || null : null,
      lastCheckedOn: form.lastCheckedOn || null, baselineEvidence: form.baselineEvidence || null,
      assigneeId: form.assigneeId || null, escalationUserId: form.escalationUserId || null,
      expectedQrCode: form.expectedQrCode || null,
      zoneId: form.zoneId || null,
    };
    await this.perform(async () => {
      if (id) await firstValueFrom(this.http.patch(api + `/requirements/${id}`, payload));
      else await firstValueFrom(this.http.post(api + "/requirements", { ...payload, locationId: this.locationId }));
      this.edited.set(null);
    }, "Требование сохранено.");
  }

  async download(path: string, name: string) {
    try {
      const blob = await firstValueFrom(this.http.get(api + path, { responseType: "blob" }));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      this.report(error);
    }
  }

  private async perform(action: () => Promise<unknown>, message: string, refresh = true) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set("");
    this.notice.set("");
    try {
      await action();
      if (refresh) await this.reload();
      this.notice.set(message);
    } catch (error) {
      this.report(error);
    } finally {
      this.busy.set(false);
    }
  }

  private report(value: unknown) {
    const body = value instanceof HttpErrorResponse ? value.error : null;
    this.error.set(errors[body?.error] || (typeof body?.message === "string" ? body.message : "Не удалось выполнить действие. Проверьте заполнение полей и повторите."));
  }
}
