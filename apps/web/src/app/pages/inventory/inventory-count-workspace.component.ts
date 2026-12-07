import { NgTemplateOutlet } from "@angular/common";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, computed, effect, inject, input, linkedSignal, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { firstValueFrom, timeout } from "rxjs";
import QRCode from "qrcode";
import type { ElectronicsInventoryComponent } from "./electronics-inventory.component";
import {
  InventoryCountScannerComponent,
  type CountPhoneLink,
  type CountScanResult,
} from "./inventory-count-scanner.component";
import { inventoryIdentity } from "./inventory-display";
import { normalizePhoto, toBase64 } from "./inventory-photo";

type Detail = NonNullable<ReturnType<ElectronicsInventoryComponent["detail"]>>;
type Count = Detail["count"];
type Entry = Detail["entries"][number];
type Screen = "list" | "schedule" | "active" | "pair" | "editor" | "review" | "report" | "scanner";
type Outcome = Exclude<Entry["status"], "UNACCOUNTED">;
type Signer = { name: string; uploaded: boolean; mimeType?: string; photoBase64?: string };
type Signers = { technician: Signer | null; administrator: Signer | null };

const endpoint = (id: string) => "/api/inventory/electronics/counts/" + id;

@Component({
  selector: "app-inventory-count-workspace",
  imports: [FormsModule, NgTemplateOutlet, InventoryCountScannerComponent],
  templateUrl: "./inventory-count-workspace.component.html",
  styleUrl: "./inventory-count-workspace.component.css",
})
export class InventoryCountWorkspaceComponent {
  readonly host = input.required<ElectronicsInventoryComponent>();
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  readonly location = computed(
    () =>
      this.host()
        .locations()
        .find((l) => l.id === this.host().locationId())?.name ?? "",
  );
  readonly screen = linkedSignal<string, Screen>({ source: () => this.host().locationId(), computation: () => "list" });
  readonly current = computed(() => this.host().detail());
  readonly currentId = computed(() => this.current()?.count.id);
  readonly currentCounts = computed(() =>
    this.host()
      .counts()
      .filter((c) => !this.host().isOverdue(c)),
  );
  readonly overdue = computed(() =>
    this.host()
      .counts()
      .filter((c) => this.host().isOverdue(c)),
  );
  readonly found = computed(
    () => this.current()?.entries.filter((e) => e.status === "FOUND" || e.status === "MOVED") ?? [],
  );
  readonly missing = computed(() => this.current()?.entries.filter((e) => e.status === "MISSING") ?? []);
  readonly outstanding = computed(() => this.current()?.entries.filter((e) => e.status === "UNACCOUNTED") ?? []);
  readonly segments = computed(() => {
    const groups = [
      { kind: "found", count: this.found().length },
      { kind: "missing", count: this.missing().length },
      { kind: "open", count: this.outstanding().length },
    ];
    return this.current() && this.current()!.entries.length <= 24
      ? groups.flatMap((group) => Array.from({ length: group.count }, () => ({ kind: group.kind, count: 1 })))
      : groups.filter((group) => group.count);
  });
  readonly places = computed(() => {
    const groups = new Map<string, { zone: string; place: string; entries: Entry[] }>();
    for (const entry of this.outstanding()) {
      const key = JSON.stringify([entry.expected_zone_id, entry.expected_storage]);
      const group = groups.get(key) ?? {
        zone: entry.expected_zone_name ?? "Без зоны",
        place: entry.expected_storage,
        entries: [],
      };
      group.entries.push(entry);
      groups.set(key, group);
    }
    return Array.from(groups.values());
  });
  readonly busy = signal(false);
  readonly locked = computed(() => this.busy() || this.host().pending());
  readonly message = signal("");
  readonly unavailable = signal(false);
  readonly signers = signal<Signers | null>(null);
  readonly qr = signal<{ url: string; image: string; id: string } | null>(null);
  readonly entryId = signal("");
  readonly evidenceUrl = signal("");
  readonly entry = computed(() => this.current()?.entries.find((e) => e.asset_id === this.entryId()));
  readonly outcome = signal<Outcome>("MISSING");
  readonly days = Array.from({ length: 31 }, (_, i) => i + 1);
  readonly hours = Array.from({ length: 24 }, (_, i) => i);
  readonly month = (period: string) =>
    this.host()
      .periodLabel(period)
      .replace(/^./u, (c) => c.toUpperCase());
  readonly title = (period: string) => {
    const adjective = [
      "Январский",
      "Февральский",
      "Мартовский",
      "Апрельский",
      "Майский",
      "Июньский",
      "Июльский",
      "Августовский",
      "Сентябрьский",
      "Октябрьский",
      "Ноябрьский",
      "Декабрьский",
    ][Number(period.slice(5, 7)) - 1];
    return adjective ? adjective + " обход" : "Обход электроники";
  };
  readonly identity = (e: Entry) => inventoryIdentity(e.asset_id, e.item_name);
  readonly date = (value: string, zone: string, lang = "ru-RU") =>
    new Intl.DateTimeFormat(lang, { timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric" }).format(
      new Date(value),
    );
  note = "";
  zone = "";
  storage = "";
  photo: File | null = null;
  scanCode = "";
  private returnTo: "active" | "review" = "active";
  private signersRequest = 0;
  private asyncCount(id: string) {
    return !this.destroy.destroyed && this.current()?.count.id === id;
  }

  constructor() {
    this.destroy.onDestroy(() => this.clearEvidence());
    effect(() => {
      const detail = this.current(),
        screen = this.screen();
      if (detail?.phoneLink?.connected && screen === "pair") this.go("active");
      if (detail?.count.completed_at && !["list", "report", "schedule"].includes(screen)) this.go("report");
    });
    effect(() => {
      const screen = this.screen(),
        id = this.currentId();
      if ((screen === "review" || screen === "report") && id) void this.loadSigners(id);
    });
  }

  go(screen: Screen) {
    this.clearEvidence();
    this.message.set("");
    this.screen.set(screen);
  }

  list() {
    this.host().detail.set(null);
    this.qr.set(null);
    this.go("list");
    this.host().refresh();
  }

  async open(count: Count) {
    if (this.locked()) return;
    this.qr.set(null);
    await this.host().showCount(count);
    if (this.asyncCount(count.id) && !this.host().error()) this.go(count.completed_at ? "report" : "active");
  }

  openSchedule() {
    const h = this.host(),
      saved = h.inventory()?.schedule;
    h.assigneeId = saved?.assignee_id ?? "";
    h.startDay = saved?.start_day ?? 1;
    h.dueDay = saved?.due_day ?? 7;
    h.reminderHour = saved?.reminder_hour ?? 9;
    h.enabled = saved?.enabled ?? true;
    this.go("schedule");
  }

  async saveSchedule() {
    const h = this.host(),
      id = h.locationId();
    await h.saveSchedule();
    if (!this.destroy.destroyed && h.locationId() === id && !h.error()) this.go("list");
  }

  async pair() {
    const detail = this.current();
    if (!detail || this.locked()) return;
    this.go("pair");
    if (detail.phoneLink?.connected || (detail.phoneLink && this.qr()?.id === detail.phoneLink.id)) return;
    const id = detail.count.id;
    this.busy.set(true);
    try {
      const { token, ...link } = await firstValueFrom(
        this.http.post<CountPhoneLink & { token: string }>(endpoint(id) + "/phone-link", {}).pipe(timeout(15000)),
      );
      if (!this.asyncCount(id)) return;
      this.host().updateCountPhoneLink(id, link);
      const url = new URL("/inventory/phone", location.origin);
      url.hash = token;
      const image = await QRCode.toDataURL(url.href, { width: 320, margin: 4 });
      if (this.asyncCount(id)) this.qr.set({ url: url.href, image, id: link.id });
    } catch {
      if (this.asyncCount(id)) this.message.set("Не удалось создать QR-код. Попробуйте ещё раз.");
    } finally {
      this.busy.set(false);
    }
  }

  async disconnect() {
    const d = this.current();
    if (!d?.phoneLink || this.locked()) return;
    const id = d.count.id;
    this.busy.set(true);
    try {
      await firstValueFrom(this.http.delete(endpoint(id) + "/phone-link/" + d.phoneLink.id));
      if (this.asyncCount(id)) {
        this.host().updateCountPhoneLink(id, null);
        this.qr.set(null);
        this.go("active");
      }
    } catch {
      if (this.asyncCount(id)) this.message.set("Не удалось отключить телефон.");
    } finally {
      this.busy.set(false);
    }
  }

  async loadSigners(id: string) {
    const version = ++this.signersRequest;
    this.signers.set(null);
    this.unavailable.set(false);
    try {
      const signers = await firstValueFrom(this.http.get<Signers>(endpoint(id) + "/report-signers"));
      if (this.asyncCount(id) && this.signersRequest === version) this.signers.set(signers);
    } catch {
      if (this.asyncCount(id) && this.signersRequest === version) this.unavailable.set(true);
    }
  }

  edit(entry: Entry, outcome: Outcome = this.preferred(entry)) {
    this.returnTo = this.screen() === "review" ? "review" : "active";
    this.entryId.set(entry.asset_id);
    this.outcome.set(outcome);
    this.note = entry.note ?? "";
    this.zone = entry.expected_zone_name ?? "";
    this.storage = entry.actual_storage ?? "";
    if (this.zone && this.storage.startsWith(this.zone + " · ")) this.storage = this.storage.slice(this.zone.length + 3);
    this.photo = null;
    this.scanCode = "";
    this.go("editor");
  }
  private preferred(entry: Entry): Outcome {
    return entry.status === "UNACCOUNTED" ? "MISSING" : entry.status;
  }
  openScanPhoto(event: { assetId: string; code: string }) {
    const entry = this.current()?.entries.find((e) => e.asset_id === event.assetId);
    if (!entry) return;
    this.host().countScanBusy.set(false);
    this.edit(entry, "FOUND");
    this.scanCode = event.code;
  }
  private clearEvidence() {
    const url = this.evidenceUrl();
    if (url) {
      URL.revokeObjectURL(url);
      this.evidenceUrl.set("");
    }
  }
  async viewPhoto(entry: Entry) {
    if (this.evidenceUrl()) {
      this.clearEvidence();
      return;
    }
    const id = this.currentId();
    if (!id || this.locked()) return;
    this.busy.set(true);
    try {
      const file = await firstValueFrom(
        this.http.get(endpoint(id) + "/entries/" + entry.asset_id + "/photo", { responseType: "blob" }),
      );
      if (this.asyncCount(id) && this.screen() === "editor" && this.entryId() === entry.asset_id)
        this.evidenceUrl.set(URL.createObjectURL(file));
    } catch {
      if (this.asyncCount(id)) this.message.set("Не удалось открыть фотографию.");
    } finally {
      this.busy.set(false);
    }
  }
  choosePhoto(event: Event) {
    this.photo = (event.target as HTMLInputElement).files?.[0] ?? null;
  }
  cancelEdit() {
    this.photo = null;
    this.go(this.scanCode ? "scanner" : this.returnTo);
    this.scanCode = "";
  }
  needsPhoto(e: Entry) {
    return this.outcome() !== "MISSING" && (this.scanCode || (e.count_photo_required && !e.has_photo));
  }
  needsNote(e: Entry) {
    return this.outcome() !== "MISSING" && !this.scanCode && e.method !== "QR";
  }
  valid(e: Entry) {
    return (
      (!this.needsNote(e) || !!this.note.trim()) &&
      (this.outcome() !== "MOVED" || !!this.storage.trim()) &&
      (!this.needsPhoto(e) || !!this.photo)
    );
  }

  async saveEntry() {
    const d = this.current(),
      entry = this.entry();
    if (!d || !entry || !this.valid(entry) || this.locked()) return;
    const id = d.count.id;
    this.busy.set(true);
    this.message.set("");
    try {
      const image = this.needsPhoto(entry) && this.photo ? await normalizePhoto(this.photo) : null;
      const evidence = image ? { mimeType: image.type, base64: await toBase64(image) } : {};
      if (this.scanCode && this.outcome() === "FOUND") {
        await firstValueFrom(this.http.post(endpoint(id) + "/scan", { code: this.scanCode, ...evidence }));
      } else {
        await firstValueFrom(
          this.http.patch(endpoint(id) + "/entries/" + entry.asset_id, {
            status: this.outcome(),
            ...(this.outcome() === "MOVED"
              ? { actualStorage: [this.zone.trim(), this.storage.trim()].filter(Boolean).join(" · ") }
              : {}),
            ...(this.note.trim() ? { note: this.note.trim() } : {}),
            ...evidence,
          }),
        );
      }
      if (!this.asyncCount(id)) return;
      await this.host().showCount(d.count);
      if (this.asyncCount(id) && !this.host().error()) this.cancelEdit();
    } catch (error) {
      if (!this.asyncCount(id)) return;
      const code = error instanceof HttpErrorResponse ? error.error?.error : "";
      this.message.set(
        code === "COUNT_PHOTO_REQUIRED"
          ? "Для этого предмета требуется фотография."
          : code === "COUNT_ALREADY_CLOSED"
            ? "Обход уже завершён."
            : "Не удалось сохранить результат. Проверьте поля и попробуйте ещё раз.",
      );
    } finally {
      this.busy.set(false);
    }
  }

  async close() {
    const d = this.current();
    if (!d || this.outstanding().length || this.locked()) return;
    await this.host().closeCount(d.count);
    if (this.asyncCount(d.count.id) && this.current()?.count.completed_at) this.go("report");
  }
  onScan(result: CountScanResult) {
    this.host().markCountScanned(result);
  }
  async signAndDownload() {
    const d = this.current();
    if (!d || this.locked()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      await firstValueFrom(this.http.post(endpoint(d.count.id) + "/report-signature", {}));
      if (!this.asyncCount(d.count.id)) return;
      await this.host().showCount(d.count);
      await this.loadSigners(d.count.id);
      if (this.asyncCount(d.count.id)) this.host().downloadCountReport(d.count);
    } catch (error) {
      if (this.asyncCount(d.count.id))
        this.message.set(
          error instanceof HttpErrorResponse && error.error?.error === "INVENTORY_REPORT_SIGNATURE_REQUIRED"
            ? "Сначала загрузите свою подпись в разделе «Документы → Моя подпись»."
            : "Не удалось подписать отчёт.",
        );
    } finally {
      this.busy.set(false);
    }
  }
}
