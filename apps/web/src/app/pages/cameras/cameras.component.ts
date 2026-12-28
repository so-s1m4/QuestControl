import { Component, DestroyRef, ElementRef, HostListener, computed, inject, input, linkedSignal, output, signal, viewChild } from "@angular/core";
import { ActivatedRoute } from "@angular/router";
import { HttpBackend, HttpClient } from "@angular/common/http";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { CameraStream, LiveCamera, cameraEndpoint, externalCameraEndpoint } from "../../core/camera-stream";
import { LocationScopeService } from "../../core/location-scope.service";

@Component({
  selector: "app-camera-tile",
  templateUrl: "./camera-tile.html",
  styleUrl: "./camera-tile.css",
})
export class CameraTile {
  readonly camera = input.required<LiveCamera>();
  readonly audible = input(false);
  readonly grid = input(false);
  readonly toggleSound = output<void>();
  readonly expand = output<void>();
  readonly video = viewChild.required<ElementRef<HTMLVideoElement>>("video");
  readonly state = signal<"loading" | "live" | "blocked" | "error">("loading");
  readonly error = signal("");
  private owner = inject(HttpClient);
  private external = new HttpClient(inject(HttpBackend));
  readonly apiKey = input("");
  private stream?: CameraStream;

  ngAfterViewInit() { this.connect(); }
  ngOnDestroy() { this.stream?.stop(); }

  connect() {
    this.state.set("loading");
    this.stream ??= this.apiKey() ? new CameraStream(this.external, this.apiKey()) : new CameraStream(this.owner);
    void this.stream.start(this.camera(), this.video().nativeElement,
      message => { this.error.set(message); this.state.set("error"); },
      () => this.state.set("blocked"));
  }
  play() {
    void this.video().nativeElement.play().catch(() => this.state.set("blocked"));
  }
  async fullscreen() {
    const video = this.video().nativeElement as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    try {
      if (video.requestFullscreen) await video.requestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      else video.controls = true;
    } catch { video.controls = true; }
  }
}

@Component({
  selector: "app-cameras",
  imports: [CameraTile],
  templateUrl: "./cameras.component.html",
  styleUrl: "./cameras.component.css",
})
export class CamerasComponent {
  readonly external = inject(ActivatedRoute).snapshot.data["apiKeyAccess"] === true;
  // Bypass the account interceptor so an API key never replaces or refreshes an owner session.
  private http = this.external ? new HttpClient(inject(HttpBackend)) : inject(HttpClient);
  protected readonly apiKey = signal("");
  readonly authorized = signal(!this.external);
  private request = 0;
  private destroy = inject(DestroyRef);
  readonly scope = inject(LocationScopeService);
  readonly ready = computed(() => this.external || this.scope.ready());
  readonly cameras = signal<LiveCamera[]>([]);
  readonly loading = signal(false);
  readonly problem = signal("");
  readonly playing = signal(true);
  readonly sound = linkedSignal({ source: this.scope.locationId, computation: () => "" });
  readonly grid = signal(!matchMedia("(max-width: 760px)").matches);
  private selected = signal("");
  readonly list = computed(() => this.cameras().filter(c => this.external || !this.scope.locationId() || c.locationId === this.scope.locationId()));
  readonly online = computed(() => this.list().filter(c => c.available));
  readonly size = computed(() => this.grid() ? 4 : 1);
  readonly pages = computed(() => Math.ceil(this.online().length / this.size()));
  readonly page = computed(() => Math.floor(Math.max(0, this.online().findIndex(c => c.id === this.selected())) / this.size()));
  readonly visible = computed(() => {
    const start = this.page() * this.size();
    return this.online().slice(start, start + this.size());
  });
  readonly visibleIds = computed(() => new Set(this.visible().map(c => c.id)));
  readonly site = computed(() => this.external ? "" : this.scope.locations().find(l => l.id === this.list()[0]?.locationId)?.name);

  constructor() { if (!this.external) this.refresh(); }

  enter(field: HTMLInputElement) {
    const value = field.value.trim();
    field.value = "";
    if (!/^qc_live_[a-zA-Z0-9_-]{43}$/.test(value)) {
      this.problem.set("Проверьте формат ключа.");
      return;
    }
    this.apiKey.set(value);
    this.playing.set(true);
    this.refresh();
  }
  leave() {
    this.request++;
    this.stop();
    this.cameras.set([]);
    this.authorized.set(false);
    this.apiKey.set("");
    this.selected.set("");
    this.loading.set(false);
    this.problem.set("");
  }

  refresh() {
    if (this.loading()) return;
    this.loading.set(true);
    this.problem.set("");
    const request = ++this.request;
    this.http.get<{ items: LiveCamera[] }>(this.external ? externalCameraEndpoint : cameraEndpoint, {
      headers: this.external ? { Authorization: "Bearer " + this.apiKey() } : undefined,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ items }) => {
        if (request !== this.request) return;
        this.authorized.set(true);
        this.cameras.set(items);
        if (!this.visibleIds().has(this.sound())) this.sound.set("");
        this.loading.set(false);
      },
      error: e => {
        if (request !== this.request) return;
        if (this.external && (e.status === 401 || e.status === 403)) {
          this.leave();
          this.problem.set(e.status === 403 ? "У ключа нет права cameras:live." : "Ключ недействителен или отозван.");
          return;
        }
        if (!this.authorized()) this.apiKey.set("");
        this.problem.set("Не удалось обновить список камер. Проверьте подключение к Home Assistant.");
        this.loading.set(false);
      },
    });
  }

  focus(id: string, monitor?: HTMLElement) {
    if (monitor && matchMedia("(max-width: 1050px)").matches) monitor.scrollIntoView({ block: "start" });
    this.selected.set(id);
    this.grid.set(false);
    this.playing.set(true);
    if (this.sound() !== id) this.sound.set("");
  }
  layout(grid: boolean) {
    this.grid.set(grid);
    if (!this.visibleIds().has(this.sound())) this.sound.set("");
  }
  step(direction: number) {
    const next = (this.page() + direction + this.pages()) % this.pages();
    this.selected.set(this.online()[next * this.size()].id);
    this.sound.set("");
  }
  @HostListener("window:pagehide")
  onPageHide() { this.external ? this.leave() : this.stop(); }
  stop() {
    this.playing.set(false);
    this.sound.set("");
  }
}
