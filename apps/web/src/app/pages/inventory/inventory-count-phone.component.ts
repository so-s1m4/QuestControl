import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { firstValueFrom, timeout } from "rxjs";
import { QrScannerComponent } from "../../shared/qr-scanner.component";
import { InventoryMobileFrameComponent } from "./inventory-mobile-frame.component";
import { inventoryIdentity } from "./inventory-display";
import { normalizePhoto, toBase64 } from "./inventory-photo";
import { CountPhotoRequest, CountScanEntry, CountScanResult, equipmentCode } from "./inventory-count-scanner.component";

type Entry = CountScanEntry & { count_photo_required: boolean; has_photo: boolean; actual_storage: string | null };
type PhoneState = {
  locationName: string;
  period: string;
  totalCount: number;
  checkedCount: number;
  foundCount: number;
  missingCount: number;
  entries: Entry[];
  zones: { id: string; name: string }[];
};
type Stage = "pair" | "scan" | "manual" | "remaining" | "place" | "missing" | "required" | "done";
type EvidenceTask = { endpoint: string; body: Record<string, string>; assetId: string; success: string };
const connectionErrors: Record<string, string> = {
  PHONE_LINK_EXPIRED: "Подключение завершилось. Откройте новый QR на компьютере.",
  COUNT_ALREADY_CLOSED: "Инвентаризация уже завершена.",
  COUNT_ASSIGNMENT_REQUIRED: "Инвентаризация назначена другому сотруднику.",
  LOCATION_FORBIDDEN: "Эта локация вам недоступна.",
  INVENTORY_COUNT_NOT_FOUND: "Эта инвентаризация больше недоступна.",
};
const errors: Record<string, string> = {
  QR_NOT_IN_COUNT: "Этого предмета нет в обходе.",
  COUNT_ENTRY_ALREADY_FOUND: "Предмет уже найден. Обновите список.",
  ACTUAL_STORAGE_REQUIRED: "Укажите, где лежит предмет.",
  COUNT_ENTRY_NOT_FOUND: "Предмет больше не входит в обход.",
  MANUAL_REASON_REQUIRED: "Укажите причину ручной отметки.",
  INVALID_PHOTO: "Не удалось прочитать снимок. Попробуйте ещё раз.",
};

