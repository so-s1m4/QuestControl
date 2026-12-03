import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { QrScannerComponent } from "../../../shared/qr-scanner.component";
import { AuditPhotoError, auditFileBase64, maxAuditPhotos, prepareAuditPhoto } from "../audit-photo-upload";

type CaptureType = "PHOTO" | "QR" | "FILE";
type CaptureItem = { id: string; type: CaptureType; filename: string | null };
type PhotoFeedback = { verdict: string | null; explanation: string | null; filename?: string | null };
type Capture = {
  checkId?: string | null;
  pairRevision?: number;
  canAdvance?: boolean;
  checkStatus?: string | null;
  photoFeedback?: PhotoFeedback[];
  photoCount?: number;
  photoReview?: PhotoFeedback | null;
  title: string | null;
  locationName: string;
  photoCriteria: string[];
  minPhotos?: number;
  evidenceTypes: CaptureType[];
  items: CaptureItem[];
  expiresAt: string;
};
type DisplayedCapture = Capture & { revision: number };
type Evidence = { type: "PHOTO"; file: File; uploadId: string } | { type: "FILE"; file: File } | { type: "QR"; value: string };
type Failure = { type: CaptureType; message: string; retry: Evidence[] | null };
type CaptureAction = "read" | "upload" | "remove" | "next";

const endpoint = "/api/compliance/capture";
const maxFileBytes = 6 * 1024 * 1024;
const evidenceNames: Record<CaptureType, string> = {
  PHOTO: "Фото", QR: "QR-код", FILE: "Файл или протокол",
};
const photoVerdicts: Record<string, string> = {
  ACCEPTED: "Фото принято", REWORK: "Фото на доработку", NONCOMPLIANT: "Фото не соответствует требованиям",
};
const messages: Record<string, string> = {
  CAPTURE_EVIDENCE_NOT_REQUIRED: "Для этой проверки больше не требуется это доказательство.",
  EVIDENCE_FILES_TOO_LARGE: "Снимки занимают слишком много места. Уберите лишние фотографии на компьютере.",
  TOO_MANY_PHOTOS: `В один пункт можно добавить до ${maxAuditPhotos} фотографий.`,
  INVALID_FILE_SIZE: "Размер файла должен быть до 6 МБ.",
  INVALID_FILE_CONTENT: "Файл не читается. Выберите другой файл или повторите съёмку.",
  UNSUPPORTED_EVIDENCE_PHOTO: "Сделайте новое фото или выберите JPEG, PNG или WebP.",
  INVALID_INVENTORY_QR: "На метке должен быть QR-код инвентаря QuestControl.",
  QR_ASSET_NOT_FOUND_IN_LOCATION: "Этот QR-код не относится к действующему инвентарю этой локации.",
  QR_ASSET_MISMATCH: "Отсканируйте QR-код устройства, указанного в задании.",
};

class CaptureRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

