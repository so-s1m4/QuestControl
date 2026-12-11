import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { Component, computed, DestroyRef, effect, ElementRef, inject, signal, untracked, viewChild } from "@angular/core";
import { DatePipe, DecimalPipe, NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import QRCode from "qrcode";
import { catchError, forkJoin, map, of, type Subscription } from "rxjs";
import { LocationScopeService } from "../../core/location-scope.service";

type Booking = {
  id: string;
  location_id: string;
  room_id: string;
  room_name: string;
  customer_name: string;
  customer_phone: string | null;
  starts_at: string;
  ends_at: string;
  players: number;
  amount_cents: number;
  currency: string;
  payment_status: string;
  session_id: string | null;
  session_status: string | null;
  confirmed: boolean;
};
type CheckedInPlayer = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  age: number | null;
  birthdayDaysAgo: number | null;
  waiverAccepted: boolean;
};
type CheckInError = {
  code: string;
  participantNumber: number | null;
  fields: string[];
  upstreamStatus: number | null;
  requestId: string;
  createdAt: string;
};
type Game = {
  id: string;
  name: string;
  room_id: string;
  room_name: string;
  location_id: string;
  location_external_id: string | null;
};
type ExternalBookingPayload = {
  id: string;
  rowKey?: string;
  incomplete?: boolean;
  canConfirm?: boolean;
  canImport?: boolean;
  localBookingId: string | null;
  sessionId: string | null;
  sessionStatus: string | null;
  gameId: string | null;
  selectedGameName: string | null;
  zoneName: string;
  suggestedGameName: string | null;
  requiresGameSelection: boolean;
  date: string;
  startsAt: string;
  endsAt: string;
  status: string;
  statusDisplay: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  productName: string;
  players: number | null;
  amountCents: number | null;
  pricing?:{pricePerPerson:number;discountAmount:number;discountReason:string;promoCode:string;total:number} | null;
  currency: string;
  paymentStatus: string;
  paymentStatusDisplay: string;
  checkedIn: number | null;
  checkInTotal: number | null;
  checkInPending?: number;
  checkInPath: string;
  checkInErrors: CheckInError[];
  checkedInPlayers: CheckedInPlayer[];
  confirmed: boolean;
  sourceName?: string;
};
type ExternalBooking = ExternalBookingPayload & {
  rowKey: string;
  bookingKey: string;
  clubId: string | null;
  locationName: string;
};
type BookingSource = { id: string; locationExternalId: string };
type BookingFeed = { id: string; kind: "timeToGrow" | "generic"; locationId: string; locationName: string };
type BookingPeriod = { date: string } | { from: string; to: string };
type ExternalCatalog = { timeToGrow: { id: string }[]; sources: BookingSource[]; error: string };
type SessionInventoryItem={id:string;name:string;category:string;unit:string;quantity:number;game_id:string|null;recommended:boolean};

