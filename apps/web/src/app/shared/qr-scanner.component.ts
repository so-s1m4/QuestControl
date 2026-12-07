import { Component, ElementRef, OnDestroy, ViewChild, afterNextRender, input, output, signal } from "@angular/core";
import jsQR from "jsqr";

const maxFrameSide = 1000;

function readCanvasQr(
  source: CanvasImageSource, width: number, height: number, canvas: HTMLCanvasElement,
  left = 0, top = 0,
): string | null {
  if (!width || !height) return null;
  const scale = Math.min(1, maxFrameSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, left, top, width, height, 0, 0, w, h);
  const frame = context.getImageData(0, 0, w, h);
  return jsQR(frame.data, w, h)?.data ?? null;
}

function readCameraQr(video: HTMLVideoElement, canvas: HTMLCanvasElement, framed: boolean): string | null {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (framed && width && height && video.clientWidth && video.clientHeight) {
    // The preview uses object-fit: cover. Prefer the visible guide so a neighbouring
    // QR or a patterned shelf outside it cannot hide the label the technician aims at.
    const magnification = Math.max(video.clientWidth / width, video.clientHeight / height);
    const edge = Math.min(width, height, video.clientWidth * 0.68 / magnification);
    const inGuide = readCanvasQr(video, edge, edge, canvas, (width - edge) / 2, (height - edge) / 2);
    if (inGuide) return inGuide;
  }
  return readCanvasQr(video, width, height, canvas);
}

