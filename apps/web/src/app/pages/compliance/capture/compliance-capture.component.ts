import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { QrScannerComponent } from "../../../shared/qr-scanner.component";

type CaptureType = "PHOTO" | "QR" | "FILE";
type CaptureItem = { id: string; type: CaptureType; filename: string | null };
type PhotoFeedback = { verdict: string | null; explanation: string | null };
type Capture = {
  checkId?: string | null;
  pairRevision?: number;
  canAdvance?: boolean;
  checkStatus?: string | null;
  photoFeedback?: PhotoFeedback[];
  title: string | null;
  locationName: string;
  photoCriteria: string[];
  evidenceTypes: CaptureType[];
  items: CaptureItem[];
  expiresAt: string;
};
type DisplayedCapture = Capture & { revision: number };
type Evidence = { type: "PHOTO" | "FILE"; file: File } | { type: "QR"; value: string };
type Failure = { type: CaptureType; message: string; retry: Evidence | null };
type CaptureAction = "read" | "upload" | "next";

const endpoint = "/api/compliance/capture";
const maxFileBytes = 6 * 1024 * 1024;
const supportedPhotoTypes = ["image/jpeg", "image/png", "image/webp"];
const evidenceNames: Record<CaptureType, string> = {
  PHOTO: "Фото", QR: "QR-код", FILE: "Файл или протокол",
};
const photoVerdicts: Record<string, string> = {
  ACCEPTED: "Фото принято", REWORK: "Фото на доработку", NONCOMPLIANT: "Фото не соответствует требованиям",
};
const messages: Record<string, string> = {
  CAPTURE_EVIDENCE_NOT_REQUIRED: "Для этой проверки больше не требуется это доказательство.",
  EVIDENCE_FILES_TOO_LARGE: "Общий размер фото и файлов для проверки должен быть до 6 МБ.",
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

async function loadPhoto(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap) return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
      image.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function preparePhoto(file: File): Promise<File> {
  if (supportedPhotoTypes.includes(file.type) && file.size <= maxFileBytes) return file;
  try {
    const image = await loadPhoto(file);
    try {
      const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Image canvas unavailable");
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
      if (!jpeg) throw new Error("Image encoding failed");
      const basename = file.name.replace(/\.[^.]+$/, "").slice(0, 240) || "photo";
      return new File([jpeg], `${basename}.jpg`, { type: "image/jpeg" });
    } finally {
      image.release();
    }
  } catch {
    throw new CaptureRequestError(400, "UNSUPPORTED_EVIDENCE_PHOTO");
  }
}

function contentBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(new CaptureRequestError(400, "INVALID_FILE_CONTENT"));
    reader.readAsDataURL(file);
  });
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
  readonly photoNeedsWork = computed(() => this.capture()?.photoFeedback?.some(item =>
    item.verdict === "REWORK" || item.verdict === "NONCOMPLIANT",
  ) ?? false);
  readonly received = computed(() => this.capture()?.evidenceTypes.filter(type => this.receivedItem(type)).length || 0);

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
    const file = input.files?.[0];
    input.value = "";
    if (file) void this.send(revision, { type, file });
  }

  scan(revision: number, value: string) {
    void this.send(revision, { type: "QR", value });
  }

  replaceQr(revision: number) {
    if (this.capture()?.revision === revision) this.replacingQr.set(true);
  }

  retryUpload(revision: number, evidence: Evidence) {
    void this.send(revision, evidence);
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
        method: action === "read" ? "GET" : action === "upload" ? "PUT" : "POST", cache: "no-store", credentials: "omit",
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

  private async send(revision: number, evidence: Evidence) {
    const check = this.capture();
    if (!check || check.revision !== revision || !check.evidenceTypes.includes(evidence.type) || this.busy()) return;
    const request = new AbortController();
    this.uploadRequest = request;
    this.pending.set(evidence.type);
    this.failure.set(null);
    this.notice.set("");
    try {
      let photo: File | null = null;
      let payload: object;
      if (evidence.type === "QR") {
        payload = { type: "QR", value: evidence.value };
      } else {
        const file = evidence.type === "PHOTO" ? await preparePhoto(evidence.file) : evidence.file;
        if (!file.size || file.size > maxFileBytes) throw new CaptureRequestError(400, "INVALID_FILE_SIZE");
        const mimeType = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
        payload = { type: evidence.type, filename: file.name, mimeType, contentBase64: await contentBase64(file) };
        if (evidence.type === "PHOTO") photo = file;
      }
      if (this.uploadRequest !== request) return;
      const capture = await this.request(request, "upload", {
        ...payload, checkId: check.checkId, ...(check.pairRevision === undefined ? {} : { revision: check.pairRevision }),
      });
      if (this.uploadRequest !== request) return;
      // A GET started before the upload response may still contain an older set of proofs.
      this.stopPolling();
      this.setCapture(capture);
      void this.refresh();
      if (this.capture()?.revision !== revision) return;
      const photoItem = photo ? capture.items.find(item => item.type === "PHOTO") : null;
      if (photo && photoItem) this.setPreview(URL.createObjectURL(photo), photoItem.id);
      if (evidence.type === "QR") this.replacingQr.set(false);
    } catch (error) {
      if (this.uploadRequest !== request) return;
      if (this.expired(error)) {
        this.close();
      } else if (error instanceof CaptureRequestError && error.code === "CAPTURE_CHECK_CHANGED") {
        this.notice.set("На компьютере переключили проверку. Сделайте новое доказательство для открытой проверки.");
        this.stopPolling();
        void this.refresh();
      } else {
        const failure = error instanceof CaptureRequestError ? error : null;
        this.failure.set({
          type: evidence.type,
          message: (failure && messages[failure.code]) || "Не удалось отправить доказательство. Проверьте соединение и повторите.",
          retry: !failure || failure.status >= 500 || failure.status === 429 ? evidence : null,
        });
      }
    } finally {
      if (this.uploadRequest === request) {
        this.uploadRequest = undefined;
        this.pending.set(null);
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
