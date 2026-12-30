import { SessionRecordEditorComponent, RecordResult } from "../../shared/session-record-editor.component";
import { LocationScopeService } from "../../core/location-scope.service";
import { Subscription } from "rxjs";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { DatePipe } from "@angular/common";
import { Component, computed, effect, inject, signal, untracked } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { forkJoin } from "rxjs";

type Room={id:string;name:string;location_id:string;location_name:string};
type Game={id:string;name:string;room_id:string;room_name:string};
type Session={
  id:string;local_start:string|null;booking_id:string|null;status:string;started_at:string|null;ended_at:string|null;
  room_id:string;room_name:string;game_id:string|null;game_name:string|null;location_name:string;player_count:number;
  identified_player_count:number;anonymous_player_count:number;elapsed_seconds:number|null;
  sheet_sync_status:"PENDING"|"SYNCED"|"FAILED"|null;sheet_sync_error:string|null;sheet_sync_payload:unknown;
};
type Breakdown={player_plays:number;identified_unique_players:number};
type SessionBreakdown=Breakdown&{sessions:number};
type Statistics={
  summary:{player_plays:number;identified_unique_players:number;anonymous_player_plays:number;cross_location_players:number;sessions:number};
  byCategory:(Breakdown&{category:string})[];
  byAgeBand:(Breakdown&{age_band:string})[];
  byZone:(SessionBreakdown&{room_id:string;zone:string})[];
  byGame:(SessionBreakdown&{game_id:string|null;game:string})[];
  byProduct:(SessionBreakdown&{product:string})[];
  byLocation:(SessionBreakdown&{location_id:string;location:string})[];
};

