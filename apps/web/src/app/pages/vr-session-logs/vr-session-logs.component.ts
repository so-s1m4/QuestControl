import { Component, inject, signal } from "@angular/core";
import { DatePipe } from "@angular/common";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
type VrSessionLog = {
  id: string;
  game_name: string;
  stations: string[];
  status: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  operator: string;
};
@Component({
  selector: "app-vr-session-logs",
  standalone: true,
  imports: [RouterLink, DatePipe],
  template: ` <main>
    <section>
      <header>
        <div>
          <a class="back" routerLink="/vr-sankt-poelten">← VR-станции</a>
          <h2>Журнал VR-сессий</h2>
          <p>Санкт‑Пёльтен · история запусков ARVI</p>
        </div>
        <button class="secondary" (click)="load()" [disabled]="loading()">
          {{ loading() ? "Обновляем…" : "↻ Обновить" }}
        </button>
      </header>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      <div class="log-table">
        <div class="log-head">
          <span>Игра</span><span>Станции</span><span>Оператор</span
          ><span>Начало</span><span>Окончание</span><span>Длительность</span
          ><span>Статус</span>
        </div>
        @for (log of logs(); track log.id) {
          <div class="log-row">
            <span data-label="Игра"
              ><b>{{ log.game_name }}</b></span
            ><span data-label="Станции">{{
              log.stations.length ? log.stations.join(", ") : "—"
            }}</span
            ><span data-label="Оператор">{{ log.operator }}</span
            ><span data-label="Начало">{{
              log.started_at | date: "dd.MM.yyyy HH:mm"
            }}</span
            ><span data-label="Окончание">{{
              log.ended_at ? (log.ended_at | date: "dd.MM.yyyy HH:mm") : "—"
            }}</span
            ><span data-label="Длительность"
              ><b>{{
                log.status === "ACTIVE"
                  ? "Идёт"
                  : formatDuration(log.duration_seconds)
              }}</b></span
            ><span data-label="Статус"
              ><i [class.interrupted]="log.status === 'INTERRUPTED'" [class.active]="log.status === 'ACTIVE'">{{
                statusLabel(log.status)
              }}</i></span
            >
          </div>
        } @empty {
          <div class="empty">
            <b>Записей пока нет</b
            ><span
              >Новые запуски и завершения появятся здесь автоматически.</span
            >
          </div>
        }
      </div>
    </section>
  </main>`,
  styles: [
    `
      .back {
        display: inline-block;
        margin-bottom: 9px;
        color: var(--primary);
        text-decoration: none;
        font-weight: 700;
      }
      .secondary {
        background: var(--qc-control);
        color: var(--qc-ink);
        box-shadow: none;
      }
      .log-table {
        margin-top: 26px;
        overflow: hidden;
        border: 1px solid var(--line);
        border-radius: 16px;
        background: var(--qc-surface);
        color: var(--qc-ink);
      }
      .log-head,
      .log-row {
        display: grid;
        grid-template-columns: 1.4fr 1.3fr 1fr 1.15fr 1.15fr minmax(110px,0.8fr) minmax(115px,0.8fr);
        overflow-wrap: anywhere;
        gap: 14px;
        align-items: center;
        padding: 14px 18px;
      }
      .log-head {
        background: var(--qc-inset);
        color: var(--muted);
        font-size: 11px;
        font-weight: 800;
        text-transform: uppercase;
      }
      .log-row {
        border-top: 1px solid var(--line);
        font-size: 14px;
      }
      .log-row i {
        display: inline-block;
        padding: 6px 8px;
        border-radius: 999px;
        background: var(--qc-control);
        color: var(--qc-ink);
        font-style: normal;
        font-size: 12px;
        font-weight: 800;
      }
      .log-row {font-variant-numeric:tabular-nums}
      .log-row:hover {background:var(--qc-inset)}
      .log-row i:before {content:"";display:inline-block;width:7px;height:7px;margin-right:6px;border-radius:50%;background:var(--qc-muted)}
      .log-row i.active:before {background:#32b679}
      .log-row i.interrupted:before {background:#e98a32}
      .log-row i.active {
        background: var(--qc-selected);
        color: var(--qc-ink);
      }
      .empty {
        margin: 0;
        border: 0;
        border-radius: 0;
      }
      @media (max-width: 1120px) {
        .log-head {
          display: none;
        }
        .log-row {
          padding: 16px;
          grid-template-columns: repeat(2, minmax(0,1fr));
        }
        .log-row span:before {
          content: attr(data-label);
          display: block;
          margin-bottom: 4px;
          color: var(--muted);
          font-size: 12px;
          font-weight: 800;
          text-transform: uppercase;
        }
        .log-row span:first-child { grid-column: 1 / -1; font-size: 17px; }
        .log-row span:first-child:before { display: none; }
      }
    `,
  ],
})
export class VrSessionLogsComponent {
  private http = inject(HttpClient);
  logs = signal<VrSessionLog[]>([]);
  loading = signal(false);
  error = signal("");
  constructor() {
    this.load();
  }
  load() {
    this.loading.set(true);
    this.http
      .get<VrSessionLog[]>("/api/vr/sankt-poelten/session-logs")
      .subscribe({
        next: (logs) => {
          this.logs.set(logs);
          this.loading.set(false);
          this.error.set("");
        },
        error: () => {
          this.loading.set(false);
          this.error.set("Не удалось загрузить журнал VR-сессий.");
        },
      });
  }
  formatDuration(seconds: number | null) {
    if (seconds === null) return "—";
    const minutes = Math.floor(seconds / 60);
    return minutes < 60
      ? `${minutes} мин`
      : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
  }
  statusLabel(status: string) {
    return status === "ACTIVE"
      ? "Идёт"
      : status === "INTERRUPTED"
        ? "Прервана"
        : "Завершена";
  }
}
