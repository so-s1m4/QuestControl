import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { Component, effect, inject, signal, untracked } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { ActivatedRoute } from "@angular/router";
import { forkJoin, Subscription } from "rxjs";
import { LocationScopeService } from "../../core/location-scope.service";
import { buildWorkTimePdf } from "./work-time-pdf";

type User={id:string;display_name:string;is_active:boolean;location_ids?:string[]};
type Location={id:string;name:string};
type WorkTimeOptions={users:User[];locations:Location[]};
type Shift={id:string;user_id:string;user_name:string;location_id:string;location_name:string;starts_at:string;ends_at:string;responsibility:string};
type TimeEntry={id:string;user_id:string;user_name:string;location_id:string;location_name:string;booking_id:string|null;arrived_at:string;left_at:string;note:string|null;customer_name:string|null;product_name:string|null;booking_starts_at:string|null;room_name:string|null};
type BookingOption={id:string;customer_name:string;product_name:string|null;starts_at:string;ends_at:string;room_name:string;location_id:string};

@Component({selector:"app-work-schedules",standalone:true,imports:[FormsModule,RouterLink,DatePipe,EditorDrawerComponent],template:`
<main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a><a class="active" routerLink="/work-schedules">Графики работы</a><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
<section aria-label="График и учёт времени">
<header class="work-toolbar">
  <div class="page-tabs" role="group" aria-label="Раздел">
    <button type="button" [attr.aria-pressed]="activeView()==='time'" (click)="activeView.set('time')">Учёт времени</button>
    <button type="button" [attr.aria-pressed]="activeView()==='schedule'" (click)="activeView.set('schedule')">График</button>
  </div>
  @if (activeView()==='time') {
    <div class="work-actions">
      <input class="summary-month" type="month" aria-label="Месяц учёта" [(ngModel)]="summaryMonth" (ngModelChange)="loadMonthly()">
      @if (isOwner()) {
        <button type="button" class="pdf-button" aria-label="Скачать PDF" (click)="exportTimePdf()">PDF</button>
      }
      <button type="button" class="new-routine" aria-label="Добавить запись" title="Добавить запись" aria-haspopup="dialog" (click)="openTimeEntry()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        <span>Добавить запись</span>
      </button>
    </div>
  } @else if (canManageSchedules()) {
    <button type="button" class="new-routine" aria-haspopup="dialog" (click)="openNewShift()">＋ Новый график</button>
  }
</header>
@if(notice()){<p class="notice">{{notice()}}</p>}
@if(error()){<p class="error">{{error()}}</p>}
@if(activeView()==='schedule'){<div class="schedule-toolbar"><button class="today" (click)="goToday()">Сегодня</button><div class="week-nav"><button aria-label="Предыдущая неделя" (click)="moveWeek(-7)">←</button><b>{{weekLabel()}}</b><button aria-label="Следующая неделя" (click)="moveWeek(7)">→</button></div></div>@if(scheduleUsers().length){<div class="roster"><div class="roster-head"><span>Сотрудник</span>@for(day of days();track day.key){<div [class.today]="day.today"><b>{{dayTitle(day.date)}}</b><small>{{dayDate(day.date)}}</small></div>}</div>@for(person of scheduleUsers();track person.id){<div class="roster-row"><div class="person"><span>{{initials(person.name)}}</span><b>{{person.name}}</b></div>@for(day of days();track day.key){<div class="roster-cell" [class.today]="day.today">@for(s of shiftsForUserDay(person.id,day.key);track s.id){<article><div class="shift-head"><time>{{s.starts_at|date:'HH:mm'}}–{{s.ends_at|date:'HH:mm'}}</time>@if(canManageSchedules()){<button aria-label="Изменить смену" title="Изменить смену" (click)="editShift(s)">✎</button>}</div><strong>{{s.responsibility}}</strong><span>⌖ {{locationLabel(s.location_name)}}</span></article>}@empty{<i>—</i>}</div>}</div>}</div>}@else{<div class="empty-week"><span>☕</span><b>На этой неделе смен пока нет</b><p>Добавьте повторяющийся график или отдельную смену.</p>@if(canManageSchedules()){<button (click)="openNewShift()">＋ Добавить график</button>}</div>}}
@else {
  <div class="time-section">
    @if (monthlyEntries().length) {
      <details class="month-summary">
        <summary>
          <span class="team-total">Всего <strong>{{formatMinutes(monthTotalMinutes())}}</strong></span>
          <span class="employee-summary">По сотрудникам
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </span>
        </summary>
        <ul>
          @for (item of monthlySummary(); track item.userId) {
            <li><span>{{item.userName}}</span><strong>{{formatMinutes(item.minutes)}}</strong></li>
          }
        </ul>
      </details>
    }
    <h2 class="records-title">Записи</h2>
    <div class="time-table">
      @if (monthlyEntries().length) {
        <div class="time-head"><span>Сотрудник</span><span>Пришёл</span><span>Ушёл</span><span>Время</span><span>Локация</span><span>Бронь</span><span></span></div>
      }
      @for (entry of monthlyEntries(); track entry.id) {
        <article>
          <b>{{entry.user_name}}</b><time>{{entry.arrived_at|date:'dd.MM, HH:mm'}}</time><time>{{entry.left_at|date:'dd.MM, HH:mm'}}</time>
          <strong>{{duration(entry)}}</strong><span>{{locationLabel(entry.location_name)}}</span>
          <div class="booking-ref">
            @if (entry.booking_id) {
              <b>{{entry.customer_name}}</b><small>{{entry.booking_starts_at|date:'dd.MM, HH:mm'}} · {{entry.room_name}}</small>
            } @else {<i>Без привязки</i>}
          </div>
          <button type="button" aria-label="Удалить запись" title="Удалить запись" (click)="removeTimeEntry(entry)">×</button>
        </article>
      } @empty {<p>Записей за выбранный месяц пока нет.</p>}
    </div>
  </div>
}
</section></main>
<app-editor-drawer [opened]="modalOpen()" [busy]="saving()" [error]="error()"
  [heading]="editingShift() ? 'Изменить смену' : 'Новый график'" (dismissed)="closeShiftModal()">
<form id="shift-editor-form" class="drawer-form" (ngSubmit)="addShift()"><label>Сотрудник<select name="user" [(ngModel)]="userId" required><option value="">Выберите сотрудника</option>@for(u of users();track u.id){<option [value]="u.id">{{u.display_name}}</option>}</select></label><label>Локация<select name="location" [(ngModel)]="locationId" required><option value="">Выберите локацию</option>@for(l of locations();track l.id){<option [value]="l.id">{{l.name}}</option>}</select></label><label class="responsibility">За что отвечает<input name="responsibility" [(ngModel)]="responsibility" placeholder="Например: ресепшен, VR-зона" required></label>
@if(editingShift()){<section class="series-edit"><label class="series-toggle"><input name="applySeries" type="checkbox" [(ngModel)]="applySeriesEdit"> Изменить весь график в периоде</label>@if(applySeriesEdit){<div class="weekday-block"><div><span>Новые дни работы</span><div class="quick-days"><button type="button" (click)="setSeriesWeekdays([1,2,3,4,5])">Будни</button><button type="button" (click)="setSeriesWeekdays([6,7])">Выходные</button><button type="button" (click)="setSeriesWeekdays([1,2,3,4,5,6,7])">Каждый день</button></div></div><div class="weekday-picker">@for(day of weekdayOptions;track day.value){<button type="button" [class.active]="seriesWeekdays.includes(day.value)" (click)="toggleSeriesWeekday(day.value)">{{day.label}}</button>}</div></div><div class="two-cols"><label>С<input name="editFrom" type="date" [(ngModel)]="editFrom" required></label><label>По<input name="editTo" type="date" [(ngModel)]="editTo" required></label></div>}<small>В указанный период старые дни графика будут заменены выбранными. Остальные смены сотрудника не изменятся.</small></section>}
@if(recurring){<div class="weekday-block"><div><span>Дни недели</span><div class="quick-days"><button type="button" (click)="setWeekdays([1,2,3,4,5])">Будни</button><button type="button" (click)="setWeekdays([6,7])">Выходные</button><button type="button" (click)="setWeekdays([1,2,3,4,5,6,7])">Каждый день</button></div></div><div class="weekday-picker">@for(day of weekdayOptions;track day.value){<button type="button" [class.active]="weekdays.includes(day.value)" (click)="toggleWeekday(day.value)">{{day.label}}</button>}</div></div><div class="two-cols"><label>Период с<input name="repeatFrom" type="date" [(ngModel)]="repeatFrom" required></label><label>По<input name="repeatTo" type="date" [(ngModel)]="repeatTo" required></label></div><div class="two-cols"><label>Начало<input name="startTime" type="time" [(ngModel)]="startTime" required></label><label>Конец<input name="endTime" type="time" [(ngModel)]="endTime" required></label></div>}@else{<div class="two-cols"><label>Начало<input name="start" type="datetime-local" [(ngModel)]="startsAt" required></label><label>Конец<input name="end" type="datetime-local" [(ngModel)]="endsAt" required></label></div>}
</form>
<button drawerActions drawerPrimary type="submit" form="shift-editor-form" [disabled]="saving()">{{saving()?"Сохраняем…":editingShift()?"Сохранить изменения":recurring?"Создать график":"Добавить смену"}}</button>
</app-editor-drawer>
<app-editor-drawer [opened]="timeModalOpen()" [busy]="savingTime()" [error]="error()"
  heading="Добавить рабочее время" (dismissed)="timeModalOpen.set(false)">
<form id="time-entry-form" class="drawer-form time-editor" (ngSubmit)="saveTimeEntry()">
<div class="time-person-grid"><label>Сотрудник<select name="timeUser" [(ngModel)]="timeUserId" required><option value="">Выберите сотрудника</option>@for(u of users();track u.id){<option [value]="u.id">{{u.display_name}}</option>}</select></label><label>Локация<select name="timeLocation" [(ngModel)]="timeLocationId" (ngModelChange)="timeBookingId='';loadBookingOptions()" required><option value="">Выберите локацию</option>@for(l of locations();track l.id){<option [value]="l.id">{{l.name}}</option>}</select></label></div><section class="drawer-group time-date-card"><div><span class="field-kicker">ДЕНЬ СМЕНЫ</span><b>Когда работал сотрудник?</b><small>Брони подгружаются только за эту дату.</small></div><label><input name="timeDate" type="date" aria-label="Дата смены" [(ngModel)]="timeEntryDate" (ngModelChange)="dateChanged()" required></label></section><section class="drawer-group time-booking-card"><div class="booking-card-heading"><div><span class="field-kicker">БРОНЬ · НЕОБЯЗАТЕЛЬНО</span><b>Связать с визитом</b></div><span class="booking-count">{{bookingOptions().length}}</span></div><label class="booking-select"><select name="booking" [(ngModel)]="timeBookingId" (ngModelChange)="bookingChanged($event)"><option value="">Не привязывать к брони</option>@for(b of bookingOptions();track b.id){<option [value]="b.id">{{bookingOptionLabel(b)}}</option>}</select></label><small>Выбор брони сразу поставит запас: 30 минут до начала и 30 минут после.</small></section><section class="drawer-group time-range"><div class="time-range-heading"><div><span class="field-kicker">ВРЕМЯ</span><b>Фактическая смена</b></div><span>Можно вручную указать больше 2 часов</span></div><div class="two-cols"><label><span>Пришёл</span><input name="arrivedTime" type="time" [(ngModel)]="arrivedTime" required></label><i aria-hidden="true">→</i><label><span>Ушёл</span><input name="leftTime" type="time" [(ngModel)]="leftTime" required></label></div></section><label class="responsibility time-note"><span>Комментарий <em>необязательно</em></span><input name="timeNote" [(ngModel)]="timeNote" placeholder="Например: подготовка VR-зоны"></label></form>
<button drawerActions drawerPrimary type="submit" form="time-entry-form" [disabled]="savingTime()">{{savingTime()?"Сохраняем…":"Сохранить часы"}}</button>
</app-editor-drawer>
`,styles:[`
.work-toolbar {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 14px;
}
.page-tabs {
  display: flex;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--qc-line);
  border-radius: 12px;
}
.page-tabs button {
  min-height: 36px;
  padding: 6px 12px;
  white-space: nowrap;
}
.work-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.work-actions button, .summary-month {
  min-height: 44px;
}
.work-actions button {
  padding: 8px 12px;
  white-space: nowrap;
}
.summary-month {
  width: 168px;
  min-width: 0;
  padding: 8px 10px;
}
.work-actions .new-routine {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.work-actions svg, .employee-summary svg {
  flex: none;
  width: 16px;
  height: 16px;
}
.schedule-toolbar{position:relative;display:flex;align-items:center;justify-content:center;margin-top:18px}.week-nav{display:flex;align-items:center;gap:12px}.week-nav button,.schedule-toolbar .today{padding:8px 12px;box-shadow:none}.week-nav b{min-width:170px;text-align:center}.schedule-toolbar .today{position:absolute;left:0;background:#eef0ff;color:var(--primary)}.notice{color:var(--success);font-weight:700}.roster{margin-top:12px;overflow:auto;border:1px solid #e1e5ec;border-radius:15px;background:#fff;box-shadow:0 8px 28px #18213a0a}.roster-head,.roster-row{display:grid;grid-template-columns:170px repeat(7,minmax(115px,1fr));min-width:980px}.roster-head{position:sticky;top:0;z-index:2;background:#f8f9fc;border-bottom:1px solid #e1e5ec}.roster-head>span,.roster-head>div{padding:11px 12px;border-right:1px solid #e7e9ef}.roster-head>span{color:#8a93a3;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}.roster-head>div{display:flex;align-items:baseline;justify-content:space-between}.roster-head b{text-transform:capitalize}.roster-head small{color:#8a93a3}.roster-head .today{background:#eff0ff;color:var(--primary)}.roster-row{min-height:96px;border-bottom:1px solid #edf0f4}.roster-row:last-child{border-bottom:0}.person{display:flex;align-items:center;gap:9px;padding:13px;border-right:1px solid #e7e9ef;background:#fcfcfd}.person>span{display:grid;flex:none;width:32px;height:32px;place-items:center;border-radius:10px;background:#eceeff;color:#4c51bf;font-size:10px;font-weight:900}.person b{min-width:0;overflow:hidden;text-overflow:ellipsis}.roster-cell{display:grid;align-content:start;gap:5px;min-width:0;padding:7px;border-right:1px solid #edf0f4}.roster-cell:last-child{border-right:0}.roster-cell.today{background:#fafaff}.roster-cell>i{align-self:center;margin:auto;color:#c5cad3;font-style:normal}.roster-cell article{min-width:0;padding:8px;border:1px solid #dedffc;border-radius:9px;background:linear-gradient(145deg,#f6f6ff,#eeeefe)}.shift-head{display:flex;align-items:center;justify-content:space-between;gap:4px}.shift-head time{color:#3f4784;font-size:10px;font-weight:800}.shift-head button{flex:none;padding:0;background:transparent;box-shadow:none;color:#a9b1c0;font-size:15px;line-height:1;opacity:0}.roster-cell article:hover .shift-head button,.shift-head button:focus-visible{opacity:1}.shift-head button:hover:not(:disabled){color:var(--danger);box-shadow:none;transform:none}.roster-cell strong,.roster-cell article>span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.roster-cell strong{margin-top:5px;color:#222a43;font-size:10px}.roster-cell article>span{margin-top:3px;color:#7b8495;font-size:8px}.empty-week{display:grid;place-items:center;margin-top:18px;padding:52px 20px;border:1px dashed #cfd4df;border-radius:15px;background:#fff;text-align:center}.empty-week>span{font-size:30px}.empty-week b{margin-top:9px;font-size:16px}.empty-week p{margin:6px 0 16px;color:var(--muted)}
.month-summary {
  border: 1px solid var(--qc-line);
  border-radius: 12px;
  background: var(--qc-surface);
}
.month-summary summary, .month-summary li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
}
.month-summary summary {
  min-height: 44px;
  list-style: none;
  cursor: pointer;
}
.month-summary summary::-webkit-details-marker { display: none; }
.month-summary summary:focus-visible {
  outline: 2px solid var(--qc-focus);
  outline-offset: -2px;
  border-radius: inherit;
}
.team-total, .employee-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.employee-summary { color: var(--qc-muted); }
.month-summary[open] .employee-summary svg { transform: rotate(180deg); }
.month-summary ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.month-summary li { border-top: 1px solid var(--qc-line); }
.month-summary li span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.month-summary li strong { white-space: nowrap; }
.records-title {
  margin: 0;
  font-size: 15px;
}
.month-summary + .records-title { margin-top: 16px; }
.time-table{margin-top:10px;overflow:auto;border:1px solid #e1e5ec;border-radius:13px;background:#fff}.time-head,.time-table article{display:grid;grid-template-columns:1.1fr 110px 110px 75px 1fr 1.5fr 28px;min-width:880px;gap:10px;align-items:center;padding:11px 14px}.time-head{background:#f8f9fc;color:#8a93a3;font-size:9px;font-weight:800;text-transform:uppercase}.time-table article{border-top:1px solid #edf0f4}.time-table article time,.time-table article>span{color:#667085;font-size:10px}.time-table article>strong{color:#087443}.booking-ref b,.booking-ref small{display:block}.booking-ref small{margin-top:3px;color:#667085;font-size:9px}.booking-ref i{color:#98a2b3;font-size:10px}.time-table article>button{padding:0;background:transparent;box-shadow:none;color:#98a2b3;font-size:17px}.time-table>p{padding:24px;color:var(--muted);text-align:center}.error{color:var(--danger)}
.mode-switch{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:20px 0;padding:4px;border-radius:14px;background:#111214}.mode-switch button{background:transparent;box-shadow:none;color:#aaa}.mode-switch button.active{background:#303134;color:#fff}.booking-time-hint{color:#8f98a7;font-size:9px;font-weight:500}.responsibility,.weekday-block,.two-cols{grid-column:1/-1}.series-edit{grid-column:1/-1;display:grid;gap:12px;padding:15px;border:1px solid #41434a;border-radius:14px;background:#18191c}.series-edit .series-toggle{display:flex;align-items:center;gap:9px;color:#f2f3f5;font-weight:800}.series-edit .series-toggle input{width:16px;height:16px;accent-color:#686ff1}.series-edit small{color:#aeb6c6;line-height:1.45}.weekday-block{display:grid;gap:10px}.weekday-block>div:first-child{display:flex;align-items:center;justify-content:space-between;color:#b8b8bb;font-size:12px;font-weight:700}.quick-days{display:flex;gap:6px}.quick-days button{padding:6px 10px;background:#111214;box-shadow:none;color:#aaa}.weekday-picker{display:grid;grid-template-columns:repeat(7,1fr);gap:8px}.weekday-picker button{padding:12px 5px;border:1px solid #424348;background:#17181a;box-shadow:none;color:#aaa}.weekday-picker button.active{border-color:#fff;background:#f4f4f4;color:#14151a}.two-cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.field-kicker{display:block;color:var(--nav-muted);font-size:10px;font-weight:900;letter-spacing:.08em}.time-person-grid{display:grid;grid-template-columns:1fr 1fr;gap:13px}.time-date-card{display:flex;align-items:center;justify-content:space-between;gap:16px}.time-date-card>div{display:grid;gap:3px}.time-editor b{font-size:14px}.time-date-card small,.time-booking-card>small{color:var(--nav-muted);font-size:10px}.time-date-card label{min-width:175px}.booking-card-heading,.time-range-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:10px}.booking-card-heading>div,.time-range-heading>div{display:grid;gap:3px}.booking-count{padding:4px 9px;border-radius:999px;background:var(--nav-active);color:var(--nav-accent);font-size:11px;font-weight:800}.time-editor .booking-select{display:block}.time-editor .booking-select select{width:100%}.time-booking-card>small{display:block;margin-top:8px}.time-range-heading>span{color:var(--nav-muted);font-size:10px}.time-range .two-cols{position:relative;grid-column:auto;grid-template-columns:1fr 28px 1fr;gap:8px;align-items:end}.time-range .two-cols i{display:grid;height:45px;place-items:center;color:#838a9a;font-style:normal}.time-range label>span{font-size:10px}.time-note>span{display:flex;align-items:center;gap:6px}.time-note em{color:#98a1b0;font-size:9px;font-style:normal;font-weight:600}@media(max-width:760px){
.work-toolbar { display: grid; grid-template-columns: minmax(0, 1fr); }
.page-tabs button { flex: 1; min-height: 44px; }
.summary-month { flex: 1; width: auto; }
.work-actions .new-routine { min-width: 44px; }
.schedule-toolbar{justify-content:flex-end}.schedule-toolbar .today{left:0}.week-nav{gap:4px}.week-nav b{min-width:130px}.roster{margin-bottom:20px}.roster-head,.roster-row{grid-template-columns:130px repeat(7,125px);min-width:1005px}.shift-head button{opacity:1}.responsibility,.weekday-block,.two-cols{grid-column:1}.weekday-picker{grid-template-columns:repeat(4,1fr)}.quick-days{flex-wrap:wrap}.weekday-block>div:first-child{align-items:start;flex-direction:column;gap:8px}.two-cols{grid-template-columns:1fr}.time-person-grid{grid-template-columns:1fr}.time-date-card{align-items:stretch;flex-direction:column}.time-date-card label{min-width:0}.time-range .two-cols{grid-template-columns:1fr 20px 1fr}.time-editor .responsibility,.time-editor .two-cols{grid-column:1/-1}}
@media (max-width: 400px) { .work-actions .new-routine span { display: none; } }
`]})
export class WorkSchedulesComponent{
 private readonly scope=inject(LocationScopeService);
 private rosterRequest?:Subscription;
 private monthRequest?:Subscription;
 private http=inject(HttpClient);private route=inject(ActivatedRoute);activeView=signal<"schedule"|"time">("time");users=signal<User[]>([]);locations=signal<Location[]>([]);shifts=signal<Shift[]>([]);timeEntries=signal<TimeEntry[]>([]);monthlyEntries=signal<TimeEntry[]>([]);bookingOptions=signal<BookingOption[]>([]);saving=signal(false);savingTime=signal(false);error=signal("");notice=signal("");modalOpen=signal(false);timeModalOpen=signal(false);editingShift=signal<Shift|null>(null);weekStart=signal(this.monday(new Date()));summaryMonth=this.localDate(new Date()).slice(0,7);userId="";locationId="";startsAt="";endsAt="";responsibility="";recurring=true;repeatFrom=this.localDate(new Date());repeatTo=this.localDate(new Date());startTime="09:00";endTime="18:00";weekdays:number[]=[];applySeriesEdit=true;sourceWeekdays:number[]=[];seriesWeekdays:number[]=[];editFrom="";editTo="";timeUserId="";timeLocationId="";timeBookingId="";timeEntryDate="";arrivedTime="";leftTime="";timeNote="";weekdayOptions=[{value:1,label:"Пн"},{value:2,label:"Вт"},{value:3,label:"Ср"},{value:4,label:"Чт"},{value:5,label:"Пт"},{value:6,label:"Сб"},{value:7,label:"Вс"}];
 constructor(){
  this.http.get<WorkTimeOptions>("/api/work-time-options").subscribe({
   next:r=>{this.users.set(r.users.filter(u=>u.is_active));this.locations.set(r.locations);this.locationId=this.scope.locationId()||r.locations[0]?.id||"";if(this.route.snapshot.queryParamMap.get("time")==="1"){this.activeView.set("time");this.openTimeEntry()}},
   error:()=>this.error.set("Не удалось загрузить сотрудников и локации."),
  });
  effect(onCleanup=>{
   if(!this.scope.ready())return;
   const locationId=this.scope.locationId();
   untracked(()=>{this.shifts.set([]);this.timeEntries.set([]);this.monthlyEntries.set([]);this.load(locationId);this.loadMonthly(locationId);});
   onCleanup(()=>{this.rosterRequest?.unsubscribe();this.monthRequest?.unsubscribe();});
  });
 }
 monday(value:Date){const d=new Date(value);d.setHours(0,0,0,0);return d;}
 localDate(d:Date){const copy=new Date(d.getTime()-d.getTimezoneOffset()*60000);return copy.toISOString().slice(0,10)}
 days(){return Array.from({length:7},(_,i)=>{const date=new Date(this.weekStart());date.setDate(date.getDate()+i);return{date,key:this.localDate(date),today:this.localDate(date)===this.localDate(new Date())}})}
 weekLabel(){const d=this.days();return `${d[0].date.toLocaleDateString("ru-RU",{day:"numeric",month:"short"})} — ${d[6].date.toLocaleDateString("ru-RU",{day:"numeric",month:"short"})}`}
 dayTitle(date:Date){return date.toLocaleDateString("ru-RU",{weekday:"short"})}
 dayDate(date:Date){return date.toLocaleDateString("ru-RU",{day:"numeric",month:"short"})}
 locationLabel(name:string){return name.replace(/_/g," ")}
 moveWeek(days:number){const d=new Date(this.weekStart());d.setDate(d.getDate()+days);this.weekStart.set(d);this.load()}
 goToday(){this.weekStart.set(this.monday(new Date()));this.load()}
 private periodParams(from:string,to:string,locationId:string):Record<string,string>{
  return locationId ? {from,to,locationId} : {from,to};
 }
 load(locationId=this.scope.locationId()){
  this.rosterRequest?.unsubscribe();
  const dates=this.days();
  const params=this.periodParams(dates[0].key,dates[6].key,locationId);
  this.rosterRequest=forkJoin({shifts:this.http.get<Shift[]>("/api/work-schedules",{params}),entries:this.http.get<TimeEntry[]>("/api/work-time-entries",{params})})
   .subscribe({next:r=>{this.shifts.set(r.shifts);this.timeEntries.set(r.entries)},error:()=>this.error.set("Не удалось загрузить график или учёт времени.")});
 }
 loadMonthly(locationId=this.scope.locationId()){
  if(!/^\d{4}-\d{2}$/.test(this.summaryMonth))return;
  this.monthRequest?.unsubscribe();
  const from=`${this.summaryMonth}-01`,date=new Date(`${from}T00:00:00Z`),to=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).toISOString().slice(0,10);
  this.monthRequest=this.http.get<TimeEntry[]>("/api/work-time-entries",{params:this.periodParams(from,to,locationId)})
   .subscribe({next:entries=>this.monthlyEntries.set(entries),error:()=>this.error.set("Не удалось загрузить месячный итог.")});
 }
 entryMinutes(entry:TimeEntry){return Math.max(0,Math.round((new Date(entry.left_at).getTime()-new Date(entry.arrived_at).getTime())/60000))}
 workedMinutes(entries:TimeEntry[]){const intervals=entries.map(entry=>[new Date(entry.arrived_at).getTime(),new Date(entry.left_at).getTime()] as [number,number]).filter(([start,end])=>end>start).sort((a,b)=>a[0]-b[0]);let total=0,currentStart=0,currentEnd=0;for(const [start,end] of intervals){if(!currentEnd){currentStart=start;currentEnd=end}else if(start<=currentEnd){currentEnd=Math.max(currentEnd,end)}else{total+=currentEnd-currentStart;currentStart=start;currentEnd=end}}if(currentEnd)total+=currentEnd-currentStart;return Math.round(total/60000)}
 monthTotalMinutes(){return this.monthlySummary().reduce((sum,item)=>sum+item.minutes,0)}
 monthlySummary(){const groups=new Map<string,{userId:string;userName:string;items:TimeEntry[]}>();for(const entry of this.monthlyEntries()){const group=groups.get(entry.user_id)||{userId:entry.user_id,userName:entry.user_name,items:[]};group.items.push(entry);groups.set(entry.user_id,group)}return [...groups.values()].map(group=>({userId:group.userId,userName:group.userName,minutes:this.workedMinutes(group.items)})).sort((a,b)=>b.minutes-a.minutes)}
 formatMinutes(minutes:number){return `${Math.floor(minutes/60)} ч ${minutes%60} мин`}
 monthTitle(){return new Date(`${this.summaryMonth}-01T12:00:00`).toLocaleDateString("ru-RU",{month:"long",year:"numeric"})}
 shiftsFor(day:string){return this.shifts().filter(s=>this.localDate(new Date(s.starts_at))===day)}
 scheduleUsers(){const map=new Map<string,string>();for(const shift of this.shifts())map.set(shift.user_id,shift.user_name);return [...map].map(([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,"ru"))}
 shiftsForUserDay(userId:string,day:string){return this.shifts().filter(s=>s.user_id===userId&&this.localDate(new Date(s.starts_at))===day)}
 initials(name:string){return name.split(/\s+/).slice(0,2).map(part=>part[0]).join("").toUpperCase()}
 duration(entry:TimeEntry){return this.formatMinutes(this.entryMinutes(entry))}
 token(){try{return JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1]))}catch{return {}}}
 currentUserId(){return String(this.token().sub||"")}
 openTimeEntry(){const now=new Date(),left=new Date(now.getTime()+8*3600000);this.timeUserId=this.users().find(user=>user.id===this.currentUserId())?.id||this.users()[0]?.id||"";this.timeLocationId=this.scope.locationId()||this.locations()[0]?.id||"";this.timeEntryDate=this.localDate(now);this.arrivedTime=this.localTime(now);this.leftTime=this.localTime(left);this.timeBookingId="";this.timeNote="";this.timeModalOpen.set(true);this.loadBookingOptions()}
 localDateTime(date:Date){return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)}
 localTime(date:Date){return this.localDateTime(date).slice(11,16)}
 dateChanged(){this.timeBookingId="";this.loadBookingOptions()}
 loadBookingOptions(){if(!this.timeLocationId||!this.timeEntryDate)return;this.http.get<BookingOption[]>(`/api/work-time-bookings?from=${this.timeEntryDate}&to=${this.timeEntryDate}&locationId=${this.timeLocationId}`).subscribe({next:b=>this.bookingOptions.set(b),error:()=>this.bookingOptions.set([])})}
 bookingOptionLabel(booking:BookingOption){return `${new Date(booking.starts_at).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})} · ${booking.customer_name} · ${booking.room_name}`}
 bookingChanged(bookingId:string){if(!bookingId)return;const booking=this.bookingOptions().find(item=>item.id===bookingId);if(!booking)return;const arrived=new Date(new Date(booking.starts_at).getTime()-30*60000),left=new Date(new Date(booking.ends_at).getTime()+30*60000);this.timeEntryDate=this.localDate(arrived);this.arrivedTime=this.localTime(arrived);this.leftTime=this.localTime(left)}
 saveTimeEntry(){if(!this.timeUserId||!this.timeLocationId||!this.timeEntryDate||!this.arrivedTime||!this.leftTime)return;const arrivedAt=new Date(`${this.timeEntryDate}T${this.arrivedTime}`),leftAt=new Date(`${this.timeEntryDate}T${this.leftTime}`);if(leftAt<=arrivedAt)leftAt.setDate(leftAt.getDate()+1);this.savingTime.set(true);this.error.set("");const booking=this.bookingOptions().find(item=>item.id===this.timeBookingId);const bookingSnapshot=booking?{reference:booking.id,customerName:booking.customer_name,productName:booking.product_name,startsAt:new Date(booking.starts_at).toISOString(),roomName:booking.room_name}:null;this.http.post("/api/work-time-entries",{userId:this.timeUserId,locationId:this.timeLocationId,bookingId:this.timeBookingId||null,bookingSnapshot,arrivedAt:arrivedAt.toISOString(),leftAt:leftAt.toISOString(),note:this.timeNote.trim()||null}).subscribe({next:()=>{this.savingTime.set(false);this.timeModalOpen.set(false);this.notice.set("Рабочее время сохранено.");this.load();this.loadMonthly()},error:()=>{this.savingTime.set(false);this.error.set("Не удалось сохранить рабочее время.")}})}
 removeTimeEntry(entry:TimeEntry){this.http.delete(`/api/work-time-entries/${entry.id}`).subscribe({next:()=>{this.timeEntries.update(items=>items.filter(item=>item.id!==entry.id));this.monthlyEntries.update(items=>items.filter(item=>item.id!==entry.id))},error:()=>this.error.set("Не удалось удалить запись времени.")})}
 isOwner(){try{return JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1])).role==="OWNER"}catch{return false}}
 canManageSchedules(){try{return ["OWNER","ADMIN"].includes(JSON.parse(atob((sessionStorage.getItem("access_token")||"").split(".")[1])).role)}catch{return false}}
 async exportTimePdf(){const pdfMake=(await import("pdfmake/build/pdfmake")).default;const fonts=(await import("pdfmake/build/vfs_fonts")).default;pdfMake.vfs=fonts;pdfMake.createPdf(buildWorkTimePdf({generatedAt:new Date().toISOString(),period:this.monthTitle(),entries:this.monthlyEntries()})).download(`uchet-vremeni-${this.summaryMonth}.pdf`)}
 toggleWeekday(day:number){this.weekdays=this.weekdays.includes(day)?this.weekdays.filter(value=>value!==day):[...this.weekdays,day].sort()}
 setWeekdays(days:number[]){this.weekdays=[...days]}
 toggleSeriesWeekday(day:number){this.seriesWeekdays=this.seriesWeekdays.includes(day)?this.seriesWeekdays.filter(value=>value!==day):[...this.seriesWeekdays,day].sort()}
 setSeriesWeekdays(days:number[]){this.seriesWeekdays=[...days]}
 openNewShift(){this.editingShift.set(null);this.recurring=true;this.userId="";this.responsibility="";this.modalOpen.set(true)}
 closeShiftModal(){this.modalOpen.set(false);this.editingShift.set(null)}
 weekdayOf(date:Date){return date.getDay()||7}
 editShift(shift:Shift){const from=new Date(shift.starts_at),to=new Date(from);to.setFullYear(to.getFullYear()+1);const startsAt=this.localTime(from),endsAt=this.localTime(new Date(shift.ends_at));const source=[...new Set(this.shifts().filter(item=>item.user_id===shift.user_id&&item.location_id===shift.location_id&&item.responsibility===shift.responsibility&&this.localTime(new Date(item.starts_at))===startsAt&&this.localTime(new Date(item.ends_at))===endsAt).map(item=>this.weekdayOf(new Date(item.starts_at))))].sort();this.editingShift.set(shift);this.recurring=false;this.applySeriesEdit=true;this.sourceWeekdays=source.length?source:[this.weekdayOf(from)];this.seriesWeekdays=[...this.sourceWeekdays];this.editFrom=this.localDate(from);this.editTo=this.localDate(to);this.userId=shift.user_id;this.locationId=shift.location_id;this.startsAt=this.localDateTime(from);this.endsAt=this.localDateTime(new Date(shift.ends_at));this.responsibility=shift.responsibility;this.modalOpen.set(true)}
 addShift(){if(!this.userId||!this.locationId||!this.responsibility.trim())return;const editing=this.editingShift();if(editing){if(!this.startsAt||!this.endsAt||this.applySeriesEdit&&(!this.editFrom||!this.editTo||!this.seriesWeekdays.length))return;this.saving.set(true);this.error.set("");this.notice.set("");const body={userId:this.userId,locationId:this.locationId,startsAt:new Date(this.startsAt).toISOString(),endsAt:new Date(this.endsAt).toISOString(),responsibility:this.responsibility.trim()};const request=this.applySeriesEdit?this.http.patch<{updated:number;created:number;removed:number}>(`/api/work-schedules/${editing.id}/series`,{...body,from:this.editFrom,to:this.editTo,sourceWeekdays:this.sourceWeekdays,weekdays:this.seriesWeekdays}):this.http.patch(`/api/work-schedules/${editing.id}`,body);request.subscribe({next:(result:any)=>{this.saving.set(false);this.closeShiftModal();this.notice.set(this.applySeriesEdit?`График обновлён: ${result.updated} изменено, ${result.created} добавлено, ${result.removed} убрано.`:"Смена изменена.");this.load()},error:({status})=>{this.saving.set(false);this.error.set(status===409?"У сотрудника уже есть смена в это время.":"Не удалось изменить смену.")}});return}if(this.recurring){this.addRecurring();return}if(!this.startsAt||!this.endsAt)return;this.saving.set(true);this.error.set("");this.notice.set("");this.http.post("/api/work-schedules",{userId:this.userId,locationId:this.locationId,startsAt:new Date(this.startsAt).toISOString(),endsAt:new Date(this.endsAt).toISOString(),responsibility:this.responsibility.trim()}).subscribe({next:()=>{this.saving.set(false);this.closeShiftModal();this.responsibility="";this.notice.set("Смена добавлена.");this.load()},error:({status})=>{this.saving.set(false);this.error.set(status===409?"У сотрудника уже есть смена в это время.":"Не удалось добавить смену.")}})}
 addRecurring(){if(!this.repeatFrom||!this.repeatTo||!this.weekdays.length){this.error.set("Выберите период и хотя бы один день недели.");return}this.saving.set(true);this.error.set("");this.notice.set("");this.http.post<{created:number;skipped:number}>("/api/work-schedules/recurring",{userId:this.userId,locationId:this.locationId,from:this.repeatFrom,to:this.repeatTo,weekdays:this.weekdays,startsAt:this.startTime,endsAt:this.endTime,responsibility:this.responsibility.trim()}).subscribe({next:r=>{this.saving.set(false);this.modalOpen.set(false);this.notice.set(`Создано смен: ${r.created}${r.skipped?`. Пропущено пересечений: ${r.skipped}.`:"."}`);this.load()},error:()=>{this.saving.set(false);this.error.set("Не удалось создать повторяющийся график. Проверьте даты и время.")}})}
 remove(s:Shift){this.http.delete(`/api/work-schedules/${s.id}`).subscribe({next:()=>this.shifts.update(items=>items.filter(i=>i.id!==s.id)),error:()=>this.error.set("Не удалось удалить смену.")})}
}
