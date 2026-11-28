import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { QrScannerComponent } from "../../../shared/qr-scanner.component";

type CaptureType = "PHOTO" | "QR" | "FILE";
type CaptureItem = { id: string; type: CaptureType; filename: string | null };
type Capture = {
  title: string;
  locationName: string;
  photoCriteria: string[];
  evidenceTypes: CaptureType[];
  items: CaptureItem[];
  expiresAt: string;
};
type Evidence = { type: "PHOTO" | "FILE"; file: File } | { type: "QR"; value: string };
type Failure = { type: CaptureType; message: string; retry: Evidence | null };

const endpoint = "/api/compliance/capture";
const maxFileBytes = 6 * 1024 * 1024;
const supportedPhotoTypes = ["image/jpeg", "image/png", "image/webp"];
const evidenceNames: Record<CaptureType, string> = {
  PHOTO: "Фото", QR: "QR-код", FILE: "Файл или протокол",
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
  private controller?: AbortController;
  private expiry?: ReturnType<typeof setTimeout>;
  private token = "";

  readonly capture = signal<Capture | null>(null);
  readonly status = signal<"loading" | "ready" | "expired" | "unavailable">("loading");
  readonly pending = signal<CaptureType | null>(null);
  readonly failure = signal<Failure | null>(null);
  readonly replacingQr = signal(false);
  readonly photoPreview = signal("");
  readonly evidenceNames = evidenceNames;
  readonly received = computed(() => this.capture()?.evidenceTypes.filter(type => this.receivedItem(type)).length || 0);

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe(token => void this.open(token || ""));
    this.destroy.onDestroy(() => this.clear());
  }

  receivedItem(type: CaptureType) {
    return this.capture()?.items.find(item => item.type === type);
  }

  retryConnection() {
    void this.open(this.token);
  }

  chooseFile(type: "PHOTO" | "FILE", event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void this.send({ type, file });
  }

  scan(value: string) {
    void this.send({ type: "QR", value });
  }

  retryUpload(evidence: Evidence) {
    void this.send(evidence);
  }

  private async request(token: string, signal: AbortSignal, payload?: object): Promise<Capture> {
    const response = await fetch(endpoint, {
      method: payload ? "PUT" : "GET", cache: "no-store", credentials: "omit",
      referrerPolicy: "no-referrer", redirect: "error", signal,
      headers: { Authorization: `Capture ${token}`, ...(payload ? { "Content-Type": "application/json" } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new CaptureRequestError(response.status, body?.error || "");
    }
    return response.json();
  }

  private async open(token: string) {
    this.clear();
    this.token = token;
    this.capture.set(null);
    this.pending.set(null);
    this.failure.set(null);
    this.replacingQr.set(false);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      this.status.set("expired");
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.status.set("loading");
    try {
      const capture = await this.request(token, controller.signal);
      if (!controller.signal.aborted) this.setCapture(capture);
    } catch (error) {
      if (!controller.signal.aborted) this.status.set(this.expired(error) ? "expired" : "unavailable");
    }
  }

  private async send(evidence: Evidence) {
    const controller = this.controller;
    if (!controller || this.status() !== "ready" || this.pending()) return;
    this.pending.set(evidence.type);
    this.failure.set(null);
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
      if (controller.signal.aborted) return;
      const capture = await this.request(this.token, controller.signal, payload);
      if (controller.signal.aborted) return;
      if (!this.setCapture(capture)) return;
      if (photo) this.setPreview(URL.createObjectURL(photo));
      if (evidence.type === "QR") this.replacingQr.set(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (this.expired(error)) {
        this.close();
      } else {
        const failure = error instanceof CaptureRequestError ? error : null;
        this.failure.set({
          type: evidence.type,
          message: (failure && messages[failure.code]) || "Не удалось отправить доказательство. Проверьте соединение и повторите.",
          retry: !failure || failure.status >= 500 || failure.status === 429 ? evidence : null,
        });
      }
    } finally {
      if (!controller.signal.aborted) this.pending.set(null);
    }
  }

  private setCapture(capture: Capture): boolean {
    clearTimeout(this.expiry);
    const remaining = new Date(capture.expiresAt).getTime() - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.close();
      return false;
    }
    this.capture.set(capture);
    this.status.set("ready");
    this.expiry = setTimeout(() => this.close(), remaining);
    return true;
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

  private setPreview(url: string) {
    const previous = this.photoPreview();
    if (previous) URL.revokeObjectURL(previous);
    this.photoPreview.set(url);
  }

  private clear() {
    this.controller?.abort();
    clearTimeout(this.expiry);
    this.setPreview("");
  }
}
