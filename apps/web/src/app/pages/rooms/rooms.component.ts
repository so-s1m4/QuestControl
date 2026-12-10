import { LocationScopeService } from "../../core/location-scope.service";
import { Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
type Location = { id: string; name: string };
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
  imports: [FormsModule, RouterLink, DatePipe, EditorDrawerComponent],
  template: ` <main>
    <aside>
      <h1>Q <span>QUESTCONTROL</span></h1>
      <nav>
        <a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a
        ><a class="sessions-nav" routerLink="/sessions">Сессии</a
        ><a routerLink="/locations">Локации</a
        ><a class="active" routerLink="/rooms">Комнаты</a
        ><a routerLink="/inventory">Инвентарь</a
        ><a routerLink="/users">Пользователи</a>
      </nav>
    </aside>
    <section>
      <header>
        <div>
          <h2>Комнаты и устройства</h2>
          <p>Состояние площадок и подключённых агентов</p>
        </div>
        <button type="button" aria-haspopup="dialog" (click)="openCreate()">
          + Добавить комнату
        </button>
      </header>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      <div class="location-groups">
        @for (l of visibleLocations(); track l.id) {
          <div class="location-group">
            <div class="location-title">
              <h3>{{ l.name }}</h3>
              <span>{{ roomsForLocation(l.id).length }} зон</span>
            </div>
            <div class="room-grid">
              @for (r of roomsForLocation(l.id); track r.id) {
                <article>
                  <div class="room-head">
                    <div>
                      <span class="eyebrow"
                        >{{ r.kind }} · до {{ r.capacity }} игроков</span
                      >
                      <h3>{{ r.name }}</h3>
                    </div>
                    <div class="room-actions">
                      <span class="dot" [class.online]="roomOnline(r.id)">{{
                        roomOnline(r.id) ? "ONLINE" : "OFFLINE"
                      }}</span
                      ><button class="edit" (click)="edit(r)">Изменить</button>
                      @if (isOwner()) {
                        <button class="danger" (click)="remove(r)">
                          Удалить
                        </button>
                      }
                    </div>
                  </div>
                  <div class="games">
                    <div>
                      <b>Игры</b>
                      @if (isOwner()) {
                        <button class="edit" aria-haspopup="dialog" (click)="openGameEditor(r)">
                          + Добавить
                        </button>
                      }
                    </div>
                    <div class="game-list">
                      @for (game of roomGames(r.id); track game.id) {
                        <span
                          >{{ game.name }}
                          @if (isOwner()) {
                            <button aria-haspopup="dialog" (click)="openGameEditor(r, game)">✎</button
                            ><button (click)="removeGame(game)">×</button>
                          }
                        </span>
                      } @empty {
                        <small>Каталог игр пока пуст</small>
                      }
                    </div>
                  </div>
                  <div class="devices">
                    @if (isPoeltenVr(r)) {
                      <div class="vr-agent">
                        <span
                          ><b>VRP Agent</b
                          ><small>ARVI · защищённый туннель</small></span
                        ><span
                          ><b>{{ vrStatus()?.ready ? "ONLINE" : "OFFLINE" }}</b
                          ><small>{{
                            vrStatus()?.ready
                              ? "панель и сервер доступны"
                              : "нет соединения"
                          }}</small></span
                        >
                      </div>
                    }
                    @for (d of roomDevices(r.id); track d.id) {
                      <div>
                        <span
                          ><b>{{ d.name }}</b
                          ><small
                            >{{ d.type }} ·
                            {{ d.agent_id || "без агента" }}</small
                          ></span
                        ><span
                          ><b>{{ d.status }}</b
                          ><small>{{
                            d.last_seen
                              ? (d.last_seen | date: "HH:mm:ss")
                              : "нет heartbeat"
                          }}</small></span
                        >
                      </div>
                    } @empty {
                      @if (!isPoeltenVr(r)) {
                        <p>Устройства не привязаны</p>
                      }
                    }
                  </div>
                  @if (isPoeltenVr(r)) {
                    <button
                      class="room-link vr-open"
                      [disabled]="launching() || !vrStatus()?.ready"
                      (click)="launchVr()"
                    >
                      {{ launching() ? "Открываем…" : "Открыть VR-панель →" }}
                    </button>
                    <a
                      class="room-link vr-open"
                      routerLink="/vr-sankt-poelten/logs"
                      >Открыть журнал →</a
                    >
                  }
                  @if (/krampus/i.test(r.name)) {
                    <a class="room-link" routerLink="/krampus"
                      >Открыть панель Krampus →</a
                    >
                  }
                </article>
              } @empty {
                <div class="empty compact">
                  <b>В этой локации зон пока нет</b>
                </div>
              }
            </div>
          </div>
        } @empty {
          <div class="empty"><b>Локаций пока нет</b></div>
        }
      </div>
    </section>
  </main>
  <app-editor-drawer [opened]="editorOpen()" [busy]="saving()" [error]="editorError()"
    [heading]="editingId() ? 'Изменить комнату' : 'Добавить комнату'" (dismissed)="editorOpen.set(false)">
    <form id="room-editor-form" class="drawer-form" #roomForm="ngForm" (ngSubmit)="roomForm.valid && save()">
        <label>Название
          <input name="name" [(ngModel)]="draft.name" required minlength="2" maxlength="120" />
        </label>
        <label>Локация
          <select name="location" [(ngModel)]="draft.locationId" required>
            @for (location of locations(); track location.id) {
              <option [value]="location.id">{{ location.name }}</option>
            }
          </select>
        </label>
        <div class="drawer-field-row">
          <label>Тип
            <select name="kind" [(ngModel)]="draft.kind">
              <option value="REAL">Реальная</option>
              <option value="VR">VR</option>
            </select>
          </label>
          <label>Вместимость
            <input name="capacity" type="number" min="1" max="100" step="1" [(ngModel)]="draft.capacity" required />
          </label>
        </div>
    </form>
    <button drawerActions drawerPrimary form="room-editor-form" type="submit" [disabled]="saving() || roomForm.invalid">
      {{ saving() ? "Сохраняем…" : editingId() ? "Сохранить" : "Создать комнату" }}
    </button>
  </app-editor-drawer>
  <app-editor-drawer [opened]="!!gameRoom()" [heading]="gameToEdit() ? 'Изменить игру' : 'Добавить игру'"
    [busy]="savingGame()" [error]="gameError()" (dismissed)="gameRoom.set(null)">
    <form id="room-game-form" class="drawer-form" #gameForm="ngForm" (ngSubmit)="gameForm.valid && saveGame()">
      <label>Название<input name="gameName" [(ngModel)]="gameName" required /></label>
    </form>
    <button drawerActions drawerPrimary type="submit" form="room-game-form" [disabled]="savingGame() || !gameName.trim()">
      {{ savingGame() ? "Сохраняем…" : gameToEdit() ? "Сохранить" : "Добавить игру" }}
    </button>
  </app-editor-drawer>`,
  styles: [
    `
      .location-groups {
        display: grid;
        gap: 30px;
        margin-top: 24px;
      }
      .location-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 12px;
      }
      .location-title h3 {
        margin: 0;
        font-size: 20px;
      }
      .location-title span {
        color: var(--muted);
      }
      .room-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
      }
      .room-grid > article {
        padding: 20px;
        background: #fff;
        border: 1px solid var(--line);
        border-radius: 16px;
      }
      .empty.compact {
        margin: 0;
        padding: 35px;
        grid-column: 1/-1;
      }
      .room-head {
        display: flex;
        justify-content: space-between;
      }
      .room-head h3 {
        margin: 6px 0 18px;
        font-size: 20px;
      }
      .room-actions {
        display: flex;
        align-items: flex-start;
        gap: 7px;
      }
      .edit {
        padding: 7px 9px;
        background: #eef1f6;
        color: #344054;
        box-shadow: none;
      }
      .eyebrow {
        color: var(--muted);
        font-size: 11px;
        font-weight: 700;
      }
      .dot {
        height: max-content;
        padding: 7px 9px;
        border-radius: 999px;
        background: #feecef;
        color: #a62938;
        font-size: 10px;
        font-weight: 800;
      }
      .dot.online {
        background: #e5f8ed;
        color: #087443;
      }
      .games {
        margin-bottom: 14px;
        padding: 12px;
        background: #f8f9fb;
        border-radius: 10px;
      }
      .games > div:first-child {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .game-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 9px;
      }
      .game-list > span {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 6px 8px;
        background: #fff;
        border-radius: 8px;
      }
      .game-list button {
        display: inline-grid;
        width: 25px;
        height: 25px;
        padding: 0;
        place-items: center;
        border: 1px solid #d8dce3;
        border-radius: 50%;
        background: transparent;
        color: #667085;
        box-shadow: none;
        line-height: 1;
      }
      .game-list button:first-of-type { margin-left: 6px; }
      .game-list small {
        color: var(--muted);
      }
      .devices {
        display: grid;
        gap: 8px;
      }
      .devices > div {
        display: flex;
        justify-content: space-between;
        padding: 12px;
        background: #f8f9fb;
        border-radius: 10px;
      }
      .devices b,
      .devices small {
        display: block;
      }
      .devices small {
        margin-top: 4px;
        color: var(--muted);
      }
      .vr-agent {
        border: 1px solid #c7d2fe;
        background: #f5f7ff !important;
      }
      .room-link {
        display: block;
        margin-top: 16px;
        color: var(--primary);
        text-decoration: none;
        font-weight: 700;
      }
      .vr-open {
        padding: 0;
        background: transparent;
        box-shadow: none;
      }
      .vr-open:disabled {
        color: var(--muted);
      }
      @media (max-width: 900px) {
        .room-grid {
          grid-template-columns: 1fr;
        }
      }
      @media (max-width: 600px) {
        .room-grid > article { padding: 16px; }
        .room-head { align-items: stretch; flex-direction: column; }
        .room-actions { display: grid; grid-template-columns: 1fr 1fr; }
        .room-actions .dot { grid-column: 1/-1; text-align: center; }
        .room-actions button { width: 100%; min-height: 40px; }
        .devices > div { gap: 12px; flex-direction: column; }
        .devices > div > span:last-child { text-align: left; }
        .room-link { min-height: 44px; padding: 11px 0; }
      }
    `,
  ],
})
export class RoomsComponent {
  private http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  readonly editorOpen = signal(false);
  readonly scope = inject(LocationScopeService);
  rooms = signal<Room[]>([]);
  games = signal<Game[]>([]);
  devices = signal<Device[]>([]);
  locations = signal<Location[]>([]);
  vrStatus = signal<VrStatus | null>(null);
  launching = signal(false);
  readonly saving = signal(false);
  readonly editorError = signal("");
  editingId = signal<string | null>(null);
  error = signal("");
  draft = { name: "", locationId: "", kind: "REAL", capacity: 4 };
  constructor() {
    this.load();
  }
  load() {
    this.http
      .get<Room[]>("/api/rooms")
      .subscribe({ next: (r) => this.rooms.set(r) });
    this.http
      .get<Game[]>("/api/games")
      .subscribe({ next: (g) => this.games.set(g) });
    this.http
      .get<Device[]>("/api/devices")
      .subscribe({ next: (d) => this.devices.set(d) });
    this.http.get<Location[]>("/api/locations").subscribe({
      next: (l) => {
        this.locations.set(l);
        if (!this.draft.locationId && l[0]) this.draft.locationId = this.scope.locationId() || l[0].id;
      },
    });
    this.http.get<VrStatus>("/api/vr/sankt-poelten/status").subscribe({
      next: (s) => this.vrStatus.set(s),
      error: () => this.vrStatus.set(null),
    });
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
  visibleLocations() {
    const locationId = this.scope.locationId();
    return locationId ? this.locations().filter(location => location.id === locationId) : this.locations();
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
  roomOnline(id: string) {
    const room = this.rooms().find((r) => r.id === id);
    return (
      this.roomDevices(id).some((d) => d.status === "ONLINE") ||
      Boolean(room && this.isPoeltenVr(room) && this.vrStatus()?.ready)
    );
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