export async function decodeImageQr(file: Blob): Promise<string | null> {
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Image could not be decoded"));
      image.src = url;
    });
    return readCanvasQr(image, image.naturalWidth, image.naturalHeight, document.createElement("canvas"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

@Component({
  selector: "app-qr-scanner",
  standalone: true,
  template: `
    @if (inventoryMode()) {
      <div class="cam-frame"><div class="mcam">
        <video #view playsinline muted></video>
        <div class="camtop"><span class="camlabel"><i class="mi" [class.scan]="!photoMode()" [class.camera]="photoMode()"></i>{{ photoMode() ? 'Камера' : 'QR-сканер' }}</span>
          @if (canTorch()) { <button type="button" class="mic" aria-label="Фонарик" [attr.aria-pressed]="torch()" (click)="toggleTorch()"><i class="mi flash"></i></button> }
        </div>
        @if (!active()) {
          <div class="camfallback">
            @if (starting()) { <p role="status">Открываем камеру…</p> }
            @else {
              @if (error()) { <p role="alert">{{ error() }}</p> }
              <button type="button" class="mbtn" (click)="start()">Открыть камеру</button>
              @if (!photoMode()) { <button type="button" class="mbtn" (click)="file.click()">Считать QR с фото</button> }
            }
          </div>
        } @else if (!photoMode()) { <div class="mguide"></div> }
        <div class="mcap">{{ photoMode() ? 'Предмет и наклейка должны быть видны' : 'Поместите наклейку в рамку' }}</div>
      </div>
      <input #file class="filehide" type="file" accept="image/*" capture="environment" (change)="photoMode() ? readPhotoFile($event) : readImage($event)" />
      @if (photoMode()) { <button class="mbtn bright" type="button" [disabled]="disabled() || capturing()" (click)="active() ? capture() : file.click()"><i class="mi camera"></i>{{ disabled() ? 'Сохраняем…' : captureLabel() }}</button> }
      @if (error() && active()) { <p class="err" role="alert">{{ error() }}</p> }
      </div>
    } @else {
    <div class="scanner">
      <video #view [hidden]="!active() && !starting()" playsinline muted></video>
      <div class="scan-controls">
        @if (active()) { <button type="button" (click)="stop()">Закрыть камеру</button> }
        @else { <button type="button" (click)="start()" [disabled]="starting()">{{ starting() ? 'Открываем…' : 'Сканировать камерой' }}</button> }
        <label>
          Считать QR с фото
          <input type="file" accept="image/*" capture="environment" (change)="readImage($event)" />
        </label>
      </div>
      @if (error()) { <p role="alert">{{ error() }}</p> }
    </div>
    }
  `,
  styles: `
    .scanner{display:grid;gap:8px}.scan-controls{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
    video{width:min(100%,var(--qr-video-width,420px));max-height:var(--qr-video-height,45vh);object-fit:contain;background:#111;border-radius:12px}
    [hidden]{display:none}.scan-controls label{position:relative;display:inline-flex;align-items:center;cursor:pointer;text-decoration:underline;padding:6px 0}
    .scan-controls input{position:absolute;opacity:0;width:100%;height:100%;inset:0;cursor:pointer}
    .scan-controls label:focus-within{outline:2px solid currentColor;outline-offset:3px}.scanner p{margin:0;color:#a34020}
  `,
})
export class QrScannerComponent implements OnDestroy {
  readonly inventoryMode = input(false);
  readonly photoMode = input(false);
  readonly disabled = input(false);
  readonly captureLabel = input("Сфотографировать");
  readonly captured = output<Blob>();
  readonly canTorch = signal(false);
  readonly torch = signal(false);
  readonly capturing = signal(false);
  readonly continuous = input(false);
  readonly autoStart = input(false);
  readonly ignoredCameraCode = input("");
  readonly scanned = output<string>();
  readonly active = signal(false);
  readonly starting = signal(false);
  readonly error = signal("");
  @ViewChild("view") private view!: ElementRef<HTMLVideoElement>;
  private readonly canvas = document.createElement("canvas");
  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private previous = "";
  private previousAt = 0;

  constructor() {
    afterNextRender(() => {
      if (this.autoStart()) void this.start();
    });
  }

  async start() {
    if (this.starting() || this.active()) return;
    this.error.set("");
    if (!navigator.mediaDevices?.getUserMedia) {
      this.error.set("Камера недоступна. Считайте QR с фотографии.");
      return;
    }

    this.starting.set(true);
    const generation = ++this.generation;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if (generation !== this.generation) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      const video = this.view.nativeElement;
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      if (generation !== this.generation) return;
      this.active.set(true);
      this.canTorch.set(Boolean((stream.getVideoTracks()[0]?.getCapabilities?.() as (MediaTrackCapabilities & {torch?: boolean}) | undefined)?.torch));
      if (!this.photoMode()) this.readFrame();
    } catch {
      if (generation !== this.generation) return;
      this.stop();
      this.error.set("Камера не открылась. Проверьте разрешение или считайте QR с фотографии.");
    } finally {
      if (generation === this.generation) this.starting.set(false);
    }
  }

  private readFrame() {
    if (!this.active()) return;
    const video = this.view.nativeElement;
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      const code = readCameraQr(video, this.canvas, this.inventoryMode());
      if (code) this.publish(code);
      else if (this.inventoryMode() && Date.now() - this.previousAt > 700) this.previous = "";
    }
    if (this.active()) this.timer = setTimeout(() => this.readFrame(), 190);
  }

  async readImage(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.error.set("");
    try {
      const code = await decodeImageQr(file);
      if (code) this.publish(code, true);
      else this.error.set("QR-код не найден. Снимите этикетку ближе при хорошем свете.");
    } catch {
      this.error.set("Не удалось открыть фотографию QR-кода.");
    }
  }

  private publish(code: string, force = false) {
    if (this.disabled()) return;
    if (!force && code.trim().toLowerCase() === this.ignoredCameraCode()) return;
    const now = Date.now();
    if (!force && code === this.previous && (this.inventoryMode() || now - this.previousAt < 2500)) {
      if (this.inventoryMode()) this.previousAt = now;
      return;
    }
    this.previous = code;
    this.previousAt = now;
    if (!this.continuous()) this.stop();
    this.scanned.emit(code);
  }

  async toggleTorch() {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || !this.canTorch()) return;
    const enabled = !this.torch();
    try {
      await track.applyConstraints({ advanced: [{ torch: enabled } as MediaTrackConstraintSet] });
      this.torch.set(enabled);
    } catch { this.error.set("Не удалось переключить фонарик."); }
  }

  async capture() {
    const video = this.view?.nativeElement;
    if (this.disabled() || this.capturing() || !video?.videoWidth) return;
    this.capturing.set(true);
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1900 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error();
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", .85));
      if (!photo) throw new Error();
      this.captured.emit(photo);
    } catch { this.error.set("Не удалось сделать снимок. Попробуйте ещё раз."); }
    finally { this.capturing.set(false); }
  }

  readPhotoFile(event: Event) {
    const field = event.target as HTMLInputElement;
    if (field.files?.[0] && !this.disabled()) this.captured.emit(field.files[0]);
    field.value = "";
  }

  stop() {
    this.generation += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    if (this.view) this.view.nativeElement.srcObject = null;
    this.previous = "";
    this.canTorch.set(false);
    this.torch.set(false);
    this.active.set(false);
    this.starting.set(false);
  }

  ngOnDestroy() {
    this.stop();
  }
}