@Component({
  selector: "app-inventory-count-phone",
  imports: [QrScannerComponent, InventoryMobileFrameComponent],
  templateUrl: "./inventory-count-phone.component.html",
})
export class InventoryCountPhoneComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly endpoint = "/api/inventory/electronics/phone";
  readonly state = signal<PhoneState | null>(null);
  readonly stage = signal<Stage>("pair");
  readonly busy = signal(false);
  readonly ended = signal(false);
  readonly error = signal("");
  readonly feedback = signal<{ title: string; body: string; duplicate?: boolean } | null>(null);
  readonly filter = signal("");
  readonly place = signal("");
  readonly zone = signal("");
  readonly selectedId = signal("");
  readonly selected = computed(() => this.state()?.entries.find((e) => e.asset_id === this.selectedId()) || null);
  readonly remaining = computed(() => this.state()?.entries.filter((e) => e.status === "UNACCOUNTED") ?? []);
  readonly groups = computed(() => {
    const groups = new Map<string, Map<string, Entry[]>>();
    for (const entry of this.remaining()) {
      const zone = entry.expected_zone_name || "Без зоны";
      if (!groups.has(zone)) groups.set(zone, new Map());
      const places = groups.get(zone)!;
      if (!places.has(entry.expected_storage)) places.set(entry.expected_storage, []);
      places.get(entry.expected_storage)!.push(entry);
    }
    return Array.from(groups, ([zone, places]) => ({
      zone,
      places: Array.from(places, ([name, items]) => ({ name, items })),
      size: Array.from(places.values()).reduce((n, list) => n + list.length, 0),
    }));
  });
  readonly matches = computed(() => {
    const q = this.filter().trim().toLowerCase();
    return q
      ? (this.state()?.entries.filter(
          (e) => e.asset_id.toLowerCase() === q || this.identity(e).code.toLowerCase() === q,
        ) ?? [])
      : [];
  });
  readonly period = computed(() => {
    const value = this.state()?.period;
    if (!value) return "";
    const date = new Date(value.slice(0, 7) + "-01T12:00:00Z");
    return Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleDateString("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).replace(/\s*г\.$/, "");
  });
  readonly identity = (e: Entry) => inventoryIdentity(e.asset_id, e.item_name);
  private token = "";
  private session = 0;
  private readVersion = 0;
  private readingSession: number | null = null;
  private connected = false;
  private queue = new Set<string>();
  private pendingEvidence: EvidenceTask | null = null;
  private timer: ReturnType<typeof setInterval>;

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((value) => {
      this.session++;
      this.token = value || "";
      this.readVersion++;
      this.busy.set(false);
      this.ended.set(false);
      this.error.set("");
      this.state.set(null);
      this.feedback.set(null);
      this.queue.clear();
      this.pendingEvidence = null;
      this.selectedId.set("");
      this.connected = history.state?.inventoryPair === this.token.slice(-14);
      this.stage.set(this.connected ? "scan" : "pair");
      if (!/^[A-Za-z0-9_-]{43}$/.test(this.token)) {
        this.ended.set(true);
        this.error.set(connectionErrors["PHONE_LINK_EXPIRED"]);
        return;
      }
      void this.refresh();
    });
    this.timer = setInterval(() => {
      if (!document.hidden && !this.busy() && this.connected && this.readingSession !== this.session)
        void this.refresh();
    }, 3000);
    this.destroy.onDestroy(() => clearInterval(this.timer));
  }

  private current(epoch: number) {
    return epoch === this.session && !this.destroy.destroyed && !this.ended();
  }
  private get headers() {
    return { "X-Inventory-Phone-Token": this.token };
  }
  private post<T>(path: string, body: object) {
    return firstValueFrom(
      this.http.post<T>(this.endpoint + path, body, { headers: this.headers }).pipe(timeout(45000)),
    );
  }
  private report(e: unknown, message: string) {
    const reason = e instanceof HttpErrorResponse ? e.error?.error : "";
    if (connectionErrors[reason]) {
      this.ended.set(true);
      this.queue.clear();
      this.error.set(connectionErrors[reason]);
    } else this.error.set(errors[reason] || message);
  }

  async refresh() {
    if (this.ended()) return;
    const seq = ++this.readVersion,
      epoch = this.session;
    this.readingSession = epoch;
    try {
      const data = await firstValueFrom(
        this.http
          .get<PhoneState>(this.endpoint, { headers: this.headers, params: this.connected ? {} : { preview: "1" } })
          .pipe(timeout(10000)),
      );
      if (this.current(epoch) && seq === this.readVersion) {
        this.state.set(data);
        if (this.stage() === "done" && data.checkedCount < data.totalCount) this.backToScan();
        if (this.error() === "Связь прервалась. Попробуйте ещё раз.") this.error.set("");
      }
    } catch (e) {
      if (this.current(epoch) && seq === this.readVersion) this.report(e, "Связь прервалась. Попробуйте ещё раз.");
    } finally {
      if (seq === this.readVersion) this.readingSession = null;
    }
  }

  async connect() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set("");
    this.connected = true;
    const epoch = this.session;
    await this.refresh();
    if (!this.current(epoch)) return;
    this.busy.set(false);
    if (this.error()) {
      this.connected = false;
      return;
    }
    history.replaceState({ ...history.state, inventoryPair: this.token.slice(-14) }, "");
    this.stage.set(this.remaining().length ? "scan" : "done");
  }

  navigate(stage: Stage) {
    if (this.busy()) return;
    this.error.set("");
    this.filter.set("");
    this.stage.set(stage);
  }
  backToScan() {
    this.pendingEvidence = null;
    this.navigate("scan");
  }
  select(e: Entry, screen: "place" | "missing") {
    this.selectedId.set(e.asset_id);
    this.place.set(e.actual_storage === e.expected_storage ? "" : e.actual_storage || "");
    this.zone.set(e.expected_zone_name || "");
    this.navigate(screen);
  }

  scan(raw: string) {
    if (this.stage() !== "scan" || this.ended()) return;
    const code = raw.trim().toLowerCase();
    if (!equipmentCode.test(code)) {
      this.error.set("Это не QR оборудования QuestControl.");
      return;
    }
    this.queue.add(code);
    if (!this.busy()) void this.drain();
  }
  private async drain() {
    if (this.busy() || this.ended() || this.stage() !== "scan") return;
    const epoch = this.session;
    this.busy.set(true);
    try {
      while (this.queue.size && this.current(epoch) && this.stage() === "scan") {
        const code = this.queue.values().next().value!;
        this.error.set("");
        try {
          const r = await this.post<CountScanResult | CountPhotoRequest>("/scan", { code });
          if (!this.current(epoch)) return;
          this.selectedId.set(r.assetId);
          if ("requiresPhoto" in r) {
            this.pendingEvidence = { endpoint: "/scan", body: { code }, assetId: r.assetId, success: "Предмет найден" };
            this.stage.set("required");
          } else {
            this.feedback.set({
              title: r.itemName + (r.alreadyCounted ? " уже учтён" : " найден"),
              body: r.alreadyCounted
                ? "Счётчик остаётся прежним. Можно сканировать следующий предмет."
                : "Отметка сохранена. Камера готова к следующему QR.",
              duplicate: r.alreadyCounted,
            });
            if (!r.alreadyCounted) navigator.vibrate?.(60);
          }
          await this.refresh();
        } catch (e) {
          if (this.current(epoch)) this.report(e, "Не удалось учесть предмет. Отсканируйте его ещё раз.");
        } finally {
          if (this.current(epoch)) this.queue.delete(code);
        }
      }
    } finally {
      if (this.current(epoch)) this.busy.set(false);
    }
  }

  async manual(e: Entry) {
    if (e.status === "FOUND" || e.status === "MOVED") {
      this.selectedId.set(e.asset_id);
      this.feedback.set({ title: e.item_name + " уже учтён", body: "Счётчик остаётся прежним.", duplicate: true });
      this.backToScan();
      return;
    }
    await this.saveEntry(e, { status: "FOUND", note: "Ручной ввод инвентарного ID" }, "Предмет найден");
  }
  async moved() {
    const e = this.selected(),
      place = this.place().trim();
    if (!e || !place || this.busy()) return;
    const actual = [this.zone(), place].filter(Boolean).join(" · ");
    if (actual.length > 250) {
      this.error.set("Название места вместе с зоной должно быть до 250 символов.");
      return;
    }
    await this.saveEntry(
      e,
      { status: "MOVED", actualStorage: actual, note: "Фактическое место указано при обходе" },
      "Фактическое место сохранено",
    );
  }

  private async saveEntry(e: Entry, body: Record<string, string>, success: string) {
    const task = { endpoint: "/entry/" + e.asset_id, body, success, assetId: e.asset_id };
    this.selectedId.set(e.asset_id);
    if (e.count_photo_required && !e.has_photo) {
      this.pendingEvidence = task;
      this.navigate("required");
      return;
    }
    await this.submit(task);
  }
  async missing() {
    const e = this.selected();
    if (!e) return;
    await this.submit({
      endpoint: "/missing/" + e.asset_id,
      body: {},
      assetId: e.asset_id,
      success: "Предмет отмечен отсутствующим",
    });
  }
  async upload(file: Blob) {
    if (!this.pendingEvidence || this.busy()) return;
    await this.submit(this.pendingEvidence, file);
  }
  private async submit(task: EvidenceTask, file?: Blob) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set("");
    const epoch = this.session;
    try {
      const normalized = file ? await normalizePhoto(file) : null;
      const body = normalized
        ? { ...task.body, base64: await toBase64(normalized), mimeType: normalized.type }
        : task.body;
      if (!this.current(epoch)) return;
      await this.post(task.endpoint, body);
      if (!this.current(epoch)) return;
      this.pendingEvidence = null;
      this.feedback.set({ title: task.success, body: this.selected()?.item_name || "" });
      this.stage.set("scan");
      await this.refresh();
    } catch (e) {
      if (this.current(epoch)) {
        if (e instanceof HttpErrorResponse && e.error?.error === "COUNT_PHOTO_REQUIRED") {
          this.pendingEvidence = task;
          this.stage.set("required");
        } else this.report(e, "Не удалось сохранить отметку. Попробуйте ещё раз.");
      }
    } finally {
      if (this.current(epoch)) {
        this.busy.set(false);
        if (this.queue.size && this.stage() === "scan") void this.drain();
      }
    }
  }
}
