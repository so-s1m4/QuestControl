import { Component, ElementRef, OnDestroy, ViewChild, afterNextRender, input, output, signal } from "@angular/core";
import jsQR from "jsqr";

const maxFrameSide = 1000;

function readCanvasQr(source: CanvasImageSource, width: number, height: number, canvas: HTMLCanvasElement): string | null {
  if (!width || !height) return null;
  const scale = Math.min(1, maxFrameSide / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const frame = context.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(frame.data, frame.width, frame.height)?.data ?? null;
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
  readonly continuous = input(false);
  readonly autoStart = input(false);
  readonly ignoredCameraCode = input("");
  readonly scanned = output<string>();
  readonly active = signal(false);
  readonly starting = signal(false);
  readonly error = signal("");
  @ViewChild("view", { static: true }) private view!: ElementRef<HTMLVideoElement>;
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
      this.readFrame();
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
      const code = readCanvasQr(video, video.videoWidth, video.videoHeight, this.canvas);
      if (code) this.publish(code);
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
    if (!force && code.trim().toLowerCase() === this.ignoredCameraCode()) return;
    const now = Date.now();
    if (!force && code === this.previous && now - this.previousAt < 2500) return;
    this.previous = code;
    this.previousAt = now;
    if (!this.continuous()) this.stop();
    this.scanned.emit(code);
  }

  stop() {
    this.generation += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    if (this.view) this.view.nativeElement.srcObject = null;
    this.previous = "";
    this.active.set(false);
    this.starting.set(false);
  }

  ngOnDestroy() {
    this.stop();
  }
}
