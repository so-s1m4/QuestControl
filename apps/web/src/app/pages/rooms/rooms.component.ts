import { LocationScopeService } from "../../core/location-scope.service";
import { Component, computed, DestroyRef, effect, ElementRef, inject, linkedSignal, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { DatePipe, NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { Subscription } from "rxjs";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
type Room = {
  id: string;
  name: string;
  kind: string;
  capacity: number;
  status: string;
  location_id: string;
  location_name: string;
};
type Game = { id: string; room_id: string; name: string };
type Device = {
  id: string;
  room_id: string;
  name: string;
  type: string;
  status: string;
  last_seen: string | null;
  agent_id: string | null;
};
type VrStatus = {
  ready: boolean;
  panel: { online: boolean };
  device: { online: boolean };
};
@Component({
  selector: "app-rooms",
  standalone: true,
  imports: [FormsModule, RouterLink, DatePipe, NgTemplateOutlet, EditorDrawerComponent],
  templateUrl: "./rooms.component.html",
  styleUrl: "./rooms.component.css",
})
export class RoomsComponent {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly mobileQuery = window.matchMedia("(max-width: 760px)");
  private readonly roomSheet = viewChild<ElementRef<HTMLDialogElement>>("roomSheet");
  private readonly selectedRoomId = signal<string | null>(null);
  private readonly deviceSource = signal<"loading" | "ready" | "error">("loading");
  private readonly vrLoading = signal(true);
  private readonly gamePlural = new Intl.PluralRules("ru");
  private loadRequest?: Subscription;
  readonly scope = inject(LocationScopeService);
  readonly locations = this.scope.locations;
  readonly isMobile = signal(this.mobileQuery.matches);
  readonly mobileRoomOpen = signal(false);
  readonly loading = signal(true);
  readonly devicesUnavailable = computed(() => this.deviceSource() === "error");
  readonly vrConnection = computed(() => {
    if (this.vrLoading()) return "loading";
    return this.vrStatus()?.ready ? "online" : "offline";
  });
  readonly visibleLocations = computed(() => {
    const locationId = this.scope.locationId();
    return locationId ? this.locations().filter(location => location.id === locationId) : this.locations();
  });
  readonly editorOpen = signal(false);
  rooms = signal<Room[]>([]);
  games = signal<Game[]>([]);
  devices = signal<Device[]>([]);
  vrStatus = signal<VrStatus | null>(null);
  launching = signal(false);
  readonly saving = signal(false);
  readonly editorError = signal("");
  editingId = signal<string | null>(null);
  error = signal("");
  draft = { name: "", locationId: "", kind: "REAL", capacity: 4 };
  readonly statusLabels: Record<string, string> = {
    online: "На связи",
    offline: "Не на связи",
    absent: "Нет устройств",
    unknown: "Статус неизвестен",
    loading: "Проверяем…",
  };
  readonly selectedRoom = computed(() => {
    const rooms = this.visibleLocations().flatMap(location => this.roomsForLocation(location.id));
    const selected = rooms.find(room => room.id === this.selectedRoomId());
    return selected ?? (this.isMobile() ? undefined : rooms[0]);
  });
  private readonly visibleRoomId = computed(() => this.selectedRoom()?.id);
  readonly activeTab = linkedSignal<string | undefined, "devices" | "games">({
    source: this.visibleRoomId,
    computation: () => "devices",
  });
  readonly gameQuery = linkedSignal<string | undefined, string>({
    source: this.visibleRoomId,
    computation: () => "",
  });
  readonly filteredGames = computed(() => {
    const room = this.selectedRoom();
    if (!room) return [];
    const query = this.gameQuery().trim().toLocaleLowerCase();
    return this.roomGames(room.id).filter(game => game.name.toLocaleLowerCase().includes(query));
  });

  constructor() {
    inject(ActivatedRoute).queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const room = params.get("roomId");
      if (room) {
        this.selectedRoomId.set(room);
        if (this.isMobile()) this.mobileRoomOpen.set(true);
      }
    });
    const updateViewport = (event: MediaQueryListEvent) => {
      this.isMobile.set(event.matches);
      if (!event.matches) this.mobileRoomOpen.set(false);
    };
    this.mobileQuery.addEventListener("change", updateViewport);
    this.destroyRef.onDestroy(() => {
      this.mobileQuery.removeEventListener("change", updateViewport);
      this.loadRequest?.unsubscribe();
    });
    effect(() => {
      const dialog = this.roomSheet()?.nativeElement;
      if (!dialog) return;
      const requested = this.mobileRoomOpen();
      const room = this.selectedRoom();
      const open = requested && Boolean(room);
      if (open && !dialog.open) dialog.showModal();
      if (!open && dialog.open) dialog.close();
      if (requested && !room) this.mobileRoomOpen.set(false);
    });
    this.load();
  }
  load() {
    this.loadRequest?.unsubscribe();
    this.error.set("");
    const requests = new Subscription();
    this.loadRequest = requests;
    requests.add(this.http.get<Room[]>("/api/rooms").subscribe({
      next: rooms => { this.rooms.set(rooms); this.loading.set(false); },
      error: () => { this.loading.set(false); this.error.set("Не удалось загрузить комнаты."); },
    }));
    requests.add(this.http.get<Game[]>("/api/games").subscribe({
      next: games => this.games.set(games),
      error: () => this.error.set("Не удалось загрузить игры."),
    }));
    requests.add(this.http.get<Device[]>("/api/devices").subscribe({
      next: devices => { this.devices.set(devices); this.deviceSource.set("ready"); },
      error: () => { this.devices.set([]); this.deviceSource.set("error"); },
    }));
    requests.add(this.http.get<VrStatus>("/api/vr/sankt-poelten/status").subscribe({
      next: status => { this.vrStatus.set(status); this.vrLoading.set(false); },
      error: () => { this.vrStatus.set(null); this.vrLoading.set(false); },
    }));
  }
  selectRoom(room: Room) {
    this.selectedRoomId.set(room.id);
    if (this.isMobile()) this.mobileRoomOpen.set(true);
  }
  cancelRoomSheet(event: Event) {
    event.preventDefault();
    this.mobileRoomOpen.set(false);
  }
  dismissOnOutside(event: MouseEvent, dialog: HTMLDialogElement) {
    if (event.target === dialog) this.mobileRoomOpen.set(false);
  }
  openCreate() {
    this.editingId.set(null);
    this.draft = {
      name: "",
      locationId: this.scope.locationId() || this.locations()[0]?.id || "",
      kind: "REAL",
      capacity: 4,
    };
    this.openEditor();
  }
  edit(room: Room) {
    this.editingId.set(room.id);
    this.draft = {
      name: room.name,
      locationId: room.location_id,
      kind: room.kind,
      capacity: room.capacity,
    };
    this.openEditor();
  }
  private openEditor() {
    this.editorError.set("");
    this.editorOpen.set(true);
  }
  save() {
    if (this.saving()) return;
    const id = this.editingId();
    const draft = { ...this.draft, name: this.draft.name.trim() };
    if (draft.name.length < 2 || !Number.isInteger(draft.capacity)) {
      this.editorError.set("Укажите название от двух символов и вместимость целым числом.");
      return;
    }
    this.saving.set(true);
    this.editorError.set("");
    const request = id
      ? this.http.patch(`/api/rooms/${id}`, draft)
      : this.http.post("/api/rooms", draft);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.saving.set(false);
        this.editorOpen.set(false);
        this.load();
      },
      error: ({ status, error }) => {
        this.saving.set(false);
        if (status === 403) this.editorError.set("Нет доступа к выбранной локации.");
        else if (status === 409 && error?.error === "ZONE_IN_USE") {
          this.editorError.set("Комнату нельзя перенести, пока за ней числятся инвентарь или требования аудита.");
        } else this.editorError.set("Не удалось сохранить комнату.");
      },
    });
  }
  remove(room: Room) {
    if (!confirm(`Удалить зону «${room.name}»?`)) return;
    this.http.delete(`/api/rooms/${room.id}`).subscribe({
      next: () => this.load(),
      error: ({ status }) =>
        this.error.set(
          status === 409
            ? "Зона используется в бронях, сессиях или устройствах и не может быть удалена."
            : "Не удалось удалить зону.",
        ),
    });
  }
  roomGames(roomId: string) {
    return this.games().filter((game) => game.room_id === roomId);
  }
  readonly gameRoom = signal<Room | null>(null);
  readonly gameToEdit = signal<Game | null>(null);
  readonly savingGame = signal(false);
  readonly gameError = signal("");
  gameName = "";

  openGameEditor(room: Room, game: Game | null = null) {
    this.gameName = game?.name ?? "";
    this.gameToEdit.set(game);
    this.gameError.set("");
    this.gameRoom.set(room);
  }

  saveGame() {
    const room = this.gameRoom();
    const game = this.gameToEdit();
    const name = this.gameName.trim();
    if (!room || !name || this.savingGame()) return;
    if (game?.name === name) { this.gameRoom.set(null); return; }
    this.savingGame.set(true);
    this.gameError.set("");
    const request = game
      ? this.http.patch(`/api/games/${game.id}`, { name })
      : this.http.post("/api/games", { roomId: room.id, name });
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => { this.savingGame.set(false); this.gameRoom.set(null); this.load(); },
      error: () => {
        this.savingGame.set(false);
        this.gameError.set(game ? "Не удалось переименовать игру." : "Не удалось добавить игру.");
      },
    });
  }

  removeGame(game: Game) {
    if (!confirm(`Убрать игру «${game.name}» из каталога?`)) return;
    this.http.delete(`/api/games/${game.id}`).subscribe({
      next: () => this.load(),
      error: () => this.error.set("Не удалось убрать игру."),
    });
  }
  isOwner() {
    try {
      return (
        JSON.parse(
          atob((sessionStorage.getItem("access_token") || "").split(".")[1]),
        ).role === "OWNER"
      );
    } catch {
      return false;
    }
  }
  roomsForLocation(id: string) {
    return this.rooms().filter((room) => room.location_id === id);
  }
  roomDevices(id: string) {
    return this.devices().filter((d) => d.room_id === id);
  }
  isPoeltenVr(room: Room) {
    return (
      room.kind === "VR" &&
      /(pölten|polten|peolten|пёльтен)/i.test(room.location_name)
    );
  }
  isKrampus(room: Room) {
    return /krampus/i.test(room.name);
  }
  roomIcon(room: Room) {
    if (room.kind === "VR") return "vr";
    return /quest.?box|квест.?бокс/i.test(room.name) ? "box" : "door";
  }
  roomState(room: Room) {
    const devices = this.roomDevices(room.id);
    const vr = this.isPoeltenVr(room);
    if ((vr && this.vrStatus()?.ready) || (this.deviceSource() === "ready" && devices.some(device => device.status === "ONLINE"))) {
      return "online";
    }
    if (this.deviceSource() === "loading" || (vr && this.vrLoading())) return "loading";
    if (this.devicesUnavailable()) return "unknown";
    return vr || devices.length ? "offline" : "absent";
  }
  gameCountLabel(count: number) {
    const form = this.gamePlural.select(count);
    return `${count} ${form === "one" ? "игра" : form === "few" ? "игры" : "игр"}`;
  }
  launchVr() {
    const panel = window.open("about:blank", "_blank");
    this.launching.set(true);
    this.http
      .post<{ url: string }>("/api/vr/sankt-poelten/launch", {})
      .subscribe({
        next: (r) => {
          this.launching.set(false);
          if (panel) panel.location.href = r.url;
          else window.location.href = r.url;
        },
        error: () => {
          panel?.close();
          this.launching.set(false);
          this.error.set("Не удалось открыть VR-панель.");
        },
      });
  }
}
