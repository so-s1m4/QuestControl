import { LocationScopeService } from "../../core/location-scope.service";
import { Subscription } from "rxjs";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { DatePipe } from "@angular/common";
import { Component, effect, inject, signal, untracked } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { forkJoin } from "rxjs";

type Location={id:string;name:string};
type Room={id:string;name:string;location_id:string;location_name:string};
type Game={id:string;name:string;room_id:string;room_name:string};
type Session={
  id:string;booking_id:string|null;status:string;started_at:string|null;ended_at:string|null;
  room_id:string;room_name:string;game_id:string|null;game_name:string|null;location_name:string;player_count:number;
  identified_player_count:number;anonymous_player_count:number;elapsed_seconds:number|null;
  sheet_sync_status:"PENDING"|"SYNCED"|"FAILED"|null;sheet_sync_error:string|null;sheet_sync_payload:unknown;
};
type Breakdown={player_plays:number;identified_unique_players:number;sessions?:number};
type Statistics={
  summary:{player_plays:number;identified_unique_players:number;anonymous_player_plays:number;cross_location_players:number;sessions:number};
  byCategory:(Breakdown&{category:string})[];
  byAgeBand:(Breakdown&{age_band:string})[];
  byZone:(Breakdown&{room_id:string;zone:string})[];
  byGame:(Breakdown&{game_id:string|null;game:string})[];
  byProduct:(Breakdown&{product:string})[];
  byLocation:(Breakdown&{location_id:string;location:string})[];
};