@Component({
  selector: "app-bookings",
  standalone: true,
  imports: [FormsModule, RouterLink, DatePipe, DecimalPipe, NgTemplateOutlet, EditorDrawerComponent],
  template: ` <main [class.calendar-mode]="showCalendar()">
    <aside>
      <h1>Q <span>QUESTCONTROL</span></h1>
      <nav>
        <a routerLink="/">Обзор</a
        ><a class="active" routerLink="/bookings">Бронирования</a
        ><a class="sessions-nav" routerLink="/sessions">Сессии</a
        ><a class="sessions-nav" routerLink="/work-schedules">Графики работы</a
        ><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a
        ><a routerLink="/inventory">Инвентарь</a
        ><a routerLink="/users">Пользователи</a>
      </nav>
    </aside>
    <section #bookingContent>
      @let localBookings = bookingsForView();
      <div [class.calendar-viewport]="showCalendar()">
        @if (externalError() || catalogError() || (showCalendar() && calendarErrors().length)) {
          <div [class.calendar-notices]="showCalendar()" role="status">
            @if (externalError()) { <p class="error">{{ externalError() }}</p> }
            @if (catalogError()) { <p class="error">{{ catalogError() }}</p> }
            @if (showCalendar()) {
              @for (message of calendarErrors(); track $index) { <p class="error">{{ message }}</p> }
            }
          </div>
        }
        @if (noBookingFeeds()) {
          <p class="muted" role="status">{{ allLocations() ? 'Для доступных локаций нет источников бронирований.' : 'Для выбранной локации нет доступного источника бронирований.' }}</p>
        } @else if (!bookingFeeds().length && externalLoading()) {
          <p class="muted" role="status">Загружаем бронирования…</p>
        }
        @if (showCalendar()) {
          <div class="calendar-card">
            <div class="calendar-head">
              <button
                class="month-arrow"
                aria-label="Предыдущий месяц"
                (click)="changeMonth(-1)"
              >
                ‹
              </button>
              <div>
                <h3>{{ monthTitle() }}</h3>
                <span
                  >{{ monthBookingCount() }}
                  {{ bookingWord(monthBookingCount()) }}</span
                >
              </div>
              <button type="button" class="today-button" (click)="goToday()">Сегодня</button>
              <button
                class="month-arrow"
                aria-label="Следующий месяц"
                (click)="changeMonth(1)"
              >
                ›
              </button>
            </div>
            <div class="weekdays">
              @for (day of weekDays; track day) {
                <span>{{ day }}</span>
              }
            </div>
            @if (calendarLoading()) {
              <div class="calendar-loading">Загружаем бронирования за месяц…</div>
            }
            <div class="calendar-grid" [class.loading]="calendarLoading()">
              @for (day of calendarDays(); track day.key) {
                @let count = day.bookings.length;
                <button
                  class="calendar-day"
                  [class.outside]="!day.currentMonth"
                  [class.today]="day.isToday"
                  [class.selected]="day.key === externalDate"
                  [attr.aria-current]="day.isToday ? 'date' : null"
                  [attr.aria-label]="(day.date | date: 'dd.MM.yyyy') + ', ' + count + ' ' + bookingWord(count)"
                  (click)="selectCalendarDay(day.key)"
                >
                  <span class="day-summary">
                    <span class="day-number">{{ day.date.getDate() }}</span>
                    @if (count) {
                      <span class="day-indicators" aria-hidden="true">
                        <span class="day-count count-total">{{ count }}</span>
                        @if (count > 1) { <span class="day-count count-after-one">+{{ count - 1 }}</span> }
                        @if (count > 2) { <span class="day-count count-after-two">+{{ count - 2 }}</span> }
                        @if (count > 3) { <span class="day-count count-after-three">+{{ count - 3 }}</span> }
                      </span>
                    }
                  </span>
                  @if (count) {
                    <span class="day-bookings">
                      @for (
                        booking of day.bookings.slice(0, 3);
                        track booking.rowKey
                      ) {
                        @let label = calendarBookingLabel(booking);
                        @let time = calendarBookingTime(booking.startsAt);
                        @let location = allLocations() ? booking.locationName : "";
                        <span class="calendar-entry"
                          [attr.title]="calendarBookingTitle(time, label, location, booking.incomplete)">
                          <span class="entry-time">{{ time || '—' }}</span>
                          @if (label) { <span class="entry-name">{{ label }}</span> }
                          @if (location) { <span class="entry-location">{{ location }}</span> }
                          @if (booking.incomplete) {
                            <svg class="entry-incomplete" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                              stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
                              <circle cx="8" cy="8" r="6" /><path d="M8 5v3.5m0 2.25h.01" />
                            </svg>
                          }
                        </span>
                      }
                    </span>
                  }
                </button>
              }
            </div>
            <div class="mobile-calendar-actions">
              <button type="button" (click)="goToday()">Сегодня</button>
              <button type="button" (click)="setViewMode('list')">
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M7 5h9M7 10h9M7 15h9M4 5h.01M4 10h.01M4 15h.01" />
                </svg>
                Список
              </button>
            </div>
          </div>
        }
      </div>
      @if (showCalendar() && undatedCalendarBookings().length) {
        <h4 class="booking-group-title">Без даты</h4>
        <div class="schedule external">
          @for (booking of undatedCalendarBookings(); track booking.rowKey) {
            <ng-container *ngTemplateOutlet="externalBookingCard; context: { $implicit: booking }"></ng-container>
          }
        </div>
      }
      @if (bookingFeeds().length && viewMode() === "list") {
        <div class="day-page-head">
          <div class="booking-day-controls">
            <input
              type="date"
              class="booking-list-date"
              aria-label="Дата броней"
              [(ngModel)]="externalDate"
              (ngModelChange)="loadExternal()"
            />
            <button type="button" class="back-calendar" (click)="openCalendar()">Календарь</button>
          </div>
          <div class="booking-day-info">
            <div>
              <span class="day-kicker">Расписание на день</span>
              <h3>{{ selectedDateTitle() }}</h3>
            </div>
            <span class="day-total">
              {{ externalBookings().length }} {{ bookingWord(externalBookings().length) }}
            </span>
          </div>
        </div>
        @if (externalLoading()) {
          <p class="muted">Загружаем расписание…</p>
        }
        @for (message of externalLoadErrors(); track $index) {
          <p class="error">{{ message }}</p>
        }
        @for (group of dailyBookingGroups(); track group.title) {
          @if (group.bookings.length) {
            @if (group.title) { <h4 class="booking-group-title">{{ group.title }}</h4> }
            <div class="schedule external">
              @for (booking of group.bookings; track booking.rowKey) {
                <ng-container *ngTemplateOutlet="externalBookingCard; context: { $implicit: booking }"></ng-container>
              }
            </div>
          }
        }
        @if (!externalBookings().length && !localBookings.length && !externalLoading() && !externalLoadErrors().length && !catalogError() && !externalError()) {
          <div class="schedule external">
            <div class="empty">
              <b>На эту дату бронирований нет</b>
              <span>Выберите другую дату.</span>
            </div>
          </div>
        }
      }
      <ng-template #externalBookingCard let-b>
            <article
              class="booking-card"
              [class.open]="expandedExternalId() === b.rowKey"
              role="button"
              tabindex="0"
              [attr.aria-expanded]="expandedExternalId() === b.rowKey"
              (click)="toggleExternalFromCard($event, b.rowKey)"
              (keydown.enter)="toggleExternalFromCard($event, b.rowKey)"
              (keydown.space)="toggleExternalFromCard($event, b.rowKey)"
            >
              <div class="date">
                <b>{{ b.startsAt || "—" }}</b>
                <span>{{ b.endsAt || "—" }}</span>
                <span class="pill payment-pill" [class.paid]="b.paymentStatus === 'paid'" [class.unpaid]="b.paymentStatus !== 'paid' && hasPaymentStatus(b)">
                  {{ b.paymentStatus === "paid" ? "Paid" : hasPaymentStatus(b) ? "Not Paid" : "Неизвестно" }}
                </span>
              </div>
              <div class="booking-main">
                @if (allLocations()) { <small class="booking-location">{{ b.locationName }}</small> }
                <strong>{{ b.customerName }}</strong
                ><span
                  >{{ b.zoneName }} · {{ b.productName }} ·
                  {{ b.players == null ? "Число игроков неизвестно" : b.players + " игроков" }} ·
                  {{ amountLabel(b) }}</span
                ><small>{{
                  b.selectedGameName ||
                    b.suggestedGameName ||
                    "Игра выбирается на месте"
                }}</small>
                @if (b.incomplete) { <small class="incomplete-booking">Неполные данные</small> }
              </div>
              @if (!isGenericBooking(b)) {
                <button class="confirmation" [class.confirmed]="b.confirmed"
                  [disabled]="b.canConfirm === false || confirmingId() === b.bookingKey"
                  [attr.title]="b.canConfirm === false ? 'Для подтверждения нужен идентификатор брони' : null"
                  (click)="toggleExternalConfirmation(b)">{{ b.confirmed ? "Подтверждено" : "Не подтверждено" }}</button>
              } @else { <span class="pill">{{ b.sourceName }}</span> }
              <span class="card-chevron" aria-hidden="true">⌄</span>
              @if (expandedExternalId() === b.rowKey) {
                <div class="booking-details">
                  <section>
                    <h4>Контакты бронирования</h4>
                    <dl>
                      <div>
                        <dt>Имя</dt>
                        <dd>{{ b.customerName }}</dd>
                      </div>
                      <div>
                        <dt>Телефон</dt>
                        <dd>{{ b.customerPhone || "—" }}</dd>
                      </div>
                      <div>
                        <dt>Email</dt>
                        <dd>{{ b.customerEmail || "—" }}</dd>
                      </div>
                      <div>
                        <dt>Оплата</dt>
                        <dd>
                          {{ hasPaymentStatus(b) ? b.paymentStatusDisplay : "Статус оплаты неизвестен" }} ·
                          {{ amountLabel(b) }}
                        </dd>
                      </div>
                    </dl>
                  </section>
                  <section>
                    <h4>
                      Прошли check-in
                      @if (b.checkedIn != null || b.checkInTotal != null) {
                        <span class="pill checkin">{{ b.checkedIn ?? "—" }}/{{ b.checkInTotal ?? "—" }}</span>
                      }
                    </h4>
                    @if (b.checkInPending) {
                      <p>{{ b.checkInPending }} анкет сохранено · ожидают автоматической отправки</p>
                    }
                    <div class="players">
                      @for (player of b.checkedInPlayers; track player.id) {
                        <div class="player">
                          <div class="player-title">
                            <strong>{{ player.name }}</strong>
                            @if (player.birthdayDaysAgo !== null) {
                              <span class="birthday">{{
                                birthdayLabel(player.birthdayDaysAgo)
                              }}</span>
                            }
                          </div>
                          <span>{{
                            player.phone ||
                              player.email ||
                              "Контакты не указаны"
                          }}</span
                          ><small
                            >{{
                              player.age !== null
                                ? ageLabel(player.age)
                                : "Возраст не указан"
                            }}
                            · Waiver:
                            {{
                              player.waiverAccepted ? "принят" : "не принят"
                            }}</small
                          >
                        </div>
                      } @empty {
                        <p class="muted">
                          Персональные данные check-in пока отсутствуют.
                        </p>
                      }
                    </div>
                    @if (b.checkInErrors.length) {
                      <div class="checkin-errors">
                        <strong>Ошибки отправки за последние 14 дней</strong>
                        @for (failure of b.checkInErrors; track failure.requestId) {
                          <div class="checkin-error-row">
                            <span>{{ checkInErrorLabel(failure) }}</span>
                            <small>{{ failure.createdAt | date:"dd.MM, HH:mm" }} · ID {{ failure.requestId }}</small>
                          </div>
                        }
                      </div>
                    }
                  </section>
                  @if(!isGenericBooking(b)){<section class="booking-controls">
                    <h4>Управление бронью</h4>
                    @if (b.canConfirm === false) {
                      <p class="muted">Для подтверждения нужен идентификатор брони.</p>
                    }
                    @if (b.checkInPath) {
                      <div class="control-group">
                        <span>Check-in гостей</span>
                        <button class="checkin-qr-button" (click)="openCheckInQr(b)">Показать QR-код</button>
                        <button class="checkin-link-button" (click)="copyCheckInLink(b)">{{ copiedCheckinId() === b.bookingKey ? "Ссылка скопирована ✓" : "Скопировать ссылку" }}</button>
                        <a class="control-link" [href]="checkInUrl(b)" target="_blank" rel="noopener">Открыть check-in ↗</a>
                      </div>
                      @if (b.players != null) {
                        <div class="control-group extra-guests-control">
                          <span>Больше гостей</span>
                          <p>В брони: {{ b.players }}. Укажите итоговое количество пришедших гостей.</p>
                          <label>Всего гостей
                            <input type="number" [min]="b.players + 1" step="1" [(ngModel)]="extraGuestTotals[b.bookingKey]" [disabled]="extraGuestBusyId() === b.bookingKey" />
                          </label>
                          <button class="extra-guests-button" type="button" (click)="authorizeExtraGuests(b)" [disabled]="extraGuestBusyId() === b.bookingKey">
                            {{ extraGuestBusyId() === b.bookingKey ? "Разрешаем…" : "Разрешить check-in" }}
                          </button>
                          @if (extraGuestMessage(b.bookingKey); as message) { <small [class.error-text]="extraGuestError(b.bookingKey)">{{ message }}</small> }
                        </div>
                      } @else {
                        <p class="muted">Для добавления гостей нужно знать их количество в брони.</p>
                      }
                    } @else {
                      <p class="muted">Для check-in нужны данные бронирования.</p>
                    }
                    <div class="control-group">
                      <span>Игровая сессия</span>
                      @if (b.sessionId) {
                        <div class="session-state"><span class="pill live">{{ sessionStatusLabel(b.sessionStatus) }}</span></div>
                        @if (b.sessionStatus === "RUNNING") {
                          <button class="ghost" (click)="sessionExternal(b, 'PAUSE')">Поставить на паузу</button>
                        }
                        @if (b.sessionStatus === "PAUSED") {
                          <button class="ghost" (click)="sessionExternal(b, 'RESUME')">Продолжить сессию</button>
                        }
                        @if (b.sessionStatus !== "FINISHED" && b.sessionStatus !== "CANCELLED") {
                          <button class="danger" (click)="sessionExternal(b, 'FINISH')">Завершить сессию</button>
                        }
                      } @else if (canRecordSession(b)) {
                        <button class="start-session" (click)="openSessionRecord(b)">Записать игру</button>
                      } @else {
                        <p class="muted">Для записи игры нужны данные бронирования.</p>
                      }
                    </div>
                  </section>}@else{<section class="booking-controls"><h4>Источник</h4><p>Бронь получена через {{b.sourceName}}. Управление check-in и игровой сессией для этого API пока не включено.</p></section>}
                </div>
              }
            </article>
      </ng-template>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      @if (localBookings.length) {
        @if (showCalendar()) {
          <button type="button" class="mobile-local-bookings" aria-controls="local-booking-list"
            [attr.aria-expanded]="mobileLocalBookingsOpen()" (click)="mobileLocalBookingsOpen.set(!mobileLocalBookingsOpen())">
            Брони QuestControl
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
              stroke-linejoin="round" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg>
          </button>
        }
        <div id="local-booking-list" class="schedule" [class.mobile-local-collapsed]="showCalendar() && !mobileLocalBookingsOpen()">
          @for (b of localBookings; track b.id) {
            <article>
              <div class="date">
                <b>{{ b.starts_at | date: "HH:mm" }}</b
                ><span>{{ b.starts_at | date: "dd MMM" }}</span>
              </div>
              <div class="booking-main">
                @if (allLocations()) { <small class="booking-location">{{ locationNames().get(b.location_id) || 'Неизвестная локация' }}</small> }
                <strong>{{ b.customer_name }}</strong
                ><span
                  >{{ b.room_name }} · {{ b.players }} игроков ·
                  {{ b.amount_cents / 100 }} {{ b.currency }}</span
                >
              </div>
              <span class="pill">{{ b.payment_status }}</span>
              <button class="confirmation" [class.confirmed]="b.confirmed" [disabled]="confirmingId() === b.id" (click)="toggleConfirmation(b)">{{ b.confirmed ? "Подтверждено" : "Не подтверждено" }}</button>
              @if (b.session_id) {
                <div class="session-actions">
                  <span class="pill live">{{ b.session_status }}</span>
                  @if (b.session_status === "RUNNING") {
                    <button class="ghost" (click)="session(b, 'PAUSE')">
                      Пауза
                    </button>
                  }
                  @if (b.session_status === "PAUSED") {
                    <button class="ghost" (click)="session(b, 'RESUME')">
                      Продолжить
                    </button>
                  }
                  @if (b.session_status !== "FINISHED") {
                    <button class="danger" (click)="session(b, 'FINISH')">
                      Завершить
                    </button>
                  }
                </div>
              } @else {
                <button
                  class="start-icon"
                  (click)="start(b)"
                  aria-label="Начать игру"
                  title="Начать игру"
                >
                  ▶
                </button>
              }
            </article>
          }
        </div>
      }
    </section>
  </main>
  @if (qrBooking(); as booking) {
    <div class="qr-backdrop" (click)="closeCheckInQr()">
      <div class="qr-dialog" role="dialog" aria-modal="true" aria-labelledby="checkin-qr-title" (click)="$event.stopPropagation()">
        <button class="qr-close" type="button" aria-label="Закрыть" (click)="closeCheckInQr()">×</button>
        <span class="qr-kicker">Персональный check-in</span>
        <h3 id="checkin-qr-title">{{ booking.customerName }}</h3>
        <p>@if (allLocations()) { {{ booking.locationName }} · }{{ booking.date || "Без даты" }} · {{ booking.startsAt || "Без времени" }} · {{ booking.productName }}</p>
        <div class="qr-image-wrap">
          @if (qrLoading()) {
            <span>Создаём QR-код…</span>
          } @else if (checkInQrDataUrl()) {
            <img [src]="checkInQrDataUrl()" alt="QR-код защищённой ссылки check-in" />
          }
        </div>
        <strong class="qr-hint">Наведите камеру телефона — откроется check-in только этой брони</strong>
        <div class="qr-actions">
          <button type="button" (click)="copyCheckInLink(booking)">{{ copiedCheckinId() === booking.bookingKey ? "Ссылка скопирована ✓" : "Скопировать ссылку" }}</button>
          @if (checkInQrDataUrl()) {
            <a [href]="checkInQrDataUrl()" [download]="checkInQrFilename(booking)">Скачать PNG</a>
          }
        </div>
      </div>
    </div>
  }
  <app-editor-drawer [opened]="!!recordBooking()" heading="Записать игру" [busy]="recordSaving()"
    [error]="recordError()" (dismissed)="closeSessionRecord()">
    @if (recordBooking(); as booking) {
    <p class="record-context">{{booking.customerName}} · @if (allLocations()) { {{booking.locationName}} · }{{booking.date}}</p>
    <div class="record-form">
      <div class="game-picker"><div class="picker-title"><b>Какая игра?</b>@if(selectedGameName()){<span>✓ {{selectedGameName()}}</span>}</div><input type="search" [(ngModel)]="gameSearch" placeholder="Найти игру…"><div class="game-options">@for(game of filteredRecordGames(booking);track game.id){<button type="button" [class.selected]="recordDraft.gameId===game.id" (click)="selectRecordGame(game)">{{game.name}}</button>}@empty{<p>Игра не найдена</p>}</div></div>
      <label class="player-count">Игроков<input type="number" min="0" step="1" [(ngModel)]="recordDraft.playerCount"></label><label>Начало<input type="datetime-local" [(ngModel)]="recordDraft.startedAt"></label><label>Окончание<input type="datetime-local" [(ngModel)]="recordDraft.endedAt"></label><div class="record-duration"><span>Интервал записи · максимум 2 часа</span><b>{{recordDuration()}}</b></div>
      <div class="payment-fields"><div class="payment-source">Данные из брони</div><label>Цена за человека<select [(ngModel)]="recordDraft.pricePerPerson" disabled><option [ngValue]="recordDraft.pricePerPerson">{{recordDraft.pricePerPerson|number:'1.2-2'}} €</option></select></label><label>Скидка, €<input type="number" [ngModel]="recordDraft.discountAmount" readonly></label><label>Причина скидки<input type="text" [ngModel]="recordDraft.discountReason||'—'" readonly></label><label>Промокод<input type="text" [ngModel]="recordDraft.promoCode||'—'" readonly></label><div class="payment-total"><span>К оплате</span><b>{{recordTotal()|number:'1.2-2'}} €</b></div></div>
      <div class="magnet-title"><div><h4>Магниты</h4><p>{{deductionTotal()===0?'Без списания':deductionSummary()}}</p></div><b [class.complete]="deductionTotal()===recordDraft.playerCount">{{deductionTotal()}} / {{recordDraft.playerCount}}</b></div>
      <div class="magnet-suggestion">@if(deductionTotal()){<div class="chosen-magnets">@for(item of selectedMagnetItems();track item.id){<span><b>{{recordDeductions[item.id]}}×</b> {{item.name}}</span>}</div>}@else{<span>Магниты списываться не будут</span>}<button type="button" class="secondary" (click)="magnetEditorOpen.set(!magnetEditorOpen())">{{magnetEditorOpen()?'Готово':'Изменить списание'}}</button></div>
      @if(magnetEditorOpen()){<div class="magnet-list">@for(item of sessionInventory();track item.id){<div [class.recommended]="item.recommended"><span><b>{{item.name}}</b><small>{{item.recommended?'Подходит к игре · ':''}}остаток {{item.quantity}} {{item.unit}}</small></span><div class="stepper"><button type="button" (click)="changeDeduction(item,-1)">−</button><b>{{recordDeductions[item.id]||0}}</b><button type="button" (click)="changeDeduction(item,1)">+</button></div></div>}@empty{<p>На этой локации магнитов на складе нет.</p>}<button type="button" class="no-deduction" (click)="clearDeductions()">Не списывать магниты</button></div>}
    </div>
    }
    <button drawerActions drawerPrimary type="button" [disabled]="recordSaving()" (click)="saveSessionRecord()">
      {{recordSaving() ? "Записываем…" : "Записать сессию"}}
    </button>
  </app-editor-drawer>
  `,
  styles: [
    `
      .mobile-calendar-actions, .mobile-local-bookings { display: none; }
      .muted {
        color: var(--muted);
      }
      .calendar-card {
        position: relative;
        overflow: hidden;
        margin-top: 14px;
        background: #fff;
        border: 1px solid var(--line);
        border-radius: 16px;
        box-shadow: 0 10px 30px #19213a0a;
      }
      .calendar-head {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 18px 20px;
        border-bottom: 1px solid var(--line);
      }
      .calendar-head div {
        flex: 1;
      }
      .calendar-head h3 {
        margin: 0;
        font-size: 20px;
        text-transform: capitalize;
      }
      .calendar-head span {
        display: block;
        margin-top: 3px;
        color: var(--muted);
        font-size: 12px;
      }
      .month-arrow,
      .today-button {
        box-shadow: none;
      }
      .month-arrow {
        display: grid;
        place-items: center;
        width: 38px;
        height: 38px;
        padding: 0;
        background: #f1f3f8;
        color: #344054;
        font-size: 26px;
      }
      .today-button {
        padding: 9px 13px;
        background: #eef0ff;
        color: var(--primary);
      }
      .weekdays,
      .calendar-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
      }
      .weekdays {
        padding: 0 10px;
        background: #fafbfc;
        border-bottom: 1px solid var(--line);
      }
      .weekdays span {
        padding: 10px;
        text-align: right;
        color: #8a94a6;
        font-size: 10px;
        font-weight: 800;
        text-transform: uppercase;
      }
      .calendar-grid.loading {
        opacity: 0.35;
      }
      .calendar-day {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 4px;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        padding: 6px;
        border: solid var(--qc-line);
        border-width: 0 1px 1px 0;
        border-radius: 0;
        background: var(--qc-surface);
        color: var(--qc-ink);
        text-align: left;
        box-shadow: none;
      }
      .calendar-day:nth-child(7n) {
        border-right: 0;
      }
      .calendar-day:hover {
        z-index: 1;
        transform: none;
      }
      .calendar-day.outside {
        background: var(--qc-inset);
        color: var(--qc-muted);
      }
      .calendar-day.today .day-number {
        background: var(--qc-ink);
        color: var(--qc-surface);
      }
      .day-summary {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: space-between;
        min-height: 23px;
      }
      .day-number {
        display: grid;
        place-items: center;
        width: 23px;
        height: 23px;
        border-radius: 50%;
        font-size: 13px;
        font-weight: 800;
        font-variant-numeric: tabular-nums;
      }
      .day-count {
        display: none;
        padding: 1px 5px;
        border-radius: 999px;
        background: var(--qc-control);
        color: var(--qc-muted);
        font-size: 10px;
        line-height: 15px;
        font-weight: 750;
      }
      .day-bookings {
        display: grid;
        gap: 2px;
        width: 100%;
      }
      .calendar-entry {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        min-height: 17px;
        overflow: hidden;
        padding: 0 5px;
        border-inline-start: 2px solid var(--qc-selected-line);
        border-radius: 3px;
        background: color-mix(in srgb, var(--qc-control) 58%, transparent);
        color: var(--qc-muted);
        font-size: 11px;
        line-height: 1.15;
        white-space: nowrap;
      }
      .entry-time {
        flex: 0 0 34px;
        color: var(--qc-ink);
        font-size: 12px;
        font-weight: 800;
        font-variant-numeric: tabular-nums;
      }
      .entry-name, .entry-location {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .entry-name { flex: 1; }
      .entry-location { max-width: 48%; font-size: 10px; }
      .entry-time + .entry-location { max-width: none; }
      .entry-incomplete {
        flex: none;
        width: 12px;
        height: 12px;
        margin-inline-start: auto;
        color: var(--booking-warning-ink);
      }
      .calendar-loading {
        position: absolute;
        z-index: 3;
        inset: 76px 0 auto;
        display: grid;
        place-items: center;
        height: 40px;
        background: #ffffffdd;
        color: var(--primary);
        font-weight: 700;
      }
      .day-page-head {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: start;
        gap: 12px 20px;
        margin-top: 18px;
        padding: 18px 20px;
        border: 1px solid var(--qc-line);
        border-radius: 14px;
        background: var(--qc-surface);
      }
      .booking-day-info {
        grid-area: 1 / 1;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px 16px;
      }
      .day-kicker {
        color: var(--muted);
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
      }
      .day-page-head h3 {
        margin: 4px 0 0;
        font-size: 22px;
        text-transform: capitalize;
      }
      .booking-day-controls {
        grid-area: 1 / 2;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .booking-list-date {
        order: 1;
        width: 156px;
        min-width: 0;
        min-height: 44px;
        padding: 8px 10px;
      }
      .booking-day-controls .back-calendar {
        min-height: 44px;
        padding: 8px 12px;
        white-space: nowrap;
      }
      .back-calendar {
        background: #eef0ff;
        color: var(--primary);
        box-shadow: none;
      }
      .day-total {
        padding: 8px 11px;
        border-radius: 999px;
        background: #e8f8ef;
        color: #087443;
        font-size: 11px;
        font-weight: 800;
      }
      .schedule {
        display: grid;
        gap: 10px;
        margin-top: 24px;
      }
      .schedule.external {
        margin-top: 12px;
        margin-bottom: 28px;
      }
      .booking-group-title {
        margin: 16px 0 0;
        color: var(--ink);
        font-size: 14px;
      }
      .schedule.external article {
        min-width: 0;
        overflow: hidden;
      }
      .schedule article {
        display: grid;
        grid-template-columns: 80px 1fr auto auto;
        gap: 16px;
        align-items: center;
        padding: 16px 18px;
        background: #fff;
        border: 1px solid var(--line);
        border-radius: 14px;
      }
      .schedule.external article {
        grid-template-columns: 80px 1fr auto auto;
      }
      .schedule article.open {
        border-color: #b9c5ee;
        box-shadow: 0 8px 28px rgba(52, 72, 165, 0.08);
      }
      .schedule.external .booking-card {
        cursor: pointer;
        transition: border-color .18s, box-shadow .18s, background .18s;
      }
      .schedule.external .booking-card:hover {
        border-color: #cbd3e7;
        background: #fcfcfe;
      }
      .schedule.external .booking-card:focus-visible {
        outline: 3px solid #7c83ff38;
        outline-offset: 2px;
      }
      .date b,
      .date span,
      .booking-main strong,
      .booking-main span,
      .booking-main small {
        display: block;
      }
      .date b {
        font-size: 20px;
      }
      .date span,
      .booking-main span,
      .booking-main small {
        margin-top: 4px;
        color: var(--muted);
      }
      .booking-main .incomplete-booking {
        color: var(--ink);
        font-weight: 700;
      }
      .pill {
        padding: 7px 10px;
        border-radius: 999px;
        background: #f2f4f7;
        font-size: 11px;
        font-weight: 700;
      }
      .pill.live,
      .pill.paid {
        background: #e8f8ef;
        color: #087443;
      }
      .confirmation { padding: 8px 11px; background: #fff1f0; border: 1px solid #f3c4c0; box-shadow: none; color: #b42318; font-size: 10px; white-space: nowrap; }
      .confirmation.confirmed { background: #e8f8ef; border-color: #a6dfbf; color: #087443; }
      .pill.checkin {
        background: #eef4ff;
        color: #3448a5;
      }
      .date .payment-pill {
        display: inline-flex;
        width: fit-content;
        margin-top: 9px;
        padding: 5px 7px;
        color: var(--muted);
        font-size: 8px;
        font-weight: 900;
        line-height: 1;
        text-transform: uppercase;
        white-space: nowrap;
      }
      .date .payment-pill.paid {
        border: 1px solid #a6dfbf;
        background: #e8f8ef;
        color: #087443;
      }
      .date .payment-pill.unpaid {
        border: 1px solid #e8ad00;
        background: #ffe052;
        box-shadow: 0 0 0 2px #ffd4262b, 0 3px 9px #d99b0030;
        color: #5b3a00;
      }
      .card-chevron {
        display: grid;
        place-items: center;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: #f0f2f6;
        color: #667085;
        font-size: 20px;
        line-height: 1;
        transition: transform .18s, background .18s;
      }
      article.open .card-chevron {
        background: #e9ecff;
        color: var(--primary);
        transform: rotate(180deg);
      }
      .start-icon {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        padding: 0;
        font-size: 14px;
      }
      .game-select {
        min-width: 180px;
      }
      .checkin-link-button {
        background: #fff0e9;
        color: #c43f08;
        box-shadow: none;
        white-space: nowrap;
      }
      .checkin-qr-button {
        background: #18243d;
        color: #fff;
        box-shadow: none;
        white-space: nowrap;
      }
      .extra-guests-control { background: #fff9ed; border-color: #f1d3a6; }
      .extra-guests-control p { margin: 0; color: #795619; font-size: 11px; line-height: 1.4; }
      .extra-guests-control label { display: grid; gap: 5px; color: #795619; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; }
      .extra-guests-control input { width: 100%; min-height: 38px; box-sizing: border-box; border: 1px solid #e3bd80; border-radius: 8px; background: #fff; padding: 8px 10px; color: #344054; font-size: 14px; font-weight: 700; }
      .extra-guests-button { background: #b54708; color: #fff; box-shadow: none; }
      .extra-guests-control small { color: #087443; font-size: 10px; line-height: 1.4; }
      .extra-guests-control small.error-text { color: #b42318; }
      .qr-backdrop {
        position: fixed;
        z-index: 1000;
        inset: 0;
        display: grid;
        place-items: center;
        padding: 24px;
        background: rgba(10, 16, 28, 0.72);
        backdrop-filter: blur(8px);
      }
      .qr-dialog {
        position: relative;
        width: min(440px, 100%);
        max-height: calc(100vh - 32px);
        overflow: auto;
        padding: 30px;
        border-radius: 22px;
        background: #fff;
        box-shadow: 0 28px 90px rgba(10, 20, 40, 0.35);
        text-align: center;
      }
      .qr-close {
        position: absolute;
        top: 12px;
        right: 12px;
        width: 36px;
        height: 36px;
        padding: 0;
        border-radius: 50%;
        background: #eef1f6;
        color: #344054;
        box-shadow: none;
        font-size: 22px;
      }
      .qr-kicker {
        color: #df4d12;
        font-size: 10px;
        font-weight: 900;
        letter-spacing: 0.14em;
        text-transform: uppercase;
      }
      .qr-dialog h3 {
        margin: 7px 34px 4px;
        color: #101828;
        font-size: 25px;
      }
      .qr-dialog > p {
        margin: 0 0 20px;
        color: #667085;
        font-size: 12px;
      }
      .qr-image-wrap {
        display: grid;
        place-items: center;
        width: min(310px, 100%);
        aspect-ratio: 1;
        margin: 0 auto;
        padding: 14px;
        border: 1px solid #e3e7ef;
        border-radius: 18px;
        background: #fff;
      }
      .qr-image-wrap img {
        display: block;
        width: 100%;
        height: auto;
      }
      .qr-image-wrap span {
        color: #667085;
        font-size: 12px;
      }
      .qr-hint {
        display: block;
        max-width: 320px;
        margin: 16px auto 20px;
        color: #475467;
        font-size: 12px;
        line-height: 1.5;
      }
      .qr-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .qr-actions button,
      .qr-actions a {
        display: grid;
        place-items: center;
        min-height: 42px;
        padding: 10px 12px;
        border: 0;
        border-radius: 9px;
        background: #465eea;
        color: #fff;
        box-shadow: none;
        font-size: 11px;
        font-weight: 800;
        text-decoration: none;
      }
      .qr-actions a {
        background: #fff0e9;
        color: #c43f08;
      }
      .booking-details {
        grid-column: 1/-1;
        display: grid;
        grid-template-columns: minmax(210px, 0.75fr) minmax(300px, 1.15fr) minmax(220px, 0.75fr);
        gap: 24px;
        padding-top: 18px;
        border-top: 1px solid var(--line);
      }
      .booking-details > section {
        min-width: 0;
        width: auto;
        max-width: none;
        margin: 0;
        padding: 0;
      }
      .booking-details h4 {
        margin: 0 0 12px;
      }
      .booking-details h4 .pill {
        margin-left: 8px;
      }
      .booking-details dl {
        display: grid;
        gap: 9px;
        margin: 0;
      }
      .booking-details dl div {
        display: grid;
        grid-template-columns: 85px 1fr;
        gap: 10px;
      }
      .booking-details dt {
        color: var(--muted);
      }
      .booking-details dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .booking-controls {
        padding-left: 24px !important;
        border-left: 1px solid var(--line);
      }
      .control-group {
        display: grid;
        gap: 8px;
        margin-top: 10px;
        padding: 13px;
        border: 1px solid #e7eaf0;
        border-radius: 11px;
        background: #f8f9fb;
      }
      .control-group > span {
        margin-bottom: 2px;
        color: #667085;
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .control-group button,
      .control-link,
      .control-group select {
        width: 100%;
        min-height: 38px;
      }
      .control-link {
        display: grid;
        place-items: center;
        border: 1px solid #d9deea;
        border-radius: 8px;
        background: #fff;
        color: #344054;
        font-size: 11px;
        font-weight: 700;
        text-decoration: none;
      }
      .start-session {
        background: #465eea;
        color: #fff;
        box-shadow: none;
      }
      :host-context(.dark-theme) .booking-controls { border-left-color: #293548; }
      :host-context(.dark-theme) .booking-controls h4 { color: #edf2fa; }
      :host-context(.dark-theme) .control-group { border-color: #293548; background: linear-gradient(145deg,#151f2e,#101824); box-shadow: inset 0 1px #ffffff08,0 12px 28px #00000020; }
      :host-context(.dark-theme) .control-group > span { color: #95a4bc; }
      :host-context(.dark-theme) .control-group p { color: #9aa6b8; }
      :host-context(.dark-theme) .checkin-qr-button { background: #202c42; border: 1px solid #3a4b68; color: #eef3fb; }
      :host-context(.dark-theme) .checkin-link-button { background: #2b211b; border: 1px solid #69412e; color: #f5b783; }
      :host-context(.dark-theme) .control-link { border-color: #344156; background: #111927; color: #cbd5e1; }
      :host-context(.dark-theme) .extra-guests-control { border-color: #4e4030; background: linear-gradient(145deg,#211c18,#151b25); }
      :host-context(.dark-theme) .extra-guests-control p,:host-context(.dark-theme) .extra-guests-control label { color: #c6a982; }
      :host-context(.dark-theme) .extra-guests-control input { border-color: #4a566a; background: #0d1521; color: #edf2fa; }
      :host-context(.dark-theme) .extra-guests-button { background: #b74d0b; border: 1px solid #dd6a1b; color: #fff; box-shadow: 0 7px 18px #7c310833; }
      :host-context(.dark-theme) .start-session { background: linear-gradient(135deg,#6975f5,#4e5de3); border: 1px solid #8590ff; box-shadow: 0 8px 20px #4f5de34a; }
      .session-state {
        display: flex;
      }
      .players {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }
      .player {
        padding: 11px 12px;
        border-radius: 10px;
        background: #f7f8fb;
      }
      .player-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .player strong,
      .player span,
      .player small {
        display: block;
      }
      .player span,
      .player small {
        margin-top: 3px;
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .player-title .birthday {
        margin: 0;
        padding: 4px 7px;
        border-radius: 999px;
        background: #fff1c7;
        color: #8a5b00;
        font-size: 9px;
        font-weight: 800;
        white-space: nowrap;
      }
      :host-context(.dark-theme) .player {
        border: 1px solid #303030;
        background: linear-gradient(145deg,#1a1a1a,#141414);
        box-shadow: inset 0 1px #ffffff08;
      }
      :host-context(.dark-theme) .player strong { color: #f1f1ee; }
      :host-context(.dark-theme) .player > span { color: #c2c2bd; }
      :host-context(.dark-theme) .player > small { color: #92928e; }
      :host-context(.dark-theme) .player-title .birthday {
        border: 1px solid #675020;
        background: #302714;
        color: #efc574;
      }
      .checkin-errors {
        display: grid;
        gap: 7px;
        grid-column: 1/-1;
        margin-top: 10px;
        padding: 12px;
        border: 1px solid #f0b59f;
        border-radius: 10px;
        background: #fff7f3;
      }
      .checkin-errors > strong { color: #9b3416; font-size: 11px; }
      .checkin-error-row { padding-top: 7px; border-top: 1px solid #f3d7cd; }
      .checkin-error-row span,.checkin-error-row small { display: block; }
      .checkin-error-row span { color: #6e2b16; font-size: 11px; font-weight: 700; }
      .checkin-error-row small { margin-top: 3px; color: #8b6d63; overflow-wrap: anywhere; }
      .session-actions {
        display: flex;
        align-items: center;
        gap: 7px;
      }
      .ghost {
        padding: 8px;
        background: #eef1f6;
        color: #344054;
        box-shadow: none;
      }
      @media (min-width: 761px) {
        .calendar-mode { min-height: 0; }
        .calendar-mode > section { padding-block: 0; }
        .calendar-viewport {
          display: flex;
          flex-direction: column;
          gap: 6px;
          height: calc(100dvh - var(--workspace-top-inset, 0px));
          padding-block: 12px var(--rail-inset, 24px);
        }
        .calendar-notices {
          max-height: min(96px, 18dvh);
          overflow: auto;
        }
        .calendar-notices p { margin: 0 0 4px; }
        .calendar-card {
          display: grid;
          grid-template-rows: auto auto minmax(0, 1fr);
          flex: 1;
          min-height: 0;
          margin: 0;
        }
        .calendar-head { padding: clamp(6px, 1.5dvh, 14px) 16px; }
        .weekdays { padding: 0; }
        .weekdays span { padding: 5px 6px; text-align: left; }
        .calendar-grid { grid-template-rows: repeat(6, minmax(0, 1fr)); }
        .calendar-day {
          container-type: size;
          padding: clamp(3px, 0.8dvh, 8px);
        }
        @container (height >= 82px) { .count-after-three { display: inline-block; } }
        @container (63px <= height < 82px) {
          .calendar-entry:nth-child(n + 3) { display: none; }
          .count-after-two { display: inline-block; }
        }
        @container (44px <= height < 63px) {
          .calendar-entry:nth-child(n + 2) { display: none; }
          .count-after-one { display: inline-block; }
        }
        @container (height < 44px) {
          .day-bookings { display: none; }
          .count-total { display: inline-block; }
        }
      }
      @media (max-width: 900px) {
        .schedule article {
          grid-template-columns: 64px 1fr;
        }
        .schedule.external article {
          grid-template-columns: 64px minmax(0, 1fr) auto 34px;
        }
        .schedule > article > button,
        .schedule > article > .pill,
        .session-actions {
          grid-column: 2;
          justify-self: start;
          flex-wrap: wrap;
        }
        .booking-details {
          grid-column: 1/-1;
          grid-template-columns: 1fr;
        }
        .booking-controls {
          padding: 18px 0 0 !important;
          border-top: 1px solid var(--line);
          border-left: 0;
        }
        .players {
          grid-template-columns: 1fr;
        }
      }
      @media (max-width: 760px) {
        .day-page-head { display: contents; }
        .booking-day-controls {
          position: sticky;
          z-index: 15;
          top: 0;
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          margin-bottom: 12px;
          padding: 8px;
          border: 1px solid var(--qc-line);
          border-radius: 14px;
          background: var(--qc-surface);
          box-shadow: 0 4px 12px var(--qc-shadow);
        }
        .booking-list-date {
          order: 0;
          display: block;
          width: 100%;
          appearance: none;
          -webkit-appearance: none;
        }
        .booking-list-date::-webkit-date-and-time-value { min-width: 0; text-align: left; }
        .booking-day-info {
          padding: 14px 16px;
          border: 1px solid var(--qc-line);
          border-radius: 14px;
          background: var(--qc-surface);
        }
        .qr-dialog {
          padding: 26px 18px 20px;
        }
        .qr-actions {
          grid-template-columns: 1fr;
        }
        .calendar-head {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 44px 44px;
          gap: 6px;
          padding: 12px 10px 10px 14px;
          border-bottom: 0;
        }
        .calendar-head > div {
          grid-column: 1;
          grid-row: 1;
          min-width: 0;
        }
        .calendar-head h3 {
          font-size: 19px;
          text-transform: none;
        }
        .calendar-head h3::first-letter { text-transform: uppercase; }
        .calendar-head span { margin-top: 1px; }
        .calendar-head .today-button { display: none; }
        .calendar-head .month-arrow {
          width: 44px;
          height: 44px;
          grid-row: 1;
          grid-column: 2;
        }
        .calendar-head .month-arrow:last-child { grid-column: 3; }
        .weekdays, .calendar-grid { padding-inline: 8px; }
        .weekdays { column-gap: 2px; border-bottom: 0; }
        .weekdays span { padding: 6px 0; text-align: center; }
        .calendar-grid { gap: 2px; padding-block: 0 8px; }
        .calendar-day {
          min-height: 46px;
          align-items: center;
          padding: 3px 0;
          border: 0;
          border-radius: 8px;
        }
        .day-summary { flex-direction: column; justify-content: start; gap: 1px; }
        .count-total { display: inline-block; padding-block: 0; }
        .day-indicators { line-height: 1; }
        .day-bookings { display: none; }
        .mobile-calendar-actions {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 5px 9px;
          border-top: 1px solid var(--qc-line);
        }
        .mobile-calendar-actions button {
          --qc-control: transparent;
          --qc-line: transparent;
          display: flex;
          align-items: center;
          gap: 6px;
          min-height: 44px;
          padding: 6px 9px;
          font-size: 13px;
        }
        .mobile-calendar-actions svg, .mobile-local-bookings svg { width: 17px; height: 17px; }
        .mobile-local-bookings {
          display: flex;
          align-items: center;
          justify-content: space-between;
          min-height: 44px;
          width: 100%;
          margin-top: 12px;
          padding: 7px 12px;
          border: 1px solid var(--qc-line);
          font-size: 13px;
        }
        .mobile-local-bookings[aria-expanded="true"] svg { transform: rotate(180deg); }
        .mobile-local-bookings + .schedule { margin-top: 10px; }
        .schedule.mobile-local-collapsed { display: none; }
        .schedule article {
          grid-template-columns: 58px minmax(0, 1fr);
          padding: 15px 13px;
        }
        .schedule.external article {
          grid-template-columns: 66px minmax(0, 1fr) 34px;
        }
        .schedule.external .confirmation { grid-column: 2; justify-self: start; }
        .schedule.external .card-chevron { grid-column: 3; grid-row: 1; }
        .schedule.external .booking-card { align-items: start; }
        .schedule.external .booking-main { padding-top: 1px; }
        .schedule.external .card-chevron { align-self: start; }
        .booking-main span,
        .booking-main small,
        .booking-details dd {
          overflow-wrap: anywhere;
        }
        .schedule > article > button,
        .schedule > article > .pill,
        .session-actions {
          width: 100%;
          justify-content: center;
        }
        .booking-details {
          grid-column: 1/-1;
          gap: 18px;
          padding-top: 18px;
        }
        .booking-details > section {
          min-width: 0;
        }
        .booking-controls button,
        .booking-controls .control-link,
      .booking-controls select {
          width: 100%;
          min-height: 44px;
        }
      }
.record-context{margin:0 0 16px;color:var(--nav-muted)}.record-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.record-form label{display:grid;gap:6px;font-weight:700}.record-form .player-count{grid-column:1/-1;width:180px}.record-duration{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:11px;background:#f5f7fa}.payment-fields{grid-column:1/-1;display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:14px;border:1px solid #e4e7ec;border-radius:12px;background:#fafbff}.payment-fields label{font-size:12px}.payment-total{display:flex;align-items:end;justify-content:space-between;padding:9px 11px;border-radius:9px;background:#eef2ff;color:#3448a5}.payment-total span{font-size:11px;font-weight:700}.payment-total b{font-size:18px}.magnet-title{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;margin-top:5px}.magnet-title h4,.magnet-title p{margin:0}.magnet-title p{margin-top:3px;color:#667085;font-size:11px}.magnet-title>b{padding:7px 10px;border-radius:9px;background:#fff1f2;color:#b42318}.magnet-title>b.complete{background:#ecfdf3;color:#067647}.magnet-list{grid-column:1/-1;display:grid;gap:7px}.magnet-list>label{display:grid;grid-template-columns:1fr 90px;align-items:center;padding:11px 13px;border:1px solid #e4e7ec;border-radius:11px}.magnet-list>label.recommended{border-color:#a7c8ff;background:#f5f8ff}.magnet-list span b,.magnet-list span small{display:block}.magnet-list span small{margin-top:3px;color:#667085;font-weight:400}@media(max-width:650px){.record-form{grid-template-columns:1fr;padding:18px}.record-form>*{grid-column:1/-1}.record-form .player-count{width:100%}.payment-fields{grid-template-columns:1fr}}
      .game-picker{grid-column:1/-1}.picker-title{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}.picker-title>span{padding:5px 8px;border-radius:8px;background:#ecfdf3;color:#067647;font-size:10px;font-weight:800}.game-options{display:flex;max-height:146px;flex-wrap:wrap;gap:7px;overflow:auto;margin-top:8px;padding:2px}.game-options button{padding:8px 11px;border:1px solid #e1e5ec;background:#fff;box-shadow:none;color:#475467}.game-options button.selected{border-color:#5d63dc;background:#eef0ff;color:#3f43b5;box-shadow:0 0 0 2px #6c72e51c}.magnet-suggestion{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px;border:1px solid #dfe4ec;border-radius:12px;background:#f8fafc}.chosen-magnets{display:flex;flex-wrap:wrap;gap:6px}.chosen-magnets span{padding:6px 9px;border-radius:8px;background:#eef0ff;color:#3f4784;font-size:11px}.magnet-list>div{display:grid;grid-template-columns:1fr auto;align-items:center;padding:10px 12px;border:1px solid #e4e7ec;border-radius:11px}.magnet-list>div.recommended{border-color:#a7c8ff;background:#f5f8ff}.stepper{display:grid;grid-template-columns:34px 34px 34px;align-items:center;text-align:center}.stepper button{width:34px;height:34px;padding:0;background:#eef1f6;box-shadow:none;color:#344054}.stepper b{font-size:14px}.no-deduction{justify-self:start;background:transparent;box-shadow:none;color:#b42318}






      :host-context(.dark-theme) .record-form label{color:#d8d8d4}
      :host-context(.dark-theme) .record-duration,:host-context(.dark-theme) .payment-fields,:host-context(.dark-theme) .magnet-suggestion{border:1px solid #333;background:linear-gradient(145deg,#191919,#141414);color:#d8d8d4}
      :host-context(.dark-theme) .record-duration span,:host-context(.dark-theme) .payment-source{color:#9b9b96}
      :host-context(.dark-theme) .payment-total{border:1px solid #3d4260;background:#202235;color:#c8ccff}
      :host-context(.dark-theme) .magnet-title p,:host-context(.dark-theme) .magnet-list span small{color:#999995}
      :host-context(.dark-theme) .game-options button,:host-context(.dark-theme) .magnet-list>div{border-color:#353535;background:#181818;color:#d4d4d0}
      :host-context(.dark-theme) .game-options button.selected,:host-context(.dark-theme) .magnet-list>div.recommended{border-color:#626aa0;background:#22253a;color:#e3e5ff}
      :host-context(.dark-theme) .chosen-magnets span{border:1px solid #454b76;background:#25283d;color:#d5d8ff}
      :host-context(.dark-theme) .stepper button{border:1px solid #3a3a3a;background:#222;color:#ededeb}
    `,
  ],
})
export class BookingsComponent {
  private http = inject(HttpClient);
  private scope = inject(LocationScopeService);
  private readonly bookingContent = viewChild<ElementRef<HTMLElement>>("bookingContent");
  private bookingsRequest?: Subscription;
  private calendarRequest?: Subscription;
  private externalRequest?: Subscription;
  private sessionInventoryRequest?: Subscription;
  private readonly catalog = signal<ExternalCatalog | null>(null);
  bookings = signal<Booking[]>([]);
  error = signal("");
  readonly allLocations = computed(() => !this.scope.locationId());
  readonly locationNames = computed(() => new Map(this.scope.locations().map(location => [location.id, location.name])));
  readonly bookingFeeds = computed(() => {
    const catalog = this.catalog();
    if (!catalog || !this.scope.ready()) return [];
    const locationId = this.scope.locationId();
    const feeds: BookingFeed[] = [];
    for (const location of this.scope.locations()) {
      if (!location.external_id || (locationId && location.id !== locationId)) continue;
      const club = catalog.timeToGrow.find(club => club.id === location.external_id);
      const source = club || catalog.sources.find(source => source.locationExternalId === location.external_id);
      if (source) feeds.push({
        id: source.id, kind: club ? "timeToGrow" : "generic", locationId: location.id, locationName: location.name,
      });
    }
    return feeds;
  });
  readonly noBookingFeeds = computed(() => this.scope.ready() && !!this.catalog() && !this.bookingFeeds().length);
  readonly catalogError = computed(() => this.allLocations() || this.noBookingFeeds() ? this.catalog()?.error || "" : "");
  externalBookings = signal<ExternalBooking[]>([]);
  dailyBookingGroups = computed(() => {
    const scheduled: ExternalBooking[] = [];
    const untimed: ExternalBooking[] = [];
    const undated: ExternalBooking[] = [];
    for (const booking of this.externalBookings()) {
      if (!booking.date) undated.push(booking);
      else if (!booking.startsAt) untimed.push(booking);
      else scheduled.push(booking);
    }
    return [
      { title: "", bookings: scheduled },
      { title: "Без времени", bookings: untimed },
      { title: "Без даты", bookings: undated },
    ];
  });
  externalLoading = signal(false);
  externalError = signal("");
  externalLoadErrors = signal<string[]>([]);
  expandedExternalId = signal<string | null>(null);
  copiedCheckinId = signal<string | null>(null);
  qrBooking = signal<ExternalBooking | null>(null);
  checkInQrDataUrl = signal("");
  qrLoading = signal(false);
  extraGuestTotals: Record<string, number | null> = {};
  extraGuestAuthorizations = signal<Record<string, string>>({});
  extraGuestMessages = signal<Record<string, { text: string; error: boolean }>>({});
  extraGuestBusyId = signal<string | null>(null);
  importingId = signal<string | null>(null);
  recordBooking=signal<ExternalBooking|null>(null);
  sessionInventory=signal<SessionInventoryItem[]>([]);
  recordSaving=signal(false);recordError=signal("");recordDeductions:Record<string,number>={};
  magnetEditorOpen=signal(false);gameSearch="";
  recordDraft={gameId:"",startedAt:"",endedAt:"",playerCount:0,pricePerPerson:0,discountAmount:0,discountReason:"",promoCode:""};
  confirmingId = signal<string | null>(null);
  externalDate = this.localDate(new Date());
  games = signal<Game[]>([]);
  selectedGames: Record<string, string> = {};
  viewMode = signal<"calendar" | "list">(
    typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches
      ? "list"
      : "calendar",
  );
  readonly showCalendar = computed(() => this.viewMode() === "calendar" && this.bookingFeeds().length > 0);
  readonly mobileLocalBookingsOpen = signal(false);
  calendarMonth = signal(
    new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  calendarBookings = signal<Record<string, ExternalBooking[]>>({});
  undatedCalendarBookings = signal<ExternalBooking[]>([]);
  calendarLoading = signal(false);
  calendarErrors = signal<string[]>([]);
  weekDays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  constructor() {
    effect(() => {
      if (!this.scope.ready()) return;
      const locationId = this.scope.locationId();
      untracked(() => this.load(locationId));
    });
    effect(() => {
      if (!this.catalog() || !this.scope.ready()) return;
      const feeds = this.bookingFeeds();
      untracked(() => {
        this.externalError.set("");
        this.expandedExternalId.set(null);
        this.closeCheckInQr();
        this.resetSessionRecord();
        this.loadExternal(feeds);
        this.loadCalendar(feeds);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.bookingsRequest?.unsubscribe();
      this.calendarRequest?.unsubscribe();
      this.externalRequest?.unsubscribe();
      this.sessionInventoryRequest?.unsubscribe();
    });
    this.loadExternalClubs();
    this.http
      .get<Game[]>("/api/games")
      .subscribe({ next: (games) => this.games.set(games) });
  }
  private localDate(date: Date) {
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  }
  private localDateTime(date: Date) {
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
  }
  load(locationId = this.scope.locationId()) {
    this.bookingsRequest?.unsubscribe();
    this.bookings.set([]);
    this.error.set("");
    this.bookingsRequest = this.http
      .get<Booking[]>("/api/bookings", { params: locationId ? { locationId } : {} })
      .subscribe({
        next: (b) => this.bookings.set(locationId ? b.filter(booking => booking.location_id === locationId) : b),
        error: () => this.error.set("Не удалось загрузить бронирования."),
      });
  }
  bookingsForView() {
    const bookings = this.bookings();
    if (this.viewMode() !== "list" || !this.bookingFeeds().length) return bookings;
    return bookings.filter(booking => this.localDate(new Date(booking.starts_at)) === this.externalDate);
  }
  loadExternalClubs() {
    this.externalLoading.set(true);
    forkJoin({
      grow: this.http.get<{ data: { id: string }[]; error?: string }>("/api/time-to-grow/clubs")
        .pipe(catchError((failure: HttpErrorResponse) => of({
          data: [],
          error: failure.status === 503 ? "Интеграция Time to Grow ещё не настроена." : "Не удалось загрузить клубы Time to Grow.",
        }))),
      generic: this.http.get<BookingSource[]>("/api/booking-sources").pipe(
        map(sources => ({ sources, error: "" })),
        catchError(() => of({ sources: [], error: "Не удалось загрузить список подключённых источников бронирований." })),
      ),
    }).subscribe(({ grow, generic }) => {
      this.catalog.set({
        timeToGrow: grow.data, sources: generic.sources,
        error: [grow.error, generic.error].filter(Boolean).join(" "),
      });
    });
  }
  monthTitle() {
    return new Intl.DateTimeFormat("ru-RU", {
      month: "long",
      year: "numeric",
    }).format(this.calendarMonth());
  }
  selectedDateTitle() {
    if (!this.externalDate) return "Выберите дату";
    return new Intl.DateTimeFormat("ru-RU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(`${this.externalDate}T12:00:00`));
  }
  monthBookingCount() {
    return Object.values(this.calendarBookings()).reduce(
      (sum, items) => sum + items.length,
      this.undatedCalendarBookings().length,
    );
  }
  bookingWord(count: number) {
    const mod10 = count % 10,
      mod100 = count % 100;
    return mod10 === 1 && mod100 !== 11
      ? "бронь"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "брони"
        : "броней";
  }
  calendarBookingLabel(booking: ExternalBooking) {
    const labels = [booking.customerName, booking.selectedGameName, booking.productName, booking.clubId ? booking.zoneName : ""];
    return labels.map(label => label?.trim()).find(label => label && label !== "Бронь" && label !== "—") ?? "";
  }
  calendarBookingTime(startsAt: string) {
    const time = /^\d{1,2}:\d{2}/.exec(startsAt?.trim() ?? "")?.[0];
    return time?.padStart(5, "0") ?? "";
  }
  calendarBookingTitle(time: string, label: string, location: string, incomplete?: boolean) {
    return [time || "Время не указано", label, location, incomplete ? "Неполные данные" : ""].filter(Boolean).join(" · ");
  }
  calendarDays() {
    const month = this.calendarMonth(),
      first = new Date(month.getFullYear(), month.getMonth(), 1),
      start = new Date(first);
    start.setDate(1 - ((first.getDay() + 6) % 7));
    const today = this.localDate(new Date());
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      const key = this.localDate(date);
      return {
        date,
        key,
        currentMonth: date.getMonth() === month.getMonth(),
        isToday: key === today,
        bookings: this.calendarBookings()[key] || [],
      };
    });
  }
  changeMonth(offset: number) {
    const month = this.calendarMonth();
    this.calendarMonth.set(
      new Date(month.getFullYear(), month.getMonth() + offset, 1),
    );
    this.loadCalendar();
  }
  openCalendar() {
    const date = this.externalDate;
    if (date && date.slice(0, 7) !== this.localDate(this.calendarMonth()).slice(0, 7)) {
      this.calendarMonth.set(new Date(`${date.slice(0, 7)}-01T12:00:00`));
      this.loadCalendar();
    }
    this.setViewMode("calendar");
  }
  goToday() {
    const now = new Date();
    this.calendarMonth.set(new Date(now.getFullYear(), now.getMonth(), 1));
    this.loadCalendar();
  }
  selectCalendarDay(date: string) {
    this.externalDate = date;
    this.setViewMode("list");
    this.loadExternal();
  }
  setViewMode(mode: "calendar" | "list") {
    this.viewMode.set(mode);
    this.mobileLocalBookingsOpen.set(false);
    this.bookingContent()?.nativeElement.scrollTo(0, 0);
    window.scrollTo(0, 0);
  }
  loadCalendar(feeds = this.bookingFeeds()) {
    this.calendarRequest?.unsubscribe();
    this.calendarErrors.set([]);
    this.calendarBookings.set({});
    this.undatedCalendarBookings.set([]);
    if (!feeds.length) {
      this.calendarLoading.set(false);
      return;
    }
    const month = this.calendarMonth(),
      days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const from = this.localDate(new Date(month.getFullYear(), month.getMonth(), 1));
    const to = this.localDate(new Date(month.getFullYear(), month.getMonth(), days));
    this.calendarLoading.set(true);
    this.calendarRequest = this.requestFeedBookings(feeds, { from, to }, "Не удалось загрузить календарь бронирований.")
      .subscribe(({ bookings, errors }) => {
        const byDate: Record<string, ExternalBooking[]> = {};
        const undated: ExternalBooking[] = [];
        for (const booking of bookings) {
          if (booking.date) (byDate[booking.date] ??= []).push(booking);
          else undated.push(booking);
        }
        this.calendarBookings.set(byDate);
        this.undatedCalendarBookings.set(undated);
        this.calendarErrors.set(errors);
        this.calendarLoading.set(false);
      });
  }
  loadExternal(feeds = this.bookingFeeds()) {
    this.externalRequest?.unsubscribe();
    this.expandedExternalId.set(null);
    this.externalBookings.set([]);
    this.externalLoadErrors.set([]);
    if (!this.externalDate || !feeds.length) {
      this.externalLoading.set(false);
      return;
    }
    this.externalLoading.set(true);
    this.externalError.set("");
    this.externalRequest = this.requestFeedBookings(feeds, { date: this.externalDate }, "Не удалось загрузить бронирования.")
      .subscribe(({ bookings, errors }) => {
        this.externalBookings.set(bookings);
        this.externalLoadErrors.set(errors);
        this.externalLoading.set(false);
      });
  }
  private requestFeedBookings(feeds: BookingFeed[], period: BookingPeriod, fallback: string) {
    const showLocation = this.allLocations();
    return forkJoin(feeds.map(feed => {
      const clubId = feed.kind === "timeToGrow" ? feed.id : null;
      const url = clubId
        ? "/api/time-to-grow/bookings"
        : `/api/booking-sources/${encodeURIComponent(feed.id)}/bookings`;
      const params = new URLSearchParams(period);
      if (clubId) params.set("clubId", clubId);
      const key = `external:${feed.locationId}:${feed.kind}:${feed.id}`;
      return this.http.get<{ data: ExternalBookingPayload[] }>(`${url}?${params}`).pipe(
        map(({ data }) => ({
          bookings: data.map((booking, index): ExternalBooking => {
            const rowKey = `${key}:${booking.rowKey || `${booking.id}:${index}`}`;
            return {
              ...booking, rowKey, bookingKey: booking.id ? `${key}:${booking.id}` : rowKey,
              clubId, locationName: feed.locationName,
            };
          }),
          error: null,
        })),
        catchError((failure: HttpErrorResponse) => {
          const message = this.bookingLoadError(failure, clubId, fallback);
          return of({ bookings: [], error: showLocation ? `${feed.locationName}: ${message}` : message });
        }),
      );
    })).pipe(map(results => {
      const bookings = results.flatMap(result => result.bookings);
      bookings.sort((a, b) => (a.startsAt || "99:99").localeCompare(b.startsAt || "99:99", undefined, { numeric: true }));
      return { bookings, errors: results.flatMap(result => result.error ? [result.error] : []) };
    }));
  }
  private bookingLoadError(failure: HttpErrorResponse, clubId: string | null, fallback: string) {
    if (clubId) {
      if (failure.status === 503) return "Интеграция Time to Grow ещё не настроена.";
      if (failure.error?.error === "TIME_TO_GROW_TIMEOUT") return "Time to Grow не ответил вовремя. Попробуйте ещё раз.";
      if (failure.error?.upstreamStatus === 401 || failure.error?.upstreamStatus === 403) {
        return "Time to Grow отклонил авторизацию. Проверьте настройки интеграции.";
      }
    }
    return fallback;
  }
  isGenericBooking(booking: ExternalBooking) { return booking.clubId === null; }
  amountLabel(booking: ExternalBooking) {
    return booking.amountCents == null ? "Сумма неизвестна" : `${booking.amountCents / 100} ${booking.currency}`;
  }
  hasPaymentStatus(booking: ExternalBooking) {
    return Boolean(booking.paymentStatus && booking.paymentStatus !== "unknown");
  }
  canRecordSession(booking: ExternalBooking) {
    return !this.isGenericBooking(booking) && booking.canImport !== false &&
      Boolean(booking.date && booking.startsAt) && booking.players != null && booking.amountCents != null;
  }
  toggleExternal(id: string) {
    this.expandedExternalId.update((current) => (current === id ? null : id));
  }

  toggleExternalFromCard(event: Event, id: string) {
    const target = event.target as HTMLElement;
    const currentTarget = event.currentTarget as HTMLElement;
    if (target !== currentTarget && target.closest("button,a,input,select,textarea,label")) return;
    if (event instanceof KeyboardEvent) event.preventDefault();
    this.toggleExternal(id);
  }
  async copyCheckInLink(booking: ExternalBooking) {
    if (!booking.checkInPath) return;
    const link = this.checkInUrl(booking);
    try {
      await navigator.clipboard.writeText(link);
      this.copiedCheckinId.set(booking.bookingKey);
      window.setTimeout(() => {
        if (this.copiedCheckinId() === booking.bookingKey) this.copiedCheckinId.set(null);
      }, 2500);
    } catch {
      this.externalError.set("Не удалось скопировать ссылку. Откройте её кнопкой ↗.");
    }
  }
  async openCheckInQr(booking: ExternalBooking) {
    if (!booking.checkInPath) return;
    this.qrBooking.set(booking);
    this.checkInQrDataUrl.set("");
    this.qrLoading.set(true);
    const link = this.checkInUrl(booking);
    try {
      const dataUrl = await QRCode.toDataURL(link, {
        width: 720,
        margin: 2,
        errorCorrectionLevel: "H",
        color: { dark: "#101828", light: "#ffffff" },
      });
      if (this.qrBooking()?.bookingKey === booking.bookingKey) this.checkInQrDataUrl.set(dataUrl);
    } catch {
      this.externalError.set("Не удалось создать QR-код.");
      this.closeCheckInQr();
    } finally {
      if (this.qrBooking()?.bookingKey === booking.bookingKey) this.qrLoading.set(false);
    }
  }
  closeCheckInQr() {
    this.qrBooking.set(null);
    this.checkInQrDataUrl.set("");
    this.qrLoading.set(false);
  }
  checkInQrFilename(booking: ExternalBooking) {
    const customer = booking.customerName.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, "-").replace(/^-|-$/g, "");
    return `check-in-${booking.date}-${booking.startsAt.replace(":", "-")}-${customer || "guest"}.png`;
  }
  checkInUrl(booking: ExternalBooking) {
    const url = new URL(booking.checkInPath, location.origin);
    const authorization = this.extraGuestAuthorizations()[booking.bookingKey];
    if (authorization) url.searchParams.set("extraAuthorization", authorization);
    return url.toString();
  }
  extraGuestMessage(bookingId: string) { return this.extraGuestMessages()[bookingId]?.text || ""; }
  extraGuestError(bookingId: string) { return this.extraGuestMessages()[bookingId]?.error || false; }
  authorizeExtraGuests(booking: ExternalBooking) {
    if (!booking.checkInPath || booking.players == null) return;
    const totalGuests = Number(this.extraGuestTotals[booking.bookingKey] ?? booking.players + 1);
    if (!Number.isInteger(totalGuests) || totalGuests <= booking.players) {
      this.extraGuestMessages.update(messages => ({ ...messages, [booking.bookingKey]: { text: `Укажите целое число больше ${booking.players}.`, error: true } }));
      return;
    }
    this.extraGuestBusyId.set(booking.bookingKey);
    this.extraGuestMessages.update(messages => ({ ...messages, [booking.bookingKey]: { text: "", error: false } }));
    this.http.post<{ extraAuthorization: string; maxGuests: number }>(`/api${booking.checkInPath}/extra-guests`, { totalGuests }).subscribe({
      next: ({ extraAuthorization, maxGuests: approvedTotal }) => {
        this.extraGuestTotals[booking.bookingKey] = approvedTotal;
        this.extraGuestAuthorizations.update(authorizations => ({ ...authorizations, [booking.bookingKey]: extraAuthorization }));
        this.extraGuestMessages.update(messages => ({ ...messages, [booking.bookingKey]: { text: `Разрешено до ${approvedTotal} гостей. QR-код и ссылка обновлены.`, error: false } }));
        this.extraGuestBusyId.set(null);
      },
      error: ({ error }) => {
        const text = error?.error === "LOCATION_FORBIDDEN" ? "У вас нет доступа к этому клубу." : "Не удалось выдать разрешение. Попробуйте ещё раз.";
        this.extraGuestMessages.update(messages => ({ ...messages, [booking.bookingKey]: { text, error: true } }));
        this.extraGuestBusyId.set(null);
      },
    });
  }
  ageLabel(age: number) {
    const mod10 = age % 10,
      mod100 = age % 100;
    const word =
      mod10 === 1 && mod100 !== 11
        ? "год"
        : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
          ? "года"
          : "лет";
    return `${age} ${word}`;
  }
  birthdayLabel(daysAgo: number) {
    return daysAgo === 0
      ? "🎂 День рождения сегодня"
      : daysAgo === 1
        ? "🎂 День рождения вчера"
        : `🎂 День рождения ${daysAgo} дн. назад`;
  }
  checkInErrorLabel(failure: CheckInError) {
    const labels: Record<string,string> = {
      INVALID_INPUT: `Некорректно заполнены поля${failure.fields.length ? `: ${failure.fields.join(", ")}` : ""}`,
      CHECKIN_LINK_INVALID: "Ссылка check-in недействительна или устарела",
      EXTRA_GUEST_AUTHORIZATION_REQUIRED: "Нет разрешения для дополнительного гостя",
      CHECKIN_PARTICIPANT_ALREADY_SUBMITTED: "Этот участник уже был отправлен",
      TIME_TO_GROW_SUBMISSION_FAILED: `Time to Grow отклонил данные${failure.upstreamStatus ? ` (HTTP ${failure.upstreamStatus})` : ""}`,
      TIME_TO_GROW_TIMEOUT: "Time to Grow не ответил вовремя",
      TIME_TO_GROW_NOT_CONFIGURED: "Интеграция Time to Grow не настроена",
      TIME_TO_GROW_REQUEST_FAILED: "Не удалось получить бронь из Time to Grow",
      TIME_TO_GROW_INVALID_RESPONSE: "Time to Grow вернул некорректный ответ",
    };
    const participant=failure.participantNumber?`Участник ${failure.participantNumber}: `:"";
    return participant+(labels[failure.code]||`Ошибка ${failure.code}`);
  }
  sessionStatusLabel(status: string | null) {
    return status === "RUNNING"
      ? "Игра идёт"
      : status === "PAUSED"
        ? "Пауза"
        : status === "FINISHED"
          ? "Завершена"
          : status === "CANCELLED"
            ? "Отменена"
            : "Сессия";
  }
  gamesForZone(booking: ExternalBooking) {
    return this.games().filter(
      (game) => game.room_name.toLowerCase() === booking.zoneName.toLowerCase()
        && game.location_external_id === booking.clubId,
    );
  }
  openSessionRecord(booking:ExternalBooking){
    if (!this.canRecordSession(booking)) return;
    const recordingStart=new Date(`${booking.date}T${booking.startsAt.slice(0,5)}`);
    if (!Number.isFinite(recordingStart.getTime())) return;
    const recordingEnd=new Date(recordingStart.getTime()+60*60_000);
    const players=booking.checkedIn||booking.players||0;
    const total=(booking.amountCents??0)/100;
    const pricing=booking.pricing||{pricePerPerson:players?total/players:0,discountAmount:0,discountReason:"",promoCode:"",total};
    this.recordBooking.set(booking);this.recordDraft={gameId:booking.gameId||this.gamesForZone(booking).find(game=>game.name===booking.suggestedGameName)?.id||"",startedAt:this.localDateTime(recordingStart),endedAt:this.localDateTime(recordingEnd),playerCount:players,pricePerPerson:pricing.pricePerPerson,discountAmount:pricing.discountAmount,discountReason:pricing.discountReason,promoCode:pricing.promoCode};this.recordError.set("");this.gameSearch="";this.magnetEditorOpen.set(false);this.loadSessionInventory();
  }
  closeSessionRecord() { if (!this.recordSaving()) this.resetSessionRecord(); }
  private resetSessionRecord() {
    this.sessionInventoryRequest?.unsubscribe();
    this.recordBooking.set(null);
    this.sessionInventory.set([]);
  }
  loadSessionInventory() {
    this.sessionInventoryRequest?.unsubscribe();
    this.sessionInventory.set([]);
    this.recordDeductions = {};
    const clubId = this.recordBooking()?.clubId;
    if (!clubId) return;
    const query = new URLSearchParams({ clubId });
    if (this.recordDraft.gameId) query.set("gameId", this.recordDraft.gameId);
    this.sessionInventoryRequest = this.http.get<SessionInventoryItem[]>(`/api/time-to-grow/session-record-options?${query}`).subscribe({
      next: items => {
        this.sessionInventory.set(items);
        let remaining = this.recordDraft.playerCount;
        for (const item of items) {
          if (remaining <= 0) break;
          const quantity = Math.min(Number(item.quantity), remaining);
          if (quantity > 0) {
            this.recordDeductions[item.id] = quantity;
            remaining -= quantity;
          }
        }
      },
      error: () => this.recordError.set("Не удалось загрузить магниты со склада."),
    });
  }
  setDeduction(item:SessionInventoryItem,value:unknown){this.recordDeductions[item.id]=Math.max(0,Math.min(Math.floor(Number(value)||0),Number(item.quantity)))}
  filteredRecordGames(booking:ExternalBooking){const query=this.gameSearch.trim().toLowerCase();return this.gamesForZone(booking).filter(game=>!query||game.name.toLowerCase().includes(query))}
  selectedGameName(){return this.games().find(game=>game.id===this.recordDraft.gameId)?.name||""}
  selectRecordGame(game:Game){this.recordDraft.gameId=game.id;this.loadSessionInventory()}
  changeDeduction(item:SessionInventoryItem,delta:number){this.setDeduction(item,(this.recordDeductions[item.id]||0)+delta)}
  clearDeductions(){this.recordDeductions={}}
  selectedMagnetItems(){return this.sessionInventory().filter(item=>(this.recordDeductions[item.id]||0)>0)}
  deductionSummary(){return this.selectedMagnetItems().map(item=>`${this.recordDeductions[item.id]}× ${item.name}`).join(" · ")}
  deductionTotal(){return Object.values(this.recordDeductions).reduce((sum,value)=>sum+value,0)}
  recordDuration(){const start=new Date(this.recordDraft.startedAt),end=new Date(this.recordDraft.endedAt),minutes=Math.round((end.getTime()-start.getTime())/60000);return Number.isFinite(minutes)&&minutes>0?`${Math.floor(minutes/60)} ч ${minutes%60} мин`:"—"}
  recordTotal(){return this.recordBooking()?.pricing?.total??Math.max(0,(Number(this.recordDraft.pricePerPerson)||0)*(Number(this.recordDraft.playerCount)||0)-(Number(this.recordDraft.discountAmount)||0))}
  saveSessionRecord() {
    const booking = this.recordBooking();
    if (!booking?.clubId || this.recordSaving()) return;
    if (!this.recordDraft.gameId) {
      this.recordError.set("Выберите игру.");
      return;
    }
    const startedAt = new Date(this.recordDraft.startedAt);
    const endedAt = new Date(this.recordDraft.endedAt);
    const duration = endedAt.getTime() - startedAt.getTime();
    if (!Number.isFinite(duration) || duration <= 0) {
      this.recordError.set("Окончание должно быть позже начала.");
      return;
    }
    if (duration > 2 * 60 * 60_000) {
      this.recordError.set("Интервал записи не может превышать 2 часа.");
      return;
    }
    const total = this.deductionTotal();
    if (total && total !== this.recordDraft.playerCount) {
      this.recordError.set("Спишите магниты для всех игроков или оставьте все значения нулевыми.");
      return;
    }
    this.recordSaving.set(true);
    this.recordError.set("");
    const deductions = Object.entries(this.recordDeductions).filter(([, quantity]) => quantity > 0)
      .map(([itemId, quantity]) => ({ itemId, quantity }));
    this.http.post("/api/time-to-grow/sessions/record", {
      clubId: booking.clubId, date: booking.date, bookingId: booking.id, gameId: this.recordDraft.gameId,
      startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(), playerCount: this.recordDraft.playerCount, deductions,
    }).subscribe({
      next: () => {
        this.recordSaving.set(false);
        if (this.recordBooking() === booking) this.closeSessionRecord();
        this.loadExternal();
      },
      error: ({ error }) => {
        this.recordSaving.set(false);
        const messages: Record<string, string> = {
          SESSION_ALREADY_RECORDED: "Для этой брони сессия уже записана.",
          INSUFFICIENT_STOCK: "Магнитов уже недостаточно — обновите выбор.",
          GOOGLE_SHEETS_IDENTIFIER_MISSING: "Сессия сохранена, но Google Sheets не подтвердила QC_ID. Откройте «Сессии» и повторите синхронизацию.",
        };
        const message = messages[error?.error] || error?.details || error?.message || "Не удалось записать сессию.";
        if (this.recordBooking() === booking) this.recordError.set(message);
        else this.externalError.set(message);
      },
    });
  }
  startExternal(b: ExternalBooking) {
    if (b.canImport === false || !b.clubId) return;
    const selectedGameId = this.selectedGames[b.bookingKey] || null;
    if (b.requiresGameSelection && !selectedGameId) {
      this.externalError.set("Выберите фактическую VR-игру перед запуском.");
      return;
    }
    this.importingId.set(b.bookingKey);
    this.externalError.set("");
    this.http
      .post<{ items: { bookingId: string; gameId: string | null }[] }>(
        "/api/time-to-grow/import",
        {
          clubId: b.clubId,
          dates: [b.date],
          bookingId: b.id,
          createSessions: false,
        },
      )
      .subscribe({
        next: (result) => {
          const item = result.items[0];
          if (!item?.bookingId) {
            this.importingId.set(null);
            this.externalError.set("Бронь не удалось импортировать.");
            return;
          }
          this.http
            .post("/api/sessions", {
              bookingId: item.bookingId,
              gameId: selectedGameId || item.gameId,
              durationSeconds: 3600,
            })
            .subscribe({
              next: () => {
                this.importingId.set(null);
                this.loadExternal();
              },
              error: () => {
                this.importingId.set(null);
                this.externalError.set(
                  "Бронь импортирована, но сессию запустить не удалось.",
                );
              },
            });
        },
        error: () => {
          this.importingId.set(null);
          this.externalError.set(
            "Не удалось импортировать бронь Time to Grow.",
          );
        },
      });
  }
  sessionExternal(b: ExternalBooking, action: "PAUSE" | "RESUME" | "FINISH") {
    if (!b.sessionId) return;
    this.http
      .patch(`/api/sessions/${b.sessionId}`, { action })
      .subscribe({
        next: () => this.loadExternal(),
        error: () =>
          this.externalError.set("Не удалось изменить состояние сессии."),
      });
  }
  toggleExternalConfirmation(booking: ExternalBooking) {
    if (booking.canConfirm === false || !booking.clubId) return;
    this.confirmingId.set(booking.bookingKey);
    this.http.patch<{ confirmed: boolean }>(`/api/time-to-grow/bookings/${encodeURIComponent(booking.id)}/confirmation`, {
      clubId: booking.clubId, confirmed: !booking.confirmed,
    }).subscribe({
      next: ({ confirmed }) => {
        const update = (items: ExternalBooking[]) => items.map(item => item.bookingKey === booking.bookingKey ? { ...item, confirmed } : item);
        this.externalBookings.update(update);
        this.undatedCalendarBookings.update(update);
        this.confirmingId.update(id => id === booking.bookingKey ? null : id);
      },
      error: () => {
        this.confirmingId.update(id => id === booking.bookingKey ? null : id);
        this.externalError.set("Не удалось изменить подтверждение брони.");
      },
    });
  }
  toggleConfirmation(booking: Booking) {
    this.confirmingId.set(booking.id);
    this.http.patch<{confirmed:boolean}>(`/api/bookings/${booking.id}/confirmation`, { confirmed: !booking.confirmed }).subscribe({
      next: ({confirmed}) => { this.bookings.update(items=>items.map(item=>item.id===booking.id?{...item,confirmed}:item)); this.confirmingId.set(null); },
      error: () => { this.confirmingId.set(null); this.error.set("Не удалось изменить подтверждение брони."); },
    });
  }
  start(b: Booking) {
    this.http
      .post("/api/sessions", { bookingId: b.id, durationSeconds: 3600 })
      .subscribe({
        next: () => this.load(),
        error: () => this.error.set("Не удалось запустить игровую сессию."),
      });
  }
  session(b: Booking, action: "PAUSE" | "RESUME" | "FINISH") {
    this.http
      .patch(`/api/sessions/${b.session_id}`, { action })
      .subscribe({
        next: () => this.load(),
        error: () => this.error.set("Не удалось изменить состояние сессии."),
      });
  }
}
