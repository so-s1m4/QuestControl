import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { firstValueFrom, timeout } from "rxjs";
import { InventoryCountRemainingComponent } from "./inventory-count-remaining.component";
import { CountScanEntry, CountScanResult, InventoryCountScannerComponent } from "./inventory-count-scanner.component";

type PhoneCount = { locationName: string; totalCount: number; checkedCount: number; remaining: CountScanEntry[] };
const connectionErrors: Record<string, string> = {
  PHONE_LINK_EXPIRED: "Подключение завершилось. Откройте новый QR на компьютере.",
  COUNT_ALREADY_CLOSED: "Инвентаризация уже завершена.",
  COUNT_ASSIGNMENT_REQUIRED: "Инвентаризация назначена другому сотруднику.",
  LOCATION_FORBIDDEN: "Эта локация вам недоступна.",
  INVENTORY_COUNT_NOT_FOUND: "Эта инвентаризация больше недоступна.",
};

@Component({
  selector: "app-inventory-count-phone",
  imports: [InventoryCountScannerComponent, InventoryCountRemainingComponent],
  template: `
    <main>
      <div class="content">
        <header>
          <h1>Инвентаризация</h1>
          @if (state(); as current) {
            <p>{{ current.locationName }}</p>
            <p aria-live="polite">{{ current.checkedCount }} из {{ current.totalCount }} учтены</p>
          }
        </header>
        @if (error()) {
          <div class="error" role="alert">
            <p>{{ error() }}</p>
            @if (!ended()) { <button type="button" (click)="refresh()">Повторить</button> }
          </div>
        }
        @if (state(); as current) {
          <section class="camera" aria-label="Сканирование">
            <p>Сканируйте наклейки одну за другой.</p>
            <app-inventory-count-scanner [endpoint]="endpoint + '/scan'" [phoneToken]="token()"
              (saved)="markScanned($event)" (drained)="refresh()" (connectionEnded)="end($event)" />
          </section>
          <app-inventory-count-remaining [entries]="current.remaining" [canMarkMissing]="true"
            [busy]="markingMissing()" (markMissing)="markMissing($event)" />
        } @else if (!error()) {
          <p role="status">Подключаем телефон…</p>
        }
      </div>
    </main>
  `,
  styles: `
    main{display:block;min-height:100dvh;padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right))
      max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
    .content{width:min(100%,480px);margin-inline:auto;display:grid;gap:14px}
    header,.camera,.error{display:grid;gap:8px}h1,p{margin:0;overflow-wrap:anywhere}
    h1{font-size:clamp(25px,7vw,34px);line-height:1.15;letter-spacing:-.03em}
    header p,.camera p{color:var(--muted)}
    .camera,.error{padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--surface)}
    .camera{position:sticky;top:max(8px,env(safe-area-inset-top));z-index:1}
    .error p{color:var(--danger)}.error button{justify-self:start;min-height:44px}
    app-inventory-count-scanner{--qr-video-width:280px;--qr-video-height:26dvh;--count-scan-feedback-height:85px}
  `,
})
export class InventoryCountPhoneComponent {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroy = inject(DestroyRef);
  readonly endpoint = "/api/inventory/electronics/phone";
  readonly token = signal("");
  readonly state = signal<PhoneCount | null>(null);
  readonly error = signal("");
  readonly ended = signal(false);
  readonly markingMissing = signal(false);
  private reading = "";
  private revision = 0;

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe(value => {
      this.revision++;
      this.token.set(value || "");
      this.state.set(null);
      this.ended.set(false);
      this.markingMissing.set(false);
      this.error.set("");
      if (!/^[A-Za-z0-9_-]{43}$/.test(this.token())) this.end("PHONE_LINK_EXPIRED");
      else void this.refresh();
    });
    const refreshVisible = () => { if (!document.hidden) void this.refresh(); };
    const timer = setInterval(refreshVisible, 2500);
    document.addEventListener("visibilitychange", refreshVisible);
    this.destroy.onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    });
  }

  async refresh() {
    const token = this.token();
    if (this.ended() || this.reading === token) return;
    const revision = this.revision;
    this.reading = token;
    try {
      const state = await firstValueFrom(this.http.get<PhoneCount>(this.endpoint, {
        headers: { "X-Inventory-Phone-Token": token },
      }).pipe(timeout(12_000)));
      if (this.current(token) && revision === this.revision) {
        this.state.set(state);
        this.error.set("");
      }
    } catch (error) {
      if (!this.current(token)) return;
      const reason = error instanceof HttpErrorResponse ? error.error?.error : "";
      if (connectionErrors[reason]) this.end(reason);
      else this.error.set("Связь прервалась. Пробуем подключиться снова.");
    } finally {
      if (this.reading === token) this.reading = "";
    }
  }

  markScanned(result: CountScanResult) {
    this.revision++;
    this.state.update(current => {
      if (!current) return current;
      const item = current.remaining.find(entry => entry.asset_id === result.assetId);
      if (!item) return current;
      return {
        ...current, checkedCount: current.checkedCount + (item.status === "UNACCOUNTED" ? 1 : 0),
        remaining: current.remaining.filter(entry => entry.asset_id !== result.assetId),
      };
    });
  }

  async markMissing(assetId: string) {
    if (this.markingMissing() || this.ended()) return;
    const token = this.token();
    this.markingMissing.set(true);
    try {
      await firstValueFrom(this.http.post(this.endpoint + "/missing/" + encodeURIComponent(assetId), {}, {
        headers: { "X-Inventory-Phone-Token": token },
      }).pipe(timeout(12_000)));
      if (!this.current(token)) return;
      this.revision++;
      this.state.update(current => {
        if (!current?.remaining.some(entry => entry.asset_id === assetId && entry.status === "UNACCOUNTED")) return current;
        return {
          ...current, checkedCount: current.checkedCount + 1,
          remaining: current.remaining.map(entry => entry.asset_id === assetId ? { ...entry, status: "MISSING" } : entry),
        };
      });
    } catch (error) {
      if (!this.current(token)) return;
      const reason = error instanceof HttpErrorResponse ? error.error?.error : "";
      if (connectionErrors[reason]) this.end(reason);
      else this.error.set(reason === "COUNT_ENTRY_ALREADY_FOUND"
        ? "Этот предмет уже отмечен как найденный." : "Не удалось отметить предмет как отсутствующий.");
    } finally {
      if (this.current(token)) this.markingMissing.set(false);
    }
  }

  end(reason: string) {
    this.ended.set(true);
    this.state.set(null);
    this.error.set(connectionErrors[reason] || connectionErrors["PHONE_LINK_EXPIRED"]);
  }

  private current(token: string) {
    return !this.destroy.destroyed && !this.ended() && this.token() === token;
  }
}