@Component({
  selector:"app-sessions",
  standalone:true,
  imports:[RouterLink,FormsModule,DatePipe,EditorDrawerComponent,SessionRecordEditorComponent],
  template:`
  <main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a><a class="active" routerLink="/sessions">Сессии</a><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
  <section>
    <header class="sessions-toolbar">
      <h2>Сессии</h2>
      <div class="session-period" role="group" aria-label="Период сессий">
        <input type="date" aria-label="Дата начала периода" [(ngModel)]="from" (change)="load()">
        <span aria-hidden="true">–</span>
        <input type="date" aria-label="Дата конца периода" [(ngModel)]="to" (change)="load()">
        <button type="button" class="icon-control" aria-label="Обновить сессии" title="Обновить сессии" (click)="load()" [disabled]="loading()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 5v5h-5M20 10a8 8 0 1 0-.8 7" /></svg>
        </button>
      </div>
      <div class="session-tools">
        <button type="button" aria-haspopup="dialog" (click)="showStatistics.set(true)">Статистика</button>
        @if (canManageSessions()) {
          <button type="button" aria-haspopup="dialog" aria-label="Запустить сессию" title="Запустить сессию" (click)="newSession()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 4v16l13-8Z"/></svg>
          </button>
          <button type="button" aria-haspopup="dialog" aria-label="Записать игру" title="Записать прошедшую игру" (click)="record.set({id:null})">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            <span>Записать игру</span>
          </button>
        }
      </div>
    </header>
    @if (notice()) { <p role="status">{{ notice() }}</p> }
    @if (error()) { <p class="error" role="alert">{{error()}}</p> }

    <div [attr.aria-busy]="loading()">
      @for (day of sessionDays(); track day.date) {
        <section class="session-day">
          <h3>{{day.date ? (day.date | date:'dd.MM.yyyy') : 'Без даты'}}</h3>
          <ul class="session-list">
            @for (item of day.items; track item.id) {
              <li class="session-row">
                <time class="session-time" [attr.datetime]="item.started_at">{{item.local_start?.slice(11) || '—'}}</time>
                <div class="session-place">
                  <strong>{{item.game_name || item.room_name || 'Сессия'}}</strong>
                  @if (item.room_id===krampusRoom && item.status==='FINISHED' && item.started_at && item.ended_at) {
                    <a class="replay-link" routerLink="/krampus/history" [queryParams]="{game:item.id}">Повтор и QR-код</a>
                  }
                  @if (!scope.locationId() || item.game_name) {
                    <small>
                      @if (!scope.locationId()) { {{item.location_name}} }
                      @if (!scope.locationId() && item.game_name && item.room_name) { · }
                      @if (item.game_name) { {{item.room_name}} }
                    </small>
                  }
                </div>
                <div class="session-metrics">
                  <span><span class="session-sr-only">Игроков </span>{{item.player_count}}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="8" r="3" /><path d="M4 20v-2a6 6 0 0 1 12 0v2M17 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 2 4v2" /></svg></span>
                  @if (item.elapsed_seconds !== null) { <span>{{duration(item.elapsed_seconds)}}</span> }
                </div>
                <span class="session-status" [class.running]="item.status==='RUNNING'">{{item.sheet_sync_status==='FAILED' ? 'Не отправлено' : status(item.status)}}</span>
                @if (canManageSessions()) {
                  <button type="button" class="icon-control session-actions-trigger" [attr.popovertarget]="'session-actions-'+item.id"
                    aria-label="Действия сессии" title="Действия сессии">
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
                  </button>
                  <div class="session-actions-menu" popover [id]="'session-actions-'+item.id" #actions>
                    <button type="button" (click)="actions.hidePopover(); editSession(item)">Изменить</button>
                    @if (isOwner()) {
                      @if (item.sheet_sync_payload && item.sheet_sync_status!=='SYNCED') {
                        <button type="button" (click)="actions.hidePopover(); retrySheetSync(item)" [disabled]="syncingId()===item.id">
                          {{syncingId()===item.id ? 'Отправляем…' : 'Отправить в таблицу'}}
                        </button>
                      }
                      @if (item.booking_id) {
                        <button type="button" (click)="actions.hidePopover(); rollbackBookingRecord(item)" [disabled]="rollingBackId()===item.id">
                          {{rollingBackId()===item.id ? 'Откатываем…' : 'Откатить запись'}}
                        </button>
                      }
                      @if (!item.booking_id || !item.sheet_sync_payload) {
                        <button type="button" class="session-delete" (click)="actions.hidePopover(); deleteSession(item)">Удалить сессию</button>
                      }
                    }
                  </div>
                }
              </li>
            }
          </ul>
        </section>
      } @empty {
        @if (loading()) {
          <p class="session-empty" role="status">Загружаем сессии…</p>
        } @else if (!error()) {
          <p class="session-empty">Сессий за этот период нет</p>
        }
      }
    </div>
  </section></main>
  <app-editor-drawer [opened]="showStatistics()" heading="Статистика сессий" cancelLabel="Готово" (dismissed)="showStatistics.set(false)">
    @if (stats(); as data) {
      <dl class="session-summary">
        <div><dt>Сессии</dt><dd>{{data.summary.sessions}}</dd></div>
        <div><dt>Участия в играх</dt><dd>{{data.summary.player_plays}}</dd></div>
        <div><dt>Уникальные игроки с email</dt><dd>{{data.summary.identified_unique_players}}</dd></div>
        <div><dt>Участия без email</dt><dd>{{data.summary.anonymous_player_plays}}</dd></div>
        <div><dt>Игроки на нескольких локациях</dt><dd>{{data.summary.cross_location_players}}</dd></div>
      </dl>
      @for (group of statisticsGroups(); track group.title) {
        <details class="session-breakdown">
          <summary>{{group.title}}</summary>
          <ul>
            @for (row of group.rows; track row.id) {
              <li><span>{{row.label}}</span><span>{{row.plays}} уч. · {{row.sessions}} сесс.</span></li>
            } @empty { <li>Нет данных</li> }
          </ul>
        </details>
      }
    } @else if (loadingStatistics()) {
      <p role="status">Загружаем статистику…</p>
    } @else {
      <p>Статистика недоступна.</p>
    }
  </app-editor-drawer>
  @if (canManageSessions()) {
    @if(record(); as target) {
      <app-session-record-editor [sessionId]="target.id" [locationId]="scope.locationId()"
        (dismissed)="record.set(null)" (saved)="recordSaved($event)" />
    }
    <app-editor-drawer [opened]="showForm()" [busy]="savingSession()" [error]="sessionError()"
      [heading]="editingId() ? 'Изменить сессию' : 'Запустить сессию'" (dismissed)="closeForm()">
      <form class="drawer-form" id="session-editor-form" #sessionForm="ngForm" (ngSubmit)="sessionForm.valid && saveSession()">
      <label>Комната<select name="room" [(ngModel)]="draft.roomId" required>@for(room of scopedRooms();track room.id){<option [value]="room.id">{{room.location_name}} · {{room.name}}</option>}</select></label>
      <label>Игра<select name="game" [(ngModel)]="draft.gameId"><option value="">Не выбрана</option>@for(game of gamesForRoom(draft.roomId);track game.id){<option [value]="game.id">{{game.name}}</option>}</select></label>
      <label>Начало<input name="startedAt" type="datetime-local" [(ngModel)]="draft.startedAt" required></label>
      <label>Окончание<input name="endedAt" type="datetime-local" [(ngModel)]="draft.endedAt"></label>
      <label>Статус<select name="status" [(ngModel)]="draft.status"><option value="RUNNING">Идёт</option><option value="PAUSED">Пауза</option>@if(editingId()){<option value="FINISHED">Завершена</option>}<option value="CANCELLED">Отменена</option></select></label>
      </form>
      <button drawerActions drawerPrimary type="submit" form="session-editor-form" [disabled]="savingSession() || sessionForm.invalid">
        {{ savingSession() ? "Сохраняем…" : editingId() ? "Сохранить" : "Создать сессию" }}
      </button>
    </app-editor-drawer>
  }`,
  styles:[`
    .sessions-toolbar {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: "title period actions";
      align-items: center;
      gap: 10px 16px;
      margin-bottom: 20px;
    }
    .sessions-toolbar h2 { grid-area: title; }
    .session-period {
      grid-area: period;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      color: var(--qc-muted);
    }
    .session-period input {
      width: 138px;
      min-width: 0;
      min-height: 44px;
      padding: 8px 10px;
    }
    .session-tools { grid-area: actions; display: flex; justify-content: flex-end; gap: 8px; }
    .session-tools button svg { width:18px; height:18px; }
    .session-tools button {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 44px;
      padding: 8px 12px;
      white-space: nowrap;
    }
    .icon-control {
      display: grid;
      flex: 0 0 44px;
      width: 44px;
      height: 44px;
      place-items: center;
      padding: 0;
    }
    .sessions-toolbar svg, .session-row svg { width: 17px; height: 17px; }
    .session-day + .session-day { margin-top: 20px; }
    .session-day h3 {
      margin: 0 0 7px;
      color: var(--qc-muted);
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    .session-list {
      margin: 0;
      padding: 0;
      border: 1px solid var(--qc-line);
      border-radius: 12px;
      background: var(--qc-surface);
      list-style: none;
    }
    .session-row {
      display: grid;
      grid-template-columns: 48px minmax(0, 1fr) minmax(110px, auto) auto auto;
      grid-template-areas: "time place metrics status menu";
      align-items: center;
      gap: 8px 16px;
      padding: 7px 12px;
    }
    .session-row + .session-row { border-top: 1px solid var(--qc-line); }
    .session-time {
      grid-area: time;
      color: var(--qc-ink);
      font-weight: 750;
      font-variant-numeric: tabular-nums;
    }
  .replay-link{color:inherit;font-size:12px;text-underline-offset:3px;width:fit-content}
    .session-place { grid-area: place; min-width: 0; overflow-wrap: anywhere; }
    .session-place strong, .session-place small { display: block; }
    .session-place small, .session-metrics, .session-empty { color: var(--qc-muted); }
    .session-place small:not(:empty) { margin-top: 3px; }
    .session-metrics {
      grid-area: metrics;
      display: flex;
      flex-wrap: wrap;
      gap: 3px 12px;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .session-metrics > span:first-child { display: inline-flex; align-items: center; gap: 3px; }
    .session-metrics svg { width: 15px; height: 15px; }
    .session-status {
      grid-area: status;
      justify-self: start;
      padding: 4px 8px;
      border: 1px solid var(--qc-line);
      border-radius: 999px;
      background: var(--qc-inset);
      color: var(--qc-ink);
      font-size: 11px;
      white-space: nowrap;
    }
    .session-status.running { background: var(--qc-selected); font-weight: 750; }
    .session-actions-trigger { grid-area: menu; justify-self: end; }
    .session-actions-menu {
      position: fixed;
      inset: auto 16px max(16px, env(safe-area-inset-bottom)) auto;
      width: min(218px, calc(100vw - 32px));
      margin: 0;
      padding: 5px;
      border: 1px solid var(--qc-line);
      border-radius: 12px;
      background: var(--qc-surface);
      color: var(--qc-ink);
      box-shadow: 0 10px 28px var(--qc-shadow);
    }
    @supports (position-area: bottom span-left) {
      .session-actions-menu {
        inset: auto;
        margin-block: 5px;
        justify-self: end;
        position-area: bottom span-left;
        position-try-fallbacks: flip-block;
      }
    }
    .session-actions-menu:popover-open { display: grid; gap: 4px; }
    .session-actions-menu button { min-height: 42px; padding: 8px 10px; text-align: left; }
    .session-actions-menu .session-delete { color: var(--nav-danger) !important; }
    .session-empty { margin: 0; padding: 22px 0; }
    .session-summary, .session-breakdown ul { margin: 0; padding: 0; }
    .session-summary > div, .session-breakdown li {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 0;
      border-bottom: 1px solid var(--qc-line);
    }
    .session-summary dd { margin: 0; color: var(--qc-ink); font-weight: 800; }
    .session-breakdown { margin-top: 4px; }
    .session-breakdown:first-of-type { margin-top: 14px; }
    .session-breakdown summary {
      padding: 9px 10px;
      border: 1px solid var(--qc-line);
      border-radius: 9px;
      cursor: pointer;
    }
    .session-breakdown li > span:last-child { flex: none; color: var(--qc-muted); }
    .session-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      clip-path: inset(50%);
      overflow: hidden;
      white-space: nowrap;
    }
    @media (max-width: 1080px) {
      header.sessions-toolbar { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title actions" "period period"; }
      .session-period { justify-content: flex-start; }
    }
    @media (max-width: 760px) {
      .sessions-toolbar { align-items: center; }
      .session-period input { flex: 1 1 0; width: auto; appearance: none; padding-inline: 6px; }
      .session-period input::-webkit-date-and-time-value { min-width: 0; text-align: left; }
      .session-row {
        grid-template-columns: 40px minmax(0, 1fr) auto;
        grid-template-areas: "time place menu" ". metrics status";
        gap: 1px 9px;
        padding: 6px 9px;
      }
      .session-status { justify-self: end; }
      .session-tools [aria-label="Записать игру"] { min-width: 44px; }
      .session-tools [aria-label="Записать игру"] svg { display: none; }
    }
    @media (max-width: 430px) {
      .session-tools [aria-label="Записать игру"] svg { display: block; }
      .session-tools button { padding-inline: 8px; }
      .session-tools { gap: 5px; }
      .session-tools [aria-label="Записать игру"] span { display: none; }
    }
  `]
})
export class SessionsComponent{
  readonly krampusRoom="e0b682df-0692-43d7-b8ab-c0495c92b1bb";
  private http=inject(HttpClient);
  readonly scope=inject(LocationScopeService);
  private listing?:Subscription;
  rooms=signal<Room[]>([]);games=signal<Game[]>([]);sessions=signal<Session[]>([]);stats=signal<Statistics|null>(null);
  loading=signal(false);error=signal("");syncingId=signal<string|null>(null);rollingBackId=signal<string|null>(null);
  readonly showStatistics = signal(false);
  readonly loadingStatistics = signal(false);
  readonly sessionDays = computed(() => {
    const days = new Map<string, Session[]>();
    for (const item of this.sessions()) {
      const date = item.local_start?.slice(0,10) || "";
      const items = days.get(date);
      if (items) items.push(item);
      else days.set(date, [item]);
    }
    return Array.from(days, ([date, items]) => ({ date, items }));
  });
  readonly statisticsGroups = computed(() => {
    const data = this.stats();
    if (!data) return [];
    return [
      { title: "По локациям", rows: data.byLocation.map(row => ({ id: row.location_id, label: row.location, plays: row.player_plays, sessions: row.sessions })) },
      { title: "По зонам", rows: data.byZone.map(row => ({ id: row.room_id, label: row.zone, plays: row.player_plays, sessions: row.sessions })) },
      { title: "По играм", rows: data.byGame.map(row => ({ id: row.game_id, label: row.game, plays: row.player_plays, sessions: row.sessions })) },
      { title: "По билетам", rows: data.byProduct.map(row => ({ id: row.product, label: row.product, plays: row.player_plays, sessions: row.sessions })) },
    ];
  });
  readonly record=signal<{id:string|null}|null>(null);
  readonly notice=signal("");
  recordSaved(result:RecordResult){
    this.record.set(null);
    if(result.date<this.from || result.date>this.to) this.from=this.to=result.date;
    this.load();
    this.notice.set(result.sheetStatus==="FAILED" ? "Сессия сохранена. Не удалось обновить Google Sheets. Повторите отправку в меню сессии." : "");
  }
  showForm=signal(false);editingId=signal<string|null>(null);
  readonly savingSession = signal(false);
  readonly sessionError = signal("");
  draft={roomId:"",gameId:"",startedAt:this.localDateTime(new Date()),endedAt:"",status:"RUNNING"};
  from=this.iso(new Date(Date.now()-30*86_400_000));to=this.iso(new Date());
  constructor(){
    forkJoin({rooms:this.http.get<Room[]>("/api/rooms"),games:this.http.get<Game[]>("/api/games")}).subscribe({
      next:result=>{this.rooms.set(result.rooms);this.games.set(result.games);this.draft.roomId=this.scopedRooms()[0]?.id||"";},
      error:()=>this.error.set("Не удалось загрузить комнаты и игры."),
    });
    effect(onCleanup=>{
      if(!this.scope.ready())return;
      const locationId=this.scope.locationId();
      untracked(()=>{this.record.set(null);this.sessions.set([]);this.load(locationId);});
      onCleanup(()=>this.listing?.unsubscribe());
    });
  }
  load(locationId=this.scope.locationId()){
    this.notice.set("");
    this.listing?.unsubscribe();
    this.loading.set(true);
    this.loadingStatistics.set(true);
    this.stats.set(null);
    this.error.set("");
    const query=new URLSearchParams({from:this.from,to:this.to});
    if(locationId)query.set("locationId",locationId);
    this.listing = new Subscription();
    this.listing.add(this.http.get<Session[]>(`/api/sessions?${query}`).subscribe({
      next:sessions=>{this.sessions.set(sessions);this.loading.set(false);},
      error:()=>{this.loading.set(false);this.error.set("Не удалось загрузить историю сессий.");},
    }));
    this.listing.add(this.http.get<Statistics>(`/api/statistics/players?${query}`).subscribe({
      next:stats=>{this.stats.set(stats);this.loadingStatistics.set(false);},
      error:()=>this.loadingStatistics.set(false),
    }));
  }
  scopedRooms(){
    const locationId=this.scope.locationId();
    return locationId ? this.rooms().filter(room=>room.location_id===locationId) : this.rooms();
  }
  duration(seconds:number|null){if(seconds===null)return"—";const hours=Math.floor(seconds/3600);const minutes=Math.floor(seconds%3600/60);return hours?`${hours} ч ${minutes} мин`:`${minutes} мин`;}
  status(value:string){return({RUNNING:"Идёт",PAUSED:"Пауза",FINISHED:"Завершена",CANCELLED:"Отменена"} as Record<string,string>)[value]||value;}
  isOwner(){try{return JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1])).role==="OWNER"}catch{return false}}
  canManageSessions(){try{return["OWNER","ADMIN","OPERATOR"].includes(JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1])).role)}catch{return false}}
  gamesForRoom(roomId:string){return this.games().filter(game=>game.room_id===roomId);}
  newSession() {
    this.editingId.set(null);
    this.draft = {roomId:this.scopedRooms()[0]?.id||"",gameId:"",startedAt:this.localDateTime(new Date()),endedAt:"",status:"RUNNING"};
    this.sessionError.set("");
    this.showForm.set(true);
  }
  editSession(item: Session) {
    if(item.status==="FINISHED"){this.record.set({id:item.id});return;}
    this.editingId.set(item.id);
    this.draft = {roomId:item.room_id,gameId:item.game_id||"",startedAt:this.localDateTime(item.started_at?new Date(item.started_at):new Date()),endedAt:item.ended_at?this.localDateTime(new Date(item.ended_at)):"",status:item.status};
    this.sessionError.set("");
    this.showForm.set(true);
  }
  closeForm() { this.showForm.set(false); }
  saveSession() {
    if (this.savingSession()) return;
    if (this.draft.status === "FINISHED" && !this.draft.endedAt) {
      this.sessionError.set("Для завершённой сессии укажите время окончания.");
      return;
    }
    const body = {
      roomId: this.draft.roomId,
      gameId: this.draft.gameId || null,
      startedAt: new Date(this.draft.startedAt).toISOString(),
      endedAt: this.draft.endedAt ? new Date(this.draft.endedAt).toISOString() : null,
      status: this.draft.status,
    };
    this.sessionError.set("");
    this.savingSession.set(true);
    const id = this.editingId();
    const request = id ? this.http.patch(`/api/sessions/${id}`, body) : this.http.post("/api/sessions", body);
    request.subscribe({
      next: () => { this.savingSession.set(false); this.closeForm(); this.load(); },
      error: () => { this.savingSession.set(false); this.sessionError.set("Не удалось сохранить сессию."); },
    });
  }
  deleteSession(item:Session){if(!confirm(`Удалить сессию ${item.room_name} вместе со связанными часами${item.sheet_sync_payload?" и записью в таблице":""}? Списанные магниты вернутся на склад.`))return;this.http.delete(`/api/sessions/${item.id}`).subscribe({next:()=>this.load(),error:()=>this.error.set("Не удалось удалить сессию.")});}
  retrySheetSync(item:Session){this.syncingId.set(item.id);this.error.set("");this.http.post(`/api/sessions/${item.id}/google-sheets/retry`,{}).subscribe({next:()=>{this.syncingId.set(null);this.load()},error:({error})=>{this.syncingId.set(null);this.error.set(error?.error==="SHEET_SYNC_DATA_MISSING"?"Для этой старой сессии недостаточно данных для повторной отправки.":"Google Таблица не приняла запись. Проверьте настройки локации.")}})}
  rollbackBookingRecord(item:Session){if(!confirm("Откатить запись? Удалятся сессия, связанные часы и строки отчёта. Магниты вернутся на склад."))return;this.rollingBackId.set(item.id);this.error.set("");this.http.post(`/api/sessions/${item.id}/booking-record/rollback`,{}).subscribe({next:()=>{this.rollingBackId.set(null);this.load()},error:({error})=>{this.rollingBackId.set(null);this.error.set(error?.error==="GOOGLE_SHEETS_ROW_NOT_FOUND"?"Запись в таблице не найдена — сессия и магниты не были изменены.":"Не удалось удалить запись из Google Таблицы. Сессия и магниты не были изменены.")}})}
  private iso(date:Date){return new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Vienna"}).format(date);}
  private localDateTime(date:Date){const shifted=new Date(date.getTime()-date.getTimezoneOffset()*60_000);return shifted.toISOString().slice(0,16);}
}