@Component({
  selector: "app-compliance-capture",
  imports: [QrScannerComponent],
  templateUrl: "./compliance-capture.component.html",
  styleUrl: "./compliance-capture.component.css",
})
export class ComplianceCaptureComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly destroy = inject(DestroyRef);
  private refreshRequest?: AbortController;
  private uploadRequest?: AbortController;
  private advanceRequest?: AbortController;
  private poll?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private token = "";
  private revision = 0;
  private previewItemId: string | null = null;
  private readonly onVisibilityChange = () => {
    if (document.hidden) this.stopPolling();
    else void this.refresh();
  };

  private readonly capture = signal<DisplayedCapture | null>(null);
  readonly displayed = computed(() => {
    const current = this.capture();
    return current ? [current] : [];
  });
  readonly status = signal<"loading" | "ready" | "expired" | "unavailable">("loading");
  readonly reconnecting = signal(false);
  readonly notice = signal("");
  readonly pending = signal<CaptureType | null>(null);
  readonly advancing = signal(false);
  readonly busy = computed(() => this.pending() !== null || this.advancing());
  readonly failure = signal<Failure | null>(null);
  readonly advanceError = signal("");
  readonly replacingQr = signal(false);
  readonly photoPreview = signal("");
  readonly evidenceNames = evidenceNames;
  readonly photoVerdicts = photoVerdicts;
  readonly photoNeedsWork = computed(() => {
    const capture = this.capture();
    const feedback = capture?.photoReview ? [capture.photoReview] : capture?.photoFeedback ?? [];
    return feedback.some(item => item.verdict === "REWORK" || item.verdict === "NONCOMPLIANT");
  });
  readonly maxPhotos = maxAuditPhotos;
  readonly photos = computed(() => this.capture()?.items.filter(item => item.type === "PHOTO") ?? []);
  readonly received = computed(() => {
    const current = this.capture();
    if (!current) return 0;
    return current.evidenceTypes.filter(type => type === "PHOTO"
      ? this.photos().length >= (current.minPhotos ?? 1) : this.receivedItem(type)).length;
  });

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe(token => this.open(token || ""));
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.destroy.onDestroy(() => {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      this.clear();
    });
  }

  receivedItem(type: CaptureType) {
    return this.capture()?.items.find(item => item.type === type);
  }

  retryConnection() {
    void this.refresh();
  }

  chooseFile(revision: number, type: "PHOTO" | "FILE", event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    if (type === "PHOTO") {
      if (files.length + this.photos().length > this.maxPhotos) {
        this.failure.set({ type, message: messages["TOO_MANY_PHOTOS"], retry: null });
        return;
      }
      void this.send(revision, files.map(file => ({ type, file, uploadId: crypto.randomUUID() })));
    } else {
      void this.send(revision, [{ type, file: files[0] }]);
    }
  }

  scan(revision: number, value: string) {
    void this.send(revision, [{ type: "QR", value }]);
  }

  replaceQr(revision: number) {
    if (this.capture()?.revision === revision) this.replacingQr.set(true);
  }

  retryUpload(revision: number, evidence: Evidence[]) {
    void this.send(revision, evidence);
  }

  async removePhoto(revision: number, photoId: string) {
    const check = this.capture();
    if (!check || check.revision !== revision || this.busy()) return;
    const request = new AbortController();
    this.uploadRequest = request;
    this.pending.set("PHOTO");
    this.failure.set(null);
    this.stopPolling();
    try {
      const updated = await this.request(request, "remove", {
        photoId, checkId: check.checkId, ...(check.pairRevision === undefined ? {} : { revision: check.pairRevision }),
      });
      if (this.uploadRequest === request) this.setCapture(updated);
    } catch (error) {
      if (this.uploadRequest !== request) return;
      if (this.expired(error)) this.close();
      else if (error instanceof CaptureRequestError && error.status === 409) {
        this.notice.set("Проверка или список фотографий уже изменились.");
      } else {
        this.failure.set({ type: "PHOTO", message: "Не удалось убрать фотографию. Попробуйте снова.", retry: null });
      }
    } finally {
      if (this.uploadRequest === request) {
        this.uploadRequest = undefined;
        this.pending.set(null);
        void this.refresh();
      }
    }
  }

  async next(revision: number) {
    const current = this.capture();
    if (!current || current.revision !== revision || current.pairRevision === undefined || !current.canAdvance || this.busy()) return;
    const request = new AbortController();
    this.advanceRequest = request;
    this.advancing.set(true);
    this.advanceError.set("");
    this.notice.set("");
    this.stopPolling();
    try {
      const capture = await this.request(request, "next", { checkId: current.checkId ?? null, revision: current.pairRevision });
      if (this.advanceRequest === request) this.setCapture(capture);
    } catch (error) {
      if (this.advanceRequest !== request) return;
      if (this.expired(error)) this.close();
      else if (error instanceof CaptureRequestError && error.code === "CAPTURE_CHECK_CHANGED") {
        this.notice.set("Выбранная проверка уже изменилась.");
      } else {
        this.advanceError.set("Не удалось открыть следующий пункт. Проверьте соединение и повторите.");
      }
    } finally {
      if (this.advanceRequest === request) {
        this.advanceRequest = undefined;
        this.advancing.set(false);
        void this.refresh();
      }
    }
  }

  private async request(controller: AbortController, action: CaptureAction, payload?: object): Promise<Capture> {
    const deadline = setTimeout(() => controller.abort(), action === "upload" ? 45_000 : 8000);
    try {
      const response = await fetch(action === "next" ? endpoint + "/next" : endpoint, {
        method: { read: "GET", upload: "PUT", remove: "DELETE", next: "POST" }[action], cache: "no-store", credentials: "omit",
        referrerPolicy: "no-referrer", redirect: "error", signal: controller.signal,
        headers: { Authorization: `Capture ${this.token}`, ...(payload ? { "Content-Type": "application/json" } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new CaptureRequestError(response.status, body?.error || "");
      }
      return await response.json();
    } finally {
      clearTimeout(deadline);
    }
  }

  private open(token: string) {
    this.clear();
    this.token = token;
    this.capture.set(null);
    this.pending.set(null);
    this.failure.set(null);
    this.advanceError.set("");
    this.replacingQr.set(false);
    this.reconnecting.set(false);
    this.notice.set("");
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      this.status.set("expired");
      return;
    }
    this.status.set("loading");
    void this.refresh();
  }

  private async refresh() {
    if (!this.token || this.status() === "expired" || this.refreshRequest || this.advanceRequest) return;
    clearTimeout(this.poll);
    const request = new AbortController();
    this.refreshRequest = request;
    try {
      const capture = await this.request(request, "read");
      if (this.refreshRequest === request) this.setCapture(capture);
    } catch (error) {
      if (this.refreshRequest !== request) return;
      if (this.expired(error)) this.close();
      else if (this.capture()) this.reconnecting.set(true);
      else this.status.set("unavailable");
    } finally {
      if (this.refreshRequest === request) {
        this.refreshRequest = undefined;
        if (!document.hidden) this.poll = setTimeout(() => void this.refresh(), 2000);
      }
    }
  }

  private async send(revision: number, evidence: Evidence[]) {
    const check = this.capture();
    const type = evidence[0]?.type;
    if (!check || check.revision !== revision || !type || !check.evidenceTypes.includes(type) || this.busy()) return;
    const request = new AbortController();
    this.uploadRequest = request;
    this.pending.set(type);
    this.failure.set(null);
    this.notice.set("");
    this.stopPolling();
    let index = 0;
    try {
      for (; index < evidence.length; index++) {
        const item = evidence[index];
        let photo: File | null = null;
        let payload: object;
        if (item.type === "QR") {
          payload = { type: item.type, value: item.value };
        } else {
          const file = item.type === "PHOTO" ? await prepareAuditPhoto(item.file) : item.file;
          if (!file.size || file.size > maxFileBytes) throw new CaptureRequestError(400, "INVALID_FILE_SIZE");
          const mimeType = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
          payload = { type: item.type, filename: file.name, mimeType, contentBase64: await auditFileBase64(file) };
          if (item.type === "PHOTO") {
            photo = file;
            payload = { ...payload, uploadId: item.uploadId };
          }
        }
        if (this.uploadRequest !== request) return;
        const capture = await this.request(request, "upload", {
          ...payload, checkId: check.checkId, ...(check.pairRevision === undefined ? {} : { revision: check.pairRevision }),
        });
        if (this.uploadRequest !== request) return;
        this.setCapture(capture);
        if (this.capture()?.revision !== revision) return;
        if (photo && item.type === "PHOTO") this.setPreview(URL.createObjectURL(photo), item.uploadId);
      }
      if (type === "QR") this.replacingQr.set(false);
    } catch (error) {
      if (this.uploadRequest !== request) return;
      if (this.expired(error)) {
        this.close();
      } else if (error instanceof CaptureRequestError && error.code === "CAPTURE_CHECK_CHANGED") {
        this.notice.set("На компьютере переключили проверку. Добавьте доказательство для открытой проверки.");
      } else {
        const failure = error instanceof CaptureRequestError ? error : null;
        const message = error instanceof AuditPhotoError ? error.message
          : (failure && messages[failure.code]) || "Не удалось отправить доказательство. Проверьте соединение и повторите.";
        this.failure.set({
          type, message,
          retry: !(error instanceof AuditPhotoError) && (!failure || failure.status >= 500 || failure.status === 429)
            ? evidence.slice(index) : null,
        });
      }
    } finally {
      if (this.uploadRequest === request) {
        this.uploadRequest = undefined;
        this.pending.set(null);
        void this.refresh();
      }
    }
  }

  private setCapture(capture: Capture) {
    const current = this.capture();
    if (current?.pairRevision !== undefined && capture.pairRevision !== undefined && capture.pairRevision < current.pairRevision) return;
    clearTimeout(this.expiry);
    const remaining = new Date(capture.expiresAt).getTime() - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.close();
      return;
    }
    const selectionChanged = !current || current.checkId !== capture.checkId || current.pairRevision !== capture.pairRevision;
    const switched = selectionChanged
      || Boolean(current.evidenceTypes.length) !== Boolean(capture.evidenceTypes.length);
    if (switched) {
      if (selectionChanged && this.pending()) this.notice.set("На компьютере переключили проверку. Для новой проверки добавьте своё доказательство.");
      this.abortUpload();
      this.failure.set(null);
      this.advanceError.set("");
      this.replacingQr.set(false);
      this.setPreview("");
    } else if (this.previewItemId && !capture.items.some(item => item.id === this.previewItemId)) {
      this.setPreview("");
    }
    this.capture.set({ ...capture, revision: switched ? ++this.revision : current.revision });
    this.reconnecting.set(false);
    this.status.set("ready");
    this.expiry = setTimeout(() => this.close(), remaining);
  }

  private expired(error: unknown) {
    return error instanceof CaptureRequestError && [401, 403, 404, 410].includes(error.status);
  }

  private close() {
    this.clear();
    this.capture.set(null);
    this.pending.set(null);
    this.failure.set(null);
    this.status.set("expired");
  }

  private setPreview(url: string, itemId: string | null = null) {
    const previous = this.photoPreview();
    if (previous) URL.revokeObjectURL(previous);
    this.previewItemId = itemId;
    this.photoPreview.set(url);
  }

  private clear() {
    this.stopPolling();
    this.abortUpload();
    this.advanceRequest?.abort();
    this.advanceRequest = undefined;
    this.advancing.set(false);
    clearTimeout(this.expiry);
    this.setPreview("");
  }

  private stopPolling() {
    clearTimeout(this.poll);
    const request = this.refreshRequest;
    this.refreshRequest = undefined;
    request?.abort();
  }

  private abortUpload() {
    const request = this.uploadRequest;
    this.uploadRequest = undefined;
    request?.abort();
    this.pending.set(null);
  }
}
