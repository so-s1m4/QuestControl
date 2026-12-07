import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { firstValueFrom, timeout } from "rxjs";
import { QrScannerComponent } from "../../shared/qr-scanner.component";

export type CountScanEntry = {
  asset_id: string; item_name: string; expected_storage: string;
  expected_zone_id: string | null; expected_zone_name: string | null;
  status: "UNACCOUNTED" | "FOUND" | "MOVED" | "MISSING";
};
export type CountScanResult = { assetId: string; itemName: string; alreadyCounted: boolean; status: "FOUND" | "MOVED" };
export type CountPhoneLink = { id: string; expiresAt: string; connected: boolean };
export type CountPhotoRequest = { requiresPhoto: true; assetId: string; itemName: string };
type ScanFeedback = { code: string; message: string; failed: boolean };

export const equipmentCode = /^qc-inventory:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const scanErrors: Record<string, string> = {
  QR_NOT_IN_COUNT: "Этого предмета нет в текущей инвентаризации.",
  COUNT_ALREADY_CLOSED: "Инвентаризация уже завершена.",
  COUNT_ASSIGNMENT_REQUIRED: "Инвентаризация назначена другому сотруднику.",
  LOCATION_FORBIDDEN: "Эта локация вам недоступна.",
  PHONE_LINK_EXPIRED: "Подключение завершилось. Откройте новый QR на компьютере.",
};

@Component({
  selector: "app-inventory-count-scanner",
  imports: [QrScannerComponent],
  template: `
    <app-qr-scanner [continuous]="true" [autoStart]="true" (scanned)="scan($event)" />
    @if (waiting()) { <p class="waiting">Сохраняем QR: {{ waiting() }}</p> }
    @if (feedback().length) {
      <ul aria-live="polite">
        @for (result of feedback(); track result.code) {
          <li [class.alert]="result.failed">{{ result.message }}</li>
        }
      </ul>
    }
  `,
  styles: `
    :host{display:grid;gap:8px}.waiting{margin:0;color:var(--muted)}
    ul{display:grid;gap:5px;list-style:none;margin:0;padding:0;max-height:var(--count-scan-feedback-height,none);overflow:auto}
    li{padding:9px 12px;border-radius:8px;background:#e8f5ee;color:#204b35}
    li.alert{background:#fff0e8;color:#83280e}
    :host-context(.dark-theme) li{background:#173126;color:#9ce3bd}
    :host-context(.dark-theme) li.alert{background:#39231d;color:#f2b4a6}
  `,
})
export class InventoryCountScannerComponent {
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  readonly endpoint = input.required<string>();
  readonly phoneToken = input("");
  readonly zoneId = input("");
  readonly entries = input<CountScanEntry[]>([]);
  readonly saved = output<CountScanResult>();
  readonly photoRequired = output<{ assetId: string; itemName: string; code: string }>();
  readonly busy = output<boolean>();
  readonly drained = output<void>();
  readonly connectionEnded = output<string>();
  readonly waiting = signal(0);
  readonly feedback = signal<ScanFeedback[]>([]);
  private readonly queue = new Set<string>();
  private readonly savedCodes = new Set<string>();
  private saving = false;

  scan(value: string) {
    const code = value.trim().toLowerCase();
    if (!equipmentCode.test(code)) {
      this.record(code, "Это не QR оборудования QuestControl.", true);
      return;
    }
    if (this.savedCodes.has(code) || this.queue.has(code)) return;
    this.queue.add(code);
    this.waiting.set(this.queue.size);
    if (!this.saving) void this.saveQueue();
  }

  private async saveQueue() {
    this.saving = true;
    this.busy.emit(true);
    const endpoint = this.endpoint();
    const token = this.phoneToken();
    const headers = token ? { "X-Inventory-Phone-Token": token } : undefined;
    try {
      while (!this.destroy.destroyed && this.endpoint() === endpoint && this.phoneToken() === token) {
        const code = this.queue.values().next().value;
        if (code === undefined) break;
        try {
          const result = await firstValueFrom(this.http.post<CountScanResult | CountPhotoRequest>(endpoint, { code }, { headers }).pipe(timeout(15_000)));
          if (this.destroy.destroyed) return;
          if ("requiresPhoto" in result) {
            this.photoRequired.emit({ assetId: result.assetId, itemName: result.itemName, code });
            this.queue.delete(code);
            this.waiting.set(this.queue.size);
            continue;
          }
          this.savedCodes.add(code);
          const entry = this.entries().find(item => item.asset_id === result.assetId);
          const expected = this.zoneId() && entry && (entry.expected_zone_id || "unassigned") !== this.zoneId()
            ? ` · По плану: ${entry.expected_zone_name || "Без зоны"}` : "";
          this.record(code, `${result.itemName} · ${result.alreadyCounted ? "Уже учтён" : "Найден"}${expected}`);
          this.saved.emit(result);
        } catch (error) {
          if (this.destroy.destroyed) return;
          const reason = error instanceof HttpErrorResponse ? error.error?.error : "";
          this.record(code, scanErrors[reason] || "Не удалось учесть предмет. Отсканируйте его ещё раз.", true);
          if (["PHONE_LINK_EXPIRED", "COUNT_ALREADY_CLOSED", "COUNT_ASSIGNMENT_REQUIRED", "LOCATION_FORBIDDEN"].includes(reason)) {
            this.queue.clear();
            this.connectionEnded.emit(reason);
          }
        }
        this.queue.delete(code);
        this.waiting.set(this.queue.size);
      }
    } finally {
      this.saving = false;
      if (!this.destroy.destroyed) {
        this.busy.emit(false);
        this.drained.emit();
      }
    }
  }

  private record(code: string, message: string, failed = false) {
    this.feedback.update(items => [{ code, message, failed }, ...items.filter(item => item.code !== code)].slice(0, 6));
  }
}