@Component({
  selector:"app-sessions",
  standalone:true,
  imports:[RouterLink,FormsModule,DatePipe,EditorDrawerComponent],
  template:`
  <main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a><a class="active" routerLink="/sessions">Сессии</a><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
  <section>
    <header><div><h2>Сессии</h2><p>История игр и статистика по всей сети</p></div><div class="header-actions">@if(canManageSessions()){<button type="button" aria-haspopup="dialog" (click)="newSession()">+ Добавить сессию</button>}<button class="secondary" (click)="load()" [disabled]="loading()">{{loading()?"Обновляем…":"↻ Обновить"}}</button></div></header>
    <div class="filters">
      <label>Локация<select [ngModel]="scope.locationId()" (ngModelChange)="scope.select($event)"><option value="">Все доступные локации</option>@for(location of locations();track location.id){<option [value]="location.id">{{location.name}}</option>}</select></label>
      <label>С<input type="date" [(ngModel)]="from" (change)="load()"></label>
      <label>По<input type="date" [(ngModel)]="to" (change)="load()"></label>
    </div>
    @if(error()){<p class="error">{{error()}}</p>}
    @if(stats();as data){
      <div class="metric-grid">
        <article><span>Сыграло</span><b>{{data.summary.player_plays}}</b><small>участий в играх</small></article>
        <article><span>Уникальных</span><b>{{data.summary.identified_unique_players}}</b><small>по защищённому идентификатору</small></article>
        <article><span>Без email</span><b>{{data.summary.anonymous_player_plays}}</b><small>учтены без повторной связи</small></article>
        <article><span>Между локациями</span><b>{{data.summary.cross_location_players}}</b><small>сыграли более чем на одной площадке</small></article>
        <article><span>Сессий</span><b>{{data.summary.sessions}}</b><small>за выбранный период</small></article>
      </div>
      <div class="breakdowns">
        <article><h3>По локациям</h3>@for(row of data.byLocation;track row.location_id){<div class="bar-row"><span>{{row.location}}</span><b>{{row.player_plays}}</b><small>{{row.sessions}} сесс.</small></div>}@empty{<p>Нет данных</p>}</article>
        <article><h3>По зонам</h3>@for(row of data.byZone;track row.room_id){<div class="bar-row"><span>{{row.zone}}</span><b>{{row.player_plays}}</b><small>{{row.sessions}} сесс.</small></div>}@empty{<p>Нет данных</p>}</article>
        <article><h3>По играм</h3>@for(row of data.byGame;track row.game_id){<div class="bar-row"><span>{{row.game}}</span><b>{{row.player_plays}}</b><small>{{row.sessions}} сесс.</small></div>}@empty{<p>Нет данных</p>}</article>
        <article><h3>По билетам</h3>@for(row of data.byProduct;track row.product){<div class="bar-row"><span>{{row.product}}</span><b>{{row.player_plays}}</b><small>{{row.sessions}} сесс.</small></div>}@empty{<p>Нет данных</p>}</article>
      </div>
    }
    <div class="list-head"><h3>История сессий</h3><span>Последние 250 запусков</span></div>
    <div class="session-list">
      @for(item of sessions();track item.id){<article>
        <div class="when"><b>{{item.started_at?(item.started_at|date:'dd.MM.yyyy'):"—"}}</b><span>{{item.started_at?(item.started_at|date:'HH:mm'):"—"}}</span></div>
        <div class="place"><strong>{{item.game_name||"Игра не выбрана"}}</strong><span>{{item.location_name}} · {{item.room_name}}</span></div>
        <div class="players"><b>{{item.player_count}}</b><span>игроков</span></div>
        <div class="duration"><b>{{duration(item.elapsed_seconds)}}</b><span>время</span></div>
        <span class="status" [class.running]="item.status==='RUNNING'" [class.finished]="item.status==='FINISHED'">{{status(item.status)}}</span>
        @if(canManageSessions()){<div class="row-actions"><button class="secondary edit-session" (click)="editSession(item)">Изменить</button>@if(isOwner()&&(item.sheet_sync_payload&&item.sheet_sync_status!=='SYNCED'||item.booking_id)){<details class="row-menu"><summary aria-label="Дополнительные действия" title="Дополнительные действия">•••</summary><div>@if(item.sheet_sync_payload&&item.sheet_sync_status!=='SYNCED'){<button class="sync" (click)="retrySheetSync(item)" [disabled]="syncingId()===item.id">{{syncingId()===item.id?'Отправляем…':'Отправить в таблицу'}}</button>}@if(item.booking_id){<button class="rollback" (click)="rollbackBookingRecord(item)" [disabled]="rollingBackId()===item.id">{{rollingBackId()===item.id?'Откатываем…':'Откатить запись'}}</button>}<button class="danger" (click)="deleteSession(item)">Удалить сессию</button></div></details>}@else if(isOwner()){<button class="icon-delete" aria-label="Удалить сессию" title="Удалить сессию" (click)="deleteSession(item)">×</button>}</div>}
      </article>}@empty{@if(!loading()){<div class="empty"><b>Сессий за этот период нет</b><span>Измените фильтр локации или даты.</span></div>}}
    </div>
  </section></main>
  @if (canManageSessions()) {
    <app-editor-drawer [opened]="showForm()" [busy]="savingSession()" [error]="sessionError()"
      [heading]="editingId() ? 'Изменить сессию' : 'Добавить сессию'" (dismissed)="closeForm()">
      <form class="drawer-form" id="session-editor-form" #sessionForm="ngForm" (ngSubmit)="sessionForm.valid && saveSession()">
      <label>Комната<select name="room" [(ngModel)]="draft.roomId" required>@for(room of scopedRooms();track room.id){<option [value]="room.id">{{room.location_name}} · {{room.name}}</option>}</select></label>
      <label>Игра<select name="game" [(ngModel)]="draft.gameId"><option value="">Не выбрана</option>@for(game of gamesForRoom(draft.roomId);track game.id){<option [value]="game.id">{{game.name}}</option>}</select></label>
      <label>Начало<input name="startedAt" type="datetime-local" [(ngModel)]="draft.startedAt" required></label>
      <label>Окончание<input name="endedAt" type="datetime-local" [(ngModel)]="draft.endedAt"></label>
      <label>Статус<select name="status" [(ngModel)]="draft.status"><option value="RUNNING">Идёт</option><option value="PAUSED">Пауза</option><option value="FINISHED">Завершена</option><option value="CANCELLED">Отменена</option></select></label>
      </form>
      <button drawerActions drawerPrimary type="submit" form="session-editor-form" [disabled]="savingSession() || sessionForm.invalid">
        {{ savingSession() ? "Сохраняем…" : editingId() ? "Сохранить" : "Создать сессию" }}
      </button>
    </app-editor-drawer>
  }`,
  styles:[`
    .secondary{background:#eef1f6;color:#344054;box-shadow:none}.rollback{background:#fff7ed;color:#b54708;box-shadow:none}.header-actions,.row-actions{display:flex;gap:8px}.filters{display:grid;grid-template-columns:minmax(240px,1fr) 180px 180px;gap:12px;margin:24px 0;padding:18px;background:#fff;border:1px solid var(--line);border-radius:14px}
    .metric-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}.metric-grid article,.breakdowns article{padding:20px;background:#fff;border:1px solid var(--line);border-radius:15px;box-shadow:0 8px 24px #19213a08}.metric-grid span,.metric-grid small{display:block;color:var(--muted)}.metric-grid b{display:block;margin:8px 0 4px;font-size:30px}.metric-grid small{font-size:11px}
    .breakdowns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:14px}.breakdowns h3{margin:0 0 14px}.breakdowns p{color:var(--muted)}.bar-row{display:grid;grid-template-columns:minmax(0,1fr) auto 72px;gap:10px;padding:10px 0;border-top:1px solid #eef0f4}.bar-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar-row small{color:var(--muted);text-align:right}
    .list-head{display:flex;justify-content:space-between;align-items:center;margin:28px 0 12px}.list-head h3{margin:0}.list-head span{color:var(--muted);font-size:12px}.session-list{display:grid;gap:9px}.session-list article{display:grid;grid-template-columns:110px minmax(220px,1fr) 100px 110px 110px auto;gap:16px;align-items:center;padding:16px 18px;background:#fff;border:1px solid var(--line);border-radius:13px}.when b,.when span,.place strong,.place span,.players b,.players span,.duration b,.duration span{display:block}.when span,.place span,.players span,.duration span{margin-top:4px;color:var(--muted);font-size:11px}.players b,.duration b{font-size:16px}.status{justify-self:end;padding:7px 10px;border-radius:999px;background:#f2f4f7;color:#475467;font-size:10px;font-weight:800}.status.running{background:#e8f8ef;color:#087443}.status.finished{background:#eef4ff;color:#3448a5}.row-actions{position:relative;justify-content:flex-end}.row-actions button{padding:8px}.row-menu{position:relative}.row-menu summary{display:grid;width:38px;height:38px;place-items:center;border:1px solid var(--line);border-radius:10px;background:#f8fafc;color:#475467;cursor:pointer;font-size:17px;font-weight:900;letter-spacing:1px;list-style:none}.row-menu summary::-webkit-details-marker{display:none}.row-menu summary:hover{background:#eef1f6}.row-menu>div{position:absolute;z-index:10;right:0;top:calc(100% + 7px);display:grid;min-width:210px;gap:4px;padding:6px;border:1px solid var(--line);border-radius:12px;background:#fff;box-shadow:0 12px 30px #10182822}.row-menu>div button{width:100%;padding:9px 10px;text-align:left;box-shadow:none}.row-menu .danger{background:#fff1f2;color:#b42318}.icon-delete{width:38px;height:38px;padding:0!important;border:1px solid #f2b8bf;background:#fff;color:#b42318;box-shadow:none}:host-context(.dark-theme) .row-menu summary{border-color:#364258;background:#1c2636;color:#d8dfeb}:host-context(.dark-theme) .row-menu summary:hover{background:#253149}:host-context(.dark-theme) .row-menu>div{border-color:#344156;background:#111927;box-shadow:0 16px 36px #0009}:host-context(.dark-theme) .row-menu>div .rollback{background:#332718;color:#f7c17c}:host-context(.dark-theme) .row-menu>div .danger{background:#321f28;color:#ffb4bd}:host-context(.dark-theme) .icon-delete{border-color:#733846;background:#261923;color:#ffb4bd}
    @media(max-width:1100px){.metric-grid{grid-template-columns:1fr 1fr}.breakdowns{grid-template-columns:1fr}.session-list article{grid-template-columns:90px 1fr 90px}.duration,.status{grid-column:auto}.status{justify-self:start}.row-actions{grid-column:2}}
    @media(max-width:700px){.filters,.metric-grid{grid-template-columns:1fr}.filters{padding:15px}.session-list article{grid-template-columns:64px minmax(0,1fr);padding:14px 12px}.players,.duration,.status{grid-column:2}.place span{overflow-wrap:anywhere}.row-actions{display:grid;grid-template-columns:1fr;width:100%}.row-actions button{width:100%;min-height:40px}.bar-row{grid-template-columns:minmax(0,1fr) auto}.bar-row small{grid-column:1/-1;text-align:left}}
  `]
})
export class SessionsComponent{
  private http=inject(HttpClient);
  readonly scope=inject(LocationScopeService);
  private listing?:Subscription;
  locations=signal<Location[]>([]);rooms=signal<Room[]>([]);games=signal<Game[]>([]);sessions=signal<Session[]>([]);stats=signal<Statistics|null>(null);
  loading=signal(false);error=signal("");syncingId=signal<string|null>(null);rollingBackId=signal<string|null>(null);
  showForm=signal(false);editingId=signal<string|null>(null);
  readonly savingSession = signal(false);
  readonly sessionError = signal("");
  draft={roomId:"",gameId:"",startedAt:this.localDateTime(new Date()),endedAt:"",status:"RUNNING"};
  from=this.iso(new Date(Date.now()-30*86_400_000));to=this.iso(new Date());
  constructor(){
    forkJoin({locations:this.http.get<Location[]>("/api/locations"),rooms:this.http.get<Room[]>("/api/rooms"),games:this.http.get<Game[]>("/api/games")}).subscribe({
      next:result=>{this.locations.set(result.locations);this.rooms.set(result.rooms);this.games.set(result.games);this.draft.roomId=this.scopedRooms()[0]?.id||"";},
      error:()=>this.error.set("Не удалось загрузить доступные локации."),
    });
    effect(onCleanup=>{
      if(!this.scope.ready())return;
      const locationId=this.scope.locationId();
      untracked(()=>{this.sessions.set([]);this.stats.set(null);this.load(locationId);});
      onCleanup(()=>this.listing?.unsubscribe());
    });
  }
  load(locationId=this.scope.locationId()){
    this.listing?.unsubscribe();
    this.loading.set(true);this.error.set("");
    const query=new URLSearchParams({from:this.from,to:this.to});
    if(locationId)query.set("locationId",locationId);
    this.listing=forkJoin({sessions:this.http.get<Session[]>(`/api/sessions?${query}`),stats:this.http.get<Statistics>(`/api/statistics/players?${query}`)}).subscribe({
      next:result=>{this.sessions.set(result.sessions);this.stats.set(result.stats);this.loading.set(false);},
      error:()=>{this.loading.set(false);this.error.set("Не удалось загрузить историю сессий.");},
    });
  }
  scopedRooms(){
    const locationId=this.scope.locationId();
    return locationId ? this.rooms().filter(room=>room.location_id===locationId) : this.rooms();
  }
  duration(seconds:number|null){if(seconds===null)return"—";const hours=Math.floor(seconds/3600);const minutes=Math.floor(seconds%3600/60);return hours?`${hours} ч ${minutes} мин`:`${minutes} мин`;}
  status(value:string){return({RUNNING:"Идёт",PAUSED:"Пауза",FINISHED:"Завершена",CANCELLED:"Отменена"} as Record<string,string>)[value]||value;}
  category(value:string){return value==="UNKNOWN"?"Не указана":value;}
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
  deleteSession(item:Session){if(!confirm(`Удалить сессию ${item.room_name}? Это действие нельзя отменить.`))return;this.http.delete(`/api/sessions/${item.id}`).subscribe({next:()=>this.load(),error:()=>this.error.set("Не удалось удалить сессию.")});}
  retrySheetSync(item:Session){this.syncingId.set(item.id);this.error.set("");this.http.post(`/api/sessions/${item.id}/google-sheets/retry`,{}).subscribe({next:()=>{this.syncingId.set(null);this.load()},error:({error})=>{this.syncingId.set(null);this.error.set(error?.error==="SHEET_SYNC_DATA_MISSING"?"Для этой старой сессии недостаточно данных для повторной отправки.":"Google Таблица не приняла запись. Проверьте настройки локации.")}})}
  rollbackBookingRecord(item:Session){if(!confirm("Откатить запись? Сессия исчезнет, а списанные магниты вернутся на склад."))return;this.rollingBackId.set(item.id);this.error.set("");this.http.post(`/api/sessions/${item.id}/booking-record/rollback`,{}).subscribe({next:()=>{this.rollingBackId.set(null);this.load()},error:({error})=>{this.rollingBackId.set(null);this.error.set(error?.error==="GOOGLE_SHEETS_ROW_NOT_FOUND"?"Запись в таблице не найдена — сессия и магниты не были изменены.":"Не удалось удалить запись из Google Таблицы. Сессия и магниты не были изменены.")}})}
  private iso(date:Date){return date.toISOString().slice(0,10);}
  private localDateTime(date:Date){const shifted=new Date(date.getTime()-date.getTimezoneOffset()*60_000);return shifted.toISOString().slice(0,16);}
}
