import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { firstValueFrom, fromEvent, takeUntil } from "rxjs";

export type LiveCamera = { id: string; name: string; available: boolean; locationId: string };
export const externalCameraEndpoint = "/api/external/v1/camera-streams";
export const cameraEndpoint = "/api/settings/external-api/camera-streams";

// One cancellable negotiation per video element, including during rapid camera changes.
export class CameraStream {
  private session?: AbortController;
  constructor(private http: HttpClient, private apiKey = "") {}

  stop() {
    this.session?.abort();
    this.session = undefined;
  }

  async start(camera: LiveCamera, video: HTMLVideoElement, fail: (message: string) => void, blocked: () => void) {
    this.stop();
    const session = this.session = new AbortController();
    const signal = session.signal;
    const end = (reason: string) => {
      if (signal.aborted) return;
      this.stop();
      fail(reason);
    };
    try {
      const pc = new RTCPeerConnection();
      const media = new MediaStream();
      video.srcObject = media;
      const timer = setTimeout(() => end("Нет видео. Проверьте соединение WebRTC и порт 8556."), 45000);
      video.addEventListener("playing", () => clearTimeout(timer), { once: true, signal });
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        pc.close();
        video.srcObject = null;
      }, { once: true });
      pc.ontrack = ({ track }) => {
        if (signal.aborted) return;
        media.addTrack(track);
        if (media.getTracks().length === 2) {
          void video.play().catch(() => {
            if (!signal.aborted) {
              clearTimeout(timer);
              blocked();
            }
          });
        }
      };
      pc.onconnectionstatechange = () => {
        if (["failed", "disconnected", "closed"].includes(pc.connectionState)) end("Связь с камерой прервана.");
      };
      for (const kind of ["video", "audio"]) pc.addTransceiver(kind, { direction: "recvonly" });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (signal.aborted) return;
      const answer = await firstValueFrom(this.http.post<RTCSessionDescriptionInit>(
        (this.apiKey ? externalCameraEndpoint : cameraEndpoint) + "/" + encodeURIComponent(camera.id) + "/webrtc",
        this.apiKey ? { sdp: offer.sdp, confirmed: true } : { sdp: offer.sdp },
        { headers: this.apiKey ? { Authorization: "Bearer " + this.apiKey, "Idempotency-Key": crypto.randomUUID() } : undefined }
      ).pipe(takeUntil(fromEvent(signal, "abort"))));
      if (!signal.aborted) await pc.setRemoteDescription(answer);
    } catch (e) {
      end(e instanceof HttpErrorResponse && e.status === 429
        ? "Слишком много подключений. Повторите через минуту."
        : "Не удалось получить видео и звук с камеры.");
    }
  }
}
